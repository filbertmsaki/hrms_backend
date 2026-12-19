import { AppDataSource } from '../database/data-source';
import { getYtdForCompany } from '../modules/hr/payroll/opening-balances/payroll-ytd';
import { PayrollMoney } from '../modules/hr/payroll/services/payroll-money.util';

const columns = [
  'gross',
  'basic',
  'taxable',
  'paye',
  'employee_contributions',
  'employer_contributions',
  'deductions',
  'net',
] as const;
type Summary = {
  company_id: number;
  legacy_rows: number;
  copied_rows: number;
  unallocated_rows: number;
};
type Difference = {
  scope: 'EMPLOYEE' | 'COMPANY';
  employee_id: number | null;
  currency: string;
  field: string;
  legacy: string | null;
  migrated: string | null;
};
const reportFields = [
  'gross',
  'taxable',
  'net',
  'deductions',
  'paye',
  'employee_contributions',
  'employer_contributions',
] as const;
type ReportTotals = Record<(typeof reportFields)[number], string | null> & {
  employee_id: number | null;
  currency: string;
};

function compareReportTotals(
  previous: ReportTotals[],
  current: ReportTotals[],
): Difference[] {
  const key = ({ employee_id, currency }: ReportTotals) =>
    `${employee_id ?? 0}:${currency}`;
  const old = new Map(previous.map((row) => [key(row), row]));
  const next = new Map(current.map((row) => [key(row), row]));
  const keys = new Set([...old.keys(), ...next.keys()]);
  return [...keys].flatMap((entry) => {
    const legacy = old.get(entry);
    const migrated = next.get(entry);
    const identity = (legacy ?? migrated)!;
    const employee_id = identity.employee_id || null;
    return reportFields.flatMap((field) => {
      const before = legacy?.[field] ?? null;
      const after = migrated?.[field] ?? null;
      if (before === null && after === null) return [];
      if (
        before !== null &&
        after !== null &&
        PayrollMoney.toCents(before) === PayrollMoney.toCents(after)
      )
        return [];
      return [
        {
          scope:
            employee_id === null ? ('COMPANY' as const) : ('EMPLOYEE' as const),
          employee_id,
          currency: identity.currency,
          field,
          legacy: before,
          migrated: after,
        },
      ];
    });
  });
}

async function main() {
  const [companyInput, yearInput, throughInput] = process.argv.slice(2);
  const company = Number(companyInput);
  const year = Number(yearInput);
  if (
    !Number.isSafeInteger(company) ||
    company <= 0 ||
    !Number.isInteger(year) ||
    year < 1900 ||
    year > 2199
  )
    throw new Error(
      'Usage: reconcile-payroll-opening-balances <company-id> <payroll-year> [as-of YYYY-MM-DD]',
    );
  const through = throughInput ?? `${year}-12-31`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(through) || !through.startsWith(`${year}-`))
    throw new Error('As-of date must be within the requested payroll year.');
  await AppDataSource.initialize();
  try {
    await AppDataSource.transaction('REPEATABLE READ', async (manager) => {
      await manager.query('SET TRANSACTION READ ONLY');
      const [summary] = await manager.query<Summary[]>(
        `
        SELECT $1::int AS company_id,count(*)::int AS legacy_rows,count(mapped.legacy_line_id)::int AS copied_rows,
          count(*) FILTER(WHERE mapped.batch_id IS NOT NULL AND slot.ytd_id IS NULL)::int AS unallocated_rows
        FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
        LEFT JOIN ob_legacy_ytd_sources mapped ON (mapped.company_id,mapped.legacy_line_id)=(l.company_id,l.id)
        LEFT JOIN ob_employee_ytd_locks slot ON (slot.company_id,slot.batch_id,slot.employee_id)=(mapped.company_id,mapped.batch_id,mapped.employee_id)
        WHERE l.company_id=$1 AND l.kind='YTD' AND b.status='POSTED'
          AND l.source_on BETWEEN make_date($2,1,1) AND $3::date`,
        [company, year, through],
      );
      const differences = await manager.query<Difference[]>(
        `
        WITH legacy AS (
          SELECT l.employee_id,l.currency,l.amount AS gross,
            ${columns
              .slice(1)
              .map(
                (field) => `(l.detail#>>'{ytd,${field}}')::numeric AS ${field}`,
              )
              .join(',')}
          FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
          WHERE l.company_id=$1 AND l.kind='YTD' AND b.status='POSTED'
            AND l.source_on BETWEEN make_date($2,1,1) AND $3::date
        ), migrated AS (
          SELECT s.employee_id,b.currency,${columns.map((field) => `s.${field}`).join(',')}
          FROM ob_legacy_ytd_sources s
          JOIN ob_batches b ON (b.company_id,b.id)=(s.company_id,s.batch_id)
          JOIN payroll_opening_obligation_batches original ON (original.company_id,original.id)=(b.company_id,b.legacy_batch_id)
          WHERE s.company_id=$1 AND original.status='POSTED'
            AND s.source_on BETWEEN make_date($2,1,1) AND $3::date
        ), previous AS (
          SELECT CASE WHEN grouping(employee_id)=1 THEN 'COMPANY' ELSE 'EMPLOYEE' END AS scope,
            COALESCE(employee_id,0) AS employee_id,currency,${columns.map((field) => `sum(${field}) AS ${field}`).join(',')}
          FROM legacy GROUP BY GROUPING SETS ((employee_id,currency),(currency))
        ), copied AS (
          SELECT CASE WHEN grouping(employee_id)=1 THEN 'COMPANY' ELSE 'EMPLOYEE' END AS scope,
            COALESCE(employee_id,0) AS employee_id,currency,${columns.map((field) => `sum(${field}) AS ${field}`).join(',')}
          FROM migrated GROUP BY GROUPING SETS ((employee_id,currency),(currency))
        )
        SELECT COALESCE(previous.scope,copied.scope) AS scope,NULLIF(COALESCE(previous.employee_id,copied.employee_id),0) AS employee_id,
          COALESCE(previous.currency,copied.currency) AS currency,diff.field,diff.legacy::text,diff.migrated::text
        FROM previous FULL JOIN copied USING (scope,employee_id,currency)
        CROSS JOIN LATERAL (VALUES
          ${columns.map((field) => `('${field}',previous.${field},copied.${field})`).join(',')}
        ) diff(field,legacy,migrated)
        WHERE diff.legacy IS DISTINCT FROM diff.migrated
        ORDER BY scope,currency,employee_id,field`,
        [company, year, through],
      );
      const previousYtd = await manager.query<ReportTotals[]>(
        `
        WITH entries AS (
          SELECT p.employee_id,p.currency,p.gross_salary AS gross,p.taxable_salary AS taxable,
            p.net_salary AS net,p.total_deductions AS deductions,COALESCE(t.paye,0) AS paye,
            COALESCE(t.contributions,0) AS employee_contributions,p.employer_contributions
          FROM published_payslips p
          LEFT JOIN LATERAL (
            SELECT SUM((line->>'amount')::numeric) FILTER (WHERE line->>'category'='PAYE') AS paye,
              SUM((line->>'amount')::numeric) FILTER
                (WHERE line->>'category' IN ('PENSION','HEALTH_INSURANCE','OTHER_STATUTORY')) AS contributions
            FROM jsonb_array_elements(p.lines) line
          ) t ON true
          WHERE p.company_id=$1 AND p.release_at IS NOT NULL
            AND COALESCE(p.statement_end,((p.period||'-01')::date+interval '1 month - 1 day')::date)
              BETWEEN make_date($2,1,1) AND $3::date
          UNION ALL
          SELECT l.employee_id,l.currency,l.amount,(l.detail#>>'{ytd,taxable}')::numeric,
            (l.detail#>>'{ytd,net}')::numeric,(l.detail#>>'{ytd,deductions}')::numeric,
            (l.detail#>>'{ytd,paye}')::numeric,(l.detail#>>'{ytd,employee_contributions}')::numeric,
            (l.detail#>>'{ytd,employer_contributions}')::numeric
          FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
          WHERE l.company_id=$1 AND l.kind='YTD' AND b.status='POSTED' AND b.cutover_on<=$3::date
            AND l.source_on BETWEEN make_date($2,1,1) AND $3::date
        )
        SELECT employee_id,currency,
          ${reportFields
            .map((field) =>
              field === 'taxable'
                ? 'CASE WHEN count(taxable)=count(*) THEN sum(taxable)::text END AS taxable'
                : `sum(${field})::text AS ${field}`,
            )
            .join(',')}
        FROM entries GROUP BY GROUPING SETS ((employee_id,currency),(currency))
        ORDER BY employee_id NULLS LAST,currency`,
        [company, year, through],
      );
      const employeeYtd = await getYtdForCompany(
        manager,
        company,
        year,
        through,
      );
      const ytd = await getYtdForCompany(manager, company, year, through, {
        groupCompany: true,
      });
      const ytdDifferences = compareReportTotals(previousYtd, [
        ...employeeYtd,
        ...ytd,
      ]);
      console.log(
        JSON.stringify(
          {
            company,
            year,
            through,
            ...summary,
            differences,
            ytdDifferences,
            currentYtd: ytd,
          },
          null,
          2,
        ),
      );
      if (
        differences.length ||
        ytdDifferences.length ||
        summary.legacy_rows !== summary.copied_rows
      )
        process.exitCode = 2;
    });
  } finally {
    await AppDataSource.destroy();
  }
}

void main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
