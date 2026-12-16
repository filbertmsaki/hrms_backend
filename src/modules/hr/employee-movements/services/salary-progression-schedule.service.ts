import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  hasAnyPermission,
  hasPermission,
} from '../../../../common/utils/permission.util';
import { CompaniesService } from '../../../companies/companies.service';
import { payrollBusinessDate } from '../../payroll/services/payroll-setup.helpers';
import { EmployeeMovementsService } from '../employee-movements.service';

@Injectable()
export class SalaryProgressionScheduleService {
  private readonly logger = new Logger(SalaryProgressionScheduleService.name);

  constructor(
    private readonly db: DataSource,
    private readonly companies: CompaniesService,
    private readonly movements: EmployeeMovementsService,
  ) {}

  @Cron('25 6 * * *', {
    name: 'salary-step-progression',
    timeZone: 'Africa/Dar_es_Salaam',
    disabled: process.env.NODE_ENV === 'test',
    waitForCompletion: true,
  })
  async prepareDueRevisions() {
    const today = payrollBusinessDate();
    const preparers = await this.db.query<
      {
        company_id: number;
        member_id: number;
        user_id: number;
        email: string;
        effective_from: string;
      }[]
    >(
      `
      SELECT settings.company_id, member.id AS member_id, member.user_id, person.email, upcoming.effective_from
      FROM payroll_settings settings
      JOIN company_users member ON member.id = settings.automatic_preparer_id
        AND member.company_id = settings.company_id AND member.status = 'active'
      JOIN users person ON person.id = member.user_id
      JOIN LATERAL (
        SELECT GREATEST($1::date, period.start_date)::text AS effective_from
        FROM payroll_periods period JOIN payroll_calendars calendar ON calendar.id = period.calendar_id
          AND calendar.company_id = settings.company_id AND calendar.is_default AND calendar.status = 'ACTIVE'
        WHERE period.company_id = settings.company_id AND period.status = 'SCHEDULED'
          AND period.end_date >= $1::date AND period.cutoff_date >= $1::date
          AND (settings.opening_period_start IS NULL OR period.start_date >= settings.opening_period_start)
        ORDER BY period.start_date LIMIT 1
      ) upcoming ON true
      WHERE settings.status = 'ACTIVE' AND EXISTS (
        SELECT 1 FROM payroll_grade_revisions r WHERE r.company_id = settings.company_id
          AND r.state = 'APPROVED' AND r.band->>'progressionMonths' IS NOT NULL
      )`,
      [today],
    );
    for (const preparer of preparers) {
      try {
        const membership = await this.companies.getMembershipContext(
          preparer.user_id,
          preparer.company_id,
        );
        if (
          membership.membershipId !== preparer.member_id ||
          !hasPermission(membership.permissions, 'employee_movements:create') ||
          !hasAnyPermission(membership.permissions, [
            'employee_salary:read',
            'payroll:profiles-read',
          ])
        )
          continue;
        const actor: AuthenticatedUser = {
          id: preparer.user_id,
          email: preparer.email,
          scope: 'company',
          userType: 'COMPANY_USER',
          companyId: preparer.company_id,
          companyMembershipId: preparer.member_id,
          employeeId: membership.employeeId ?? undefined,
          roles: membership.roles,
          systemRoles: membership.systemRoles,
          permissions: membership.permissions,
          grants: membership.grants,
          companyModules: membership.modules,
        };
        const due = (
          await this.movements.salaryProgressions(actor, today)
        ).filter((row) => !row.movementId && !row.problem);
        if (!due.length) continue;
        const dates = await this.db.query<
          { employee_id: number; effective_from: string | null }[]
        >(
          `
          SELECT DISTINCT ON (enrollment.employee_id) enrollment.employee_id, upcoming.effective_from
          FROM employee_payroll_enrollments enrollment
          JOIN payroll_settings settings ON settings.company_id = enrollment.company_id
          LEFT JOIN LATERAL (
            SELECT GREATEST($3::date, period.start_date)::text AS effective_from
            FROM payroll_periods period
            WHERE period.company_id = enrollment.company_id AND period.calendar_id = enrollment.calendar_id
              AND period.status = 'SCHEDULED' AND period.end_date >= $3::date AND period.cutoff_date >= $3::date
              AND (settings.opening_period_start IS NULL OR period.start_date >= settings.opening_period_start)
            ORDER BY period.start_date LIMIT 1
          ) upcoming ON true
          WHERE enrollment.company_id = $1 AND enrollment.employee_id = ANY($2::int[]) AND enrollment.status = 'ACTIVE'
            AND enrollment.effective_from <= $3::date AND (enrollment.effective_to IS NULL OR enrollment.effective_to >= $3::date)
          ORDER BY enrollment.employee_id, enrollment.effective_from DESC, enrollment.id DESC`,
          [preparer.company_id, due.map(({ employeeId }) => employeeId), today],
        );
        const datesByEmployee = new Map(
          dates.map(({ employee_id, effective_from }) => [
            employee_id,
            effective_from,
          ]),
        );
        for (const proposal of due) {
          const effectiveFrom = datesByEmployee.has(proposal.employeeId)
            ? datesByEmployee.get(proposal.employeeId)
            : preparer.effective_from;
          if (!effectiveFrom) continue;
          try {
            await this.movements.prepareSalaryProgression(
              actor,
              proposal.employeeId,
              effectiveFrom,
            );
          } catch (error) {
            this.logger.warn(
              `Salary step draft for employee ${proposal.employeeId} deferred (${error instanceof Error ? error.name : 'error'}).`,
            );
          }
        }
      } catch (error) {
        this.logger.warn(
          `Salary step drafts for company ${preparer.company_id} deferred (${error instanceof Error ? error.name : 'error'}).`,
        );
      }
    }
  }
}
