import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import Decimal from 'decimal.js';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import { NotificationsService } from '../../../notifications/notifications.service';
import { Employee } from '../../employees/entities/employee.entity';
import { Document } from '../../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../../documents/enums/document-module.enum';
import { HrDocumentsService } from '../../documents/hr-documents.service';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum as CompensationStatus,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeMovement } from '../../employee-movements/entities/employee-movement.entity';
import { EmployeeMovementTypeEnum } from '../../employee-movements/enums/employee-movement-type.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import { addDaysToDateOnly, buildDateOnlyRange } from '../../shared/hr.utils';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import type {
  CreatePayrollArrearsDto,
  GenerateSalaryArrearsDto,
  ReconcileEarningSourceDto,
  ReconcileHistoricalHrSourceDto,
  PayrollArrearsDecisionDto,
  PayrollArrearsPolicyDto,
  PayrollArrearsQueryDto,
  ReviseArrearsScheduleDto,
  UploadArrearsEvidenceDto,
} from '../dto/payroll-arrears.dto';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import {
  PayrollRun,
  type PayrollRunResult,
} from '../entities/payroll-run.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  findSalaryComponentOn,
  resolveEarningRules,
} from './payroll-earning-rules';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { monthlySalaryShare } from './payroll-proration';
import {
  loadPayrollPolicyTimeline,
  payrollPolicyOn,
} from './payroll-policy-timeline';
import {
  SalaryStructureResolver,
  type ResolvedSalaryStructure,
} from './salary-structures.service';
import { earningAttendanceMetric } from '../earning-attendance-source';
import {
  PayrollApprovalWorkflowTypeEnum,
  PayrollFrequencyEnum,
  PayrollPeriodStatusEnum,
  PayrollProrationMethodEnum,
  PayrollRecordStatusEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryComponentFrequencyEnum,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import { acceptsPeriodInput } from './employee-payroll-components.service';
import { EmployeeDeductionsService } from './employee-deductions.service';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollMoney as Money } from './payroll-money.util';
import { payrollAdjustmentChannels } from './payroll-adjustment-reminders.service';
import {
  decideAdjustmentApproval,
  snapshotAdjustmentApproval,
  type AdjustmentApprovalLevel,
} from './payroll-adjustment-approval';

type Policy = {
  id: number;
  effective_from: string;
  jurisdiction: string;
  automatic_salary: boolean;
  automatic_recovery: boolean;
  treatment_reference: string;
  component_treatments?: NonNullable<
    PayrollArrearsPolicyDto['component_treatments']
  >;
};

type Arrears = Omit<CreatePayrollArrearsDto, 'evidence_id'> & {
  id: number;
  currency: string;
  original: string;
  previously_paid: string | null;
  previously_adjusted: string;
  amount: string;
  evidence_id: number | null;
  prepared_by: number;
  decided_by: number | null;
  version: number;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  approval_levels: AdjustmentApprovalLevel[];
};

type ArrearsRegisterRow = Arrears & {
  employee_no: string;
  employee_name: string;
  component_name: string;
  original_period: string;
  scheduled_period: string;
  posted: string;
  settled: string;
  outstanding: string;
  register_outstanding: string;
  register_settled: string;
  register_pending: number;
  schedule: ArrearsScheduleItem[];
  evidence?: {
    title: string;
    file_name: string;
    is_verified: boolean;
    uploaded_by: number | null;
  } | null;
};

type ArrearsScheduleItem = {
  period_id: number;
  period: string;
  amount: string;
};

export type PayrollArrearsAllocation = {
  arrearsId: number;
  policyId: number;
  sourcePeriodId: number;
  sourcePeriod: string;
  sourceModule: string;
  reference: string;
  componentCode: string;
  componentName: string;
  amount: string;
  outstandingAfter: string;
  openingAccountId?: number;
};

const toCents: typeof Money.toCents = (value) => Money.toCents(value);
const fromCents: typeof Money.fromCents = (value) => Money.fromCents(value);
const schedulingStates = [
  PayrollPeriodStatusEnum.SCHEDULED,
  PayrollPeriodStatusEnum.OPEN,
  PayrollPeriodStatusEnum.PROCESSING,
];

@Injectable()
export class PayrollArrearsService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
    private readonly notifications: NotificationsService,
    private readonly deductions: EmployeeDeductionsService,
    private readonly documents: HrDocumentsService,
    private readonly structures: SalaryStructureResolver,
  ) {}

  async list(
    actor: AuthenticatedUser,
    filters: PayrollArrearsQueryDto,
    own = false,
    exporting = false,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    if (own && !actor.employeeId)
      throw new ForbiddenException('Employee profile is required.');
    const ids = own
      ? [actor.employeeId]
      : await this.access.getAccessibleEmployeeIds(
          narrowActorToPermissions(
            actor,
            exporting
              ? ['payroll:arrears-read', 'payroll:runs-export']
              : ['payroll:arrears-read'],
            exporting,
          ),
        );
    return this.db.query<ArrearsRegisterRow[]>(
      `
      SELECT a.id, a.employee_id, e.employee_no, concat_ws(' ', e.first_name, e.last_name) AS employee_name,
             a.status, a.currency, a.earning_code, a.component_code, c.name AS component_name,
             a.source_module, a.source_reference, a.source_period_id, original.name AS original_period,
             a.start_period_id, scheduled.name AS scheduled_period, a.original, a.corrected,
             a.previously_paid, a.previously_adjusted, a.amount, a.installment, a.version,
             COALESCE(allocations.posted, 0)::text AS posted,
             COALESCE(allocations.paid, 0)::text AS settled,
             (CASE WHEN a.status IN ('CANCELLED','REJECTED') THEN 0
                 ELSE a.amount - COALESCE(allocations.paid, 0) END)::text AS outstanding,
             COALESCE(sum(a.amount - COALESCE(allocations.paid, 0)) FILTER (WHERE a.status = 'APPROVED')
               OVER (PARTITION BY a.currency), 0)::text AS register_outstanding,
             COALESCE(sum(allocations.paid) OVER (PARTITION BY a.currency), 0)::text AS register_settled,
             (count(*) FILTER (WHERE a.status = 'SUBMITTED') OVER (PARTITION BY a.currency))::int AS register_pending,
             COALESCE(allocations.history, '[]'::jsonb) AS history,
             COALESCE(plan.installments, '[]'::jsonb) AS schedule
             ${
               own
                 ? ''
                 : `, a.reason, a.evidence_id, a.prepared_by, a.decided_by, a.created_at, a.approval_levels,
               CASE WHEN evidence.id IS NULL THEN NULL ELSE jsonb_build_object('title', evidence.title,
                 'file_name', evidence.original_file_name, 'is_verified', evidence.is_verified,
                 'uploaded_by', evidence.uploaded_by_company_user_id) END AS evidence`
             }
      FROM payroll_arrears a
      JOIN employees e ON (e.company_id, e.id) = (a.company_id, a.employee_id)
      JOIN payroll_periods original ON (original.company_id, original.id) = (a.company_id, a.source_period_id)
      JOIN payroll_periods scheduled ON (scheduled.company_id, scheduled.id) = (a.company_id, a.start_period_id)
      JOIN salary_components c ON (c.company_id, c.code) = (a.company_id, a.component_code)
      LEFT JOIN documents evidence ON (evidence.company_id, evidence.id) = (a.company_id, a.evidence_id)
      LEFT JOIN LATERAL (
        SELECT sum(t.amount) AS posted, sum(t.amount) FILTER (WHERE t.paid) AS paid,
          jsonb_agg(jsonb_build_object('period', p.name, 'period_id', t.period_id,
            'amount', t.amount::text, 'paid', t.paid, 'run_id', t.run_id,
            'settlement_id', t.settlement_id, 'settlement_reference', t.settlement_reference)
            ORDER BY p.sequence, t.run_id, t.settlement_id) AS history
        FROM payroll_arrears_allocation_status t
        JOIN payroll_periods p ON (p.company_id,p.id) = (t.company_id,t.period_id)
        WHERE (t.company_id,t.arrears_id) = (a.company_id,a.id)
      ) allocations ON true
      LEFT JOIN LATERAL (
        SELECT s.id FROM payroll_arrears_schedules s
        WHERE (s.company_id,s.arrears_id) = (a.company_id,a.id)
        ORDER BY s.id DESC LIMIT 1
      ) revision ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('period_id', i.period_id,
          'period', p.name, 'amount', i.amount::text) ORDER BY p.sequence) AS installments
        FROM payroll_arrears_schedule_items i
        JOIN payroll_periods p ON (p.company_id,p.id) = (i.company_id,i.period_id)
        WHERE (i.company_id,i.schedule_id) = (a.company_id,revision.id)
      ) plan ON true
      WHERE a.company_id = $1 AND ($2::int[] IS NULL OR a.employee_id = ANY($2))
        AND ($3::int IS NULL OR a.employee_id = $3)
        AND ($4::int IS NULL OR a.source_period_id = $4)
        AND ($5::int IS NULL OR a.start_period_id = $5 OR EXISTS(
          SELECT 1 FROM payroll_arrears_schedule_items i
          WHERE (i.company_id,i.schedule_id,i.period_id) = (a.company_id,revision.id,$5)) OR EXISTS(
          SELECT 1 FROM payroll_arrears_allocation_status t
          WHERE (t.company_id,t.arrears_id,t.period_id) = (a.company_id,a.id,$5)))
        AND ($6::text IS NULL OR a.source_module = $6)
        AND (NOT $7::boolean OR (a.status = 'APPROVED' AND e.company_user_id = $8))
        AND ($9::int IS NULL OR e.primary_branch_id = $9)
        AND ($10::int IS NULL OR e.primary_department_id = $10)
        AND ($11::text IS NULL OR a.status = $11)
        AND ($12::text IS NULL OR concat_ws(' ', e.employee_no, e.first_name, e.last_name,
          a.source_reference, original.name, c.name) ILIKE $12)
      ORDER BY a.id DESC LIMIT 501
    `,
      [
        company,
        ids,
        filters.employee_id ?? null,
        filters.original_period_id ?? null,
        filters.settlement_period_id ?? null,
        filters.source_module ?? null,
        own,
        actor.companyMembershipId,
        filters.branch_id ?? null,
        filters.department_id ?? null,
        filters.status ?? null,
        filters.search?.trim()
          ? `%${filters.search.trim().replace(/[\\%_]/g, '\\$&')}%`
          : null,
      ],
    );
  }

  async options(actor: AuthenticatedUser, employeeId?: number, search = '') {
    const company = this.access.ensureActorCompanyId(actor);
    const permission =
      [
        'payroll:arrears-prepare',
        'payroll:arrears-generate',
        'payroll:arrears-approve',
      ].find((permission) => hasPermission(actor.permissions, permission)) ??
      'payroll:arrears-prepare';
    const ids = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, [permission]),
    );
    if (employeeId) await this.employee(actor, company, employeeId, permission);
    const [
      employees,
      periods,
      components,
      documents,
      compensation,
      recoveryCategories,
    ] = await Promise.all([
      this.db.query<{ id: number; label: string }[]>(
        `
        SELECT id, concat_ws(' ', employee_no, first_name, last_name) AS label
        FROM employees WHERE company_id = $1 AND ($2::int[] IS NULL OR id = ANY($2))
          AND (company_user_id IS NULL OR company_user_id <> $3)
          AND concat_ws(' ', employee_no, first_name, last_name) ILIKE $4
        ORDER BY employee_no LIMIT 50
      `,
        [
          company,
          ids,
          actor.companyMembershipId,
          `%${search.trim().slice(0, 100)}%`,
        ],
      ),
      this.db.query<{ id: number; label: string; historical: boolean }[]>(
        `
        SELECT p.id, concat_ws(' · ', c.name, p.name) AS label, p.status = 'CLOSED' AS historical
        FROM payroll_periods p JOIN payroll_calendars c ON (c.company_id,c.id) = (p.company_id,p.calendar_id)
        WHERE p.company_id = $1 AND (p.status IN ('SCHEDULED','OPEN','PROCESSING') OR
          ($2::int IS NOT NULL AND p.status = 'CLOSED' AND EXISTS (
            SELECT 1 FROM payroll_runs r WHERE (r.company_id,r.period_id) = (p.company_id,p.id)
              AND r.status = 'LOCKED' AND r.results @> jsonb_build_array(jsonb_build_object('employeeId',$2::int))
          ))) ORDER BY p.start_date DESC LIMIT 180
      `,
        [company, employeeId ?? null],
      ),
      this.db
        .getRepository(SalaryComponent)
        .findBy({
          companyId: company,
          status: PayrollRecordStatusEnum.ACTIVE,
          category: SalaryComponentCategoryEnum.EARNING,
        })
        .then(async (rows) =>
          (
            await resolveEarningRules(
              this.db.manager,
              rows,
              payrollBusinessDate(),
            )
          ).filter(({ reportGroup }) => reportGroup === 'ARREARS'),
        ),
      employeeId
        ? this.db.getRepository(Document).find({
            where: this.deductions.usableDocument(company, employeeId),
            order: { id: 'DESC' },
            take: 100,
          })
        : Promise.resolve<Document[]>([]),
      employeeId
        ? this.db.query<{ id: number; label: string }[]>(
            `
        SELECT id, concat_ws(' · ', effective_from::text, base_salary || ' ' || currency, revision_reference) AS label
        FROM employee_compensation_versions WHERE company_id = $1 AND employee_id = $2
          AND approved_by_company_user_id IS NOT NULL AND status IN ('ACTIVE','SCHEDULED','SUPERSEDED')
        ORDER BY effective_from DESC LIMIT 50
      `,
            [company, employeeId],
          )
        : [],
      hasPermission(actor.permissions, 'payroll:deductions-prepare')
        ? this.db.query<{ id: number; label: string }[]>(
            `
          SELECT id, name AS label FROM payroll_deduction_categories
          WHERE company_id = $1 AND status = 'APPROVED' AND component_code = 'OVERPAYMENT'
            AND legal_basis = 'WRITTEN_DEBT' AND requires_consent ORDER BY effective_from DESC
        `,
            [company],
          )
        : [],
    ]);
    return {
      employees,
      periods,
      documents: documents.map((document) =>
        this.deductions.documentSummary(document),
      ),
      compensation,
      recovery_categories: recoveryCategories,
      components: components
        .filter(acceptsPeriodInput)
        .map(({ code, name }) => ({ code, name })),
    };
  }

  async uploadEvidence(
    actor: AuthenticatedUser,
    dto: UploadArrearsEvidenceDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    await this.employee(
      actor,
      company,
      dto.employee_id,
      'payroll:arrears-prepare',
    );
    const saved = await this.documents.upload({
      companyId: company,
      entityType: DocumentEntityTypeEnum.EMPLOYEE,
      entityId: dto.employee_id,
      module: DocumentModuleEnum.PAYROLL,
      documentTypeCode: 'ARREARS_EVIDENCE',
      title: dto.title.trim(),
      file: dto.file,
      uploadedByCompanyUserId: member,
      directorySegments: [
        'payroll',
        String(company),
        'arrears',
        String(dto.employee_id),
      ],
      fileNamePrefix: 'arrears-evidence',
    });
    await this.audit.log({
      actor,
      entityType: 'ARREARS_DOCUMENT',
      entityId: saved.id,
      action: 'payroll.arrears.evidence_uploaded',
      summary: { employeeId: dto.employee_id },
    });
    return {
      id: saved.id,
      title: saved.title,
      file_name: saved.original_file_name,
      is_verified: saved.is_verified,
    };
  }

  async downloadEvidence(actor: AuthenticatedUser, id: number) {
    const { document } = await this.caseEvidence(
      this.db.manager,
      actor,
      id,
      'payroll:arrears-read',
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

  /** The reviewer confirms the evidence before approving the arrears. */
  async verifyEvidence(actor: AuthenticatedUser, id: number) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const { row, document } = await this.caseEvidence(
        manager,
        actor,
        id,
        'payroll:arrears-approve',
      );
      if (
        member === row.prepared_by ||
        member === document.uploaded_by_company_user_id
      )
        throw new ForbiddenException(
          'A different member must verify this document.',
        );
      if (row.status !== 'SUBMITTED')
        throw new ConflictException(
          'Evidence is verified while the arrears are under review.',
        );
      if (document.is_verified)
        return this.deductions.documentSummary(document);
      document.is_verified = true;
      document.verified_at = new Date();
      document.verified_by_company_user_id = member;
      const saved = await manager.getRepository(Document).save(document);
      await this.audit.log(
        {
          actor,
          entityType: 'PAYROLL_ARREARS',
          entityId: id,
          action: 'payroll.arrears.evidence_verified',
          summary: { documentId: document.id, reason: document.title },
        },
        manager,
      );
      return this.deductions.documentSummary(saved);
    });
  }

  private async correctionDocument(
    manager: EntityManager,
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    await this.employee(actor, company, employeeId, 'payroll:arrears-approve');
    const document = await manager
      .getRepository(Document)
      .findOneBy(this.deductions.usableDocument(company, employeeId, id));
    if (!document)
      throw new NotFoundException('Supporting document not found.');
    return document;
  }

  async downloadCorrectionEvidence(
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
  ) {
    const document = await this.correctionDocument(
      this.db.manager,
      actor,
      employeeId,
      id,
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

  async verifyCorrectionEvidence(
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const document = await this.correctionDocument(
        manager,
        actor,
        employeeId,
        id,
      );
      if (member === document.uploaded_by_company_user_id) {
        throw new ForbiddenException(
          'A different member must verify this document.',
        );
      }
      if (document.is_verified)
        return this.deductions.documentSummary(document);
      document.is_verified = true;
      document.verified_at = new Date();
      document.verified_by_company_user_id = member;
      const saved = await manager.getRepository(Document).save(document);
      await this.audit.log(
        {
          actor,
          companyId: company,
          entityType: 'PAYROLL_EARNING_SOURCE',
          entityId: id,
          action: 'payroll.earning_source.evidence_verified',
          summary: { employeeId, documentId: id },
        },
        manager,
      );
      return this.deductions.documentSummary(saved);
    });
  }

  private async caseEvidence(
    manager: EntityManager,
    actor: AuthenticatedUser,
    id: number,
    permission: string,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const [row] = await manager.query<
      Pick<Arrears, 'employee_id' | 'evidence_id' | 'prepared_by' | 'status'>[]
    >(
      `SELECT employee_id, evidence_id, prepared_by, status
       FROM payroll_arrears WHERE company_id = $1 AND id = $2`,
      [company, id],
    );
    if (!row) throw new NotFoundException('Arrears record not found.');
    await this.employee(actor, company, row.employee_id, permission);
    const document = row.evidence_id
      ? await manager.getRepository(Document).findOneBy({
          id: row.evidence_id,
          company_id: company,
          entity_type: DocumentEntityTypeEnum.EMPLOYEE,
          entity_id: row.employee_id,
        })
      : null;
    if (!document)
      throw new NotFoundException('Supporting document not found.');
    return { row, document };
  }

  async events(actor: AuthenticatedUser, id: number) {
    const company = this.access.ensureActorCompanyId(actor);
    const [row] = await this.db.query<Pick<Arrears, 'employee_id'>[]>(
      'SELECT employee_id FROM payroll_arrears WHERE company_id = $1 AND id = $2',
      [company, id],
    );
    if (!row) throw new NotFoundException('Arrears record not found.');
    await this.employee(
      actor,
      company,
      row.employee_id,
      'payroll:arrears-read',
    );
    return this.db.getRepository(PayrollAuditLog).find({
      where: {
        companyId: company,
        entityType: 'PAYROLL_ARREARS',
        entityId: String(id),
      },
      select: {
        id: true,
        action: true,
        actorCompanyUserId: true,
        createdAt: true,
        summary: true,
      },
      order: { id: 'DESC' },
    });
  }

  async policies(actor: AuthenticatedUser) {
    const company = await this.policyScope(actor);
    return this.db.query<Policy[]>(
      `
      SELECT p.id, p.jurisdiction, p.effective_from::text, p.automatic_salary,
             p.automatic_recovery, p.treatment_reference, COALESCE(t.rules,'[]'::jsonb) AS component_treatments
      FROM payroll_arrears_policies p LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('earning_code',earning_code,'component_code',component_code,
          'authority_reference',authority_reference) ORDER BY earning_code) AS rules
        FROM payroll_arrears_component_treatments t WHERE (t.company_id,t.policy_id) = (p.company_id,p.id)
      ) t ON true
      WHERE p.company_id = $1 ORDER BY p.effective_from DESC
    `,
      [company],
    );
  }

  async createPolicy(actor: AuthenticatedUser, dto: PayrollArrearsPolicyDto) {
    const company = await this.policyScope(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const settings = await manager
        .getRepository(PayrollSettings)
        .findOneBy({ companyId: company });
      if (!settings)
        throw new ConflictException('Set up company payroll first.');
      const treatments = dto.component_treatments ?? [];
      if (settings.jurisdictionCode === 'TZ_ZANZIBAR' && !treatments.length)
        throw new BadRequestException(
          'Configure an approved Zanzibar treatment for each eligible earning.',
        );
      if (
        new Set(treatments.map(({ earning_code }) => earning_code)).size !==
        treatments.length
      )
        throw new BadRequestException(
          'Enter one statutory treatment for each earning code.',
        );
      for (const component of new Set(
        treatments.map(({ component_code }) => component_code),
      ))
        await this.component(manager, company, component, dto.effective_from);
      const sourceCodes = treatments.map(({ earning_code }) => earning_code);
      if (sourceCodes.length) {
        const sources = await manager.getRepository(SalaryComponent).findBy({
          companyId: company,
          code: In(sourceCodes),
        });
        for (const rule of treatments) {
          const source = sources.find(({ code }) => code === rule.earning_code);
          const unpaidTime =
            rule.earning_code === 'UNPAID_LEAVE' &&
            rule.component_code === 'ATTENDANCE_REFUND' &&
            source?.category === SalaryComponentCategoryEnum.DEDUCTION;
          if (
            !unpaidTime &&
            (!source ||
              source.category !== SalaryComponentCategoryEnum.EARNING ||
              !source.includeInGross ||
              source.reportGroup === 'ARREARS')
          )
            throw new BadRequestException(
              `Choose an original cash earning for the ${rule.earning_code} arrears mapping.`,
            );
        }
      }
      const [policy] = await manager.query<Policy[]>(
        `
        INSERT INTO payroll_arrears_policies
          (company_id, jurisdiction, effective_from, automatic_salary, automatic_recovery, treatment_reference, configured_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING
        RETURNING id, jurisdiction, effective_from::text, automatic_salary, automatic_recovery, treatment_reference
      `,
        [
          company,
          settings.jurisdictionCode,
          dto.effective_from,
          dto.automatic_salary,
          dto.automatic_recovery ?? false,
          dto.treatment_reference.trim(),
          this.access.ensureActorMembershipId(actor),
        ],
      );
      if (!policy)
        throw new ConflictException(
          'An arrears policy is already effective on this date.',
        );
      if (treatments.length)
        await manager.query(
          `INSERT INTO payroll_arrears_component_treatments
             (company_id,policy_id,earning_code,component_code,authority_reference)
           SELECT $1,$2,earning_code,component_code,btrim(authority_reference)
           FROM jsonb_to_recordset($3::jsonb) AS t(earning_code text,component_code text,authority_reference text)`,
          [company, policy.id, JSON.stringify(treatments)],
        );
      policy.component_treatments = treatments;
      await this.audit.log(
        {
          actor,
          entityType: 'ARREARS_POLICY',
          entityId: policy.id,
          action: 'payroll.arrears.policy_created',
          summary: policy,
        },
        manager,
      );
      return policy;
    });
  }

  async create(actor: AuthenticatedUser, dto: CreatePayrollArrearsDto) {
    const company = this.access.ensureActorCompanyId(actor);
    await this.employee(
      actor,
      company,
      dto.employee_id,
      'payroll:arrears-prepare',
    );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const period = await this.startPeriod(
        manager,
        company,
        dto.start_period_id,
      );
      await this.component(
        manager,
        company,
        dto.component_code,
        period.startDate,
      );
      const source = await this.source(
        manager,
        period,
        dto.source_period_id,
        dto.employee_id,
      );
      const earning = await findSalaryComponentOn(
        manager,
        { companyId: company, code: dto.earning_code },
        source.period.startDate,
      );
      if (
        dto.earning_code !== 'BASIC' &&
        (!earning ||
          earning.category !== SalaryComponentCategoryEnum.EARNING ||
          !earning.includeInGross ||
          earning.reportGroup === 'ARREARS')
      )
        throw new BadRequestException(
          'Select the original cash earning component.',
        );
      await this.evidence(
        manager,
        company,
        dto.employee_id,
        dto.evidence_id,
        false,
      );
      const row = await this.insert(
        manager,
        actor,
        company,
        dto,
        source,
        false,
      );
      if (!row)
        throw new ConflictException(
          'The source is already recorded or produces no additional arrears.',
        );
      return row;
    });
  }

  async reconcileEarningSource(
    actor: AuthenticatedUser,
    dto: ReconcileEarningSourceDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    await this.employee(
      actor,
      company,
      dto.employee_id,
      'payroll:arrears-prepare',
    );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      return this.reconcileWithManager(manager, actor, company, dto);
    });
  }

  async historicalReview(actor: AuthenticatedUser) {
    const company = this.access.ensureActorCompanyId(actor);
    const scope = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-prepare']),
    );
    return this.db.query<
      {
        source: 'ATTENDANCE' | 'LEAVE' | 'OVERTIME';
        employeeId: number;
        employeeNumber: string;
        requestId: number;
        sourceDate: string;
        periodId: number;
        periodCode: string;
        reviewReason: string;
      }[]
    >(
      `
      WITH pending AS (
        SELECT 'ATTENDANCE' AS source,c.employee_id,c.id AS request_id,c.attendance_date AS source_date,
          p.id AS period_id,p.code AS period_code,c.updated_at AS source_updated_at
        FROM attendance_correction_requests c
        JOIN attendance_payroll_inputs i ON i.employee_id=c.employee_id AND i.attendance_date=c.attendance_date
        JOIN payroll_periods p ON p.id=i.payroll_period_id AND p.company_id=c.company_id AND p.status='CLOSED'
        JOIN attendance_periods a ON a.id=i.attendance_period_id AND a.company_id=c.company_id AND a.status='LOCKED'
        WHERE c.company_id=$1 AND c.status='approved' AND c.metadata->>'payroll_review_required'='true'
        UNION ALL
        SELECT 'LEAVE',l.employee_id,l.id,GREATEST(l.start_date,p.start_date),p.id,p.code,l.updated_at
        FROM leave_requests l
        JOIN payroll_periods p ON p.company_id=l.company_id AND p.status='CLOSED'
          AND l.start_date<=p.end_date AND l.end_date>=p.start_date
        JOIN payroll_runs r ON r.period_id=p.id AND r.company_id=p.company_id AND r.status='LOCKED'
          AND r.results @> jsonb_build_array(jsonb_build_object('employeeId',l.employee_id))
        WHERE l.company_id=$1 AND l.status='cancelled' AND l.updated_at > r.created_at
        UNION ALL
        SELECT 'OVERTIME',o.employee_id,o.id,o.work_date,p.id,p.code,o.updated_at
        FROM payroll_overtime_requests o
        JOIN payroll_periods p ON (p.company_id,p.id)=(o.company_id,o.historical_period_id)
        WHERE o.company_id=$1 AND o.status='APPROVED'
      )
      SELECT DISTINCT source,pending.employee_id AS "employeeId",employee.employee_no AS "employeeNumber",
        request_id AS "requestId",source_date::text AS "sourceDate",period_code AS "periodCode",
        period_id AS "periodId",
        CASE source
          WHEN 'OVERTIME' THEN 'Compare the approved hours with the locked payroll and verify any premiums.'
          WHEN 'LEAVE' THEN 'Compare the cancelled leave with the allowance or unpaid time in this payroll period.'
          ELSE 'Review the approved attendance correction against the locked earnings and deductions.'
        END AS "reviewReason"
      FROM pending JOIN employees employee ON employee.id=pending.employee_id AND employee.company_id=$1
      WHERE ($2::int[] IS NULL OR pending.employee_id=ANY($2::int[])) AND NOT EXISTS (
        SELECT 1 FROM payroll_earning_source_corrections done
        LEFT JOIN payroll_arrears a ON (a.company_id,a.id)=(done.company_id,done.arrears_id)
        LEFT JOIN payroll_employee_deductions d ON (d.company_id,d.id)=(done.company_id,done.recovery_id)
        WHERE done.company_id=$1 AND done.employee_id=pending.employee_id
          AND done.source_period_id=pending.period_id AND done.source_module=pending.source
          AND done.created_at>=pending.source_updated_at
          AND a.status IS DISTINCT FROM 'CANCELLED' AND a.status IS DISTINCT FROM 'REJECTED'
          AND d.status IS DISTINCT FROM 'CANCELLED' AND d.status IS DISTINCT FROM 'REJECTED'
          AND done.source_reference LIKE 'HR:' || pending.source || ':' ||
            CASE WHEN pending.source='ATTENDANCE' THEN pending.source_date::text ELSE pending.request_id::text END || ':%'
      ) ORDER BY "sourceDate","requestId" LIMIT 100
    `,
      [company, scope],
    );
  }

  async reconcileHistoricalHrSource(
    actor: AuthenticatedUser,
    dto: ReconcileHistoricalHrSourceDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    await this.employee(
      actor,
      company,
      dto.employee_id,
      'payroll:arrears-prepare',
    );
    const id =
      dto.source === 'LEAVE'
        ? dto.leave_request_id
        : dto.source === 'OVERTIME'
          ? dto.overtime_request_id
          : dto.work_date;
    if (!id)
      throw new BadRequestException(
        'Select the original request or attendance date.',
      );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const origins =
        dto.source === 'ATTENDANCE'
          ? await manager.query<
              {
                id: number;
                calendar_id: number;
                date: string;
                end_date: string;
              }[]
            >(
              `SELECT p.id,p.calendar_id,i.attendance_date::text AS date,p.end_date::text
             FROM attendance_payroll_inputs i
             JOIN payroll_periods p ON p.id=i.payroll_period_id AND p.company_id=$1 AND p.status='CLOSED'
             JOIN attendance_periods a ON a.id=i.attendance_period_id AND a.company_id=p.company_id AND a.status='LOCKED'
             WHERE i.employee_id=$2 AND i.attendance_date=$3`,
              [company, dto.employee_id, id],
            )
          : dto.source === 'LEAVE'
            ? await manager.query<
                {
                  id: number;
                  calendar_id: number;
                  date: string;
                  end_date: string;
                  leave_code: string;
                }[]
              >(
                `SELECT p.id,p.calendar_id,GREATEST(l.start_date,p.start_date)::text AS date,p.end_date::text,t.code AS leave_code
             FROM leave_requests l JOIN leave_types t ON t.company_id=l.company_id AND t.id=l.leave_type_id
             JOIN payroll_periods p ON p.company_id=l.company_id AND p.status='CLOSED'
               AND l.start_date<=p.end_date AND l.end_date>=p.start_date
             JOIN payroll_runs r ON r.company_id=p.company_id AND r.period_id=p.id AND r.status='LOCKED'
               AND r.results @> jsonb_build_array(jsonb_build_object('employeeId',$2::int))
             WHERE l.company_id=$1 AND l.employee_id=$2 AND l.id=$3 AND l.status IN ('approved','cancelled')`,
                [company, dto.employee_id, id],
              )
            : [];
      const selected = (
        dto.source === 'OVERTIME'
          ? await manager.query<
              {
                id: number;
                calendar_id: number;
                date: string;
                end_date: string;
                pay_kind: 'ORDINARY' | 'CALL_OUT';
              }[]
            >(
              `
            SELECT p.id,p.calendar_id,o.work_date::text AS date,p.end_date::text,o.pay_kind
            FROM payroll_overtime_requests o
            JOIN payroll_periods p ON p.company_id=o.company_id AND p.status='CLOSED'
              AND o.work_date BETWEEN p.start_date AND p.end_date
            JOIN payroll_runs r ON (r.company_id,r.period_id)=(p.company_id,p.id) AND r.status='LOCKED'
            WHERE o.company_id=$1 AND o.employee_id=$2 AND o.id=$3 AND o.status='APPROVED'
              AND (p.id=o.historical_period_id OR r.results @> jsonb_build_array(jsonb_build_object(
                'employeeId',o.employee_id,'overtimeSources',jsonb_build_array(jsonb_build_object('requestId',o.id)))))`,
              [company, dto.employee_id, id],
            )
          : origins
      ).filter(
        (origin) =>
          dto.source_period_id == null || origin.id === dto.source_period_id,
      );
      if (!selected.length)
        throw new NotFoundException(
          'This source record has no closed payroll result.',
        );
      if (selected.length > 1)
        throw new ConflictException(
          'More than one closed payroll matches this source. Select the correct period in Arrears and Recovery.',
        );
      const [origin] = selected;
      const earning = await findSalaryComponentOn(
        manager,
        { companyId: company, code: dto.earning_code },
        origin.date,
      );
      const deduction = dto.earning_code === 'UNPAID_LEAVE';
      const overtimeMetric =
        'pay_kind' in origin && origin.pay_kind === 'CALL_OUT'
          ? 'approved_call_out_minutes'
          : 'approved_overtime_minutes';
      const matches =
        earning &&
        ((deduction && dto.source !== 'OVERTIME') ||
          (dto.source === 'ATTENDANCE'
            ? earningAttendanceMetric(earning)
            : dto.source === 'OVERTIME'
              ? [overtimeMetric, 'night_work_minutes'].includes(
                  earningAttendanceMetric(earning) ?? '',
                )
              : 'leave_code' in origin &&
                earning.calculationConfig?.leave_type_code ===
                  origin.leave_code));
      if (!matches)
        throw new BadRequestException(
          'Choose an earning or unpaid-time deduction linked to this source.',
        );
      const reference = `HR:${dto.source}:${id}:${dto.evidence_id}`;
      const [prior] = await manager.query<
        {
          target_period_id: number;
          arrears_component_code: string;
          recovery_category_id: number | null;
        }[]
      >(
        `SELECT target_period_id,arrears_component_code,recovery_category_id
          FROM payroll_earning_source_corrections WHERE company_id=$1 AND employee_id=$2 AND source_period_id=$3
            AND source_module=$4 AND source_reference=$5 AND earning_code=$6`,
        [
          company,
          dto.employee_id,
          origin.id,
          dto.source,
          reference,
          dto.earning_code,
        ],
      );
      const [target] = prior
        ? []
        : await manager.query<
            { id: number; payment_date: string; end_date: string }[]
          >(
            `SELECT p.id,p.payment_date::text,p.end_date::text FROM payroll_periods p
          WHERE p.company_id=$1 AND p.calendar_id=$2 AND p.start_date>$3 AND p.cutoff_date >= $4
            AND p.status IN ('OPEN','SCHEDULED') AND NOT EXISTS (
              SELECT 1 FROM payroll_runs r WHERE r.company_id=p.company_id AND r.period_id=p.id AND r.status<>'CANCELLED')
          ORDER BY p.start_date,p.id LIMIT 1`,
            [
              company,
              origin.calendar_id,
              origin.end_date,
              payrollBusinessDate(),
            ],
          );
      if (!prior && !target)
        throw new ConflictException(
          'Schedule the next payroll period to receive this correction.',
        );
      const policy = target
        ? await this.policy(manager, company, target.payment_date)
        : undefined;
      const componentCode = deduction
        ? 'ATTENDANCE_REFUND'
        : (prior?.arrears_component_code ??
          policy?.component_treatments?.find(
            ({ earning_code }) => earning_code === dto.earning_code,
          )?.component_code ??
          'ARREARS');
      const recoveryCategories =
        target && dto.recovery_category_id == null
          ? await manager.query<{ id: number }[]>(
              `SELECT id FROM payroll_deduction_categories WHERE company_id=$1 AND status='APPROVED'
              AND component_code='OVERPAYMENT' AND legal_basis='WRITTEN_DEBT' AND requires_consent
              AND effective_from<=$2 AND COALESCE(effective_to,'infinity'::date)>=$2 LIMIT 2`,
              [company, target.end_date],
            )
          : [];
      return this.reconcileWithManager(manager, actor, company, {
        employee_id: dto.employee_id,
        source_period_id: origin.id,
        start_period_id: prior?.target_period_id ?? target.id,
        source_module: dto.source,
        source_reference: reference,
        earning_code: dto.earning_code,
        component_code: componentCode,
        corrected: dto.corrected,
        evidence_id: dto.evidence_id,
        reason: dto.reason,
        ...(dto.source === 'OVERTIME' && {
          earned_on: origin.date,
          overtime_request_id: Number(id),
        }),
        recovery_category_id:
          dto.recovery_category_id ??
          prior?.recovery_category_id ??
          (recoveryCategories.length === 1
            ? recoveryCategories[0].id
            : undefined) ??
          undefined,
      });
    });
  }

  async prepareClosedLeaveCorrections(
    manager: EntityManager,
    actor: AuthenticatedUser,
    target: PayrollPeriod,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const scope = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-prepare']),
    );
    const candidates = await manager.query<
      {
        employeeId: number;
        requestId: number;
        periodId: number;
        runId: number;
        code: string;
        categoryId: number;
      }[]
    >(
      `
      SELECT leave.employee_id AS "employeeId",leave.id AS "requestId",p.id AS "periodId",r.id AS "runId",
        source->>'earningCode' AS code,category.id AS "categoryId"
      FROM payroll_runs r JOIN payroll_periods p ON p.company_id=r.company_id AND p.id=r.period_id
      CROSS JOIN LATERAL jsonb_array_elements(r.results) result
      CROSS JOIN LATERAL jsonb_array_elements(result->'leaveAllowanceSources') source
      JOIN leave_requests leave ON leave.company_id=r.company_id AND leave.id=(source->>'requestId')::int
        AND leave.employee_id=(result->>'employeeId')::int AND leave.status='cancelled'
      JOIN LATERAL (
        SELECT min(c.id) AS id FROM payroll_deduction_categories c WHERE c.company_id=$1 AND c.status='APPROVED'
          AND c.component_code='OVERPAYMENT' AND c.legal_basis='WRITTEN_DEBT' AND c.requires_consent
          AND c.effective_from<=$5 AND (c.effective_to IS NULL OR c.effective_to>=$5) HAVING count(*)=1
      ) category ON true
      WHERE r.company_id=$1 AND r.status='LOCKED' AND p.status='CLOSED' AND p.calendar_id=$2 AND p.end_date<$3
        AND ($4::int[] IS NULL OR leave.employee_id=ANY($4::int[]))
        AND (SELECT COALESCE(SUM((line->>'amount')::numeric),0) FROM jsonb_array_elements(result->'lines') line
          WHERE line->>'code'=source->>'earningCode')=(source->>'amount')::numeric
        AND NOT EXISTS (SELECT 1 FROM leave_requests other WHERE other.company_id=$1 AND other.employee_id=leave.employee_id
          AND other.leave_type_id=leave.leave_type_id AND other.status='approved' AND other.start_date BETWEEN
            date_trunc('year',leave.start_date)::date AND (date_trunc('year',leave.start_date)+interval '1 year - 1 day')::date)
        AND NOT EXISTS (SELECT 1 FROM payroll_earning_source_corrections done WHERE done.company_id=$1
          AND done.employee_id=leave.employee_id AND done.source_period_id=p.id AND done.source_module='LEAVE'
          AND done.earning_code=source->>'earningCode' AND done.source_reference LIKE 'HR:LEAVE:' || leave.id::text || ':%')
      ORDER BY p.end_date,leave.id LIMIT 100`,
      [company, target.calendarId, target.startDate, scope, target.endDate],
    );
    for (const candidate of candidates) {
      await manager.query('SAVEPOINT certified_leave_correction');
      try {
        const policy = await this.policy(manager, company, target.paymentDate);
        const componentCode =
          policy?.component_treatments?.find(
            ({ earning_code }) => earning_code === candidate.code,
          )?.component_code ?? 'ARREARS';
        await this.reconcileWithManager(
          manager,
          actor,
          company,
          {
            employee_id: candidate.employeeId,
            source_period_id: candidate.periodId,
            start_period_id: target.id,
            source_module: 'LEAVE',
            source_reference: `HR:LEAVE:${candidate.requestId}:CERTIFIED`,
            earning_code: candidate.code,
            component_code: componentCode,
            corrected: '0.00',
            reason: `Approved cancellation of leave request ${candidate.requestId}.`,
            recovery_category_id: candidate.categoryId,
          },
          {
            requestId: candidate.requestId,
            runId: candidate.runId,
            status: 'cancelled',
          },
        );
      } catch (error) {
        await manager.query('ROLLBACK TO SAVEPOINT certified_leave_correction');
        if (
          !(
            error instanceof ConflictException ||
            error instanceof BadRequestException ||
            error instanceof NotFoundException
          )
        )
          throw error;
      }
      await manager.query('RELEASE SAVEPOINT certified_leave_correction');
    }
  }

  async prepareClosedAttendanceCorrections(
    manager: EntityManager,
    actor: AuthenticatedUser,
    target: PayrollPeriod,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const scope = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-prepare']),
    );
    const candidates = await manager.query<
      {
        employeeId: number;
        requestId: number;
        periodId: number;
        runId: number;
        date: string;
        result: PayrollRunResult;
      }[]
    >(
      `
      SELECT c.employee_id AS "employeeId",c.id AS "requestId",p.id AS "periodId",r.id AS "runId",c.attendance_date::text AS date,result
      FROM attendance_correction_requests c JOIN attendance_payroll_inputs i
        ON i.employee_id=c.employee_id AND i.attendance_date=c.attendance_date
      JOIN payroll_periods p ON p.id=i.payroll_period_id AND p.company_id=c.company_id
      JOIN payroll_runs r ON r.company_id=p.company_id AND r.period_id=p.id AND r.status='LOCKED'
      CROSS JOIN LATERAL jsonb_array_elements(r.results) result
      WHERE c.company_id=$1 AND c.status='approved' AND c.metadata->>'payroll_review_required'='true'
        AND p.calendar_id=$2 AND p.status='CLOSED' AND p.end_date<$3 AND ($4::int[] IS NULL OR c.employee_id=ANY($4::int[]))
        AND result->>'employeeId'=c.employee_id::text
        AND i.reference_data->'payroll_metrics'->>'qualifying_shift_work'='false'
        AND i.reference_data#>>'{schedule_snapshot,classification}'='WORKING_DAY'
        AND i.reference_data#>>'{schedule_snapshot,shiftId}' IS NOT NULL
        AND (i.reference_data#>>'{schedule_snapshot,scheduled,startsAt}')::timestamptz <= c.requested_check_in_at AT TIME ZONE 'UTC'
        AND c.requested_check_in_at<c.requested_check_out_at
        AND (i.reference_data#>>'{schedule_snapshot,scheduled,endsAt}')::timestamptz >= c.requested_check_out_at AT TIME ZONE 'UTC'
        AND NOT EXISTS (SELECT 1 FROM attendance_correction_requests other WHERE other.company_id=$1
          AND other.employee_id=c.employee_id AND other.attendance_date=c.attendance_date AND other.status='approved' AND other.id<>c.id)
        AND NOT EXISTS (SELECT 1 FROM payroll_earning_source_corrections done WHERE done.company_id=$1
          AND done.employee_id=c.employee_id AND done.source_period_id=p.id AND done.source_module='ATTENDANCE'
          AND done.source_reference LIKE 'HR:ATTENDANCE:' || c.attendance_date::text || ':%')
      ORDER BY p.end_date,c.id LIMIT 100`,
      [company, target.calendarId, target.startDate, scope],
    );
    for (const candidate of candidates) {
      const effective = candidate.result.structureVersions?.find(
        ({ from, to }) => from <= candidate.date && to >= candidate.date,
      );
      if (!effective) continue;
      const structure = await this.structures.resolve(
        company,
        effective.code,
        candidate.date,
        manager,
      );
      if (structure?.structure.id !== effective.structureId) continue;
      const shift = structure.lines.find(
        ({ component, calculationMethod, applicability }) =>
          earningAttendanceMetric(component) === 'qualifying_shift_work' &&
          calculationMethod === SalaryComponentCalculationEnum.DAILY_RATE &&
          applicability === StructureLineApplicabilityEnum.ALWAYS &&
          component.status === PayrollRecordStatusEnum.ACTIVE &&
          component.includeInGross,
      );
      if (!shift) continue;
      const salary = await manager
        .getRepository(EmployeeCompensationVersion)
        .findOneBy({
          companyId: company,
          employeeId: candidate.employeeId,
          id: effective.compensationVersionId,
        });
      const rate =
        shift.amount ??
        shift.component.calculationConfig?.daily_rate ??
        shift.component.defaultAmount;
      if (
        !salary ||
        salary.componentOverrides?.[shift.component.code] ||
        Money.toCents(rate) <= 0n
      )
        continue;
      const existing = await manager.query<Record<string, number>[]>(
        `SELECT 1 FROM payroll_arrears WHERE company_id=$1 AND employee_id=$2
        AND source_period_id=$3 AND earning_code=$4 AND status NOT IN ('CANCELLED','REJECTED') LIMIT 1`,
        [
          company,
          candidate.employeeId,
          candidate.periodId,
          shift.component.code,
        ],
      );
      if (existing.length) continue;
      const policy = await this.policy(manager, company, target.paymentDate);
      const componentCode = policy?.component_treatments?.find(
        ({ earning_code }) => earning_code === shift.component.code,
      )?.component_code;
      if (!componentCode) continue;
      await manager.query('SAVEPOINT certified_attendance_correction');
      try {
        await this.reconcileWithManager(
          manager,
          actor,
          company,
          {
            employee_id: candidate.employeeId,
            source_period_id: candidate.periodId,
            start_period_id: target.id,
            source_module: 'ATTENDANCE',
            source_reference: `HR:ATTENDANCE:${candidate.date}:CERTIFIED`,
            earning_code: shift.component.code,
            component_code: componentCode,
            corrected: Money.add(
              originalEarningAmount(candidate.result, shift.component.code),
              rate,
            ),
            reason: `Approved correction ${candidate.requestId} verifies a qualifying shift on ${candidate.date}.`,
          },
          {
            requestId: candidate.requestId,
            runId: candidate.runId,
            status: 'approved',
          },
        );
      } catch (error) {
        await manager.query(
          'ROLLBACK TO SAVEPOINT certified_attendance_correction',
        );
        if (
          !(
            error instanceof ConflictException ||
            error instanceof BadRequestException ||
            error instanceof NotFoundException
          )
        )
          throw error;
      }
      await manager.query('RELEASE SAVEPOINT certified_attendance_correction');
    }
  }

  async prepareClosedAttendanceDeductionCorrections(
    manager: EntityManager,
    actor: AuthenticatedUser,
    target: PayrollPeriod,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const scope = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-prepare']),
    );
    const candidates = await manager.query<
      {
        employeeId: number;
        requestId: number;
        periodId: number;
        runId: number;
        date: string;
        result: PayrollRunResult;
        source: 'ATTENDANCE' | 'LEAVE';
        correctedDay: string;
        categoryId: number | null;
      }[]
    >(
      `
      WITH source AS (
        SELECT r.id AS run_id,p.id AS period_id,(result->>'employeeId')::int AS employee_id,result,day,day->>'date' AS work_date
        FROM payroll_runs r JOIN payroll_periods p ON p.id=r.period_id AND p.company_id=r.company_id
        CROSS JOIN LATERAL jsonb_array_elements(r.results) result
        CROSS JOIN LATERAL jsonb_array_elements(result->'attendancePayDays') day
        JOIN employees e ON e.company_id=r.company_id AND e.id=(result->>'employeeId')::int
        WHERE r.company_id=$1 AND r.status='LOCKED' AND p.status='CLOSED' AND p.calendar_id=$2 AND p.end_date<$3
          AND e.company_user_id IS DISTINCT FROM $6 AND ($4::int[] IS NULL OR e.id=ANY($4::int[]))
      ), changes AS (
        SELECT source.*,leave.id AS request_id,'LEAVE' AS source_type,'0.00' AS corrected_day
        FROM source JOIN leave_requests leave ON leave.company_id=$1 AND leave.employee_id=source.employee_id
          AND leave.id=(day->>'leaveRequestId')::int AND leave.status='cancelled'
        WHERE (day->>'deducted')::numeric>0 AND NOT EXISTS (
          SELECT 1 FROM leave_requests other WHERE other.company_id=$1 AND other.employee_id=source.employee_id
          AND other.status='approved' AND source.work_date::date BETWEEN other.start_date AND other.end_date)
        UNION ALL
        SELECT source.*,c.id,'ATTENDANCE',CASE WHEN c.requested_status='ABSENT' THEN day->>'basic' ELSE '0.00' END
        FROM source JOIN attendance_correction_requests c ON c.company_id=$1 AND c.employee_id=source.employee_id
          AND c.attendance_date=source.work_date::date AND c.status='approved' AND c.metadata->>'payroll_review_required'='true'
        WHERE NOT (day ? 'leaveRequestId') AND NOT (day->>'covered')::boolean
          AND NOT EXISTS (SELECT 1 FROM attendance_correction_requests other WHERE other.company_id=$1
            AND other.employee_id=c.employee_id AND other.attendance_date=c.attendance_date AND other.status='approved' AND other.id<>c.id)
          AND ((c.requested_status='ABSENT' AND (day->>'absenceAllowed')::boolean AND (day->>'startsAt') IS NOT NULL)
            OR ((day->>'deducted')::numeric>0 AND c.requested_check_in_at AT TIME ZONE 'UTC'<=(day->>'startsAt')::timestamptz
              AND c.requested_check_out_at AT TIME ZONE 'UTC'>=(day->>'endsAt')::timestamptz))
      )
      SELECT employee_id AS "employeeId",request_id AS "requestId",period_id AS "periodId",run_id AS "runId",work_date AS date,
        result,source_type AS source,corrected_day AS "correctedDay",category.id AS "categoryId"
      FROM changes LEFT JOIN LATERAL (
        SELECT min(id) AS id FROM payroll_deduction_categories WHERE company_id=$1 AND status='APPROVED'
          AND component_code='OVERPAYMENT' AND legal_basis='WRITTEN_DEBT' AND requires_consent
          AND effective_from<=$5 AND (effective_to IS NULL OR effective_to>=$5) HAVING count(*)=1
      ) category ON true
      WHERE (corrected_day)::numeric<>(day->>'deducted')::numeric AND NOT EXISTS (
        SELECT 1 FROM payroll_earning_source_corrections done WHERE done.company_id=$1 AND done.employee_id=changes.employee_id
          AND done.source_period_id=changes.period_id AND done.earning_code='UNPAID_LEAVE'
          AND done.source_reference LIKE 'HR:' || source_type || ':' ||
            CASE WHEN source_type='LEAVE' THEN request_id::text ELSE work_date END || ':%'
          AND (source_type<>'LEAVE' OR done.certified_source->>'date'=work_date OR done.certified_source IS NULL)
      ) ORDER BY period_id,employee_id,work_date`,
      [
        company,
        target.calendarId,
        target.startDate,
        scope,
        target.endDate,
        this.access.ensureActorMembershipId(actor),
      ],
    );
    for (const candidate of candidates) {
      const sourceDay = candidate.result.attendancePayDays?.find(
        ({ date }) => date === candidate.date,
      );
      if (!sourceDay) continue;
      const [prior] = await manager.query<{ amount: string }[]>(
        `SELECT COALESCE(sum(amount),0)::text AS amount FROM payroll_arrears
        WHERE company_id=$1 AND employee_id=$2 AND source_period_id=$3 AND earning_code='UNPAID_LEAVE' AND status NOT IN ('REJECTED','CANCELLED')`,
        [company, candidate.employeeId, candidate.periodId],
      );
      const correction =
        toCents(candidate.correctedDay) - toCents(sourceDay.deducted);
      const deducted =
        toCents(originalEarningAmount(candidate.result, 'UNPAID_LEAVE')) -
        toCents(prior.amount) +
        correction;
      if (deducted < 0n || (correction > 0n && candidate.categoryId == null))
        continue;
      await manager.query('SAVEPOINT attendance_deduction_replay');
      try {
        const origin =
          candidate.source === 'LEAVE' ? candidate.requestId : candidate.date;
        await this.reconcileWithManager(
          manager,
          actor,
          company,
          {
            employee_id: candidate.employeeId,
            source_period_id: candidate.periodId,
            start_period_id: target.id,
            source_module: candidate.source,
            source_reference: `HR:${candidate.source}:${origin}:DEDUCTION:${candidate.date}`,
            earning_code: 'UNPAID_LEAVE',
            component_code: 'ATTENDANCE_REFUND',
            corrected: fromCents(deducted),
            reason: `Replay of unpaid time on ${candidate.date} after approved source change ${candidate.requestId}.`,
            recovery_category_id: candidate.categoryId ?? undefined,
          },
          {
            requestId: candidate.requestId,
            runId: candidate.runId,
            status: candidate.source === 'LEAVE' ? 'cancelled' : 'approved',
            date: candidate.date,
          },
        );
      } catch (error) {
        await manager.query(
          'ROLLBACK TO SAVEPOINT attendance_deduction_replay',
        );
        if (
          !(
            error instanceof BadRequestException ||
            error instanceof ConflictException ||
            error instanceof ForbiddenException ||
            error instanceof NotFoundException
          )
        )
          throw error;
      }
      await manager.query('RELEASE SAVEPOINT attendance_deduction_replay');
    }
  }

  async prepareClosedOvertimeCorrections(
    manager: EntityManager,
    actor: AuthenticatedUser,
    target: PayrollPeriod,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const policy = await this.policy(manager, company, target.paymentDate);
    if (!policy?.automatic_salary || !policy.component_treatments?.length)
      return;
    const scope = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-prepare']),
    );
    const candidates = await manager.query<
      {
        id: number;
        employee: number;
        period: number;
        run: number;
        day: string;
        minutes: number;
        result: PayrollRunResult;
      }[]
    >(
      `
      SELECT o.id,o.employee_id AS employee,p.id AS period,r.id AS run,o.work_date::text AS day,
        o.requested_minutes AS minutes,payroll.result
      FROM payroll_overtime_requests o
      JOIN payroll_periods p ON (p.company_id,p.id)=(o.company_id,o.historical_period_id)
      JOIN payroll_runs r ON (r.company_id,r.period_id)=(p.company_id,p.id) AND r.status='LOCKED'
      JOIN attendance_payroll_inputs i ON (i.payroll_period_id,i.employee_id,i.attendance_date)=(p.id,o.employee_id,o.work_date)
      JOIN attendance_periods a ON a.company_id=p.company_id AND a.id=i.attendance_period_id AND a.status='LOCKED'
      JOIN attendance_period_snapshots s ON (s.period_id,s.employee_id,s.attendance_date,s.version)
        =(a.id,i.employee_id,i.attendance_date,a.snapshot_version)
      CROSS JOIN LATERAL jsonb_array_elements(r.results) payroll(result)
      WHERE o.company_id=$1 AND p.calendar_id=$2 AND p.status='CLOSED' AND p.end_date<$3
        AND o.status='APPROVED' AND o.pay_kind='ORDINARY' AND COALESCE(o.approved_night_minutes,0)=0
        AND payroll.result->>'employeeId'=o.employee_id::text
        AND ($4::int[] IS NULL OR o.employee_id=ANY($4::int[]))
        AND COALESCE((s.result #>> '{payroll_metrics,holiday_work_minutes}')::int,-1)=0
        AND COALESCE((s.result #>> '{payroll_metrics,rest_day_work_minutes}')::int,-1)=0
        AND COALESCE((s.result #>> '{payroll_metrics,night_work_minutes}')::int,-1)=0
        AND EXISTS (SELECT 1 FROM employee_payroll_enrollments e
          WHERE (e.company_id,e.calendar_id,e.employee_id)=(p.company_id,p.calendar_id,o.employee_id)
            AND e.status='ACTIVE' AND e.effective_from<=$5 AND (e.effective_to IS NULL OR e.effective_to>=$3))
        AND NOT EXISTS (SELECT 1 FROM payroll_earning_source_corrections c
          WHERE (c.company_id,c.overtime_request_id)=(o.company_id,o.id))
      ORDER BY p.end_date,o.work_date,o.id LIMIT 100`,
      [company, target.calendarId, target.startDate, scope, target.endDate],
    );
    if (!candidates.length) return;
    const overtimePolicy = await loadPayrollPolicyTimeline(
      manager,
      company,
      ['OVERTIME'],
      target.endDate,
    );
    for (const candidate of candidates) {
      if (
        payrollPolicyOn(overtimePolicy, 'OVERTIME', candidate.day)
          ?.treatment === 'NOT_PAID'
      )
        continue;
      const effective = candidate.result.structureVersions?.find(
        ({ from, to }) => from <= candidate.day && to >= candidate.day,
      );
      if (!effective) continue;
      const structure = await this.structures.resolve(
        company,
        effective.code,
        candidate.day,
        manager,
      );
      if (structure?.structure.id !== effective.structureId) continue;
      const overtime = structure.lines.filter(
        ({ component }) =>
          earningAttendanceMetric(component) === 'approved_overtime_minutes',
      );
      if (overtime.length > 1) continue;
      const [line] = overtime;
      const component =
        line?.component ??
        (await findSalaryComponentOn(
          manager,
          { companyId: company, code: 'OVERTIME' },
          candidate.day,
        ));
      if (!component) continue;
      const componentCode = policy.component_treatments.find(
        ({ earning_code }) => earning_code === component.code,
      )?.component_code;
      if (
        !componentCode ||
        (line?.calculationMethod ?? component.calculationMethod) !==
          SalaryComponentCalculationEnum.HOURLY_FORMULA ||
        (line &&
          line.applicability !== StructureLineApplicabilityEnum.ALWAYS) ||
        component.status !== PayrollRecordStatusEnum.ACTIVE ||
        !component.includeInGross ||
        toCents(originalEarningAmount(candidate.result, component.code)) !== 0n
      )
        continue;
      const salary = await manager
        .getRepository(EmployeeCompensationVersion)
        .findOneBy({
          id: effective.compensationVersionId,
          companyId: company,
          employeeId: candidate.employee,
        });
      const multiplier = Number(component.calculationConfig?.hourly_multiplier);
      const divisor = Number(
        component.calculationConfig?.monthly_hours_divisor,
      );
      if (
        !salary ||
        salary.componentOverrides?.[component.code] ||
        salary.currency !== candidate.result.currency ||
        !Number.isFinite(multiplier) ||
        multiplier <= 0 ||
        !Number.isFinite(divisor) ||
        divisor <= 0
      )
        continue;
      const [prior] = await manager.query<{ exists: boolean }[]>(
        `
        SELECT EXISTS (SELECT 1 FROM payroll_arrears
          WHERE (company_id,employee_id,source_period_id,earning_code)=($1,$2,$3,$4)
            AND status NOT IN ('REJECTED','CANCELLED')) AS exists`,
        [company, candidate.employee, candidate.period, component.code],
      );
      if (prior.exists) continue;
      const amount = Money.format(
        new Decimal(salary.baseSalary)
          .times(multiplier)
          .times(candidate.minutes)
          .div(divisor)
          .div(60),
        candidate.result.proration?.historicalBasis?.rounding,
      );
      if (toCents(amount) <= 0n) continue;
      await manager.query('SAVEPOINT historical_overtime_replay');
      try {
        await this.reconcileWithManager(
          manager,
          actor,
          company,
          {
            employee_id: candidate.employee,
            source_period_id: candidate.period,
            start_period_id: target.id,
            source_module: 'OVERTIME',
            source_reference: `HR:OVERTIME:${candidate.id}:CERTIFIED`,
            earning_code: component.code,
            component_code: componentCode,
            corrected: amount,
            earned_on: candidate.day,
            overtime_request_id: candidate.id,
            reason: `Approved historical overtime request ${candidate.id} compared with the locked payroll and attendance.`,
          },
          {
            requestId: candidate.id,
            runId: candidate.run,
            status: 'approved',
            date: candidate.day,
            overtime: {
              minutes: candidate.minutes,
              salaryId: salary.id,
              multiplier,
              divisor,
            },
          },
        );
      } catch (error) {
        await manager.query('ROLLBACK TO SAVEPOINT historical_overtime_replay');
        if (
          !(
            error instanceof BadRequestException ||
            error instanceof ConflictException ||
            error instanceof NotFoundException
          )
        )
          throw error;
      }
      await manager.query('RELEASE SAVEPOINT historical_overtime_replay');
    }
  }

  private async reconcileWithManager(
    manager: EntityManager,
    actor: AuthenticatedUser,
    company: number,
    dto: Omit<ReconcileEarningSourceDto, 'evidence_id'> & {
      evidence_id?: number;
      overtime_request_id?: number;
    },
    certifiedSource?: {
      requestId: number;
      runId: number;
      status: 'cancelled' | 'approved';
      date?: string;
      overtime?: {
        minutes: number;
        salaryId: number;
        multiplier: number;
        divisor: number;
      };
    },
  ) {
    const reference = dto.source_reference.trim().toUpperCase();
    const sourceKey = [
      company,
      dto.employee_id,
      dto.source_period_id,
      dto.source_module,
      reference,
      dto.earning_code,
    ];
    const [existing] = await manager.query<
      {
        id: number;
        target_period_id: number;
        corrected_amount: string;
        earned_on: string | null;
        evidence_id: number;
        arrears_component_code: string;
        recovery_category_id: number | null;
        arrears_id: number | null;
        recovery_id: number | null;
      }[]
    >(
      `SELECT *, earned_on::text AS earned_on FROM payroll_earning_source_corrections WHERE company_id=$1 AND employee_id=$2 AND source_period_id=$3
        AND source_module=$4 AND source_reference=$5 AND earning_code=$6`,
      sourceKey,
    );
    if (existing) {
      if (
        existing.target_period_id !== dto.start_period_id ||
        existing.earned_on !== (dto.earned_on ?? null) ||
        toCents(existing.corrected_amount) !== toCents(dto.corrected) ||
        existing.evidence_id !== (dto.evidence_id ?? null) ||
        existing.arrears_component_code !== dto.component_code ||
        existing.recovery_category_id !== (dto.recovery_category_id ?? null)
      ) {
        throw new ConflictException(
          'This approved source reference has already been processed with different details.',
        );
      }
      return {
        id: existing.id,
        arrears_id: existing.arrears_id,
        recovery_id: existing.recovery_id,
      };
    }
    const target = await this.startPeriod(
      manager,
      company,
      dto.start_period_id,
    );
    const source = await this.source(
      manager,
      target,
      dto.source_period_id,
      dto.employee_id,
    );
    if (
      dto.earned_on &&
      (dto.earned_on < source.period.startDate ||
        dto.earned_on > source.period.endDate)
    )
      throw new BadRequestException(
        'Choose an earning date within the original payroll period.',
      );
    const component = await findSalaryComponentOn(
      manager,
      { companyId: company, code: dto.earning_code },
      dto.earned_on ?? source.period.startDate,
    );
    const deduction =
      dto.earning_code === 'UNPAID_LEAVE' &&
      ['ATTENDANCE', 'LEAVE'].includes(dto.source_module);
    if (
      !component ||
      (deduction
        ? component.category !== SalaryComponentCategoryEnum.DEDUCTION ||
          dto.component_code !== 'ATTENDANCE_REFUND'
        : component.category !== SalaryComponentCategoryEnum.EARNING ||
          !component.includeInGross ||
          component.reportGroup === 'ARREARS')
    ) {
      throw new BadRequestException(
        'Select the original cash earning or unpaid-time deduction that the approved evidence replaces.',
      );
    }
    if (!certifiedSource) {
      if (!dto.evidence_id)
        throw new BadRequestException(
          'Select verified evidence for the historical correction.',
        );
      await this.evidence(
        manager,
        company,
        dto.employee_id,
        dto.evidence_id,
        true,
      );
    }
    const [prior] = await manager.query<
      { reserved: string; unpaid: string; recovery_exists: boolean }[]
    >(
      `SELECT COALESCE(SUM(a.amount),0)::text AS reserved,
                COALESCE(SUM(a.amount - COALESCE(p.paid,0)),0)::text AS unpaid,
                EXISTS (SELECT 1 FROM payroll_employee_deductions d WHERE d.company_id=$1 AND d.employee_id=$2
                  AND d.source_period_id=$3 AND d.source_earning_code=$4 AND d.status NOT IN ('REJECTED','CANCELLED')) AS recovery_exists
         FROM payroll_arrears a LEFT JOIN LATERAL (
           SELECT SUM(x.amount) AS paid FROM payroll_arrears_allocation_status x
           WHERE x.company_id=a.company_id AND x.arrears_id=a.id AND x.paid
         ) p ON true
         WHERE a.company_id=$1 AND a.employee_id=$2 AND a.source_period_id=$3 AND a.earning_code=$4
           AND a.status NOT IN ('REJECTED','CANCELLED')`,
      [company, dto.employee_id, dto.source_period_id, dto.earning_code],
    );
    if (prior.recovery_exists)
      throw new ConflictException(
        'Reconcile the existing recovery for this historical earning first.',
      );
    const original = toCents(
      originalEarningAmount(source.result, dto.earning_code),
    );
    const previous = fromCents(
      original + (deduction ? -1n : 1n) * toCents(prior.reserved),
    );
    const difference =
      (toCents(dto.corrected) - toCents(previous)) * (deduction ? -1n : 1n);
    let arrearsId: number | null = null;
    let recoveryId: number | null = null;
    if (difference > 0n) {
      if (deduction && !source.paid)
        throw new ConflictException(
          'Reconcile the original payroll payment before refunding its deduction.',
        );
      const policy = await this.policy(manager, company, target.paymentDate);
      if (!policy)
        throw new ConflictException(
          'Approve statutory treatment for the corrected earning.',
        );
      this.assertTreatment(policy, dto.earning_code, dto.component_code);
      await this.component(
        manager,
        company,
        dto.component_code,
        target.startDate,
      );
      const arrears = await this.insert(
        manager,
        actor,
        company,
        dto,
        source,
        true,
      );
      if (!arrears)
        throw new ConflictException(
          'This historical earning already has an adjustment.',
        );
      arrearsId = arrears.id;
    } else if (difference < 0n) {
      if (!source.paid || toCents(prior.unpaid) !== 0n)
        throw new ConflictException(
          'Reconcile the original payment and open arrears before proposing a recovery.',
        );
      if (!dto.recovery_category_id)
        throw new BadRequestException(
          'Select the approved overpayment recovery category.',
        );
      recoveryId = await this.deductions.proposeSalaryOverpayment(
        manager,
        actor,
        target,
        dto.source_period_id,
        dto.employee_id,
        dto.recovery_category_id,
        fromCents(-difference),
        source.result.currency,
        {
          code: dto.earning_code,
          reference: `SOURCE-${source.period.id}-${dto.earning_code}`,
        },
      );
      if (recoveryId == null)
        throw new ConflictException(
          'Reconcile the existing recovery proposal for this historical earning first.',
        );
    }
    const [record] = await manager.query<
      { id: number; arrears_id: number | null; recovery_id: number | null }[]
    >(
      `INSERT INTO payroll_earning_source_corrections (company_id, employee_id, source_period_id, source_module, source_reference, earning_code,
          target_period_id, corrected_amount, evidence_id, arrears_component_code, recovery_category_id, previous_amount, arrears_id, recovery_id, prepared_by, certified_source, earned_on, overtime_request_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id, arrears_id, recovery_id`,
      [
        ...sourceKey,
        target.id,
        dto.corrected,
        dto.evidence_id ?? null,
        dto.component_code,
        dto.recovery_category_id ?? null,
        previous,
        arrearsId,
        recoveryId,
        this.access.ensureActorMembershipId(actor),
        certifiedSource ?? null,
        dto.earned_on ?? null,
        dto.overtime_request_id ?? null,
      ],
    );
    await this.audit.log(
      {
        actor,
        companyId: company,
        action: 'payroll.earning_source.reconciled',
        entityType: 'PAYROLL_EARNING_SOURCE',
        entityId: record.id,
        summary: {
          reference,
          sourcePeriodId: source.period.id,
          earnedOn: dto.earned_on ?? null,
          arrearsId,
          recoveryId,
        },
      },
      manager,
    );
    return record;
  }

  async generate(actor: AuthenticatedUser, dto: GenerateSalaryArrearsDto) {
    return this.db.transaction((manager) =>
      this.generateWithManager(manager, actor, dto),
    );
  }

  async generateWithManager(
    manager: EntityManager,
    actor: AuthenticatedUser,
    dto: GenerateSalaryArrearsDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    await lockPayrollLifecycle(manager, company);
    const salary = await manager
      .getRepository(EmployeeCompensationVersion)
      .findOneBy({
        companyId: company,
        id: dto.compensation_id,
        status: In([
          CompensationStatus.ACTIVE,
          CompensationStatus.SUPERSEDED,
          CompensationStatus.SCHEDULED,
        ]),
      });
    if (!salary?.approvedByCompanyUserId)
      throw new NotFoundException('Approved compensation not found.');
    await this.employee(
      actor,
      company,
      salary.employeeId,
      'payroll:arrears-generate',
    );
    const period = await this.startPeriod(
      manager,
      company,
      dto.start_period_id,
    );
    const policy = await this.policy(manager, company, period.paymentDate);
    if (
      !policy ||
      (!policy.automatic_salary &&
        !(policy.automatic_recovery && dto.recovery_category_id))
    )
      throw new ConflictException(
        'Salary adjustment generation is disabled for this payroll date.',
      );
    if (dto.recovery_category_id) {
      if (!policy.automatic_recovery)
        throw new ConflictException(
          'Recovery detection is disabled for this payroll date.',
        );
      await this.employee(
        actor,
        company,
        salary.employeeId,
        'payroll:deductions-prepare',
      );
    }
    if (policy.automatic_salary) {
      this.assertTreatment(policy, 'BASIC', dto.component_code);
      await this.component(
        manager,
        company,
        dto.component_code,
        period.startDate,
      );
    }
    const candidates = await manager.query<{ id: number }[]>(
      `
        SELECT p.id FROM payroll_periods p
        JOIN payroll_runs r ON (r.company_id,r.period_id) = (p.company_id,p.id)
        WHERE p.company_id = $1 AND p.calendar_id = $2 AND p.status = 'CLOSED'
          AND r.status = 'LOCKED' AND p.end_date < $3 AND p.end_date >= $4
          AND ($5::date IS NULL OR p.start_date <= $5)
          AND r.results @> jsonb_build_array(jsonb_build_object('employeeId', $6::int))
        ORDER BY p.start_date
      `,
      [
        company,
        period.calendarId,
        period.startDate,
        salary.effectiveFrom,
        salary.effectiveTo,
        salary.employeeId,
      ],
    );
    const created: Arrears[] = [];
    const recoveryProposals: number[] = [];
    const requiresReview: number[] = [];
    const movement = salary.movementId
      ? await manager.getRepository(EmployeeMovement).findOneBy({
          id: salary.movementId,
          companyId: company,
          employeeId: salary.employeeId,
        })
      : null;
    const sourceType = movement?.movementType;
    const sourceModule =
      sourceType === EmployeeMovementTypeEnum.PROMOTION ||
      sourceType === EmployeeMovementTypeEnum.DEMOTION
        ? sourceType
        : sourceType === EmployeeMovementTypeEnum.BRANCH_TRANSFER ||
            sourceType === EmployeeMovementTypeEnum.DEPARTMENT_TRANSFER
          ? 'TRANSFER'
          : 'SALARY';
    for (const candidate of candidates) {
      const source = await this.source(
        manager,
        period,
        candidate.id,
        salary.employeeId,
      );
      const comparison = correctedBasicEntitlement(source.result, salary);
      if (!comparison) {
        requiresReview.push(candidate.id);
        continue;
      }
      const { corrected, split } = comparison;
      const overpayment =
        toCents(corrected) < toCents(source.result.basicSalary);
      const reference = `COMPENSATION-${salary.id}`;
      if (overpayment || split) {
        const [prior] = await manager.query<{ found: boolean }[]>(
          `
            SELECT EXISTS(SELECT 1 FROM payroll_arrears
              WHERE company_id = $1 AND employee_id = $2 AND source_period_id = $3
                AND earning_code = 'BASIC' AND status NOT IN ('REJECTED','CANCELLED')
                AND source_reference <> $4) AS found
          `,
          [company, salary.employeeId, candidate.id, reference],
        );
        if (prior.found) {
          requiresReview.push(candidate.id);
          continue;
        }
      }
      if (overpayment) {
        if (!dto.recovery_category_id || !source.paid) {
          requiresReview.push(candidate.id);
          continue;
        }
        const proposal = await this.deductions.proposeSalaryOverpayment(
          manager,
          actor,
          period,
          candidate.id,
          salary.employeeId,
          dto.recovery_category_id,
          fromCents(toCents(source.result.basicSalary) - toCents(corrected)),
          salary.currency,
        );
        if (proposal) recoveryProposals.push(proposal);
        continue;
      }
      if (!policy.automatic_salary) continue;
      const row = await this.insert(
        manager,
        actor,
        company,
        {
          employee_id: salary.employeeId,
          source_period_id: candidate.id,
          start_period_id: period.id,
          source_module: sourceModule,
          source_reference: reference,
          earning_code: 'BASIC',
          component_code: dto.component_code,
          corrected,
          reason: 'Approved compensation compared with finalized basic salary',
        },
        source,
        true,
      );
      if (row) created.push(row);
      if (!split && source.result.compensationVersionIds.length === 1) {
        const adjustments = await this.generateBasicLinkedAllowances(
          manager,
          actor,
          company,
          period,
          source,
          corrected,
          reference,
          policy,
          salary,
          () => {
            if (!requiresReview.includes(candidate.id))
              requiresReview.push(candidate.id);
          },
        );
        created.push(...adjustments);
      }
    }
    return {
      created,
      recovery_proposals: recoveryProposals,
      requires_review: requiresReview,
    };
  }

  private async generateBasicLinkedAllowances(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    target: PayrollPeriod,
    source: Awaited<ReturnType<PayrollArrearsService['source']>>,
    basic: string,
    reference: string,
    policy: Policy,
    salary: EmployeeCompensationVersion,
    needsReview: () => void,
  ) {
    const treatments = new Map(
      (policy.component_treatments ?? []).map(
        ({ earning_code, component_code }) => [earning_code, component_code],
      ),
    );
    if (!treatments.size) return [];
    const original = await manager
      .getRepository(EmployeeCompensationVersion)
      .findOneBy({
        companyId,
        employeeId: source.result.employeeId,
        id: source.result.compensationVersionIds[0],
      });
    if (!original?.salaryStructureCode) return [];
    const resolved = await this.structures.resolve(
      companyId,
      original.salaryStructureCode,
      source.result.proration?.payableTo ?? source.period.endDate,
      manager,
      source.period.startDate,
    );
    const snapshot = source.result.proration;
    const wholeMonth =
      snapshot &&
      !snapshot.frequency &&
      snapshot.payableFrom === source.period.startDate &&
      snapshot.payableTo === source.period.endDate;
    if (
      salary.salaryStructureCode &&
      salary.salaryStructureCode !== original.salaryStructureCode
    ) {
      if (!wholeMonth) {
        needsReview();
        return [];
      }
      const replacement = await this.structures.resolve(
        companyId,
        salary.salaryStructureCode,
        source.period.endDate,
        manager,
        source.period.startDate,
      );
      if (!resolved || !replacement) {
        needsReview();
        return [];
      }
      const originalStructure = source.result.structureVersions?.find(
        ({ from, to }) =>
          from <= source.period.startDate && to >= source.period.endDate,
      );
      if (originalStructure?.structureId !== resolved.structure.id) {
        needsReview();
        return [];
      }
      const adjustments: Arrears[] = [];
      for (const [code, componentCode] of treatments) {
        if (code === 'BASIC') continue;
        const before = resolved.lines.find(
          ({ component }) => component.code === code,
        );
        const after = replacement.lines.find(
          ({ component }) => component.code === code,
        );
        if (!before && !after) continue;
        const locked = originalEarningAmount(source.result, code);
        const expected = fixedStructureAllowance(before, original, code);
        const corrected = fixedStructureAllowance(after, salary, code);
        if (
          expected == null ||
          corrected == null ||
          toCents(expected) !== toCents(locked) ||
          toCents(corrected) < toCents(locked)
        ) {
          needsReview();
          continue;
        }
        if (toCents(corrected) === toCents(locked)) continue;
        await this.component(
          manager,
          companyId,
          componentCode,
          target.startDate,
        );
        const row = await this.insert(
          manager,
          actor,
          companyId,
          {
            employee_id: source.result.employeeId,
            source_period_id: source.period.id,
            start_period_id: target.id,
            source_module: 'ALLOWANCE',
            source_reference: reference,
            earning_code: code,
            component_code: componentCode,
            corrected,
            reason:
              'Approved salary structure compared with its locked fixed allowance.',
          },
          source,
          true,
        );
        if (row) adjustments.push(row);
      }
      return adjustments;
    }
    if (toCents(basic) === toCents(source.result.basicSalary)) return [];
    const adjustments: Arrears[] = [];
    for (const line of resolved?.lines ?? []) {
      const { component } = line;
      const override = original.componentOverrides?.[component.code];
      const componentCode = treatments.get(component.code);
      if (!componentCode || !component.includeInGross || override?.excluded)
        continue;
      const locked = source.result.lines.filter(
        ({ code }) => code === component.code,
      );
      if (locked.length !== 1) continue;
      const rate =
        override?.rate ?? line.percentage ?? component.defaultPercentage;
      const metric = earningAttendanceMetric(component);
      let corrected: string;
      if (
        component.prorate &&
        rate &&
        line.calculationMethod === SalaryComponentCalculationEnum.PERCENTAGE &&
        (line.calculationBase ?? component.calculationBase) ===
          SalaryComponentBaseEnum.BASIC
      ) {
        if (
          Money.toCents(locked[0].amount) !==
          Money.toCents(Money.multiplyPercent(source.result.basicSalary, rate))
        )
          continue;
        corrected = Money.multiplyPercent(basic, rate);
      } else if (
        metric &&
        metric !== 'qualifying_shift_work' &&
        line.calculationMethod ===
          SalaryComponentCalculationEnum.HOURLY_FORMULA &&
        source.result.proration
      ) {
        const { payableFrom, payableTo, monthlyBasicSalary } =
          source.result.proration;
        if (
          payableFrom !== source.period.startDate ||
          payableTo !== source.period.endDate ||
          Money.toCents(monthlyBasicSalary) !==
            Money.toCents(source.result.basicSalary)
        )
          continue;
        const {
          hourly_multiplier: multiplier,
          monthly_hours_divisor: divisor,
        } = component.calculationConfig ?? {};
        if (
          !multiplier ||
          !divisor ||
          Number(multiplier) <= 0 ||
          Number(divisor) <= 0
        )
          continue;
        const [{ minutes }] = await manager.query<{ minutes: string }[]>(
          `SELECT COALESCE(SUM(COALESCE((i.reference_data->'payroll_metrics'->>$4)::integer,
                    CASE WHEN $4='approved_overtime_minutes' THEN (i.reference_data->>'approved_overtime_minutes')::integer END)), 0)::text AS minutes
           FROM attendance_payroll_inputs i JOIN attendance_periods p ON p.id=i.attendance_period_id
           WHERE p.company_id=$1 AND p.status='LOCKED' AND i.payroll_period_id=$2 AND i.employee_id=$3`,
          [companyId, source.period.id, source.result.employeeId, metric],
        );
        const factor = new Decimal(minutes)
          .times(multiplier)
          .div(divisor)
          .div(60);
        if (
          Money.toCents(locked[0].amount) !==
          Money.toCents(
            factor.times(monthlyBasicSalary).toFixed(2, Decimal.ROUND_HALF_UP),
          )
        )
          continue;
        corrected = factor.times(basic).toFixed(2, Decimal.ROUND_HALF_UP);
      } else continue;
      await this.component(manager, companyId, componentCode, target.startDate);
      const row = await this.insert(
        manager,
        actor,
        companyId,
        {
          employee_id: source.result.employeeId,
          source_period_id: source.period.id,
          start_period_id: target.id,
          source_module:
            metric === 'approved_overtime_minutes'
              ? 'OVERTIME'
              : metric
                ? 'ATTENDANCE'
                : 'ALLOWANCE',
          source_reference: reference,
          earning_code: component.code,
          component_code: componentCode,
          corrected,
          reason:
            'Approved basic salary change applied to the earning evidence from the closed payroll period',
        },
        source,
        true,
      );
      if (row) adjustments.push(row);
    }
    return adjustments;
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    dto: PayrollArrearsDecisionDto,
  ) {
    const review = dto.action === 'APPROVE' || dto.action === 'REJECT';
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const [row] = await manager.query<Arrears[]>(
        'SELECT * FROM payroll_arrears WHERE company_id = $1 AND id = $2 FOR UPDATE',
        [company, id],
      );
      if (!row) throw new NotFoundException('Arrears record not found.');
      const employee = await this.employee(
        actor,
        company,
        row.employee_id,
        review ? 'payroll:arrears-approve' : 'payroll:arrears-prepare',
      );
      if (review === (row.prepared_by === member))
        throw new ForbiddenException(
          'Preparation and approval require different payroll members.',
        );
      const states = {
        SUBMIT: 'SUBMITTED',
        APPROVE: 'APPROVED',
        REJECT: 'REJECTED',
        CANCEL: 'CANCELLED',
      };
      const eligible = review
        ? row.status === 'SUBMITTED'
        : row.status === 'DRAFT' ||
          (dto.action === 'CANCEL' && row.status === 'SUBMITTED');
      if (row.version !== dto.expected_version || !eligible)
        throw new ConflictException(
          'This arrears record changed or is no longer eligible.',
        );
      if (dto.action === 'APPROVE') {
        const period = await this.startPeriod(
          manager,
          company,
          row.start_period_id,
        );
        const policy = await this.policy(manager, company, period.paymentDate);
        if (!policy)
          throw new ConflictException(
            'Configure statutory treatment for arrears before approval.',
          );
        this.assertTreatment(policy, row.earning_code, row.component_code);
        await this.component(
          manager,
          company,
          row.component_code,
          period.startDate,
        );
        if (row.evidence_id)
          await this.evidence(
            manager,
            company,
            row.employee_id,
            row.evidence_id,
            true,
          );
      }
      const approval = review
        ? await decideAdjustmentApproval(
            manager,
            company,
            row.approval_levels,
            member,
            dto.action === 'APPROVE' ? 'APPROVE' : 'REJECT',
            dto.reason.trim(),
          )
        : null;
      const levels =
        dto.action === 'SUBMIT'
          ? await snapshotAdjustmentApproval(
              manager,
              company,
              PayrollApprovalWorkflowTypeEnum.ARREARS,
              member,
              employee.company_user_id,
            )
          : (approval?.levels ?? row.approval_levels);
      const status =
        dto.action === 'APPROVE' && approval?.final === false
          ? 'SUBMITTED'
          : states[dto.action];
      const [updated] = await manager.query<Arrears[]>(
        `
        WITH updated AS (
          UPDATE payroll_arrears SET status = $3, version = version + 1, decided_by = $4, approval_levels = $5::jsonb
          WHERE company_id = $1 AND id = $2 RETURNING *
        ) SELECT * FROM updated
      `,
        [
          company,
          id,
          status,
          review && status !== 'SUBMITTED' ? member : null,
          JSON.stringify(levels),
        ],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'PAYROLL_ARREARS',
          entityId: id,
          action: `payroll.arrears.${dto.action.toLowerCase()}`,
          summary: {
            reason: dto.reason.trim(),
            stage: approval?.stage,
            status,
          },
        },
        manager,
      );
      if (status === 'APPROVED' && employee.company_user_id) {
        await this.notifications.createAndPush(
          {
            company_id: company,
            receiver_company_user_id: employee.company_user_id,
            sender_company_user_id: member,
            title: 'Payroll arrears approved',
            message: 'Your approved arrears are available in My Finance.',
            related_module: 'PAYROLL',
            entity_type: 'PAYROLL_ARREARS',
            entity_id: id.toString(),
            action_url: '/dashboard/me/finance/arrears',
            dedupe_key: `payroll:arrears:approved:${id}`,
            event_key: 'payroll.arrears.approved',
            channels: payrollAdjustmentChannels,
          },
          manager,
        );
      }
      return updated;
    });
  }

  async scheduleOptions(actor: AuthenticatedUser, id: number) {
    const company = this.access.ensureActorCompanyId(actor);
    const row = await this.scheduleCase(this.db.manager, actor, company, id);
    const periods = await this.schedulePeriods(this.db.manager, company, row);
    return { periods, available: row.available, version: row.version };
  }

  async reviseSchedule(
    actor: AuthenticatedUser,
    id: number,
    dto: ReviseArrearsScheduleDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    const ids = [...new Set(dto.installments.map((item) => item.period_id))];
    const amounts = dto.installments.map((item) => toCents(item.amount));
    if (
      ids.length === 0 ||
      ids.length !== amounts.length ||
      amounts.some((amount) => amount <= 0n)
    )
      throw new BadRequestException(
        'Enter one positive amount per payroll period.',
      );

    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const row = await this.scheduleCase(manager, actor, company, id);
      if (row.version !== dto.expected_version)
        throw new ConflictException(
          'The arrears schedule changed. Reload the case.',
        );
      if (
        amounts.reduce((total, amount) => total + amount, 0n) >
        toCents(row.available)
      )
        throw new BadRequestException(
          'Scheduled payments exceed the unallocated arrears balance.',
        );
      const periods = await this.schedulePeriods(manager, company, row, ids);
      if (periods.length !== ids.length)
        throw new BadRequestException(
          'Choose available periods on the original settlement calendar.',
        );

      const [revision] = await manager.query<{ id: number }[]>(
        `INSERT INTO payroll_arrears_schedules (company_id,arrears_id,authorized_by,reason)
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [company, id, member, dto.reason.trim()],
      );
      await manager.query(
        `INSERT INTO payroll_arrears_schedule_items (company_id,schedule_id,period_id,amount)
         SELECT $1,$2,item.period_id,item.amount
         FROM jsonb_to_recordset($3::jsonb) AS item(period_id integer, amount numeric)`,
        [company, revision.id, JSON.stringify(dto.installments)],
      );
      await manager.query(
        'UPDATE payroll_arrears SET version = version + 1 WHERE company_id = $1 AND id = $2',
        [company, id],
      );
      await this.audit.log(
        {
          actor,
          entityType: 'PAYROLL_ARREARS',
          entityId: id,
          action: 'payroll.arrears.rescheduled',
          summary: {
            scheduleId: revision.id,
            reason: dto.reason.trim(),
            installments: dto.installments,
          },
        },
        manager,
      );
      return { id: revision.id, version: row.version + 1 };
    });
  }

  private async scheduleCase(
    manager: EntityManager,
    actor: AuthenticatedUser,
    company: number,
    id: number,
  ) {
    const [row] = await manager.query<(Arrears & { available: string })[]>(
      `SELECT a.*, (a.amount - COALESCE((SELECT SUM(amount)
         FROM payroll_arrears_allocation_status t WHERE (t.company_id,t.arrears_id) = (a.company_id,a.id)),0))::text AS available
       FROM payroll_arrears a WHERE (a.company_id,a.id) = ($1,$2)`,
      [company, id],
    );
    if (!row) throw new NotFoundException('Arrears record not found.');
    await this.employee(
      actor,
      company,
      row.employee_id,
      'payroll:arrears-approve',
    );
    if (row.prepared_by === this.access.ensureActorMembershipId(actor))
      throw new ForbiddenException(
        'A different payroll member must authorize the schedule.',
      );
    if (row.status !== 'APPROVED' || toCents(row.available) <= 0n)
      throw new ConflictException(
        'Only approved arrears with an unallocated balance can be scheduled.',
      );
    return row;
  }

  private schedulePeriods(
    manager: EntityManager,
    company: number,
    row: Arrears,
    ids?: number[],
  ) {
    return manager.query<{ id: number; label: string }[]>(
      `SELECT p.id, p.name AS label FROM payroll_periods p
       JOIN payroll_periods first_period
         ON (first_period.company_id, first_period.calendar_id) = (p.company_id,p.calendar_id)
         AND first_period.id = $2
       WHERE p.company_id = $1 AND p.sequence >= first_period.sequence
         AND p.status = ANY($3::text[]) AND ($4::int[] IS NULL OR p.id = ANY($4))
         AND NOT EXISTS (SELECT 1 FROM payroll_runs run
           WHERE (run.company_id,run.period_id) = (p.company_id,p.id)
             AND run.status IN ('APPROVED','LOCKED'))
       ORDER BY p.sequence LIMIT 120`,
      [company, row.start_period_id, schedulingStates, ids ?? null],
    );
  }

  async due(
    manager: EntityManager,
    period: PayrollPeriod,
    employeeId: number,
    currency: string,
    treatmentDate = period.paymentDate,
  ) {
    const rows = await manager.query<
      (Arrears & {
        outstanding: string;
        source_period: string;
        planned: string | null;
        opening_account_id: number | null;
      })[]
    >(
      `
      SELECT a.*, original.start_date::text AS source_period,
             (a.amount - COALESCE(t.posted, 0))::text AS outstanding,
             planned.amount::text AS planned, opening.account_id AS opening_account_id
      FROM payroll_arrears a
      JOIN payroll_periods original ON (original.company_id, original.id) = (a.company_id, a.source_period_id)
      JOIN payroll_periods start ON (start.company_id, start.id) = (a.company_id, a.start_period_id)
      LEFT JOIN payroll_opening_obligation_lines opening ON (opening.company_id,opening.target_id,opening.kind)=(a.company_id,a.id,'ARREARS')
      LEFT JOIN LATERAL (
        SELECT sum(amount) AS posted FROM payroll_arrears_allocation_status
        WHERE (company_id, arrears_id) = (a.company_id,a.id)
      ) t ON true
      LEFT JOIN LATERAL (
        SELECT id FROM payroll_arrears_schedules
        WHERE (company_id,arrears_id) = (a.company_id,a.id)
        ORDER BY id DESC LIMIT 1
      ) revision ON true
      LEFT JOIN payroll_arrears_schedule_items planned
        ON (planned.company_id,planned.schedule_id,planned.period_id) = (a.company_id,revision.id,$5)
      WHERE a.company_id = $1 AND a.employee_id = $2 AND a.status = 'APPROVED'
        AND start.calendar_id = $3 AND start.sequence <= $4 AND a.amount > COALESCE(t.posted, 0)
        AND (revision.id IS NULL OR planned.period_id IS NOT NULL)
      ORDER BY original.start_date, a.id
    `,
      [
        period.companyId,
        employeeId,
        period.calendarId,
        period.sequence,
        period.id,
      ],
    );
    if (!rows.length) return [];
    if (rows.some((row) => row.currency !== currency))
      throw new ConflictException(
        'Approved arrears must use the employee’s payroll currency.',
      );
    const policy = await this.policy(manager, period.companyId, treatmentDate);
    if (!policy)
      throw new ConflictException(
        'Configure statutory treatment for scheduled arrears.',
      );
    const result: PayrollArrearsAllocation[] = [];
    for (const row of rows) {
      this.assertTreatment(policy, row.earning_code, row.component_code);
      const component = await this.component(
        manager,
        period.companyId,
        row.component_code,
        period.startDate,
      );
      const amount = Money.min(
        row.planned ?? row.installment ?? row.outstanding,
        row.outstanding,
      );
      result.push({
        arrearsId: row.id,
        policyId: policy.id,
        sourcePeriodId: row.source_period_id,
        sourcePeriod: row.source_period,
        sourceModule: row.source_module,
        reference: row.source_reference,
        componentCode: row.component_code,
        componentName: component.name,
        amount,
        outstandingAfter: fromCents(toCents(row.outstanding) - toCents(amount)),
        ...(row.opening_account_id && {
          openingAccountId: row.opening_account_id,
        }),
      });
    }
    return result;
  }

  async post(manager: EntityManager, run: PayrollRun) {
    for (const result of run.results) {
      for (const allocation of result.arrears ?? []) {
        await manager.query(
          `
          INSERT INTO payroll_arrears_allocations (company_id, arrears_id, run_id, policy_id, amount)
          VALUES ($1,$2,$3,$4,$5)
        `,
          [
            run.companyId,
            allocation.arrearsId,
            run.id,
            allocation.policyId,
            allocation.amount,
          ],
        );
      }
    }
  }

  private async insert(
    manager: EntityManager,
    actor: AuthenticatedUser,
    company: number,
    dto: Omit<CreatePayrollArrearsDto, 'evidence_id'> & {
      evidence_id?: number;
    },
    source: { result: PayrollRunResult; paid: boolean },
    generated: boolean,
  ) {
    const original = originalEarningAmount(source.result, dto.earning_code);
    const [legacy] = await manager.query<{ found: boolean }[]>(
      `
      SELECT EXISTS (SELECT 1 FROM employee_payroll_period_inputs
        WHERE company_id = $1 AND employee_id = $2 AND source_period_id = $3
          AND status IN ('DRAFT','APPROVED') AND component_code IN ('ARREARS',$4))
        OR EXISTS (SELECT 1 FROM payroll_employee_deductions
          WHERE company_id = $1 AND employee_id = $2 AND source_period_id = $3
            AND source_earning_code = $5 AND status NOT IN ('CANCELLED','REJECTED')) AS found
    `,
      [
        company,
        dto.employee_id,
        dto.source_period_id,
        dto.component_code,
        dto.earning_code,
      ],
    );
    if (legacy.found)
      throw new ConflictException(
        'Reconcile the existing payroll input or recovery before raising arrears for this period.',
      );
    const [{ total }] = await manager.query<{ total: string }[]>(
      `
      SELECT COALESCE(sum(amount), 0)::text AS total FROM payroll_arrears
      WHERE company_id = $1 AND employee_id = $2 AND source_period_id = $3
        AND earning_code = $4 AND status NOT IN ('REJECTED','CANCELLED')
    `,
      [company, dto.employee_id, dto.source_period_id, dto.earning_code],
    );
    const direction =
      dto.earning_code === 'UNPAID_LEAVE' &&
      dto.component_code === 'ATTENDANCE_REFUND'
        ? -1n
        : 1n;
    const amount =
      direction * (toCents(dto.corrected) - toCents(original)) - toCents(total);
    if (amount <= 0n) return;
    if (
      dto.installment &&
      (toCents(dto.installment) <= 0n || toCents(dto.installment) > amount)
    )
      throw new BadRequestException(
        'Enter an installment between zero and the arrears amount.',
      );
    const member = this.access.ensureActorMembershipId(actor);
    const employee = generated
      ? await manager
          .getRepository(Employee)
          .findOneBy({ company_id: company, id: dto.employee_id })
      : null;
    const levels = generated
      ? await snapshotAdjustmentApproval(
          manager,
          company,
          PayrollApprovalWorkflowTypeEnum.ARREARS,
          member,
          employee?.company_user_id ?? null,
        )
      : [];
    const [row] = await manager.query<Arrears[]>(
      `
      INSERT INTO payroll_arrears
        (company_id, employee_id, source_period_id, start_period_id, source_module, source_reference,
         earning_code, component_code, currency, original, corrected, previously_paid, previously_adjusted,
         amount, installment, reason, evidence_id, status, prepared_by, approval_levels)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb)
      ON CONFLICT (company_id, employee_id, source_period_id, source_module, source_reference, earning_code)
        DO NOTHING RETURNING *
    `,
      [
        company,
        dto.employee_id,
        dto.source_period_id,
        dto.start_period_id,
        dto.source_module,
        dto.source_reference.trim().toUpperCase(),
        dto.earning_code,
        dto.component_code,
        source.result.currency,
        original,
        dto.corrected,
        source.paid ? original : null,
        total,
        fromCents(amount),
        dto.installment ?? null,
        dto.reason.trim(),
        dto.evidence_id ?? null,
        generated ? 'SUBMITTED' : 'DRAFT',
        member,
        JSON.stringify(levels),
      ],
    );
    if (row)
      await this.audit.log(
        {
          actor,
          entityType: 'PAYROLL_ARREARS',
          entityId: row.id,
          action: generated
            ? 'payroll.arrears.generated'
            : 'payroll.arrears.created',
          summary: {
            sourcePeriod: dto.source_period_id,
            sourceReference: row.source_reference,
            amount: row.amount,
          },
        },
        manager,
      );
    return row;
  }

  private async source(
    manager: EntityManager,
    target: PayrollPeriod,
    sourceId: number,
    employeeId: number,
  ) {
    const period = await manager.getRepository(PayrollPeriod).findOneBy({
      companyId: target.companyId,
      calendarId: target.calendarId,
      id: sourceId,
      status: PayrollPeriodStatusEnum.CLOSED,
    });
    const run =
      period &&
      (await manager.getRepository(PayrollRun).findOneBy({
        companyId: target.companyId,
        periodId: period.id,
        status: 'LOCKED',
      }));
    const result = run?.results.find((item) => item.employeeId === employeeId);
    if (!period || !run || !result || period.endDate >= target.startDate)
      throw new BadRequestException(
        'Choose an earlier closed payroll period for this employee and calendar.',
      );
    const [payment] = await manager.query<{ paid: boolean }[]>(
      `
      SELECT (payment_status = 'PAID' OR (net_salary = 0 AND wage_adjustment IS NULL)) AS paid
      FROM published_payslips WHERE company_id = $1 AND employee_id = $2
        AND (id = $3 OR ($3::integer IS NULL AND reference = $4))
    `,
      [
        target.companyId,
        employeeId,
        result.publishedPayslipId ?? null,
        `RUN-${run.id}-${employeeId}`,
      ],
    );
    return {
      result,
      period,
      paid: Boolean(payment?.paid && !result.wageAdjustment?.hold),
    };
  }

  private async startPeriod(
    manager: EntityManager,
    company: number,
    id: number,
  ) {
    const period = await manager.getRepository(PayrollPeriod).findOneBy({
      companyId: company,
      id,
      status: In(schedulingStates),
    });
    if (!period)
      throw new ConflictException(
        'Choose an open or scheduled payroll period.',
      );
    return period;
  }

  private async component(
    manager: EntityManager,
    company: number,
    code: string,
    date: string,
  ) {
    const entry = await findSalaryComponentOn(
      manager,
      { companyId: company, code },
      date,
    );
    if (
      !entry ||
      entry.status !== PayrollRecordStatusEnum.ACTIVE ||
      entry.reportGroup !== 'ARREARS' ||
      entry.category !== SalaryComponentCategoryEnum.EARNING ||
      !entry.includeInGross ||
      !entry.showOnPayslip ||
      (code === 'ATTENDANCE_REFUND' &&
        (entry.includeInPaye ||
          entry.includeInPension ||
          entry.includeInSdl ||
          entry.includeInWcf ||
          entry.includeInConsolidatedSalary)) ||
      !acceptsPeriodInput(entry)
    )
      throw new BadRequestException(
        'Choose an active cash arrears component that appears on payslips.',
      );
    return entry;
  }

  private async evidence(
    manager: EntityManager,
    company: number,
    employee: number,
    id: number,
    verified: boolean,
  ) {
    const document = await manager
      .getRepository(Document)
      .findOneBy(this.deductions.usableDocument(company, employee, id));
    if (!document)
      throw new BadRequestException(
        'Add the supporting document for this employee first.',
      );
    if (verified && !document.is_verified)
      throw new ConflictException(
        `Open and verify "${document.title}" before approving these arrears.`,
      );
  }

  private async policy(manager: EntityManager, company: number, date: string) {
    const [policy] = await manager.query<Policy[]>(
      `
      SELECT p.*, COALESCE(t.rules,'[]'::jsonb) AS component_treatments
      FROM payroll_arrears_policies p JOIN payroll_settings s ON s.company_id = p.company_id
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('earning_code',earning_code,'component_code',component_code,
          'authority_reference',authority_reference)) AS rules
        FROM payroll_arrears_component_treatments t WHERE (t.company_id,t.policy_id) = (p.company_id,p.id)
      ) t ON true
      WHERE p.company_id = $1 AND p.jurisdiction = s.jurisdiction_code AND p.effective_from <= $2
      ORDER BY p.effective_from DESC LIMIT 1
    `,
      [company, date],
    );
    return policy;
  }

  private assertTreatment(policy: Policy, earning: string, component: string) {
    if (earning === 'UNPAID_LEAVE' && component === 'ATTENDANCE_REFUND') return;
    const treatments = policy.component_treatments ?? [];
    if (!treatments.length && policy.jurisdiction !== 'TZ_ZANZIBAR') return;
    if (
      treatments.find(({ earning_code }) => earning_code === earning)
        ?.component_code !== component
    )
      throw new ConflictException(
        `Configure the approved arrears component for ${earning} in the effective statutory treatment.`,
      );
  }

  private async employee(
    actor: AuthenticatedUser,
    company: number,
    id: number,
    permission: string,
  ) {
    if (!hasPermission(actor.permissions, permission))
      throw new ForbiddenException('This arrears action is not permitted.');
    const employee = await this.db
      .getRepository(Employee)
      .findOneBy({ company_id: company, id });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.access.assertCanAccessEmployee(
      narrowActorToPermissions(actor, [permission]),
      employee,
    );
    if (
      permission !== 'payroll:arrears-read' &&
      employee.company_user_id === actor.companyMembershipId
    )
      throw new ForbiddenException(
        'A different payroll member must manage your arrears.',
      );
    return employee;
  }

  private async policyScope(actor: AuthenticatedUser) {
    const company = this.access.ensureActorCompanyId(actor);
    if (
      (await this.access.getAccessibleEmployeeIds(
        narrowActorToPermissions(actor, ['payroll:config']),
      )) !== null
    )
      throw new ForbiddenException(
        'Company-wide payroll setup permission is required.',
      );
    return company;
  }
}

function fixedStructureAllowance(
  line: ResolvedSalaryStructure['lines'][number] | undefined,
  salary: EmployeeCompensationVersion,
  code: string,
) {
  if (!line) return '0.00';
  const { component } = line;
  if (
    !component.includeInGross ||
    component.category !== SalaryComponentCategoryEnum.EARNING ||
    component.frequency !== SalaryComponentFrequencyEnum.MONTHLY ||
    line.calculationMethod !== SalaryComponentCalculationEnum.FIXED_AMOUNT ||
    line.applicability !== StructureLineApplicabilityEnum.ALWAYS ||
    line.applicableEmploymentType ||
    salary.componentOverrides?.[code]
  )
    return null;
  return line.amount ?? component.defaultAmount ?? '0.00';
}

function originalEarningAmount(result: PayrollRunResult, earningCode: string) {
  if (earningCode === 'BASIC') return result.basicSalary;
  if (earningCode === 'UNPAID_LEAVE')
    return Money.add(
      ...result.lines
        .filter(
          ({ code, category }) =>
            code === earningCode && category === 'OTHER_DEDUCTION',
        )
        .map(({ amount }) => amount),
    );
  return Money.add(
    ...result.lines
      .filter(
        ({ code, category }) =>
          code === earningCode &&
          [
            'ALLOWANCE',
            'BONUS',
            'OVERTIME',
            'OTHER_EARNING',
            'ADJUSTMENT',
          ].includes(category),
      )
      .map(({ amount }) => amount),
  );
}

export function correctedBasicEntitlement(
  result: PayrollRunResult,
  salary: Pick<
    EmployeeCompensationVersion,
    'currency' | 'baseSalary' | 'effectiveFrom' | 'effectiveTo'
  >,
) {
  const snapshot = result.proration;
  if (!snapshot || result.currency !== salary.currency) return null;
  const coversPayable =
    salary.effectiveFrom <= snapshot.payableFrom &&
    (!salary.effectiveTo || salary.effectiveTo >= snapshot.payableTo);
  const submonthly =
    snapshot.frequency === PayrollFrequencyEnum.WEEKLY ||
    snapshot.frequency === PayrollFrequencyEnum.FORTNIGHTLY;
  const fullMonth =
    !submonthly &&
    snapshot.payableFrom === snapshot.periodStart &&
    snapshot.payableTo === snapshot.periodEnd;
  const divisor = fullMonth
    ? snapshot.eligibleDays
    : Math.max(snapshot.divisor, snapshot.eligibleDays);
  if (snapshot.historicalBasis) {
    const {
      workingDates,
      salary: segments,
      rounding,
    } = snapshot.historicalBasis;
    const dates =
      workingDates ??
      buildDateOnlyRange(snapshot.payableFrom, snapshot.payableTo);
    const accrue = (splits: typeof segments) => {
      if (submonthly)
        return Money.add(
          ...splits.map(({ monthly, from, to }) =>
            monthlySalaryShare(monthly, from, to, rounding),
          ),
        );
      const cents = splits.reduce(
        (total, { monthly, from, to }) =>
          total +
          toCents(monthly) *
            BigInt(dates.filter((date) => date >= from && date <= to).length),
        0n,
      );
      return Money.multiplyRatio(fromCents(cents), 1, divisor);
    };
    if (
      dates.length !== snapshot.eligibleDays ||
      toCents(accrue(segments)) !== toCents(result.basicSalary)
    )
      return null;
    const corrected = segments.flatMap((segment) => {
      const from =
        segment.from > salary.effectiveFrom
          ? segment.from
          : salary.effectiveFrom;
      const to =
        salary.effectiveTo && salary.effectiveTo < segment.to
          ? salary.effectiveTo
          : segment.to;
      if (from > to) return [segment];
      return [
        ...(segment.from < from
          ? [{ ...segment, to: addDaysToDateOnly(from, -1) }]
          : []),
        { from, to, monthly: salary.baseSalary },
        ...(segment.to > to
          ? [{ ...segment, from: addDaysToDateOnly(to, 1) }]
          : []),
      ];
    });
    return { corrected: accrue(corrected), split: !coversPayable };
  }
  if (submonthly)
    return coversPayable &&
      result.compensationVersionIds.length === 1 &&
      toCents(
        monthlySalaryShare(
          snapshot.monthlyBasicSalary,
          snapshot.payableFrom,
          snapshot.payableTo,
        ),
      ) === toCents(result.basicSalary)
      ? {
          corrected: monthlySalaryShare(
            salary.baseSalary,
            snapshot.payableFrom,
            snapshot.payableTo,
          ),
          split: false,
        }
      : null;
  if (coversPayable)
    return {
      corrected: Money.multiplyRatio(
        salary.baseSalary,
        snapshot.eligibleDays,
        divisor,
      ),
      split: false,
    };
  if (
    snapshot.method === PayrollProrationMethodEnum.WORKING_DAYS ||
    result.compensationVersionIds.length !== 1
  )
    return null;
  const affected = buildDateOnlyRange(
    snapshot.payableFrom,
    snapshot.payableTo,
  ).filter(
    (date) =>
      date >= salary.effectiveFrom &&
      (!salary.effectiveTo || date <= salary.effectiveTo),
  ).length;
  if (affected > snapshot.eligibleDays) return null;
  const earnedCents =
    toCents(salary.baseSalary) * BigInt(affected) +
    toCents(snapshot.monthlyBasicSalary) *
      BigInt(snapshot.eligibleDays - affected);
  return {
    corrected: Money.multiplyRatio(fromCents(earnedCents), 1, divisor),
    split: true,
  };
}
