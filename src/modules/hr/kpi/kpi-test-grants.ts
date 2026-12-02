/**
 * Test support only: the KPI permissions each built-in role receives from
 * migration 1798100700000-GrantKpiPermissions, so specs can describe actors
 * by role while the code under test checks permissions.
 */
const KPI_ROLE_GRANTS: Record<string, string[]> = {
  COMPANY_ADMIN: [
    'kpi:administer',
    'kpi:manage',
    'kpi:read',
    'kpi_analytics:company-read',
    'kpi_definitions:read-all',
    'kpi_evaluations:manager-review',
    'kpi_evaluations:hr-review',
    'kpi_evaluations:hr-override',
    'kpi:self-service',
  ],
  HR_ADMIN: [
    'kpi:administer',
    'kpi:manage',
    'kpi:read',
    'kpi_analytics:company-read',
    'kpi_evaluations:manager-review',
    'kpi_evaluations:hr-review',
    'kpi:self-service',
  ],
  MANAGER: [
    'kpi:manage',
    'kpi:read',
    'kpi_evaluations:manager-review',
    'kpi:self-service',
  ],
  VIEWER: ['kpi:read', 'kpi_analytics:company-read', 'kpi_definitions:read-all'],
  EMPLOYEE: ['kpi:self-service'],
};

export function kpiRolePermissions(roles: readonly string[] = []): string[] {
  return Array.from(new Set(roles.flatMap((role) => KPI_ROLE_GRANTS[role] ?? [])));
}
