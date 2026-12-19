import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { companyPermissionDecision } from '../../../../common/authorization/company-action-authorization';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { lockPayrollLifecycle } from '../services/payroll-change-window';
import { PayrollMoney } from '../services/payroll-money.util';
import type { TaxBandInput } from '../services/statutory-calculator';
import {
  amountFields,
  calendarDate,
  previousDay,
  reconFields,
  validateOpeningEmployee,
  validationIssue,
  type Employee,
  type EmployeeInput,
  type Input,
  type Issue,
  type PayElement,
  type Rates,
} from './opening-balance-validation';

export const obPrepare = 'payroll:ob-prepare';
export const obReview = 'payroll:ob-review';
export const obApprove = 'payroll:ob-approve';
export const obRead = [obPrepare, obReview, obApprove];

export type Batch = {
  id: number;
  company_id: number;
  reference: string;
  payroll_year: number;
  cutoff_date: string;
  go_live_on: string;
  go_live_period_id: number | null;
  currency: string;
  source: 'MANUAL' | 'IMPORT' | 'MIGRATED' | 'REVERSAL';
  status: 'DRAFT' | 'RETURNED' | 'SUBMITTED' | 'APPROVED' | 'LOCKED';
  prepared_by: number;
  submitted_at: string | null;
};

type Period = {
  id: number;
  start_date: string;
  end_date: string;
  name: string;
};
export type BatchListRow = Batch & {
  rows: number | null;
  errors: number | null;
  warnings: number | null;
  preparer_name: string;
  reversal_batch_id: number | null;
};
export type WorkspaceSettings = {
  opening_balance_v2: boolean;
  opening_period_start: string | null;
  variance_tolerance: string;
  go_live_period_id: number | null;
  waived: boolean;
};
export type RosterRow = Pick<
  Employee,
  'id' | 'employee_no' | 'first_name' | 'last_name' | 'hire_date' | 'exit_date'
> & {
  department_id: number | null;
  department_name: string | null;
  ytd_id: number | null;
  gross: string | null;
  paye: string | null;
  net_pay: string | null;
  validation_status: 'OK' | 'WARN' | 'ERROR' | null;
};
export type RosterCounts = {
  all: number;
  active: number;
  loaded: number;
  not_loaded: number;
  ok: number;
  warn: number;
  error: number;
  gross: string;
  paye: string;
  net_pay: string;
};
export type AuditChange = {
  field: string;
  old_value: unknown;
  new_value: unknown;
  reason: string;
  actor_name: string;
};
type ChildTable = 'ob_loans' | 'ob_leave';
type StatutoryVersion = {
  code: string;
  employee_rate: string | null;
  employer_rate: string | null;
  bands: TaxBandInput[];
  eligibility_rules: {
    minimum_employer_headcount?: number;
    tax_residency_codes?: string[];
    employment_tax_categories?: string[];
  } | null;
};
type RowInput = EmployeeInput & { employeeId?: number };
export type CheckedRow = ReturnType<typeof validateOpeningEmployee> & {
  input: RowInput;
  employee?: Employee;
};

const ytdColumns = [
  'pension_fund',
  'pension_member_no',
  'months_covered',
  ...amountFields,
] as const;
const loanColumns = [
  'loan_type',
  'reference_no',
  'lender',
  'original_principal',
  'start_date',
  'repaid_ytd',
  'outstanding_balance',
  'monthly_installment',
  'continue_deducting',
] as const;
const leaveColumns = [
  'leave_type_id',
  'annual_entitlement',
  'carried_forward',
  'earned_ytd',
  'taken_ytd',
] as const;
const loanAmounts = [
  'original_principal',
  'repaid_ytd',
  'outstanding_balance',
  'monthly_installment',
] as const;
const exactJson = (alias: string, fields: readonly string[]) =>
  `to_jsonb(${alias}) || jsonb_build_object(${fields.flatMap((field) => [`'${field}'`, `${alias}.${field}::text`]).join(',')})`;
const selectBatch = 'b.*, b.cutoff_date::text, b.go_live_on::text';
const activeOn = (alias: string, day: string) =>
  `${alias}.employment_status='active' AND (${alias}.hire_date IS NULL OR ${alias}.hire_date<=${day}) AND
    (${alias}.exit_date IS NULL OR ${alias}.exit_date>=${day})`;
const selectRoster = `e.id, e.employee_no, e.first_name, e.last_name, e.hire_date::text, e.exit_date::text,
  e.primary_department_id AS department_id, d.name AS department_name`;
const states = ['DRAFT', 'RETURNED', 'SUBMITTED', 'APPROVED', 'LOCKED'];

function cleanReason(value: unknown, required = true) {
  const reason = typeof value === 'string' ? value.trim() : '';
  if ((required && !reason) || reason.length > 2000)
    throw new BadRequestException('Enter a reason of up to 2,000 characters.');
  return reason;
}

export function failIssues(issues: Issue[]): never {
  throw new BadRequestException({
    message: 'Resolve the opening balance validation issues.',
    issues,
  });
}

export function validateCutoff(
  cutoff: unknown,
  goLiveOn: string,
  earlierRun: boolean,
): Issue[] {
  const issues: Issue[] = [];
  if (!calendarDate(cutoff) || cutoff !== previousDay(goLiveOn))
    issues.push(
      validationIssue(
        'ERROR',
        'Settings',
        'cutoff_date',
        'CUTOFF_DATE',
        'Cutoff must be the day before the first live payroll period.',
        'Select the correct live period or change the cutoff.',
      ),
    );
  if (earlierRun)
    issues.push(
      validationIssue(
        'ERROR',
        'Settings',
        'cutoff_date',
        'EARLIER_PAYROLL',
        'Payroll has already run on or before this cutoff.',
        'Verify that the opening data does not overlap HRMS payroll.',
      ),
    );
  return issues;
}

function arrayInput(value: unknown): Input[] {
  if (value == null) return [];
  if (
    !Array.isArray(value) ||
    value.length > 250 ||
    value.some(
      (item) => item == null || typeof item !== 'object' || Array.isArray(item),
    )
  )
    throw new BadRequestException('Supply a list of up to 250 records.');
  return value as Input[];
}

@Injectable()
export class OpeningBalanceService {
  constructor(readonly db: DataSource) {}

  scope(actor: AuthenticatedUser, permissions: string[] = obRead) {
    return companyPermissionDecision(actor, [permissions], 'company');
  }

  async batch(
    manager: EntityManager,
    company: number,
    id: number,
    lock = false,
  ) {
    const [batch] = await manager.query<Batch[]>(
      `SELECT ${selectBatch} FROM ob_batches b WHERE (b.company_id,b.id)=($1,$2)${lock ? ' FOR UPDATE OF b' : ''}`,
      [company, id],
    );
    if (!batch)
      throw new NotFoundException('Opening balance batch was not found.');
    return batch;
  }

  editable(batch: Batch) {
    if (!['DRAFT', 'RETURNED'].includes(batch.status))
      throw new ConflictException(
        'Only a draft or returned opening balance batch can be edited.',
      );
  }

  async list(actor: AuthenticatedUser, year?: number, status?: string) {
    const { companyId } = this.scope(actor);
    if (status && !states.includes(status))
      throw new BadRequestException('Invalid opening balance status.');
    const [batches, periods, [settings]] = await Promise.all([
      this.db.query<BatchListRow[]>(
        `
        SELECT ${selectBatch}, stats.rows, stats.errors, stats.warnings,
          concat_ws(' ', maker.first_name, maker.last_name) AS preparer_name,
          reversal.id AS reversal_batch_id
        FROM ob_batches b
        JOIN company_users membership ON (membership.company_id,membership.id)=(b.company_id,b.prepared_by)
        JOIN users maker ON maker.id=membership.user_id
        LEFT JOIN ob_batches reversal ON (reversal.company_id,reversal.reverses_batch_id)=(b.company_id,b.id)
          AND reversal.status='LOCKED'
        LEFT JOIN (
          SELECT batch_id,count(*)::int AS rows,
            count(*) FILTER (WHERE validation_status='ERROR')::int AS errors,
            count(*) FILTER (WHERE validation_status='WARN')::int AS warnings
          FROM ob_employee_ytd WHERE company_id=$1 GROUP BY batch_id
        ) stats ON stats.batch_id=b.id
        WHERE b.company_id=$1 AND ($2::int IS NULL OR b.payroll_year=$2) AND ($3::text IS NULL OR b.status=$3)
        ORDER BY b.id DESC LIMIT 200`,
        [companyId, year ?? null, status || null],
      ),
      this.db.query<Period[]>(
        `
        SELECT id,name,start_date::text,end_date::text FROM payroll_periods
          WHERE company_id=$1 AND status IN ('SCHEDULED','OPEN','PROCESSING','LOCKED','CLOSED')
          ORDER BY CASE WHEN status IN ('SCHEDULED','OPEN','PROCESSING') THEN 0 ELSE 1 END,
            CASE WHEN status IN ('LOCKED','CLOSED') THEN start_date END DESC,
            start_date,id LIMIT 200`,
        [companyId],
      ),
      this.db.query<WorkspaceSettings[]>(
        `
        SELECT COALESCE(o.opening_balance_v2,false) AS opening_balance_v2,
          p.opening_period_start::text, COALESCE(o.variance_tolerance,1000)::text AS variance_tolerance,
          o.go_live_period_id, EXISTS (
            SELECT 1 FROM ob_go_live_waivers w WHERE (w.company_id,w.period_id)=(c.id,o.go_live_period_id)
          ) AS waived
        FROM companies c LEFT JOIN ob_company_settings o ON o.company_id=c.id
        LEFT JOIN payroll_settings p ON p.company_id=c.id WHERE c.id=$1`,
        [companyId],
      ),
    ]);
    return { batches, periods, settings };
  }

  async create(actor: AuthenticatedUser, input: Input) {
    const { companyId, membershipId } = this.scope(actor, [obPrepare]);
    const year = Number(input.payroll_year);
    const periodId = Number(input.go_live_period_id);
    const source = input.source === 'IMPORT' ? 'IMPORT' : 'MANUAL';
    const reference =
      typeof input.reference === 'string' && input.reference.trim()
        ? input.reference.trim()
        : `OB-${year}-${randomUUID().slice(0, 8).toUpperCase()}`;
    if (
      !Number.isInteger(year) ||
      year < 1900 ||
      year > 2199 ||
      !Number.isInteger(periodId) ||
      periodId <= 0 ||
      reference.length > 100
    )
      throw new BadRequestException(
        'Choose a payroll year and live period and use a reference up to 100 characters.',
      );
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const period = await this.period(manager, companyId, periodId);
      const cutoff = input.cutoff_date ?? previousDay(period.start_date);
      if (typeof cutoff === 'string' && Number(cutoff.slice(0, 4)) !== year)
        throw new BadRequestException(
          'The payroll year must match the cutoff year.',
        );
      const issues = await this.cutoffIssues(
        manager,
        companyId,
        cutoff,
        period.start_date,
      );
      if (issues.length) failIssues(issues);
      const rows = await manager.query<{ id: number }[]>(
        `
        INSERT INTO ob_batches(company_id,reference,payroll_year,cutoff_date,go_live_on,go_live_period_id,
          currency,source,prepared_by,created_by,updated_by)
        VALUES ($1,$2,$3,$4,$5,$6,'TZS',$7,$8,$8,$8)
        ON CONFLICT (company_id,reference) DO NOTHING RETURNING id`,
        [
          companyId,
          reference,
          year,
          cutoff,
          period.start_date,
          periodId,
          source,
          membershipId,
        ],
      );
      if (!rows.length)
        throw new ConflictException(
          'This opening balance batch reference already exists.',
        );
      const batch = await this.batch(manager, companyId, rows[0].id);
      await this.log(
        manager,
        batch,
        membershipId,
        'batch',
        batch.id,
        'status',
        null,
        'DRAFT',
        'Batch created.',
      );
      return batch;
    });
  }

  async period(manager: EntityManager, company: number, id: number) {
    const [period] = await manager.query<Period[]>(
      "SELECT id,start_date::text,end_date::text,name FROM payroll_periods WHERE (company_id,id)=($1,$2) AND status<>'CANCELLED'",
      [company, id],
    );
    if (!period)
      throw new NotFoundException(
        'Go-live period was not found in this company.',
      );
    return period;
  }

  async cutoffIssues(
    manager: EntityManager,
    company: number,
    cutoff: unknown,
    goLiveOn: string,
  ) {
    const [{ earlier }] = await manager.query<{ earlier: boolean }[]>(
      `
      SELECT EXISTS (
        SELECT 1 FROM payroll_runs r JOIN payroll_periods p ON (p.company_id,p.id)=(r.company_id,r.period_id)
        WHERE r.company_id=$1 AND r.status<>'CANCELLED' AND p.start_date<=$2::date
      ) AS earlier`,
      [company, calendarDate(cutoff) ? cutoff : null],
    );
    return validateCutoff(cutoff, goLiveOn, earlier);
  }

  async roster(
    actor: AuthenticatedUser,
    id: number,
    query: {
      status?: string;
      search?: string;
      department?: number;
      page?: number;
    },
  ) {
    const { companyId } = this.scope(actor);
    const batch = await this.batch(this.db.manager, companyId, id);
    const page = Math.max(1, Math.min(query.page || 1, 10000));
    const status = query.status?.toUpperCase() || 'ALL';
    if (!['ALL', 'OK', 'WARN', 'ERROR', 'NOT_LOADED'].includes(status))
      throw new BadRequestException('Choose a valid employee filter.');
    const params = [
      companyId,
      id,
      batch.cutoff_date,
      query.search?.trim().slice(0, 100) ?? '',
      query.department || null,
    ];
    const base = `FROM employees e
      LEFT JOIN departments d ON (d.company_id,d.id)=(e.company_id,e.primary_department_id)
      LEFT JOIN ob_employee_ytd y ON (y.company_id,y.employee_id,y.batch_id)=(e.company_id,e.id,$2)
      WHERE e.company_id=$1 AND (y.id IS NOT NULL OR (${activeOn('e', '$3::date')}))
        AND ($4='' OR strpos(lower(concat_ws(' ',e.employee_no,e.first_name,e.last_name)),lower($4))>0)
        AND ($5::int IS NULL OR e.primary_department_id=$5)`;
    const [rows, [counts], departments] = await Promise.all([
      this.db.query<RosterRow[]>(
        `
        SELECT ${selectRoster},y.id AS ytd_id,y.gross,y.paye,y.net_pay,y.validation_status
        ${base} AND ($6='ALL' OR COALESCE(y.validation_status,'NOT_LOADED')=$6)
        ORDER BY e.employee_no,e.id OFFSET $7 LIMIT 25`,
        [...params, status, (page - 1) * 25],
      ),
      this.db.query<RosterCounts[]>(
        `
        SELECT count(*)::int AS "all", count(*) FILTER (WHERE ${activeOn('e', '$3::date')})::int AS active,
          count(y.id)::int AS loaded,
          count(*) FILTER (WHERE y.id IS NULL)::int AS not_loaded,
          count(*) FILTER (WHERE y.validation_status='OK')::int AS ok,
          count(*) FILTER (WHERE y.validation_status='WARN')::int AS warn,
          count(*) FILTER (WHERE y.validation_status='ERROR')::int AS error,
          COALESCE(sum(y.gross) FILTER (WHERE $6 IN ('ALL',y.validation_status)),0)::text AS gross,
          COALESCE(sum(y.paye) FILTER (WHERE $6 IN ('ALL',y.validation_status)),0)::text AS paye,
          COALESCE(sum(y.net_pay) FILTER (WHERE $6 IN ('ALL',y.validation_status)),0)::text AS net_pay
        ${base}`,
        [...params, status],
      ),
      this.db.query<{ id: number; name: string }[]>(
        'SELECT id,name FROM departments WHERE company_id=$1 ORDER BY name,id',
        [companyId],
      ),
    ]);
    return { rows, counts, departments, page, pageSize: 25 };
  }

  async detail(actor: AuthenticatedUser, id: number) {
    const { companyId } = this.scope(actor);
    return this.batch(this.db.manager, companyId, id);
  }

  async employee(actor: AuthenticatedUser, id: number, employeeId: number) {
    const { companyId } = this.scope(actor);
    const batch = await this.batch(this.db.manager, companyId, id);
    const [employee] = await this.employees(this.db.manager, batch, [
      employeeId,
    ]);
    if (!employee)
      throw new NotFoundException('Employee was not found in this company.');
    const [input] = await this.storedInputs(this.db.manager, batch, [
      employeeId,
    ]);
    const audit = await this.db.query<
      (AuditChange & {
        id: string;
        entity: string;
        entity_id: number;
        user_id: number;
        at: Date;
      })[]
    >(
      `
      SELECT a.id,a.entity,a.entity_id,a.field,a.old_value,a.new_value,a.reason,
        a.created_by AS user_id,a.created_at AS at,concat_ws(' ',u.first_name,u.last_name) AS actor_name
      FROM ob_audit_log a
      JOIN company_users m ON (m.company_id,m.id)=(a.company_id,a.created_by)
      JOIN users u ON u.id=m.user_id
      WHERE (a.company_id,a.batch_id,a.employee_id)=($1,$2,$3)
      ORDER BY a.id DESC LIMIT 200`,
      [companyId, id, employeeId],
    );
    const { leave, components } = await this.lookups(this.db.manager, batch);
    return {
      batch,
      employee,
      input,
      audit,
      leaveTypes: leave,
      payElements: components,
    };
  }

  async saveEmployee(
    actor: AuthenticatedUser,
    id: number,
    employeeId: number,
    body: Input,
    preview = false,
  ) {
    const { companyId, membershipId } = this.scope(actor, [obPrepare]);
    return this.db.transaction(async (manager) => {
      if (!preview) await lockPayrollLifecycle(manager, companyId);
      const batch = await this.batch(manager, companyId, id, !preview);
      this.editable(batch);
      const [employee] = await this.employees(manager, batch, [employeeId]);
      if (!employee)
        throw new NotFoundException('Employee was not found in this company.');
      const [before] = await this.storedInputs(manager, batch, [employeeId]);
      const input = {
        employeeId,
        employeeNo: employee.employee_no,
        ytd:
          body.ytd == null
            ? before?.ytd
            : { ...before?.ytd, ...(body.ytd as Input) },
        loans: body.loans == null ? before?.loans : arrayInput(body.loans),
        leave: body.leave == null ? before?.leave : arrayInput(body.leave),
        items: body.items == null ? before?.items : arrayInput(body.items),
      };
      const [checked] = await this.checkRows(
        manager,
        batch,
        [input],
        [employee],
      );
      if (preview) return checked;
      if (checked.status === 'ERROR') failIssues(checked.issues);
      const reason = cleanReason(
        body.reason,
        !!before?.ytd || batch.source === 'IMPORT',
      );
      await this.writeRows(
        manager,
        batch,
        membershipId,
        [checked],
        reason || 'Entered manually.',
        [before].filter(Boolean),
      );
      return checked;
    });
  }

  async employees(
    manager: EntityManager,
    batch: Batch,
    ids?: number[],
    employeeNos?: string[],
  ) {
    return manager.query<Employee[]>(
      `
      SELECT ${selectRoster}, identity.identification_number AS tin,membership.scheme_code AS pension_fund,
        membership.membership_number AS pension_member_no,tax.tax_residency_code,tax.employment_tax_category
      FROM employees e
      LEFT JOIN departments d ON (d.company_id,d.id)=(e.company_id,e.primary_department_id)
      LEFT JOIN LATERAL (
        SELECT i.identification_number FROM employee_identifications i
        WHERE i.employee_id=e.id AND i.identification_type='tax_id' AND i.is_verified
          AND (i.issue_date IS NULL OR i.issue_date<=$2) AND (i.expiry_date IS NULL OR i.expiry_date>=$2)
        ORDER BY i.is_primary DESC,i.id DESC LIMIT 1
      ) identity ON true
      LEFT JOIN LATERAL (
        SELECT m.scheme_code,m.membership_number FROM employee_statutory_memberships m
        WHERE (m.company_id,m.employee_id)=(e.company_id,e.id)
          AND m.scheme_code IN ('NSSF','PSSSF') AND m.effective_from<=$2
          AND (m.effective_to IS NULL OR m.effective_to>=$2)
        ORDER BY m.effective_from DESC,m.id DESC LIMIT 1
      ) membership ON true
      LEFT JOIN LATERAL (
        SELECT t.tax_residency_code,t.employment_tax_category FROM employee_tax_details t
        WHERE (t.company_id,t.employee_id)=(e.company_id,e.id) AND t.effective_from<=$2
          AND (t.effective_to IS NULL OR t.effective_to>=$2)
        ORDER BY t.effective_from DESC,t.id DESC LIMIT 1
      ) tax ON true
      WHERE e.company_id=$1 AND CASE
        WHEN $3::int[] IS NOT NULL THEN e.id=ANY($3)
        WHEN $4::text[] IS NOT NULL THEN e.employee_no=ANY($4)
        ELSE (${activeOn('e', '$2::date')}) OR e.exit_date BETWEEN make_date($5,1,1) AND make_date($5,12,31)
      END ORDER BY e.employee_no,e.id`,
      [
        batch.company_id,
        batch.cutoff_date,
        ids ?? null,
        employeeNos ?? null,
        batch.payroll_year,
      ],
    );
  }

  async storedInputs(manager: EntityManager, batch: Batch, ids?: number[]) {
    return manager.query<RowInput[]>(
      `
      SELECT y.employee_id AS "employeeId",e.employee_no AS "employeeNo",${exactJson('y', amountFields)} AS ytd,
        COALESCE(loans.entries,'[]') AS loans,COALESCE(leave.entries,'[]') AS leave,
        COALESCE(items.entries,'[]') AS items
      FROM ob_employee_ytd y
      JOIN employees e ON (e.company_id,e.id)=(y.company_id,y.employee_id)
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(${exactJson('l', loanAmounts)} ORDER BY l.id) AS entries FROM ob_loans l
        WHERE (l.company_id,l.batch_id,l.employee_id)=(y.company_id,y.batch_id,y.employee_id)
      ) loans ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) AS entries FROM ob_leave l
        WHERE (l.company_id,l.batch_id,l.employee_id)=(y.company_id,y.batch_id,y.employee_id)
      ) leave ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('pay_element_id',i.pay_element_id,'amount',i.amount::text)
          ORDER BY i.pay_element_id) AS entries
        FROM ob_employee_ytd_items i WHERE (i.company_id,i.ytd_id)=(y.company_id,y.id)
      ) items ON true
      WHERE (y.company_id,y.batch_id)=($1,$2) AND ($3::int[] IS NULL OR y.employee_id=ANY($3))`,
      [batch.company_id, batch.id, ids ?? null],
    );
  }

  async lookups(manager: EntityManager, batch: Batch) {
    const [leave, components, schemes, [settings], [staff]] = await Promise.all(
      [
        manager.query<{ id: number; name: string; code: string }[]>(
          'SELECT id,name,code FROM leave_types WHERE company_id=$1 ORDER BY name',
          [batch.company_id],
        ),
        manager.query<(PayElement & { code: string; name: string })[]>(
          `
        SELECT id,code,name,category,include_in_gross,include_in_paye FROM salary_components WHERE company_id=$1 ORDER BY code`,
          [batch.company_id],
        ),
        manager.query<StatutoryVersion[]>(
          `
        SELECT DISTINCT ON (s.id) s.code,v.employee_rate,v.employer_rate,v.eligibility_rules,
          COALESCE(b.bands,'[]') AS bands
        FROM statutory_schemes s
        JOIN statutory_scheme_versions v ON (v.company_id,v.scheme_id)=(s.company_id,s.id)
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('lowerBound',lower_bound::text,'upperBound',upper_bound::text,
            'fixedAmount',fixed_amount::text,'rate',rate::text) ORDER BY sequence) bands
          FROM statutory_tax_bands WHERE (company_id,scheme_version_id)=(v.company_id,v.id)
        ) b ON true
        WHERE s.company_id=$1 AND s.jurisdiction_code='TZ_MAINLAND'
          AND v.status IN ('APPROVED','SUPERSEDED') AND v.effective_from<=$2::date
          AND (v.effective_to IS NULL OR v.effective_to>=$2::date)
        ORDER BY s.id,v.effective_from DESC,v.id DESC`,
          [batch.company_id, batch.cutoff_date],
        ),
        manager.query<{ tolerance: string }[]>(
          `
        SELECT COALESCE((SELECT variance_tolerance FROM ob_company_settings WHERE company_id=$1),1000)::text AS tolerance`,
          [batch.company_id],
        ),
        manager.query<{ headcount: number }[]>(
          `
        SELECT count(*)::int AS headcount FROM employees e WHERE e.company_id=$1 AND (${activeOn('e', '$2::date')})`,
          [batch.company_id, batch.cutoff_date],
        ),
      ],
    );
    const indexed = new Map(schemes.map((scheme) => [scheme.code, scheme]));
    const sdl = indexed.get('SDL');
    const rates: Rates = {
      pension: new Map(
        schemes.flatMap((scheme) =>
          scheme.employee_rate ? [[scheme.code, scheme.employee_rate]] : [],
        ),
      ),
      pensionEmployer: new Map(
        schemes.flatMap((scheme) =>
          scheme.employer_rate == null
            ? []
            : [[scheme.code, scheme.employer_rate]],
        ),
      ),
      sdl: sdl
        ? staff.headcount >=
          (sdl.eligibility_rules?.minimum_employer_headcount ?? 0)
          ? sdl.employer_rate
          : '0'
        : null,
      wcf: indexed.get('WCF')?.employer_rate ?? null,
      heslb: indexed.get('HESLB')?.employee_rate ?? null,
      bands: [],
      tolerance: settings.tolerance,
    };
    const leaveTypes = new Map(
      leave.flatMap(
        ({ id, name, code }) =>
          [
            [String(id), id],
            [name.toLowerCase(), id],
            [code.toLowerCase(), id],
          ] as [string, number][],
      ),
    );
    return {
      leave,
      components,
      schemes,
      rates,
      leaveTypes,
      payElements: new Map(components.map((element) => [element.id, element])),
    };
  }

  async checkRows(
    manager: EntityManager,
    batch: Batch,
    inputs: RowInput[],
    known?: Employee[],
  ): Promise<CheckedRow[]> {
    const [employees, lookups, locks] = await Promise.all([
      known ??
        this.employees(
          manager,
          batch,
          undefined,
          inputs.map(({ employeeNo }) => employeeNo),
        ),
      this.lookups(manager, batch),
      manager.query<{ employee_id: number }[]>(
        `
        SELECT employee_id FROM ob_employee_ytd_locks
        WHERE company_id=$1 AND payroll_year=$2 AND batch_id<>$3 AND reversal_batch_id IS NULL
        UNION
        SELECT l.employee_id FROM payroll_opening_obligation_lines l
        JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
        WHERE b.company_id=$1 AND b.status='POSTED' AND l.kind='YTD' AND l.employee_id IS NOT NULL
          AND l.source_on>=make_date($2,1,1) AND l.source_on<make_date($2+1,1,1)
          AND NOT EXISTS (
            SELECT 1 FROM ob_legacy_ytd_sources s JOIN ob_batches target ON
              (target.company_id,target.id)=(s.company_id,s.batch_id)
            WHERE (s.company_id,s.legacy_line_id)=(l.company_id,l.id)
              AND (target.id=$3 OR EXISTS (SELECT 1 FROM ob_batches r
                WHERE (r.company_id,r.reverses_batch_id)=(target.company_id,target.id) AND r.status='LOCKED'))
          )`,
        [batch.company_id, batch.payroll_year, batch.id],
      ),
    ]);
    const locked = new Set(locks.map(({ employee_id }) => employee_id));
    const byNo = new Map(
      employees.map((employee) => [employee.employee_no, employee]),
    );
    const counts = new Map<string, number>();
    for (const input of inputs)
      counts.set(input.employeeNo, (counts.get(input.employeeNo) ?? 0) + 1);
    return inputs.map((input) => {
      const employee = byNo.get(input.employeeNo);
      const bands = lookups.schemes.filter((scheme) => {
        if (!scheme.bands.length) return false;
        const eligibility = scheme.eligibility_rules;
        return (
          (!eligibility?.tax_residency_codes?.length ||
            eligibility.tax_residency_codes.includes(
              employee?.tax_residency_code ?? 'RESIDENT',
            )) &&
          (!eligibility?.employment_tax_categories?.length ||
            eligibility.employment_tax_categories.includes(
              employee?.employment_tax_category ?? 'PRIMARY_EMPLOYMENT',
            ))
        );
      });
      return {
        input,
        employee,
        ...validateOpeningEmployee(input, {
          employee,
          cutoff: batch.cutoff_date,
          locked: employee != null && locked.has(employee.id),
          duplicate: (counts.get(input.employeeNo) ?? 0) > 1,
          rates: {
            ...lookups.rates,
            bands: bands.length === 1 ? bands[0].bands : [],
          },
          leaveTypes: lookups.leaveTypes,
          payElements: lookups.payElements,
        }),
      };
    });
  }

  async validateBatch(actor: AuthenticatedUser, id: number) {
    const { companyId } = this.scope(actor);
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const batch = await this.batch(manager, companyId, id);
      return this.checkedBatch(manager, batch);
    });
  }

  async checkedBatch(manager: EntityManager, batch: Batch) {
    const inputs = await this.storedInputs(manager, batch);
    const [rows, cutoff] = await Promise.all([
      this.checkRows(manager, batch, inputs),
      batch.source === 'MIGRATED'
        ? []
        : this.cutoffIssues(
            manager,
            batch.company_id,
            batch.cutoff_date,
            batch.go_live_on,
          ),
    ]);
    const empty = rows.length
      ? []
      : [
          validationIssue(
            'ERROR',
            'Opening_Balances',
            'employee_no',
            'EMPTY_BATCH',
            'The batch has no employee YTD rows.',
            'Add at least one employee before submitting.',
          ),
        ];
    return {
      issues: [...cutoff, ...empty, ...rows.flatMap((row) => row.issues)],
      rows,
    };
  }

  async writeRows(
    manager: EntityManager,
    batch: Batch,
    member: number,
    rows: CheckedRow[],
    reason: string,
    before: RowInput[],
  ) {
    const prior = new Map(before.map((row) => [row.employeeId, row]));
    const data = rows.map((row) => {
      if (!row.employee || row.status === 'ERROR')
        throw new BadRequestException('Only validated rows can be saved.');
      return {
        ...row.ytd,
        employee_id: row.employee.id,
        validation_messages: row.issues,
        validation_status: row.status,
      };
    });
    const next = await manager.query<{ id: number; employee_id: number }[]>(
      `
      INSERT INTO ob_employee_ytd (company_id,batch_id,employee_id,${ytdColumns.join(',')},
        validation_status,validation_messages,created_by,updated_by)
      SELECT $1,$2,x.employee_id,${ytdColumns.map((column) => `x.${column}`).join(',')},
        x.validation_status,x.validation_messages,$3,$3 FROM jsonb_populate_recordset(NULL::ob_employee_ytd,$4::jsonb) x
      ON CONFLICT (company_id,batch_id,employee_id) DO UPDATE SET
        ${[...ytdColumns, 'validation_status', 'validation_messages'].map((column) => `${column}=EXCLUDED.${column}`).join(',')},
        updated_by=$3,updated_at=now()
      RETURNING id,employee_id`,
      [batch.company_id, batch.id, member, JSON.stringify(data)],
    );
    const byEmployee = new Map(next.map((row) => [row.employee_id, row.id]));
    const loans = rows.flatMap((row) =>
      row.loans.map((loan) => ({ ...loan, employee_id: row.employee!.id })),
    );
    const leave = rows.flatMap((row) =>
      row.leave.map((entry) => ({ ...entry, employee_id: row.employee!.id })),
    );
    await this.replaceChildren(
      manager,
      batch,
      member,
      'ob_loans',
      loanColumns,
      loans,
      next,
    );
    await this.replaceChildren(
      manager,
      batch,
      member,
      'ob_leave',
      leaveColumns,
      leave,
      next,
    );
    const items = rows.flatMap((row) =>
      row.items.map((item) => ({
        ...item,
        ytd_id: byEmployee.get(row.employee!.id),
      })),
    );
    await manager.query(
      'DELETE FROM ob_employee_ytd_items WHERE company_id=$1 AND ytd_id=ANY($2::int[])',
      [batch.company_id, next.map(({ id }) => id)],
    );
    await manager.query(
      `
      INSERT INTO ob_employee_ytd_items(company_id,ytd_id,pay_element_id,amount,created_by,updated_by)
      SELECT $1,ytd_id,pay_element_id,amount,$2,$2
      FROM jsonb_populate_recordset(NULL::ob_employee_ytd_items,$3::jsonb)`,
      [batch.company_id, member, JSON.stringify(items)],
    );
    const changes = rows.flatMap((row) => {
      const employeeId = row.employee!.id;
      const old = prior.get(employeeId);
      return [...ytdColumns, 'loans', 'leave', 'items'].flatMap((field) => {
        const oldValue =
          field === 'loans' || field === 'leave' || field === 'items'
            ? old?.[field]
            : old?.ytd?.[field];
        const newValue =
          field === 'loans' || field === 'leave' || field === 'items'
            ? row[field]
            : row.ytd[field as keyof typeof row.ytd];
        return JSON.stringify(oldValue ?? null) ===
          JSON.stringify(newValue ?? null)
          ? []
          : [
              {
                employee_id: employeeId,
                entity_id: byEmployee.get(employeeId),
                field,
                old_value: oldValue ?? null,
                new_value: newValue ?? null,
              },
            ];
      });
    });
    await manager.query(
      `
      INSERT INTO ob_audit_log(company_id,batch_id,employee_id,entity,entity_id,field,old_value,new_value,reason,created_by,updated_by)
      SELECT $1,$2,employee_id,'employee_ytd',entity_id,field,old_value,new_value,$3,$4,$4
      FROM jsonb_populate_recordset(NULL::ob_audit_log,$5::jsonb)`,
      [batch.company_id, batch.id, reason, member, JSON.stringify(changes)],
    );
  }

  private async replaceChildren(
    manager: EntityManager,
    batch: Batch,
    member: number,
    table: ChildTable,
    columns: readonly string[],
    rows: Input[],
    changed: { employee_id: number }[],
  ) {
    await manager.query(
      `DELETE FROM ${table} WHERE (company_id,batch_id)=($1,$2) AND employee_id=ANY($3::int[])`,
      [
        batch.company_id,
        batch.id,
        changed.map(({ employee_id }) => employee_id),
      ],
    );
    await manager.query(
      `
      INSERT INTO ${table}(company_id,batch_id,employee_id,${columns.join(',')},created_by,updated_by)
      SELECT $1,$2,employee_id,${columns.join(',')},$3,$3
      FROM jsonb_populate_recordset(NULL::${table},$4::jsonb)`,
      [batch.company_id, batch.id, member, JSON.stringify(rows)],
    );
  }

  async log(
    manager: EntityManager,
    batch: Batch,
    actor: number,
    entity: string,
    id: number,
    field: string,
    before: unknown,
    after: unknown,
    reason: string,
  ) {
    await manager.query(
      `
      INSERT INTO ob_audit_log(company_id,batch_id,entity,entity_id,field,old_value,new_value,reason,created_by,updated_by)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$9)`,
      [
        batch.company_id,
        batch.id,
        entity,
        id,
        field,
        JSON.stringify(before ?? null),
        JSON.stringify(after ?? null),
        reason,
        actor,
      ],
    );
  }

  async reconciliation(actor: AuthenticatedUser, id: number) {
    const { companyId } = this.scope(actor);
    const batch = await this.batch(this.db.manager, companyId, id);
    return this.reconciliationData(this.db.manager, batch);
  }

  async reconciliationData(manager: EntityManager, batch: Batch) {
    const [loaded, filings, breakdown, timeline, [settings]] =
      await Promise.all([
        manager.query<Record<string, string>[]>(
          `
        SELECT ${reconFields.map((field) => `COALESCE(sum(${field}),0)::text AS ${field}`).join(',')}
        FROM ob_employee_ytd WHERE (company_id,batch_id)=($1,$2)`,
          [batch.company_id, batch.id],
        ),
        manager.query<
          { field: string; filed_amount: string; evidence: string }[]
        >(
          'SELECT field,filed_amount,evidence FROM ob_reconciliation WHERE (company_id,batch_id)=($1,$2)',
          [batch.company_id, batch.id],
        ),
        manager.query<
          {
            months_covered: number | null;
            employees: number;
            gross: string;
            paye: string;
          }[]
        >(
          `
        SELECT months_covered,count(*)::int AS employees,COALESCE(sum(gross),0)::text AS gross,
          COALESCE(sum(paye),0)::text AS paye FROM ob_employee_ytd
        WHERE (company_id,batch_id)=($1,$2) GROUP BY months_covered ORDER BY months_covered`,
          [batch.company_id, batch.id],
        ),
        manager.query<(AuditChange & { created_at: Date })[]>(
          `
        SELECT a.field,a.old_value,a.new_value,a.reason,a.created_at,
          concat_ws(' ',u.first_name,u.last_name) AS actor_name
        FROM ob_audit_log a JOIN company_users m ON (m.company_id,m.id)=(a.company_id,a.created_by)
        JOIN users u ON u.id=m.user_id WHERE (a.company_id,a.batch_id)=($1,$2) AND a.entity='batch'
        ORDER BY a.id`,
          [batch.company_id, batch.id],
        ),
        manager.query<{ tolerance: string }[]>(
          `
        SELECT COALESCE((SELECT variance_tolerance FROM ob_company_settings WHERE company_id=$1),1000)::text AS tolerance`,
          [batch.company_id],
        ),
      ]);
    const filed = new Map(filings.map((row) => [row.field, row]));
    const tolerance = PayrollMoney.toCents(settings.tolerance);
    const rows = reconFields.map((field) => {
      const filing = filed.get(field);
      const amount = loaded[0][field];
      const diff = filing
        ? PayrollMoney.toCents(amount) -
          PayrollMoney.toCents(filing.filed_amount)
        : null;
      return {
        field,
        loaded: amount,
        filed_amount: filing?.filed_amount ?? null,
        evidence: filing?.evidence ?? null,
        difference: diff === null ? null : PayrollMoney.fromCents(diff),
        result:
          diff === null
            ? 'MISSING'
            : diff > tolerance || diff < -tolerance
              ? 'WARN'
              : 'OK',
      };
    });
    return {
      rows,
      breakdown,
      timeline,
      tolerance: settings.tolerance,
      result: rows.every(({ result }) => result === 'OK') ? 'OK' : 'REVIEW',
    };
  }

  async saveReconciliation(actor: AuthenticatedUser, id: number, body: Input) {
    const { companyId, membershipId } = this.scope(actor, [obReview]);
    const reason = cleanReason(body.reason);
    const rows = arrayInput(body.rows);
    return this.db.transaction(async (manager) => {
      const batch = await this.batch(manager, companyId, id, true);
      if (batch.status !== 'SUBMITTED')
        throw new ConflictException(
          'Submit the batch before entering filing totals.',
        );
      if (batch.prepared_by === membershipId)
        throw new ForbiddenException(
          'A separate reviewer must enter filing totals.',
        );
      const seen = new Set<string>();
      for (const row of rows) {
        const field = typeof row.field === 'string' ? row.field : '';
        const amount =
          typeof row.filed_amount === 'number' ||
          typeof row.filed_amount === 'string'
            ? String(row.filed_amount).trim().replaceAll(',', '')
            : '';
        const evidence =
          typeof row.evidence === 'string' ? row.evidence.trim() : '';
        if (
          !(reconFields as readonly string[]).includes(field) ||
          seen.has(field) ||
          !/^\d{1,16}(?:\.\d{1,2})?$/.test(amount) ||
          !evidence ||
          evidence.length > 500
        )
          throw new BadRequestException(
            'Provide one valid non-negative amount and a source for each filing item.',
          );
        seen.add(field);
        const [prior] = await manager.query<Input[]>(
          'SELECT filed_amount,evidence FROM ob_reconciliation WHERE (company_id,batch_id,field)=($1,$2,$3)',
          [companyId, id, field],
        );
        await manager.query(
          `
          INSERT INTO ob_reconciliation(company_id,batch_id,field,filed_amount,evidence,created_by,updated_by)
          VALUES ($1,$2,$3,$4,$5,$6,$6)
          ON CONFLICT (company_id,batch_id,field) DO UPDATE
          SET filed_amount=EXCLUDED.filed_amount,evidence=EXCLUDED.evidence,updated_by=$6,updated_at=now()`,
          [companyId, id, field, amount, evidence, membershipId],
        );
        await this.log(
          manager,
          batch,
          membershipId,
          'reconciliation',
          id,
          field,
          prior,
          { filed_amount: PayrollMoney.add(amount), evidence },
          reason,
        );
      }
      return this.reconciliationData(manager, batch);
    });
  }
}
