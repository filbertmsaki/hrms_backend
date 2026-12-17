import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { Employee } from '../../employees/entities/employee.entity';
import { EmployeeTaxDetails } from '../../employees/entities/employee-tax-details.entity';
import { coversEmployeeDate } from '../../employees/employee-payroll-source';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  CreatePayrollStatutoryCorrectionDto,
  CreatePayeReliefDto,
  CreatePayeTransferReviewDto,
  DecidePayeInputDto,
  DecidePayrollStatutoryCorrectionDto,
  HistoricalPayeSourceDto,
  HistoricalPayeAdjustmentDto,
  PayrollStatutoryCorrectionQueryDto,
  SubmitHistoricalPayeDto,
} from '../dto/payroll-statutory-correction.dto';
import {
  PayrollRun,
  type PayrollRunResult,
} from '../entities/payroll-run.entity';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { StatutoryScheme } from '../entities/statutory.entities';
import {
  EmployeePayrollEnrollmentStatusEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  recalculateHistoricalPaye,
  type HistoricalPayeCalculation,
} from './historical-paye-calculation';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollMoney } from './payroll-money.util';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { employeeBranchPayrollJurisdiction } from './payroll-paye-jurisdiction';
import { loadSalaryStructureEmploymentTypes } from './salary-structures.service';
import { loadEffectiveStatutorySchemes } from './statutory-configuration.service';
import {
  isSubmonthly,
  loadStatutoryPayCycle,
} from './payroll-statutory-pay-cycle';
import { payeTransferFingerprint } from './paye-approved-inputs';
import { statutorySkipReason } from './statutory-calculator';

export type PayePaymentRuleEvidence = {
  date: string;
  scheme_code: string;
  version_id: number;
  version_number: number;
};

type CorrectionStatus =
  | 'DRAFT'
  | 'APPROVED'
  | 'REJECTED'
  | 'FILED'
  | 'RECONCILED';

type Correction = {
  id: number;
  employee_id: number;
  source_run_id: number | null;
  source_settlement_id: number | null;
  earning_source_correction_id: number | null;
  scheme_code: string;
  jurisdiction: string;
  currency: string;
  reference: string;
  authority_reference: string;
  reason: string;
  prior_employee: string;
  prior_employer: string;
  corrected_employee: string;
  corrected_employer: string;
  paye_calculation: HistoricalPayeCalculation | null;
  status: CorrectionStatus;
  prepared_by: number;
  reviewed_by: number | null;
  filing_reference: string | null;
  filed_on: string | null;
  reconciliation_reference: string | null;
  reconciled_on: string | null;
  version: number;
};

const transitions = {
  APPROVE: ['DRAFT', 'APPROVED'],
  REJECT: ['DRAFT', 'REJECTED'],
  FILE: ['APPROVED', 'FILED'],
  RECONCILE: ['FILED', 'RECONCILED'],
} as const;

type PayeInputKind = 'relief' | 'transfer';
type PayeInputDecisionRow = {
  id: number;
  employee_id: number;
  prepared_by: number;
  status: string;
  period_id: number;
  scheme_code: string;
  method: CreatePayeTransferReviewDto['method'];
  prior_fingerprint: string;
  relief_code: string;
  effective_from: string;
  effective_to: string;
  jurisdiction: string;
  tax_residency: string;
  employment_tax_category: string;
  currency: string;
};

@Injectable()
export class PayrollStatutoryCorrectionsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
  ) {}

  async list(
    actor: AuthenticatedUser,
    filters: PayrollStatutoryCorrectionQueryDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const employees = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-read']),
    );
    return this.db.query<
      (Correction & {
        employee_no: string;
        employee_name: string;
        original_period: string;
        employee_difference: string;
        employer_difference: string;
      })[]
    >(
      `SELECT c.*, p.name AS original_period, e.employee_no,
          concat_ws(' ',e.first_name,e.last_name) AS employee_name,
          (c.corrected_employee - c.prior_employee)::text AS employee_difference,
          (c.corrected_employer - c.prior_employer)::text AS employer_difference
       FROM payroll_statutory_corrections c
       LEFT JOIN payroll_runs r ON (r.company_id,r.id) = (c.company_id,c.source_run_id)
       LEFT JOIN payroll_exit_settlements s ON (s.company_id,s.id) = (c.company_id,c.source_settlement_id)
       JOIN payroll_periods p ON (p.company_id,p.id) = (c.company_id,COALESCE(r.period_id,s.period_id))
       JOIN employees e ON (e.company_id,e.id) = (c.company_id,c.employee_id)
       WHERE c.company_id = $1 AND ($2::int[] IS NULL OR c.employee_id = ANY($2))
         AND ($3::int IS NULL OR p.id = $3)
       ORDER BY c.id DESC LIMIT 200`,
      [company, employees, filters.original_period_id ?? null],
    );
  }

  async create(
    actor: AuthenticatedUser,
    dto: CreatePayrollStatutoryCorrectionDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      if (dto.settlement_id) {
        const source = await this.settlementCorrectionSource(
          manager,
          actor,
          company,
          dto,
        );
        return this.saveDraft(manager, actor, source, dto);
      }
      const source = await this.correctionSource(
        manager,
        actor,
        company,
        dto,
        dto.scheme_code,
      );
      return this.saveDraft(manager, actor, source, dto);
    });
  }

  async payePeriods(actor: AuthenticatedUser, employeeId: number) {
    const company = this.access.ensureActorCompanyId(actor);
    await this.employee(
      this.db.manager,
      actor,
      company,
      employeeId,
      'payroll:arrears-prepare',
    );
    return this.db.query<{ id: number; label: string }[]>(
      `SELECT p.id, concat_ws(' · ', calendar.name, p.name) AS label
       FROM payroll_runs run JOIN payroll_periods p ON (p.company_id,p.id) = (run.company_id,run.period_id)
       JOIN payroll_calendars calendar ON (calendar.company_id,calendar.id) = (p.company_id,p.calendar_id)
       WHERE run.company_id = $1 AND run.status = 'LOCKED'
         AND run.results @> jsonb_build_array(jsonb_build_object('employeeId',$2::int))
       ORDER BY p.start_date DESC, p.id DESC`,
      [company, employeeId],
    );
  }

  async earningCorrectionOptions(
    actor: AuthenticatedUser,
    employeeId: number,
    periodId: number,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    await this.employee(
      this.db.manager,
      actor,
      company,
      employeeId,
      'payroll:arrears-prepare',
    );
    return this.linkableEarningCorrections(
      this.db.manager,
      company,
      employeeId,
      periodId,
    );
  }

  private linkableEarningCorrections(
    manager: EntityManager,
    company: number,
    employeeId: number,
    periodId: number,
    id?: number,
  ) {
    return manager.query<{ id: number; label: string }[]>(
      `
      SELECT c.id, concat_ws(' · ',c.earning_code,a.source_reference,d.reference) AS label
      FROM payroll_earning_source_corrections c
      LEFT JOIN payroll_arrears a ON (a.company_id,a.id)=(c.company_id,c.arrears_id)
      LEFT JOIN payroll_employee_deductions d ON (d.company_id,d.id)=(c.company_id,c.recovery_id)
      WHERE (c.company_id,c.employee_id,c.source_period_id)=($1,$2,$3)
        AND ($4::int IS NULL OR c.id=$4)
        AND (a.status='APPROVED' OR (d.approved_by IS NOT NULL AND d.status IN ('APPROVED','SUSPENDED','DISPUTED')))
      ORDER BY c.id DESC LIMIT 100`,
      [company, employeeId, periodId, id ?? null],
    );
  }

  async previewPaye(actor: AuthenticatedUser, dto: HistoricalPayeSourceDto) {
    const company = this.access.ensureActorCompanyId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const source = await this.correctionSource(manager, actor, company, dto);
      return this.calculatePaye(manager, source, dto.adjustments);
    });
  }

  async paidPayeSettlements(actor: AuthenticatedUser, employeeId: number) {
    const company = this.access.ensureActorCompanyId(actor);
    await this.employee(
      this.db.manager,
      actor,
      company,
      employeeId,
      'payroll:arrears-prepare',
    );
    return this.db.query<
      { id: number; period_id: number; label: string; scheme_code: string }[]
    >(
      `SELECT s.id,s.period_id,concat_ws(' · ',s.reference,s.exit_date::text) AS label,line->>'scheme_code' AS scheme_code
       FROM payroll_exit_settlements s
       CROSS JOIN LATERAL jsonb_array_elements(s.calculation #> '{report,statutory}') line
       WHERE s.company_id=$1 AND s.employee_id=$2 AND s.status='PAID'
         AND s.route<>'REGULAR' AND s.run_id IS NULL AND line->>'scheme_type'='INCOME_TAX'
       ORDER BY s.exit_date DESC,s.id DESC LIMIT 100`,
      [company, employeeId],
    );
  }

  async payeInputs(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.access.ensureActorCompanyId(actor);
    await this.employee(
      this.db.manager,
      actor,
      companyId,
      employeeId,
      'payroll:arrears-read',
    );
    const [reliefs, transfers] = await Promise.all([
      this.db.query<Record<string, unknown>[]>(
        `SELECT *,effective_from::text,effective_to::text FROM payroll_paye_relief_assignments
        WHERE company_id=$1 AND employee_id=$2 ORDER BY id DESC LIMIT 50`,
        [companyId, employeeId],
      ),
      this.db.query<Record<string, unknown>[]>(
        `SELECT review.*, period.name AS period_name FROM payroll_paye_transfer_reviews review
        JOIN payroll_periods period ON (period.company_id,period.id)=(review.company_id,review.period_id)
        WHERE review.company_id=$1 AND review.employee_id=$2 ORDER BY review.id DESC LIMIT 50`,
        [companyId, employeeId],
      ),
    ]);
    return { reliefs, transfers };
  }

  async payeInputOptions(
    actor: AuthenticatedUser,
    employeeId?: number,
    search = '',
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    if (employeeId)
      await this.employee(
        this.db.manager,
        actor,
        companyId,
        employeeId,
        'payroll:arrears-read',
      );
    const ids = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-read']),
    );
    const [employees, periods] = await Promise.all([
      this.db.query<{ id: number; label: string }[]>(
        `
        SELECT id, concat_ws(' · ',employee_no,concat_ws(' ',first_name,last_name)) AS label
        FROM employees WHERE company_id=$1 AND ($2::int[] IS NULL OR id=ANY($2))
          AND company_user_id IS DISTINCT FROM $3
          AND (id=$5 OR concat_ws(' ',employee_no,first_name,last_name) ILIKE $4)
        ORDER BY (id=$5) DESC NULLS LAST,employee_no LIMIT 50`,
        [
          companyId,
          ids,
          member,
          `%${search.trim().slice(0, 100)}%`,
          employeeId ?? null,
        ],
      ),
      employeeId && hasPermission(actor.permissions, 'payroll:arrears-prepare')
        ? this.db.query<{ id: number; label: string }[]>(
            `
          SELECT p.id, concat_ws(' · ',c.name,p.name) AS label
          FROM payroll_periods p JOIN payroll_calendars c ON (c.company_id,c.id)=(p.company_id,p.calendar_id)
          WHERE p.company_id=$1 AND p.status IN ('SCHEDULED','OPEN','PROCESSING') AND c.frequency IN ('WEEKLY','FORTNIGHTLY')
            AND EXISTS (SELECT 1 FROM employee_payroll_enrollments e
              WHERE (e.company_id,e.calendar_id)=(p.company_id,p.calendar_id) AND e.employee_id=$2
                AND e.status IN ('ACTIVE','ENDED') AND e.effective_from <= p.end_date
                AND (e.effective_to IS NULL OR e.effective_to >= p.start_date))
          ORDER BY p.payment_date DESC,p.id DESC LIMIT 180`,
            [companyId, employeeId],
          )
        : [],
    ]);
    return { employees, periods };
  }

  async createPayeRelief(actor: AuthenticatedUser, dto: CreatePayeReliefDto) {
    const companyId = this.access.ensureActorCompanyId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      await this.employee(
        manager,
        actor,
        companyId,
        dto.employee_id,
        'payroll:arrears-prepare',
      );
      if (
        dto.effective_from > dto.effective_to ||
        !PayrollMoney.toCents(dto.amount) ||
        !PayrollMoney.toCents(dto.maximum_per_payment)
      )
        throw new BadRequestException(
          'Enter an ordered eligibility window, a positive relief and a positive per-payment limit.',
        );
      const [row] = await manager.query<{ id: number }[]>(
        `INSERT INTO payroll_paye_relief_assignments
        (company_id,employee_id,relief_code,jurisdiction,tax_residency,employment_tax_category,currency,amount,maximum_per_payment,
         effective_from,effective_to,authority_reference,evidence_reference,prepared_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [
          companyId,
          dto.employee_id,
          dto.relief_code,
          dto.jurisdiction,
          dto.tax_residency,
          dto.employment_tax_category,
          dto.currency,
          dto.amount,
          dto.maximum_per_payment,
          dto.effective_from,
          dto.effective_to,
          dto.authority_reference.trim(),
          dto.evidence_reference.trim(),
          this.access.ensureActorMembershipId(actor),
        ],
      );
      await this.auditPayeInput(manager, actor, 'relief', row.id, 'created', {
        ...dto,
      });
      return row;
    });
  }

  async createPayeTransfer(
    actor: AuthenticatedUser,
    dto: CreatePayeTransferReviewDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const employee = await this.employee(
        manager,
        actor,
        companyId,
        dto.employee_id,
        'payroll:arrears-prepare',
      );
      const source = await this.transferSource(
        manager,
        employee,
        dto.original_period_id,
        dto.scheme_code,
        dto.method,
      );
      const [row] = await manager.query<{ id: number }[]>(
        `INSERT INTO payroll_paye_transfer_reviews
        (company_id,employee_id,period_id,scheme_code,method,prior_fingerprint,prior_totals,authority_reference,prepared_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
        [
          companyId,
          dto.employee_id,
          dto.original_period_id,
          source.schemeCode,
          dto.method,
          source.fingerprint,
          JSON.stringify(source.totals),
          dto.authority_reference.trim(),
          this.access.ensureActorMembershipId(actor),
        ],
      );
      if (!row)
        throw new ConflictException(
          'A review already covers these earlier PAYE amounts.',
        );
      await this.auditPayeInput(manager, actor, 'transfer', row.id, 'created', {
        ...dto,
        ...source,
      });
      return row;
    });
  }

  async decidePayeInput(
    actor: AuthenticatedUser,
    kind: string,
    id: number,
    dto: DecidePayeInputDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    if (kind !== 'relief' && kind !== 'transfer')
      throw new BadRequestException('Choose a relief or transfer review.');
    const table =
      kind === 'relief'
        ? 'payroll_paye_relief_assignments'
        : 'payroll_paye_transfer_reviews';
    const reviewer = kind === 'relief' ? 'reviewed_by' : 'approved_by';
    const reviewedAt = kind === 'relief' ? 'reviewed_at' : 'approved_at';
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [row] = await manager.query<PayeInputDecisionRow[]>(
        `SELECT * FROM ${table} WHERE company_id=$1 AND id=$2 FOR UPDATE`,
        [companyId, id],
      );
      if (!row) throw new NotFoundException('PAYE review not found.');
      const employee = await this.employee(
        manager,
        actor,
        companyId,
        row.employee_id,
        'payroll:arrears-approve',
      );
      if (row.prepared_by === memberId)
        throw new ForbiddenException(
          'An independent reviewer must decide this PAYE input.',
        );
      if (row.status !== 'DRAFT')
        throw new ConflictException(
          'This PAYE review has already been decided.',
        );
      if (dto.action === 'APPROVE') {
        if (kind === 'transfer') {
          const source = await this.transferSource(
            manager,
            employee,
            row.period_id,
            row.scheme_code,
            row.method,
          );
          if (source.fingerprint !== row.prior_fingerprint)
            throw new ConflictException(
              'Earlier withholding changed. Reject this review and prepare a fresh one.',
            );
        } else {
          const [overlap] = await manager.query<{ id: number }[]>(
            `SELECT id FROM payroll_paye_relief_assignments
            WHERE company_id=$1 AND employee_id=$2 AND relief_code=$3 AND status='APPROVED'
              AND effective_from<=$5::date AND effective_to>=$4::date AND jurisdiction=$6
              AND tax_residency=$7 AND employment_tax_category=$8 AND currency=$9`,
            [
              companyId,
              row.employee_id,
              row.relief_code,
              row.effective_from,
              row.effective_to,
              row.jurisdiction,
              row.tax_residency,
              row.employment_tax_category,
              row.currency,
            ],
          );
          if (overlap)
            throw new ConflictException(
              'This employee already has an approved relief with the same code, eligibility and date window.',
            );
        }
      }
      const status = dto.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      await manager.query(
        `UPDATE ${table} SET status=$3,${reviewer}=$4,${reviewedAt}=now() WHERE company_id=$1 AND id=$2`,
        [companyId, id, status, memberId],
      );
      await this.auditPayeInput(
        manager,
        actor,
        kind,
        id,
        status.toLowerCase(),
        { reason: dto.reason.trim() },
      );
      return { id, status };
    });
  }

  private async transferSource(
    manager: EntityManager,
    employee: Employee,
    periodId: number,
    expectedScheme: string | undefined,
    method: CreatePayeTransferReviewDto['method'],
  ) {
    const companyId = employee.company_id;
    const period = await manager
      .getRepository(PayrollPeriod)
      .findOneBy({ companyId, id: periodId });
    if (!period || !['SCHEDULED', 'OPEN', 'PROCESSING'].includes(period.status))
      throw new BadRequestException(
        'Choose an unlocked payroll period for the receiving branch.',
      );
    const [calendar, settings] = await Promise.all([
      manager
        .getRepository(PayrollCalendar)
        .findOneBy({ companyId, id: period.calendarId }),
      manager.getRepository(PayrollSettings).findOneBy({ companyId }),
    ]);
    if (!calendar || !isSubmonthly(calendar.frequency) || !settings)
      throw new BadRequestException(
        'Payroll transfer review requires company settings and a weekly or fortnightly calendar.',
      );
    const date =
      employee.exit_date && employee.exit_date < period.endDate
        ? employee.exit_date
        : period.endDate;
    const [branch, taxes, cycle, enrollments] = await Promise.all([
      employeeBranchPayrollJurisdiction(manager, employee, date),
      manager
        .getRepository(EmployeeTaxDetails)
        .findBy({ companyId, employeeId: employee.id }),
      loadStatutoryPayCycle(manager, period, employee.id, calendar.frequency),
      manager.getRepository(EmployeePayrollEnrollment).findBy({
        companyId,
        employeeId: employee.id,
        calendarId: calendar.id,
        status: In([
          EmployeePayrollEnrollmentStatusEnum.ACTIVE,
          EmployeePayrollEnrollmentStatusEnum.ENDED,
        ]),
      }),
    ]);
    if (
      !enrollments.some(({ effectiveFrom, effectiveTo }) =>
        coversEmployeeDate(effectiveFrom, effectiveTo, date),
      )
    )
      throw new BadRequestException(
        'Choose a receiving period that covers the employee’s approved payroll enrollment.',
      );
    const tax = taxes.filter((item) =>
      coversEmployeeDate(item.effectiveFrom, item.effectiveTo, date),
    );
    if (branch.problem || tax.length !== 1 || !cycle)
      throw new BadRequestException(
        branch.problem ?? 'Verify the employee’s tax details for this period.',
      );
    const schemes = await loadEffectiveStatutorySchemes(
      manager,
      companyId,
      period.paymentDate,
      settings.jurisdictionCode,
      branch.jurisdiction,
    );
    const current = schemes.filter(
      (scheme) =>
        scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
        !statutorySkipReason(scheme, {
          memberships: [],
          loanBeneficiary: false,
          employmentType: employee.employment_type?.toUpperCase(),
          employerSector: settings.employerSector,
          taxResidencyCode: tax[0].taxResidencyCode,
          employmentTaxCategory: tax[0].employmentTaxCategory,
          requirePayeCoverage: true,
        }),
    );
    const rule = current[0]?.payCycleRules?.find(
      ({ frequency }) => frequency === calendar.frequency,
    );
    const prior = cycle.prior.filter(
      ({ scheme_type }) => scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
    );
    const schemeCode = current[0]?.schemeCode;
    if (
      current.length !== 1 ||
      !schemeCode ||
      (expectedScheme && expectedScheme !== schemeCode) ||
      !current[0].versionId ||
      !rule ||
      !prior.some((line) => line.scheme_code !== schemeCode)
    )
      throw new ConflictException(
        'Choose the approved PAYE scheme for the receiving branch with earlier withholding from another scheme in the same month.',
      );
    const previousCodes = [
      ...new Set(
        prior
          .map(({ scheme_code }) => scheme_code)
          .filter((code) => code !== schemeCode),
      ),
    ];
    const previousSchemes = await manager
      .getRepository(StatutoryScheme)
      .findBy({ companyId, code: In(previousCodes) });
    const receivingJurisdiction =
      branch.jurisdiction ?? settings.jurisdictionCode;
    if (
      previousSchemes.length !== previousCodes.length ||
      !previousSchemes.some(
        ({ jurisdictionCode }) => jurisdictionCode !== receivingJurisdiction,
      )
    )
      throw new ConflictException(
        'A branch transfer review requires verified earlier withholding in another jurisdiction.',
      );
    if (method === 'CARRY_FORWARD' && rule.method !== 'MONTH_TO_DATE')
      throw new BadRequestException(
        'Carry-forward is available for month-to-date PAYE.',
      );
    if (
      method === 'CARRY_FORWARD' &&
      previousSchemes.some(
        ({ jurisdictionCode }) => jurisdictionCode === receivingJurisdiction,
      )
    )
      throw new ConflictException(
        'Reconcile earlier PAYE rule changes within the receiving jurisdiction before carrying withholding forward.',
      );
    return {
      schemeCode,
      fingerprint: payeTransferFingerprint(
        cycle,
        schemeCode,
        current[0].versionId,
      ),
      totals: prior.map(({ scheme_code, employee_amount, pay_cycle }) => ({
        scheme_code,
        employee_amount,
        eligible_base: pay_cycle?.eligible_base,
      })),
    };
  }

  private auditPayeInput(
    manager: EntityManager,
    actor: AuthenticatedUser,
    kind: PayeInputKind,
    id: number,
    action: string,
    summary: Record<string, unknown>,
  ) {
    return this.audit.log(
      {
        actor,
        entityType: `PAYROLL_PAYE_${kind.toUpperCase()}`,
        entityId: id,
        action: `payroll.paye_${kind}.${action}`,
        summary,
      },
      manager,
    );
  }

  async submitPaye(actor: AuthenticatedUser, dto: SubmitHistoricalPayeDto) {
    const company = this.access.ensureActorCompanyId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const source = await this.correctionSource(manager, actor, company, dto);
      const preview = await this.calculatePaye(
        manager,
        source,
        dto.adjustments,
      );
      if (preview.calculation_fingerprint !== dto.calculation_fingerprint)
        throw new ConflictException(
          'The PAYE correction has changed. Recalculate and review the new difference before submitting.',
        );
      return this.saveDraft(
        manager,
        actor,
        source,
        {
          ...dto,
          corrected_employee: preview.paye_calculation.recalculated_paye,
          corrected_employer: source.beforeEmployer,
        },
        preview.paye_calculation,
      );
    });
  }

  private async correctionSource(
    manager: EntityManager,
    actor: AuthenticatedUser,
    company: number,
    dto: HistoricalPayeSourceDto,
    schemeCode?: string,
  ) {
    await this.employee(
      manager,
      actor,
      company,
      dto.employee_id,
      'payroll:arrears-prepare',
    );
    const run = await manager.getRepository(PayrollRun).findOneBy({
      companyId: company,
      periodId: dto.original_period_id,
      status: 'LOCKED',
    });
    const result = run?.results.find(
      ({ employeeId }) => employeeId === dto.employee_id,
    );
    const lines = result?.report?.statutory ?? [];
    const paye = schemeCode
      ? []
      : lines.filter(
          ({ scheme_type }) =>
            scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
        );
    if (paye.length > 1)
      throw new ConflictException(
        'The locked payroll has multiple PAYE lines. Review the original evidence before correcting it.',
      );
    const original = schemeCode
      ? lines.find(({ scheme_code }) => scheme_code === schemeCode)
      : paye[0];
    if (!run || !result || !original)
      throw new NotFoundException(
        schemeCode
          ? 'Choose an employee and statutory line from finalized payroll.'
          : 'No PAYE line was recorded for this employee in the locked payroll.',
      );
    const scheme = await manager.getRepository(StatutoryScheme).findOneBy({
      companyId: company,
      code: original.scheme_code,
    });
    if (!scheme)
      throw new ConflictException(
        'The original statutory scheme is unavailable.',
      );
    const [previous] = await manager.query<
      Pick<
        Correction,
        'id' | 'corrected_employee' | 'corrected_employer' | 'paye_calculation'
      >[]
    >(
      `SELECT id,corrected_employee,corrected_employer,paye_calculation FROM payroll_statutory_corrections
       WHERE (company_id,source_run_id,employee_id,scheme_code) = ($1,$2,$3,$4)
         AND status = 'RECONCILED' ORDER BY id DESC LIMIT 1`,
      [company, run.id, dto.employee_id, original.scheme_code],
    );
    return {
      run,
      result,
      original,
      scheme,
      companyId: company,
      runId: run.id,
      settlementId: null,
      previousId: previous?.id ?? null,
      previousAdjustments: previous?.paye_calculation?.adjustments ?? [],
      beforeEmployee: previous?.corrected_employee ?? original.employee_amount,
      beforeEmployer: previous?.corrected_employer ?? original.employer_amount,
    };
  }

  private async settlementCorrectionSource(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    dto: CreatePayrollStatutoryCorrectionDto,
  ) {
    await this.employee(
      manager,
      actor,
      companyId,
      dto.employee_id,
      'payroll:arrears-prepare',
    );
    const [settlement] = await manager.query<
      { id: number; calculation: PayrollRunResult }[]
    >(
      `SELECT id,calculation FROM payroll_exit_settlements
       WHERE (company_id,id,employee_id,period_id)=($1,$2,$3,$4)
         AND status='PAID' AND route<>'REGULAR' AND run_id IS NULL FOR UPDATE`,
      [companyId, dto.settlement_id, dto.employee_id, dto.original_period_id],
    );
    const result = settlement?.calculation;
    const matches = result?.report?.statutory?.filter(
      (line) => line.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
    );
    const original = matches?.[0];
    if (
      !result ||
      matches?.length !== 1 ||
      !original ||
      original.scheme_code !== dto.scheme_code
    )
      throw new NotFoundException(
        'Choose the PAYE line of a paid independent settlement.',
      );
    const scheme = await manager.getRepository(StatutoryScheme).findOneBy({
      companyId,
      code: original.scheme_code,
    });
    if (!scheme || scheme.schemeType !== StatutorySchemeTypeEnum.INCOME_TAX)
      throw new ConflictException('The original PAYE scheme is unavailable.');
    const [prior] = await manager.query<
      Pick<Correction, 'corrected_employee' | 'corrected_employer'>[]
    >(
      `SELECT corrected_employee,corrected_employer FROM payroll_statutory_corrections
       WHERE (company_id,source_settlement_id,employee_id,scheme_code)=($1,$2,$3,$4)
         AND status='RECONCILED' ORDER BY id DESC LIMIT 1`,
      [companyId, settlement.id, dto.employee_id, original.scheme_code],
    );
    return {
      companyId,
      runId: null,
      settlementId: settlement.id,
      result,
      original,
      scheme,
      previousAdjustments: [],
      beforeEmployee: prior?.corrected_employee ?? original.employee_amount,
      beforeEmployer: prior?.corrected_employer ?? original.employer_amount,
    };
  }

  private async calculatePaye(
    manager: EntityManager,
    source: Awaited<
      ReturnType<PayrollStatutoryCorrectionsService['correctionSource']>
    >,
    newAdjustments: HistoricalPayeAdjustmentDto[] = [],
  ) {
    const {
      run,
      result,
      original,
      scheme,
      previousId,
      beforeEmployee,
      beforeEmployer,
      previousAdjustments,
    } = source;
    const adjustments = [...previousAdjustments, ...newAdjustments];
    if (
      new Set(
        adjustments.map(({ kind, evidence_reference, arrears_id }) =>
          JSON.stringify([kind, evidence_reference.trim(), arrears_id ?? null]),
        ),
      ).size !== adjustments.length
    )
      throw new BadRequestException(
        'Use a distinct evidence reference for each taxable input adjustment.',
      );
    for (const item of newAdjustments) {
      if (item.kind !== 'ARREARS') continue;
      const [arrears] = await manager.query<{ amount: string }[]>(
        `SELECT amount::text FROM payroll_arrears
        WHERE company_id=$1 AND employee_id=$2 AND source_period_id=$3 AND id=$4 AND status='APPROVED' AND currency=$5`,
        [
          run.companyId,
          result.employeeId,
          run.periodId,
          item.arrears_id,
          result.currency,
        ],
      );
      const linkedAmount = adjustments
        .filter(
          (change) =>
            change.kind === 'ARREARS' && change.arrears_id === item.arrears_id,
        )
        .reduce(
          (total, change) => total + PayrollMoney.toCents(change.amount),
          0n,
        );
      if (
        !arrears ||
        linkedAmount < 0n ||
        linkedAmount > PayrollMoney.toCents(arrears.amount)
      )
        throw new BadRequestException(
          'Link the taxable arrears to an approved case for this employee and original payroll period.',
        );
    }
    const payeCalculation = await recalculateHistoricalPaye(
      manager,
      run,
      result,
      original,
      scheme,
      adjustments,
    );
    const difference =
      PayrollMoney.toCents(payeCalculation.recalculated_paye) -
      PayrollMoney.toCents(beforeEmployee);
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          run.companyId,
          run.id,
          result.employeeId,
          result.currency,
          scheme.code,
          previousId,
          beforeEmployee,
          beforeEmployer,
          payeCalculation,
        ]),
      )
      .digest('hex');
    return {
      scheme_code: scheme.code,
      jurisdiction: scheme.jurisdictionCode,
      currency: result.currency,
      current_paye: beforeEmployee,
      employee_difference: PayrollMoney.fromCents(difference),
      has_difference: difference !== 0n,
      can_submit: difference !== 0n || newAdjustments.length > 0,
      paye_calculation: payeCalculation,
      calculation_fingerprint: fingerprint,
    };
  }

  private async saveDraft(
    manager: EntityManager,
    actor: AuthenticatedUser,
    source: Awaited<
      ReturnType<
        PayrollStatutoryCorrectionsService[
          | 'correctionSource'
          | 'settlementCorrectionSource']
      >
    >,
    dto: Omit<CreatePayrollStatutoryCorrectionDto, 'scheme_code'>,
    calculation?: HistoricalPayeCalculation,
  ) {
    const {
      companyId,
      runId,
      settlementId,
      result,
      original,
      scheme,
      beforeEmployee,
      beforeEmployer,
    } = source;
    const earningCorrectionId = dto.earning_source_correction_id;
    if (
      earningCorrectionId &&
      !(
        await this.linkableEarningCorrections(
          manager,
          companyId,
          dto.employee_id,
          dto.original_period_id,
          earningCorrectionId,
        )
      ).length
    )
      throw new BadRequestException(
        'Select an approved earning correction for this employee and original payroll period.',
      );
    if (
      scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
      PayrollMoney.toCents(dto.corrected_employer) !==
        PayrollMoney.toCents(beforeEmployer)
    )
      throw new BadRequestException(
        'PAYE corrections must preserve the employer amount.',
      );
    const paymentRules = dto.use_actual_payment_rules
      ? await this.paymentRuleEvidence(manager, source)
      : null;
    if (
      PayrollMoney.toCents(dto.corrected_employee) ===
        PayrollMoney.toCents(beforeEmployee) &&
      PayrollMoney.toCents(dto.corrected_employer) ===
        PayrollMoney.toCents(beforeEmployer) &&
      !paymentRules &&
      (calculation?.adjustments?.length ?? 0) <=
        source.previousAdjustments.length
    )
      throw new BadRequestException(
        'The corrected amounts match the current reconciled amounts.',
      );
    const [created] = await manager.query<Correction[]>(
      `INSERT INTO payroll_statutory_corrections (company_id,employee_id,source_run_id,scheme_code,
         jurisdiction,currency,prior_employee,prior_employer,corrected_employee,corrected_employer,
         reference,authority_reference,reason,prepared_by,paye_calculation,source_settlement_id,payment_rule_evidence,earning_source_correction_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18)
       ON CONFLICT DO NOTHING RETURNING *`,
      [
        companyId,
        dto.employee_id,
        runId,
        original.scheme_code,
        scheme.jurisdictionCode,
        result.currency,
        beforeEmployee,
        beforeEmployer,
        dto.corrected_employee,
        dto.corrected_employer,
        dto.reference.trim(),
        dto.authority_reference.trim(),
        dto.reason.trim(),
        this.access.ensureActorMembershipId(actor),
        calculation ?? null,
        settlementId,
        paymentRules ? JSON.stringify(paymentRules) : null,
        earningCorrectionId ?? null,
      ],
    );
    if (!created)
      throw new ConflictException(
        'A correction with this reference or source is already open.',
      );
    await this.audit.log(
      {
        actor,
        entityType: 'PAYROLL_STATUTORY_CORRECTION',
        entityId: created.id,
        action: 'payroll.statutory_correction.created',
        summary: {
          sourceRunId: runId,
          sourceSettlementId: settlementId,
          earningSourceCorrectionId: earningCorrectionId ?? null,
          ...(paymentRules && { paymentRules }),
          reason: dto.reason.trim(),
          ...(calculation && { payeVersionId: calculation.version_id }),
        },
      },
      manager,
    );
    return created;
  }

  private async paymentRuleEvidence(
    manager: EntityManager,
    source: Awaited<
      ReturnType<
        PayrollStatutoryCorrectionsService[
          | 'correctionSource'
          | 'settlementCorrectionSource']
      >
    >,
  ): Promise<PayePaymentRuleEvidence[]> {
    const { companyId, runId, settlementId, result, scheme } = source;
    if (scheme.schemeType !== StatutorySchemeTypeEnum.INCOME_TAX)
      throw new BadRequestException(
        'Actual-payment rule evidence is available for PAYE.',
      );
    const payments = settlementId
      ? await manager.query<{ date: string; amount: string }[]>(
          `SELECT p.paid_on::text AS date,p.amount::text FROM payroll_exit_settlement_payments p
           WHERE p.company_id=$1 AND p.settlement_id=$2 AND p.kind='PAYMENT'
             AND NOT EXISTS (SELECT 1 FROM payroll_exit_settlement_payments r
               WHERE (r.company_id,r.settlement_id,r.reverses_id)=(p.company_id,p.settlement_id,p.id)
                 AND r.kind='REVERSAL')`,
          [companyId, settlementId],
        )
      : await manager.query<{ date: string; amount: string }[]>(
          `SELECT p.settlement_date::text AS date,p.amount::text FROM payroll_verified_wage_payments p
           WHERE p.company_id=$1 AND p.run_id=$2 AND p.target=$3 AND p.currency=$4`,
          [companyId, runId, `salary:${result.employeeId}`, result.currency],
        );
    if (
      !payments.length ||
      PayrollMoney.add(...payments.map(({ amount }) => amount)) !==
        result.netSalary
    )
      throw new ConflictException(
        'Verify the complete salary payment before reviewing actual PAYE rules.',
      );
    const dates = [...new Set(payments.map(({ date }) => date))].sort();
    const employee = await manager.getRepository(Employee).findOneByOrFail({
      company_id: companyId,
      id: result.employeeId,
    });
    const settings = await manager
      .getRepository(PayrollSettings)
      .findOneBy({ companyId });
    const taxes = await manager
      .getRepository(EmployeeTaxDetails)
      .findBy({ companyId, employeeId: result.employeeId });
    const employmentTypes = await loadSalaryStructureEmploymentTypes(
      manager,
      employee,
    );
    const evidence: PayePaymentRuleEvidence[] = [];
    for (const date of dates) {
      const branch = await employeeBranchPayrollJurisdiction(
        manager,
        employee,
        date,
      );
      if (branch.problem) throw new ConflictException(branch.problem);
      const profile = taxes.filter((record) =>
        coversEmployeeDate(record.effectiveFrom, record.effectiveTo, date),
      );
      const rules = await loadEffectiveStatutorySchemes(
        manager,
        companyId,
        date,
        scheme.jurisdictionCode,
        branch.jurisdiction,
      );
      const matches = rules.filter(
        (rule) =>
          rule.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
          !statutorySkipReason(rule, {
            memberships: [],
            loanBeneficiary: false,
            employmentType: employmentTypes.on(date)?.toUpperCase(),
            employerSector: settings?.employerSector,
            requirePayeCoverage: true,
            taxResidencyCode: profile[0]?.taxResidencyCode,
            employmentTaxCategory: profile[0]?.employmentTaxCategory,
          }),
      );
      const rule = matches[0];
      if (
        profile.length !== 1 ||
        matches.length !== 1 ||
        !rule.versionId ||
        !rule.versionNumber
      )
        throw new ConflictException(
          `Verify the employee tax profile and approve exactly one PAYE rule for ${date}.`,
        );
      evidence.push({
        date,
        scheme_code: rule.schemeCode,
        version_id: rule.versionId,
        version_number: rule.versionNumber,
      });
    }
    return evidence;
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    dto: DecidePayrollStatutoryCorrectionDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const [row] = await manager.query<Correction[]>(
        `SELECT c.*, filed_on::text AS filed_on FROM payroll_statutory_corrections c
         WHERE (company_id,id) = ($1,$2) FOR UPDATE`,
        [company, id],
      );
      if (!row) throw new NotFoundException('Statutory correction not found.');
      await this.employee(
        manager,
        actor,
        company,
        row.employee_id,
        'payroll:arrears-approve',
      );
      if (member === row.prepared_by)
        throw new ForbiddenException(
          'An independent payroll approver must confirm the correction.',
        );
      const [from, to] = transitions[dto.action];
      if (row.status !== from || row.version !== dto.expected_version)
        throw new ConflictException(
          'The statutory correction changed. Reload the record.',
        );
      if (
        (dto.action === 'FILE' || dto.action === 'RECONCILE') &&
        (!dto.evidence_reference?.trim() ||
          !dto.date ||
          dto.date > payrollBusinessDate())
      )
        throw new BadRequestException(
          'Provide an evidence reference and a date no later than today.',
        );
      if (dto.action === 'RECONCILE') {
        if (dto.date! < row.filed_on!)
          throw new BadRequestException(
            'Reconciliation cannot precede filing.',
          );
        const employee =
          PayrollMoney.toCents(row.corrected_employee) -
          PayrollMoney.toCents(row.prior_employee);
        const employer =
          PayrollMoney.toCents(row.corrected_employer) -
          PayrollMoney.toCents(row.prior_employer);
        if (
          dto.employee_difference === undefined ||
          dto.employer_difference === undefined ||
          PayrollMoney.toCents(dto.employee_difference) !== employee ||
          PayrollMoney.toCents(dto.employer_difference) !== employer
        )
          throw new BadRequestException(
            'The authority statement must match both approved differences.',
          );
      }

      const [updated] = await manager.query<Correction[]>(
        `WITH changed AS (
           UPDATE payroll_statutory_corrections SET status = $3::varchar, version = version + 1,
             reviewed_by = COALESCE(reviewed_by,$4),
             filing_reference = CASE WHEN $3::varchar = 'FILED' THEN $5 ELSE filing_reference END,
             filed_on = CASE WHEN $3::varchar = 'FILED' THEN $6::date ELSE filed_on END,
             reconciliation_reference = CASE WHEN $3::varchar = 'RECONCILED' THEN $5 ELSE reconciliation_reference END,
             reconciled_on = CASE WHEN $3::varchar = 'RECONCILED' THEN $6::date ELSE reconciled_on END
           WHERE (company_id,id) = ($1,$2) RETURNING *
         ) SELECT * FROM changed`,
        [
          company,
          id,
          to,
          member,
          dto.evidence_reference?.trim() ?? null,
          dto.date ?? null,
        ],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'PAYROLL_STATUTORY_CORRECTION',
          entityId: id,
          action: `payroll.statutory_correction.${dto.action.toLowerCase()}`,
          summary: {
            reason: dto.reason.trim(),
            evidenceReference: dto.evidence_reference,
            date: dto.date,
          },
        },
        manager,
      );
      return updated;
    });
  }

  private async employee(
    manager: EntityManager,
    actor: AuthenticatedUser,
    company: number,
    id: number,
    permission: string,
  ) {
    if (!hasPermission(actor.permissions, permission))
      throw new ForbiddenException(
        'Statutory correction permission is required.',
      );
    const employee = await manager
      .getRepository(Employee)
      .findOneBy({ company_id: company, id });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.access.assertCanAccessEmployee(
      narrowActorToPermissions(actor, [permission]),
      employee,
    );
    if (employee.company_user_id === actor.companyMembershipId)
      throw new ForbiddenException(
        'A different payroll member must manage this correction.',
      );
    return employee;
  }
}
