import { permissionNotBlockedSql } from '../../../common/utils/permission.util';
import { NotificationRecipient } from './events';
import type { EntityManager } from 'typeorm';
import {
  activeRoleAssignmentSql,
  companyWideRoleAssignmentSql,
} from '../../../common/utils/access-grants.util';

type UserLike = {
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
};

export const HR_NOTIFICATION_PERMISSION = 'hr_notifications:receive';

export function findHrAlertRecipients(
  manager: EntityManager,
  companyId: number,
) {
  return findCompanyPermissionRecipients(
    manager,
    companyId,
    HR_NOTIFICATION_PERMISSION,
  );
}

/** Active users holding the permission through a company-wide role. */
export function findCompanyPermissionRecipients(
  manager: EntityManager,
  companyId: number,
  permission: string,
) {
  return manager.query<Array<UserLike & { id: number }>>(
    `SELECT DISTINCT membership.id, account.first_name, account.last_name, account.email
     FROM company_users membership
     JOIN users account ON account.id=membership.user_id AND account.status='active'
     JOIN company_user_roles assignment ON assignment.company_user_id=membership.id
     JOIN roles role ON role.id=assignment.role_id AND role.company_id=membership.company_id
     JOIN permission_role role_link ON role_link."rolesId"=role.id
     JOIN permissions permission ON permission.id=role_link."permissionsId" AND permission.name=$2
     WHERE membership.company_id=$1 AND membership.status='active'
       AND ${permissionNotBlockedSql('membership.id', 'permission.name')}
       AND ${activeRoleAssignmentSql('assignment')}
       AND ${companyWideRoleAssignmentSql('assignment', 'role')}`,
    [companyId, permission],
  );
}

export function findAttendanceBranchHrRecipients(
  manager: EntityManager,
  companyId: number,
  branchId: number | null,
) {
  return manager.query<Array<{ id: number; branchName: string | null }>>(
    `SELECT membership.id, branch.name AS "branchName"
     FROM company_users membership
     JOIN users account ON account.id=membership.user_id AND account.status='active'
     JOIN company_user_roles assignment ON assignment.company_user_id=membership.id
     JOIN roles role ON role.id=assignment.role_id AND role.company_id=membership.company_id
     JOIN permission_role role_link ON role_link."rolesId"=role.id
     JOIN permissions permission ON permission.id=role_link."permissionsId" AND permission.name=ANY($3::text[])
     LEFT JOIN branches branch ON branch.id=$2 AND branch.company_id=membership.company_id
     WHERE membership.company_id=$1 AND membership.status='active'
       AND ${permissionNotBlockedSql('membership.id', 'permission.name')}
       AND ${activeRoleAssignmentSql('assignment')}
       AND (${companyWideRoleAssignmentSql('assignment', 'role')} OR (
         branch.id IS NOT NULL
         AND (assignment.scope_type='branch' OR (assignment.scope_type IS NULL AND (
           role.default_scope_type='branch' OR EXISTS (
             SELECT 1 FROM permission_role scope_link
             JOIN permissions scope ON scope.id=scope_link."permissionsId"
             WHERE scope_link."rolesId"=role.id AND scope.name='data_scope:branch'
           )
         )))
         AND CASE WHEN assignment.scope_type='branch' AND cardinality(assignment.scope_ids)>0
           THEN branch.id=ANY(assignment.scope_ids)
           ELSE EXISTS (
             SELECT 1 FROM company_user_branch_accesses access
             WHERE access.company_user_id=membership.id AND access.branch_id=branch.id
           )
         END
       ))
     GROUP BY membership.id, branch.name
     HAVING count(DISTINCT permission.name)=cardinality($3::text[])`,
    [
      companyId,
      branchId,
      [HR_NOTIFICATION_PERMISSION, 'attendance_summaries:read'],
    ],
  );
}

export function buildNotificationRecipient(
  user: UserLike | null | undefined,
  options?: {
    companyUserId?: number | null;
    employeeId?: number | null;
    branchId?: number | null;
    departmentId?: number | null;
  },
): NotificationRecipient | null {
  const email = user?.email?.trim();
  if (!email) {
    return null;
  }

  const name = `${user?.first_name ?? ''} ${user?.last_name ?? ''}`.trim();
  return {
    companyUserId: options?.companyUserId ?? null,
    employeeId: options?.employeeId ?? null,
    branchId: options?.branchId ?? null,
    departmentId: options?.departmentId ?? null,
    name: name || email,
    email,
  };
}
