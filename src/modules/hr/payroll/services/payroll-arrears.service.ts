import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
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
import { buildDateOnlyRange } from '../../shared/hr.utils';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import type {
  CreatePayrollArrearsDto,
  GenerateSalaryArrearsDto,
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
  PayrollApprovalWorkflowTypeEnum,
  PayrollPeriodStatusEnum,
  PayrollProrationMethodEnum,
  PayrollRecordStatusEnum,
  SalaryComponentCategoryEnum,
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
    const permission = hasPermission(
      actor.permissions,
      'payroll:arrears-prepare',
    )
      ? 'payroll:arrears-prepare'
      : 'payroll:arrears-generate';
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
      this.db.getRepository(SalaryComponent).findBy({
        companyId: company,
        status: PayrollRecordStatusEnum.ACTIVE,
        reportGroup: 'ARREARS',
      }),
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
        await this.component(manager, company, component);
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
      await this.component(manager, company, dto.component_code);
      const earning = await manager
        .getRepository(SalaryComponent)
        .findOneBy({ companyId: company, code: dto.earning_code });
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
      const source = await this.source(
        manager,
        period,
        dto.source_period_id,
        dto.employee_id,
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
      await this.component(manager, company, dto.component_code);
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
    }
    return {
      created,
      recovery_proposals: recoveryProposals,
      requires_review: requiresReview,
    };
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
        await this.component(manager, company, row.component_code);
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
      })[]
    >(
      `
      SELECT a.*, original.start_date::text AS source_period,
             (a.amount - COALESCE(t.posted, 0))::text AS outstanding,
             planned.amount::text AS planned
      FROM payroll_arrears a
      JOIN payroll_periods original ON (original.company_id, original.id) = (a.company_id, a.source_period_id)
      JOIN payroll_periods start ON (start.company_id, start.id) = (a.company_id, a.start_period_id)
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
    const original =
      dto.earning_code === 'BASIC'
        ? source.result.basicSalary
        : Money.add(
            ...source.result.lines
              .filter(
                ({ code, category }) =>
                  code === dto.earning_code &&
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
    const amount = toCents(dto.corrected) - toCents(original) - toCents(total);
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
  ) {
    const entry = await manager
      .getRepository(SalaryComponent)
      .findOneBy({ companyId: company, code });
    if (
      !entry ||
      entry.status !== PayrollRecordStatusEnum.ACTIVE ||
      entry.reportGroup !== 'ARREARS' ||
      entry.category !== SalaryComponentCategoryEnum.EARNING ||
      !entry.includeInGross ||
      !entry.showOnPayslip ||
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
  const fullMonth =
    snapshot.payableFrom === snapshot.periodStart &&
    snapshot.payableTo === snapshot.periodEnd;
  const divisor = fullMonth
    ? snapshot.eligibleDays
    : Math.max(snapshot.divisor, snapshot.eligibleDays);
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
