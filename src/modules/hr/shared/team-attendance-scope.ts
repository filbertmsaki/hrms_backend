import { buildDashboardEmployeeSubquery } from '../dashboards/dashboard-employee-scope';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import type { HrAccessService } from './hr-access.service';

export async function resolveTeamAttendanceScope(
  hrAccess: HrAccessService,
  actor: AuthenticatedUser,
  permission:
    | 'team_attendance:read'
    | 'manager_self_service:read' = 'team_attendance:read',
) {
  const companyId = hrAccess.ensureActorCompanyId(actor);
  const scope = await hrAccess.resolveTeamAttendanceAccess(actor, permission);
  if ('employeeScope' in scope) {
    return {
      access: scope.access,
      ...buildDashboardEmployeeSubquery(companyId, {}, scope.employeeScope),
    };
  }

  const departmentId = scope.access.department_id;
  return {
    access: scope.access,
    ...buildDashboardEmployeeSubquery(
      companyId,
      { department_id: departmentId ?? undefined },
      {
        companyWide: departmentId !== null,
        actorEmployeeId: null,
        branchIds: [],
        departmentIds: [],
        managerEmployeeId: null,
      },
    ),
  };
}
