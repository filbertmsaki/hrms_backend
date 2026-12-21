import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, In } from 'typeorm';
import { NotificationsService } from '../../../notifications/notifications.service';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { Document } from '../../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../../documents/enums/document-module.enum';
import { HrDocumentsService } from '../../documents/hr-documents.service';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  AuthorizeProposedRecoveryDto,
  DeductionControlsDto,
  DeductionPayeeDto,
  DeductionPaymentEvidenceDto,
  LinkDeductionObligationsDto,
  RecordDeductionRemittanceDto,
  SaveDeductionLossReviewDto,
  TransferDeductionDto,
  DecideEmployeeDeductionDto,
  DraftDeductionCategoryDto,
  DraftEmployeeDeductionDto,
  EmployeeDeductionResponseDto,
  PayDeductionRefundDto,
  RecordRecoveryRepaymentDto,
  ReviseRecoveryScheduleDto,
  SubmitDeductionRefundDto,
  UploadDeductionDocumentDto,
  UploadRecoveryConsentDto,
} from '../dto/employee-deduction.dto';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollAccountingMapping } from '../entities/payroll-accounting.entities';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import type { PayrollRun } from '../entities/payroll-run.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  GlAccountTypeEnum,
  PayrollApprovalWorkflowTypeEnum,
  PayrollPostingEventEnum,
  PayrollPeriodStatusEnum,
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
} from '../payroll.enums';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollAuditService } from './payroll-audit.service';
import {
  financeCollectionLimit,
  type PayrollDeferredDeduction,
} from './payroll-carry-forward';
import { PayrollMoney as Money } from './payroll-money.util';
import { payrollAdjustmentChannels } from './payroll-adjustment-reminders.service';
import {
  decideAdjustmentApproval,
  snapshotAdjustmentApproval,
  type AdjustmentApprovalLevel,
} from './payroll-adjustment-approval';
import { payrollBusinessDate } from './payroll-setup.helpers';
import {
  deductionObligationLinks,
  deductionObligationOwners,
  deductionObligationSources,
  obligationReference,
  obligationSourceKey,
} from './payroll-deduction-obligations';
import {
  assertDeductionPayeesCanReverse,
  collectDeductionPayables,
  deductionCashJournal,
  deductionPayableRegister,
  postDeductionRefund,
  recordDeductionRemittance,
  reserveDeductionPayables,
  reverseDeductionRemittance,
} from './payroll-deduction-cash';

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
  source_period_id: number | null;
  source_earning_code: string | null;
  proposed_overpayment: string | null;
  consent_requested_on: string | null;
  approval_levels: AdjustmentApprovalLevel[];
};

export type PayrollDeductionApplication = {
  deductionId: number;
  categoryCode: string;
  componentCode: string;
  name: string;
  amount: string;
  outstandingAfter?: string;
  lossDamage?: true;
  obligationReference?: string;
  preTaxAuthority?: string;
};

export type PayrollRecoveryPlan = {
  applications: PayrollDeductionApplication[];
  deferred: PayrollDeferredDeduction[];
  financeLimit?: bigint;
  unscheduled?: string[];
};

type ReceiptJournalAccounts = {
  debitAccountId: number;
  creditAccountId: number;
};

/** Recovered through Staff Finance schedules, never as a deduction case. */
const financeComponents = ['STAFF_LOAN', 'ADVANCE'];

function postTaxDeduction(component: SalaryComponent) {
  return (
    component.status === PayrollRecordStatusEnum.ACTIVE &&
    component.category === SalaryComponentCategoryEnum.DEDUCTION &&
    component.calculationMethod !== SalaryComponentCalculationEnum.STATUTORY &&
    !component.statutorySchemeCode &&
    !component.includeInGross &&
    !component.includeInPaye &&
    !component.includeInPension &&
    !component.includeInSdl &&
    !component.includeInWcf &&
    !component.includeInConsolidatedSalary &&
    component.showOnPayslip
  );
}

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
  direct: string;
  payroll_collected: string;
  settlement_status: string;
};

type DirectRepayment = {
  id: number;
  deduction_id: number;
  amount: string;
  reference: string;
  paid_on: string;
  evidence: string;
  reverses_id: number | null;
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
    private readonly documents: HrDocumentsService,
  ) {}

  async categories(actor: AuthenticatedUser) {
    const company = this.access.ensureActorCompanyId(actor);
    return this.dataSource.query<Category[]>(
      `SELECT * FROM payroll_deduction_categories WHERE company_id = $1
        ORDER BY code, effective_from DESC, id DESC`,
      [company],
    );
  }

  async deductionControls(actor: AuthenticatedUser) {
    const company = await this.companyScope(actor, 'payroll:deductions-read');
    const [controls] = await this.dataSource.query<
      { aggregate_percent: string; protected_net: string; currency: string }[]
    >(
      `SELECT aggregate_percent::text,protected_net::text,currency FROM payroll_deduction_controls WHERE company_id=$1`,
      [company],
    );
    return controls ?? null;
  }

  async saveDeductionControls(
    actor: AuthenticatedUser,
    dto: DeductionControlsDto,
  ) {
    const company = await this.companyScope(actor, 'payroll:config');
    const member = this.access.ensureActorMembershipId(actor);
    if (
      Number(dto.aggregate_percent) <= 0 ||
      Number(dto.aggregate_percent) > 100
    )
      throw new BadRequestException(
        'Enter an aggregate cap above zero and up to 100 percent.',
      );
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const settings = await manager
        .getRepository(PayrollSettings)
        .findOneByOrFail({ companyId: company });
      await manager.query(
        `INSERT INTO payroll_deduction_controls (company_id,aggregate_percent,protected_net,currency,changed_by)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (company_id) DO UPDATE SET
        aggregate_percent=EXCLUDED.aggregate_percent, protected_net=EXCLUDED.protected_net, currency=EXCLUDED.currency, changed_by=EXCLUDED.changed_by`,
        [
          company,
          dto.aggregate_percent,
          dto.protected_net,
          settings.currency,
          member,
        ],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: 'controls',
          action: 'employee_deduction.controls_saved',
          summary: { ...dto, currency: settings.currency },
        },
        manager,
      );
      return { ...dto, currency: settings.currency };
    });
  }

  async obligationOverview(actor: AuthenticatedUser, employeeId: number) {
    const company = this.access.ensureActorCompanyId(actor);
    await this.employeeScope(
      actor,
      company,
      employeeId,
      'payroll:deductions-read',
    );
    const manager = this.dataSource.manager;
    const [sources, links, owners] = await Promise.all([
      deductionObligationSources(manager, company, employeeId),
      deductionObligationLinks(manager, company, employeeId),
      deductionObligationOwners(manager, company, employeeId),
    ]);
    return sources.map((row) => {
      const key = obligationSourceKey(row);
      const reference = links.get(key) ?? obligationReference(row.reference);
      return {
        ...row,
        obligation_reference: reference,
        collecting_source: reference ? owners.get(reference) === key : false,
      };
    });
  }

  async obligationEmployees(actor: AuthenticatedUser, search: string) {
    return this.employeeOptions(actor, search, 'payroll:deductions-read');
  }

  private async employeeOptions(
    actor: AuthenticatedUser,
    search: string,
    permission: string,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const ids = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, [permission]),
    );
    return this.dataSource.query<{ id: number; label: string }[]>(
      `
      SELECT id, concat_ws(' ', employee_no, first_name, last_name) AS label FROM employees
      WHERE company_id=$1 AND ($2::int[] IS NULL OR id=ANY($2))
        AND concat_ws(' ', employee_no, first_name, last_name) ILIKE $3
      ORDER BY first_name,last_name,id LIMIT 50`,
      [company, ids, `%${search.trim().slice(0, 100)}%`],
    );
  }

  async linkObligations(
    actor: AuthenticatedUser,
    dto: LinkDeductionObligationsDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    const reference = obligationReference(dto.obligation_reference);
    if (!reference)
      throw new BadRequestException('Enter the verified obligation reference.');
    await this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      await this.employeeScope(
        actor,
        company,
        dto.employee_id,
        'payroll:deductions-adjust',
        manager,
      );
      const valid = new Set(
        (
          await deductionObligationSources(manager, company, dto.employee_id)
        ).map(obligationSourceKey),
      );
      const chosen = new Set(dto.sources.map(obligationSourceKey));
      const owner = obligationSourceKey(dto.owner);
      if (
        dto.sources.some((source) => !valid.has(obligationSourceKey(source))) ||
        chosen.size !== dto.sources.length ||
        !chosen.has(owner)
      )
        throw new BadRequestException(
          'Choose distinct deduction records belonging to the employee.',
        );
      const [links, owners] = await Promise.all([
        deductionObligationLinks(manager, company, dto.employee_id),
        deductionObligationOwners(manager, company, dto.employee_id),
      ]);
      if (
        [...chosen].some(
          (source) => links.has(source) && links.get(source) !== reference,
        )
      )
        throw new ConflictException(
          'A selected record already belongs to another reviewed obligation. Keep the original reference when reconciling it.',
        );
      if (
        owners.has(reference) &&
        owners.get(reference) !== owner &&
        valid.has(owners.get(reference)!)
      )
        throw new ConflictException(
          'Resolve the original collecting source before transferring ownership of this obligation.',
        );
      await manager.query(
        `INSERT INTO payroll_deduction_obligation_links
          (company_id,employee_id,source_type,source_key,obligation_reference,reviewed_by)
        SELECT $1,$2,j.source_type,j.source_key,$3,$4 FROM jsonb_to_recordset($5::jsonb) j(source_type text,source_key text)
        ON CONFLICT (company_id,employee_id,source_type,source_key) DO UPDATE SET
          obligation_reference=EXCLUDED.obligation_reference,reviewed_by=EXCLUDED.reviewed_by`,
        [
          company,
          dto.employee_id,
          reference,
          member,
          JSON.stringify(dto.sources),
        ],
      );
      await manager.query(
        `INSERT INTO payroll_deduction_obligation_owners (company_id,employee_id,obligation_reference,source_type,source_key)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (company_id,employee_id,obligation_reference) DO UPDATE SET
          source_type=EXCLUDED.source_type,source_key=EXCLUDED.source_key`,
        [
          company,
          dto.employee_id,
          reference,
          dto.owner.source_type,
          dto.owner.source_key,
        ],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: `obligations-${dto.employee_id}`,
          action: 'employee_deduction.obligations_linked',
          summary: { reference, owner: dto.owner, sources: dto.sources },
        },
        manager,
      );
    });
    return this.obligationOverview(actor, dto.employee_id);
  }

  async payeeWorkspace(actor: AuthenticatedUser) {
    const company = await this.companyScope(actor, 'payroll:deductions-read');
    const manager = this.dataSource.manager;
    const [payees, payables, journal, components] = await Promise.all([
      manager.query<
        {
          component_code: string;
          payee_name: string;
          payee_reference: string;
          due_day: number;
        }[]
      >(
        `SELECT component_code,payee_name,payee_reference,due_day FROM payroll_deduction_payees WHERE company_id=$1 ORDER BY component_code`,
        [company],
      ),
      deductionPayableRegister(manager, company),
      deductionCashJournal(manager, company),
      manager.query<{ code: string; name: string }[]>(
        `SELECT c.code,c.name FROM salary_components c JOIN payroll_accounting_mappings m ON (m.company_id,m.component_id)=(c.company_id,c.id)
        JOIN payroll_gl_accounts g ON (g.company_id,g.id)=(m.company_id,m.credit_account_id)
        WHERE c.company_id=$1 AND c.category='DEDUCTION' AND c.status='ACTIVE' AND c.statutory_scheme_code IS NULL
          AND c.calculation_method<>'STATUTORY' AND c.code NOT IN ('STAFF_LOAN','ADVANCE') AND g.account_type='LIABILITY' AND g.status='ACTIVE' ORDER BY c.code`,
        [company],
      ),
    ]);
    return { payees, payables, journal, components };
  }

  async exportPayeeWorkspace(actor: AuthenticatedUser) {
    const scoped = narrowActorToPermissions(
      actor,
      ['payroll:deductions-read', 'payroll:runs-export'],
      true,
    );
    await this.companyScope(scoped, 'payroll:runs-export');
    const data = await this.payeeWorkspace(scoped);
    await this.audit.log({
      actor,
      entityType: 'EMPLOYEE_DEDUCTION_EXPORT',
      entityId: 'remittances',
      action: 'employee_deduction.cash_register_exported',
    });
    return data;
  }

  async savePayee(actor: AuthenticatedUser, dto: DeductionPayeeDto) {
    const company = await this.companyScope(actor, 'payroll:config');
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const component = await this.requireComponent(
        manager,
        company,
        dto.component_code,
      );
      const mapping = await manager
        .getRepository(PayrollAccountingMapping)
        .findOne({
          where: { companyId: company, componentId: component.id },
          relations: { creditAccount: true },
        });
      if (
        mapping?.creditAccount.accountType !== GlAccountTypeEnum.LIABILITY ||
        mapping.creditAccount.status !== PayrollRecordStatusEnum.ACTIVE
      )
        throw new ConflictException(
          'Map this deduction to an active liability account before adding a beneficiary.',
        );
      const value = {
        component_code: component.code,
        payee_name: dto.payee_name.trim(),
        payee_reference: dto.payee_reference.trim().toUpperCase(),
        due_day: dto.due_day,
      };
      await manager.query(
        `INSERT INTO payroll_deduction_payees (company_id,component_code,payee_name,payee_reference,due_day,changed_by)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (company_id,component_code) DO UPDATE SET
        payee_name=EXCLUDED.payee_name,payee_reference=EXCLUDED.payee_reference,due_day=EXCLUDED.due_day,changed_by=EXCLUDED.changed_by`,
        [
          company,
          value.component_code,
          value.payee_name,
          value.payee_reference,
          value.due_day,
          member,
        ],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: component.code,
          action: 'employee_deduction.payee_saved',
          summary: value,
        },
        manager,
      );
      return value;
    });
  }

  async remit(actor: AuthenticatedUser, dto: RecordDeductionRemittanceDto) {
    const company = await this.companyScope(actor, 'payroll:payments-confirm');
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      return recordDeductionRemittance(
        manager,
        company,
        this.access.ensureActorMembershipId(actor),
        dto,
      );
    });
  }

  async reverseRemittance(
    actor: AuthenticatedUser,
    id: number,
    dto: DeductionPaymentEvidenceDto,
  ) {
    const company = await this.companyScope(actor, 'payroll:payments-confirm');
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      return reverseDeductionRemittance(
        manager,
        company,
        this.access.ensureActorMembershipId(actor),
        id,
        dto,
      );
    });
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
              CASE WHEN d.proposed_overpayment IS NOT NULL THEN (
                SELECT original.net_salary::text FROM payroll_runs sr
                JOIN published_payslips original ON original.company_id=sr.company_id AND original.employee_id=d.employee_id
                  AND (original.payroll_run_id=sr.id OR (original.payroll_run_id IS NULL AND
                    original.reference='RUN-' || sr.id || '-' || original.employee_id))
                WHERE (sr.company_id,sr.period_id)=(d.company_id,d.source_period_id) AND sr.status='LOCKED'
                  AND original.currency=d.currency AND original.payment_status='PAID'
                  AND original.net_salary>0 AND original.wage_adjustment->>'hold' IS NULL LIMIT 1
              ) END AS confirmed_source_net,
              (coalesce(a.payroll, 0) + coalesce(a.direct, 0) - coalesce(f.refunded, 0))::text AS collected,
              coalesce(a.direct, 0)::text AS direct,
              coalesce(a.payroll, 0)::text AS payroll_collected,
              coalesce(f.refunded, 0)::text AS refunded,
              coalesce(a.reserved, 0)::text AS reserved,
              CASE WHEN d.status = 'APPROVED' AND coalesce(a.payroll, 0) + coalesce(a.direct, 0) = d.amount
                THEN 'COMPLETED' ELSE d.status END AS settlement_status,
              (CASE WHEN d.status IN ('WAIVED', 'CANCELLED', 'REJECTED') THEN 0
                 ELSE d.amount - coalesce(a.payroll, 0) - coalesce(a.direct, 0) END)::text AS outstanding
         FROM payroll_employee_deductions d
         JOIN payroll_deduction_categories c ON c.company_id = d.company_id AND c.id = d.category_id
         JOIN employees e ON e.company_id = d.company_id AND e.id = d.employee_id
         JOIN payroll_periods p ON p.company_id = d.company_id AND p.id = d.initial_period_id
         LEFT JOIN payroll_recovery_balances a ON (a.company_id,a.deduction_id) = (d.company_id,d.id)
         LEFT JOIN LATERAL (
           SELECT sum(amount) AS refunded FROM payroll_deduction_refunds r
            WHERE r.company_id = d.company_id AND r.deduction_id = d.id AND r.status = 'PAID'
         ) f ON true
        WHERE d.company_id = $1 AND ($2::int[] IS NULL OR d.employee_id = ANY($2))
          AND ($3::text IS NULL OR d.status = $3 OR
            ($3 = 'COMPLETED' AND d.status = 'APPROVED' AND coalesce(a.payroll,0) + coalesce(a.direct,0) = d.amount))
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

  async options(actor: AuthenticatedUser, search: string, employeeId?: number) {
    const company = this.access.ensureActorCompanyId(actor);
    if (employeeId)
      await this.employeeScope(
        actor,
        company,
        employeeId,
        'payroll:deductions-prepare',
      );
    const [employees, periods, components, settings, documents] =
      await Promise.all([
        this.employeeOptions(actor, search, 'payroll:deductions-prepare'),
        this.dataSource.query<{ id: number; label: string }[]>(
          `SELECT p.id, concat_ws(' · ', c.name, p.name, p.start_date::text) AS label
           FROM payroll_periods p JOIN payroll_calendars c ON c.company_id = p.company_id AND c.id = p.calendar_id
          WHERE p.company_id = $1 AND p.status IN ('SCHEDULED', 'OPEN', 'PROCESSING')
          ORDER BY p.start_date, p.id`,
          [company],
        ),
        this.dataSource.getRepository(SalaryComponent).find({
          where: {
            companyId: company,
            category: SalaryComponentCategoryEnum.DEDUCTION,
          },
          order: { displayOrder: 'ASC', name: 'ASC' },
        }),
        this.dataSource
          .getRepository(PayrollSettings)
          .findOneBy({ companyId: company }),
        employeeId
          ? this.dataSource.getRepository(Document).find({
              where: this.usableDocument(company, employeeId),
              order: { id: 'DESC' },
              take: 100,
            })
          : Promise.resolve<Document[]>([]),
      ]);
    return {
      employees,
      periods,
      currency: settings?.currency ?? null,
      components: components
        .filter(
          (component) =>
            postTaxDeduction(component) &&
            !financeComponents.includes(component.code),
        )
        .map(({ code, name }) => ({ code, name })),
      documents: documents.map((document) => this.documentSummary(document)),
    };
  }

  /**
   * Files a recovery or arrears case may cite: those added for payroll, or already verified. Other
   * personal files on the employee record are not exposed to payroll.
   */
  usableDocument(company: number, employeeId: number, id?: number) {
    const employeeFile = {
      ...(id && { id }),
      company_id: company,
      entity_type: DocumentEntityTypeEnum.EMPLOYEE,
      entity_id: employeeId,
    };
    return [
      { ...employeeFile, module: DocumentModuleEnum.PAYROLL },
      { ...employeeFile, is_verified: true },
    ];
  }

  documentSummary(document: Document) {
    return {
      id: document.id,
      title: document.title,
      file_name: document.original_file_name,
      is_verified: document.is_verified,
    };
  }

  async uploadDocument(
    actor: AuthenticatedUser,
    dto: UploadDeductionDocumentDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    await this.employeeScope(
      actor,
      company,
      dto.employee_id,
      'payroll:deductions-prepare',
    );
    const saved = await this.documents.upload({
      companyId: company,
      entityType: DocumentEntityTypeEnum.EMPLOYEE,
      entityId: dto.employee_id,
      module: DocumentModuleEnum.PAYROLL,
      documentTypeCode: `DEDUCTION_${dto.kind}`,
      title: dto.title,
      file: dto.file,
      uploadedByCompanyUserId: member,
      directorySegments: [
        'payroll',
        String(company),
        'deductions',
        String(dto.employee_id),
      ],
      fileNamePrefix: `deduction-${dto.kind.toLowerCase()}`,
    });
    await this.audit.log({
      actor,
      entityType: 'DEDUCTION_DOCUMENT',
      entityId: saved.id,
      action: 'deduction_document.uploaded',
      summary: { employeeId: dto.employee_id, kind: dto.kind },
    });
    return {
      id: saved.id,
      title: saved.title,
      file_name: saved.original_file_name,
      is_verified: saved.is_verified,
    };
  }

  async downloadDocument(
    actor: AuthenticatedUser,
    id: number,
    documentId: number,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const row = await this.deduction(this.dataSource.manager, company, id);
    await this.employeeScope(
      actor,
      company,
      row.employee_id,
      'payroll:deductions-read',
    );
    const document = await this.caseDocument(
      this.dataSource.manager,
      company,
      row,
      documentId,
    );
    const buffer = await this.documents.readFile(document);
    if (!buffer)
      throw new NotFoundException('The document file could not be read.');
    return {
      buffer,
      fileName: document.original_file_name,
      mimeType: document.mime_type ?? 'application/octet-stream',
    };
  }

  /** The reviewer confirms a supporting document before approving the case. */
  async verifyDocument(
    actor: AuthenticatedUser,
    id: number,
    documentId: number,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      await this.employeeScope(
        actor,
        company,
        row.employee_id,
        'payroll:deductions-approve',
        manager,
      );
      const document = await this.caseDocument(
        manager,
        company,
        row,
        documentId,
      );
      if (
        member === row.prepared_by ||
        member === document.uploaded_by_company_user_id
      )
        throw new ForbiddenException(
          'A different member must verify this document.',
        );
      if (!['SUBMITTED', 'DISPUTED'].includes(row.status))
        throw new ConflictException(
          'Documents are verified while the case is under review.',
        );
      if (document.is_verified) return this.documentSummary(document);
      document.is_verified = true;
      document.verified_at = new Date();
      document.verified_by_company_user_id = member;
      const saved = await manager.getRepository(Document).save(document);
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.document_verified',
          summary: { documentId, reason: document.title },
        },
        manager,
      );
      return this.documentSummary(saved);
    });
  }

  private async caseDocument(
    manager: EntityManager,
    company: number,
    row: Deduction,
    documentId: number,
  ) {
    const document = [row.evidence_id, row.consent_id].includes(documentId)
      ? await manager.getRepository(Document).findOneBy({
          id: documentId,
          company_id: company,
          entity_type: DocumentEntityTypeEnum.EMPLOYEE,
          entity_id: row.employee_id,
        })
      : null;
    if (!document)
      throw new NotFoundException('Supporting document not found.');
    return document;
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
    const documentIds = [row.evidence_id, row.consent_id].filter(
      (item): item is number => Boolean(item),
    );
    const [
      allocations,
      events,
      refunds,
      documents,
      repayments,
      schedule,
      transfers,
    ] = await Promise.all([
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
      documentIds.length
        ? this.dataSource.getRepository(Document).findBy({
            company_id: company,
            id: In(documentIds),
          })
        : Promise.resolve<Document[]>([]),
      this.dataSource.query<DirectRepayment[]>(
        `
        SELECT id, amount::text, reference, paid_on::text, reverses_id
        FROM payroll_recovery_repayments WHERE company_id = $1 AND deduction_id = $2
        ORDER BY id DESC
      `,
        [company, id],
      ),
      this.schedule(this.dataSource.manager, company, id),
      this.dataSource.query<
        {
          id: number;
          effective_from: string;
          installment_amount: string;
          reason: string;
          period: string;
          category: string;
        }[]
      >(
        `SELECT t.id,t.effective_from::text,t.installment_amount::text,t.reason,p.name AS period,c.name AS category
          FROM payroll_deduction_transfers t JOIN payroll_periods p ON (p.company_id,p.id)=(t.company_id,t.period_id)
          JOIN payroll_deduction_categories c ON (c.company_id,c.id)=(t.company_id,t.category_id)
          WHERE t.company_id=$1 AND t.deduction_id=$2 ORDER BY t.effective_from DESC`,
        [company, id],
      ),
    ]);
    return {
      reason: row.reason,
      loss_review: row.loss_review ?? null,
      evidence_id: row.evidence_id,
      consent_id: row.consent_id,
      documents: documents.map((document) => ({
        ...this.documentSummary(document),
        kind: document.id === row.consent_id ? 'CONSENT' : 'EVIDENCE',
        uploaded_by: document.uploaded_by_company_user_id,
      })),
      allocations,
      events,
      refunds,
      repayments,
      schedule,
      transfers,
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

  async recordRepayment(
    actor: AuthenticatedUser,
    id: number,
    dto: RecordRecoveryRepaymentDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    const ref = dto.reference.trim().toUpperCase();
    const evidence = dto.evidence.trim();
    if (
      Boolean(dto.reverses_id) === Boolean(dto.amount) ||
      dto.paid_on > payrollBusinessDate()
    )
      throw new BadRequestException(
        'Enter a past or current payment date and either a repayment amount or a reversal.',
      );
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      const employee = await this.employeeScope(
        actor,
        company,
        row.employee_id,
        'payroll:deductions-adjust',
        manager,
      );
      const [existing] = await manager.query<DirectRepayment[]>(
        `
        SELECT *, paid_on::text FROM payroll_recovery_repayments WHERE company_id = $1 AND reference = $2
      `,
        [company, ref],
      );
      if (existing) {
        if (
          existing.deduction_id !== id ||
          existing.reverses_id !== (dto.reverses_id ?? null) ||
          existing.paid_on !== dto.paid_on ||
          existing.evidence !== evidence ||
          (dto.amount &&
            Money.toCents(existing.amount) !== Money.toCents(dto.amount))
        )
          throw new ConflictException(
            'This repayment reference is already in use.',
          );
        return existing;
      }
      let amount = Money.toCents(dto.amount);
      let journal: ReceiptJournalAccounts | undefined;
      if (dto.reverses_id) {
        const [original] = await manager.query<DirectRepayment[]>(
          `
          SELECT r.*, r.paid_on::text FROM payroll_recovery_repayments r
          WHERE r.company_id = $1 AND r.deduction_id = $2 AND r.id = $3 AND r.reverses_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM payroll_recovery_repayments x
              WHERE x.company_id = r.company_id AND x.reverses_id = r.id)
        `,
          [company, id, dto.reverses_id],
        );
        if (!original || dto.paid_on < original.paid_on)
          throw new ConflictException(
            'Choose an unreversed repayment and a valid reversal date.',
          );
        amount = Money.toCents(original.amount);
        [journal] = await manager.query<ReceiptJournalAccounts[]>(
          `SELECT credit_account_id AS "debitAccountId", debit_account_id AS "creditAccountId"
           FROM payroll_recovery_receipt_journal WHERE (company_id,receipt_id) = ($1,$2)`,
          [company, original.id],
        );
      } else {
        await this.verifyProposalPayment(manager, company, row);
        const [balance] = await manager.query<{ allocated: string }[]>(
          `
          SELECT allocated FROM payroll_recovery_balances WHERE company_id = $1 AND deduction_id = $2
        `,
          [company, id],
        );
        if (
          row.status !== 'APPROVED' ||
          amount <= 0n ||
          amount > Money.toCents(row.amount) - Money.toCents(balance?.allocated)
        )
          throw new ConflictException(
            'Repayments require an approved recovery and cannot exceed its unallocated balance.',
          );
        const mapping = await manager
          .getRepository(PayrollAccountingMapping)
          .findOne({
            where: {
              companyId: company,
              postingEvent: PayrollPostingEventEnum.RECOVERY_RECEIPT,
            },
            relations: { debitAccount: true, creditAccount: true },
          });
        if (
          !mapping ||
          mapping.debitAccount.companyId !== company ||
          mapping.creditAccount.companyId !== company ||
          mapping.debitAccount.status !== PayrollRecordStatusEnum.ACTIVE ||
          mapping.creditAccount.status !== PayrollRecordStatusEnum.ACTIVE
        )
          throw new ConflictException(
            'Configure the direct recovery receipt posting rule in Payroll Settings.',
          );
        const [opening] = await manager.query<
          { account_id: number; status: PayrollRecordStatusEnum }[]
        >(
          `
          SELECT l.account_id,a.status FROM payroll_opening_obligation_lines l JOIN payroll_gl_accounts a
            ON (a.company_id,a.id)=(l.company_id,l.account_id)
          WHERE (l.company_id,l.target_id,l.kind)=($1,$2,'RECOVERY')`,
          [company, id],
        );
        if (
          opening &&
          (opening.status !== PayrollRecordStatusEnum.ACTIVE ||
            opening.account_id === mapping.debitAccountId)
        )
          throw new ConflictException(
            'The opening recovery needs an active receivable distinct from the cash account.',
          );
        journal = opening
          ? {
              debitAccountId: mapping.debitAccountId,
              creditAccountId: opening.account_id,
            }
          : mapping;
      }
      const [saved] = await manager.query<DirectRepayment[]>(
        `
        INSERT INTO payroll_recovery_repayments
          (company_id, deduction_id, reference, amount, paid_on, evidence, recorded_by, reverses_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *, paid_on::text
      `,
        [
          company,
          id,
          ref,
          Money.fromCents(amount),
          dto.paid_on,
          evidence,
          member,
          dto.reverses_id ?? null,
        ],
      );
      if (journal)
        await manager.query(
          `INSERT INTO payroll_recovery_receipt_journal (company_id,deduction_id,receipt_id,debit_account_id,credit_account_id)
           VALUES ($1,$2,$3,$4,$5)`,
          [
            company,
            id,
            saved.id,
            journal.debitAccountId,
            journal.creditAccountId,
          ],
        );
      if (!dto.reverses_id) {
        const [balance] = await manager.query<{ confirmed: string }[]>(
          `
          SELECT (COALESCE(payroll,0) + COALESCE(direct,0))::text AS confirmed
          FROM payroll_recovery_balances WHERE (company_id,deduction_id) = ($1,$2)`,
          [company, id],
        );
        if (Money.toCents(balance?.confirmed) === Money.toCents(row.amount))
          await this.notifyRecovery(
            manager,
            company,
            id,
            employee.company_user_id,
            `completed:${saved.id}`,
            'Recovery completed',
            'Your recovery balance has been settled. Review your payment history in My Finance.',
          );
      }
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: dto.reverses_id
            ? 'employee_deduction.repayment_reversed'
            : 'employee_deduction.repayment_recorded',
          summary: {
            repaymentId: saved.id,
            amount: saved.amount,
            reference: ref,
          },
        },
        manager,
      );
      return saved;
    });
  }

  async reviseSchedule(
    actor: AuthenticatedUser,
    id: number,
    dto: ReviseRecoveryScheduleDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    const ids = new Set(dto.installments.map(({ period_id }) => period_id));
    if (
      !ids.size ||
      ids.size !== dto.installments.length ||
      dto.installments.some(({ amount }) => Money.toCents(amount) <= 0n)
    )
      throw new BadRequestException(
        'Each payroll period requires one positive installment.',
      );
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      const [transfer] = await manager.query<
        { id: number; period_id: number }[]
      >(
        'SELECT id,period_id FROM payroll_deduction_transfers WHERE company_id=$1 AND deduction_id=$2 ORDER BY effective_from DESC LIMIT 1',
        [company, id],
      );
      await this.employeeScope(
        actor,
        company,
        row.employee_id,
        'payroll:deductions-adjust',
        manager,
      );
      if (member === row.prepared_by)
        throw new ForbiddenException(
          'A different payroll member must authorize the new schedule.',
        );
      if (
        row.version !== dto.expected_version ||
        !['APPROVED', 'SUSPENDED'].includes(row.status)
      )
        throw new ConflictException(
          'Only the current version of an approved or suspended recovery can be rescheduled.',
        );
      const [amounts] = await manager.query<{ available: string }[]>(
        `
        SELECT (d.amount - COALESCE(a.allocated,0))::text AS available
          FROM payroll_employee_deductions d LEFT JOIN payroll_recovery_balances a
          ON (a.company_id,a.deduction_id) = (d.company_id,d.id)
          WHERE d.company_id = $1 AND d.id = $2
      `,
        [company, id],
      );
      if (
        Money.toCents(
          Money.add(...dto.installments.map(({ amount }) => amount)),
        ) > Money.toCents(amounts.available)
      )
        throw new BadRequestException(
          'Scheduled installments exceed the unallocated recovery balance.',
        );
      const dates = await manager.query<{ id: number }[]>(
        `
        SELECT p.id FROM payroll_periods p JOIN payroll_periods initial ON initial.company_id = p.company_id
          AND initial.calendar_id = p.calendar_id AND initial.id = $2
        WHERE p.company_id = $1 AND p.id = ANY($3::int[]) AND p.sequence >= initial.sequence
          AND p.status IN ('SCHEDULED','OPEN','PROCESSING')
      `,
        [company, transfer?.period_id ?? row.initial_period_id, [...ids]],
      );
      if (dates.length !== ids.size)
        throw new BadRequestException(
          'Choose future or open periods on the recovery calendar.',
        );
      const [schedule] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_recovery_schedules (company_id,deduction_id,created_by,reason,transfer_id)
        VALUES ($1,$2,$3,$4,$5) RETURNING id
      `,
        [company, id, member, dto.reason.trim(), transfer?.id ?? null],
      );
      await manager.query(
        `
        INSERT INTO payroll_recovery_schedule_items (company_id,schedule_id,period_id,amount)
        SELECT $1,$2,item.period_id,item.amount
        FROM jsonb_to_recordset($3::jsonb) AS item(period_id integer, amount numeric)
      `,
        [company, schedule.id, JSON.stringify(dto.installments)],
      );
      await manager.query(
        'UPDATE payroll_employee_deductions SET version = version + 1 WHERE company_id = $1 AND id = $2',
        [company, id],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.rescheduled',
          summary: {
            scheduleId: schedule.id,
            reason: dto.reason.trim(),
            installments: dto.installments,
          },
        },
        manager,
      );
      return this.schedule(manager, company, id);
    });
  }

  private async schedule(manager: EntityManager, company: number, id: number) {
    const [schedule] = await manager.query<
      {
        id: number;
        items: { period_id: number; period: string; amount: string }[];
      }[]
    >(
      `
      SELECT s.id, COALESCE(jsonb_agg(jsonb_build_object('period_id', i.period_id, 'period', p.name, 'amount', i.amount::text)
        ORDER BY p.start_date) FILTER (WHERE i.period_id IS NOT NULL),'[]'::jsonb) AS items
      FROM payroll_recovery_schedules s
      LEFT JOIN payroll_recovery_schedule_items i ON (i.company_id,i.schedule_id) = (s.company_id,s.id)
      LEFT JOIN payroll_periods p ON (p.company_id,p.id) = (i.company_id,i.period_id)
      WHERE s.company_id = $1 AND s.deduction_id = $2 AND s.transfer_id IS NOT DISTINCT FROM
        (SELECT t.id FROM payroll_deduction_transfers t WHERE t.company_id=$1 AND t.deduction_id=$2 ORDER BY t.effective_from DESC LIMIT 1)
      GROUP BY s.id ORDER BY s.id DESC LIMIT 1
    `,
      [company, id],
    );
    return schedule ?? null;
  }

  async scheduleOptions(actor: AuthenticatedUser, id: number) {
    const company = this.access.ensureActorCompanyId(actor);
    const row = await this.deduction(this.dataSource.manager, company, id);
    await this.employeeScope(
      actor,
      company,
      row.employee_id,
      'payroll:deductions-adjust',
    );
    return this.dataSource.query<{ id: number; label: string }[]>(
      `
      SELECT p.id, p.name AS label
      FROM payroll_periods p JOIN payroll_periods initial
        ON (initial.company_id,initial.calendar_id) = (p.company_id,p.calendar_id) AND initial.id = COALESCE(
          (SELECT period_id FROM payroll_deduction_transfers WHERE company_id=$1 AND deduction_id=$3 ORDER BY effective_from DESC LIMIT 1),$2)
      WHERE p.company_id = $1 AND p.sequence >= initial.sequence AND p.status IN ('SCHEDULED','OPEN','PROCESSING')
        ORDER BY p.sequence LIMIT 120
    `,
      [company, row.initial_period_id, id],
    );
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
      await postDeductionRefund(manager, company, member, dto, {
        refundId,
        deductionId: id,
        employeeId: deduction.employee_id,
        amount: row.amount,
        currency: deduction.currency,
        runId: row.run_id,
        settlementId: row.settlement_id,
      });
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
          summary: {
            refund_id: refundId,
            amount: row.amount,
            reference,
            ...(dto.tax_correction_reference && {
              tax_correction_reference: dto.tax_correction_reference.trim(),
            }),
          },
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
      dto.pre_tax_authority &&
      (basis !== 'WRITTEN_AUTHORITY' || !dto.requires_document)
    )
      throw new BadRequestException(
        'Pre-tax treatment requires a written tax authority and verified supporting evidence for each case.',
      );
    if (
      (basis === 'WRITTEN_DEBT' && !dto.requires_consent) ||
      (dto.component_code === 'OVERPAYMENT' &&
        (basis !== 'WRITTEN_DEBT' || !dto.requires_document)) ||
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
    if (basis === 'LOSS_DAMAGE')
      await this.requireLossRules(this.dataSource.manager, company);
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
            carry_forward, prepared_by, legal_basis, requires_acknowledgment, challenge_days, pre_tax_authority)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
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
          dto.pre_tax_authority?.trim() || null,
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
        const overlaps = await manager.query<
          { id: number; code: string; effective_from: string }[]
        >(
          `SELECT id, code, effective_from::text FROM payroll_deduction_categories
            WHERE company_id = $1 AND status = 'APPROVED'
              AND (code = $2 OR component_code = $3)
              AND daterange(effective_from, effective_to, '[]') &&
                  (SELECT daterange(effective_from, effective_to, '[]')
                     FROM payroll_deduction_categories WHERE company_id = $1 AND id = $4)`,
          [company, row.code, row.component_code, row.id],
        );
        if (
          overlaps.some(
            (policy) =>
              policy.code !== row.code ||
              policy.effective_from >= row.effective_from,
          )
        )
          throw new ConflictException(
            'An approved policy overlaps this category or component.',
          );
        if (overlaps.length) {
          const previousIds = overlaps.map((policy) => policy.id);
          const [used] = await manager.query<Record<string, number>[]>(
            `SELECT 1 FROM payroll_employee_deductions d
            JOIN payroll_deduction_allocations a ON (a.company_id,a.deduction_id)=(d.company_id,d.id)
            JOIN payroll_runs r ON (r.company_id,r.id)=(a.company_id,a.run_id)
            JOIN payroll_periods p ON (p.company_id,p.id)=(r.company_id,r.period_id)
            WHERE d.company_id=$1 AND p.end_date >= $3 AND (d.category_id=ANY($2::int[]) OR EXISTS (
              SELECT 1 FROM payroll_deduction_transfers t WHERE (t.company_id,t.deduction_id)=(d.company_id,d.id)
              AND t.category_id=ANY($2::int[]) AND t.effective_from <= p.end_date))
            UNION ALL
            SELECT 1 FROM payroll_exit_office_allocations a JOIN payroll_employee_deductions d ON (d.company_id,d.id)=(a.company_id,a.deduction_id)
            JOIN payroll_exit_settlements s ON (s.company_id,s.id)=(a.company_id,a.settlement_id)
            WHERE d.company_id=$1 AND s.exit_date >= $3 AND (d.category_id=ANY($2::int[]) OR EXISTS (
              SELECT 1 FROM payroll_deduction_transfers t WHERE (t.company_id,t.deduction_id)=(d.company_id,d.id)
              AND t.category_id=ANY($2::int[]) AND t.effective_from <= s.exit_date)) LIMIT 1`,
            [company, previousIds, row.effective_from],
          );
          if (used)
            throw new ConflictException(
              'Start the replacement policy after the last reserved payroll or exit settlement using the previous policy.',
            );
          await manager.query(
            `UPDATE payroll_deduction_categories SET effective_to=$3::date-1,version=version+1
            WHERE company_id=$1 AND id=ANY($2::int[])`,
            [company, previousIds, row.effective_from],
          );
          await this.audit.log(
            {
              actor,
              entityType: 'DEDUCTION_CATEGORY',
              entityId: id,
              action: 'deduction_category.previous_versions_closed',
              summary: { previousIds, effectiveFrom: row.effective_from },
            },
            manager,
          );
        }
      } else {
        const [outstanding] = await manager.query<{ id: number }[]>(
          `SELECT d.id FROM payroll_employee_deductions d
          LEFT JOIN LATERAL (SELECT category_id FROM payroll_deduction_transfers t
            WHERE (t.company_id,t.deduction_id)=(d.company_id,d.id) AND t.effective_from <= $3
            ORDER BY t.effective_from DESC LIMIT 1) t ON true
          LEFT JOIN payroll_recovery_balances b ON (b.company_id,b.deduction_id)=(d.company_id,d.id)
          WHERE d.company_id=$1 AND COALESCE(t.category_id,d.category_id)=$2 AND d.amount>COALESCE(b.allocated,0)
            AND d.status IN ('APPROVED','SUSPENDED','DISPUTED','SUBMITTED') LIMIT 1`,
          [company, id, payrollBusinessDate()],
        );
        if (outstanding)
          throw new ConflictException(
            'Transfer or resolve outstanding cases before retiring this policy.',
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
      await this.assertEligible(manager, company, category, dto, false, true);
      const [row] = await manager.query<Deduction[]>(
        `INSERT INTO payroll_employee_deductions
             (company_id, employee_id, category_id, initial_period_id, reference, reason, currency,
              amount, installment_amount, evidence_id, consent_id, prepared_by, loss_review)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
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
          dto.loss_review ? JSON.stringify(dto.loss_review) : null,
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

  async lossReview(
    actor: AuthenticatedUser,
    id: number,
    dto: SaveDeductionLossReviewDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      const draft = row.status === 'DRAFT';
      await this.employeeScope(
        actor,
        company,
        row.employee_id,
        draft ? 'payroll:deductions-prepare' : 'payroll:deductions-approve',
        manager,
      );
      if (
        (draft && row.prepared_by !== member) ||
        (!draft && row.prepared_by === member)
      )
        throw new ForbiddenException(
          'Use the case preparer for drafts and an independent reviewer for existing cases.',
        );
      const category = await this.category(manager, company, row.category_id);
      if (
        category.legal_basis !== 'LOSS_DAMAGE' ||
        row.version !== dto.expected_version ||
        !['DRAFT', 'APPROVED', 'SUSPENDED'].includes(row.status)
      )
        throw new ConflictException(
          'Use the current version of an eligible loss or damage case.',
        );
      const review = {
        actual_loss: dto.actual_loss,
        findings: dto.findings.trim(),
        calculation: dto.calculation.trim(),
      };
      this.assertLossAmount(row.amount, review);
      if (!draft) {
        if (row.loss_review || !row.acknowledged_at || !row.notified_on)
          throw new ConflictException(
            'Existing approved loss findings are locked. Resolve a disputed amount through the case workflow.',
          );
        const [documents] = await manager.query<{ count: number }[]>(
          `SELECT COUNT(*)::int AS count FROM documents
          WHERE company_id=$1 AND entity_id=$2 AND is_verified AND id=ANY($3::int[])`,
          [company, row.employee_id, [row.evidence_id, row.consent_id]],
        );
        if (documents.count !== 2)
          throw new ConflictException(
            'Verify the two original evidence and consent records first.',
          );
      }
      await manager.query(
        'UPDATE payroll_employee_deductions SET loss_review=$3,version=version+1 WHERE company_id=$1 AND id=$2',
        [company, id, JSON.stringify(review)],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.loss_review_saved',
          summary: review,
        },
        manager,
      );
      return this.deduction(manager, company, id);
    });
  }

  async transferOptions(actor: AuthenticatedUser, id: number) {
    const company = this.access.ensureActorCompanyId(actor);
    const manager = this.dataSource.manager;
    const row = await this.deduction(manager, company, id);
    await this.employeeScope(
      actor,
      company,
      row.employee_id,
      'payroll:deductions-adjust',
    );
    const [periods, balance] = await Promise.all([
      manager.query<{ id: number; label: string; start_date: string }[]>(
        `SELECT p.id,(c.name || ' / ' || p.name) AS label,p.start_date::text FROM payroll_periods p
        JOIN payroll_calendars c ON (c.company_id,c.id)=(p.company_id,p.calendar_id)
        WHERE p.company_id=$1 AND c.status='ACTIVE' AND p.status IN ('SCHEDULED','OPEN','PROCESSING')
          AND p.end_date >= $2 ORDER BY p.start_date,c.name LIMIT 120`,
        [company, payrollBusinessDate()],
      ),
      manager.query<{ outstanding: string }[]>(
        'SELECT (d.amount-COALESCE(b.allocated,0))::text AS outstanding FROM payroll_employee_deductions d LEFT JOIN payroll_recovery_balances b ON (b.company_id,b.deduction_id)=(d.company_id,d.id) WHERE d.company_id=$1 AND d.id=$2',
        [company, id],
      ),
    ]);
    return { periods, outstanding: balance[0]?.outstanding ?? row.amount };
  }

  async transferDeduction(
    actor: AuthenticatedUser,
    id: number,
    dto: TransferDeductionDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      await this.employeeScope(
        actor,
        company,
        row.employee_id,
        'payroll:deductions-adjust',
        manager,
      );
      if (row.prepared_by === member)
        throw new ForbiddenException(
          'An independent reviewer must transfer the recovery.',
        );
      if (
        row.version !== dto.expected_version ||
        !['APPROVED', 'SUSPENDED'].includes(row.status)
      )
        throw new ConflictException(
          'Use the latest version of an approved or suspended deduction case.',
        );
      const period = await manager
        .getRepository(PayrollPeriod)
        .findOneBy({ companyId: company, id: dto.period_id });
      if (
        !period ||
        ![
          PayrollPeriodStatusEnum.SCHEDULED,
          PayrollPeriodStatusEnum.OPEN,
          PayrollPeriodStatusEnum.PROCESSING,
        ].includes(period.status) ||
        period.endDate < payrollBusinessDate()
      )
        throw new BadRequestException(
          'Choose an open or upcoming payroll period.',
        );
      const [source, target] = await Promise.all([
        this.category(manager, company, row.category_id),
        this.category(manager, company, dto.category_id),
      ]);
      if (
        source.legal_basis !== target.legal_basis ||
        (source.pre_tax_authority ?? null) !==
          (target.pre_tax_authority ?? null)
      )
        throw new BadRequestException(
          'Prepare a new authorization when changing the legal basis or tax treatment.',
        );
      await this.assertEligible(
        manager,
        company,
        target,
        { ...row, initial_period_id: period.id },
        true,
      );
      if (target.requires_acknowledgment && !row.acknowledged_at)
        throw new ConflictException(
          'Obtain acknowledgment of the deduction notice first.',
        );
      if (target.challenge_days) {
        const [review] = await manager.query<{ elapsed: boolean }[]>(
          'SELECT $1::date >= $2::date + $3::integer AS elapsed',
          [payrollBusinessDate(), row.notified_on, target.challenge_days],
        );
        if (!review.elapsed)
          throw new ConflictException(
            'The employee review period is still open.',
          );
      }
      const [latest] = await manager.query<{ date: string }[]>(
        `SELECT MAX(date)::text AS date FROM (
        SELECT effective_from AS date FROM payroll_deduction_transfers WHERE company_id=$1 AND deduction_id=$2
        UNION ALL SELECT p.end_date FROM payroll_deduction_allocations a JOIN payroll_runs r ON (r.company_id,r.id)=(a.company_id,a.run_id)
          JOIN payroll_periods p ON (p.company_id,p.id)=(r.company_id,r.period_id) WHERE a.company_id=$1 AND a.deduction_id=$2
        UNION ALL SELECT p.end_date FROM payroll_exit_office_allocations a JOIN payroll_exit_settlements s ON (s.company_id,s.id)=(a.company_id,a.settlement_id)
          JOIN payroll_periods p ON (p.company_id,p.id)=(s.company_id,s.period_id) WHERE a.company_id=$1 AND a.deduction_id=$2
      ) dates`,
        [company, id],
      );
      if (latest.date && latest.date >= period.startDate)
        throw new ConflictException(
          'Select a period after the latest transfer and reserved payroll window.',
        );
      const [balance] = await manager.query<{ outstanding: string }[]>(
        `SELECT (d.amount-COALESCE(b.allocated,0))::text AS outstanding
        FROM payroll_employee_deductions d LEFT JOIN payroll_recovery_balances b ON (b.company_id,b.deduction_id)=(d.company_id,d.id)
        WHERE d.company_id=$1 AND d.id=$2`,
        [company, id],
      );
      if (
        Money.toCents(dto.installment_amount) <= 0n ||
        Money.toCents(dto.installment_amount) >
          Money.toCents(balance.outstanding)
      )
        throw new BadRequestException(
          'The installment must be positive and within the remaining unallocated balance.',
        );
      await manager.query(
        `INSERT INTO payroll_deduction_transfers (company_id,deduction_id,category_id,period_id,effective_from,installment_amount,reason,transferred_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          company,
          id,
          target.id,
          period.id,
          period.startDate,
          dto.installment_amount,
          dto.reason.trim(),
          member,
        ],
      );
      await manager.query(
        'UPDATE payroll_employee_deductions SET version=version+1 WHERE company_id=$1 AND id=$2',
        [company, id],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.transferred',
          summary: {
            categoryId: target.id,
            periodId: period.id,
            installment: dto.installment_amount,
            reason: dto.reason.trim(),
          },
        },
        manager,
      );
      return this.deduction(manager, company, id);
    });
  }

  async proposeSalaryOverpayment(
    manager: EntityManager,
    actor: AuthenticatedUser,
    period: PayrollPeriod,
    sourcePeriodId: number,
    employeeId: number,
    categoryId: number,
    amount: string,
    currency: string,
    source?: { code: string; reference: string },
  ) {
    const company = period.companyId;
    await this.employeeScope(
      actor,
      company,
      employeeId,
      'payroll:deductions-prepare',
      manager,
    );
    const category = await this.category(manager, company, categoryId);
    if (
      category.status !== 'APPROVED' ||
      category.component_code !== 'OVERPAYMENT' ||
      category.legal_basis !== 'WRITTEN_DEBT' ||
      !category.requires_consent ||
      category.effective_from > period.endDate ||
      (category.effective_to && category.effective_to < period.endDate)
    )
      throw new ConflictException(
        'Choose an effective overpayment recovery policy requiring written employee consent.',
      );
    const cash = await this.confirmedRecoveryCash(
      manager,
      company,
      employeeId,
      sourcePeriodId,
      currency,
    );
    const ceiling = Money.min(cash, amount);
    const [proposal] = await manager.query<Deduction[]>(
      `
      INSERT INTO payroll_employee_deductions (
        company_id,employee_id,category_id,initial_period_id,reference,reason,currency,amount,
        prepared_by,source_period_id,source_earning_code,proposed_overpayment
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT DO NOTHING RETURNING *
    `,
      [
        company,
        employeeId,
        categoryId,
        period.id,
        source?.reference ?? `SALARY-OVERPAYMENT-${sourcePeriodId}`,
        'Proposed gross earning calculation difference. Verify the actual recoverable amount and obtain consent.',
        currency,
        ceiling,
        this.access.ensureActorMembershipId(actor),
        sourcePeriodId,
        source?.code ?? 'BASIC',
        amount,
      ],
    );
    if (proposal)
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: proposal.id,
          action: 'employee_deduction.proposed',
          summary: {
            sourcePeriodId,
            grossDifference: amount,
            confirmedNetPayment: cash,
            proposedMaximum: ceiling,
          },
        },
        manager,
      );
    return proposal?.id ?? null;
  }

  private async confirmedRecoveryCash(
    manager: EntityManager,
    company: number,
    employee: number,
    originalPeriod: number,
    currency: string,
  ) {
    const [paid] = await manager.query<{ amount: string }[]>(
      `
      SELECT s.net_salary::text AS amount FROM published_payslips s
      JOIN payroll_runs r ON r.company_id=s.company_id AND r.status='LOCKED'
        AND (r.id=s.payroll_run_id OR (s.payroll_run_id IS NULL AND s.reference='RUN-' || r.id || '-' || s.employee_id))
      WHERE (r.company_id,r.period_id,s.employee_id,s.currency)=($1,$2,$3,$4)
        AND s.payment_status='PAID' AND s.net_salary>0 AND s.wage_adjustment->>'hold' IS NULL
    `,
      [company, originalPeriod, employee, currency],
    );
    if (!paid)
      throw new ConflictException(
        'Verify the original positive salary payment before authorizing an overpayment recovery.',
      );
    return paid.amount;
  }

  private async verifyProposalPayment(
    manager: EntityManager,
    company: number,
    row: Deduction,
    amount = row.amount,
  ) {
    if (!row.source_period_id || !row.proposed_overpayment) return;
    const cash = await this.confirmedRecoveryCash(
      manager,
      company,
      row.employee_id,
      row.source_period_id,
      row.currency,
    );
    const [other] = await manager.query<{ amount: string }[]>(
      `
      SELECT COALESCE(SUM(d.amount),0)::text AS amount
      FROM payroll_employee_deductions d
      WHERE (d.company_id,d.employee_id,d.source_period_id,d.currency)=($1,$2,$3,$4)
        AND d.id<>$5 AND d.proposed_overpayment IS NOT NULL
        AND d.status IN ('SUBMITTED','APPROVED','SUSPENDED','DISPUTED')`,
      [company, row.employee_id, row.source_period_id, row.currency, row.id],
    );
    if (
      Money.toCents(amount) + Money.toCents(other.amount) >
      Money.toCents(cash)
    )
      throw new ConflictException(
        'The total recoveries for the original payroll cannot exceed its confirmed net payment.',
      );
  }

  async authorizeProposal(
    actor: AuthenticatedUser,
    id: number,
    dto: AuthorizeProposedRecoveryDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      await this.employeeScope(
        actor,
        company,
        row.employee_id,
        'payroll:deductions-prepare',
        manager,
      );
      if (row.prepared_by !== member)
        throw new ForbiddenException(
          'Only the preparer can complete this proposal.',
        );
      if (
        row.status !== 'DRAFT' ||
        !row.proposed_overpayment ||
        row.version !== dto.expected_version
      )
        throw new ConflictException(
          'The recovery proposal changed or is no longer a draft.',
        );
      const amount = Money.toCents(dto.amount);
      const installment = Money.toCents(dto.installment_amount);
      if (
        amount <= 0n ||
        amount > Money.toCents(row.proposed_overpayment) ||
        (dto.installment_amount && (installment <= 0n || installment > amount))
      )
        throw new BadRequestException(
          'Enter the verified recoverable amount within the proposed maximum and a valid installment.',
        );
      await this.verifyProposalPayment(manager, company, row, dto.amount);
      const category = await this.category(manager, company, row.category_id);
      const unchanged =
        amount === Money.toCents(row.amount) &&
        installment === Money.toCents(row.installment_amount) &&
        dto.evidence_id === row.evidence_id;
      const consentId = dto.consent_id ?? (unchanged ? row.consent_id : null);
      await this.assertEligible(
        manager,
        company,
        category,
        { ...row, ...dto, consent_id: consentId ?? undefined },
        false,
        true,
      );
      await manager.query(
        `
        UPDATE payroll_employee_deductions SET amount = $3, evidence_id = $4, consent_id = $5,
          installment_amount = $6, consent_requested_on = CASE WHEN $7 THEN consent_requested_on ELSE NULL END,
          version = version + 1 WHERE company_id = $1 AND id = $2
      `,
        [
          company,
          id,
          dto.amount,
          dto.evidence_id,
          consentId,
          dto.installment_amount ?? null,
          unchanged,
        ],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.proposal_evidenced',
          summary: {
            amount: dto.amount,
            evidenceId: dto.evidence_id,
            consentId,
          },
        },
        manager,
      );
      return this.deduction(manager, company, id);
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
      const approval =
        action === 'approve' || action === 'reject'
          ? await decideAdjustmentApproval(
              manager,
              company,
              row.approval_levels,
              member,
              action === 'approve' ? 'APPROVE' : 'REJECT',
              dto.reason.trim(),
            )
          : null;
      const levels =
        action === 'submit'
          ? await snapshotAdjustmentApproval(
              manager,
              company,
              PayrollApprovalWorkflowTypeEnum.RECOVERY,
              member,
              employee.company_user_id,
            )
          : (approval?.levels ?? row.approval_levels);
      const target =
        (action === 'resume' && !row.approved_by) ||
        (action === 'approve' && approval?.final === false)
          ? 'SUBMITTED'
          : operation.to;
      if (
        action === 'approve' ||
        action === 'submit' ||
        (action === 'resume' && !row.approved_by)
      ) {
        await this.verifyProposalPayment(manager, company, row);
        const category = await this.category(manager, company, row.category_id);
        await this.assertEligible(
          manager,
          company,
          category,
          row,
          action === 'approve',
        );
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
      if (action === 'resume' && row.approved_by)
        await this.verifyProposalPayment(manager, company, row);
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
              notified_on = CASE WHEN $6 THEN $7::date ELSE notified_on END, approval_levels = $8::jsonb,
              version = version + 1
          WHERE company_id = $1 AND id = $2`,
        [
          company,
          id,
          target,
          action === 'approve' && target === 'APPROVED',
          member,
          action === 'submit',
          payrollBusinessDate(),
          JSON.stringify(levels),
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
            event_key: 'payroll.recovery.submitted',
            channels: payrollAdjustmentChannels,
          },
          manager,
        );
      }
      const changes: Record<string, string> = {
        approve: 'Recovery approved',
        reject: 'Recovery rejected',
        suspend: 'Recovery suspended',
        resume: 'Recovery review updated',
        waive: 'Recovery waived',
      };
      if (changes[action] && !(action === 'approve' && target !== 'APPROVED'))
        await this.notifyRecovery(
          manager,
          company,
          id,
          employee.company_user_id,
          `${action}:${row.version}`,
          changes[action],
          'Your recovery record has changed. Open My Finance to review the update.',
        );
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
            stage: approval?.stage,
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
              COALESCE(d.notified_on,d.consent_requested_on)::text AS notified_on,
              d.consent_requested_on::text, (d.consent_id IS NOT NULL) AS consent_received,
              d.acknowledged_at, d.dispute_reason, c.name AS category,
              d.installment_amount::text, p.name AS starting_period,
              CASE WHEN d.status = 'APPROVED' AND coalesce(a.payroll,0) + coalesce(a.direct,0) = d.amount
                THEN 'COMPLETED' ELSE d.status END AS settlement_status,
              coalesce(a.direct, 0)::text AS direct, coalesce(a.payroll, 0)::text AS payroll_collected,
              coalesce(schedule.items, '[]'::jsonb) AS upcoming_installments,
              (CASE WHEN d.status IN ('WAIVED','CANCELLED','REJECTED') THEN 0
                ELSE d.amount - coalesce(a.payroll, 0) - coalesce(a.direct, 0) END)::text AS outstanding
         FROM payroll_employee_deductions d JOIN employees e ON e.company_id = d.company_id AND e.id = d.employee_id
         JOIN payroll_deduction_categories c ON c.company_id = d.company_id AND c.id = d.category_id
         JOIN payroll_periods p ON p.company_id = d.company_id AND p.id = d.initial_period_id
         LEFT JOIN payroll_recovery_balances a ON (a.company_id,a.deduction_id) = (d.company_id,d.id)
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(jsonb_build_object('period_id', period.id, 'period', period.name, 'amount', i.amount::text)
             ORDER BY period.start_date) AS items
           FROM payroll_recovery_schedule_items i
           JOIN payroll_periods period ON (period.company_id,period.id) = (i.company_id,i.period_id)
           WHERE i.company_id = d.company_id AND i.schedule_id = (
             SELECT id FROM payroll_recovery_schedules s
             WHERE (s.company_id,s.deduction_id) = (d.company_id,d.id) ORDER BY id DESC LIMIT 1)
             AND period.status IN ('SCHEDULED','OPEN','PROCESSING') AND coalesce(a.allocated,0) < d.amount
         ) schedule ON true
        WHERE d.company_id = $1 AND e.company_user_id = $2 AND (d.notified_on IS NOT NULL OR d.consent_requested_on IS NOT NULL)
        ORDER BY d.id DESC LIMIT 100`,
      [company, member],
    );
  }

  async requestConsent(
    actor: AuthenticatedUser,
    id: number,
    dto: DecideEmployeeDeductionDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.deduction(manager, company, id);
      const employee = await this.employeeScope(
        actor,
        company,
        row.employee_id,
        'payroll:deductions-prepare',
        manager,
      );
      if (row.prepared_by !== member)
        throw new ForbiddenException(
          'Only the case preparer can request consent.',
        );
      const category = await this.category(manager, company, row.category_id);
      if (
        row.status !== 'DRAFT' ||
        row.version !== dto.expected_version ||
        row.consent_id ||
        !category.requires_consent
      )
        throw new ConflictException(
          'Only a current draft requiring written consent is eligible.',
        );
      if (!employee.company_user_id)
        throw new ConflictException(
          'An employee account is required to request consent.',
        );
      await this.assertEligible(manager, company, category, row, false, true);
      if (row.consent_requested_on) return { requested: true };
      await manager.query(
        `UPDATE payroll_employee_deductions SET consent_requested_on = $3::date, version = version + 1
         WHERE (company_id,id) = ($1,$2)`,
        [company, id, payrollBusinessDate()],
      );
      await this.notifications.createAndPush(
        {
          company_id: company,
          receiver_company_user_id: employee.company_user_id,
          sender_company_user_id: member,
          title: 'Written consent requested',
          message:
            'Review the proposed payroll deduction in My Finance and attach your signed consent if you agree.',
          related_module: 'PAYROLL',
          entity_type: 'EMPLOYEE_DEDUCTION',
          entity_id: String(id),
          action_url: '/dashboard/me/finance/deductions',
          dedupe_key: `employee-deduction:${id}:consent:${row.version}`,
          event_key: 'payroll.recovery.consent_requested',
          channels: payrollAdjustmentChannels,
        },
        manager,
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.consent_requested',
          summary: {
            amount: row.amount,
            installment: row.installment_amount,
            reason: dto.reason.trim(),
          },
        },
        manager,
      );
      return { requested: true };
    });
  }

  async uploadConsent(
    actor: AuthenticatedUser,
    id: number,
    dto: UploadRecoveryConsentDto,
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
        throw new NotFoundException('Deduction consent request not found.');
      if (
        row.status !== 'DRAFT' ||
        !row.consent_requested_on ||
        row.consent_id ||
        row.version !== dto.expected_version
      )
        throw new ConflictException(
          'The consent request has changed or is closed.',
        );
      const document = await this.documents.upload(
        {
          companyId: company,
          entityType: DocumentEntityTypeEnum.EMPLOYEE,
          entityId: row.employee_id,
          module: DocumentModuleEnum.PAYROLL,
          documentTypeCode: 'DEDUCTION_CONSENT',
          title: `Signed recovery consent #${id}`,
          file: dto.file,
          uploadedByCompanyUserId: member,
          directorySegments: [
            'payroll',
            String(company),
            'deductions',
            String(row.employee_id),
          ],
          fileNamePrefix: 'deduction-consent',
        },
        manager,
      );
      await manager.query(
        `UPDATE payroll_employee_deductions SET consent_id = $3, version = version + 1
         WHERE (company_id,id) = ($1,$2)`,
        [company, id, document.id],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'EMPLOYEE_DEDUCTION',
          entityId: id,
          action: 'employee_deduction.consent_uploaded',
          summary: {
            documentId: document.id,
            amount: row.amount,
            installment: row.installment_amount,
          },
        },
        manager,
      );
      return { recorded: true };
    });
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
      if (dispute)
        await this.notifyRecovery(
          manager,
          company,
          id,
          row.prepared_by,
          `disputed:${row.version}`,
          'Payroll recovery disputed',
          'Review the employee response in the recovery register.',
          '/dashboard/payroll/deductions',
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

  private async notifyRecovery(
    manager: EntityManager,
    company: number,
    id: number,
    recipient: number | null,
    event: string,
    title: string,
    message: string,
    url = '/dashboard/me/finance/deductions',
  ) {
    if (!recipient) return;
    const [active] = await manager.query<{ id: number }[]>(
      `SELECT id FROM company_users WHERE (company_id,id) = ($1,$2) AND status = 'active'`,
      [company, recipient],
    );
    if (!active) return;
    await this.notifications.createAndPush(
      {
        company_id: company,
        receiver_company_user_id: recipient,
        title,
        message,
        related_module: 'PAYROLL',
        entity_type: 'EMPLOYEE_DEDUCTION',
        entity_id: id,
        action_url: url,
        dedupe_key: `employee-deduction:${id}:${event}`,
        event_key: `payroll.recovery.${event.split(':')[0]}`,
        channels: payrollAdjustmentChannels,
      },
      manager,
    );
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
      protectedNet?: bigint;
      protectedNetCurrency?: string;
      aggregateRemaining?: bigint;
      /** Finance that can be deferred after eligible office recoveries. In this mode net is before finance. */
      financeAfterPriority?: bigint;
    },
  ): Promise<PayrollRecoveryPlan> {
    const rows = await manager.query<
      Array<
        Category &
          Pick<Deduction, 'installment_amount'> & {
            deduction_id: number;
            remaining: string;
            reference: string;
            loss_review: Deduction['loss_review'];
            case_amount: string;
          }
      >
    >(
      `SELECT c.*, d.id AS deduction_id, d.reference, d.loss_review, d.amount::text AS case_amount,
              COALESCE(custom.amount, transfer.installment_amount, d.installment_amount) AS installment_amount,
              (d.amount - coalesce(a.allocated, 0))::text AS remaining
         FROM payroll_employee_deductions d
         LEFT JOIN LATERAL (SELECT id,category_id,period_id,installment_amount FROM payroll_deduction_transfers t
           WHERE (t.company_id,t.deduction_id)=(d.company_id,d.id) AND t.effective_from <= $7::date
           ORDER BY t.effective_from DESC LIMIT 1) transfer ON true
         JOIN payroll_deduction_categories c ON c.id = COALESCE(transfer.category_id,d.category_id) AND c.company_id = d.company_id
         JOIN payroll_periods initial ON initial.id = COALESCE(transfer.period_id,d.initial_period_id) AND initial.company_id = d.company_id
         LEFT JOIN payroll_recovery_balances a ON (a.company_id,a.deduction_id) = (d.company_id,d.id)
         LEFT JOIN LATERAL (
           SELECT id FROM payroll_recovery_schedules WHERE (company_id,deduction_id) = (d.company_id,d.id)
             AND transfer_id IS NOT DISTINCT FROM transfer.id
           ORDER BY id DESC LIMIT 1
         ) schedule ON true
         LEFT JOIN payroll_recovery_schedule_items custom
           ON (custom.company_id,custom.schedule_id,custom.period_id) = (d.company_id,schedule.id,$6)
        WHERE d.company_id = $1 AND d.employee_id = $2 AND d.currency = $3 AND d.status = 'APPROVED'
          AND c.status = 'APPROVED' AND c.effective_from <= $7
          AND (c.effective_to IS NULL OR c.effective_to >= $7)
          AND initial.calendar_id = $4 AND initial.sequence <= $5
          AND (custom.amount IS NOT NULL OR (schedule.id IS NULL AND
            (initial.id = $6 OR transfer.id IS NOT NULL OR d.installment_amount IS NOT NULL OR c.carry_forward)))
            AND NOT (d.id = ANY($8::int[]))
          AND d.amount > coalesce(a.allocated, 0)
          AND (d.proposed_overpayment IS NULL OR EXISTS (
            SELECT 1 FROM published_payslips original
            JOIN payroll_runs source ON source.company_id=original.company_id AND source.status='LOCKED'
              AND (source.id=original.payroll_run_id OR (original.payroll_run_id IS NULL AND
                original.reference='RUN-' || source.id || '-' || original.employee_id))
            WHERE (source.company_id,source.period_id,original.employee_id,original.currency)
              =(d.company_id,d.source_period_id,d.employee_id,d.currency)
              AND original.payment_status='PAID' AND original.net_salary>=d.amount
              AND original.wage_adjustment->>'hold' IS NULL))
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
    const blocked = await manager.query<{ case_reference: string }[]>(
      `
      SELECT d.reference AS case_reference FROM payroll_employee_deductions d
      LEFT JOIN LATERAL (SELECT category_id,period_id FROM payroll_deduction_transfers t
        WHERE (t.company_id,t.deduction_id)=(d.company_id,d.id) AND t.effective_from <= $4::date
        ORDER BY t.effective_from DESC LIMIT 1) t ON true
      JOIN payroll_deduction_categories c ON (c.company_id,c.id)=(d.company_id,COALESCE(t.category_id,d.category_id))
      JOIN payroll_periods p ON (p.company_id,p.id)=(d.company_id,COALESCE(t.period_id,d.initial_period_id))
      LEFT JOIN payroll_recovery_balances b ON (b.company_id,b.deduction_id)=(d.company_id,d.id)
      WHERE d.company_id=$1 AND d.employee_id=$2 AND p.start_date <= $4::date AND d.status='APPROVED'
        AND d.amount>COALESCE(b.allocated,0) AND (p.calendar_id<>$3 OR c.status<>'APPROVED' OR c.effective_to < $4::date OR d.currency<>$5)
      ORDER BY d.id
    `,
      [
        period.companyId,
        employeeId,
        period.calendarId,
        pay.payableThrough,
        pay.currency,
      ],
    );
    const unscheduled = blocked.flatMap(({ case_reference }) =>
      case_reference ? [case_reference] : [],
    );
    if (!rows.length)
      return {
        applications: [],
        deferred: [],
        ...(unscheduled.length ? { unscheduled } : {}),
      };
    if (
      pay.protectedNet &&
      pay.protectedNetCurrency &&
      pay.currency !== pay.protectedNetCurrency &&
      rows.some(({ carry_forward }) => carry_forward)
    )
      throw new ConflictException(
        'The company minimum take-home pay and the approved carry-forward recovery must use the same currency.',
      );
    const gross = Money.toCents(pay.gross);
    const net = Money.toCents(pay.net);
    const lossRows = rows.filter((row) => row.legal_basis === 'LOSS_DAMAGE');
    if (lossRows.length) {
      await this.requireLossRules(manager, period.companyId);
      for (const row of lossRows)
        this.assertLossAmount(row.case_amount, row.loss_review);
    }
    const available = rows.reduce(
      (limit, row) => minimum(limit, net - Money.toCents(row.protected_net)),
      net,
    );
    // The statutory quarter applies only to deductions under the loss/damage provision.
    const aggregate = rows
      .filter((row) => row.legal_basis !== 'LOSS_DAMAGE')
      .reduce(
        (limit, row) =>
          minimum(limit, percentageFloor(gross, row.aggregate_percent)),
        gross,
      );
    // Mainland ELRA s.29(2) and Zanzibar Employment Act s.103(2) cap this group at a quarter of monetary pay.
    const lossLimit = lossRows.reduce(
      (limit, row) =>
        minimum(limit, percentageFloor(gross, row.aggregate_percent)),
      gross / 4n,
    );
    const perCategory = new Map<string, bigint>();
    const components = new Map<string, SalaryComponent>();
    const result: PayrollDeductionApplication[] = [];
    const deferred: PayrollDeferredDeduction[] = [];
    let total = 0n;
    let lossTotal = 0n;
    const priorIds =
      pay.lockedApplications
        ?.filter((item) => !item.lossDamage)
        .map((item) => item.deductionId) ?? [];
    const priorLoss =
      priorIds.length && lossRows.length
        ? await manager.query<{ id: number }[]>(
            `
        SELECT d.id FROM payroll_employee_deductions d JOIN payroll_deduction_categories c
          ON (c.company_id,c.id) = (d.company_id,d.category_id)
        WHERE d.company_id = $1 AND d.employee_id = $2 AND d.id = ANY($3::int[])
          AND c.legal_basis = 'LOSS_DAMAGE'
      `,
            [period.companyId, employeeId, priorIds],
          )
        : [];
    const priorLossIds = new Set(priorLoss.map(({ id }) => id));
    for (const item of pay.lockedApplications ?? []) {
      const amount = Money.toCents(item.amount);
      total += amount;
      if (item.lossDamage || priorLossIds.has(item.deductionId))
        lossTotal += amount;
      perCategory.set(
        item.categoryCode,
        (perCategory.get(item.categoryCode) ?? 0n) + amount,
      );
    }
    // In office-first mode keep cases that cannot be deferred ahead of discretionary recoveries.
    const ordered =
      pay.financeAfterPriority != null
        ? [
            ...rows.filter((row) => !row.carry_forward),
            ...rows.filter((row) => row.carry_forward),
          ]
        : rows;
    for (const row of ordered) {
      const eligible =
        (pay.protectedNet != null || pay.aggregateRemaining != null) &&
        row.carry_forward;
      const cashLimit =
        pay.protectedNet != null
          ? minimum(available, net - (pay.protectedNet ?? 0n))
          : available;
      const loss = row.legal_basis === 'LOSS_DAMAGE';
      const categoryAggregate = loss
        ? lossLimit - lossTotal
        : aggregate - (total - lossTotal);
      if (categoryAggregate <= 0n || (!eligible && cashLimit <= total))
        continue;
      if (pay.componentCodes.includes(row.component_code)) {
        throw new ConflictException(
          `Deduction component ${row.component_code} already occurs in ordinary payroll inputs.`,
        );
      }
      const used = perCategory.get(row.code) ?? 0n;
      const maximum =
        row.calculation === 'PERCENTAGE'
          ? Money.toCents(Money.multiplyPercent(pay.gross, row.percentage!))
          : Money.toCents(row.period_maximum);
      const outstanding = Money.toCents(row.remaining);
      const requested = minimum(
        categoryAggregate,
        minimum(maximum, Money.toCents(row.period_maximum)) - used,
        outstanding,
        row.installment_amount
          ? Money.toCents(row.installment_amount)
          : outstanding,
      );
      if (requested <= 0n) continue;
      const amount = minimum(
        requested,
        cashLimit > total ? cashLimit - total : 0n,
        pay.aggregateRemaining == null
          ? requested
          : positive(pay.aggregateRemaining - total),
      );
      let component = components.get(row.component_code);
      if (!component) {
        component = await this.requireComponent(
          manager,
          period.companyId,
          row.component_code,
        );
        components.set(row.component_code, component);
      }
      if (eligible && requested > amount)
        deferred.push({
          source: 'APPROVED_RECOVERIES',
          sourceId: row.deduction_id,
          code: component.code,
          label: component.name,
          requested: Money.fromCents(requested),
          collected: Money.fromCents(amount),
          deferred: Money.fromCents(requested - amount),
        });
      if (amount <= 0n) continue;
      total += amount;
      if (loss) lossTotal += amount;
      perCategory.set(row.code, used + amount);
      result.push({
        deductionId: row.deduction_id,
        categoryCode: row.code,
        componentCode: component.code,
        name: component.name,
        amount: Money.fromCents(amount),
        outstandingAfter: Money.fromCents(outstanding - amount),
        ...(loss && { lossDamage: true }),
        ...(row.reference && { obligationReference: row.reference }),
        ...(row.pre_tax_authority && {
          preTaxAuthority: row.pre_tax_authority,
        }),
      });
    }
    // Later finance collection also respects the protected pay of a recovery applied first.
    const protectedNet = pay.protectedNet ?? 0n;
    const floor =
      total > 0n && net - available > protectedNet
        ? net - available
        : protectedNet;
    const financeLimit =
      pay.financeAfterPriority == null
        ? undefined
        : minimum(
            financeCollectionLimit(net, pay.financeAfterPriority, floor, total),
            pay.aggregateRemaining == null
              ? pay.financeAfterPriority
              : positive(pay.aggregateRemaining - total),
          );
    return {
      applications: result,
      deferred,
      financeLimit,
      ...(unscheduled.length ? { unscheduled } : {}),
    };
  }

  async reserve(manager: EntityManager, run: PayrollRun) {
    for (const result of run.results) {
      await reserveDeductionPayables(
        manager,
        run.companyId,
        { runId: run.id },
        result,
      );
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
    date?: string,
  ) {
    await collectDeductionPayables(
      manager,
      run.companyId,
      employeeId,
      { runId: run.id },
      paid,
      date,
    );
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
    await assertDeductionPayeesCanReverse(
      manager,
      company,
      employeeId,
      runId,
      settlementId,
    );
  }

  private assertLossAmount(
    amount: string,
    review: DraftEmployeeDeductionDto['loss_review'],
  ) {
    if (
      !review?.findings?.trim() ||
      !review.calculation?.trim() ||
      Money.toCents(review.actual_loss) < Money.toCents(amount)
    )
      throw new ConflictException(
        'Record employee fault, the debt calculation and the actual verified loss before collecting this deduction.',
      );
  }

  private async assertEligible(
    manager: EntityManager,
    company: number,
    category: Category,
    dto: DraftEmployeeDeductionDto,
    verified = false,
    allowMissingConsent = false,
  ) {
    if (category.legal_basis === 'LOSS_DAMAGE') {
      await this.requireLossRules(manager, company);
      if (!allowMissingConsent || dto.loss_review)
        this.assertLossAmount(dto.amount, dto.loss_review);
    }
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
      ((category.requires_document ||
        ('source_period_id' in dto && dto.source_period_id)) &&
        !dto.evidence_id) ||
      (category.requires_consent && !dto.consent_id && !allowMissingConsent)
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
    for (const [id, kind] of [
      [dto.evidence_id, 'EVIDENCE'],
      [dto.consent_id, 'CONSENT'],
    ] as const) {
      if (!id) continue;
      const document = await manager.getRepository(Document).findOne({
        where: this.usableDocument(company, dto.employee_id, id),
      });
      if (!document)
        throw new BadRequestException(
          'Add the supporting document for this employee first.',
        );
      if (
        document.document_type?.startsWith('DEDUCTION_') &&
        document.document_type !== `DEDUCTION_${kind}`
      )
        throw new BadRequestException(
          'Deduction evidence and written consent must use the corresponding document types.',
        );
      if (verified && !document.is_verified)
        throw new ConflictException(
          `Open and verify "${document.title}" before approving this deduction.`,
        );
    }
    await this.requireComponent(manager, company, category.component_code);
  }

  private async requireLossRules(manager: EntityManager, company: number) {
    const settings = await manager
      .getRepository(PayrollSettings)
      .findOneBy({ companyId: company });
    if (
      !settings ||
      !['TZ_MAINLAND', 'TZ_ZANZIBAR'].includes(settings.jurisdictionCode)
    )
      throw new ConflictException(
        'Configure the applicable jurisdiction’s loss or damage rules before processing this recovery.',
      );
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
      !postTaxDeduction(component) ||
      financeComponents.includes(component.code)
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

function positive(amount: bigint) {
  return amount > 0n ? amount : 0n;
}

function percentageFloor(cents: bigint, percent: string) {
  return BigInt(
    new Decimal(cents.toString()).times(percent).div(100).floor().toFixed(),
  );
}
