import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  MigrationPermissionDefinition,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md, decision D8): KPI is
 * authorized by permissions instead of role names. Adds the KPI permissions
 * and grants them so each built-in role keeps exactly its previous KPI
 * capabilities. Custom roles get nothing; admins grant as needed.
 * Definitions and grants frozen from permission-catalog.ts on 2026-12-02.
 */
const KPI_PERMISSIONS: MigrationPermissionDefinition[] = [
  {
    name: 'kpi:administer',
    displayName: 'Administer KPI and performance',
    description:
      'Manage KPI periods, templates, scoring policies, evaluation templates and cycles company-wide',
  },
  {
    name: 'kpi:manage',
    displayName: 'Manage team KPIs',
    description:
      'Create KPI definitions and scorecards, review achievements and proposals within authorized scope',
  },
  {
    name: 'kpi:read',
    displayName: 'Read KPI and performance',
    description:
      'View KPI definitions, templates, scorecards, analytics and reports within authorized scope',
  },
  {
    name: 'kpi:self-service',
    displayName: 'Use personal KPIs',
    description:
      'View own KPIs and scorecards, submit achievements, propose KPIs and complete own evaluations',
  },
  {
    name: 'kpi_analytics:company-read',
    displayName: 'Read company KPI analytics',
    description:
      'View company-wide KPI comparisons, executive analytics and executive reports',
  },
  {
    name: 'kpi_definitions:read-all',
    displayName: 'Read all KPI definitions',
    description:
      'View every KPI definition, including drafts created by other users',
  },
  {
    name: 'kpi_evaluations:manager-review',
    displayName: 'Review evaluations as manager',
    description:
      'Complete or return the manager stage of performance evaluations for reporting employees',
  },
  {
    name: 'kpi_evaluations:hr-review',
    displayName: 'Review evaluations as HR',
    description:
      'Review, approve or return evaluations at the HR stage; eligible as assigned HR reviewer',
  },
  {
    name: 'kpi_evaluations:hr-override',
    displayName: 'Override assigned HR reviewer',
    description: 'Act on HR-stage evaluations assigned to another HR reviewer',
  },
];

const GRANTS: Record<string, string[]> = {
  COMPANY_ADMIN: [
    'kpi:administer',
    'kpi:manage',
    'kpi:read',
    'kpi_analytics:company-read',
    'kpi_definitions:read-all',
    'kpi_evaluations:manager-review',
    'kpi_evaluations:hr-review',
    'kpi_evaluations:hr-override',
    // Personal KPIs were open to company admins before as well.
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
  VIEWER: [
    'kpi:read',
    'kpi_analytics:company-read',
    'kpi_definitions:read-all',
  ],
  EMPLOYEE: ['kpi:self-service'],
};

export class GrantKpiPermissions1798100700000 implements MigrationInterface {
  name = 'GrantKpiPermissions1798100700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, KPI_PERMISSIONS);
    await grantPermissionsToSystemRoles(queryRunner, GRANTS);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(queryRunner, GRANTS);
    await removePermissions(
      queryRunner,
      KPI_PERMISSIONS.map((permission) => permission.name),
    );
  }
}
