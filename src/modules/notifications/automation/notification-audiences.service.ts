import { permissionNotBlockedSql } from '../../../common/utils/permission.util';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  activeRoleAssignmentSql,
  companyWideRoleAssignmentSql,
} from '../../../common/utils/access-grants.util';
import { NotificationAudience } from './notification-automation.dto';

export type EmployeeAudience = {
  id: number;
  member_id: number | null;
  manager_id: number | null;
  branch_id: number | null;
  department_id: number | null;
};

const HR_ROLES = ['HR_ADMIN', 'HR_MANAGER', 'HR_OFFICER'];

@Injectable()
export class NotificationAudiencesService {
  constructor(@InjectDataSource() private readonly database: DataSource) {}

  async employee(
    companyId: number,
    employeeId: number | null,
  ): Promise<EmployeeAudience | null> {
    if (!employeeId) return null;
    const [row] = await this.database.query<EmployeeAudience[]>(
      `
      SELECT e.id, e.company_user_id member_id, m.company_user_id manager_id,
        e.primary_branch_id AS branch_id, e.primary_department_id AS department_id
      FROM employees e LEFT JOIN employees m
        ON m.company_id = e.company_id AND m.id = e.reports_to AND m.employment_status = 'active'
      WHERE e.company_id = $1 AND e.id = $2 AND e.employment_status = 'active'
    `,
      [companyId, employeeId],
    );
    return row ?? null;
  }

  async resolve(
    companyId: number,
    audience: NotificationAudience,
    employee: EmployeeAudience | null,
    ownerId: number | null,
    configured: number[],
    permission?: string,
  ): Promise<number[]> {
    const direct: Array<number | null | undefined> = [];
    if (
      ['EMPLOYEE', 'EMPLOYEE_AND_HR', 'EMPLOYEE_HR_AND_MANAGER'].includes(
        audience,
      )
    ) {
      direct.push(employee?.member_id);
    }
    if (audience === 'OWNER') direct.push(ownerId);
    if (['MANAGER', 'EMPLOYEE_HR_AND_MANAGER'].includes(audience)) {
      direct.push(employee?.manager_id);
    }
    const hr = ['HR', 'EMPLOYEE_AND_HR', 'EMPLOYEE_HR_AND_MANAGER'].includes(
      audience,
    );
    const custom = audience === 'CUSTOM';
    const broadcast = ['DEPARTMENT', 'BRANCH', 'COMPANY'].includes(audience);
    if (custom) direct.push(...configured);
    if (!hr && !broadcast && !direct.some((value) => !!value)) return [];

    const rows = await this.database.query<{ id: number }[]>(
      `
      SELECT DISTINCT cu.id FROM company_users cu
      JOIN companies tenant ON tenant.id = cu.company_id AND tenant.status = 'active'
      JOIN users account ON account.id = cu.user_id AND account.status = 'active'
      LEFT JOIN employees e ON e.company_id = cu.company_id AND e.company_user_id = cu.id
        AND e.employment_status = 'active'
      WHERE cu.company_id = $1 AND cu.status = 'active'
        AND ($4::varchar IS NULL OR ${permissionNotBlockedSql('cu.id', '$4::varchar')})
        AND (
          (cu.id = ANY($2::int[]) AND (NOT $3::boolean OR $4::varchar IS NULL OR EXISTS (
            SELECT 1 FROM company_user_roles ar JOIN roles rr ON rr.id = ar.role_id
            JOIN permission_role pr ON pr."rolesId" = rr.id JOIN permissions p ON p.id = pr."permissionsId"
            WHERE ar.company_user_id = cu.id AND p.name = $4
              AND ${activeRoleAssignmentSql('ar', 'workforce_company_today(cu.company_id)')} AND ${companyWideRoleAssignmentSql('ar', 'rr')}
          )))
          OR ($5::boolean AND EXISTS (
            SELECT 1 FROM company_user_roles ar JOIN roles rr ON rr.id = ar.role_id
            WHERE ar.company_user_id = cu.id AND upper(rr.name) = ANY($6::varchar[])
              AND ${activeRoleAssignmentSql('ar', 'workforce_company_today(cu.company_id)')} AND ${companyWideRoleAssignmentSql('ar', 'rr')}
              AND ($4::varchar IS NULL OR EXISTS (
                SELECT 1 FROM permission_role pr JOIN permissions p ON p.id = pr."permissionsId"
                WHERE pr."rolesId" = rr.id AND p.name = $4
              ))
          ))
          OR (e.id IS NOT NULL AND (
            $7::varchar = 'COMPANY' OR
            ($7::varchar = 'BRANCH' AND e.primary_branch_id = $8::int) OR
            ($7::varchar = 'DEPARTMENT' AND e.primary_department_id = $9::int)
          ))
        )
      ORDER BY cu.id
    `,
      [
        companyId,
        direct.filter((value): value is number => !!value),
        custom,
        permission ?? null,
        hr,
        HR_ROLES,
        broadcast ? audience : null,
        employee?.branch_id ?? null,
        employee?.department_id ?? null,
      ],
    );
    return rows.map(({ id }) => id);
  }
}
