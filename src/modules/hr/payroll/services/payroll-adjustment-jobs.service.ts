import {
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { CompaniesService } from '../../../companies/companies.service';
import type { EmployeeCompensationVersion } from '../../employee-movements/entities/employee-compensation-version.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  GenerateSalaryArrearsDto,
  QueuePayrollAdjustmentJobsDto,
} from '../dto/payroll-arrears.dto';
import { PayrollArrearsService } from './payroll-arrears.service';
import { payrollBusinessDate } from './payroll-setup.helpers';

type Job = GenerateSalaryArrearsDto & {
  id: number;
  company_id: number;
  requested_by: number;
  attempts: number;
  status: 'QUEUED' | 'SUCCEEDED' | 'FAILED';
  error: string | null;
  result: {
    arrears: number;
    recoveries: number;
    periods_to_review: number[];
  } | null;
};

@Injectable()
export class PayrollAdjustmentJobsService {
  private readonly logger = new Logger(PayrollAdjustmentJobsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly companies: CompaniesService,
    private readonly access: HrAccessService,
    private readonly arrears: PayrollArrearsService,
  ) {}

  async enqueue(actor: AuthenticatedUser, dto: QueuePayrollAdjustmentJobsDto) {
    const company = this.access.ensureActorCompanyId(actor);
    const member = this.access.ensureActorMembershipId(actor);
    const scope = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-generate']),
    );
    return this.db.transaction(async (manager) => {
      const ids = [...new Set(dto.jobs.map((job) => job.compensation_id))];
      const eligible = await manager.query<{ id: number }[]>(
        `SELECT id FROM employee_compensation_versions WHERE company_id = $1 AND id = ANY($2::int[])
           AND approved_by_company_user_id IS NOT NULL
           AND status IN ('ACTIVE','SCHEDULED','SUPERSEDED') AND ($3::int[] IS NULL OR employee_id = ANY($3))`,
        [company, ids, scope],
      );
      if (eligible.length !== ids.length)
        throw new NotFoundException(
          'One or more approved compensation versions are unavailable.',
        );
      if (
        dto.jobs.some((job) => job.recovery_category_id) &&
        !hasPermission(actor.permissions, 'payroll:deductions-prepare')
      )
        throw new ForbiddenException(
          'Recovery preparation permission is required to queue reductions.',
        );
      const [{ valid }] = await manager.query<{ valid: boolean }[]>(
        `
        SELECT NOT EXISTS (
          SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS job(start_period_id integer,component_code text,recovery_category_id integer)
          LEFT JOIN payroll_periods p ON (p.company_id,p.id) = ($1,job.start_period_id)
          LEFT JOIN salary_components c ON (c.company_id,c.code) = ($1,job.component_code)
          LEFT JOIN payroll_deduction_categories r ON (r.company_id,r.id) = ($1,job.recovery_category_id)
          WHERE p.id IS NULL OR c.id IS NULL OR (job.recovery_category_id IS NOT NULL AND r.id IS NULL)
        ) AS valid`,
        [company, JSON.stringify(dto.jobs)],
      );
      if (!valid)
        throw new NotFoundException(
          'One or more requested periods, components or recovery policies are unavailable.',
        );
      const results: Job[] = [];
      for (const job of dto.jobs) {
        const record = await this.insert(manager, company, member, job);
        if (record) results.push(record);
      }
      return { jobs: results };
    });
  }

  list(actor: AuthenticatedUser) {
    return this.db.query<(Job & { employee: string; period: string })[]>(
      `SELECT job.id,job.compensation_id,job.start_period_id,job.component_code,job.recovery_category_id,
          job.status,job.attempts,job.error,job.result,concat_ws(' ',e.first_name,e.last_name) AS employee,p.name AS period
       FROM payroll_adjustment_jobs job
       JOIN employee_compensation_versions v ON (v.company_id,v.id) = (job.company_id,job.compensation_id)
       JOIN employees e ON (e.company_id,e.id) = (v.company_id,v.employee_id)
       JOIN payroll_periods p ON (p.company_id,p.id) = (job.company_id,job.start_period_id)
       WHERE (job.company_id,job.requested_by) = ($1,$2) ORDER BY job.id DESC LIMIT 100`,
      [
        this.access.ensureActorCompanyId(actor),
        this.access.ensureActorMembershipId(actor),
      ],
    );
  }

  async retry(actor: AuthenticatedUser, id: number) {
    const [job] = await this.db.query<Job[]>(
      `WITH requeued AS (
        UPDATE payroll_adjustment_jobs SET status = 'QUEUED', ready_at = now(), finished_at = NULL,
          attempts = 0, error = NULL WHERE (company_id,requested_by,id) = ($1,$2,$3) AND status = 'FAILED'
        RETURNING *
      ) SELECT * FROM requeued`,
      [
        this.access.ensureActorCompanyId(actor),
        this.access.ensureActorMembershipId(actor),
        id,
      ],
    );
    if (!job)
      throw new NotFoundException('A failed adjustment job was not found.');
    return job;
  }

  async enqueueApprovedCompensation(
    manager: EntityManager,
    version: EmployeeCompensationVersion,
  ) {
    const candidates = await manager.query<
      (GenerateSalaryArrearsDto & { configured_by: number })[]
    >(
      `SELECT DISTINCT ON (next.calendar_id) next.id AS start_period_id, $3::int AS compensation_id,
          component.component_code, policy.configured_by
       FROM employee_payroll_enrollments enrollment
       JOIN payroll_periods next ON (next.company_id,next.calendar_id) = (enrollment.company_id,enrollment.calendar_id)
       JOIN payroll_settings settings ON settings.company_id = next.company_id
       JOIN LATERAL (
         SELECT id,configured_by,automatic_salary FROM payroll_arrears_policies policy
         WHERE policy.company_id = next.company_id AND policy.jurisdiction = settings.jurisdiction_code
           AND policy.effective_from <= next.payment_date ORDER BY policy.effective_from DESC LIMIT 1
       ) policy ON policy.automatic_salary
       JOIN payroll_arrears_component_treatments component
         ON (component.company_id,component.policy_id,component.earning_code) = (next.company_id,policy.id,'BASIC')
       WHERE enrollment.company_id = $1 AND enrollment.employee_id = $2
         AND enrollment.status IN ('ACTIVE','APPROVED','SCHEDULED','ENDED')
         AND next.status IN ('OPEN','SCHEDULED') AND next.end_date >= $6::date
         AND enrollment.effective_from <= next.end_date AND (enrollment.effective_to IS NULL OR enrollment.effective_to >= next.start_date)
         AND EXISTS (
           SELECT 1 FROM payroll_periods past JOIN payroll_runs run ON (run.company_id,run.period_id) = (past.company_id,past.id)
           WHERE past.company_id = next.company_id AND past.calendar_id = next.calendar_id
             AND past.status = 'CLOSED' AND run.status = 'LOCKED' AND past.end_date < next.start_date
             AND past.end_date >= $4::date AND ($5::date IS NULL OR past.start_date <= $5::date)
             AND run.results @> jsonb_build_array(jsonb_build_object('employeeId',$2::int))
         ) ORDER BY next.calendar_id,next.sequence`,
      [
        version.companyId,
        version.employeeId,
        version.id,
        version.effectiveFrom,
        version.effectiveTo,
        payrollBusinessDate(),
      ],
    );
    for (const candidate of candidates) {
      await this.insert(
        manager,
        version.companyId,
        candidate.configured_by,
        candidate,
      );
    }
  }

  private async insert(
    manager: EntityManager,
    company: number,
    member: number,
    dto: GenerateSalaryArrearsDto,
  ) {
    const [job] = await manager.query<Job[]>(
      `INSERT INTO payroll_adjustment_jobs (company_id,requested_by,compensation_id,start_period_id,component_code,recovery_category_id)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *`,
      [
        company,
        member,
        dto.compensation_id,
        dto.start_period_id,
        dto.component_code,
        dto.recovery_category_id ?? null,
      ],
    );
    return job;
  }

  @Cron('20 * * * * *', {
    name: 'payroll-adjustment-jobs',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async processQueue() {
    for (let index = 0; index < 10; index++) {
      if (!(await this.processNext())) break;
    }
  }

  async processNext() {
    return this.db.transaction(async (manager) => {
      const [job] = await manager.query<
        (Job & { user_id: number; email: string })[]
      >(
        `SELECT job.*, member.user_id, u.email FROM payroll_adjustment_jobs job
         JOIN company_users member ON (member.company_id,member.id) = (job.company_id,job.requested_by)
         JOIN users u ON u.id = member.user_id WHERE job.status = 'QUEUED' AND job.ready_at <= now()
         ORDER BY job.ready_at,job.id LIMIT 1 FOR UPDATE OF job SKIP LOCKED`,
      );
      if (!job) return false;
      try {
        await manager.transaction(async (operation) => {
          const context = await this.companies.getMembershipContext(
            job.user_id,
            job.company_id,
            operation,
          );
          if (
            context.membershipId !== job.requested_by ||
            !hasPermission(context.permissions, 'payroll:arrears-generate')
          )
            throw new ForbiddenException(
              'The requester no longer has adjustment generation permission.',
            );
          const actor: AuthenticatedUser = {
            id: job.user_id,
            email: job.email,
            scope: 'company',
            userType: 'COMPANY_USER',
            companyId: job.company_id,
            companyMembershipId: context.membershipId,
            employeeId: context.employeeId ?? undefined,
            roles: context.roles,
            systemRoles: context.systemRoles,
            permissions: context.permissions,
            grants: context.grants,
            companyModules: context.modules,
          };
          const result = await this.arrears.generateWithManager(
            operation,
            actor,
            job,
          );
          await operation.query(
            `UPDATE payroll_adjustment_jobs SET status = 'SUCCEEDED', attempts = attempts + 1,
             result = $2::jsonb, error = NULL, finished_at = now() WHERE id = $1`,
            [
              job.id,
              JSON.stringify({
                arrears: result.created.length,
                recoveries: result.recovery_proposals.length,
                periods_to_review: result.requires_review,
              }),
            ],
          );
        });
      } catch (error) {
        const operational =
          !(error instanceof HttpException) || error.getStatus() >= 500;
        const retry = operational && job.attempts < 2;
        if (operational)
          this.logger.warn(
            `Payroll adjustment job ${job.id} failed on attempt ${job.attempts + 1}.`,
          );
        await manager.query(
          `UPDATE payroll_adjustment_jobs SET status = $2::varchar, attempts = attempts + 1,
          ready_at = now() + make_interval(mins => $3::integer), error = $4,
          finished_at = CASE WHEN $2::varchar = 'FAILED' THEN now() ELSE NULL END WHERE id = $1`,
          [
            job.id,
            retry ? 'QUEUED' : 'FAILED',
            (job.attempts + 1) * 2,
            operational
              ? 'Adjustment processing failed. Retry the job or review the server log.'
              : error.message.slice(0, 300),
          ],
        );
      }
      return true;
    });
  }
}
