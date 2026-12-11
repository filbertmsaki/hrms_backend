import type { DataSource } from 'typeorm';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import {
  DEFAULT_SCORING_CONFIG,
  scoreMetric,
  type PreviewInput,
} from '../kpi/scorecard-scoring';
import type { KpiReportRow, KpiReportSection } from '../kpi/kpi-report.service';
import type { DevelopmentOverviewDto } from './development-overview.dto';

export function reportSection(
  title: string,
  columns: string[],
  rows: KpiReportRow[],
  note?: string,
): KpiReportSection {
  return { title, columns, rows, note };
}

export function measurements(
  title: string,
  values: Record<string, string | number | null>,
  note?: string,
) {
  return reportSection(
    title,
    ['Measure', 'Value'],
    Object.entries(values).map(([Measure, Value]) => ({ Measure, Value })),
    note,
  );
}

export const rate = (value: number, total: number) =>
  total ? Number(((value * 100) / total).toFixed(2)) : null;
function average(values: Array<number | null>) {
  const valid = values.filter(
    (value): value is number => value !== null && Number.isFinite(value),
  );
  return valid.length
    ? Number(
        (valid.reduce((sum, value) => sum + value, 0) / valid.length).toFixed(
          2,
        ),
      )
    : null;
}

function groups<T>(rows: T[], key: (row: T) => string) {
  const values = new Map<string, T[]>();
  for (const row of rows) {
    const name = key(row);
    const list = values.get(name) ?? [];
    list.push(row);
    values.set(name, list);
  }
  return [...values].sort(([left], [right]) => left.localeCompare(right));
}

type Scope = {
  companyId: number;
  employeeIds: number[] | null;
  departmentOnly?: boolean;
};
const parameters = (scope: Scope, filters: DevelopmentOverviewDto) => [
  scope.companyId,
  filters.from,
  filters.to,
  scope.employeeIds,
  filters.branchId ?? null,
  filters.departmentId ?? null,
  filters.employeeId ?? null,
  filters.status ?? null,
  payrollBusinessDate(),
];

export async function kpiOverview(
  db: DataSource,
  scope: Scope,
  filters: DevelopmentOverviewDto,
) {
  const rows = await db.query<
    Array<
      Pick<PreviewInput, 'type' | 'direction' | 'target' | 'actual'> & {
        id: number;
        state: string;
        completed: boolean;
        overdue: boolean;
        department: string;
        month: string;
      }
    >
  >(
    `SELECT assignment.id, assignment.status AS state, definition.measurement_type AS type, definition.direction,
      approved.actual, target.target, approved.id IS NOT NULL AS completed, period.end_date < $9::date AND
        approved.id IS NULL AND assignment.status = 'active' AS overdue,
      COALESCE(dept.name, 'Unassigned') AS department, to_char(period.end_date, 'YYYY-MM') AS month
    FROM phase1a_kpi_assignments assignment
    JOIN phase1a_kpi_periods period ON period.company_id = assignment.company_id AND period.id = assignment.period_id
    JOIN phase1a_kpi_definition_versions definition ON definition.company_id = assignment.company_id AND definition.id = assignment.definition_version_id
    LEFT JOIN employees employee ON employee.company_id = assignment.company_id AND employee.id = assignment.subject_id AND assignment.subject_type = 'employee'
    LEFT JOIN departments dept ON dept.company_id = assignment.company_id AND dept.id = COALESCE(
      (assignment.organization_snapshot->>'departmentId')::int, CASE WHEN assignment.subject_type = 'department' THEN assignment.subject_id ELSE employee.primary_department_id END)
    LEFT JOIN phase3_kpi_achievements root ON root.company_id = assignment.company_id AND root.assignment_id = assignment.id
    LEFT JOIN phase3_kpi_achievement_revisions approved ON approved.company_id = root.company_id AND approved.achievement_id = root.id
      AND approved.id = root.approved_revision_id AND approved.status = 'approved' AND approved.period_id = period.id
    LEFT JOIN phase1a_kpi_target_revisions target ON target.company_id = approved.company_id AND target.id = approved.target_revision_id AND target.assignment_id = assignment.id
    WHERE assignment.company_id = $1 AND period.start_date <= $3::date AND period.end_date >= $2::date
      AND assignment.status IN ('active','inactive')
      AND ($4::int[] IS NULL OR (assignment.subject_type = 'employee' AND assignment.subject_id = ANY($4)))
      AND ($5::int IS NULL OR $5 = COALESCE((assignment.organization_snapshot->>'branchId')::int,
        CASE WHEN assignment.subject_type = 'branch' THEN assignment.subject_id ELSE employee.primary_branch_id END))
      AND ($6::int IS NULL OR dept.id = $6) AND ($7::int IS NULL OR employee.id = $7)
      AND ($8::text IS NULL OR assignment.status = $8 OR ($8 = 'completed' AND approved.id IS NOT NULL)
        OR ($8 = 'overdue' AND approved.id IS NULL AND assignment.status = 'active' AND period.end_date < $9::date))
      AND (NOT $10::boolean OR assignment.subject_type IN ('branch', 'department'))`,
    [...parameters(scope, filters), scope.departmentOnly ?? false],
  );
  const scored = rows.map(({ id, type, direction, target, actual, ...row }) => {
    const result = target
      ? scoreMetric(
          {
            entryId: id,
            weight: '100',
            required: true,
            type,
            direction,
            target,
            actual,
          },
          DEFAULT_SCORING_CONFIG,
        )
      : null;
    return {
      ...row,
      score:
        result?.scoredAchievement == null
          ? null
          : Number(result.scoredAchievement),
    };
  });
  const totals = (items: typeof scored) => ({
    Assigned: items.length,
    Active: items.filter((row) => row.state === 'active').length,
    Completed: items.filter((row) => row.completed).length,
    Overdue: items.filter((row) => row.overdue).length,
    'Average achievement %': average(items.map((row) => row.score)),
    'Meeting target': items.filter(
      (row) => row.score !== null && row.score >= 100,
    ).length,
    'Below target': items.filter((row) => row.score !== null && row.score < 100)
      .length,
  });
  const columns = Object.keys(totals([]));
  const note =
    'Approved results use the target revision recorded at approval. Standalone achievement uses the default scoring policy and excludes unscorable results from score averages.';
  return [
    measurements('KPI overview', totals(scored), note),
    reportSection(
      'KPI performance by department',
      ['Department', ...columns],
      groups(scored, (row) => row.department).map(([Department, items]) => ({
        Department,
        ...totals(items),
      })),
    ),
    reportSection(
      'KPI trends by period end',
      ['Month', ...columns],
      groups(scored, (row) => row.month).map(([Month, items]) => ({
        Month,
        ...totals(items),
      })),
    ),
  ];
}

export async function appraisalOverview(
  db: DataSource,
  scope: Scope,
  filters: DevelopmentOverviewDto,
) {
  const rows = await db.query<
    Array<{
      employee_id: number;
      status: string;
      overdue: boolean;
      score: string | null;
      rating: string | null;
      department: string;
      month: string;
      plans: number;
    }>
  >(
    `SELECT evaluation.employee_id, evaluation.status,
      COALESCE(CASE WHEN evaluation.status IN ('self_draft','self_returned') THEN cycle.self_deadline
        WHEN evaluation.status IN ('self_submitted','manager_draft') THEN cycle.manager_deadline
        WHEN evaluation.status IN ('manager_submitted','hr_reviewed','approved') THEN cycle.hr_deadline END < $9::date, false) AS overdue,
      CASE WHEN evaluation.status = 'finalized' THEN COALESCE(evaluation.final_snapshot #>> '{composite,score}', evaluation.final_snapshot #>> '{scorecard,overallScore}') END AS score,
      CASE WHEN evaluation.status = 'finalized' THEN COALESCE(evaluation.final_snapshot->>'compositeRating', evaluation.final_snapshot #>> '{scorecard,rating}') END AS rating,
      COALESCE(dept.name, 'Unassigned') AS department, to_char(cycle.end_date, 'YYYY-MM') AS month,
      (SELECT COUNT(*)::int FROM phase4_evaluation_events plan WHERE plan.company_id = evaluation.company_id
        AND plan.evaluation_id = evaluation.id AND plan.action = 'APPROVE_PLAN'
        AND NOT EXISTS (SELECT 1 FROM phase4_evaluation_events closed WHERE closed.company_id = plan.company_id
          AND closed.evaluation_id = plan.evaluation_id AND closed.action = 'CLOSE_PLAN' AND closed.details->>'relatedId' = plan.details->>'relatedId')) AS plans
    FROM phase4_evaluations evaluation
    JOIN phase4_evaluation_cycles cycle ON cycle.company_id = evaluation.company_id AND cycle.id = evaluation.cycle_id
    LEFT JOIN departments dept ON dept.company_id = evaluation.company_id AND dept.id = (evaluation.organization_snapshot->>'departmentId')::int
    WHERE evaluation.company_id = $1 AND cycle.start_date <= $3::date AND cycle.end_date >= $2::date AND evaluation.status <> 'cancelled'
      AND ($4::int[] IS NULL OR evaluation.employee_id = ANY($4))
      AND ($5::int IS NULL OR (evaluation.organization_snapshot->>'branchId')::int = $5)
      AND ($6::int IS NULL OR dept.id = $6) AND ($7::int IS NULL OR evaluation.employee_id = $7)
      AND ($8::text IS NULL OR evaluation.status = $8)
      AND NOT EXISTS (SELECT 1 FROM phase4_evaluations amended WHERE amended.company_id = evaluation.company_id
        AND amended.amended_from_id = evaluation.id AND amended.status = 'finalized')`,
    parameters(scope, filters),
  );
  const totals = (items: typeof rows) => ({
    'Employees under evaluation': new Set(items.map((row) => row.employee_id))
      .size,
    Completed: items.filter((row) => row.status === 'finalized').length,
    Pending: items.filter((row) => row.status !== 'finalized').length,
    Overdue: items.filter((row) => row.overdue).length,
    'Average performance score': average(
      items.map((row) => (row.score === null ? null : Number(row.score))),
    ),
    'Employees with active development support': new Set(
      items.filter((row) => row.plans > 0).map((row) => row.employee_id),
    ).size,
    'Active improvement plans': items.reduce(
      (total, row) => total + row.plans,
      0,
    ),
  });
  const columns = Object.keys(totals([]));
  return [
    measurements('Performance overview', totals(rows)),
    reportSection(
      'Performance by department',
      ['Department', ...columns],
      groups(rows, (row) => row.department).map(([Department, items]) => ({
        Department,
        ...totals(items),
      })),
    ),
    reportSection(
      'Performance trends by cycle end',
      ['Month', ...columns],
      groups(rows, (row) => row.month).map(([Month, items]) => ({
        Month,
        ...totals(items),
      })),
    ),
    reportSection(
      'Finalized rating distribution',
      ['Rating', 'Evaluations'],
      groups(
        rows.filter((row) => row.rating),
        (row) => row.rating!,
      ).map(([Rating, items]) => ({ Rating, Evaluations: items.length })),
    ),
  ];
}
