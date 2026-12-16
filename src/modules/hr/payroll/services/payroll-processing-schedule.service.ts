import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { CompaniesService } from '../../../companies/companies.service';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollPeriodStatusEnum } from '../payroll.enums';
import { PayrollRunService } from './payroll-run.service';
import { payrollBusinessDate } from './payroll-setup.helpers';

type ScheduledAttempt = {
  id: number;
  company_id: number;
  preparer_id: number;
  user_id: number;
  email: string;
};

@Injectable()
export class PayrollProcessingScheduleService {
  private readonly logger = new Logger(PayrollProcessingScheduleService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly companies: CompaniesService,
    private readonly runs: PayrollRunService,
  ) {}

  @Cron('*/5 * * * *', {
    name: 'payroll-processing-schedule',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async runDuePeriods() {
    const today = payrollBusinessDate();
    for (let count = 0; count < 10; count++) {
      const attempt = await this.claim(today);
      if (!attempt) return;
      try {
        const membership = await this.companies.getMembershipContext(
          attempt.user_id,
          attempt.company_id,
        );
        if (
          membership.membershipId !== attempt.preparer_id ||
          !hasPermission(membership.permissions, 'payroll:runs-process')
        )
          throw new ForbiddenException(
            'The scheduled preparer needs permission to calculate payroll.',
          );
        const actor: AuthenticatedUser = {
          id: attempt.user_id,
          email: attempt.email,
          scope: 'company',
          userType: 'COMPANY_USER',
          companyId: attempt.company_id,
          companyMembershipId: membership.membershipId,
          employeeId: membership.employeeId ?? undefined,
          roles: membership.roles,
          systemRoles: membership.systemRoles,
          permissions: membership.permissions,
          grants: membership.grants,
          companyModules: membership.modules,
        };
        await this.runs.calculate(
          narrowActorToPermissions(actor, ['payroll:runs-process']),
          attempt.id,
          0,
          true,
        );
      } catch (failure) {
        const error =
          failure instanceof Error
            ? failure.name
            : 'Automatic calculation error';
        this.logger.warn(
          `Payroll period ${attempt.id} calculation failed (${error}).`,
        );
        await this.dataSource.getRepository(PayrollPeriod).update(
          {
            id: attempt.id,
            companyId: attempt.company_id,
            status: PayrollPeriodStatusEnum.OPEN,
            automaticCalculationAttemptedOn: today,
          },
          {
            automaticCalculationError:
              failure instanceof ForbiddenException
                ? 'The scheduled preparer no longer has company-wide payroll preparation access.'
                : 'Scheduled calculation failed. Check period readiness and calculate manually, or wait for the next daily attempt.',
          },
        );
      }
    }
  }

  private async claim(today: string): Promise<ScheduledAttempt | null> {
    const [attempt] = await this.dataSource.query<ScheduledAttempt[]>(
      `
      WITH due AS (
        SELECT period.id, period.company_id, member.id AS preparer_id, member.user_id, app_user.email
        FROM payroll_periods period
        JOIN payroll_settings settings ON settings.company_id = period.company_id AND settings.status = 'ACTIVE'
        JOIN company_users member ON member.id = settings.automatic_preparer_id AND member.company_id = period.company_id
        JOIN users app_user ON app_user.id = member.user_id
        WHERE period.status = 'OPEN'
          AND (settings.opening_period_start IS NULL OR period.start_date >= settings.opening_period_start)
          AND GREATEST(period.cutoff_date, period.payment_date - settings.processing_lead_days) <= $1::date
          AND period.automatic_calculation_attempted_on IS DISTINCT FROM $1::date
          AND NOT EXISTS (SELECT 1 FROM payroll_runs run WHERE run.period_id = period.id AND run.company_id = period.company_id)
        ORDER BY period.start_date, period.id
        LIMIT 1 FOR UPDATE OF period SKIP LOCKED
      )
      UPDATE payroll_periods period SET automatic_calculation_attempted_on = $1::date
      FROM due WHERE period.id = due.id
      RETURNING due.id, due.company_id, due.preparer_id, due.user_id, due.email
    `,
      [today],
    );
    return attempt ?? null;
  }
}
