import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { CompaniesService } from '../../companies/companies.service';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import { EngagementService } from './engagement.service';

type PendingHandoff = {
  company_id: number;
  case_id: number;
  scheduler_membership_id: number;
  period_id: number | null;
  approved_by: number;
  status: string;
  rollover: boolean;
};

@Injectable()
export class RewardHandoffService {
  private readonly logger = new Logger(RewardHandoffService.name);

  constructor(
    private readonly db: DataSource,
    private readonly companies: CompaniesService,
    private readonly engagement: EngagementService,
    private readonly locks: PostgresAdvisoryLockService,
  ) {}

  @Cron('0 */5 * * * *')
  async run() {
    await this.locks.runWithLock('hr:engagement:reward-handoff', async () => {
      const pending = await this.db.query<PendingHandoff[]>(
        `
        SELECT handoff.company_id, handoff.case_id, handoff.scheduler_membership_id,
          COALESCE(linked.period_id, nominal.id) AS period_id, reward.approved_by, reward.status,
          COALESCE(linked.period_id IS NOT NULL AND linked.unprocessed
            AND (current_period.cutoff_date < $1::date OR current_period.status NOT IN ('SCHEDULED','OPEN'))
            AND (category.policy->>'carryForwardDays')::int > 0
            AND NOT EXISTS (SELECT 1 FROM payroll_runs run
              WHERE run.company_id = handoff.company_id AND run.period_id = linked.period_id), false) AS rollover
        FROM engagement_reward_handoffs handoff
        JOIN engagement_cases reward ON reward.company_id = handoff.company_id AND reward.id = handoff.case_id
        JOIN engagement_category_versions category ON category.company_id = handoff.company_id AND category.id = reward.category_id
        LEFT JOIN LATERAL (
          SELECT id FROM payroll_periods WHERE company_id = handoff.company_id AND calendar_id = handoff.calendar_id
            AND reward.effective_date BETWEEN start_date AND end_date ORDER BY sequence LIMIT 1
        ) nominal ON true
        LEFT JOIN LATERAL (
          SELECT MIN(input.period_id) AS period_id,
            bool_and(input.status IN ('DRAFT','APPROVED')) AND COUNT(DISTINCT input.period_id) = 1 AS unprocessed
          FROM engagement_recipients recipient JOIN employee_payroll_period_inputs input
            ON input.company_id = recipient.company_id AND input.id = recipient.payroll_input_id
          WHERE recipient.company_id = handoff.company_id AND recipient.case_id = handoff.case_id
        ) linked ON reward.status = 'SCHEDULED'
        LEFT JOIN payroll_periods current_period ON current_period.company_id = handoff.company_id AND current_period.id = linked.period_id
        WHERE handoff.retry_at <= now() AND handoff.status IN ('QUEUED','RETRY','STAGED')
          AND (handoff.status <> 'STAGED' OR (reward.status = 'SCHEDULED' AND linked.unprocessed
            AND (current_period.cutoff_date < $1::date OR current_period.status NOT IN ('SCHEDULED','OPEN'))
            AND (category.policy->>'carryForwardDays')::int > 0
            AND NOT EXISTS (SELECT 1 FROM payroll_runs run
              WHERE run.company_id = handoff.company_id AND run.period_id = linked.period_id)))
        ORDER BY handoff.retry_at, handoff.case_id LIMIT 100
      `,
        [payrollBusinessDate()],
      );
      const batches = new Map<string, PendingHandoff[]>();
      for (const item of pending) {
        if (item.status === 'SCHEDULED' && !item.rollover) {
          await this.finish([item], 'STAGED', item.period_id ?? undefined);
        } else if (item.status !== 'APPROVED' && !item.rollover) {
          await this.finish([item], 'CANCELLED');
        } else if (!item.period_id) {
          await this.retry(
            [item],
            'The configured calendar has no period covering the reward date.',
          );
        } else if (item.approved_by === item.scheduler_membership_id) {
          await this.retry(
            [item],
            'A separate payroll scheduler is required. Payroll can still schedule this reward manually.',
          );
        } else {
          const key = [
            item.company_id,
            item.scheduler_membership_id,
            item.period_id,
            item.rollover,
          ].join(':');
          const batch = batches.get(key) ?? [];
          batch.push(item);
          batches.set(key, batch);
        }
      }
      for (const batch of batches.values()) await this.process(batch);
    });
  }

  private async process(batch: PendingHandoff[]) {
    const [first] = batch;
    try {
      const member = await this.db.manager.findOne(CompanyUser, {
        where: {
          company_id: first.company_id,
          id: first.scheduler_membership_id,
          status: 'active',
        },
        relations: { user: true },
      });
      if (!member) {
        await this.retry(batch, 'The delegated payroll scheduler is inactive.');
        return;
      }
      const context = await this.companies.getMembershipContext(
        member.user_id,
        first.company_id,
      );
      const actor: AuthenticatedUser = {
        id: member.user_id,
        email: member.user.email,
        userType: 'COMPANY_USER',
        scope: 'company',
        companyId: context.companyId,
        companyMembershipId: context.membershipId,
        employeeId: context.employeeId ?? undefined,
        roles: context.roles,
        permissions: context.permissions,
        grants: context.grants,
        companyModules: context.modules,
      };
      const staged = await this.engagement.scheduleRewards(actor, {
        case_ids: batch.map((item) => item.case_id),
        period_id: first.period_id!,
        carry_forward: true,
      });
      await this.finish(batch, 'STAGED', staged.periodId);
    } catch (cause) {
      // A mixed batch can contain a case needing correction. Split it without releasing any prior inputs.
      if (
        batch.length > 1 &&
        cause instanceof HttpException &&
        [400, 404, 409].includes(cause.getStatus())
      ) {
        for (const item of batch) await this.process([item]);
        return;
      }
      const message =
        cause instanceof HttpException
          ? cause.message
          : 'Payroll handoff will retry after a processing error.';
      if (!(cause instanceof HttpException))
        this.logger.error('Reward handoff failed', cause);
      await this.retry(batch, message);
    }
  }

  private finish(
    batch: PendingHandoff[],
    status: 'STAGED' | 'CANCELLED',
    periodId?: number,
  ) {
    return this.db.query(
      `
      UPDATE engagement_reward_handoffs SET status = $3, payroll_period_id = $4, message = NULL
      WHERE company_id = $1 AND case_id = ANY($2::int[])
    `,
      [
        batch[0].company_id,
        batch.map((item) => item.case_id),
        status,
        periodId ?? null,
      ],
    );
  }

  private retry(batch: PendingHandoff[], message: string) {
    return this.db.query(
      `
      UPDATE engagement_reward_handoffs SET status = 'RETRY', attempts = attempts + 1, message = $3,
        retry_at = now() + LEAST(720, 5 * POWER(2, LEAST(attempts, 8))) * interval '1 minute'
      WHERE company_id = $1 AND case_id = ANY($2::int[])
    `,
      [
        batch[0].company_id,
        batch.map((item) => item.case_id),
        message.slice(0, 300),
      ],
    );
  }
}
