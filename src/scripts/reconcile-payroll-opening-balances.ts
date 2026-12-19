import { AppDataSource } from '../database/data-source';
import { getYtdForCompany } from '../modules/hr/payroll/opening-balances/payroll-ytd';
import { PayrollMoney } from '../modules/hr/payroll/services/payroll-money.util';

type Difference = {
  scope: 'EMPLOYEE' | 'COMPANY';
  employee_id: number | null;
  currency: string;
  field: string;
  released: string | null;
  processed: string | null;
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
    const released = old.get(entry);
    const processed = next.get(entry);
    const identity = (released ?? processed)!;
    const employee_id = identity.employee_id || null;
    return reportFields.flatMap((field) => {
      const before = released?.[field] ?? null;
      const after = processed?.[field] ?? null;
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
          released: before,
          processed: after,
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
          SELECT o.employee_id,o.currency,o.gross,o.taxable,o.net,o.deductions,o.paye,o.employee_contributions,o.employer_contributions
          FROM ob_reported_payroll_totals o
          WHERE o.company_id=$1 AND o.posted AND o.available_on<=$3::date
            AND o.source_on BETWEEN make_date($2,1,1) AND $3::date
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
            ytdDifferences,
            currentYtd: ytd,
          },
          null,
          2,
        ),
      );
      if (ytdDifferences.length) process.exitCode = 2;
    });
  } finally {
    await AppDataSource.destroy();
  }
}

void main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
