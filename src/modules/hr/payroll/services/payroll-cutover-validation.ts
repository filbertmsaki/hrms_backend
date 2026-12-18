import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type {
  CutoverBatchDto,
  CutoverControlDto,
  CutoverLineDto,
  CutoverYtdDto,
} from '../dto/payroll-cutover.dto';
import { monthOf, type LedgerLine } from './payroll-ledger-posting';
import { PayrollMoney as Money } from './payroll-money.util';

const cents = (value: string | null | undefined): bigint =>
  Money.toCents(value);
const money = (value: bigint) => Money.fromCents(value);
const ytdFields = [
  'basic',
  'taxable',
  'paye',
  'employee_contributions',
  'employer_contributions',
  'deductions',
  'net',
] as const;
type ChartAccount = { id: number; account_type: string; status: string };
export type CutoverPeriod = {
  id: number;
  calendar_id: number;
  sequence: number;
  start_on: string;
  end_on: string;
  payment_on: string;
  status: string;
};

export function cutoverTotals(lines: CutoverLineDto[]) {
  const totals = new Map<
    string,
    {
      kind: CutoverControlDto['kind'];
      currency: string;
      count: number;
      amount: bigint;
      ytd?: CutoverYtdDto;
    }
  >();
  for (const line of lines) {
    const key = `${line.kind}:${line.currency}`;
    const total = totals.get(key) ?? {
      kind: line.kind,
      currency: line.currency,
      count: 0,
      amount: 0n,
    };
    if (line.kind !== 'GL' || line.side === 'DEBIT')
      total.amount += cents(line.amount);
    if (line.kind === 'YTD' && line.ytd) {
      const current = line.ytd;
      const previous = total.ytd;
      total.ytd = Object.fromEntries(
        ytdFields.flatMap((field) => {
          if (
            field === 'taxable' &&
            (current.taxable == null || (previous && previous.taxable == null))
          )
            return [];
          return [
            [field, money(cents(previous?.[field]) + cents(current[field]))],
          ];
        }),
      ) as unknown as CutoverYtdDto;
    }
    total.count++;
    totals.set(key, total);
  }
  return [...totals.values()].map((total) => ({
    ...total,
    amount: money(total.amount),
  }));
}

export function cutoverGl(lines: CutoverLineDto[]) {
  const byCurrency = new Map<string, LedgerLine[]>();
  for (const line of lines) {
    if (line.kind !== 'GL' || !line.account_id) continue;
    const journals = byCurrency.get(line.currency) ?? [];
    journals.push({
      account_id: line.account_id,
      debit: line.side === 'DEBIT' ? line.amount : '0.00',
      credit: line.side === 'CREDIT' ? line.amount : '0.00',
      memo: line.source_reference,
    });
    byCurrency.set(line.currency, journals);
  }
  return byCurrency;
}

export function cutoverAccountTotals(
  lines: Pick<LedgerLine, 'account_id' | 'debit' | 'credit'>[],
) {
  const totals = new Map<number, bigint>();
  for (const line of lines)
    totals.set(
      line.account_id,
      (totals.get(line.account_id) ?? 0n) +
        cents(line.debit) -
        cents(line.credit),
    );
  return totals;
}

export async function validateCutover(
  manager: EntityManager,
  companyId: number,
  dto: CutoverBatchDto,
) {
  const issues: string[] = [];
  const seen = new Set<string>();
  const expected = new Map(
    dto.controls.map((control) => [
      `${control.kind}:${control.currency}`,
      control,
    ]),
  );
  const totals = cutoverTotals(dto.lines);
  if (expected.size !== dto.controls.length)
    issues.push('Provide one independent control per type and currency.');
  for (const total of totals) {
    const key = `${total.kind}:${total.currency}`;
    const control = expected.get(key);
    const matchesYtd = ytdFields.every((field) => {
      const observed = total.ytd?.[field];
      const saved = control?.ytd?.[field];
      return observed == null
        ? saved == null
        : saved != null && cents(observed) === cents(saved);
    });
    if (
      !control ||
      control.count !== total.count ||
      cents(control.amount) !== cents(total.amount) ||
      !matchesYtd
    )
      issues.push(
        `${key}: source controls do not match the count or amounts in the file.`,
      );
    expected.delete(key);
  }
  for (const key of expected.keys())
    issues.push(`${key}: the file has no corresponding rows.`);

  const accountIds = [
    ...new Set(
      dto.lines.flatMap((line) => (line.account_id ? [line.account_id] : [])),
    ),
  ];
  const employeeIds = [
    ...new Set(
      dto.lines.flatMap((line) => (line.employee_id ? [line.employee_id] : [])),
    ),
  ];
  const periodIds = [
    ...new Set(
      dto.lines.flatMap((line) =>
        line.start_period_id ? [line.start_period_id] : [],
      ),
    ),
  ];
  const accounts = new Map(
    (
      await manager.query<ChartAccount[]>(
        'SELECT id,account_type,status FROM payroll_gl_accounts WHERE company_id=$1 AND id=ANY($2::int[])',
        [companyId, accountIds],
      )
    ).map((account) => [account.id, account]),
  );
  const employees = new Set(
    (
      await manager.query<{ id: number }[]>(
        'SELECT id FROM employees WHERE company_id=$1 AND id=ANY($2::int[])',
        [companyId, employeeIds],
      )
    ).map(({ id }) => id),
  );
  const periods = new Map(
    (
      await manager.query<CutoverPeriod[]>(
        `
    SELECT id,calendar_id,sequence,start_date::text AS start_on,end_date::text AS end_on,payment_date::text AS payment_on,status
    FROM payroll_periods WHERE company_id=$1 AND id=ANY($2::int[])
  `,
        [companyId, periodIds],
      )
    ).map((period) => [period.id, period]),
  );
  const [
    { posted, locked, starts_on, first_open, financial_month, opening_on },
  ] = await manager.query<
    {
      posted: boolean;
      locked: boolean;
      starts_on: string | null;
      first_open: boolean;
      financial_month: number;
      opening_on: string | null;
    }[]
  >(
    `SELECT
    EXISTS(SELECT 1 FROM payroll_cutover_batches WHERE company_id=$1 AND status='POSTED') AS posted,
    EXISTS(SELECT 1 FROM payroll_runs r JOIN payroll_periods p ON (p.company_id,p.id)=(r.company_id,r.period_id)
      WHERE r.company_id=$1 AND r.status='LOCKED' AND p.end_date >= $2) AS locked,
    (SELECT starts_on::text FROM payroll_ledger_settings WHERE company_id=$1) AS starts_on,
    EXISTS(SELECT 1 FROM payroll_ledger_periods WHERE company_id=$1 AND month_start=$3 AND closed_at IS NULL) AS first_open,
    COALESCE((SELECT financial_year_start_month FROM payroll_settings WHERE company_id=$1),1) AS financial_month,
    (SELECT opening_period_start::text FROM payroll_settings WHERE company_id=$1) AS opening_on`,
    [companyId, dto.cutover_on, monthOf(dto.cutover_on)],
  );
  if (posted) issues.push('This company already has a posted payroll cutover.');
  if (opening_on && opening_on !== dto.cutover_on)
    issues.push('Use the first live date configured in Payroll settings.');
  if (locked)
    issues.push(
      'Payroll is already locked for a period that reaches the proposed cutover date.',
    );
  const journal = cutoverGl(dto.lines);
  if (journal.size && (starts_on !== monthOf(dto.cutover_on) || !first_open))
    issues.push(
      'Open the first internal ledger month for the proposed cutover.',
    );

  const requiredAccounts = new Map<string, Map<number, bigint>>();
  const ytdCoverage = new Map<string, CutoverLineDto[]>();
  for (const line of dto.lines) {
    const issue = (message: string) =>
      issues.push(`${line.source_reference}: ${message}`);
    if (seen.has(line.source_reference))
      issue('The source reference is duplicated.');
    seen.add(line.source_reference);
    if (line.source_on >= dto.cutover_on)
      issue('The source date must precede cutover.');
    if (line.kind !== 'YTD' && cents(line.amount) <= 0n)
      issue('Enter a positive opening balance.');

    if (['YTD', 'HOLD', 'ARREARS', 'RECOVERY'].includes(line.kind)) {
      if (!line.employee_id || !employees.has(line.employee_id))
        issue('Choose an employee belonging to this company.');
    } else if (line.employee_id)
      issue('This balance must be recorded against the company.');
    if (
      ['STATUTORY', 'HOLD', 'ARREARS', 'RECOVERY', 'GL'].includes(line.kind)
    ) {
      const account = line.account_id
        ? accounts.get(line.account_id)
        : undefined;
      if (account?.status !== 'ACTIVE')
        issue('Choose an active GL account belonging to this company.');
      if (line.kind === 'RECOVERY' && account?.account_type !== 'ASSET')
        issue('A recovery requires a receivable account.');
      if (
        ['STATUTORY', 'HOLD', 'ARREARS'].includes(line.kind) &&
        account?.account_type !== 'LIABILITY'
      )
        issue('This balance requires a liability account.');
      if (line.kind !== 'GL' && account) {
        const currencyAccounts =
          requiredAccounts.get(line.currency) ?? new Map<number, bigint>();
        const direction = line.kind === 'RECOVERY' ? 1n : -1n;
        currencyAccounts.set(
          account.id,
          (currencyAccounts.get(account.id) ?? 0n) +
            direction * cents(line.amount),
        );
        requiredAccounts.set(line.currency, currencyAccounts);
      }
    }
    if (['HOLD', 'ARREARS', 'RECOVERY'].includes(line.kind)) {
      const period = line.start_period_id
        ? periods.get(line.start_period_id)
        : undefined;
      if (
        !period ||
        period.start_on < dto.cutover_on ||
        !['SCHEDULED', 'OPEN', 'PROCESSING'].includes(period.status)
      )
        issue(
          'Choose an eligible payroll period starting at or after cutover.',
        );
      if (!line.authority_reference)
        issue('Provide verified case authority or legacy evidence.');
    }
    if (line.kind === 'HOLD' && (!line.due_on || line.due_on < line.source_on))
      issue('Record the original held-wage release deadline.');
    if (line.kind === 'ARREARS' && (!line.earning_code || !line.component_code))
      issue('Choose the original earning and approved arrears component.');
    if (line.kind === 'RECOVERY' && !line.category_id)
      issue('Choose an approved recovery category.');
    if (
      line.kind === 'STATUTORY' &&
      (!line.scheme_code || !line.due_on || !line.authority_reference)
    )
      issue(
        'Record the scheme, deadline and verified statutory liability reference.',
      );
    if (line.kind === 'GL' && !line.side)
      issue('Select debit or credit for each opening journal row.');
    if (
      line.installment != null &&
      (cents(line.installment) <= 0n ||
        cents(line.installment) > cents(line.amount))
    )
      issue(
        'Installments must be positive and cannot exceed the opening balance.',
      );
    if (line.kind === 'YTD') {
      if (
        !line.coverage_from ||
        line.coverage_from > line.source_on ||
        !line.ytd
      )
        issue('Enter the covered payroll dates and YTD figures.');
      if (
        line.coverage_from &&
        (line.coverage_from.slice(0, 4) !== line.source_on.slice(0, 4) ||
          financialYear(line.coverage_from, financial_month) !==
            financialYear(line.source_on, financial_month))
      )
        issue('Split balances across calendar and financial year boundaries.');
      if (
        line.ytd &&
        cents(line.ytd.net) + cents(line.ytd.deductions) !== cents(line.amount)
      )
        issue('Gross pay must equal net pay plus deductions.');
      const key = `${line.employee_id}:${line.currency}`;
      const rows = ytdCoverage.get(key) ?? [];
      rows.push(line);
      ytdCoverage.set(key, rows);
    }
  }
  for (const rows of ytdCoverage.values()) {
    let latest = '';
    for (const row of rows.sort((a, b) =>
      (a.coverage_from ?? a.source_on).localeCompare(
        b.coverage_from ?? b.source_on,
      ),
    )) {
      if ((row.coverage_from ?? row.source_on) <= latest)
        issues.push(
          `${row.source_reference}: opening YTD coverage overlaps another row.`,
        );
      if (row.source_on > latest) latest = row.source_on;
    }
  }
  for (const [currency, lines] of journal) {
    const net = lines.reduce(
      (sum, line) => sum + cents(line.debit) - cents(line.credit),
      0n,
    );
    if (lines.length < 2 || net !== 0n)
      issues.push(`${currency}: opening GL debits must equal credits.`);
  }
  for (const [currency, required] of requiredAccounts) {
    const gl = cutoverAccountTotals(journal.get(currency) ?? []);
    for (const [account, total] of required)
      if (gl.get(account) !== total)
        issues.push(
          `${currency}, GL account ${account}: opening journal does not match the operational balances (${money(total)} net debit).`,
        );
  }

  const sourceIssues = await manager.query<
    { source_reference: string; problem: string }[]
  >(
    `
    WITH input AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS i(kind text,source_reference text,source_on date,
      coverage_from date,employee_id int,account_id int,start_period_id int,category_id int,evidence_id int,
      consent_id int,currency text,scheme_code text,component_code text,earning_code text)),
    sources AS (SELECT i.*,p.payment_date,p.start_date FROM input i
      LEFT JOIN payroll_periods p ON (p.company_id,p.id)=($1,i.start_period_id))
    SELECT i.source_reference, problem.message AS problem FROM sources i
    CROSS JOIN LATERAL (VALUES
      (CASE WHEN i.kind='YTD' AND EXISTS(SELECT 1 FROM published_payslips p WHERE
        (p.company_id,p.employee_id,p.currency)=($1,i.employee_id,i.currency)
        AND COALESCE(p.statement_end,((p.period||'-01')::date+interval '1 month - 1 day')::date)>=i.coverage_from
        AND COALESCE(p.statement_start,(p.period||'-01')::date)<=i.source_on)
        THEN 'Coverage overlaps a prepared or published payslip already in HRMS.' END),
      (CASE WHEN i.kind='YTD' AND EXISTS(SELECT 1 FROM ob_employee_ytd_locks l
        JOIN ob_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
        WHERE (l.company_id,l.employee_id)=($1,i.employee_id) AND l.payroll_year=extract(year FROM i.source_on)
          AND l.reversal_batch_id IS NULL AND b.status='LOCKED' AND b.source<>'MIGRATED')
        THEN 'This employee already has locked opening balances for the year.' END),
      (CASE WHEN (i.kind='HOLD' AND EXISTS(SELECT 1 FROM payroll_wage_adjustments w WHERE w.company_id=$1
        AND w.employee_id=i.employee_id AND w.reference=i.source_reference AND w.status<>'CANCELLED')) OR
        (i.kind='ARREARS' AND EXISTS(SELECT 1 FROM payroll_arrears a WHERE a.company_id=$1 AND a.employee_id=i.employee_id
        AND a.source_reference=i.source_reference AND a.status NOT IN ('CANCELLED','REJECTED'))) OR
        (i.kind='RECOVERY' AND EXISTS(SELECT 1 FROM payroll_employee_deductions d WHERE d.company_id=$1 AND d.employee_id=i.employee_id
        AND d.reference=i.source_reference AND d.status NOT IN ('CANCELLED','REJECTED','WAIVED')))
        THEN 'This employee case already exists in Payroll.' END),
      (CASE WHEN i.kind='STATUTORY' AND NOT EXISTS(SELECT 1 FROM statutory_schemes s WHERE s.company_id=$1 AND s.code=i.scheme_code)
        THEN 'Choose a configured statutory scheme.' END),
      (CASE WHEN i.kind IN ('HOLD','ARREARS','RECOVERY') AND EXISTS(SELECT 1 FROM employee_payroll_enrollments e
        JOIN employee_compensation_versions c ON (c.company_id,c.id)=(e.company_id,e.compensation_version_id)
        JOIN payroll_periods p ON (p.company_id,p.id)=($1,i.start_period_id)
        WHERE (e.company_id,e.employee_id)=($1,i.employee_id) AND e.status='ACTIVE'
        AND e.effective_from<=p.end_date AND (e.effective_to IS NULL OR e.effective_to>=p.start_date)
        AND (e.calendar_id<>p.calendar_id OR c.currency<>i.currency))
        THEN 'The opening case must use the employee’s active payroll calendar and currency.' END),
      (CASE WHEN i.kind='HOLD' AND NOT EXISTS(SELECT 1 FROM payroll_accounting_mappings m WHERE m.company_id=$1
        AND m.posting_event='NET_SALARY_PAYMENT' AND m.debit_account_id=i.account_id)
        THEN 'Use the salary payable account in the net salary payment mapping.' END),
      (CASE WHEN i.kind='ARREARS' AND NOT EXISTS(SELECT 1 FROM payroll_arrears_policies p
        JOIN payroll_settings s ON s.company_id=p.company_id AND s.jurisdiction_code=p.jurisdiction
        JOIN salary_components c ON c.company_id=p.company_id AND c.code=i.component_code
        WHERE p.id=(SELECT latest.id FROM payroll_arrears_policies latest WHERE latest.company_id=$1
          AND latest.jurisdiction=s.jurisdiction_code AND latest.effective_from<=i.payment_date ORDER BY latest.effective_from DESC LIMIT 1)
        AND c.status='ACTIVE' AND c.include_in_gross AND ( (i.earning_code='UNPAID_LEAVE' AND i.component_code='ATTENDANCE_REFUND') OR
          EXISTS(SELECT 1 FROM payroll_arrears_component_treatments t WHERE (t.company_id,t.policy_id,t.earning_code,t.component_code)
            =($1,p.id,i.earning_code,i.component_code)) OR (p.jurisdiction<>'TZ_ZANZIBAR' AND NOT EXISTS(
             SELECT 1 FROM payroll_arrears_component_treatments t WHERE (t.company_id,t.policy_id)=($1,p.id)))))
        THEN 'The period needs the approved statutory arrears treatment and an active earnings component.' END),
      (CASE WHEN i.kind='RECOVERY' AND NOT EXISTS(SELECT 1 FROM payroll_deduction_categories c
        JOIN salary_components sc ON (sc.company_id,sc.code)=(c.company_id,c.component_code)
        JOIN payroll_accounting_mappings m ON m.company_id=c.company_id AND m.component_id=sc.id AND m.posting_event='COMPONENT'
        WHERE (c.company_id,c.id)=($1,i.category_id) AND c.status='APPROVED' AND c.effective_from<=i.start_date
        AND (c.effective_to IS NULL OR c.effective_to>=i.start_date) AND m.credit_account_id=i.account_id
        AND (NOT c.requires_document OR i.evidence_id IS NOT NULL) AND (NOT c.requires_consent OR i.consent_id IS NOT NULL))
        THEN 'Select an approved category with the matching recovery account and required documents.' END),
      (CASE WHEN EXISTS(SELECT 1 FROM unnest(ARRAY[i.evidence_id,i.consent_id]) d(id) WHERE d.id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM documents doc WHERE (doc.company_id,doc.id,doc.entity_id)=($1,d.id,i.employee_id)
          AND lower(doc.entity_type::text)='employee' AND doc.is_verified))
        THEN 'Evidence and consent must be verified documents for this employee.' END)
    ) problem(message) WHERE problem.message IS NOT NULL`,
    [companyId, JSON.stringify(dto.lines)],
  );
  for (const issue of sourceIssues)
    issues.push(`${issue.source_reference}: ${issue.problem}`);
  return { issues, totals, journal, periods };
}

function financialYear(iso: string, month: number) {
  return Number(iso.slice(0, 4)) - Number(Number(iso.slice(5, 7)) < month);
}

export function requireCleanCutover(issues: string[]) {
  if (issues.length)
    throw new BadRequestException({
      message: 'Resolve the cutover validation issues before continuing.',
      issues,
    });
}
