import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  CreatePayrollStatutoryCorrectionDto,
  DecidePayrollStatutoryCorrectionDto,
  PayrollStatutoryCorrectionQueryDto,
} from '../dto/payroll-statutory-correction.dto';
import { PayrollRun } from '../entities/payroll-run.entity';
import { StatutoryScheme } from '../entities/statutory.entities';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollMoney } from './payroll-money.util';
import { payrollBusinessDate } from './payroll-setup.helpers';

type CorrectionStatus =
  | 'DRAFT'
  | 'APPROVED'
  | 'REJECTED'
  | 'FILED'
  | 'RECONCILED';

type Correction = {
  id: number;
  employee_id: number;
  source_run_id: number;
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
       JOIN payroll_runs r ON (r.company_id,r.id) = (c.company_id,c.source_run_id)
       JOIN payroll_periods p ON (p.company_id,p.id) = (r.company_id,r.period_id)
       JOIN employees e ON (e.company_id,e.id) = (c.company_id,c.employee_id)
       WHERE c.company_id = $1 AND ($2::int[] IS NULL OR c.employee_id = ANY($2))
         AND ($3::int IS NULL OR r.period_id = $3)
       ORDER BY c.id DESC LIMIT 200`,
      [company, employees, filters.original_period_id ?? null],
    );
  }

  async create(
    actor: AuthenticatedUser,
    dto: CreatePayrollStatutoryCorrectionDto,
  ) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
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
      const original = result?.report?.statutory.find(
        ({ scheme_code }) => scheme_code === dto.scheme_code,
      );
      if (!run || !result || !original)
        throw new NotFoundException(
          'Choose an employee and statutory line from finalized payroll.',
        );
      const scheme = await manager.getRepository(StatutoryScheme).findOneBy({
        companyId: company,
        code: dto.scheme_code,
      });
      if (!scheme)
        throw new ConflictException(
          'The original statutory scheme is unavailable.',
        );
      const [previous] = await manager.query<
        Pick<Correction, 'corrected_employee' | 'corrected_employer'>[]
      >(
        `SELECT corrected_employee,corrected_employer FROM payroll_statutory_corrections
         WHERE (company_id,source_run_id,employee_id,scheme_code) = ($1,$2,$3,$4)
           AND status = 'RECONCILED' ORDER BY id DESC LIMIT 1`,
        [company, run.id, dto.employee_id, dto.scheme_code],
      );
      const beforeEmployee =
        previous?.corrected_employee ?? original.employee_amount;
      const beforeEmployer =
        previous?.corrected_employer ?? original.employer_amount;
      if (
        PayrollMoney.toCents(dto.corrected_employee) ===
          PayrollMoney.toCents(beforeEmployee) &&
        PayrollMoney.toCents(dto.corrected_employer) ===
          PayrollMoney.toCents(beforeEmployer)
      )
        throw new BadRequestException(
          'The corrected amounts match the current reconciled amounts.',
        );
      const [created] = await manager.query<Correction[]>(
        `INSERT INTO payroll_statutory_corrections (company_id,employee_id,source_run_id,scheme_code,
           jurisdiction,currency,prior_employee,prior_employer,corrected_employee,corrected_employer,
           reference,authority_reference,reason,prepared_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT DO NOTHING RETURNING *`,
        [
          company,
          dto.employee_id,
          run.id,
          dto.scheme_code,
          scheme.jurisdictionCode,
          result.currency,
          beforeEmployee,
          beforeEmployer,
          dto.corrected_employee,
          dto.corrected_employer,
          dto.reference.trim(),
          dto.authority_reference.trim(),
          dto.reason.trim(),
          member,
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
          summary: { sourceRunId: run.id, reason: dto.reason.trim() },
        },
        manager,
      );
      return created;
    });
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
  }
}
