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
  return manager.query<Array<UserLike & { id: number }>>(
    `SELECT DISTINCT membership.id, account.first_name, account.last_name, account.email
     FROM company_users membership
     JOIN users account ON account.id=membership.user_id AND account.status='active'
     JOIN company_user_roles assignment ON assignment.company_user_id=membership.id
     JOIN roles role ON role.id=assignment.role_id AND role.company_id=membership.company_id
     JOIN permission_role role_link ON role_link."rolesId"=role.id
     JOIN permissions permission ON permission.id=role_link."permissionsId" AND permission.name=$2
     WHERE membership.company_id=$1 AND membership.status='active'
       AND ${activeRoleAssignmentSql('assignment')}
       AND ${companyWideRoleAssignmentSql('assignment', 'role')}`,
    [companyId, HR_NOTIFICATION_PERMISSION],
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
