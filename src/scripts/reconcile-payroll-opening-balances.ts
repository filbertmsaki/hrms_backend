import { AppDataSource } from '../database/data-source';
import { getYtdForCompany } from '../modules/hr/payroll/opening-balances/payroll-ytd';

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
        FROM payroll_cutover_lines l JOIN payroll_cutover_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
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
          FROM payroll_cutover_lines l JOIN payroll_cutover_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
          WHERE l.company_id=$1 AND l.kind='YTD' AND b.status='POSTED'
            AND l.source_on BETWEEN make_date($2,1,1) AND $3::date
        ), migrated AS (
          SELECT s.employee_id,b.currency,${columns.map((field) => `s.${field}`).join(',')}
          FROM ob_legacy_ytd_sources s
          JOIN ob_batches b ON (b.company_id,b.id)=(s.company_id,s.batch_id)
          JOIN payroll_cutover_batches original ON (original.company_id,original.id)=(b.company_id,b.legacy_batch_id)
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
      const ytd = await getYtdForCompany(manager, company, year, through, {
        groupCompany: true,
      });
      console.log(
        JSON.stringify(
          { company, year, through, ...summary, differences, currentYtd: ytd },
          null,
          2,
        ),
      );
      if (differences.length || summary.legacy_rows !== summary.copied_rows)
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
