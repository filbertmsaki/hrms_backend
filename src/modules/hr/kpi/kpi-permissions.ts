import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../common/utils/permission.util';

/**
 * KPI and performance capabilities (docs/rbac-role-restructure-plan.md, D8).
 * KPI is authorized by these permissions only, never by role names, so
 * custom and merged roles work. Grants: migration 1798100700000.
 */
export const KPI_PERMISSIONS = {
  /** Company KPI administration: periods, templates, policies, cycles. */
  administer: 'kpi:administer',
  /** Team KPI management: scorecards, achievement review, definitions. */
  manage: 'kpi:manage',
  /** Read KPI configuration, scorecards, analytics and reports. */
  read: 'kpi:read',
  /** Personal KPIs, achievements, scorecards and evaluations. */
  selfService: 'kpi:self-service',
  /** Company-wide executive analytics and reports. */
  companyAnalytics: 'kpi_analytics:company-read',
  /** See every KPI definition, including drafts of other creators. */
  definitionsReadAll: 'kpi_definitions:read-all',
  /** Evaluation manager review stage. */
  evaluationManagerReview: 'kpi_evaluations:manager-review',
  /** Evaluation HR review/approval stage; selects HR reviewers. */
  evaluationHrReview: 'kpi_evaluations:hr-review',
  /** Act on HR reviews assigned to another reviewer. */
  evaluationHrOverride: 'kpi_evaluations:hr-override',
  evaluationReadConfidential: 'kpi_evaluations:read-confidential',
  exportReports: 'kpi_reports:export',
  exportOwnReports: 'kpi_reports:export-own',
} as const;

export const kpiCan = (actor: AuthenticatedUser, permission: string) =>
  hasPermission(actor.permissions, permission);
