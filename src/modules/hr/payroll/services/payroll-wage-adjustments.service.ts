import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { authorizeCompanyAction } from '../../../../common/authorization/company-action-authorization';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { Document } from '../../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../../documents/enums/document-entity-type.enum';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  DecidePayrollWageAdjustmentDto,
  DirectWageReleaseReceiptDto,
  RequestPayrollWageAdjustmentDto,
  WageHoldNoticeDto,
  WageHoldPolicyDto,
} from '../dto/payroll-wage-adjustment.dto';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import type {
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import { PayrollPeriodStatusEnum } from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollMoney } from './payroll-money.util';
import { employeeBranchPayrollJurisdiction } from './payroll-paye-jurisdiction';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { wageAdjustmentWorkbook } from './payroll-wage-adjustment-report';

type AdjustmentRow = {
  id: number;
  employee_id: number;
  period_id: number;
  source_hold_id: number | null;
  source_hold_reference?: string | null;
  source_period?: string | null;
  run_id: number | null;
  status: 'REQUESTED' | 'APPROVED' | 'CANCELLED';
  entry_mode: 'AMOUNT' | 'PERCENTAGE';
  value: string;
  currency: string;
  reference: string;
  reason: string;
  authority_reference: string;
  evidence_id: number | null;
  requested_by: number;
  posted_amount: string | null;
  paid_amount: string;
  policy_id: number | null;
  review_on: string | null;
  release_due_on: string | null;
  protect_arrears: boolean;
  direct_release: boolean;
  employee_notice_on: string | null;
  employee_notice_reference: string | null;
  reviewed_on: string | null;
  review_reference: string | null;
  decided_by: number | null;
  decided_at: Date | null;
};

type HoldPolicy = WageHoldPolicyDto & {
  id: number;
  prepared_by: number;
  approved_by: number | null;
};

export type WageAdjustmentSnapshot = {
  hold: {
    id: number;
    amount: string;
    reference: string;
    releaseDueOn?: string;
    protectedArrears?: string;
  } | null;
  releases: {
    id: number;
    holdId: number;
    amount: string;
    reference: string;
    holdReference?: string;
    originalPeriod?: string;
  }[];
  payable: string;
};

export function wagesPayable(
  result: Pick<PayrollRunResult, 'netSalary' | 'wageAdjustment'>,
) {
  return result.wageAdjustment?.payable ?? result.netSalary;
}

export async function assertUnusedDirectWageReceipt(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
  reference: string,
  date: string,
) {
  const [receipt] = await manager.query<unknown[]>(
    `
    SELECT 1 FROM payroll_wage_release_receipts
    WHERE (company_id,employee_id,reference,paid_on)=($1,$2,upper(btrim($3)),$4)
      AND NOT failed AND reversed_id IS NULL
  `,
    [companyId, employeeId, reference, date],
  );
  if (receipt)
    throw new ConflictException(
      'This payment evidence belongs to a direct Treasury wage release.',
    );
}

const cents = (value: string | null | undefined) => PayrollMoney.toCents(value);
const money = (value: bigint) => PayrollMoney.fromCents(value);

export async function outstandingWageHolds(
  manager: EntityManager,
  companyId: number,
  holdIds: number[],
) {
  if (!holdIds.length) return new Map<number, bigint>();
  const rows = await manager.query<{ id: number; outstanding: string }[]>(
    `SELECT h.id, h.posted_amount - COALESCE(SUM(r.paid_amount), 0) AS outstanding
     FROM payroll_wage_adjustments h
     LEFT JOIN payroll_wage_adjustments r ON r.company_id = h.company_id AND r.source_hold_id = h.id
     WHERE h.company_id = $1 AND h.id = ANY($2::int[]) AND h.source_hold_id IS NULL AND h.posted_amount IS NOT NULL
     GROUP BY h.id, h.posted_amount`,
    [companyId, holdIds],
  );
  return new Map(rows.map(({ id, outstanding }) => [id, cents(outstanding)]));
}

@Injectable()
export class PayrollWageAdjustmentsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
  ) {}

  async policies(actor: AuthenticatedUser) {
    const companyId = await this.company(actor, [
      'payroll:runs-read',
      'payroll:inputs',
      'payroll:inputs-approve',
    ]);
    return this.db.query<HoldPolicy[]>(
      `
      SELECT *,effective_from::text FROM payroll_wage_hold_policies
      WHERE company_id=$1 ORDER BY effective_from DESC,id DESC
    `,
      [companyId],
    );
  }

  async createPolicy(actor: AuthenticatedUser, dto: WageHoldPolicyDto) {
    const companyId = await this.company(actor, ['payroll:inputs']);
    const authority = dto.authority_reference.trim();
    if (
      !authority ||
      cents(dto.max_percent) <= 0n ||
      cents(dto.max_percent) > 10_000n ||
      dto.max_days > 32767
    )
      throw new BadRequestException(
        'Enter valid authority, percentage and duration limits.',
      );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [row] = await manager.query<HoldPolicy[]>(
        `
        INSERT INTO payroll_wage_hold_policies
          (company_id,jurisdiction,code,effective_from,authority_reference,max_percent,
            max_days,evidence_required,allow_arrears,prepared_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (company_id,jurisdiction,code,effective_from) DO NOTHING
        RETURNING *,effective_from::text
      `,
        [
          companyId,
          dto.jurisdiction,
          dto.code,
          dto.effective_from,
          authority,
          dto.max_percent,
          dto.max_days,
          dto.evidence_required,
          dto.allow_arrears,
          this.access.ensureActorMembershipId(actor),
        ],
      );
      if (!row)
        throw new ConflictException(
          'A rule already starts on this date for this jurisdiction and code.',
        );
      await this.audit.log(
        {
          actor,
          companyId,
          entityType: 'PAYROLL_WAGE_HOLD_POLICY',
          entityId: row.id,
          action: 'payroll.wage_hold_policy.created',
          summary: { ...row },
        },
        manager,
      );
      return row;
    });
  }

  async approvePolicy(actor: AuthenticatedUser, id: number) {
    const companyId = await this.company(actor, ['payroll:inputs-approve']);
    const memberId = this.access.ensureActorMembershipId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [policy] = await manager.query<HoldPolicy[]>(
        `
        SELECT *,effective_from::text FROM payroll_wage_hold_policies WHERE company_id=$1 AND id=$2
      `,
        [companyId, id],
      );
      if (!policy) throw new NotFoundException('Wage hold policy not found.');
      if (policy.prepared_by === memberId)
        throw new ForbiddenException(
          'An independent officer must approve this rule.',
        );
      if (policy.approved_by) return policy;
      await manager.query(
        'UPDATE payroll_wage_hold_policies SET approved_by=$3 WHERE company_id=$1 AND id=$2',
        [companyId, id, memberId],
      );
      await this.audit.log(
        {
          actor,
          companyId,
          entityType: 'PAYROLL_WAGE_HOLD_POLICY',
          entityId: id,
          action: 'payroll.wage_hold_policy.approved',
          summary: { ...policy, approved_by: memberId },
        },
        manager,
      );
      return { ...policy, approved_by: memberId };
    });
  }

  async exportReport(actor: AuthenticatedUser, periodId: number) {
    const { companyId } = authorizeCompanyAction(actor, 'payroll.run.export');
    const buffer = await this.db.transaction(
      'REPEATABLE READ',
      async (manager) => {
        await this.period(manager, companyId, periodId);
        return wageAdjustmentWorkbook(manager, companyId, periodId);
      },
    );
    await this.audit.log({
      actor,
      companyId,
      action: 'payroll.wage_adjustment.report.exported',
      entityType: 'PAYROLL_PERIOD',
      entityId: periodId,
    });
    return buffer;
  }

  private async company(actor: AuthenticatedUser, permissions: string[]) {
    if (
      !permissions.some((permission) =>
        hasPermission(actor.permissions, permission),
      )
    )
      throw new ForbiddenException(
        'Payroll wage adjustment permission is required.',
      );
    const scoped = narrowActorToPermissions(actor, permissions);
    const companyId = this.access.ensureActorCompanyId(scoped);
    if ((await this.access.getAccessibleEmployeeIds(scoped)) !== null)
      throw new ForbiddenException(
        'Company-wide employee access is required for payroll adjustments.',
      );
    return companyId;
  }

  async list(actor: AuthenticatedUser, periodId: number) {
    const companyId = await this.company(actor, [
      'payroll:runs-read',
      'payroll:inputs',
      'payroll:inputs-approve',
      'payroll:payments-confirm',
    ]);
    await this.period(this.db.manager, companyId, periodId);
    return this.db.query<AdjustmentRow[]>(
      `
      SELECT a.*, concat_ws(' ', e.first_name, e.middle_name, e.last_name) AS employee_name,
        p.name AS period_name, p.start_date::text AS effective_from, p.end_date::text AS effective_to,
        source.reference AS source_hold_reference, source.release_due_on::text AS source_release_due_on,
        a.release_due_on::text, a.review_on::text, a.employee_notice_on::text,a.reviewed_on::text,
        policy.code AS policy_code,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'paid_on',r.paid_on,'amount',r.amount::text,
            'reference',r.reference,'reverses_id',r.reversed_id,'failed',r.failed) ORDER BY r.id),'[]'::jsonb)
          FROM payroll_wage_release_receipts r
          WHERE (r.company_id,r.release_id)=(a.company_id,a.id)) AS receipts,
        CASE WHEN a.source_hold_id IS NULL AND a.posted_amount IS NOT NULL
          THEN a.posted_amount - COALESCE((SELECT SUM(r.paid_amount) FROM payroll_wage_adjustments r
            WHERE r.company_id = a.company_id AND r.source_hold_id = a.id), 0)
        END AS outstanding,
        CASE WHEN a.source_hold_id IS NULL AND a.posted_amount IS NOT NULL
          THEN a.posted_amount - COALESCE((SELECT SUM(r.value) FROM payroll_wage_adjustments r
            WHERE r.company_id = a.company_id AND r.source_hold_id = a.id AND r.status = 'APPROVED'), 0)
        END AS available_to_release
      FROM payroll_wage_adjustments a
      JOIN payroll_periods p ON p.id = a.period_id AND p.company_id = a.company_id
      JOIN employees e ON e.id = a.employee_id AND e.company_id = a.company_id
      LEFT JOIN payroll_wage_adjustments source ON source.id = a.source_hold_id AND source.company_id = a.company_id
      LEFT JOIN payroll_wage_hold_policies policy ON (policy.company_id,policy.id)=(a.company_id,a.policy_id)
      WHERE a.company_id = $1 AND (a.period_id = $2 OR (a.source_hold_id IS NULL AND a.posted_amount IS NOT NULL
        AND p.end_date < (SELECT start_date FROM payroll_periods WHERE id = $2 AND company_id = $1)))
      ORDER BY p.start_date DESC, a.id DESC
    `,
      [companyId, periodId],
    );
  }

  async request(
    actor: AuthenticatedUser,
    periodId: number,
    dto: RequestPayrollWageAdjustmentDto,
  ) {
    const companyId = await this.company(actor, ['payroll:inputs']);
    const memberId = this.access.ensureActorMembershipId(actor);
    const reference = dto.reference.trim();
    const reason = dto.reason.trim();
    const authority = dto.authority_reference.trim();
    const value = cents(dto.value);
    if (
      !reference ||
      !reason ||
      !authority ||
      value <= 0n ||
      (dto.mode === 'PERCENTAGE' && (dto.source_hold_id || value > 10_000n)) ||
      (dto.direct_release && !dto.source_hold_id) ||
      (dto.source_hold_id &&
        (dto.policy_id ||
          dto.review_on ||
          dto.release_due_on ||
          dto.protect_arrears))
    ) {
      throw new BadRequestException(
        'Provide a valid amount, reason, reference and approval evidence.',
      );
    }
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [existing] = await manager.query<AdjustmentRow[]>(
        'SELECT *,review_on::text,release_due_on::text FROM payroll_wage_adjustments WHERE company_id = $1 AND reference = $2',
        [companyId, reference],
      );
      if (existing) {
        if (
          existing.employee_id === dto.employee_id &&
          existing.period_id === periodId &&
          existing.requested_by === memberId &&
          existing.entry_mode === dto.mode &&
          cents(existing.value) === value &&
          existing.currency === dto.currency &&
          existing.reason === reason &&
          existing.authority_reference === authority &&
          existing.evidence_id === (dto.evidence_id ?? null) &&
          existing.source_hold_id === (dto.source_hold_id ?? null) &&
          existing.policy_id === (dto.policy_id ?? null) &&
          existing.review_on === (dto.review_on ?? null) &&
          existing.release_due_on === (dto.release_due_on ?? null) &&
          existing.protect_arrears === Boolean(dto.protect_arrears) &&
          existing.direct_release === Boolean(dto.direct_release)
        )
          return existing;
        throw new ConflictException(
          'This wage adjustment reference is already in use.',
        );
      }
      const period = await this.period(manager, companyId, periodId);
      if (!dto.direct_release) this.requireUnlocked(period);
      await this.requireOtherEmployee(
        manager,
        companyId,
        dto.employee_id,
        memberId,
      );
      if (!dto.source_hold_id)
        await this.assertHoldPolicy(manager, period, {
          ...dto,
          entry_mode: dto.mode,
        });
      await this.requireEvidence(
        manager,
        companyId,
        dto.employee_id,
        dto.evidence_id,
      );
      if (dto.source_hold_id)
        await this.releaseCapacity(
          manager,
          companyId,
          period,
          dto.employee_id,
          dto.currency,
          dto.source_hold_id,
          value,
          Boolean(dto.direct_release),
        );
      else if (
        (
          await manager.query<unknown[]>(
            `
        SELECT 1 FROM payroll_wage_adjustments WHERE company_id = $1 AND employee_id = $2
         AND period_id = $3 AND source_hold_id IS NULL AND status <> 'CANCELLED'
      `,
            [companyId, dto.employee_id, periodId],
          )
        ).length
      )
        throw new ConflictException(
          'An active hold request already exists for this employee and period.',
        );
      const [row] = await manager.query<AdjustmentRow[]>(
        `
        INSERT INTO payroll_wage_adjustments (company_id, employee_id, period_id, source_hold_id,
          entry_mode,value,currency,reference,reason,authority_reference,requested_by,evidence_id,
          policy_id,review_on,release_due_on,protect_arrears,direct_release)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
        RETURNING *,review_on::text,release_due_on::text
      `,
        [
          companyId,
          dto.employee_id,
          periodId,
          dto.source_hold_id ?? null,
          dto.mode,
          money(value),
          dto.currency,
          reference,
          reason,
          authority,
          memberId,
          dto.evidence_id ?? null,
          dto.policy_id ?? null,
          dto.review_on ?? null,
          dto.release_due_on ?? null,
          Boolean(dto.protect_arrears),
          Boolean(dto.direct_release),
        ],
      );
      await this.auditChange(manager, actor, companyId, row, 'requested');
      return row;
    });
  }

  async decide(
    actor: AuthenticatedUser,
    periodId: number,
    id: number,
    dto: DecidePayrollWageAdjustmentDto,
  ) {
    const companyId = await this.company(actor, ['payroll:inputs-approve']);
    const memberId = this.access.ensureActorMembershipId(actor);
    const reason = dto.reason.trim();
    if (!reason)
      throw new BadRequestException('Enter the reason for your decision.');
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [row] = await manager.query<AdjustmentRow[]>(
        `
        SELECT *,review_on::text,release_due_on::text
        FROM payroll_wage_adjustments WHERE company_id = $1 AND period_id = $2 AND id = $3
      `,
        [companyId, periodId, id],
      );
      if (!row) throw new NotFoundException('Wage adjustment not found.');
      if (row.requested_by === memberId)
        throw new ForbiddenException(
          'An independent approver must make this decision.',
        );
      if (row.status === dto.decision) return row;
      const period = await this.period(manager, companyId, periodId);
      if (!row.direct_release) this.requireUnlocked(period);
      await this.requireOtherEmployee(
        manager,
        companyId,
        row.employee_id,
        memberId,
      );
      if (row.run_id || row.status === 'CANCELLED')
        throw new ConflictException(
          'This adjustment can no longer be changed.',
        );
      if (row.direct_release && dto.decision === 'CANCELLED') {
        const [receipt] = await manager.query<{ id: number }[]>(
          'SELECT id FROM payroll_wage_release_receipts WHERE company_id=$1 AND release_id=$2 LIMIT 1',
          [companyId, row.id],
        );
        if (receipt)
          throw new ConflictException(
            'This release has payment history. Reconcile the payment against the approved release.',
          );
      }
      if (dto.decision === 'APPROVED' && row.policy_id)
        await this.assertHoldPolicy(manager, period, row);
      if (dto.decision === 'APPROVED')
        await this.requireEvidence(
          manager,
          companyId,
          row.employee_id,
          row.evidence_id,
        );
      if (dto.decision === 'APPROVED' && row.source_hold_id)
        await this.releaseCapacity(
          manager,
          companyId,
          period,
          row.employee_id,
          row.currency,
          row.source_hold_id,
          cents(row.value),
          row.direct_release,
        );
      const [saved] = await manager.query<AdjustmentRow[]>(
        `
        WITH change AS (UPDATE payroll_wage_adjustments SET status = $4::varchar, decided_by = $5,
          decision_reason = $6, decided_at = now(),
          posted_amount = CASE WHEN direct_release AND $4::varchar='APPROVED' THEN value END
          WHERE company_id = $1 AND period_id = $2 AND id = $3 RETURNING *) SELECT * FROM change
      `,
        [companyId, periodId, id, dto.decision, memberId, reason],
      );
      await this.auditChange(
        manager,
        actor,
        companyId,
        saved,
        dto.decision.toLowerCase(),
      );
      return saved;
    });
  }

  async recordNotice(
    actor: AuthenticatedUser,
    periodId: number,
    id: number,
    dto: WageHoldNoticeDto,
    review = false,
  ) {
    const companyId = await this.company(actor, ['payroll:inputs-approve']);
    const memberId = this.access.ensureActorMembershipId(actor);
    const reference = dto.reference.trim();
    if (!reference || dto.delivered_on > payrollBusinessDate())
      throw new BadRequestException(
        'Enter the delivery evidence and an actual delivery date.',
      );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [row] = await manager.query<
        (AdjustmentRow & {
          recorded_on: string | null;
          recorded_reference: string | null;
        })[]
      >(
        `
        SELECT *,CASE WHEN $4 THEN reviewed_on ELSE employee_notice_on END::text AS recorded_on,
          CASE WHEN $4 THEN review_reference ELSE employee_notice_reference END AS recorded_reference
        FROM payroll_wage_adjustments WHERE (company_id,period_id,id)=($1,$2,$3)
      `,
        [companyId, periodId, id, review],
      );
      if (!row || row.source_hold_id)
        throw new NotFoundException('Salary hold not found.');
      await this.requireOtherEmployee(
        manager,
        companyId,
        row.employee_id,
        memberId,
      );
      if (row.status !== 'APPROVED' || row.requested_by === memberId)
        throw new ForbiddenException(
          'An independent reviewer must record the evidence for an approved hold.',
        );
      if (row.recorded_on) {
        if (
          row.recorded_on === dto.delivered_on &&
          row.recorded_reference === reference
        )
          return row;
        throw new ConflictException('This hold evidence was already recorded.');
      }
      const [saved] = await manager.query<AdjustmentRow[]>(
        `
        WITH change AS (UPDATE payroll_wage_adjustments SET
          employee_notice_on=CASE WHEN $6 THEN employee_notice_on ELSE $4 END,
          employee_notice_reference=CASE WHEN $6 THEN employee_notice_reference ELSE $5 END,
          reviewed_on=CASE WHEN $6 THEN $4 ELSE reviewed_on END,
          review_reference=CASE WHEN $6 THEN $5 ELSE review_reference END
          WHERE (company_id,period_id,id)=($1,$2,$3) RETURNING *)
        SELECT *,employee_notice_on::text,reviewed_on::text FROM change
      `,
        [companyId, periodId, id, dto.delivered_on, reference, review],
      );
      await this.auditChange(
        manager,
        actor,
        companyId,
        saved,
        review ? 'reviewed' : 'employee_notice_delivered',
      );
      return saved;
    });
  }

  async recordDirectReceipt(
    actor: AuthenticatedUser,
    periodId: number,
    id: number,
    dto: DirectWageReleaseReceiptDto,
  ) {
    const companyId = await this.company(actor, ['payroll:payments-confirm']);
    const memberId = this.access.ensureActorMembershipId(actor);
    const reference = dto.reference.trim().toUpperCase();
    const evidence = dto.evidence.trim();
    const amount = cents(dto.amount);
    if (
      !reference ||
      !evidence ||
      amount <= 0n ||
      dto.paid_on > payrollBusinessDate() ||
      (dto.failed && dto.reverses_id)
    )
      throw new BadRequestException(
        'Enter an actual payment date, positive amount and verified receipt evidence.',
      );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [row] = await manager.query<AdjustmentRow[]>(
        `
        SELECT * FROM payroll_wage_adjustments
        WHERE (company_id,period_id,id)=($1,$2,$3) AND direct_release AND status='APPROVED'
      `,
        [companyId, periodId, id],
      );
      if (!row)
        throw new NotFoundException('Approved direct wage release not found.');
      await this.requireOtherEmployee(
        manager,
        companyId,
        row.employee_id,
        memberId,
      );
      if (row.requested_by === memberId || row.decided_by === memberId)
        throw new ForbiddenException(
          'Treasury confirmation requires a separate user.',
        );
      const [existing] = await manager.query<
        {
          release_id: number;
          amount: string;
          paid_on: string;
          evidence: string;
          reversed_id: number | null;
          failed: boolean;
        }[]
      >(
        `
        SELECT *,paid_on::text FROM payroll_wage_release_receipts WHERE company_id=$1 AND reference=$2
      `,
        [companyId, reference],
      );
      if (existing) {
        if (
          existing.release_id === id &&
          cents(existing.amount) === amount &&
          existing.paid_on === dto.paid_on &&
          existing.evidence === evidence &&
          existing.reversed_id === (dto.reverses_id ?? null) &&
          existing.failed === Boolean(dto.failed)
        )
          return row;
        throw new ConflictException(
          'This Treasury evidence reference is already in use.',
        );
      }
      if (row.decided_at && dto.paid_on < payrollBusinessDate(row.decided_at))
        throw new BadRequestException(
          'Use a date on or after the release approval.',
        );
      let debit: string | undefined;
      let credit: string | undefined;
      if (dto.reverses_id) {
        const [original] = await manager.query<
          {
            amount: string;
            paid_on: string;
            debit_account: string;
            credit_account: string;
          }[]
        >(
          `
          SELECT p.amount,p.paid_on::text,p.debit_account,p.credit_account FROM payroll_wage_release_receipts p
          WHERE (p.company_id,p.release_id,p.id)=($1,$2,$3) AND p.reversed_id IS NULL AND NOT p.failed
            AND NOT EXISTS(SELECT 1 FROM payroll_wage_release_receipts r WHERE r.reversed_id=p.id)
        `,
          [companyId, id, dto.reverses_id],
        );
        if (
          !original ||
          amount !== cents(original.amount) ||
          dto.paid_on < original.paid_on
        )
          throw new ConflictException(
            'Reverse one unreversed receipt in full on or after its payment date.',
          );
        debit = original.credit_account;
        credit = original.debit_account;
      } else if (!dto.failed) {
        const [duplicate] = await manager.query<unknown[]>(
          `
          SELECT 1 FROM payroll_settlement_entries p
            WHERE p.company_id=$1 AND p.target='salary:'||$2::int AND p.kind='SETTLEMENT'
              AND upper(btrim(p.reference))=$3 AND p.settlement_date=$4
          UNION ALL SELECT 1 FROM payroll_exit_settlement_payments p
            JOIN payroll_exit_settlements s ON (s.company_id,s.id)=(p.company_id,p.settlement_id)
            WHERE (p.company_id,s.employee_id)=($1,$2) AND p.kind='PAYMENT'
              AND upper(btrim(p.reference))=$3 AND p.paid_on=$4
          LIMIT 1
        `,
          [companyId, row.employee_id, reference, dto.paid_on],
        );
        if (duplicate)
          throw new ConflictException(
            'This payment evidence has already been recorded in payroll or a final settlement.',
          );
        const [mapping] = await manager.query<
          { debit: string; credit: string }[]
        >(
          `
          SELECT d.code AS debit,c.code AS credit FROM payroll_accounting_mappings m
          JOIN payroll_gl_accounts d ON (d.company_id,d.id)=(m.company_id,m.debit_account_id)
          JOIN payroll_gl_accounts c ON (c.company_id,c.id)=(m.company_id,m.credit_account_id)
          WHERE m.company_id=$1 AND m.posting_event='NET_SALARY_PAYMENT'
            AND d.status='ACTIVE' AND d.account_type='LIABILITY' AND c.status='ACTIVE' AND c.account_type IN ('BANK','ASSET')
        `,
          [companyId],
        );
        if (!mapping)
          throw new ConflictException(
            'Configure the active salary payable and cash accounts for net salary payments.',
          );
        ({ debit, credit } = mapping);
      }
      const paid =
        cents(row.paid_amount) +
        (dto.failed ? 0n : dto.reverses_id ? -amount : amount);
      if (
        paid < 0n ||
        paid > cents(row.posted_amount) ||
        (dto.failed &&
          cents(row.paid_amount) + amount > cents(row.posted_amount))
      )
        throw new ConflictException(
          'The receipt exceeds the approved unpaid release balance.',
        );
      const [receipt] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_wage_release_receipts
          (company_id,employee_id,release_id,paid_on,amount,reference,evidence,reversed_id,confirmed_by,failed,debit_account,credit_account)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id
      `,
        [
          companyId,
          row.employee_id,
          id,
          dto.paid_on,
          money(amount),
          reference,
          evidence,
          dto.reverses_id ?? null,
          memberId,
          Boolean(dto.failed),
          debit ?? null,
          credit ?? null,
        ],
      );
      await manager.query(
        'UPDATE payroll_wage_adjustments SET paid_amount=$3 WHERE company_id=$1 AND id=$2',
        [companyId, id, money(paid)],
      );
      await this.reconcileHeldLeave(
        manager,
        companyId,
        row.employee_id,
        [row.source_hold_id!],
        dto.paid_on,
        reference,
      );
      await this.audit.log(
        {
          actor,
          companyId,
          entityType: 'PAYROLL_WAGE_ADJUSTMENT',
          entityId: id,
          action: dto.failed
            ? 'payroll.wage_release.failed'
            : dto.reverses_id
              ? 'payroll.wage_release.reversed'
              : 'payroll.wage_release.paid',
          summary: {
            receipt_id: receipt.id,
            amount: money(amount),
            paid_on: dto.paid_on,
            reference,
            reverses_id: dto.reverses_id ?? null,
          },
        },
        manager,
      );
      return { ...row, paid_amount: money(paid) };
    });
  }

  private async requireOtherEmployee(
    manager: EntityManager,
    companyId: number,
    id: number,
    memberId: number,
  ) {
    const employee = await manager.getRepository(Employee).findOne({
      where: { company_id: companyId, id },
      select: {
        id: true,
        company_id: true,
        primary_branch_id: true,
        company_user_id: true,
      },
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    if (employee.company_user_id === memberId)
      throw new ForbiddenException(
        'A different payroll officer must manage this employee’s wage adjustment.',
      );
    return employee;
  }

  private async assertHoldPolicy(
    manager: EntityManager,
    period: PayrollPeriod,
    input: {
      employee_id: number;
      policy_id?: number | null;
      review_on?: string | null;
      release_due_on?: string | null;
      protect_arrears?: boolean;
      evidence_id?: number | null;
      entry_mode: 'AMOUNT' | 'PERCENTAGE';
      value: string;
    },
  ) {
    if (!input.policy_id || !input.review_on || !input.release_due_on)
      throw new BadRequestException(
        'Select an approved wage hold rule and enter review and release dates.',
      );
    const employee = await manager
      .getRepository(Employee)
      .findOneByOrFail({ company_id: period.companyId, id: input.employee_id });
    const branch = await employeeBranchPayrollJurisdiction(
      manager,
      employee,
      period.endDate,
    );
    if (branch.problem) throw new ConflictException(branch.problem);
    const settings = branch.jurisdiction
      ? undefined
      : await manager
          .getRepository(PayrollSettings)
          .findOneBy({ companyId: period.companyId });
    const [policy] = await manager.query<
      (HoldPolicy & { latest_release: string })[]
    >(
      `
      SELECT p.*,p.effective_from::text,($5::date+p.max_days)::text AS latest_release
      FROM payroll_wage_hold_policies p
      WHERE (p.company_id,p.id,p.jurisdiction)=($1,$2,$3) AND p.approved_by IS NOT NULL AND p.effective_from<=$4
        AND NOT EXISTS(SELECT 1 FROM payroll_wage_hold_policies n
          WHERE (n.company_id,n.jurisdiction,n.code)=(p.company_id,p.jurisdiction,p.code)
            AND n.approved_by IS NOT NULL AND n.effective_from>p.effective_from AND n.effective_from<=$4)
    `,
      [
        period.companyId,
        input.policy_id,
        branch.jurisdiction ?? settings?.jurisdictionCode,
        period.endDate,
        period.paymentDate,
      ],
    );
    if (!policy)
      throw new ConflictException(
        'Select the current approved rule for the employee’s jurisdiction.',
      );
    if (
      input.review_on > input.release_due_on ||
      input.release_due_on < period.paymentDate ||
      input.release_due_on > policy.latest_release
    )
      throw new BadRequestException(
        'Use a review date on or before the release deadline permitted by the rule.',
      );
    if (input.release_due_on < payrollBusinessDate())
      throw new ConflictException(
        'The authorized hold has reached its release deadline. Resolve it before applying payroll.',
      );
    if (policy.evidence_required && !input.evidence_id)
      throw new BadRequestException(
        'Attach a verified supporting document required by this rule.',
      );
    if (input.protect_arrears && !policy.allow_arrears)
      throw new BadRequestException(
        'This rule requires a separate approved arrears schedule.',
      );
    if (
      input.entry_mode === 'PERCENTAGE' &&
      cents(input.value) > cents(policy.max_percent)
    )
      throw new BadRequestException(
        'The hold percentage exceeds the approved rule.',
      );
    return policy;
  }

  async apply(
    manager: EntityManager,
    period: PayrollPeriod,
    results: PayrollRunResult[],
  ) {
    const rows = await manager.query<AdjustmentRow[]>(
      `
      SELECT a.*,a.review_on::text,a.release_due_on::text,h.reference AS source_hold_reference,p.name AS source_period
      FROM payroll_wage_adjustments a
      LEFT JOIN payroll_wage_adjustments h ON h.company_id = a.company_id AND h.id = a.source_hold_id
      LEFT JOIN payroll_periods p ON p.company_id = h.company_id AND p.id = h.period_id
      WHERE a.company_id = $1 AND a.period_id = $2 AND a.status = 'APPROVED' AND NOT a.direct_release ORDER BY a.id
    `,
      [period.companyId, period.id],
    );
    const byEmployee = new Map(
      results.map((result) => [result.employeeId, result]),
    );
    for (const row of rows) {
      await this.requireEvidence(
        manager,
        period.companyId,
        row.employee_id,
        row.evidence_id,
      );
      let result = byEmployee.get(row.employee_id);
      if (!result && row.source_hold_id) {
        result = await this.releaseOnlyResult(
          manager,
          period.companyId,
          row.source_hold_id,
        );
        results.push(result);
        byEmployee.set(row.employee_id, result);
      }
      if (
        !result ||
        result.currency !== row.currency ||
        result.finalSettlementId
      )
        throw new ConflictException(
          `Wage adjustment ${row.reference} requires an eligible regular payroll result in its currency.`,
        );
      const snapshot = (result.wageAdjustment ??= {
        hold: null,
        releases: [],
        payable: result.netSalary,
      });
      if (row.source_hold_id) {
        snapshot.releases.push({
          id: row.id,
          holdId: row.source_hold_id,
          amount: row.value,
          reference: row.reference,
          holdReference: row.source_hold_reference ?? undefined,
          originalPeriod: row.source_period ?? undefined,
        });
      } else {
        const policy = row.policy_id
          ? await this.assertHoldPolicy(manager, period, row)
          : null;
        const protectedArrears = (result.arrears ?? []).reduce(
          (sum, item) => sum + cents(item.amount),
          0n,
        );
        if (protectedArrears > 0n && !row.protect_arrears)
          throw new ConflictException(
            `Wage hold ${row.reference} requires an approved arrears allocation or revised schedule.`,
          );
        const eligible = cents(result.netSalary) - protectedArrears;
        const held =
          row.entry_mode === 'PERCENTAGE'
            ? PayrollMoney.multiplyPercent(money(eligible), row.value)
            : row.value;
        const limit = policy
          ? cents(
              PayrollMoney.multiplyPercent(money(eligible), policy.max_percent),
            )
          : eligible;
        if (cents(held) <= 0n || cents(held) > limit)
          throw new ConflictException(
            `Wage hold ${row.reference} exceeds the approved hold limit after reserving wages due now.`,
          );
        snapshot.hold = {
          id: row.id,
          amount: held,
          reference: row.reference,
          ...(row.release_due_on && { releaseDueOn: row.release_due_on }),
          ...(protectedArrears > 0n && {
            protectedArrears: money(protectedArrears),
          }),
        };
      }
      snapshot.payable = money(
        cents(result.netSalary) -
          cents(snapshot.hold?.amount) +
          snapshot.releases.reduce(
            (total, release) => total + cents(release.amount),
            0n,
          ),
      );
    }
  }

  private async releaseOnlyResult(
    manager: EntityManager,
    companyId: number,
    holdId: number,
  ): Promise<PayrollRunResult> {
    const [original] = await manager.query<{ data: PayrollRunResult }[]>(
      `SELECT result.data
       FROM payroll_wage_adjustments h JOIN payroll_runs r ON r.company_id = h.company_id AND r.id = h.run_id
       CROSS JOIN LATERAL jsonb_array_elements(r.results) AS result(data)
       WHERE h.company_id = $1 AND h.id = $2 AND result.data ->> 'employeeId' = h.employee_id::text`,
      [companyId, holdId],
    );
    const [opening] = original
      ? []
      : await manager.query<
          Pick<
            PayrollRunResult,
            | 'employeeId'
            | 'currency'
            | 'enrollmentId'
            | 'compensationVersionId'
            | 'compensationVersionIds'
          >[]
        >(
          `
      SELECT h.employee_id AS "employeeId", h.currency, e.id AS "enrollmentId",
        e.compensation_version_id AS "compensationVersionId", ARRAY[e.compensation_version_id] AS "compensationVersionIds"
      FROM payroll_wage_adjustments h JOIN LATERAL (
        SELECT id,compensation_version_id FROM employee_payroll_enrollments
        WHERE (company_id,employee_id)=(h.company_id,h.employee_id) AND compensation_version_id IS NOT NULL
        ORDER BY id DESC LIMIT 1
      ) e ON true WHERE (h.company_id,h.id)=($1,$2) AND h.opening_obligation_line_id IS NOT NULL`,
          [companyId, holdId],
        );
    if (!original && !opening)
      throw new ConflictException(
        'Use a direct Treasury release for an opening wage hold without a payroll enrollment.',
      );
    const source = original?.data ?? opening;
    return {
      employeeId: source.employeeId,
      enrollmentId: source.enrollmentId,
      compensationVersionId: source.compensationVersionId,
      compensationVersionIds: source.compensationVersionIds,
      currency: source.currency,
      basicSalary: '0.00',
      grossSalary: '0.00',
      totalDeductions: '0.00',
      netSalary: '0.00',
      employerContributions: '0.00',
      lines: [],
      journal: [],
      recoveries: [],
      report: original?.data.report
        ? {
            identity: {
              ...original.data.report.identity,
              monthlyBasic: '0.00',
            },
            taxableIncome: '0.00',
            statutory: [],
            components: {},
            corrections: [],
          }
        : undefined,
    };
  }

  async post(manager: EntityManager, run: PayrollRun) {
    const pending = await manager.query<unknown[]>(
      `
      SELECT 1 FROM payroll_wage_adjustments WHERE company_id = $1 AND period_id = $2 AND NOT direct_release
        AND (status='REQUESTED' OR (status='APPROVED' AND policy_id IS NOT NULL AND employee_notice_on IS NULL)) LIMIT 1
    `,
      [run.companyId, run.periodId],
    );
    if (pending.length)
      throw new ConflictException(
        'Decide pending wage adjustments and record required employee notice before locking payroll.',
      );
    for (const result of run.results) {
      const adjustment = result.wageAdjustment;
      if (!adjustment) continue;
      for (const item of [
        ...(adjustment.hold ? [adjustment.hold] : []),
        ...adjustment.releases,
      ]) {
        const [posted] = await manager.query<{ id: number }[]>(
          `
          WITH change AS (UPDATE payroll_wage_adjustments SET run_id = $4, posted_amount = $5
           WHERE company_id = $1 AND period_id = $2 AND id = $3 AND status = 'APPROVED'
             AND run_id IS NULL RETURNING id) SELECT id FROM change
        `,
          [run.companyId, run.periodId, item.id, run.id, item.amount],
        );
        if (!posted)
          throw new ConflictException(
            'An approved wage adjustment changed before payroll was locked.',
          );
      }
    }
  }

  async reconcileReleasePayments(
    manager: EntityManager,
    run: PayrollRun,
    result: PayrollRunResult,
    settled: bigint,
  ) {
    const adjustment = result.wageAdjustment;
    if (!adjustment?.releases.length) return;
    let remainder =
      settled - (cents(result.netSalary) - cents(adjustment.hold?.amount));
    if (remainder < 0n) remainder = 0n;
    for (const release of adjustment.releases) {
      const planned = cents(release.amount);
      const paid = remainder < planned ? remainder : planned;
      await manager.query(
        `UPDATE payroll_wage_adjustments SET paid_amount = $4
        WHERE company_id = $1 AND run_id = $2 AND id = $3`,
        [run.companyId, run.id, release.id, money(paid)],
      );
      remainder -= paid;
    }
  }

  async reconcileHeldLeave(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    holdIds: number[],
    date: string,
    reference: string,
  ) {
    if (!holdIds.length) return;
    await manager.query(
      `
      WITH hold_status AS (
        SELECT h.run_id,(slip.payment_status='PAID' OR (slip.wage_adjustment->>'payable')::numeric=0)
          AND h.posted_amount <= COALESCE((SELECT SUM(release.paid_amount) FROM payroll_wage_adjustments release
            WHERE release.company_id=h.company_id AND release.source_hold_id=h.id),0) AS fully_paid
        FROM payroll_wage_adjustments h JOIN published_payslips slip ON slip.company_id=h.company_id
          AND slip.payroll_run_id=h.run_id AND slip.employee_id=h.employee_id
        WHERE h.company_id=$1 AND h.employee_id=$2 AND h.id=ANY($3::int[]) AND h.source_hold_id IS NULL
      )
      UPDATE leave_encashment_requests leave SET
        payment_status=CASE WHEN state.fully_paid THEN 'PAID' ELSE 'IN_PAYROLL' END,
        payment_confirmed_via=CASE WHEN state.fully_paid THEN 'payroll' END,
        paid_at=CASE WHEN state.fully_paid THEN COALESCE(leave.paid_at,$4::timestamp) END,
        payment_reference=CASE WHEN state.fully_paid THEN COALESCE(leave.payment_reference,$5) END,
        payment_synced_at=now(),updated_at=now()
      FROM hold_status state WHERE leave.company_id=$1 AND leave.employee_id=$2 AND leave.payroll_run_id=state.run_id
        AND leave.internal_payroll_period_id IS NOT NULL
    `,
      [companyId, employeeId, holdIds, date, reference],
    );
  }

  private async releaseCapacity(
    manager: EntityManager,
    companyId: number,
    period: PayrollPeriod,
    employeeId: number,
    currency: string,
    holdId: number,
    requested: bigint,
    direct: boolean,
  ) {
    const [hold] = await manager.query<
      { posted_amount: string; reserved: string }[]
    >(
      `
      SELECT h.posted_amount, COALESCE((SELECT SUM(r.value) FROM payroll_wage_adjustments r
        WHERE r.company_id = h.company_id AND r.source_hold_id = h.id AND r.status = 'APPROVED'), 0) AS reserved
      FROM payroll_wage_adjustments h JOIN payroll_periods p ON p.company_id = h.company_id AND p.id = h.period_id
      WHERE h.company_id = $1 AND h.id = $2 AND h.employee_id = $3 AND h.currency = $4
        AND h.source_hold_id IS NULL AND h.posted_amount IS NOT NULL AND ($6::boolean OR p.end_date < $5::date)
    `,
      [companyId, holdId, employeeId, currency, period.startDate, direct],
    );
    if (!hold || requested > cents(hold.posted_amount) - cents(hold.reserved))
      throw new ConflictException(
        'Select a posted hold for this employee with enough unreserved balance in a prior period.',
      );
  }

  private async period(manager: EntityManager, companyId: number, id: number) {
    const period = await manager
      .getRepository(PayrollPeriod)
      .findOneBy({ companyId, id });
    if (!period) throw new NotFoundException('Payroll period not found.');
    return period;
  }

  private async requireEvidence(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    id?: number | null,
  ) {
    if (
      id &&
      !(await manager.getRepository(Document).existsBy({
        id,
        company_id: companyId,
        entity_id: employeeId,
        entity_type: DocumentEntityTypeEnum.EMPLOYEE,
        is_verified: true,
      }))
    )
      throw new BadRequestException(
        'Choose a verified supporting document for this employee.',
      );
  }

  private requireUnlocked(period: PayrollPeriod) {
    if (
      period.status === PayrollPeriodStatusEnum.LOCKED ||
      period.status === PayrollPeriodStatusEnum.CLOSED
    )
      throw new ConflictException('Choose an unlocked payroll period.');
  }

  private auditChange(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    row: AdjustmentRow,
    event: string,
  ) {
    return this.audit.log(
      {
        actor,
        companyId,
        action: `payroll.wage_adjustment.${event}`,
        entityType: 'PAYROLL_WAGE_ADJUSTMENT',
        entityId: row.id,
        summary: {
          periodId: row.period_id,
          employeeId: row.employee_id,
          sourceHoldId: row.source_hold_id,
          policyId: row.policy_id,
          reviewOn: row.review_on,
          releaseDueOn: row.release_due_on,
          employeeNoticeOn: row.employee_notice_on,
          employeeNoticeReference: row.employee_notice_reference,
          reviewedOn: row.reviewed_on,
          reviewReference: row.review_reference,
          directRelease: row.direct_release,
        },
      },
      manager,
    );
  }
}
