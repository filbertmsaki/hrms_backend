import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { CompaniesService } from '../../../companies/companies.service';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollPeriodStatusEnum } from '../payroll.enums';
import { EmployeePayrollEnrollmentService } from './employee-payroll-enrollment.service';
import { PayrollRunService } from './payroll-run.service';
import { payrollBusinessDate } from './payroll-setup.helpers';

type ScheduledAttempt = {
  id: number;
  company_id: number;
  preparer_id: number;
  user_id: number;
  email: string;
};

type EnrollmentAttempt = ScheduledAttempt & {
  calendar_id: number;
  effective_from: string;
};

@Injectable()
export class PayrollProcessingScheduleService {
  private readonly logger = new Logger(PayrollProcessingScheduleService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly companies: CompaniesService,
    private readonly runs: PayrollRunService,
    private readonly enrollments: EmployeePayrollEnrollmentService,
  ) {}

  @Cron('*/5 * * * *', {
    name: 'payroll-processing-schedule',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async runDuePeriods() {
    const today = payrollBusinessDate();
    for (let count = 0; count < 10; count++) {
      const attempt = await this.claim(today);
      if (!attempt) return;
      try {
        const actor = await this.scheduledActor(
          attempt,
          'payroll:runs-process',
        );
        await this.runs.calculate(actor, attempt.id, 0, true);
      } catch (failure) {
        const error =
          failure instanceof Error
            ? failure.name
            : 'Automatic calculation error';
        this.logger.warn(
          `Payroll period ${attempt.id} calculation failed (${error}).`,
        );
        await this.dataSource.getRepository(PayrollPeriod).update(
          {
            id: attempt.id,
            companyId: attempt.company_id,
            status: PayrollPeriodStatusEnum.OPEN,
            automaticCalculationAttemptedOn: today,
          },
          {
            automaticCalculationError:
              failure instanceof ForbiddenException
                ? 'The scheduled preparer no longer has company-wide payroll preparation access.'
                : 'Scheduled calculation failed. Check period readiness and calculate manually, or wait for the next daily attempt.',
          },
        );
      }
    }
  }

  @Cron('2-57/5 * * * *', {
    name: 'payroll-automatic-enrollment',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async draftDueEnrollments() {
    const today = payrollBusinessDate();
    for (let count = 0; count < 10; count++) {
      const candidate = await this.claimEnrollment(today);
      if (!candidate) return;
      try {
        await this.enrollments.createAutomaticDraft(
          await this.scheduledActor(candidate, 'payroll:profiles'),
          {
            employee_id: candidate.id,
            calendar_id: candidate.calendar_id,
            effective_from: candidate.effective_from,
          },
        );
      } catch (error) {
        this.logger.warn(
          `Automatic payroll enrollment for employee ${candidate.id} failed (${error instanceof Error ? error.name : 'error'}).`,
        );
      }
    }
  }

  private async scheduledActor(
    attempt: ScheduledAttempt,
    permission: string,
  ): Promise<AuthenticatedUser> {
    const membership = await this.companies.getMembershipContext(
      attempt.user_id,
      attempt.company_id,
    );
    if (
      membership.membershipId !== attempt.preparer_id ||
      !hasPermission(membership.permissions, permission)
    )
      throw new ForbiddenException(
        'The scheduled preparer no longer has the required payroll permission.',
      );
    return narrowActorToPermissions(
      {
        id: attempt.user_id,
        email: attempt.email,
        scope: 'company',
        userType: 'COMPANY_USER',
        companyId: attempt.company_id,
        companyMembershipId: membership.membershipId,
        employeeId: membership.employeeId ?? undefined,
        roles: membership.roles,
        systemRoles: membership.systemRoles,
        permissions: membership.permissions,
        grants: membership.grants,
        companyModules: membership.modules,
      },
      [permission],
    );
  }

  private async claimEnrollment(
    today: string,
  ): Promise<EnrollmentAttempt | null> {
    const [candidate] = await this.dataSource.query<EnrollmentAttempt[]>(
      `
      WITH eligible AS (
        SELECT employee.id, employee.company_id, member.id AS preparer_id, member.user_id, app_user.email,
          calendar.id AS calendar_id, starts.effective_from::text
        FROM payroll_settings settings
        JOIN payroll_calendars calendar ON calendar.company_id = settings.company_id AND calendar.is_default
          AND calendar.status = 'ACTIVE' AND calendar.frequency = 'MONTHLY'
        JOIN company_users member ON member.id = settings.automatic_enrollment_preparer_id
          AND member.company_id = settings.company_id AND member.status = 'active'
        JOIN users app_user ON app_user.id = member.user_id
        JOIN employees employee ON employee.company_id = settings.company_id AND employee.employment_status = 'active'
        LEFT JOIN payroll_enrollment_schedule_attempts attempted ON attempted.company_id = employee.company_id AND attempted.employee_id = employee.id
        JOIN LATERAL (
          SELECT GREATEST($1::date, employee.hire_date, period.start_date) AS effective_from
          FROM payroll_periods period WHERE period.company_id = calendar.company_id AND period.calendar_id = calendar.id
            AND period.status IN ('SCHEDULED', 'OPEN')
            AND period.cutoff_date >= GREATEST($1::date, employee.hire_date)
            AND (settings.opening_period_start IS NULL OR period.start_date >= settings.opening_period_start)
          ORDER BY period.start_date LIMIT 1
        ) starts ON true
        WHERE settings.status = 'ACTIVE' AND settings.automatic_employee_enrollment
          AND (attempted.attempted_on IS NULL OR attempted.attempted_on < $1::date)
          AND NOT EXISTS (SELECT 1 FROM employee_payroll_enrollments enrollment
            WHERE enrollment.company_id = employee.company_id AND enrollment.employee_id = employee.id)
          AND EXISTS (SELECT 1 FROM employee_compensation_versions salary
            WHERE salary.company_id = employee.company_id AND salary.employee_id = employee.id
              AND salary.salary_structure_code IS NOT NULL AND salary.status IN ('ACTIVE', 'SCHEDULED', 'SUPERSEDED')
              AND salary.effective_from <= starts.effective_from
              AND (salary.effective_to IS NULL OR salary.effective_to >= starts.effective_from))
        ORDER BY employee.id LIMIT 1 FOR UPDATE OF employee SKIP LOCKED
      ), claimed AS (
        INSERT INTO payroll_enrollment_schedule_attempts (company_id, employee_id, attempted_on)
        SELECT company_id, id, $1::date FROM eligible
        ON CONFLICT (company_id, employee_id) DO UPDATE SET attempted_on = EXCLUDED.attempted_on
        WHERE payroll_enrollment_schedule_attempts.attempted_on < EXCLUDED.attempted_on
        RETURNING employee_id
      ) SELECT eligible.* FROM eligible JOIN claimed ON claimed.employee_id = eligible.id
    `,
      [today],
    );
    return candidate ?? null;
  }

  private async claim(today: string): Promise<ScheduledAttempt | null> {
    const [attempt] = await this.dataSource.query<ScheduledAttempt[]>(
      `
      WITH due AS (
        SELECT period.id, period.company_id, member.id AS preparer_id, member.user_id, app_user.email
        FROM payroll_periods period
        JOIN payroll_settings settings ON settings.company_id = period.company_id AND settings.status = 'ACTIVE'
        JOIN company_users member ON member.id = settings.automatic_preparer_id AND member.company_id = period.company_id
        JOIN users app_user ON app_user.id = member.user_id
        WHERE period.status = 'OPEN'
          AND (settings.opening_period_start IS NULL OR period.start_date >= settings.opening_period_start)
          AND COALESCE(period.processing_date_override, GREATEST(period.cutoff_date, period.payment_date - settings.processing_lead_days)) <= $1::date
          AND period.automatic_calculation_attempted_on IS DISTINCT FROM $1::date
          AND NOT EXISTS (SELECT 1 FROM payroll_runs run WHERE run.period_id = period.id AND run.company_id = period.company_id)
        ORDER BY period.start_date, period.id
        LIMIT 1 FOR UPDATE OF period SKIP LOCKED
      ), claimed AS (
        UPDATE payroll_periods period SET automatic_calculation_attempted_on = $1::date
        FROM due WHERE period.id = due.id
        RETURNING due.id, due.company_id, due.preparer_id, due.user_id, due.email
      ) SELECT * FROM claimed
    `,
      [today],
    );
    return attempt ?? null;
  }
}
