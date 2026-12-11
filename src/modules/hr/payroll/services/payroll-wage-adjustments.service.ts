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
  RequestPayrollWageAdjustmentDto,
} from '../dto/payroll-wage-adjustment.dto';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type {
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import { PayrollPeriodStatusEnum } from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollMoney } from './payroll-money.util';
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
};

export type WageAdjustmentSnapshot = {
  hold: { id: number; amount: string; reference: string } | null;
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
     WHERE h.company_id = $1 AND h.id = ANY($2::int[]) AND h.source_hold_id IS NULL AND h.run_id IS NOT NULL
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
    ]);
    await this.period(this.db.manager, companyId, periodId);
    return this.db.query<AdjustmentRow[]>(
      `
      SELECT a.*, concat_ws(' ', e.first_name, e.middle_name, e.last_name) AS employee_name,
        p.name AS period_name, p.start_date::text AS effective_from, p.end_date::text AS effective_to,
        source.reference AS source_hold_reference,
        CASE WHEN a.source_hold_id IS NULL AND a.run_id IS NOT NULL
          THEN a.posted_amount - COALESCE((SELECT SUM(r.paid_amount) FROM payroll_wage_adjustments r
            WHERE r.company_id = a.company_id AND r.source_hold_id = a.id), 0)
        END AS outstanding,
        CASE WHEN a.source_hold_id IS NULL AND a.run_id IS NOT NULL
          THEN a.posted_amount - COALESCE((SELECT SUM(r.value) FROM payroll_wage_adjustments r
            WHERE r.company_id = a.company_id AND r.source_hold_id = a.id AND r.status = 'APPROVED'), 0)
        END AS available_to_release
      FROM payroll_wage_adjustments a
      JOIN payroll_periods p ON p.id = a.period_id AND p.company_id = a.company_id
      JOIN employees e ON e.id = a.employee_id AND e.company_id = a.company_id
      LEFT JOIN payroll_wage_adjustments source ON source.id = a.source_hold_id AND source.company_id = a.company_id
      WHERE a.company_id = $1 AND (a.period_id = $2 OR (a.source_hold_id IS NULL AND a.run_id IS NOT NULL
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
      (dto.mode === 'PERCENTAGE' && (dto.source_hold_id || value > 10_000n))
    ) {
      throw new BadRequestException(
        'Provide a valid amount, reason, reference and approval evidence.',
      );
    }
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [existing] = await manager.query<AdjustmentRow[]>(
        'SELECT * FROM payroll_wage_adjustments WHERE company_id = $1 AND reference = $2',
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
          existing.source_hold_id === (dto.source_hold_id ?? null)
        )
          return existing;
        throw new ConflictException(
          'This wage adjustment reference is already in use.',
        );
      }
      const period = await this.period(manager, companyId, periodId);
      this.requireUnlocked(period);
      if (
        !(await manager
          .getRepository(Employee)
          .existsBy({ company_id: companyId, id: dto.employee_id }))
      )
        throw new NotFoundException('Employee not found.');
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
          entry_mode, value, currency, reference, reason, authority_reference, requested_by, evidence_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *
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
        SELECT * FROM payroll_wage_adjustments WHERE company_id = $1 AND period_id = $2 AND id = $3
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
      this.requireUnlocked(period);
      if (row.run_id || row.status === 'CANCELLED')
        throw new ConflictException(
          'This adjustment can no longer be changed.',
        );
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
        );
      const [saved] = await manager.query<AdjustmentRow[]>(
        `
        WITH change AS (UPDATE payroll_wage_adjustments SET status = $4, decided_by = $5,
          decision_reason = $6, decided_at = now()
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

  async apply(
    manager: EntityManager,
    period: PayrollPeriod,
    results: PayrollRunResult[],
  ) {
    const rows = await manager.query<AdjustmentRow[]>(
      `
      SELECT a.*, h.reference AS source_hold_reference, p.name AS source_period
      FROM payroll_wage_adjustments a
      LEFT JOIN payroll_wage_adjustments h ON h.company_id = a.company_id AND h.id = a.source_hold_id
      LEFT JOIN payroll_periods p ON p.company_id = h.company_id AND p.id = h.period_id
      WHERE a.company_id = $1 AND a.period_id = $2 AND a.status = 'APPROVED' ORDER BY a.id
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
        const held =
          row.entry_mode === 'PERCENTAGE'
            ? PayrollMoney.multiplyPercent(result.netSalary, row.value)
            : row.value;
        if (cents(held) <= 0n || cents(held) > cents(result.netSalary))
          throw new ConflictException(
            `Wage hold ${row.reference} must be positive and cannot exceed earned net pay.`,
          );
        snapshot.hold = { id: row.id, amount: held, reference: row.reference };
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
    if (!original)
      throw new ConflictException(
        'The original wage hold has no locked payroll result.',
      );
    const source = original.data;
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
      report: source.report
        ? {
            identity: { ...source.report.identity, monthlyBasic: '0.00' },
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
      SELECT 1 FROM payroll_wage_adjustments WHERE company_id = $1 AND period_id = $2 AND status = 'REQUESTED' LIMIT 1
    `,
      [run.companyId, run.periodId],
    );
    if (pending.length)
      throw new ConflictException(
        'Decide pending wage adjustments before locking payroll.',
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

  private async releaseCapacity(
    manager: EntityManager,
    companyId: number,
    period: PayrollPeriod,
    employeeId: number,
    currency: string,
    holdId: number,
    requested: bigint,
  ) {
    const [hold] = await manager.query<
      { posted_amount: string; reserved: string }[]
    >(
      `
      SELECT h.posted_amount, COALESCE((SELECT SUM(r.value) FROM payroll_wage_adjustments r
        WHERE r.company_id = h.company_id AND r.source_hold_id = h.id AND r.status = 'APPROVED'), 0) AS reserved
      FROM payroll_wage_adjustments h JOIN payroll_periods p ON p.company_id = h.company_id AND p.id = h.period_id
      WHERE h.company_id = $1 AND h.id = $2 AND h.employee_id = $3 AND h.currency = $4
        AND h.source_hold_id IS NULL AND h.run_id IS NOT NULL AND p.end_date < $5::date
    `,
      [companyId, holdId, employeeId, currency, period.startDate],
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
        },
      },
      manager,
    );
  }
}
