import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { EmployeeFinanceExitRecovery } from '../../employee-finance/entities/employee-finance-account.entities';
import { EmployeeFinanceExitRecoveryService } from '../../employee-finance/services/employee-finance-core.services';
import { Employee } from '../../employees/entities/employee.entity';
import { LeaveStatutoryService } from '../../leave/services/leave-statutory.service';
import { LeaveExitHistoryService } from '../../leave/services/leave-exit-history.service';
import { LeaveType } from '../../leave/entities/leave-type.entity';
import { OffboardingRequest } from '../../offboarding/entities/offboarding-request.entity';
import { OffboardingService } from '../../offboarding/offboarding.service';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import { OffboardingSettlementItem } from '../../offboarding/entities/offboarding-settlement-item.entity';
import { OffboardingRequestStatusEnum as CaseStatus } from '../../offboarding/enums/offboarding-request-status.enum';
import { OffboardingSettlementItemTypeEnum as Item } from '../../offboarding/enums/offboarding-settlement-item-type.enum';
import { OffboardingSettlementSourceEnum as Source } from '../../offboarding/enums/offboarding-settlement-source.enum';
import { OffboardingSettlementStatusEnum as ItemStatus } from '../../offboarding/enums/offboarding-settlement-status.enum';
import { OffboardingTypeEnum as CaseType } from '../../offboarding/enums/offboarding-type.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  FinalSettlementDecisionDto,
  FinalSettlementPaymentDto,
  FinalSettlementPolicyDto,
  PensionReferralDto,
  PrepareFinalSettlementDto,
} from '../dto/final-settlement.dto';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { PayrollRun } from '../entities/payroll-run.entity';
import { PublishedPayslip } from '../entities/published-payslip.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import { resolveEarningRules } from './payroll-earning-rules';
import {
  PayrollPeriodStatusEnum,
  SalaryComponentCategoryEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import { acceptsPeriodInput } from './employee-payroll-components.service';
import { FinalSettlementPostingService } from './final-settlement-posting.service';
import { EmployeeDeductionsService } from './employee-deductions.service';
import {
  capturePriorPayroll,
  subtractSettledPayroll,
} from './final-settlement-correction';
import {
  completedServiceYears,
  finalPayDeadline,
  mainlandIncompleteAnnualLeavePay,
  mainlandMonthlyNoticeMinimum,
  mainlandSeverance,
} from './final-settlement-rules';
import {
  finalEarnings,
  financialFingerprint,
  type FinalSettlement,
  type FinalSettlementSourceLine,
  type SettlementInputs,
} from './final-settlement-source';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollMoney as Money } from './payroll-money.util';
import { PayrollRunService } from './payroll-run.service';
import { isSubmonthly } from './payroll-statutory-pay-cycle';
import type { ReviewPaymentMonthsDto } from '../dto/payroll-run.dto';
import {
  assertPaymentMonthReviewWindow,
  type PaymentMonthAllocation,
  validatePaymentMonthAllocations,
  validatePaymentMonthEarnings,
  paymentMonthSpecial,
} from './payroll-payment-month-review';
import { employeeBranchPayrollJurisdiction } from './payroll-paye-jurisdiction';

type Policy = {
  id: number;
  company_id: number;
  effective_from: string;
  effective_to: string | null;
  authority_reference: string;
  rules: FinalSettlementPolicyDto;
  prepared_by: number;
  approved_by: number | null;
  approved_at: Date | null;
};

type Scope = { companyId: number; memberId: number };
type SettlementAction = 'submit' | 'approve' | 'reject' | 'void';
type Payment = {
  id: number;
  settlement_id: number;
  kind: FinalSettlementPaymentDto['kind'];
  amount: string;
  paid_on: string;
  reference: string;
  evidence: string;
  reverses_id: number | null;
  recorded_by?: number;
};

const preparePermission = 'payroll:exit-settlement-prepare';
const approvePermission = 'payroll:exit-settlement-approve';
const readPermission = 'payroll:exit-settlement-read';
const paymentPermission = 'payroll:exit-settlement-pay';
const policyPermission = 'payroll:exit-settlement-policy';
const openCases: CaseStatus[] = [
  CaseStatus.APPROVED,
  CaseStatus.IN_PROGRESS,
  CaseStatus.READY_FOR_TERMINATION,
  CaseStatus.TERMINATION_SCHEDULED,
  CaseStatus.TERMINATING_ACCESS,
  CaseStatus.ACCESS_TERMINATION_FAILED,
  CaseStatus.READY_FOR_FINALIZATION,
];

const reasonTypes: Record<string, CaseType[]> = {
  RESIGNATION: [CaseType.RESIGNATION],
  REDUNDANCY: [CaseType.LAYOFF, CaseType.TERMINATION],
  EMPLOYER_OTHER: [CaseType.TERMINATION],
  FAIR_MISCONDUCT: [CaseType.TERMINATION],
  CONTRACT_EXPIRY: [CaseType.CONTRACT_END],
  MUTUAL_AGREEMENT: [CaseType.OTHER, CaseType.TERMINATION],
  OTHER: [CaseType.OTHER, CaseType.DECEASED, CaseType.ABSCONDED],
};

@Injectable()
export class FinalSettlementService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly payroll: PayrollRunService,
    private readonly posting: FinalSettlementPostingService,
    private readonly deductions: EmployeeDeductionsService,
    private readonly offboarding: OffboardingService,
    private readonly finance: EmployeeFinanceExitRecoveryService,
    private readonly leaveStatutory: LeaveStatutoryService,
    private readonly leaveHistory: LeaveExitHistoryService,
    private readonly audit: PayrollAuditService,
  ) {}

  async policies(actor: AuthenticatedUser) {
    const { companyId } = await this.companyScope(actor, policyPermission);
    return this.dataSource.query<Policy[]>(
      `SELECT p.*, p.effective_from::text, p.effective_to::text
         FROM payroll_exit_settlement_policies p WHERE p.company_id = $1 ORDER BY p.effective_from DESC`,
      [companyId],
    );
  }

  async createPolicy(actor: AuthenticatedUser, dto: FinalSettlementPolicyDto) {
    const { companyId, memberId } = await this.companyScope(
      actor,
      policyPermission,
    );
    if (
      (dto.effective_to && dto.effective_to < dto.effective_from) ||
      Number(dto.recovery_max_percent) > 100
    ) {
      throw new BadRequestException(
        'Enter a valid effective date range and recovery cap.',
      );
    }
    if (!Object.keys(dto.components).length)
      throw new BadRequestException('Map at least one settlement component.');
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      await this.validateComponents(
        manager,
        companyId,
        dto.components,
        dto.effective_from,
      );
      const settings = await manager
        .getRepository(PayrollSettings)
        .findOneBy({ companyId });
      const jurisdiction =
        dto.jurisdiction_code ?? settings?.jurisdictionCode ?? 'TZ_MAINLAND';
      const [row] = await manager.query<Policy[]>(
        `INSERT INTO payroll_exit_settlement_policies (company_id,effective_from,effective_to,authority_reference,rules,prepared_by)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (company_id, effective_from) DO NOTHING RETURNING *`,
        [
          companyId,
          dto.effective_from,
          dto.effective_to ?? null,
          dto.authority_reference.trim(),
          { ...dto, jurisdiction_code: jurisdiction },
          memberId,
        ],
      );
      if (!row)
        throw new ConflictException(
          'A settlement policy already starts on that date.',
        );
      await this.audit.log(
        {
          actor,
          entityType: 'EXIT_SETTLEMENT_POLICY',
          entityId: row.id,
          action: 'final_settlement.policy_created',
        },
        manager,
      );
      return row;
    });
  }

  async approvePolicy(actor: AuthenticatedUser, id: number) {
    const { companyId, memberId } = await this.companyScope(
      actor,
      policyPermission,
    );
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [policy] = await manager.query<Policy[]>(
        'SELECT * FROM payroll_exit_settlement_policies WHERE company_id = $1 AND id = $2',
        [companyId, id],
      );
      if (!policy)
        throw new NotFoundException('Final settlement policy not found.');
      if (policy.prepared_by === memberId)
        throw new ForbiddenException(
          'An independent member must approve this policy.',
        );
      if (policy.approved_at) return policy;
      await this.validateComponents(
        manager,
        companyId,
        policy.rules.components,
        policy.effective_from,
      );
      const [overlap] = await manager.query<unknown[]>(
        `SELECT p.id FROM payroll_exit_settlement_policies p
          JOIN payroll_exit_settlement_policies draft ON draft.company_id = p.company_id
          WHERE p.company_id = $1 AND draft.id = $2 AND p.id <> draft.id AND p.approved_at IS NOT NULL
            AND COALESCE(p.rules->>'jurisdiction_code', 'TZ_MAINLAND') = COALESCE(draft.rules->>'jurisdiction_code', 'TZ_MAINLAND')
            AND daterange(p.effective_from, p.effective_to, '[]') && daterange(draft.effective_from, draft.effective_to, '[]')`,
        [companyId, id],
      );
      if (overlap)
        throw new ConflictException(
          'The policy dates overlap an approved version.',
        );
      await manager.query(
        'UPDATE payroll_exit_settlement_policies SET approved_by = $3, approved_at = now() WHERE company_id = $1 AND id = $2',
        [companyId, id, memberId],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EXIT_SETTLEMENT_POLICY',
          entityId: id,
          action: 'final_settlement.policy_approved',
        },
        manager,
      );
      return { ...policy, approved_by: memberId, approved_at: new Date() };
    });
  }

  async workspace(actor: AuthenticatedUser, caseId: number) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const request = await this.findCase(
      this.dataSource.manager,
      companyId,
      caseId,
    );
    await this.employeeScope(actor, request.employee, readPermission);
    const jurisdiction = await this.payrollJurisdiction(
      this.dataSource.manager,
      request,
    );
    const [versions, periods, pensionReferral, paidLeaveTypes] =
      await Promise.all([
        this.dataSource.query<FinalSettlement[]>(
          `SELECT *, exit_date::text, due_date::text FROM payroll_exit_settlements
          WHERE company_id = $1 AND case_id = $2 ORDER BY revision DESC`,
          [companyId, caseId],
        ),
        this.dataSource.query<
          { id: number; label: string; payment_date: string }[]
        >(
          `SELECT p.id, concat_ws(' · ', c.name, p.name) AS label, p.payment_date::text
           FROM payroll_periods p JOIN payroll_calendars c ON c.id = p.calendar_id AND c.company_id = p.company_id
          WHERE p.company_id = $1 AND $2::date BETWEEN p.start_date AND p.end_date
            AND EXISTS (
              SELECT 1 FROM employee_payroll_enrollments enrollment
              WHERE enrollment.company_id = p.company_id AND enrollment.employee_id = $3
                AND enrollment.calendar_id = c.id AND enrollment.status IN ('ACTIVE', 'ENDED')
                AND enrollment.effective_from <= $2::date
                AND (enrollment.effective_to IS NULL OR enrollment.effective_to >= $2::date)
            )
          ORDER BY c.name, p.id`,
          [companyId, request.last_working_date, request.employee.id],
        ),
        request.offboarding_type === CaseType.RETIREMENT
          ? this.pensionReferral(this.dataSource.manager, companyId, caseId)
          : null,
        this.dataSource.getRepository(LeaveType).find({
          where: { company_id: companyId, is_paid: true },
          select: { id: true, name: true },
          order: { name: 'ASC' },
        }),
      ]);
    return {
      case_id: caseId,
      case_type: request.offboarding_type,
      exit_date: request.last_working_date,
      jurisdiction,
      latest_due_date: finalPayDeadline(
        request.last_working_date,
        jurisdiction,
      ),
      periods,
      versions,
      pension_referral: pensionReferral,
      paid_leave_types: paidLeaveTypes,
      payments: versions.length
        ? await this.payments(this.dataSource.manager, versions[0])
        : [],
    };
  }

  async recordPensionReferral(
    actor: AuthenticatedUser,
    caseId: number,
    dto: PensionReferralDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const request = await this.findCase(manager, companyId, caseId, true);
      await this.employeeScope(actor, request.employee, preparePermission);
      this.assertNotSelf(actor, request.employee);
      if (
        request.offboarding_type !== CaseType.RETIREMENT ||
        ![...openCases, CaseStatus.COMPLETED].includes(request.status)
      ) {
        throw new ConflictException(
          'An approved retirement case is required for a pension referral.',
        );
      }
      const previous = await this.pensionReferral(manager, companyId, caseId);
      if (dto.expected_version !== (previous?.version ?? 0))
        throw new ConflictException(
          'The pension referral changed. Refresh the case.',
        );
      const next =
        previous?.status === 'ACKNOWLEDGED'
          ? 'CLOSED'
          : previous
            ? 'ACKNOWLEDGED'
            : 'REFERRED';
      if (
        previous?.status === 'CLOSED' ||
        dto.status !== next ||
        (previous &&
          (dto.scheme !== previous.scheme ||
            dto.reference.trim() !== previous.reference))
      ) {
        throw new ConflictException(
          'Use the next referral status and the original pension scheme reference.',
        );
      }
      const referral = {
        scheme: dto.scheme,
        status: dto.status,
        reference: dto.reference.trim(),
        note: dto.note.trim(),
      };
      await this.audit.log(
        {
          actor,
          entityType: 'EXIT_PENSION_REFERRAL',
          entityId: caseId,
          action: `final_settlement.pension_${dto.status.toLowerCase()}`,
          summary: referral,
        },
        manager,
      );
      return this.pensionReferral(manager, companyId, caseId);
    });
  }

  private async pensionReferral(
    manager: EntityManager,
    companyId: number,
    caseId: number,
  ) {
    const latest = await manager.getRepository(PayrollAuditLog).findOne({
      where: {
        companyId,
        entityType: 'EXIT_PENSION_REFERRAL',
        entityId: String(caseId),
      },
      order: { id: 'DESC' },
    });
    if (!latest || !latest.summary) return null;
    return {
      ...(latest.summary as Pick<
        PensionReferralDto,
        'scheme' | 'status' | 'reference' | 'note'
      >),
      version: latest.id,
      recorded_at: latest.createdAt,
    };
  }

  async prepare(
    actor: AuthenticatedUser,
    caseId: number,
    dto: PrepareFinalSettlementDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const request = await this.findCase(manager, companyId, caseId, true);
      await this.employeeScope(actor, request.employee, preparePermission);
      this.assertNotSelf(actor, request.employee);
      const [next] = await manager.query<{ revision: number }[]>(
        `SELECT coalesce(max(revision),0)::int + 1 AS revision FROM payroll_exit_settlements
          WHERE company_id = $1 AND case_id = $2`,
        [companyId, caseId],
      );
      const [active] = await manager.query<unknown[]>(
        `SELECT 1 FROM payroll_exit_settlements WHERE company_id = $1 AND case_id = $2
          AND status IN ('DRAFT','SUBMITTED','APPROVED','IN_PAYMENT','PAID')`,
        [companyId, caseId],
      );
      if (active)
        throw new ConflictException(
          'Resolve or void the current settlement before recalculating.',
        );
      if (!openCases.includes(request.status))
        throw new ConflictException(
          'Approve the separation case before preparing final dues.',
        );
      await this.offboarding.prepareLeaveSettlement(request, manager);
      await this.finance.createForOffboarding(companyId, caseId, manager);
      const { policy, inputs, calculation } = await this.build(
        manager,
        actor,
        request,
        dto,
      );
      const [settlement] = await manager.query<FinalSettlement[]>(
        `INSERT INTO payroll_exit_settlements
           (company_id,case_id,employee_id,policy_id,period_id,revision,reference,route,exit_date,due_date,currency,
            net_amount,inputs,calculation,fingerprint,prepared_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [
          companyId,
          caseId,
          request.employee_id,
          policy.id,
          dto.period_id,
          next.revision,
          `EXIT-${caseId}-${next.revision}`,
          dto.route,
          request.last_working_date,
          dto.due_date,
          calculation.currency,
          calculation.netSalary,
          inputs,
          calculation,
          financialFingerprint(calculation),
          memberId,
        ],
      );
      await this.log(manager, actor, settlement.id, 'prepared', {
        reference: settlement.reference,
        policy: policy.id,
      });
      return settlement;
    });
  }

  async decide(
    actor: AuthenticatedUser,
    caseId: number,
    id: number,
    action: SettlementAction,
    dto: FinalSettlementDecisionDto,
  ) {
    if (!['submit', 'approve', 'reject', 'void'].includes(action))
      throw new BadRequestException('Unknown final settlement action.');
    const permission =
      action === 'submit' ? preparePermission : approvePermission;
    const companyId = this.access.ensureActorCompanyId(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const request = await this.findCase(manager, companyId, caseId, true);
      await this.employeeScope(actor, request.employee, permission);
      this.assertNotSelf(actor, request.employee);
      const row = await this.requireSettlement(manager, companyId, caseId, id);
      if (row.version !== dto.expected_version)
        throw new ConflictException('The settlement version changed.');
      const from = row.status;
      let status: FinalSettlement['status'];
      if (action === 'submit') {
        if (from !== 'DRAFT' || row.prepared_by !== memberId)
          throw new ConflictException(
            'Only the preparer may submit the current draft.',
          );
        status = 'SUBMITTED';
      } else {
        if (row.prepared_by === memberId)
          throw new ForbiddenException(
            'An independent member must review the settlement.',
          );
        if (action === 'void') {
          if (
            !['DRAFT', 'SUBMITTED', 'APPROVED'].includes(from) ||
            row.run_id ||
            (await this.payments(manager, row)).some(
              (entry) => entry.kind !== 'FAILURE',
            )
          ) {
            throw new ConflictException(
              'This settlement has payment or payroll history. Use a linked correction.',
            );
          }
          if (from === 'APPROVED')
            await this.posting.release(manager, actor, row);
          status = 'VOID';
        } else {
          if (from !== 'SUBMITTED')
            throw new ConflictException(
              'Submit the settlement for review first.',
            );
          status = action === 'approve' ? 'APPROVED' : 'REJECTED';
        }
      }
      if (status === 'APPROVED' || status === 'SUBMITTED') {
        const original = row.inputs.decision.form as PrepareFinalSettlementDto;
        const fresh = await this.build(manager, actor, request, original);
        if (
          fresh.policy.id !== row.policy_id ||
          financialFingerprint(fresh.calculation) !== row.fingerprint ||
          !isDeepStrictEqual(fresh.inputs.decision, row.inputs.decision) ||
          this.sourceKeys(fresh.inputs.lines) !==
            this.sourceKeys(row.inputs.lines)
        ) {
          throw new ConflictException(
            'Settlement inputs changed. Void the version and recalculate from current payroll, leave and recovery data.',
          );
        }
      }
      if (status === 'APPROVED') {
        await this.posting.reserve(manager, actor, row);
      }
      await manager.query(
        `UPDATE payroll_exit_settlements SET status = $3::varchar,
            approved_by = CASE WHEN $3::varchar = 'APPROVED' THEN $4 ELSE approved_by END,
            approved_at = CASE WHEN $3::varchar = 'APPROVED' THEN now() ELSE approved_at END,
            version = version + 1 WHERE company_id = $1 AND id = $2`,
        [companyId, id, status, memberId],
      );
      await this.log(manager, actor, id, action, {
        from,
        to: status,
        reason: dto.reason.trim(),
      });
      if (
        status === 'APPROVED' &&
        row.route !== 'REGULAR' &&
        Money.toCents(row.net_amount) === 0n
      ) {
        await this.posting.reconcile(
          manager,
          actor,
          row,
          true,
          row.exit_date,
          `${row.reference}-ZERO`,
        );
        await this.log(manager, actor, id, 'zero_payable_reconciled', {
          amount: '0.00',
        });
      }
      return this.requireSettlement(manager, companyId, caseId, id);
    });
  }

  async recordPayment(
    actor: AuthenticatedUser,
    caseId: number,
    id: number,
    dto: FinalSettlementPaymentDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    this.posting.validatePaymentDate(dto.paid_on);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const request = await this.findCase(manager, companyId, caseId, true);
      await this.employeeScope(actor, request.employee, paymentPermission);
      this.assertNotSelf(actor, request.employee);
      const row = await this.requireSettlement(manager, companyId, caseId, id);
      if (row.route === 'REGULAR')
        throw new ConflictException(
          'Record payment evidence through the linked regular payroll run.',
        );
      if (row.prepared_by === memberId || row.approved_by === memberId) {
        throw new ForbiddenException(
          'A separate Treasury user must verify payment evidence.',
        );
      }
      const amount = Money.toCents(dto.amount);
      const reference = dto.reference.trim().toUpperCase();
      const history = await this.payments(manager, row);
      const recorded = history.find((item) => item.reference === reference);
      if (recorded) {
        if (
          recorded.kind === dto.kind &&
          Money.toCents(recorded.amount) === amount &&
          recorded.paid_on === dto.paid_on &&
          recorded.evidence === dto.evidence.trim() &&
          recorded.reverses_id === (dto.reverses_id ?? null)
        ) {
          return { settlement: row, payments: history };
        }
        throw new ConflictException(
          'That reference already belongs to different payment evidence.',
        );
      }
      if (!['APPROVED', 'IN_PAYMENT', 'PAID'].includes(row.status))
        throw new ConflictException(
          'Approve the settlement before recording payments.',
        );
      if (dto.kind === 'PAYMENT' && row.inputs.decision.prior_payroll) {
        const prior = row.inputs.decision.prior_payroll;
        const [duplicate] = await manager.query<unknown[]>(
          `SELECT 1 FROM payroll_settlement_entries WHERE company_id = $1 AND run_id = $2 AND target = $3
            AND kind = 'SETTLEMENT' AND upper(btrim(reference)) = $4
           UNION ALL SELECT 1 FROM published_payslips WHERE company_id = $1 AND reference = $5
            AND upper(btrim(payment_reference)) = $4 LIMIT 1`,
          [
            companyId,
            prior.run_id,
            `salary:${row.employee_id}`,
            reference,
            prior.reference,
          ],
        );
        if (duplicate)
          throw new ConflictException(
            'This payment reference already belongs to the original payroll.',
          );
      }
      const due = Money.toCents(row.net_amount);
      const paid = history.reduce(
        (sum, item) =>
          sum +
          (item.kind === 'REVERSAL' ? -1n : 1n) * Money.toCents(item.amount),
        0n,
      );
      let delta = amount;
      if (dto.kind === 'REVERSAL') {
        await this.deductions.assertCollectionCanReverse(
          manager,
          companyId,
          row.employee_id,
          null,
          row.id,
        );
        const original = history.find(
          (item) => item.id === dto.reverses_id && item.kind === 'PAYMENT',
        );
        if (
          !original ||
          history.some((item) => item.reverses_id === original.id) ||
          amount !== Money.toCents(original.amount) ||
          dto.paid_on < original.paid_on
        ) {
          throw new BadRequestException(
            'Reverse one prior payment using its full amount and a valid date.',
          );
        }
        delta = -amount;
      } else if (
        dto.reverses_id !== undefined ||
        (dto.kind === 'PAYMENT' && (amount <= 0n || amount > due - paid)) ||
        (dto.kind === 'FAILURE' && (amount !== 0n || due === paid))
      ) {
        throw new BadRequestException(
          'Enter an amount and evidence matching the outstanding settlement.',
        );
      }
      if (dto.kind === 'PAYMENT')
        await this.deductions.assertPayableAllocations(
          manager,
          companyId,
          row.calculation.employeeDeductions?.map((line) => line.deductionId) ??
            [],
        );
      const [saved] = await manager.query<Payment[]>(
        `INSERT INTO payroll_exit_settlement_payments (company_id,settlement_id,kind,amount,paid_on,reference,evidence,recorded_by,reverses_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (company_id, reference) DO NOTHING RETURNING id`,
        [
          companyId,
          row.id,
          dto.kind,
          dto.amount,
          dto.paid_on,
          reference,
          dto.evidence.trim(),
          memberId,
          dto.reverses_id ?? null,
        ],
      );
      if (!saved)
        throw new ConflictException(
          'That payment reference is already in use.',
        );
      await this.posting.reconcile(
        manager,
        actor,
        row,
        paid + delta === due,
        dto.paid_on,
        reference,
      );
      await this.log(manager, actor, id, `payment_${dto.kind.toLowerCase()}`, {
        amount: dto.amount,
        reference,
      });
      return {
        settlement: await this.requireSettlement(
          manager,
          companyId,
          caseId,
          id,
        ),
        payments: await this.payments(manager, row),
      };
    });
  }

  async reviewPaymentMonths(
    actor: AuthenticatedUser,
    caseId: number,
    id: number,
    dto: ReviewPaymentMonthsDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const request = await this.findCase(manager, companyId, caseId, true);
      await this.employeeScope(actor, request.employee, approvePermission);
      this.assertNotSelf(actor, request.employee);
      const row = await this.requireSettlement(manager, companyId, caseId, id);
      if (row.route === 'REGULAR' || row.run_id || row.status !== 'PAID')
        throw new ConflictException(
          'Verify the complete independent settlement payment before reviewing its withholding months.',
        );
      const history = await this.payments(manager, row);
      const reversed = new Set(
        history
          .filter(({ kind }) => kind === 'REVERSAL')
          .map(({ reverses_id }) => reverses_id),
      );
      const payments = history.filter(
        ({ id, kind }) => kind === 'PAYMENT' && !reversed.has(id),
      );
      if (
        payments.length !== dto.settlement_ids.length ||
        payments.some(({ id }) => !dto.settlement_ids.includes(id)) ||
        !payments.length ||
        Money.add(...payments.map(({ amount }) => amount)) !==
          Money.add(row.net_amount)
      )
        throw new ConflictException(
          'Verified settlement payments have changed. Reload before reviewing withholding.',
        );
      if (
        row.prepared_by === memberId ||
        payments.some(({ recorded_by }) => recorded_by === memberId)
      )
        throw new ForbiddenException(
          'A reviewer who did not prepare the settlement or record its payments must verify this allocation.',
        );

      const dates = new Map(
        payments
          .map(({ paid_on }) => paid_on)
          .sort()
          .map((date) => [date.slice(0, 7), date]),
      );
      const statutory = (row.calculation.report?.statutory ?? []).filter(
        (line) =>
          line.generates_liability !== false &&
          ['INCOME_TAX', 'PENSION'].includes(line.scheme_type),
      );
      const allocations = dto.allocations;
      validatePaymentMonthAllocations(
        statutory,
        allocations,
        dates,
        new Map(),
        [...dates.keys()],
      );
      validatePaymentMonthEarnings(statutory, allocations, row.calculation);
      const paye = statutory.find(
        ({ scheme_type }) => scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
      );
      if (paye) {
        const taxParts = allocations.filter(
          ({ scheme_code }) => scheme_code === paye.scheme_code,
        );
        if (
          taxParts.length !== dates.size ||
          (dates.size > 1 &&
            taxParts.some(
              (part) => part.basic_pay == null || part.gross_pay == null,
            ))
        )
          throw new ConflictException(
            'Allocate PAYE, basic pay and gross pay across all verified payment months.',
          );
      }
      await assertPaymentMonthReviewWindow(
        manager,
        companyId,
        0,
        row.employee_id,
        row.exit_date,
        dates,
        dto.later_payroll_reference?.trim(),
      );
      const snapshot: PaymentMonthAllocation[] = allocations.map((part) => {
        const line = statutory.find(
          ({ scheme_code }) => scheme_code === part.scheme_code,
        )!;
        return {
          date: dates.get(part.month)!,
          basic_pay: part.basic_pay,
          gross_pay: part.gross_pay,
          non_cash_benefits: part.non_cash_benefits,
          non_statutory_pre_tax: part.non_statutory_pre_tax,
          line: {
            ...line,
            paye_special: paymentMonthSpecial(
              line,
              part,
              allocations.filter(
                ({ scheme_code }) => scheme_code === part.scheme_code,
              ).length === 1,
            ),
            employee_amount: Money.add(part.employee_amount),
            employer_amount: Money.add(part.employer_amount),
            base_amount: Money.add(part.eligible_base),
            ...(line.pay_cycle && {
              pay_cycle: {
                ...line.pay_cycle,
                eligible_base: Money.add(part.eligible_base),
              },
            }),
          },
        };
      });
      await manager.query(
        `UPDATE payroll_exit_payment_month_reviews SET withdrawn_at=now()
        WHERE company_id=$1 AND settlement_id=$2 AND withdrawn_at IS NULL`,
        [companyId, id],
      );
      const [review] = await manager.query<{ id: number }[]>(
        `INSERT INTO payroll_exit_payment_month_reviews
        (company_id,settlement_id,payment_ids,allocations,evidence_reference,reviewed_by)
        VALUES ($1,$2,$3,$4::jsonb,$5,$6) RETURNING id`,
        [
          companyId,
          id,
          payments.map(({ id }) => id),
          JSON.stringify(snapshot),
          dto.evidence_reference.trim(),
          memberId,
        ],
      );
      await this.log(manager, actor, id, 'payment_months_reviewed', {
        reviewId: review.id,
        laterPayrollReference: dto.later_payroll_reference,
      });
      return { review_id: review.id };
    });
  }

  private async build(
    manager: EntityManager,
    actor: AuthenticatedUser,
    request: OffboardingRequest,
    dto: PrepareFinalSettlementDto,
  ) {
    if (!openCases.includes(request.status) || !request.employee.hire_date) {
      throw new ConflictException(
        'Use an approved separation with a recorded hire date and a valid payment due date.',
      );
    }
    const expected =
      reasonTypes[dto.reason] ??
      (dto.reason.startsWith('RETIREMENT_') ? [CaseType.RETIREMENT] : []);
    if (!expected.includes(request.offboarding_type))
      throw new BadRequestException(
        'The reason is inconsistent with the separation case type.',
      );
    if (
      dto.external_pension_reference &&
      request.offboarding_type !== CaseType.RETIREMENT
    ) {
      throw new BadRequestException(
        'Record external pension referrals on a retirement case.',
      );
    }
    const companyId = request.company_id;
    const employeeId = request.employee_id;
    const exitDate = request.last_working_date;
    const jurisdiction = await this.payrollJurisdiction(manager, request);
    const zanzibar = jurisdiction === 'TZ_ZANZIBAR';
    const review = zanzibar ? dto.zanzibar_review : undefined;
    if (zanzibar && !review)
      throw new BadRequestException(
        'Provide the reviewed Zanzibar severance, annual leave, and notice amounts with supporting evidence.',
      );
    const latestDue = finalPayDeadline(exitDate, jurisdiction);
    if (dto.due_date < exitDate || dto.due_date > latestDue)
      throw new BadRequestException(
        `Set the final dues deadline from ${exitDate} through ${latestDue}.`,
      );
    const retirement =
      request.offboarding_type === CaseType.RETIREMENT
        ? await this.validateRetirement(manager, request, dto.reason)
        : null;
    const [period, policies] = await Promise.all([
      manager
        .getRepository(PayrollPeriod)
        .findOneBy({ companyId, id: dto.period_id }),
      manager.query<Policy[]>(
        `SELECT p.*, p.effective_from::text, p.effective_to::text FROM payroll_exit_settlement_policies p
          WHERE p.company_id = $1 AND p.approved_at IS NOT NULL AND p.effective_from <= $2
            AND COALESCE(p.rules->>'jurisdiction_code', 'TZ_MAINLAND') = $3
            AND (p.effective_to IS NULL OR p.effective_to >= $2) ORDER BY p.effective_from DESC`,
        [companyId, exitDate, jurisdiction],
      ),
    ]);
    if (!period || exitDate < period.startDate || exitDate > period.endDate) {
      throw new BadRequestException(
        'Select the original payroll period that contains the last working day.',
      );
    }
    if (
      [PayrollPeriodStatusEnum.LOCKED, PayrollPeriodStatusEnum.CLOSED].includes(
        period.status,
      ) &&
      dto.route === 'REGULAR'
    ) {
      throw new ConflictException(
        'The regular payroll period is locked. Select a separate settlement route.',
      );
    }
    if (dto.route === 'REGULAR' && period.paymentDate > dto.due_date) {
      throw new ConflictException(
        'The regular payment date is after the final settlement due date.',
      );
    }
    const policy = policies[0];
    if (
      !policy ||
      (dto.route === 'INDEPENDENT' && !policy.rules.allow_independent)
    ) {
      throw new ConflictException(
        'The selected route requires an approved company settlement policy.',
      );
    }
    const [linked, calendar] = await Promise.all([
      manager
        .getRepository(PayrollRun)
        .findOneBy({ companyId, periodId: period.id, status: 'LOCKED' }),
      manager
        .getRepository(PayrollCalendar)
        .findOneByOrFail({ companyId, id: period.calendarId }),
    ]);
    const payslips = manager.getRepository(PublishedPayslip);
    const previousPayslip =
      (linked &&
        (await payslips.findOneBy({
          companyId,
          employeeId,
          payrollRunId: linked.id,
        }))) ||
      (await payslips.findOneBy({
        companyId,
        employeeId,
        period: period.startDate.slice(0, 7),
        payrollRunId: IsNull(),
      }));
    if (
      isSubmonthly(calendar.frequency) &&
      dto.route === 'INDEPENDENT' &&
      dto.due_date.slice(0, 7) !== period.paymentDate.slice(0, 7)
    )
      throw new ConflictException(
        'An independent payment in a different withholding month requires statutory reconciliation.',
      );
    const previous = linked?.results.find(
      (item) => item.employeeId === employeeId,
    );
    if (previous || previousPayslip || dto.prior_payroll_reference) {
      if (
        dto.route === 'REGULAR' ||
        !previous ||
        !linked ||
        !previousPayslip ||
        previous.publishedPayslipId !== previousPayslip.id ||
        previousPayslip.reference !== dto.prior_payroll_reference?.trim() ||
        Money.toCents(previousPayslip.netSalary) !==
          Money.toCents(previous.netSalary)
      ) {
        throw new ConflictException(
          'Use a separate settlement and verify the original locked payroll reference before adjusting those wages.',
        );
      }
    }
    const priorPayroll =
      previous && linked && previousPayslip
        ? await capturePriorPayroll(manager, linked, previous, previousPayslip)
        : null;
    const [overlapping] = await manager.query<unknown[]>(
      `SELECT 1 FROM payroll_exit_settlements s
         JOIN payroll_periods p ON p.company_id = s.company_id AND p.id = s.period_id
        WHERE s.company_id = $1 AND s.employee_id = $2 AND s.case_id <> $3
          AND s.status IN ('APPROVED', 'IN_PAYMENT', 'PAID')
          AND p.start_date <= $5::date AND p.end_date >= $4::date LIMIT 1`,
      [companyId, employeeId, request.id, period.startDate, period.endDate],
    );
    if (overlapping)
      throw new ConflictException(
        'An approved settlement already covers the same employee and wage dates.',
      );
    const calc = (lines: FinalSettlementSourceLine[]) =>
      this.payroll.previewFinalPayroll(manager, actor, period, {
        employeeId,
        exitDate,
        lines,
        priorResult: previous,
        priorCashPaid: priorPayroll?.cash_paid,
        includeScheduledArrears: true,
        arrearsPaymentDate:
          dto.route === 'REGULAR' ? period.paymentDate : exitDate,
      });
    const baseline = await calc([]);
    if (
      baseline.arrears?.length &&
      dto.earnings?.some(({ kind }) => kind === 'ARREARS')
    )
      throw new ConflictException(
        'Reconcile manual arrears with the approved arrears register before preparing this settlement.',
      );
    const monthlyBasic = baseline.proration?.monthlyBasicSalary;
    if (!monthlyBasic || baseline.currency !== 'TZS')
      throw new ConflictException(
        'This settlement requires approved monthly compensation in TZS.',
      );
    const severance = review
      ? {
          eligible: Money.toCents(review.severance_amount) > 0n,
          serviceYears: completedServiceYears(
            request.employee.hire_date,
            exitDate,
          ),
          amount: review.severance_amount,
        }
      : mainlandSeverance({
          start: request.employee.hire_date,
          end: exitDate,
          reason: dto.reason,
          refusedReasonableAlternative:
            dto.refused_reasonable_alternative ?? false,
          monthlyBasic,
          ordinaryDaysPerWeek: policy.rules.ordinary_days_per_week,
          daysPerYear: policy.rules.severance_days_per_year,
          maximumYears: policy.rules.severance_max_years,
        });
    const lines: FinalSettlementSourceLine[] = [];
    const components = await this.validateComponents(
      manager,
      companyId,
      policy.rules.components,
      dto.route === 'REGULAR' ? period.startDate : exitDate,
    );
    const push = (line: Omit<FinalSettlementSourceLine, 'componentCode'>) => {
      if (Money.toCents(line.amount) <= 0n) return;
      const component = components.get(line.kind);
      if (!component)
        throw new ConflictException(
          `Map the ${line.kind} component in the approved settlement policy.`,
        );
      lines.push({ ...line, componentCode: component.code });
    };
    if (severance.eligible)
      push({
        kind: 'SEVERANCE',
        title: 'Severance pay',
        reference: review?.evidence_reference ?? 'ELRA section 43',
        amount: severance.amount,
      });
    const given = request.notice_date ?? exitDate;
    const noticeMinimum = zanzibar
      ? null
      : mainlandMonthlyNoticeMinimum(request.employee.hire_date, given);
    const supplied = request.notice_date
      ? Math.max(
          0,
          Math.round(
            (Date.parse(exitDate) - Date.parse(request.notice_date)) /
              86_400_000,
          ),
        )
      : 0;
    const [noticeLeave] = await manager.query<
      { overlap: number; issued_on_leave: boolean }[]
    >(
      `WITH notice_days AS (
        SELECT day::date FROM generate_series($3::date::timestamp, ($4::date - 1)::timestamp, '1 day') day
         WHERE EXISTS (SELECT 1 FROM leave_requests l WHERE l.company_id = $1 AND l.employee_id = $2
                        AND l.status = 'approved' AND day::date BETWEEN l.start_date AND l.end_date)
      ) SELECT count(*)::int AS overlap, coalesce(bool_or(day = $3::date), false) AS issued_on_leave FROM notice_days`,
      [companyId, employeeId, given, exitDate],
    );
    const shortfall =
      review?.notice_shortfall_days ??
      Math.max(
        0,
        (noticeMinimum ?? 0) - supplied + noticeLeave.overlap,
        request.notice_period_shortfall_days ?? 0,
      );
    if (review?.notice_shortfall_days && !dto.notice_treatment)
      throw new BadRequestException(
        'Record and substantiate the treatment of the reviewed Zanzibar notice shortfall.',
      );
    if (
      noticeLeave.issued_on_leave &&
      dto.notice_treatment !== 'EMPLOYER_PAY' &&
      dto.notice_treatment !== 'REVIEWED_EXEMPTION'
    ) {
      throw new BadRequestException(
        'Notice issued during approved leave requires a reviewed legal treatment.',
      );
    }
    const [exitYear, exitMonth] = exitDate.split('-').map(Number);
    const periodDays = isSubmonthly(calendar.frequency)
      ? new Date(Date.UTC(exitYear, exitMonth, 0)).getUTCDate()
      : Math.round(
          (Date.parse(period.endDate) - Date.parse(period.startDate)) /
            86_400_000,
        ) + 1;
    const noticeFloor = zanzibar
      ? '0.00'
      : Money.multiplyRatio(monthlyBasic, shortfall, periodDays);
    this.addNotice(dto, shortfall, noticeFloor, push);

    const references = new Set<string>();
    for (const item of dto.earnings ?? []) {
      const key = item.reference.trim().toUpperCase();
      if (references.has(key))
        throw new BadRequestException(
          'Each reviewed earning requires a distinct source reference.',
        );
      references.add(key);
      push({
        ...item,
        title: item.title.trim(),
        reference: item.reference.trim(),
      });
    }
    const items = await manager.getRepository(OffboardingSettlementItem).find({
      where: { company_id: companyId, offboarding_request_id: request.id },
      order: { id: 'ASC' },
    });
    const statutoryLeave = dto.statutory_annual_leave;
    const historical = await this.leaveHistory.annualHistory(
      manager,
      request.employee,
      exitDate,
      statutoryLeave?.leave_type_id,
    );
    if (
      statutoryLeave &&
      (!historical || statutoryLeave.leave_type_id !== historical.leave_type_id)
    ) {
      throw new BadRequestException(
        'Select the paid annual leave type configured for this employee.',
      );
    }
    const verifiedHistory =
      historical &&
      historical.missing_dates.length === 0 &&
      historical.unresolved_requests.length === 0 &&
      historical.unresolved_encashments.length === 0;
    if (!review && historical && !verifiedHistory && !statutoryLeave) {
      throw new ConflictException(
        `Annual leave history needs review. ${historical.missing_dates.length} dates lack attendance or schedule evidence, ${historical.unresolved_requests.length} requests lack a daily breakdown at a cycle boundary, and ${historical.unresolved_encashments.length} prior payments lack verified leave days.`,
      );
    }
    const resolvedItemIds = new Set<number>();
    for (const item of items) {
      if (item.status === ItemStatus.WAIVED) continue;
      if (item.paid_at && item.item_type === Item.FINAL_SALARY) {
        throw new ConflictException(
          'The legacy settlement records prior payment of final salary.',
        );
      }
      if (item.status === ItemStatus.COMPLETED || item.paid_at) continue;
      if (item.item_type === Item.FINAL_SALARY) resolvedItemIds.add(item.id);
      if (item.item_type === Item.SEVERANCE && severance.eligible)
        resolvedItemIds.add(item.id);
      if (item.item_type === Item.TAX_CLEARANCE) resolvedItemIds.add(item.id);
      if (
        item.item_type !== Item.LEAVE_ENCASHMENT ||
        item.source_type !== Source.LEAVE
      )
        continue;
      const snap = item.calculation_snapshot ?? {};
      const balanceId = Number(snap.leave_balance_id);
      const leaveTypeId = Number(snap.leave_type_id);
      const cycle =
        typeof snap.leave_cycle === 'string' ? snap.leave_cycle : '';
      const days = Number(snap.encashment_days);
      if (
        !balanceId ||
        !leaveTypeId ||
        !cycle ||
        !(days > 0) ||
        !item.amount ||
        item.currency !== baseline.currency
      ) {
        throw new ConflictException(
          'Reconcile the exit leave item before preparing payment.',
        );
      }
      const eligibleDays =
        verifiedHistory &&
        historical.balance_id === balanceId &&
        historical.available_days !== null
          ? Math.min(days, historical.available_days)
          : days;
      if (eligibleDays > 0)
        push({
          kind: 'LEAVE',
          title: item.title,
          reference: `LEAVE-${item.id}`,
          amount: Money.multiplyRatio(
            item.amount,
            Money.toCents(eligibleDays),
            Money.toCents(days),
          ),
          itemId: item.id,
          leave: { balanceId, leaveTypeId, cycle, days: eligibleDays },
        });
      resolvedItemIds.add(item.id);
    }

    const annualLeaveFloor =
      review?.annual_leave_due ??
      (historical
        ? mainlandIncompleteAnnualLeavePay(
            monthlyBasic,
            policy.rules.ordinary_days_per_week,
            verifiedHistory
              ? historical.work_days
              : statutoryLeave!.entitled_work_days,
            verifiedHistory
              ? String(
                  historical.taken_days +
                    historical.encashed_days +
                    historical.expired_days,
                )
              : statutoryLeave!.used_or_prepaid_days,
            verifiedHistory ? String(historical.carry_days) : '0.00',
          )
        : null);
    if (annualLeaveFloor && (historical || review)) {
      const scheduled = lines
        .filter((line) =>
          review
            ? line.kind === 'LEAVE'
            : line.leave?.leaveTypeId === historical?.leave_type_id,
        )
        .reduce((amount, line) => amount + Money.toCents(line.amount), 0n);
      push({
        kind: 'LEAVE',
        title: 'Statutory annual leave adjustment',
        reference:
          review?.evidence_reference ??
          (verifiedHistory
            ? `ELRA-32-${historical?.cycle}`
            : statutoryLeave!.evidence_reference.trim()),
        amount: Money.fromCents(Money.toCents(annualLeaveFloor) - scheduled),
      });
    }

    const earned = lines.length ? await calc(lines) : baseline;
    const floor = Money.toCents(policy.rules.protected_net);
    const available =
      Money.toCents(earned.netSalary) -
      Money.toCents(priorPayroll?.cash_paid) -
      floor;
    const cap = BigInt(
      new Decimal(Money.toCents(earned.grossSalary).toString())
        .times(policy.rules.recovery_max_percent)
        .div(100)
        .floor()
        .toFixed(),
    );
    let budget = available < cap ? available : cap;
    const noticeRecovery =
      dto.notice_treatment === 'EMPLOYEE_RECOVERY' && dto.notice_amount
        ? Money.toCents(dto.notice_amount)
        : 0n;
    if (noticeRecovery > 0n && budget > 0n) {
      const amount = noticeRecovery < budget ? noticeRecovery : budget;
      budget -= amount;
      push({
        kind: 'NOTICE_RECOVERY',
        title: 'Authorized notice recovery',
        reference: dto.notice_evidence!,
        amount: Money.fromCents(amount),
      });
    }
    const recoveries = await manager
      .getRepository(EmployeeFinanceExitRecovery)
      .find({
        where: {
          companyId,
          employeeId,
          offboardingRequestId: request.id,
          status: In(['OPEN', 'PARTIALLY_RECOVERED']),
        },
        order: { id: 'ASC' },
      });
    const deferred: { source: string; amount: string }[] = [];
    for (const recovery of recoveries) {
      const item = items.find(
        (entry) => entry.id === recovery.settlementItemId,
      );
      const originalRecovery = previous?.recoveries.find(
        ({ accountId }) => accountId === recovery.accountId,
      );
      const deferredToPrior =
        originalRecovery &&
        !priorPayroll?.posted_account_ids.includes(recovery.accountId)
          ? Money.toCents(originalRecovery.amount)
          : 0n;
      const remaining =
        Money.toCents(recovery.recoveryAmount) -
        Money.toCents(recovery.recoveredAmount) -
        deferredToPrior;
      if (item && item.status !== ItemStatus.WAIVED)
        resolvedItemIds.add(item.id);
      if (remaining <= 0n) continue;
      const recoverable =
        dto.recovery_authority &&
        budget > 0n &&
        !originalRecovery &&
        item?.status !== ItemStatus.WAIVED;
      const amount = recoverable
        ? remaining < budget
          ? remaining
          : budget
        : 0n;
      if (amount > 0n) {
        const kind =
          item?.item_type === Item.SALARY_ADVANCE_RECOVERY ? 'ADVANCE' : 'LOAN';
        push({
          kind,
          title: item?.title ?? 'Staff finance recovery',
          reference: `FINANCE-${recovery.id}`,
          amount: Money.fromCents(amount),
          recoveryId: recovery.id,
          financeAccountId: recovery.accountId,
          itemId: item?.id,
        });
        budget -= amount;
      }
      if (remaining > amount)
        deferred.push({
          source: `FINANCE-${recovery.id}`,
          amount: Money.fromCents(remaining - amount),
        });
    }
    for (const item of items) {
      if (
        item.status === ItemStatus.COMPLETED ||
        item.status === ItemStatus.WAIVED ||
        item.paid_at ||
        resolvedItemIds.has(item.id)
      )
        continue;
      const linked = lines.find((line) => line.reference === `ITEM-${item.id}`);
      if (
        linked &&
        item.source_type === Source.MANUAL &&
        item.item_type === Item.GRATUITY &&
        linked.kind === 'GRATUITY' &&
        Money.toCents(item.amount) === Money.toCents(linked.amount)
      ) {
        linked.itemId = item.id;
        resolvedItemIds.add(item.id);
        continue;
      }
      throw new ConflictException(
        `Review unresolved financial item #${item.id} before preparing the settlement.`,
      );
    }
    const cumulative = lines.length ? await calc(lines) : baseline;
    const calculation =
      previous && priorPayroll
        ? subtractSettledPayroll(
            cumulative,
            previous,
            Money.add(priorPayroll.cash_paid, priorPayroll.held_wages),
          )
        : cumulative;
    const inputs: SettlementInputs = {
      lines,
      resolvedItemIds: [...resolvedItemIds].sort((a, b) => a - b),
      decision: {
        form: dto,
        jurisdiction,
        severance,
        notice_minimum: noticeMinimum,
        notice_shortfall: shortfall,
        notice_leave_overlap: noticeLeave.overlap,
        statutory_annual_leave_floor: annualLeaveFloor,
        ...(historical && {
          historical_leave: {
            ...historical,
            method: verifiedHistory ? 'RECONSTRUCTED' : 'REVIEWED',
          },
        }),
        notice_basic_floor: noticeFloor,
        deferred_recovery: deferred,
        pension_reference: dto.external_pension_reference ?? null,
        retirement,
        prior_payroll: priorPayroll,
        policy_authority: policy.authority_reference,
      },
    };
    return { policy, inputs, calculation };
  }

  private async payrollJurisdiction(
    manager: EntityManager,
    request: OffboardingRequest,
  ) {
    const companyId = request.company_id;
    const branch = await employeeBranchPayrollJurisdiction(
      manager,
      {
        id: request.employee.id,
        company_id: companyId,
        primary_branch_id:
          request.branch_id ?? request.employee.primary_branch_id,
      },
      request.last_working_date,
    );
    if (branch.problem) throw new ConflictException(branch.problem);
    if (
      branch.jurisdiction === 'TZ_MAINLAND' ||
      branch.jurisdiction === 'TZ_ZANZIBAR'
    )
      return branch.jurisdiction;
    const [settings, employment] = await Promise.all([
      manager.getRepository(PayrollSettings).findOneBy({ companyId }),
      this.leaveStatutory.jurisdictionFor(
        companyId,
        {
          id: request.employee.id,
          company_id: companyId,
          primary_branch_id:
            request.branch_id ?? request.employee.primary_branch_id,
        },
        manager,
      ),
    ]);
    const normalizedEmployment = employment?.replace('-', '_');
    const jurisdiction = settings?.jurisdictionCode ?? normalizedEmployment;
    if (jurisdiction !== 'TZ_MAINLAND' && jurisdiction !== 'TZ_ZANZIBAR')
      throw new ConflictException(
        'Set a supported payroll jurisdiction before preparing a settlement.',
      );
    if (normalizedEmployment && normalizedEmployment !== jurisdiction)
      throw new ConflictException(
        'Align the employee’s statutory leave jurisdiction with Payroll General Settings before preparing settlement.',
      );
    return jurisdiction;
  }

  private async validateRetirement(
    manager: EntityManager,
    request: OffboardingRequest,
    reason: string,
  ) {
    const [eligibility] = await manager.query<
      { policy_id: number; normal_date: string }[]
    >(
      `SELECT p.id AS policy_id, ((e.date_of_birth + make_interval(years => p.normal_age_years))::date)::text AS normal_date
         FROM offboarding_retirement_policies p JOIN employees e ON e.company_id = p.company_id AND e.id = $2
        WHERE p.company_id = $1 AND p.approved_at IS NOT NULL AND p.effective_from <= $3::date
          AND (p.effective_to IS NULL OR p.effective_to >= $3::date) AND e.date_of_birth IS NOT NULL`,
      [request.company_id, request.employee_id, request.last_working_date],
    );
    if (!eligibility)
      throw new ConflictException(
        'Verify the employee birth date and approve a retirement policy covering the separation date.',
      );
    if (
      reason === 'RETIREMENT_NORMAL' &&
      request.last_working_date < eligibility.normal_date
    ) {
      throw new BadRequestException(
        'The employee has not reached the normal retirement date under the approved company policy.',
      );
    }
    if (
      reason === 'RETIREMENT_EARLY' &&
      request.last_working_date >= eligibility.normal_date
    ) {
      throw new BadRequestException(
        'Early retirement must be dated before the normal retirement date.',
      );
    }
    return eligibility;
  }

  private addNotice(
    dto: PrepareFinalSettlementDto,
    shortfall: number,
    noticeFloor: string,
    push: (line: Omit<FinalSettlementSourceLine, 'componentCode'>) => void,
  ) {
    const employerInitiated = ['REDUNDANCY', 'EMPLOYER_OTHER'].includes(
      dto.reason,
    );
    if (
      !shortfall &&
      dto.notice_amount &&
      Money.toCents(dto.notice_amount) !== 0n
    ) {
      throw new BadRequestException(
        'There is no notice shortfall on this case.',
      );
    }
    if (shortfall && employerInitiated && !dto.notice_treatment) {
      throw new BadRequestException(
        'Review the employer notice shortfall and supply the verified remuneration or legal exception.',
      );
    }
    if (!dto.notice_treatment) return;
    if (!dto.notice_evidence)
      throw new BadRequestException(
        'Notice treatment requires supporting evidence.',
      );
    if (dto.notice_treatment === 'EMPLOYER_PAY') {
      if (
        !shortfall ||
        !dto.notice_amount ||
        Money.toCents(dto.notice_amount) <= 0n
      ) {
        throw new BadRequestException(
          'Enter the reviewed remuneration due for the notice shortfall.',
        );
      }
      if (Money.toCents(dto.notice_amount) < Money.toCents(noticeFloor)) {
        throw new BadRequestException(
          'Notice pay must cover at least the basic remuneration for the shortfall.',
        );
      }
      push({
        kind: 'NOTICE',
        title: 'Pay in lieu of notice',
        amount: dto.notice_amount,
        reference: dto.notice_evidence,
      });
    } else if (
      dto.notice_treatment === 'EMPLOYEE_RECOVERY' &&
      (dto.reason !== 'RESIGNATION' ||
        !shortfall ||
        !dto.notice_amount ||
        Money.toCents(dto.notice_amount) <= 0n ||
        !dto.recovery_authority)
    ) {
      throw new BadRequestException(
        'Notice recovery requires recorded refusal to work notice and authority for the specified amount.',
      );
    }
  }

  private async validateComponents(
    manager: EntityManager,
    companyId: number,
    map: FinalSettlementPolicyDto['components'],
    effectiveDate: string,
  ) {
    const result = new Map<string, SalaryComponent>();
    const entries = Object.entries(map);
    const validKinds = new Set<string>([
      ...finalEarnings,
      'LOAN',
      'ADVANCE',
      'NOTICE_RECOVERY',
    ]);
    if (
      entries.some(
        ([kind, code]) =>
          !validKinds.has(kind) ||
          typeof code !== 'string' ||
          !/^[A-Z][A-Z0-9_.-]{0,39}$/.test(code),
      )
    ) {
      throw new BadRequestException(
        'Select known settlement line types and valid salary component codes.',
      );
    }
    const catalog = await manager
      .getRepository(SalaryComponent)
      .findBy({ companyId, code: In(entries.map(([, code]) => code)) });
    const components = await resolveEarningRules(
      manager,
      catalog,
      effectiveDate,
    );
    for (const [kind, code] of entries) {
      const component = components.find((row) => row.code === code);
      const earning = (finalEarnings as readonly string[]).includes(kind);
      if (
        !component ||
        !acceptsPeriodInput(component) ||
        !component.showOnPayslip ||
        (earning
          ? component.category !== SalaryComponentCategoryEnum.EARNING ||
            !component.includeInGross
          : component.category !== SalaryComponentCategoryEnum.DEDUCTION ||
            component.includeInPaye ||
            component.includeInGross ||
            component.includeInPension ||
            component.includeInSdl ||
            component.includeInWcf ||
            component.includeInConsolidatedSalary)
      ) {
        throw new ConflictException(
          `Component ${code} has an incompatible settlement configuration.`,
        );
      }
      result.set(kind, component);
    }
    return result;
  }

  private async findCase(
    manager: EntityManager,
    companyId: number,
    caseId: number,
    lock = false,
  ) {
    if (lock) {
      const opened = await manager.getRepository(OffboardingRequest).findOne({
        where: { company_id: companyId, id: caseId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!opened) throw new NotFoundException('Separation case not found.');
    }
    const request = await manager.getRepository(OffboardingRequest).findOne({
      where: { company_id: companyId, id: caseId },
      relations: { employee: true },
    });
    if (!request || request.employee.company_id !== companyId)
      throw new NotFoundException('Separation case not found.');
    return request;
  }

  private async requireSettlement(
    manager: EntityManager,
    companyId: number,
    caseId: number,
    id: number,
  ) {
    const row = await this.posting.find(manager, companyId, id);
    if (!row || row.case_id !== caseId)
      throw new NotFoundException('Final settlement not found.');
    return row;
  }

  private async payments(manager: EntityManager, settlement: FinalSettlement) {
    if (settlement.route === 'REGULAR' && settlement.run_id) {
      return manager.query<Payment[]>(
        `SELECT id, $4::integer AS settlement_id,
                CASE kind WHEN 'SETTLEMENT' THEN 'PAYMENT' WHEN 'FAILED' THEN 'FAILURE' ELSE kind END AS kind,
                abs(amount)::text AS amount, settlement_date::text AS paid_on, reference, evidence, reverses_id
           FROM payroll_settlement_entries WHERE company_id = $1 AND run_id = $2 AND target = $3 ORDER BY id`,
        [
          settlement.company_id,
          settlement.run_id,
          `salary:${settlement.employee_id}`,
          settlement.id,
        ],
      );
    }
    return manager.query<Payment[]>(
      `SELECT *, paid_on::text FROM payroll_exit_settlement_payments
         WHERE company_id = $1 AND settlement_id = $2 ORDER BY id`,
      [settlement.company_id, settlement.id],
    );
  }

  private sourceKeys(lines: FinalSettlementSourceLine[]) {
    return JSON.stringify(
      lines.map((line) => [
        line.kind,
        line.componentCode,
        line.amount,
        line.reference,
        line.itemId,
        line.recoveryId,
        line.leave?.balanceId,
        line.leave?.days,
      ]),
    );
  }

  private async companyScope(
    actor: AuthenticatedUser,
    permission: string,
  ): Promise<Scope> {
    const companyId = this.access.ensureActorCompanyId(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    this.requirePermission(actor, permission);
    if (
      (await this.access.getAccessibleEmployeeIds(
        narrowActorToPermissions(actor, [permission]),
      )) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide scope is required for this action.',
      );
    }
    return { companyId, memberId };
  }

  private async employeeScope(
    actor: AuthenticatedUser,
    employee: Employee,
    permission: string,
  ) {
    this.requirePermission(actor, permission);
    await this.access.assertCanAccessEmployee(
      narrowActorToPermissions(actor, [permission]),
      employee,
    );
  }

  private requirePermission(actor: AuthenticatedUser, permission: string) {
    if (!actor.permissions.includes(permission))
      throw new ForbiddenException(
        'This final settlement action is not permitted.',
      );
  }

  private assertNotSelf(actor: AuthenticatedUser, employee: Employee) {
    if (
      actor.employeeId === employee.id ||
      actor.companyMembershipId === employee.company_user_id
    ) {
      throw new ForbiddenException(
        'You cannot process your own final settlement.',
      );
    }
  }

  private log(
    manager: EntityManager,
    actor: AuthenticatedUser,
    id: number,
    action: string,
    summary: Record<string, unknown>,
  ) {
    return this.audit.log(
      {
        actor,
        entityType: 'EXIT_SETTLEMENT',
        entityId: id,
        action: `final_settlement.${action}`,
        summary,
      },
      manager,
    );
  }
}
