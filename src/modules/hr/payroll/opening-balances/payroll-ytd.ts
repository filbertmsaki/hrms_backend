import type { DataSource } from 'typeorm';

type Queryable = Pick<DataSource, 'query'>;
const amounts = [
  'gross',
  'taxable',
  'net',
  'deductions',
  'paye',
  'employee_contributions',
  'employer_contributions',
  'pension_employee',
  'pension_employer',
  'nssf_employee',
  'nssf_employer',
  'psssf_employee',
  'psssf_employer',
  'sdl',
  'wcf',
  'heslb_deducted',
  'non_cash_benefits',
] as const;
type Amount = (typeof amounts)[number];

export type PayrollYtd = Record<Amount, string | null> & {
  employee_id: number;
  currency: string;
  statements: number;
  openingEntries: number;
  partialOpening: boolean;
};
type YtdOptions = {
  from?: string;
  employeeIds?: number[];
  currency?: string;
  openingOnly?: boolean;
  groupCompany?: boolean;
};

export async function openingBalanceV2(db: Queryable, companyId: number) {
  const [settings] = await db.query<{ enabled: boolean }[]>(
    'SELECT opening_balance_v2 AS enabled FROM ob_company_settings WHERE company_id=$1',
    [companyId],
  );
  return settings?.enabled === true;
}

const nativeFields: Partial<Record<Amount, string>> = {
  gross: 'y.gross',
  taxable: 'y.taxable_income',
  net: 'y.net_pay',
  paye: 'y.paye',
  deductions: 'y.gross-y.net_pay',
  employee_contributions: 'y.pension_employee+COALESCE(y.heslb_deducted,0)',
  employer_contributions:
    'COALESCE(y.pension_employer,0)+COALESCE(y.sdl,0)+COALESCE(y.wcf,0)+COALESCE(y.health_insurance_employer,0)',
  pension_employee: 'y.pension_employee',
  pension_employer: 'y.pension_employer',
  nssf_employee:
    "CASE WHEN y.pension_fund='NSSF' THEN y.pension_employee ELSE 0 END",
  nssf_employer:
    "CASE WHEN y.pension_fund='NSSF' THEN y.pension_employer ELSE 0 END",
  psssf_employee:
    "CASE WHEN y.pension_fund='PSSSF' THEN y.pension_employee ELSE 0 END",
  psssf_employer:
    "CASE WHEN y.pension_fund='PSSSF' THEN y.pension_employer ELSE 0 END",
  sdl: 'y.sdl',
  wcf: 'y.wcf',
  heslb_deducted: 'y.heslb_deducted',
  non_cash_benefits: 'y.non_taxable_benefits',
};
const legacyFields: Partial<Record<Amount, string>> = {
  gross: 'COALESCE(migrated.gross,l.amount)',
  taxable: "COALESCE(migrated.taxable,(l.detail#>>'{ytd,taxable}')::numeric)",
  net: "COALESCE(migrated.net,(l.detail#>>'{ytd,net}')::numeric)",
  paye: "COALESCE(migrated.paye,(l.detail#>>'{ytd,paye}')::numeric)",
  deductions:
    "COALESCE(migrated.deductions,(l.detail#>>'{ytd,deductions}')::numeric)",
  employee_contributions:
    "COALESCE(migrated.employee_contributions,(l.detail#>>'{ytd,employee_contributions}')::numeric)",
  employer_contributions:
    "COALESCE(migrated.employer_contributions,(l.detail#>>'{ytd,employer_contributions}')::numeric)",
};
const processedFields: Partial<Record<Amount, string>> = {
  gross: "(j.payload->>'grossSalary')::numeric",
  taxable: "(j.payload#>>'{report,taxableIncome}')::numeric",
  net: "(j.payload->>'netSalary')::numeric",
  deductions: "(j.payload->>'totalDeductions')::numeric",
  employer_contributions: "(j.payload->>'employerContributions')::numeric",
  paye: 'COALESCE(s.paye,lines.paye,0)',
  employee_contributions:
    'COALESCE(s.employee_contributions,lines.contributions,0)',
  pension_employee: 'COALESCE(s.pension_employee,0)',
  pension_employer: 'COALESCE(s.pension_employer,0)',
  nssf_employee: 'COALESCE(s.nssf_employee,0)',
  nssf_employer: 'COALESCE(s.nssf_employer,0)',
  psssf_employee: 'COALESCE(s.psssf_employee,0)',
  psssf_employer: 'COALESCE(s.psssf_employer,0)',
  sdl: 'COALESCE(s.sdl,0)',
  wcf: 'COALESCE(s.wcf,0)',
  heslb_deducted: 'COALESCE(s.heslb_deducted,0)',
  non_cash_benefits: 'COALESCE(lines.non_cash,0)',
};

const selectAmounts = (fields: Partial<Record<Amount, string>>) =>
  amounts
    .map((field) => `${fields[field] ?? 'NULL::numeric'} AS ${field}`)
    .join(',\n');
const statAmount = (side: 'employee' | 'employer', filter: string) =>
  `SUM((line->>'${side}_amount')::numeric) FILTER(WHERE ${filter})`;
const scheme = (code: string) => `line->>'scheme_code'='${code}'`;
const schemeType = (type: string) => `line->>'scheme_type'='${type}'`;

export function getYtd(
  db: Queryable,
  companyId: number,
  employeeId: number,
  year: number,
  upToPeriod: string,
  options?: Omit<YtdOptions, 'employeeIds' | 'groupCompany'>,
) {
  return getYtdForCompany(db, companyId, year, upToPeriod, {
    ...options,
    employeeIds: [employeeId],
  });
}

export function getYtdForCompany(
  db: Queryable,
  companyId: number,
  year: number,
  upToPeriod: string,
  options: YtdOptions = {},
) {
  return db.query<PayrollYtd[]>(
    `
    WITH flags AS (
      SELECT EXISTS (SELECT 1 FROM ob_company_settings WHERE company_id=$1 AND opening_balance_v2) AS enabled
    ), openings AS MATERIALIZED (
      SELECT y.employee_id,b.currency,
        GREATEST(make_date(b.payroll_year,1,1),COALESCE(e.hire_date,make_date(b.payroll_year,1,1))) AS starts,
        b.cutoff_date AS ends,${selectAmounts(nativeFields)}
      FROM ob_employee_ytd_locks slot
      JOIN ob_employee_ytd y ON (y.company_id,y.id)=(slot.company_id,slot.ytd_id)
      JOIN ob_batches b ON (b.company_id,b.id)=(slot.company_id,slot.batch_id)
      JOIN employees e ON (e.company_id,e.id)=(y.company_id,y.employee_id)
      CROSS JOIN flags
      WHERE flags.enabled AND b.company_id=$1 AND b.status='LOCKED' AND b.source<>'MIGRATED'
        AND slot.reversal_batch_id IS NULL
        AND ($4::int[] IS NULL OR y.employee_id=ANY($4)) AND ($5::text IS NULL OR b.currency=$5)
      UNION ALL
      SELECT l.employee_id,l.currency,COALESCE(migrated.coverage_from,(l.detail->>'coverage_from')::date),
        COALESCE(migrated.source_on,l.source_on),${selectAmounts(legacyFields)}
      FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
      CROSS JOIN flags
      LEFT JOIN ob_legacy_ytd_sources migrated ON flags.enabled AND
        (migrated.company_id,migrated.legacy_line_id)=(l.company_id,l.id)
      WHERE l.company_id=$1 AND b.status='POSTED' AND l.kind='YTD'
        AND ($4::int[] IS NULL OR l.employee_id=ANY($4)) AND ($5::text IS NULL OR l.currency=$5)
        AND NOT EXISTS (
          SELECT 1 FROM ob_legacy_ytd_sources mapped JOIN ob_batches reversal
            ON (reversal.company_id,reversal.reverses_batch_id)=(mapped.company_id,mapped.batch_id)
          WHERE flags.enabled AND (mapped.company_id,mapped.legacy_line_id)=(l.company_id,l.id) AND reversal.status='LOCKED'
        )
    ), results AS MATERIALIZED (
      SELECT p.start_date AS starts,p.end_date AS ends,r.id AS run_id,j.payload,
        (j.payload->>'employeeId')::int AS employee_id,j.payload->>'currency' AS currency
      FROM payroll_runs r JOIN payroll_periods p ON (p.company_id,p.id)=(r.company_id,r.period_id)
      CROSS JOIN LATERAL jsonb_array_elements(r.results) j(payload)
      WHERE NOT $6::boolean AND r.company_id=$1 AND r.status='LOCKED'
        AND p.end_date BETWEEN $2::date AND $3::date AND j.payload->>'employeeId' IS NOT NULL
      UNION ALL
      SELECT s.exit_date,s.exit_date,NULL,
        s.calculation || jsonb_build_object('netSalary',s.net_amount::text),s.employee_id,s.currency
      FROM payroll_exit_settlements s
      WHERE NOT $6::boolean AND s.company_id=$1 AND s.status='PAID' AND s.run_id IS NULL AND s.route<>'REGULAR'
        AND s.exit_date BETWEEN $2::date AND $3::date
    ), entries AS (
      SELECT employee_id,currency,true AS opening,starts<$2::date OR ends>$3::date AS partial,
        ${amounts.map((field) => `CASE WHEN starts>=$2::date AND ends<=$3::date THEN ${field} END AS ${field}`).join(',')}
      FROM openings WHERE starts<=$3::date AND ends>=$2::date
      UNION ALL
      SELECT j.employee_id,j.currency,false,false,${selectAmounts(processedFields)}
      FROM results j
      LEFT JOIN LATERAL (
        SELECT ${statAmount('employee', schemeType('INCOME_TAX'))} AS paye,
          ${statAmount('employee', `NOT (${schemeType('INCOME_TAX')})`)} AS employee_contributions,
          ${statAmount('employee', schemeType('PENSION'))} AS pension_employee,
          ${statAmount('employer', schemeType('PENSION'))} AS pension_employer,
          ${statAmount('employee', scheme('NSSF'))} AS nssf_employee,${statAmount('employer', scheme('NSSF'))} AS nssf_employer,
          ${statAmount('employee', scheme('PSSSF'))} AS psssf_employee,${statAmount('employer', scheme('PSSSF'))} AS psssf_employer,
          ${statAmount('employer', schemeType('EMPLOYER_LEVY'))} AS sdl,
          ${statAmount('employer', schemeType('WORKERS_COMPENSATION'))} AS wcf,
          ${statAmount('employee', schemeType('STUDENT_LOAN'))} AS heslb_deducted
        FROM jsonb_array_elements(j.payload#>'{report,statutory}') line
      ) s ON true
      LEFT JOIN LATERAL (
        SELECT SUM((line->>'amount')::numeric) FILTER(WHERE line->>'category'='PAYE') AS paye,
          SUM((line->>'amount')::numeric) FILTER(WHERE line->>'category' IN ('PENSION','HEALTH_INSURANCE','OTHER_STATUTORY')) AS contributions,
          SUM((line->>'amount')::numeric) FILTER(WHERE line->>'category'='NON_CASH_BENEFIT') AS non_cash
        FROM jsonb_array_elements(j.payload->'lines') line
      ) lines ON true
      WHERE ($4::int[] IS NULL OR j.employee_id=ANY($4)) AND ($5::text IS NULL OR j.currency=$5)
        AND NOT EXISTS (SELECT 1 FROM openings o
          WHERE (o.employee_id,o.currency)=(j.employee_id,j.currency) AND o.starts<=j.ends AND o.ends>=j.starts)
      UNION ALL
      SELECT s.employee_id,s.currency,false,false,
        ${selectAmounts({
          gross: 's.gross_salary',
          taxable: 's.taxable_salary',
          net: 's.net_salary',
          deductions: 's.total_deductions',
          employer_contributions: 's.employer_contributions',
          paye: 'COALESCE(lines.paye,0)',
          employee_contributions: 'COALESCE(lines.contributions,0)',
          non_cash_benefits: 'COALESCE(lines.non_cash,0)',
        })}
      FROM published_payslips s
      CROSS JOIN LATERAL (
        SELECT COALESCE(s.statement_start,(s.period||'-01')::date) AS starts,
          COALESCE(s.statement_end,((s.period||'-01')::date+interval '1 month - 1 day')::date) AS ends
      ) span
      LEFT JOIN LATERAL (
        SELECT SUM((line->>'amount')::numeric) FILTER(WHERE line->>'category'='PAYE') AS paye,
          SUM((line->>'amount')::numeric) FILTER(WHERE line->>'category' IN ('PENSION','HEALTH_INSURANCE','OTHER_STATUTORY')) AS contributions,
          SUM((line->>'amount')::numeric) FILTER(WHERE line->>'category'='NON_CASH_BENEFIT') AS non_cash
        FROM jsonb_array_elements(s.lines) line
      ) lines ON true
      WHERE NOT $6::boolean AND s.company_id=$1 AND s.payroll_run_id IS NULL AND s.release_at IS NOT NULL
        AND span.ends BETWEEN $2::date AND $3::date
        AND ($4::int[] IS NULL OR s.employee_id=ANY($4)) AND ($5::text IS NULL OR s.currency=$5)
        AND NOT EXISTS (SELECT 1 FROM openings o
          WHERE (o.employee_id,o.currency)=(s.employee_id,s.currency) AND o.starts<=span.ends AND o.ends>=span.starts)
        AND NOT EXISTS (SELECT 1 FROM results j
          WHERE (j.employee_id,j.currency)=(s.employee_id,s.currency) AND j.starts<=span.ends AND j.ends>=span.starts)
    )
    SELECT CASE WHEN $7::boolean THEN 0 ELSE employee_id END AS employee_id,currency,
      count(*) FILTER (WHERE NOT opening)::int AS statements,
      count(*) FILTER (WHERE opening AND NOT partial)::int AS "openingEntries",
      bool_or(partial) AS "partialOpening",
      ${amounts
        .map(
          (
            field,
          ) => `CASE WHEN count(${field})=count(*) FILTER(WHERE NOT partial)
        THEN SUM(${field})::text END AS ${field}`,
        )
        .join(',')}
    FROM entries GROUP BY CASE WHEN $7::boolean THEN 0 ELSE employee_id END,currency ORDER BY employee_id,currency
  `,
    [
      companyId,
      options.from ?? `${year}-01-01`,
      upToPeriod,
      options.employeeIds ?? null,
      options.currency ?? null,
      options.openingOnly === true,
      options.groupCompany === true,
    ],
  );
}

export async function overlapsNativeOpening(
  db: Queryable,
  companyId: number,
  employeeId: number,
  currency: string,
  start: string,
  end: string,
) {
  const [{ overlap }] = await db.query<{ overlap: boolean }[]>(
    `
    SELECT EXISTS (
      SELECT 1 FROM ob_employee_ytd_locks l
      JOIN ob_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
      JOIN ob_company_settings c ON c.company_id=b.company_id AND c.opening_balance_v2
      JOIN employees e ON (e.company_id,e.id)=(l.company_id,l.employee_id)
      WHERE (l.company_id,l.employee_id,b.currency)=($1,$2,$3) AND l.reversal_batch_id IS NULL
        AND b.source<>'MIGRATED' AND b.status='LOCKED'
        AND b.cutoff_date>=$4::date AND GREATEST(make_date(b.payroll_year,1,1),e.hire_date)<=$5::date
    ) AS overlap`,
    [companyId, employeeId, currency, start, end],
  );
  return overlap;
}
