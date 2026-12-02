import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  MigrationPermissionDefinition,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

/**
 * Role restructure (docs/rbac-role-restructure-plan.md, decision D7): the
 * performance_* permissions belong to a module that was never built. No code
 * checks them and no system role holds them, so they are removed (with any
 * custom-role or direct grants). down() restores the definitions, not grants.
 * Definitions frozen from permission-catalog.ts on 2026-12-02.
 */
const PERFORMANCE_PERMISSIONS: MigrationPermissionDefinition[] = [
  {
    name: 'performance_aggregates:calculate',
    displayName: 'Calculate performance aggregates',
    description:
      'Allow calculating quarterly and annual employee performance aggregates',
  },
  {
    name: 'performance_aggregates:read',
    displayName: 'Read performance aggregates',
    description:
      'Allow viewing quarterly and annual performance aggregates',
  },
  {
    name: 'performance_assignments:create',
    displayName: 'Create performance assignments',
    description:
      'Allow freezing monthly or quarterly KPI assignments for employees',
  },
  {
    name: 'performance_calibration:read',
    displayName: 'Read performance calibration',
    description:
      'Allow viewing department and cross-department appraisal calibration comparisons',
  },
  {
    name: 'performance_competencies:create',
    displayName: 'Create competency templates',
    description:
      'Allow creating competency templates for appraisals',
  },
  {
    name: 'performance_competencies:read',
    displayName: 'Read competency templates',
    description:
      'Allow viewing competency templates and competency appraisal setup',
  },
  {
    name: 'performance_dashboards:read',
    displayName: 'Read performance dashboards',
    description:
      'Allow viewing company performance summaries and dashboards',
  },
  {
    name: 'performance_development_plans:create',
    displayName: 'Create development plans',
    description:
      'Allow creating employee development plans and carry-forward goals',
  },
  {
    name: 'performance_development_plans:read',
    displayName: 'Read development plans',
    description:
      'Allow viewing employee performance development plans',
  },
  {
    name: 'performance_development_plans:update',
    displayName: 'Update development plans',
    description:
      'Allow updating employee development goal progress',
  },
  {
    name: 'performance_feedback_360:invite',
    displayName: 'Invite 360 feedback raters',
    description:
      'Allow inviting peers, subordinates, managers, and stakeholders to give 360 feedback on a review',
  },
  {
    name: 'performance_feedback_360:read',
    displayName: 'Read 360 feedback',
    description:
      'Allow viewing 360 feedback requests and summaries for a performance review',
  },
  {
    name: 'performance_feedback_360:self-read',
    displayName: 'Read own 360 feedback assignments',
    description:
      'Allow employees to view 360 feedback requests assigned to them as a rater',
  },
  {
    name: 'performance_feedback_360:self-submit',
    displayName: 'Submit own 360 feedback',
    description:
      'Allow employees to submit or decline 360 feedback requests assigned to them as a rater',
  },
  {
    name: 'performance_financial_years:create',
    displayName: 'Create performance financial years',
    description:
      'Allow creating performance financial years',
  },
  {
    name: 'performance_financial_years:read',
    displayName: 'Read performance financial years',
    description:
      'Allow viewing performance financial years',
  },
  {
    name: 'performance_kpis:all-read',
    displayName: 'Read all KPI proposals',
    description:
      'Allow HR users to view all company KPI proposals',
  },
  {
    name: 'performance_kpis:assign',
    displayName: 'Assign team KPIs',
    description:
      'Assign KPIs within reporting scope',
  },
  {
    name: 'performance_kpis:review',
    displayName: 'Review KPI proposals',
    description:
      'Allow authorized reviewers to approve, return, or reject KPI proposals',
  },
  {
    name: 'performance_kpis:self-create',
    displayName: 'Create own KPI proposals',
    description:
      'Allow employees to create KPI proposals for open periods',
  },
  {
    name: 'performance_kpis:self-read',
    displayName: 'Read own KPI proposals',
    description:
      'Allow employees to view their own KPI proposals',
  },
  {
    name: 'performance_kpis:self-submit',
    displayName: 'Submit own KPI proposals',
    description:
      'Allow employees to submit a complete weighted KPI set',
  },
  {
    name: 'performance_kpis:self-update',
    displayName: 'Update own KPI proposals',
    description:
      'Allow employees to update draft or returned KPI proposals',
  },
  {
    name: 'performance_kpis:sync',
    displayName: 'Sync system KPI achievements',
    description:
      'Allow recalculating attendance and leave derived KPI achievements',
  },
  {
    name: 'performance_kpis:team-read',
    displayName: 'Read team KPI proposals',
    description:
      'Allow managers to view KPI proposals in their reporting scope',
  },
  {
    name: 'performance_manager:read',
    displayName: 'Read team performance',
    description:
      'Allow managers to view performance data for assigned teams',
  },
  {
    name: 'performance_manager:review',
    displayName: 'Submit manager performance review',
    description:
      'Allow managers to submit review comments and competency ratings',
  },
  {
    name: 'performance_manager:validate',
    displayName: 'Validate team KPI achievements',
    description:
      'Allow managers to validate assigned KPI achievements',
  },
  {
    name: 'performance_periods:activate',
    displayName: 'Activate performance periods',
    description:
      'Allow opening draft performance periods for KPI proposals',
  },
  {
    name: 'performance_periods:close',
    displayName: 'Close performance periods',
    description:
      'Allow locking performance periods against further changes',
  },
  {
    name: 'performance_periods:create',
    displayName: 'Create performance periods',
    description:
      'Allow creating or generating performance periods',
  },
  {
    name: 'performance_periods:read',
    displayName: 'Read performance periods',
    description:
      'Allow viewing performance periods',
  },
  {
    name: 'performance_periods:reopen',
    displayName: 'Reopen KPI cycles',
    description:
      'Reopen locked KPI cycles with a reason',
  },
  {
    name: 'performance_periods:update',
    displayName: 'Update performance periods',
    description:
      'Allow updating draft performance periods',
  },
  {
    name: 'performance_pip:close',
    displayName: 'Close performance improvement plans',
    description:
      'Allow closing completed performance improvement plans',
  },
  {
    name: 'performance_pip:create',
    displayName: 'Create performance improvement plans',
    description:
      'Allow creating performance improvement plans for reviews',
  },
  {
    name: 'performance_pip:read',
    displayName: 'Read performance improvement plans',
    description:
      'Allow viewing performance improvement plans and milestones',
  },
  {
    name: 'performance_pip:review',
    displayName: 'Review performance improvement milestones',
    description:
      'Allow reviewing performance improvement plan milestones',
  },
  {
    name: 'performance_plans:create',
    displayName: 'Create performance plans',
    description:
      'Allow assigning employee performance plans',
  },
  {
    name: 'performance_plans:read',
    displayName: 'Read performance plans',
    description:
      'Allow viewing employee performance plans',
  },
  {
    name: 'performance_rating_scales:create',
    displayName: 'Create performance rating scales',
    description:
      'Allow creating performance rating scales',
  },
  {
    name: 'performance_rating_scales:read',
    displayName: 'Read performance rating scales',
    description:
      'Allow viewing performance rating scales',
  },
  {
    name: 'performance_reports:export',
    displayName: 'Export performance reports',
    description:
      'Allow exporting performance reports as CSV, Excel, PDF, or JSON',
  },
  {
    name: 'performance_reports:read',
    displayName: 'Read performance reports',
    description:
      'Allow viewing the performance report catalog',
  },
  {
    name: 'performance_reports:open',
    displayName: 'View KPI and performance reports',
    description:
      'Allow viewing KPI and performance analytics reports',
  },
  {
    name: 'performance_reviews:appeal',
    displayName: 'Submit performance appeals',
    description:
      'Allow employees to appeal their own published performance reviews',
  },
  {
    name: 'performance_reviews:appeal-review',
    displayName: 'Review performance appeals',
    description:
      'Allow HR or management to view and handle performance appeals',
  },
  {
    name: 'performance_reviews:approve',
    displayName: 'Approve performance reviews',
    description:
      'Allow HR to approve and publish performance reviews',
  },
  {
    name: 'performance_reviews:moderate',
    displayName: 'Moderate performance reviews',
    description:
      'Allow moderated score adjustments for performance reviews',
  },
  {
    name: 'performance_reviews:reopen',
    displayName: 'Reopen performance reviews',
    description:
      'Allow reopening published performance reviews into a new revision',
  },
  {
    name: 'performance_reviews:self-review',
    displayName: 'Submit performance self review',
    description:
      'Allow employees to submit their own performance review',
  },
  {
    name: 'performance_reviews:workflow-action',
    displayName: 'Action performance review workflow',
    description:
      'Allow assigned approvers to approve, return, or reject appraisal workflow steps',
  },
  {
    name: 'performance_reviews:workflow-read',
    displayName: 'Read performance review workflow',
    description:
      'Allow viewing approval progress for appraisal workflows',
  },
  {
    name: 'performance_scorecards:create',
    displayName: 'Create performance scorecards',
    description:
      'Allow creating configurable appraisal scorecard components and weights',
  },
  {
    name: 'performance_scorecards:read',
    displayName: 'Read performance scorecards',
    description:
      'Allow viewing configurable appraisal scorecard components and weights',
  },
  {
    name: 'performance_self_service:read',
    displayName: 'Read own performance',
    description:
      'Allow employees to view their own performance records',
  },
  {
    name: 'performance_self_service:update',
    displayName: 'Update own KPI achievements',
    description:
      'Allow employees to update their own KPI achievements',
  },
  {
    name: 'performance_workflows:create',
    displayName: 'Create performance workflows',
    description:
      'Allow creating configurable appraisal workflow approval chains',
  },
  {
    name: 'performance_workflows:read',
    displayName: 'Read performance workflows',
    description:
      'Allow viewing configurable appraisal workflow approval chains',
  },
];

export class RemoveUnusedPerformancePermissions1798100500000 implements MigrationInterface {
  name = 'RemoveUnusedPerformancePermissions1798100500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(
      queryRunner,
      PERFORMANCE_PERMISSIONS.map((permission) => permission.name),
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, PERFORMANCE_PERMISSIONS);
  }
}
