import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';

export const PAYROLL_DATASET = 'PAYROLL_RESULTS';
export const payrollCostDimensions = [
  'branch',
  'department',
  'cost_centre',
] as const;
export const payrollDimensions = [
  'currency',
  'period_start',
  'source_kind',
  ...payrollCostDimensions,
];
export const payrollCostMeasures = [
  'gross_pay',
  'employer_contributions',
  'employer_cost',
];
export const payrollMeasures = [
  'basic_pay',
  ...payrollCostMeasures,
  'taxable_pay',
  'paye',
  'employee_contributions',
  'deductions',
  'net_pay',
  'cash_due',
  'confirmed_cash',
  'cash_difference',
  'wages_held',
  'held_wages_paid',
  'arrears',
  'recoveries',
  'statutory_employee_adjustment',
  'statutory_employer_adjustment',
];

type HistoricalFilters = {
  branchId?: number | null;
  departmentId?: number | null;
  employeeId?: number | null;
};

export function payrollOrganizationFilter(
  params: unknown[],
  scope: HistoricalFilters,
) {
  const matches: string[] = [];
  for (const [id, idColumn, labelColumn, table] of [
    [scope.branchId, 'branch_id', 'branch', 'branches'],
    [scope.departmentId, 'department_id', 'department', 'departments'],
  ] as const) {
    if (!id) continue;
    const binding = '$' + params.push(id);
    matches.push(`(a.${idColumn}=${binding} OR (a.${idColumn} IS NULL AND EXISTS(
      SELECT 1 FROM ${table} d WHERE (d.company_id,d.id)=(a.company_id,${binding}) AND d.name=a.${labelColumn}
        AND (SELECT COUNT(*) FROM ${table} n WHERE n.company_id=d.company_id AND n.name=d.name)=1)))`);
  }
  return matches;
}

export function payrollRegisterWhere(
  params: unknown[],
  scope: HistoricalFilters,
) {
  const predicates: string[] = [];
  if (scope.employeeId)
    predicates.push(`p.employee_id=$${params.push(scope.employeeId)}`);
  const historical = payrollOrganizationFilter(params, scope);
  if (historical.length)
    predicates.push(`EXISTS (SELECT 1 FROM analytics.payroll_report_allocations a
    WHERE (a.company_id,a.source_kind,a.source_id,a.employee_id,a.currency)=(p.company_id,p.source_kind,p.source_id,p.employee_id,p.currency)
      AND ${historical.join(' AND ')})`);
  return predicates;
}

export async function groupPayrollResults(
  db: Pick<DataSource, 'query'>,
  company: number,
  range: { dateFrom: string; dateTo: string },
  scope: HistoricalFilters,
  dimensions: string[],
  measures: string[],
  filters: Record<string, unknown> | undefined,
  limit: number,
) {
  const groups = [...new Set(['currency', ...dimensions])];
  const metrics = [...new Set(measures)];
  if (
    !metrics.length ||
    metrics.some((key) => !payrollMeasures.includes(key)) ||
    groups.some((key) => !payrollDimensions.includes(key))
  )
    throw new BadRequestException(
      'Choose payroll dimensions and at least one payroll measure.',
    );
  const allocate =
    groups.some((dimension) =>
      payrollCostDimensions.some((key) => key === dimension),
    ) || Boolean(scope.branchId || scope.departmentId || filters?.cost_centre);
  if (allocate && metrics.some((key) => !payrollCostMeasures.includes(key)))
    throw new BadRequestException(
      'Branch, department and cost-centre allocations support gross pay, employer contributions and employer cost.',
    );

  const params: unknown[] = [company, range.dateFrom, range.dateTo];
  const alias = allocate ? 'a' : 'p';
  const conditions = [
    `${alias}.company_id=$1`,
    `${alias}.period_start BETWEEN $2::date AND $3::date`,
  ];
  if (scope.employeeId)
    conditions.push(`${alias}.employee_id=$${params.push(scope.employeeId)}`);
  if (allocate) conditions.push(...payrollOrganizationFilter(params, scope));
  const filterFields = {
    currency: 'currency',
    source_kind: 'source_kind',
    cost_centre: 'cost_centre',
  } as const;
  for (const [key, value] of Object.entries(filters ?? {})) {
    if (
      !Object.hasOwn(filterFields, key) ||
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > 120
    )
      throw new BadRequestException(
        'Use a currency, payroll source kind, or cost centre filter.',
      );
    const field = filterFields[key as keyof typeof filterFields];
    conditions.push(`${alias}.${field}=$${params.push(value.trim())}`);
  }
  const groupColumns = groups.map((group) => `${alias}.${group}`);
  const metricColumns = metrics.map((measure) => {
    const column =
      allocate && measure === 'employer_cost'
        ? 'a.gross_pay+a.employer_contributions'
        : `${alias}.${measure}`;
    if (measure === 'taxable_pay')
      return `CASE WHEN COUNT(${column})=COUNT(*) THEN SUM(${column})::text END AS ${measure}`;
    return `SUM(${column})::text AS ${measure}`;
  });
  const table = allocate
    ? 'analytics.payroll_report_allocations'
    : 'analytics.payroll_register';
  const rows = await db.query<Record<string, unknown>[]>(
    `
    SELECT ${groupColumns.join(',')},${metricColumns.join(',')} FROM ${table} ${alias}
    WHERE ${conditions.join(' AND ')} GROUP BY ${groupColumns.join(',')} ORDER BY ${groupColumns.join(',')}
    LIMIT $${params.push(limit + 1)}
  `,
    params,
  );
  if (rows.length > limit)
    throw new BadRequestException(
      'The payroll result exceeds the row limit. Narrow the dates or grouping.',
    );
  return rows;
}
