import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource, EntityManager } from 'typeorm';
import { NotificationsService } from '../../../notifications/notifications.service';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { Document } from '../../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../../documents/enums/document-entity-type.enum';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  DecideEmployeeDeductionDto,
  DraftDeductionCategoryDto,
  DraftEmployeeDeductionDto,
  EmployeeDeductionResponseDto,
  PayDeductionRefundDto,
  SubmitDeductionRefundDto,
} from '../dto/employee-deduction.dto';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import type { PayrollRun } from '../entities/payroll-run.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  PayrollRecordStatusEnum,
  SalaryComponentCategoryEnum,
} from '../payroll.enums';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney as Money } from './payroll-money.util';
import { payrollBusinessDate } from './payroll-setup.helpers';

type Category = DraftDeductionCategoryDto & {
  id: number;
  status: 'DRAFT' | 'APPROVED' | 'RETIRED';
  prepared_by: number;
  version: number;
};

type Deduction = DraftEmployeeDeductionDto & {
  id: number;
  status:
    | 'DRAFT'
    | 'SUBMITTED'
    | 'APPROVED'
    | 'SUSPENDED'
    | 'DISPUTED'
    | 'REJECTED'
    | 'CANCELLED'
    | 'WAIVED';
  prepared_by: number;
  version: number;
  approved_by: number | null;
  acknowledged_at: Date | null;
  notified_on: string | null;
};

export type PayrollDeductionApplication = {
  deductionId: number;
  categoryCode: string;
  componentCode: string;
  name: string;
  amount: string;
  outstandingAfter?: string;
};

type DeductionRegisterRow = Deduction & {
  employee_no: string;
  employee_name: string;
  category_code: string;
  category_name: string;
  period_name: string;
  collected: string;
  reserved: string;
  outstanding: string;
  refunded: string;
};

type Refund = {
  id: number;
  deduction_id: number;
  run_id: number | null;
  settlement_id: number | null;
  status: 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'PAID';
  amount: string;
  reason: string;
  reference: string | null;
  evidence: string | null;
  prepared_by: number;
  approved_by: number | null;
  paid_on: string | null;
  version: number;
};

const deductionActions = {
  submit: {
    from: ['DRAFT'],
    to: 'SUBMITTED',
    permission: 'payroll:deductions-prepare',
  },
  approve: {
    from: ['SUBMITTED'],
    to: 'APPROVED',
    permission: 'payroll:deductions-approve',
  },
  reject: {
    from: ['SUBMITTED', 'DISPUTED'],
    to: 'REJECTED',
    permission: 'payroll:deductions-approve',
  },
  suspend: {
    from: ['APPROVED'],
    to: 'SUSPENDED',
    permission: 'payroll:deductions-approve',
  },
  resume: {
    from: ['SUSPENDED', 'DISPUTED'],
    to: 'APPROVED',
    permission: 'payroll:deductions-approve',
  },
  cancel: {
    from: ['DRAFT', 'SUBMITTED'],
    to: 'CANCELLED',
    permission: 'payroll:deductions-prepare',
  },
  waive: {
    from: ['APPROVED', 'SUSPENDED', 'DISPUTED'],
    to: 'WAIVED',
    permission: 'payroll:deductions-adjust',
  },
} as const;

export type DeductionAction = keyof typeof deductionActions;

@Injectable()
export class EmployeeDeductionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async categories(actor: AuthenticatedUser) {
    const company = this.access.ensureActorCompanyId(actor);
    return this.dataSource.query<Category[]>(
      `SELECT * FROM payroll_deduction_categories WHERE company_id = $1
        ORDER BY code, effective_from DESC, id DESC`,
      [company],
    );
  }

  async workspace(
    actor: AuthenticatedUser,
    page: number,
    status?: string,
    limit = 50,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const ids = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:deductions-read']),
    );
    return this.dataSource.query<DeductionRegisterRow[]>(
      `SELECT d.*, c.code AS category_code, c.name AS category_name,
              e.employee_no,
              concat_ws(' ', e.first_name, e.last_name) AS employee_name,
              p.name AS period_name,
              (coalesce(a.collected, 0) - coalesce(f.refunded, 0))::text AS collected,
              coalesce(f.refunded, 0)::text AS refunded,
              coalesce(a.reserved, 0)::text AS reserved,
              (CASE WHEN d.status IN ('WAIVED', 'CANCELLED', 'REJECTED') THEN 0
                 ELSE d.amount - coalesce(a.collected, 0) + coalesce(f.refunded, 0) END)::text AS outstanding
         FROM payroll_employee_deductions d
         JOIN payroll_deduction_categories c ON c.company_id = d.company_id AND c.id = d.category_id
         JOIN employees e ON e.company_id = d.company_id AND e.id = d.employee_id
         JOIN payroll_periods p ON p.company_id = d.company_id AND p.id = d.initial_period_id
         LEFT JOIN LATERAL (
           SELECT sum(amount) FILTER (WHERE collected) AS collected,
                  sum(amount) FILTER (WHERE NOT collected) AS reserved
           FROM (
             SELECT company_id, deduction_id, amount, collected FROM payroll_deduction_allocations
             UNION ALL
             SELECT company_id, deduction_id, amount, collected FROM payroll_exit_office_allocations
           ) allocations
           WHERE company_id = d.company_id AND deduction_id = d.id
         ) a ON true
         LEFT JOIN LATERAL (
           SELECT sum(amount) AS refunded FROM payroll_deduction_refunds r
            WHERE r.company_id = d.company_id AND r.deduction_id = d.id AND r.status = 'PAID'
         ) f ON true
        WHERE d.company_id = $1 AND ($2::int[] IS NULL OR d.employee_id = ANY($2))
          AND ($3::text IS NULL OR d.status = $3)
        ORDER BY d.id DESC LIMIT $4 OFFSET $5`,
      [company, ids, status || null, limit, (page - 1) * limit],
    );
  }

  async exportRegister(actor: AuthenticatedUser, status?: string) {
    const rows = await this.workspace(
      narrowActorToPermissions(
        actor,
        ['payroll:deductions-read', 'payroll:runs-export'],
        true,
      ),
      1,
      status,
      10_001,
    );
    if (rows.length > 10_000)
      throw new BadRequestException(
        'Narrow the deduction register to 10,000 cases or fewer.',
      );
    await this.audit.log({
      actor,
      entityType: 'EMPLOYEE_DEDUCTION_EXPORT',
      entityId: 'register',
      action: 'employee_deduction.register_exported',
      summary: { count: rows.length, status: status ?? null },
    });
    return rows;
  }

  async options(actor: AuthenticatedUser, search: string) {
    const company = this.access.ensureActorCompanyId(actor);
    const ids = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:deductions-prepare']),
    );
    const [employees, periods] = await Promise.all([
      this.dataSource.query<{ id: number; label: string }[]>(
        `SELECT id, concat_ws(' ', employee_no, first_name, last_name) AS label
           FROM employees
          WHERE company_id = $1 AND ($2::int[] IS NULL OR id = ANY($2))
            AND concat_ws(' ', employee_no, first_name, last_name) ILIKE $3
          ORDER BY first_name, last_name, id LIMIT 50`,
        [company, ids, `%${search.trim().slice(0, 100)}%`],
      ),
      this.dataSource.query<{ id: number; label: string }[]>(
        `SELECT p.id, concat_ws(' · ', c.name, p.name, p.start_date::text) AS label
           FROM payroll_periods p JOIN payroll_calendars c ON c.company_id = p.company_id AND c.id = p.calendar_id
          WHERE p.company_id = $1 AND p.status IN ('SCHEDULED', 'OPEN', 'PROCESSING')
          ORDER BY p.start_date, p.id`,
        [company],
      ),
    ]);
    return { employees, periods };
  }

  async history(actor: AuthenticatedUser, id: number) {
    const company = this.access.ensureActorCompanyId(actor);
    const row = await this.deduction(this.dataSource.manager, company, id);
    await this.employeeScope(
      actor,
      company,
      row.employee_id,
      'payroll:deductions-read',
    );
    const [allocations, events, refunds] = await Promise.all([
      this.dataSource.query<
        Array<{
          run_id: number | null;
          settlement_id: number | null;
          period: string;
          amount: string;
          collected: boolean;
        }>
      >(
        `SELECT a.run_id, null::int AS settlement_id, p.name AS period, a.amount::text, a.collected
           FROM payroll_deduction_allocations a
           JOIN payroll_runs r ON r.id = a.run_id AND r.company_id = a.company_id
           JOIN payroll_periods p ON p.id = r.period_id AND p.company_id = r.company_id
          WHERE a.company_id = $1 AND a.deduction_id = $2
         UNION ALL
         SELECT null, a.settlement_id, s.reference, a.amount::text, a.collected
           FROM payroll_exit_office_allocations a JOIN payroll_exit_settlements s ON s.company_id = a.company_id AND s.id = a.settlement_id
          WHERE a.company_id = $1 AND a.deduction_id = $2`,
        [company, id],
      ),
      this.dataSource.getRepository(PayrollAuditLog).find({
        where: {
          companyId: company,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: String(id),
        },
        order: { createdAt: 'DESC', id: 'DESC' },
        select: { id: true, action: true, createdAt: true, summary: true },
        take: 200,
      }),
      this.dataSource.query<Refund[]>(
        `SELECT r.*, r.paid_on::text FROM payroll_deduction_refunds r WHERE r.company_id = $1 AND r.deduction_id = $2 ORDER BY r.id DESC`,
        [company, id],
      ),
    ]);
    return {
      reason: row.reason,
      evidence_id: row.evidence_id,
      consent_id: row.consent_id,
      allocations,
      events,
      refunds,
    };
  }

  async submitRefund(
    actor: AuthenticatedUser,
    id: number,
    dto: SubmitDeductionRefundDto,
  ) {
    if (
      Boolean(dto.run_id) === Boolean(dto.settlement_id) ||
      Money.toCents(dto.amount) <= 0n
    ) {
      throw new BadRequestException(
        'Select one collected deduction source and a positive refund.',
      );
    }
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const deduction = await this.deduction(manager, company, id);
      await this.employeeScope(
        actor,
        company,
        deduction.employee_id,
        'payroll:deductions-adjust',
        manager,
      );
      await this.assertRefundBalance(
        manager,
        company,
        id,
        dto.run_id ?? null,
        dto.settlement_id ?? null,
        dto.amount,
      );
      const [row] = await manager.query<Refund[]>(
        `INSERT INTO payroll_deduction_refunds (company_id,deduction_id,run_id,settlement_id,amount,reason,prepared_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING *`,
        [
          company,
          id,
          dto.run_id ?? null,
          dto.settlement_id ?? null,
          dto.amount,
          dto.reason.trim(),
          member,
        ],
      );
      if (!row)
        throw new ConflictException(
          'Resolve the existing deduction refund before preparing another.',
        );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.refund_submitted',
          summary: {
            refund_id: row.id,
            amount: row.amount,
            reason: row.reason,
          },
        },
        manager,
      );
      return row;
    });
  }

  async decideRefund(
    actor: AuthenticatedUser,
    id: number,
    refundId: number,
    approve: boolean,
    dto: DecideEmployeeDeductionDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const deduction = await this.deduction(manager, company, id);
      await this.employeeScope(
        actor,
        company,
        deduction.employee_id,
        'payroll:deductions-approve',
        manager,
      );
      const row = await this.refund(manager, company, id, refundId);
      if (row.prepared_by === member)
        throw new ForbiddenException(
          'A separate reviewer must decide the refund.',
        );
      if (row.status !== 'SUBMITTED' || dto.expected_version !== row.version)
        throw new ConflictException('The refund status or version changed.');
      if (approve) {
        await this.assertRefundBalance(
          manager,
          company,
          id,
          row.run_id,
          row.settlement_id,
          row.amount,
        );
        const [reserved] = await manager.query<unknown[]>(
          `SELECT 1 FROM payroll_deduction_allocations WHERE company_id = $1 AND deduction_id = $2 AND NOT collected
            UNION ALL SELECT 1 FROM payroll_exit_office_allocations WHERE company_id = $1 AND deduction_id = $2 AND NOT collected LIMIT 1`,
          [company, id],
        );
        if (reserved)
          throw new ConflictException(
            'Reconcile the outstanding payroll allocations before approving a refund.',
          );
        await manager.query(
          `UPDATE payroll_employee_deductions SET status = 'WAIVED', version = version + 1
          WHERE company_id = $1 AND id = $2`,
          [company, id],
        );
      }
      await manager.query(
        `UPDATE payroll_deduction_refunds SET status = $3, approved_by = $4, version = version + 1
        WHERE company_id = $1 AND id = $2`,
        [company, refundId, approve ? 'APPROVED' : 'REJECTED', member],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: approve
            ? 'employee_deduction.refund_approved'
            : 'employee_deduction.refund_rejected',
          summary: { refund_id: refundId, reason: dto.reason.trim() },
        },
        manager,
      );
      return this.refund(manager, company, id, refundId);
    });
  }

  async payRefund(
    actor: AuthenticatedUser,
    id: number,
    refundId: number,
    dto: PayDeductionRefundDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    const reference = dto.reference.trim().toUpperCase();
    if (dto.paid_on > payrollBusinessDate())
      throw new BadRequestException(
        'Refund payment evidence cannot be dated in the future.',
      );
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const deduction = await this.deduction(manager, company, id);
      await this.employeeScope(
        actor,
        company,
        deduction.employee_id,
        'payroll:payments-confirm',
        manager,
      );
      const row = await this.refund(manager, company, id, refundId);
      if (row.prepared_by === member || row.approved_by === member)
        throw new ForbiddenException(
          'A separate Treasury user must verify the refund.',
        );
      if (
        row.status === 'PAID' &&
        row.reference === reference &&
        row.paid_on === dto.paid_on &&
        row.evidence === dto.evidence.trim()
      )
        return row;
      if (row.status !== 'APPROVED' || dto.expected_version !== row.version)
        throw new ConflictException(
          'Approve the latest refund before verifying payment.',
        );
      await this.assertRefundBalance(
        manager,
        company,
        id,
        row.run_id,
        row.settlement_id,
        row.amount,
      );
      const [duplicate] = await manager.query<unknown[]>(
        'SELECT 1 FROM payroll_deduction_refunds WHERE company_id = $1 AND reference = $2',
        [company, reference],
      );
      if (duplicate)
        throw new ConflictException(
          'That refund payment reference is already recorded.',
        );
      await manager.query(
        `UPDATE payroll_deduction_refunds SET status = 'PAID', paid_by = $3, paid_on = $4, reference = $5,
        evidence = $6, version = version + 1 WHERE company_id = $1 AND id = $2`,
        [
          company,
          refundId,
          member,
          dto.paid_on,
          reference,
          dto.evidence.trim(),
        ],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.refund_paid',
          summary: { refund_id: refundId, amount: row.amount, reference },
        },
        manager,
      );
      return this.refund(manager, company, id, refundId);
    });
  }

  private async refund(
    manager: EntityManager,
    company: number,
    id: number,
    refundId: number,
  ) {
    const [row] = await manager.query<Refund[]>(
      `SELECT r.*, r.paid_on::text FROM payroll_deduction_refunds r
      WHERE r.company_id = $1 AND r.deduction_id = $2 AND r.id = $3`,
      [company, id, refundId],
    );
    if (!row) throw new NotFoundException('Deduction refund not found.');
    return row;
  }

  private async assertRefundBalance(
    manager: EntityManager,
    company: number,
    id: number,
    runId: number | null,
    settlementId: number | null,
    amount: string,
  ) {
    const [source] = await manager.query<{ amount: string }[]>(
      `SELECT amount::text FROM payroll_deduction_allocations WHERE company_id = $1 AND deduction_id = $2 AND run_id = $3 AND collected
       UNION ALL SELECT amount::text FROM payroll_exit_office_allocations WHERE company_id = $1 AND deduction_id = $2 AND settlement_id = $4 AND collected`,
      [company, id, runId, settlementId],
    );
    const [refunds] = await manager.query<{ amount: string }[]>(
      `SELECT coalesce(sum(amount), 0)::text AS amount FROM payroll_deduction_refunds
        WHERE company_id = $1 AND deduction_id = $2 AND (run_id = $3 OR settlement_id = $4) AND status = 'PAID'`,
      [company, id, runId, settlementId],
    );
    if (
      !source ||
      Money.toCents(amount) >
        Money.toCents(source.amount) - Money.toCents(refunds.amount)
    ) {
      throw new ConflictException(
        'The refund exceeds the amount collected from the original payroll deduction.',
      );
    }
  }

  async draftCategory(
    actor: AuthenticatedUser,
    dto: DraftDeductionCategoryDto,
  ) {
    const company = await this.companyScope(
      actor,
      'payroll:deductions-prepare',
    );
    const member = this.access.ensureActorMembershipId(actor);
    const basis = dto.legal_basis ?? 'WRITTEN_AUTHORITY';
    if (
      (basis === 'WRITTEN_DEBT' && !dto.requires_consent) ||
      (basis === 'LOSS_DAMAGE' &&
        (!dto.requires_document ||
          !dto.requires_consent ||
          !dto.requires_acknowledgment ||
          !dto.challenge_days ||
          Number(dto.aggregate_percent) > 25))
    ) {
      throw new BadRequestException(
        'The selected authority requires written consent or the statutory loss and damage controls.',
      );
    }
    if (dto.effective_to && dto.effective_to < dto.effective_from) {
      throw new BadRequestException(
        'The policy end date precedes the start date.',
      );
    }
    if (
      Money.toCents(dto.period_maximum) <= 0n ||
      Number(dto.aggregate_percent) <= 0 ||
      Number(dto.aggregate_percent) > 100 ||
      (dto.calculation === 'PERCENTAGE'
        ? !dto.percentage ||
          Number(dto.percentage) <= 0 ||
          Number(dto.percentage) > 100
        : dto.percentage !== undefined)
    ) {
      throw new BadRequestException(
        'Enter valid positive deduction limits and calculation settings.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      await this.requireComponent(manager, company, dto.component_code);
      const [row] = await manager.query<Category[]>(
        `INSERT INTO payroll_deduction_categories
           (company_id, code, name, description, component_code, authority_reference,
            effective_from, effective_to, calculation, percentage, period_maximum,
            aggregate_percent, protected_net, priority, requires_document, requires_consent,
            carry_forward, prepared_by, legal_basis, requires_acknowledgment, challenge_days)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         ON CONFLICT (company_id, code, effective_from) DO NOTHING RETURNING *`,
        [
          company,
          dto.code,
          dto.name.trim(),
          dto.description.trim(),
          dto.component_code,
          dto.authority_reference.trim(),
          dto.effective_from,
          dto.effective_to ?? null,
          dto.calculation,
          dto.percentage ?? null,
          dto.period_maximum,
          dto.aggregate_percent,
          dto.protected_net,
          dto.priority,
          dto.requires_document,
          dto.requires_consent,
          dto.carry_forward,
          member,
          basis,
          dto.requires_acknowledgment ?? false,
          dto.challenge_days ?? 0,
        ],
      );
      if (!row)
        throw new ConflictException('That policy version already exists.');
      await this.audit.log(
        {
          actor,
          entityType: 'DEDUCTION_CATEGORY',
          entityId: row.id,
          action: 'deduction_category.created',
        },
        manager,
      );
      return row;
    });
  }

  async decideCategory(
    actor: AuthenticatedUser,
    id: number,
    dto: DecideEmployeeDeductionDto,
    approve: boolean,
  ) {
    const company = await this.companyScope(
      actor,
      'payroll:deductions-approve',
    );
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.category(manager, company, id);
      if (
        row.version !== dto.expected_version ||
        row.status !== (approve ? 'DRAFT' : 'APPROVED')
      ) {
        throw new ConflictException(
          'The deduction policy version or status changed.',
        );
      }
      if (approve) {
        if (row.prepared_by === member)
          throw new ForbiddenException(
            'A different member must approve the policy.',
          );
        await this.requireComponent(manager, company, row.component_code);
        const [conflict] = await manager.query<unknown[]>(
          `SELECT id FROM payroll_deduction_categories
            WHERE company_id = $1 AND status = 'APPROVED'
              AND (code = $2 OR component_code = $3)
              AND daterange(effective_from, effective_to, '[]') &&
                  (SELECT daterange(effective_from, effective_to, '[]')
                     FROM payroll_deduction_categories WHERE company_id = $1 AND id = $4)`,
          [company, row.code, row.component_code, row.id],
        );
        if (conflict)
          throw new ConflictException(
            'An approved policy overlaps this category or component.',
          );
      }
      const status = approve ? 'APPROVED' : 'RETIRED';
      await manager.query(
        `UPDATE payroll_deduction_categories SET status = $3, approved_by = coalesce(approved_by, $4), version = version + 1
          WHERE company_id = $1 AND id = $2`,
        [company, id, status, member],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'DEDUCTION_CATEGORY',
          entityId: id,
          action: `deduction_category.${status.toLowerCase()}`,
          summary: { reason: dto.reason.trim() },
        },
        manager,
      );
      return this.category(manager, company, id);
    });
  }

  async draft(actor: AuthenticatedUser, dto: DraftEmployeeDeductionDto) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    await this.employeeScope(
      actor,
      company,
      dto.employee_id,
      'payroll:deductions-prepare',
    );
    const amount = Money.toCents(dto.amount);
    const installment =
      dto.installment_amount && Money.toCents(dto.installment_amount);
    if (
      amount <= 0n ||
      (typeof installment === 'bigint' &&
        (installment <= 0n || installment > amount))
    ) {
      throw new BadRequestException(
        'The amount and installment must be positive and within the case total.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const category = await this.category(manager, company, dto.category_id);
      await this.assertEligible(manager, company, category, dto);
      const [row] = await manager.query<Deduction[]>(
        `INSERT INTO payroll_employee_deductions
             (company_id, employee_id, category_id, initial_period_id, reference, reason, currency,
              amount, installment_amount, evidence_id, consent_id, prepared_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (company_id, employee_id, reference) DO NOTHING RETURNING *`,
        [
          company,
          dto.employee_id,
          dto.category_id,
          dto.initial_period_id,
          dto.reference.trim().toUpperCase(),
          dto.reason.trim(),
          dto.currency,
          dto.amount,
          dto.installment_amount ?? null,
          dto.evidence_id ?? null,
          dto.consent_id ?? null,
          member,
        ],
      );
      if (!row)
        throw new ConflictException(
          'The employee already has a deduction with that reference.',
        );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: row.id,
          action: 'employee_deduction.created',
        },
        manager,
      );
      return row;
    });
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    action: DeductionAction,
    dto: DecideEmployeeDeductionDto,
  ) {
    const operation = deductionActions[action];
    if (!operation || !Object.hasOwn(deductionActions, action)) {
      throw new BadRequestException('Unknown deduction action.');
    }
    if (!actor.permissions.includes(operation.permission)) {
      throw new ForbiddenException('This deduction action is not permitted.');
    }
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      const employee = await this.employeeScope(
        actor,
        company,
        row.employee_id,
        operation.permission,
        manager,
      );
      if (
        row.version !== dto.expected_version ||
        !(operation.from as readonly string[]).includes(row.status)
      ) {
        throw new ConflictException(
          'The deduction case version or status changed.',
        );
      }
      if (
        operation.permission === 'payroll:deductions-prepare' &&
        member !== row.prepared_by
      ) {
        throw new ForbiddenException(
          'Only the preparer may submit or cancel this case.',
        );
      }
      if (
        operation.permission !== 'payroll:deductions-prepare' &&
        member === row.prepared_by
      ) {
        throw new ForbiddenException(
          'A different member must review this case.',
        );
      }
      const target =
        action === 'resume' && !row.approved_by ? 'SUBMITTED' : operation.to;
      if (
        action === 'approve' ||
        action === 'submit' ||
        (action === 'resume' && !row.approved_by)
      ) {
        const category = await this.category(manager, company, row.category_id);
        await this.assertEligible(manager, company, category, row);
        if (
          action === 'approve' &&
          category.requires_acknowledgment &&
          !row.acknowledged_at
        ) {
          throw new ConflictException(
            'The employee must acknowledge the written deduction notice before approval.',
          );
        }
        if (action === 'approve' && category.challenge_days) {
          const [review] = await manager.query<{ elapsed: boolean }[]>(
            'SELECT $1::date >= $2::date + $3::int AS elapsed',
            [payrollBusinessDate(), row.notified_on, category.challenge_days],
          );
          if (!review.elapsed)
            throw new ConflictException(
              'The employee review period is still open.',
            );
        }
        if (
          action === 'submit' &&
          category.requires_acknowledgment &&
          !employee.company_user_id
        ) {
          throw new ConflictException(
            'An active employee account is required to deliver the deduction notice.',
          );
        }
      }
      if (action === 'waive' || action === 'suspend' || action === 'reject') {
        const [reserved] = await manager.query<unknown[]>(
          `SELECT 1 FROM payroll_deduction_allocations WHERE company_id = $1 AND deduction_id = $2 AND NOT collected
           UNION ALL SELECT 1 FROM payroll_exit_office_allocations WHERE company_id = $1 AND deduction_id = $2 AND NOT collected LIMIT 1`,
          [company, id],
        );
        if (reserved)
          throw new ConflictException(
            'Reconcile the reserved payroll allocation before changing the deduction.',
          );
      }
      await manager.query(
        `UPDATE payroll_employee_deductions
            SET status = $3, approved_by = CASE WHEN $4 THEN $5 ELSE approved_by END,
              notified_on = CASE WHEN $6 THEN $7::date ELSE notified_on END, version = version + 1
          WHERE company_id = $1 AND id = $2`,
        [
          company,
          id,
          target,
          action === 'approve',
          member,
          action === 'submit',
          payrollBusinessDate(),
        ],
      );
      if (action === 'submit' && employee.company_user_id) {
        await this.notifications.createAndPush(
          {
            company_id: company,
            receiver_company_user_id: employee.company_user_id,
            sender_company_user_id: member,
            title: 'Payroll deduction notice',
            message: 'A proposed deduction is available for you to review.',
            related_module: 'PAYROLL',
            entity_type: 'EMPLOYEE_DEDUCTION',
            entity_id: String(id),
            action_url: '/dashboard/me/finance/deductions',
            dedupe_key: `employee-deduction:${id}:submitted`,
          },
          manager,
        );
      }
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: `employee_deduction.${action}`,
          summary: {
            from: row.status,
            to: target,
            reason: dto.reason.trim(),
          },
        },
        manager,
      );
      return this.deduction(manager, company, id);
    });
  }

  async mine(actor: AuthenticatedUser) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.query<Array<Record<string, unknown>>>(
      `SELECT d.id, d.version, d.reference, d.reason, d.amount::text, d.currency, d.status,
              d.notified_on::text, d.acknowledged_at, d.dispute_reason, c.name AS category
         FROM payroll_employee_deductions d JOIN employees e ON e.company_id = d.company_id AND e.id = d.employee_id
         JOIN payroll_deduction_categories c ON c.company_id = d.company_id AND c.id = d.category_id
        WHERE d.company_id = $1 AND e.company_user_id = $2 AND d.notified_on IS NOT NULL
        ORDER BY d.id DESC LIMIT 100`,
      [company, member],
    );
  }

  async respond(
    actor: AuthenticatedUser,
    id: number,
    dto: EmployeeDeductionResponseDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      if (
        !(await manager.getRepository(Employee).existsBy({
          company_id: company,
          id: row.employee_id,
          company_user_id: member,
        }))
      )
        throw new NotFoundException('Deduction notice not found.');
      if (
        !row.notified_on ||
        row.version !== dto.expected_version ||
        !['SUBMITTED', 'APPROVED', 'SUSPENDED'].includes(row.status)
      ) {
        throw new ConflictException(
          'The deduction notice has changed or is closed.',
        );
      }
      const dispute = dto.decision === 'DISPUTE';
      if (dispute && !dto.reason?.trim())
        throw new BadRequestException('Describe what you dispute.');
      if (!dispute && row.acknowledged_at) return { recorded: true };
      await manager.query(
        `UPDATE payroll_employee_deductions
            SET status = CASE WHEN $3 THEN 'DISPUTED' ELSE status END,
                dispute_reason = CASE WHEN $3 THEN $4 ELSE dispute_reason END,
                acknowledged_at = coalesce(acknowledged_at, now()), acknowledgment_membership_id = $5,
                version = version + 1 WHERE company_id = $1 AND id = $2`,
        [company, id, dispute, dto.reason?.trim() ?? null, member],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: dispute
            ? 'employee_deduction.disputed'
            : 'employee_deduction.acknowledged',
          summary: { reason: dto.reason?.trim() ?? null },
        },
        manager,
      );
      return { recorded: true };
    });
  }

  async applications(
    manager: EntityManager,
    period: PayrollPeriod,
    employeeId: number,
    pay: {
      currency: string;
      gross: string;
      net: string;
      componentCodes: string[];
      payableThrough: string;
      lockedApplications?: PayrollDeductionApplication[];
    },
  ): Promise<PayrollDeductionApplication[]> {
    const rows = await manager.query<
      Array<
        Category &
          Pick<Deduction, 'installment_amount'> & {
            deduction_id: number;
            remaining: string;
          }
      >
    >(
      `SELECT c.*, d.id AS deduction_id, d.installment_amount,
              (d.amount - coalesce(a.reserved_or_collected, 0))::text AS remaining
         FROM payroll_employee_deductions d
         JOIN payroll_deduction_categories c ON c.id = d.category_id AND c.company_id = d.company_id
         JOIN payroll_periods initial ON initial.id = d.initial_period_id AND initial.company_id = d.company_id
         LEFT JOIN LATERAL (
           SELECT sum(amount) AS reserved_or_collected
             FROM (
               SELECT company_id, deduction_id, amount FROM payroll_deduction_allocations
               UNION ALL
               SELECT company_id, deduction_id, amount FROM payroll_exit_office_allocations
             ) allocations WHERE company_id = d.company_id AND deduction_id = d.id
         ) a ON true
        WHERE d.company_id = $1 AND d.employee_id = $2 AND d.currency = $3 AND d.status = 'APPROVED'
          AND c.status = 'APPROVED' AND c.effective_from <= $7
          AND (c.effective_to IS NULL OR c.effective_to >= $7)
          AND initial.calendar_id = $4 AND initial.sequence <= $5
          AND (initial.id = $6 OR d.installment_amount IS NOT NULL OR c.carry_forward)
            AND NOT (d.id = ANY($8::int[]))
          AND d.amount > coalesce(a.reserved_or_collected, 0)
        ORDER BY c.priority, c.id, d.id`,
      [
        period.companyId,
        employeeId,
        pay.currency,
        period.calendarId,
        period.sequence,
        period.id,
        pay.payableThrough,
        pay.lockedApplications?.map(({ deductionId }) => deductionId) ?? [],
      ],
    );
    if (!rows.length) return [];
    const gross = Money.toCents(pay.gross);
    const net = Money.toCents(pay.net);
    const aggregate = rows.reduce((limit, row) => {
      const cap = BigInt(
        new Decimal(gross.toString())
          .times(row.aggregate_percent)
          .div(100)
          .floor()
          .toFixed(),
      );
      const available = net - Money.toCents(row.protected_net);
      return minimum(limit, cap, available);
    }, net);
    const perCategory = new Map<string, bigint>();
    const components = new Map<string, SalaryComponent>();
    const result: PayrollDeductionApplication[] = [];
    let total = 0n;
    for (const item of pay.lockedApplications ?? []) {
      const amount = Money.toCents(item.amount);
      total += amount;
      perCategory.set(
        item.categoryCode,
        (perCategory.get(item.categoryCode) ?? 0n) + amount,
      );
    }
    for (const row of rows) {
      if (aggregate <= total) break;
      if (pay.componentCodes.includes(row.component_code)) {
        throw new ConflictException(
          `Deduction component ${row.component_code} already occurs in ordinary payroll inputs.`,
        );
      }
      let component = components.get(row.component_code);
      if (!component) {
        component = await this.requireComponent(
          manager,
          period.companyId,
          row.component_code,
        );
        components.set(row.component_code, component);
      }
      const used = perCategory.get(row.code) ?? 0n;
      const maximum =
        row.calculation === 'PERCENTAGE'
          ? Money.toCents(Money.multiplyPercent(pay.gross, row.percentage!))
          : Money.toCents(row.period_maximum);
      const outstanding = Money.toCents(row.remaining);
      const amount = minimum(
        aggregate - total,
        minimum(maximum, Money.toCents(row.period_maximum)) - used,
        outstanding,
        row.installment_amount
          ? Money.toCents(row.installment_amount)
          : outstanding,
      );
      if (amount <= 0n) continue;
      total += amount;
      perCategory.set(row.code, used + amount);
      result.push({
        deductionId: row.deduction_id,
        categoryCode: row.code,
        componentCode: component.code,
        name: component.name,
        amount: Money.fromCents(amount),
        outstandingAfter: Money.fromCents(outstanding - amount),
      });
    }
    return result;
  }

  async reserve(manager: EntityManager, run: PayrollRun) {
    for (const result of run.results) {
      for (const item of result.employeeDeductions ?? []) {
        await manager.query(
          `INSERT INTO payroll_deduction_allocations (company_id, deduction_id, run_id, amount, collected)
           VALUES ($1,$2,$3,$4,$5)`,
          [
            run.companyId,
            item.deductionId,
            run.id,
            item.amount,
            Money.toCents(
              result.wageAdjustment?.payable ?? result.netSalary,
            ) === 0n,
          ],
        );
      }
    }
  }

  async reconcile(
    manager: EntityManager,
    run: PayrollRun,
    employeeId: number,
    paid: boolean,
  ) {
    await manager.query(
      `UPDATE payroll_deduction_allocations a SET collected = $4
         FROM payroll_employee_deductions d
        WHERE a.company_id = $1 AND a.run_id = $2 AND d.company_id = a.company_id
          AND d.id = a.deduction_id AND d.employee_id = $3 AND a.collected <> $4`,
      [run.companyId, run.id, employeeId, paid],
    );
  }

  async assertPayableAllocations(
    manager: EntityManager,
    company: number,
    deductionIds: number[],
  ) {
    if (!deductionIds.length) return;
    const [disputed] = await manager.query<unknown[]>(
      `SELECT 1 FROM payroll_employee_deductions
        WHERE company_id = $1 AND id = ANY($2::int[]) AND status = 'DISPUTED' LIMIT 1`,
      [company, deductionIds],
    );
    if (disputed)
      throw new ConflictException(
        'Resolve the employee deduction dispute before confirming payroll payment.',
      );
  }

  async assertCollectionCanReverse(
    manager: EntityManager,
    company: number,
    employeeId: number,
    runId: number | null,
    settlementId: number | null,
  ) {
    const [reserved] = await manager.query<unknown[]>(
      `SELECT 1 FROM payroll_deduction_refunds r
        JOIN payroll_employee_deductions d ON d.company_id = r.company_id AND d.id = r.deduction_id
       WHERE r.company_id = $1 AND d.employee_id = $2 AND (r.run_id = $3 OR r.settlement_id = $4)
         AND r.status IN ('APPROVED', 'PAID') LIMIT 1`,
      [company, employeeId, runId, settlementId],
    );
    if (reserved)
      throw new ConflictException(
        'An approved deduction refund is linked to this transfer. Reconcile the source before reversing it.',
      );
  }

  private async assertEligible(
    manager: EntityManager,
    company: number,
    category: Category,
    dto: DraftEmployeeDeductionDto,
  ) {
    const period = await manager
      .getRepository(PayrollPeriod)
      .findOneBy({ companyId: company, id: dto.initial_period_id });
    if (
      !period ||
      !['SCHEDULED', 'OPEN', 'PROCESSING'].includes(period.status) ||
      category.status !== 'APPROVED' ||
      category.effective_from > period.endDate ||
      (category.effective_to && category.effective_to < period.endDate)
    ) {
      throw new ConflictException(
        'Select a payable period covered by an approved deduction policy.',
      );
    }
    if (
      (category.requires_document && !dto.evidence_id) ||
      (category.requires_consent && !dto.consent_id)
    ) {
      throw new BadRequestException(
        'The policy requires supporting evidence or written consent.',
      );
    }
    if (
      dto.evidence_id &&
      dto.consent_id &&
      dto.evidence_id === dto.consent_id
    ) {
      throw new BadRequestException(
        'Provide distinct supporting evidence and consent records.',
      );
    }
    for (const id of [dto.evidence_id, dto.consent_id]) {
      if (
        id &&
        !(await manager.getRepository(Document).existsBy({
          id,
          company_id: company,
          entity_type: DocumentEntityTypeEnum.EMPLOYEE,
          entity_id: dto.employee_id,
          is_verified: true,
        }))
      ) {
        throw new BadRequestException(
          'Evidence must be a verified document for this employee.',
        );
      }
    }
    await this.requireComponent(manager, company, category.component_code);
  }

  private async requireComponent(
    manager: EntityManager,
    company: number,
    code: string,
  ) {
    const component = await manager
      .getRepository(SalaryComponent)
      .findOneBy({ companyId: company, code });
    if (
      !component ||
      component.status !== PayrollRecordStatusEnum.ACTIVE ||
      component.category !== SalaryComponentCategoryEnum.DEDUCTION ||
      component.statutorySchemeCode ||
      component.includeInGross ||
      component.includeInPaye ||
      component.includeInPension ||
      component.includeInSdl ||
      component.includeInWcf ||
      !component.showOnPayslip
    ) {
      throw new ConflictException(
        'Select an active post-tax deduction component displayed on payslips.',
      );
    }
    return component;
  }

  private async companyScope(actor: AuthenticatedUser, permission: string) {
    const company = this.access.ensureActorCompanyId(actor);
    const ids = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, [permission]),
    );
    if (ids !== null)
      throw new ForbiddenException(
        'Company-wide authority is required to change deduction policies.',
      );
    return company;
  }

  private async employeeScope(
    actor: AuthenticatedUser,
    company: number,
    id: number,
    permission: string,
    manager = this.dataSource.manager,
  ) {
    const employee = await manager
      .getRepository(Employee)
      .findOneBy({ company_id: company, id });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.access.assertCanAccessEmployee(
      narrowActorToPermissions(actor, [permission]),
      employee,
    );
    if (
      permission !== 'payroll:deductions-read' &&
      employee.company_user_id === actor.companyMembershipId
    ) {
      throw new ForbiddenException(
        'You cannot manage a deduction for yourself.',
      );
    }
    return employee;
  }

  private async category(manager: EntityManager, company: number, id: number) {
    const [row] = await manager.query<Category[]>(
      `SELECT *, effective_from::text, effective_to::text
         FROM payroll_deduction_categories WHERE company_id = $1 AND id = $2`,
      [company, id],
    );
    if (!row) throw new NotFoundException('Deduction category not found.');
    return row;
  }

  private async deduction(manager: EntityManager, company: number, id: number) {
    const [row] = await manager.query<Deduction[]>(
      'SELECT *, notified_on::text FROM payroll_employee_deductions WHERE company_id = $1 AND id = $2',
      [company, id],
    );
    if (!row) throw new NotFoundException('Employee deduction not found.');
    return row;
  }
}

function minimum(first: bigint, ...values: bigint[]) {
  return values.reduce(
    (lowest, current) => (current < lowest ? current : lowest),
    first,
  );
}
