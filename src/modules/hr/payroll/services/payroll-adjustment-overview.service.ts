import { ForbiddenException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { CompaniesService } from '../../../companies/companies.service';
import { HrAccessService } from '../../shared/hr-access.service';
import { payrollBusinessDate } from './payroll-setup.helpers';

type Overview = {
  kind: 'Arrears' | 'Recovery';
  currency: string;
  outstanding: string;
  settled: string;
  pending: number;
  disputed: number;
  suspended: number;
  completed: number;
  current: string;
  days_1_30: string;
  days_31_60: string;
  days_61_90: string;
  over_90: string;
};

@Injectable()
export class PayrollAdjustmentOverviewService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly companies: CompaniesService,
  ) {}

  async overview(actor: AuthenticatedUser, assignedCompanies: boolean) {
    const company = this.access.ensureActorCompanyId(actor);
    if (!assignedCompanies)
      return [
        {
          company_id: company,
          company: actor.companyName,
          rows: await this.rows(actor),
        },
      ];
    if (
      !hasPermission(actor.permissions, 'payroll:runs-export') ||
      (await this.access.getAccessibleEmployeeIds(
        narrowActorToPermissions(
          actor,
          ['payroll:arrears-read', 'payroll:runs-export'],
          true,
        ),
      )) !== null
    )
      throw new ForbiddenException(
        'Consolidated reporting requires company-wide payroll export and arrears access.',
      );

    const memberships = await this.companies.listUserCompanies(actor.id);
    const reports: { company_id: number; company: string; rows: Overview[] }[] =
      [];
    for (const membership of memberships) {
      if (
        !hasPermission(membership.permissions, 'payroll:arrears-read') ||
        !hasPermission(membership.permissions, 'payroll:runs-export')
      )
        continue;
      const companyActor: AuthenticatedUser = {
        ...actor,
        companyId: membership.companyId,
        companyName: membership.companyName,
        companyMembershipId: membership.membershipId,
        companyModules: membership.modules,
        employeeId: membership.employeeId ?? undefined,
        roles: membership.roles,
        permissions: membership.permissions,
        grants: membership.grants,
        systemRoles: membership.systemRoles,
        scopeOverrides: undefined,
        narrowedFor: undefined,
        permissionScopeGroups: undefined,
      };
      if (
        (await this.access.getAccessibleEmployeeIds(
          narrowActorToPermissions(
            companyActor,
            ['payroll:arrears-read', 'payroll:runs-export'],
            true,
          ),
        )) !== null
      )
        continue;
      reports.push({
        company_id: membership.companyId,
        company: membership.companyName,
        rows: await this.rows(companyActor),
      });
    }
    return reports;
  }

  private async rows(actor: AuthenticatedUser) {
    const company = this.access.ensureActorCompanyId(actor);
    const arrearsIds = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:arrears-read']),
    );
    const recoveryIds = hasPermission(
      actor.permissions,
      'payroll:deductions-read',
    )
      ? await this.access.getAccessibleEmployeeIds(
          narrowActorToPermissions(actor, ['payroll:deductions-read']),
        )
      : [];
    return this.db.query<Overview[]>(
      `WITH balances AS (
         SELECT 'Arrears' AS kind,a.currency,a.status,p.payment_date AS due_date,
             COALESCE(t.paid,0) AS settled,
             CASE WHEN a.status = 'APPROVED' THEN a.amount - COALESCE(t.paid,0) ELSE 0 END AS outstanding,
             a.status = 'APPROVED' AND a.amount = COALESCE(t.paid,0) AS completed
         FROM payroll_arrears a
         JOIN payroll_periods p ON (p.company_id,p.id) = (a.company_id,a.start_period_id)
         LEFT JOIN LATERAL (
           SELECT SUM(amount) FILTER (WHERE paid) AS paid FROM payroll_arrears_allocation_status t
           WHERE (t.company_id,t.arrears_id) = (a.company_id,a.id)
         ) t ON true
         WHERE a.company_id = $1 AND ($2::int[] IS NULL OR a.employee_id = ANY($2))
         UNION ALL
         SELECT 'Recovery',d.currency,d.status,p.payment_date,COALESCE(b.payroll,0) + COALESCE(b.direct,0),
             CASE WHEN d.approved_by IS NOT NULL AND d.status IN ('APPROVED','SUSPENDED','DISPUTED')
               THEN d.amount - COALESCE(b.payroll,0) - COALESCE(b.direct,0) ELSE 0 END,
             d.status = 'APPROVED' AND d.amount = COALESCE(b.payroll,0) + COALESCE(b.direct,0)
         FROM payroll_employee_deductions d
         JOIN payroll_periods p ON (p.company_id,p.id) = (d.company_id,d.initial_period_id)
         LEFT JOIN payroll_recovery_balances b ON (b.company_id,b.deduction_id) = (d.company_id,d.id)
         WHERE d.company_id = $1 AND ($3::int[] IS NULL OR d.employee_id = ANY($3))
       ) SELECT kind,currency,SUM(outstanding)::text AS outstanding,SUM(settled)::text AS settled,
         (COUNT(*) FILTER (WHERE status = 'SUBMITTED'))::int AS pending,
         (COUNT(*) FILTER (WHERE status = 'DISPUTED'))::int AS disputed,
         (COUNT(*) FILTER (WHERE status = 'SUSPENDED'))::int AS suspended,
         (COUNT(*) FILTER (WHERE completed))::int AS completed,
         COALESCE(SUM(outstanding) FILTER (WHERE $4::date <= due_date),0)::text AS current,
         COALESCE(SUM(outstanding) FILTER (WHERE $4::date - due_date BETWEEN 1 AND 30),0)::text AS days_1_30,
         COALESCE(SUM(outstanding) FILTER (WHERE $4::date - due_date BETWEEN 31 AND 60),0)::text AS days_31_60,
         COALESCE(SUM(outstanding) FILTER (WHERE $4::date - due_date BETWEEN 61 AND 90),0)::text AS days_61_90,
         COALESCE(SUM(outstanding) FILTER (WHERE $4::date - due_date > 90),0)::text AS over_90
       FROM balances GROUP BY kind,currency ORDER BY kind,currency`,
      [company, arrearsIds, recoveryIds, payrollBusinessDate()],
    );
  }
}
