import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomBytes } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { companyPermissionDecision } from '../../../../common/authorization/company-action-authorization';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  comparePasswords,
  hashPassword,
} from '../../../../common/utils/hash.util';
import { NotificationChannelEnum } from '../../../notifications/enums/notification-channel.enum';
import { NotificationsService } from '../../../notifications/notifications.service';
import type {
  PayslipPolicyDto,
  PayslipReissueDecisionDto,
  PayslipReissueDto,
  PayslipReleaseDto,
  PayslipWorkspaceQueryDto,
} from '../dto/payslip-issuance.dto';
import { PublishedPayslip } from '../entities/published-payslip.entity';
import { MyPayslipPdfService } from './my-payslip-pdf.service';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { payrollBusinessDate } from './payroll-setup.helpers';
import {
  defaultPayslipPolicy,
  type PayslipPolicy,
  type PayslipPresentation,
} from './payslip-issuance.types';
import { APP_NAME } from '../../../../config/app-brand';

export const payslipRead = [
  'payroll:payslips-read',
  'payroll:payslips',
  'payroll:config',
  'payroll:runs-approve',
  'payroll:workflow-manage',
];
export const payslipReview = [
  'payroll:runs-approve',
  'payroll:workflow-manage',
];

type Issue = {
  id: number;
  payslip_id: number;
  original_revision: number;
  proposed_presentation: PayslipPresentation;
  prepared_by: number;
  reason: string;
  decision: 'PENDING' | 'APPROVED' | 'REJECTED';
};

@Injectable()
export class PayslipIssuanceService {
  private readonly logger = new Logger(PayslipIssuanceService.name);

  constructor(
    private readonly db: DataSource,
    private readonly audit: PayrollAuditService,
    private readonly notifications: NotificationsService,
    private readonly pdf: MyPayslipPdfService,
  ) {}

  async policy(manager: EntityManager, company: number) {
    const [saved] = await manager.query<PayslipPolicy[]>(
      `
      SELECT version,title,layout,footer,show_payment_details AS "showPaymentDetails",protect_pdf AS "protectPdf",
        release_mode AS "releaseMode",release_delay_days AS "releaseDelayDays",notify_email AS "notifyEmail",notify_sms AS "notifySms"
      FROM payroll_payslip_policies WHERE company_id=$1
    `,
      [company],
    );
    return saved ?? defaultPayslipPolicy;
  }

  templateInput(dto: PayslipPolicyDto): PayslipPolicy {
    return {
      version: dto.version,
      title: dto.title.trim(),
      layout: dto.layout,
      footer: dto.footer?.trim() || null,
      showPaymentDetails: dto.show_payment_details,
      protectPdf: dto.protect_pdf,
      releaseMode: dto.release_mode,
      releaseDelayDays: dto.release_delay_days,
      notifyEmail: dto.notify_email,
      notifySms: dto.notify_sms,
    };
  }

  async savePolicy(actor: AuthenticatedUser, dto: PayslipPolicyDto) {
    const { companyId, membershipId } = companyPermissionDecision(
      actor,
      [['payroll:config']],
      'company',
    );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const previous = await this.policy(manager, companyId);
      if (previous.version !== dto.version)
        throw new ConflictException(
          'The payslip policy has changed. Reload it.',
        );
      const next = this.templateInput(dto);
      const [record] = await manager.query<{ version: number }[]>(
        `
        INSERT INTO payroll_payslip_policies(company_id,version,title,layout,footer,show_payment_details,protect_pdf,
          release_mode,release_delay_days,notify_email,notify_sms,updated_by)
        VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT(company_id) DO UPDATE SET version=payroll_payslip_policies.version+1,title=EXCLUDED.title,
          layout=EXCLUDED.layout,footer=EXCLUDED.footer,show_payment_details=EXCLUDED.show_payment_details,
          protect_pdf=EXCLUDED.protect_pdf,release_mode=EXCLUDED.release_mode,release_delay_days=EXCLUDED.release_delay_days,
          notify_email=EXCLUDED.notify_email,notify_sms=EXCLUDED.notify_sms,updated_by=EXCLUDED.updated_by,updated_at=now()
        RETURNING version
      `,
        [
          companyId,
          next.title,
          next.layout,
          next.footer,
          next.showPaymentDetails,
          next.protectPdf,
          next.releaseMode,
          next.releaseDelayDays,
          next.notifyEmail,
          next.notifySms,
          membershipId,
        ],
      );
      await this.log(manager, actor, companyId, 'policy_saved', companyId, {
        version: record.version,
        releaseMode: next.releaseMode,
      });
      return { ...next, version: record.version };
    });
  }

  async workspace(actor: AuthenticatedUser, query: PayslipWorkspaceQueryDto) {
    const { companyId } = companyPermissionDecision(
      actor,
      [payslipRead],
      'company',
    );
    const [policy, rows] = await Promise.all([
      this.policy(this.db.manager, companyId),
      this.db.query<{ id: number }[]>(
        `
        SELECT p.id,p.reference,p.period,p.statement_start::text,p.statement_end::text,p.payroll_run_id,p.release_mode,
          p.release_at,p.release_on::text,p.issuance_revision,p.payment_status,
          COALESCE(p.presentation_snapshot#>>'{employee,name}',concat_ws(' ',e.first_name,e.last_name)) AS employee_name,
          selected.reissues,notice.dispatched_at,notice.last_error,
          (SELECT jsonb_agg(jsonb_build_object('id',d.id,'channel',d.channel,'status',d.status) ORDER BY d.channel)
            FROM notification_deliveries d WHERE d.notification_id=notice.notification_id) AS deliveries
        FROM published_payslips p JOIN employees e ON (e.company_id,e.id)=(p.company_id,p.employee_id)
        LEFT JOIN payroll_payslip_notices notice ON (notice.payslip_id,notice.revision)=(p.id,p.issuance_revision)
        LEFT JOIN LATERAL (SELECT jsonb_agg(r ORDER BY r.id DESC) AS reissues FROM (
          SELECT id,decision,reason,original_revision,review_evidence,prepared_at,reviewed_at FROM payroll_payslip_reissues
          WHERE (company_id,payslip_id)=(p.company_id,p.id) ORDER BY id DESC LIMIT 5
        ) r) selected ON true
        WHERE p.company_id=$1 AND ($2::int IS NULL OR p.payroll_run_id=$2) AND ($3::int IS NULL OR p.id<$3)
        ORDER BY p.id DESC LIMIT 51
      `,
        [companyId, query.run_id ?? null, query.before_id ?? null],
      ),
    ]);
    return {
      policy,
      items: rows.slice(0, 50),
      next_before_id: rows.length > 50 ? rows[49].id : null,
    };
  }

  async release(
    actor: AuthenticatedUser,
    selection: { id: number } | { run: number },
    dto: PayslipReleaseDto,
  ) {
    const { companyId, membershipId } = companyPermissionDecision(
      actor,
      [['payroll:payslips']],
      'company',
    );
    if (dto.release_on && dto.release_on < payrollBusinessDate())
      throw new BadRequestException(
        'Choose a release date from today onwards.',
      );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const where = 'id' in selection ? 'p.id=$2' : 'p.payroll_run_id=$2';
      const rows = await manager.query<
        {
          id: number;
          issuance_revision: number;
          presentation_snapshot: PayslipPresentation | null;
        }[]
      >(
        `
        SELECT p.id,p.issuance_revision,p.presentation_snapshot FROM published_payslips p
        WHERE p.company_id=$1 AND ${where} AND p.release_at IS NULL
        ORDER BY p.id FOR UPDATE
      `,
        [companyId, 'id' in selection ? selection.id : selection.run],
      );
      if (!rows.length)
        throw new ConflictException(
          'No unreleased payslips match the selection.',
        );
      if (dto.release_on) {
        await manager.query(
          `UPDATE published_payslips SET release_mode='SCHEDULED',release_on=$3,release_actor_id=$4
          WHERE company_id=$1 AND id=ANY($2::int[])`,
          [companyId, rows.map(({ id }) => id), dto.release_on, membershipId],
        );
      } else {
        await this.releaseRows(manager, companyId, rows, membershipId);
      }
      await this.log(
        manager,
        actor,
        companyId,
        dto.release_on ? 'release_scheduled' : 'released',
        'id' in selection ? selection.id : 'RUN-' + selection.run,
        {
          count: rows.length,
          releaseOn: dto.release_on ?? null,
          evidence: dto.evidence.trim(),
        },
      );
      return { count: rows.length };
    });
  }

  private async releaseRows(
    manager: EntityManager,
    companyId: number,
    rows: {
      id: number;
      issuance_revision: number;
      presentation_snapshot: PayslipPresentation | null;
    }[],
    memberId?: number,
  ) {
    await manager.query(
      `UPDATE published_payslips SET release_at=now(),release_actor_id=COALESCE($3,release_actor_id)
      WHERE company_id=$1 AND id=ANY($2::int[])`,
      [companyId, rows.map(({ id }) => id), memberId ?? null],
    );
    for (const row of rows)
      await this.queueNotice(
        manager,
        companyId,
        row.id,
        row.issuance_revision,
        row.presentation_snapshot?.template,
      );
  }

  async queueNotice(
    manager: EntityManager,
    companyId: number,
    id: number,
    revision: number,
    policy = defaultPayslipPolicy,
  ) {
    await manager.query(
      `INSERT INTO payroll_payslip_notices(company_id,payslip_id,revision,email,sms)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [companyId, id, revision, policy.notifyEmail, policy.notifySms],
    );
  }

  @Cron('*/2 * * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    name: 'payroll-payslip-issuance',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async processDue() {
    await this.db.transaction(async (manager) => {
      const due = await manager.query<
        {
          company_id: number;
          id: number;
          issuance_revision: number;
          presentation_snapshot: PayslipPresentation | null;
        }[]
      >(
        `
        SELECT p.company_id,p.id,p.issuance_revision,p.presentation_snapshot FROM published_payslips p
        JOIN companies c ON c.id=p.company_id AND c.status='active'
        WHERE p.release_at IS NULL AND p.release_on<=$1::date ORDER BY p.release_on,p.id LIMIT 200 FOR UPDATE OF p SKIP LOCKED
      `,
        [payrollBusinessDate()],
      );
      const byCompany = new Map<number, typeof due>();
      for (const row of due) {
        const rows = byCompany.get(row.company_id) ?? [];
        rows.push(row);
        byCompany.set(row.company_id, rows);
      }
      for (const [company, rows] of byCompany)
        await this.releaseRows(manager, company, rows);
    });
    const pending = await this.db.query<
      { payslip_id: number; revision: number }[]
    >(`
      SELECT payslip_id,revision FROM payroll_payslip_notices WHERE dispatched_at IS NULL AND next_attempt_at<=now()
      ORDER BY next_attempt_at,payslip_id LIMIT 200
    `);
    for (const notice of pending) {
      try {
        await this.dispatch(notice.payslip_id, notice.revision);
      } catch {
        await this.db.query(
          `UPDATE payroll_payslip_notices SET attempts=attempts+1,next_attempt_at=now()+interval '30 minutes',
          last_error='Notification queue request failed' WHERE (payslip_id,revision)=($1,$2) AND dispatched_at IS NULL`,
          [notice.payslip_id, notice.revision],
        );
        this.logger.warn(
          'Could not queue payslip notice for statement ' + notice.payslip_id,
        );
      }
    }
  }

  private async dispatch(id: number, revision: number) {
    await this.db.transaction(async (manager) => {
      const [notice] = await manager.query<
        {
          company_id: number;
          email: boolean;
          sms: boolean;
          reference: string;
          receiver: number | null;
          issuance_revision: number;
        }[]
      >(
        `
        SELECT n.company_id,n.email,n.sms,p.reference,u.id AS receiver,p.issuance_revision
        FROM payroll_payslip_notices n JOIN published_payslips p ON (p.company_id,p.id)=(n.company_id,n.payslip_id)
        JOIN employees e ON (e.company_id,e.id)=(p.company_id,p.employee_id)
        JOIN companies c ON c.id=n.company_id AND c.status='active'
        LEFT JOIN company_users u ON (u.company_id,u.id)=(e.company_id,e.company_user_id) AND u.status='active'
        WHERE (n.payslip_id,n.revision)=($1,$2) AND n.dispatched_at IS NULL AND n.next_attempt_at<=now()
        FOR UPDATE OF n SKIP LOCKED
      `,
        [id, revision],
      );
      if (!notice) return;
      if (notice.issuance_revision !== revision) {
        await manager.query(
          `UPDATE payroll_payslip_notices SET dispatched_at=now(),last_error='Superseded by a later issue'
          WHERE (payslip_id,revision)=($1,$2)`,
          [id, revision],
        );
        return;
      }
      if (!notice.receiver) {
        await manager.query(
          `UPDATE payroll_payslip_notices SET next_attempt_at=now()+interval '1 day',last_error='No active employee account'
          WHERE (payslip_id,revision)=($1,$2)`,
          [id, revision],
        );
        return;
      }
      const saved = await this.notifications.createAndPush(
        {
          company_id: notice.company_id,
          receiver_company_user_id: notice.receiver,
          title: revision > 1 ? 'Updated payslip available' : 'Payslip ready',
          message: 'Sign in to My Finance to view your payslip.',
          related_module: 'PAYROLL',
          entity_type: 'PUBLISHED_PAYSLIP',
          entity_id: id,
          action_url: '/dashboard/me/finance/payslips',
          event_key: 'payroll.payslip.ready',
          template_code: 'payroll.payslip.ready',
          payload: { run_no: notice.reference, app_name: APP_NAME },
          dedupe_key: `payroll-payslip:${id}:${revision}`,
          channels: [
            NotificationChannelEnum.IN_APP,
            ...(notice.email ? [NotificationChannelEnum.EMAIL] : []),
            ...(notice.sms ? [NotificationChannelEnum.SMS] : []),
          ],
        },
        manager,
      );
      await manager.query(
        `UPDATE payroll_payslip_notices SET dispatched_at=now(),attempts=attempts+1,notification_id=$3,last_error=$4
        WHERE (payslip_id,revision)=($1,$2)`,
        [
          id,
          revision,
          saved?.id ?? null,
          saved ? null : 'No eligible delivery channels',
        ],
      );
    });
  }

  async retryDelivery(
    actor: AuthenticatedUser,
    id: number,
    deliveryId: number,
  ) {
    const { companyId, membershipId } = companyPermissionDecision(
      actor,
      [['payroll:payslips']],
      'company',
    );
    const [delivery] = await this.db.query<{ id: number }[]>(
      `SELECT d.id FROM notification_deliveries d
      JOIN payroll_payslip_notices n ON n.notification_id=d.notification_id
      JOIN published_payslips p ON (p.company_id,p.id,p.issuance_revision)=(n.company_id,n.payslip_id,n.revision)
      WHERE (n.company_id,n.payslip_id,d.id)=($1,$2,$3)`,
      [companyId, id, deliveryId],
    );
    if (!delivery) throw new NotFoundException('Payslip delivery not found.');
    return this.notifications.retryFailedDelivery(
      companyId,
      membershipId,
      deliveryId,
    );
  }

  async propose(actor: AuthenticatedUser, id: number, dto: PayslipReissueDto) {
    const { companyId, membershipId } = companyPermissionDecision(
      actor,
      [['payroll:payslips']],
      'company',
    );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const row = await this.issuedRow(manager, companyId, id);
      if (row.issuanceRevision !== dto.expected_revision)
        throw new ConflictException('The payslip issue has changed.');
      if (
        !dto.use_current_template &&
        !dto.employee_name &&
        !dto.branch &&
        !dto.department
      )
        throw new BadRequestException(
          'Choose a template or a statement detail to correct.',
        );
      const current =
        row.presentationSnapshot ??
        (await this.pdf.capture(
          manager,
          companyId,
          row.employeeId,
          row.period,
          defaultPayslipPolicy,
        ));
      if (!row.presentationSnapshot)
        current.adjustments = await this.pdf.adjustments(
          companyId,
          row.employeeId,
          {
            id: row.id,
            reference: row.reference,
            payrollRunId: row.payrollRunId ?? undefined,
          },
          manager,
        );
      const revised = {
        ...current,
        template: dto.use_current_template
          ? await this.policy(manager, companyId)
          : current.template,
        employee: {
          ...current.employee,
          ...(dto.employee_name && { name: dto.employee_name.trim() }),
          ...(dto.branch && { branch: dto.branch.trim() }),
          ...(dto.department && { department: dto.department.trim() }),
        },
      };
      const [issue] = await manager.query<{ id: number }[]>(
        `INSERT INTO payroll_payslip_reissues
        (company_id,payslip_id,original_revision,original_presentation,proposed_presentation,reason,prepared_by)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
        [
          companyId,
          id,
          row.issuanceRevision,
          JSON.stringify(current),
          JSON.stringify(revised),
          dto.evidence.trim(),
          membershipId,
        ],
      );
      if (!issue)
        throw new ConflictException(
          'A payslip reissue is already awaiting review.',
        );
      await this.log(manager, actor, companyId, 'reissue_prepared', id, {
        issueId: issue.id,
        revision: row.issuanceRevision,
      });
      return issue;
    });
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    issueId: number,
    dto: PayslipReissueDecisionDto,
  ) {
    const { companyId, membershipId } = companyPermissionDecision(
      actor,
      [payslipReview],
      'company',
    );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const row = await this.issuedRow(manager, companyId, id);
      const [issue] = await manager.query<Issue[]>(
        `SELECT * FROM payroll_payslip_reissues
        WHERE (company_id,payslip_id,id)=($1,$2,$3) FOR UPDATE`,
        [companyId, id, issueId],
      );
      if (!issue) throw new NotFoundException('Payslip reissue not found.');
      if (issue.prepared_by === membershipId)
        throw new ForbiddenException('A separate reviewer is required.');
      if (
        issue.decision !== 'PENDING' ||
        issue.original_revision !== row.issuanceRevision
      )
        throw new ConflictException('The payslip reissue has changed.');
      if (dto.decision === 'APPROVED') {
        row.presentationSnapshot = issue.proposed_presentation;
        row.issuanceRevision += 1;
        await manager.getRepository(PublishedPayslip).update(
          { companyId, id },
          {
            presentationSnapshot: row.presentationSnapshot,
            issuanceRevision: row.issuanceRevision,
          },
        );
        await this.queueNotice(
          manager,
          companyId,
          id,
          row.issuanceRevision,
          row.presentationSnapshot.template,
        );
      }
      await manager.query(
        `UPDATE payroll_payslip_reissues SET decision=$4,review_evidence=$5,reviewed_by=$6,reviewed_at=now()
        WHERE (company_id,payslip_id,id)=($1,$2,$3)`,
        [
          companyId,
          id,
          issueId,
          dto.decision,
          dto.evidence.trim(),
          membershipId,
        ],
      );
      await this.log(manager, actor, companyId, 'reissue_reviewed', id, {
        issueId,
        decision: dto.decision,
        revision: row.issuanceRevision,
      });
      return { decision: dto.decision, revision: row.issuanceRevision };
    });
  }

  private async issuedRow(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const row = await manager.getRepository(PublishedPayslip).findOne({
      where: { companyId, id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!row) throw new NotFoundException('Payslip not found.');
    if (!row.releaseAt)
      throw new ConflictException(
        'Release the original payslip before preparing a reissue.',
      );
    return row;
  }

  async resetPassword(company: number, employee: number) {
    const password = randomBytes(18).toString('base64url');
    await this.db.query(
      `INSERT INTO payroll_payslip_pdf_passwords(company_id,employee_id,password_hash)
      VALUES($1,$2,$3) ON CONFLICT(company_id,employee_id) DO UPDATE SET password_hash=EXCLUDED.password_hash,updated_at=now()`,
      [company, employee, await hashPassword(password)],
    );
    return { password };
  }

  async verifyPassword(company: number, employee: number, password: string) {
    const [record] = await this.db.query<{ password_hash: string }[]>(
      `SELECT password_hash FROM payroll_payslip_pdf_passwords
      WHERE (company_id,employee_id)=($1,$2)`,
      [company, employee],
    );
    if (!(await comparePasswords(password, record?.password_hash)))
      throw new ForbiddenException(
        'The current payslip PDF password is required.',
      );
  }

  private log(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    action: string,
    entityId: string | number,
    summary: Record<string, unknown>,
  ) {
    return this.audit.log(
      {
        actor,
        companyId,
        action: 'payroll.payslip.' + action,
        entityType: 'PUBLISHED_PAYSLIP',
        entityId,
        summary,
      },
      manager,
    );
  }
}
