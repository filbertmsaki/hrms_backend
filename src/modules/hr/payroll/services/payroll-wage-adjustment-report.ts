import { Workbook } from 'exceljs';
import type { EntityManager } from 'typeorm';
import { PayrollMoney } from './payroll-money.util';

type Adjustment = {
  id: number;
  period_id: number;
  period: string;
  employee_no: string | null;
  employee: string;
  currency: string;
  reference: string;
  reason: string;
  authority_reference: string;
  evidence_id: number | null;
  requested_by: number;
  decided_by: number | null;
  decided_at: Date | null;
  decision_reason: string | null;
  status: string;
  source_hold_id: number | null;
  source_reference: string | null;
  source_period: string | null;
  original_net: string | null;
  posted_amount: string | null;
  paid_amount: string;
  review_on: string | null;
  reviewed_on: string | null;
  release_due_on: string | null;
  employee_notice_on: string | null;
  employee_notice_reference: string | null;
  direct_release: boolean;
  policy_code: string | null;
};

type Payment = {
  adjustment_id: number;
  reference: string;
  date: string;
  kind: string;
  reverses_id: number | null;
  amount: string;
  debit_account: string | null;
  credit_account: string | null;
};

const cents = (value: string | null | undefined) => PayrollMoney.toCents(value);
const excelAmount = (value: bigint) => {
  const decimal = PayrollMoney.fromCents(value);
  return value > 999_999_999_999_999n || value < -999_999_999_999_999n
    ? decimal
    : Number(decimal);
};

export async function wageAdjustmentWorkbook(
  manager: EntityManager,
  companyId: number,
  periodId: number,
) {
  const rows = await manager.query<Adjustment[]>(
    `SELECT a.id, a.period_id, p.name AS period,
       COALESCE(result.data #>> '{report,identity,number}', e.employee_no) AS employee_no,
       COALESCE(result.data #>> '{report,identity,name}', concat_ws(' ', e.first_name, e.middle_name, e.last_name)) AS employee,
       a.currency, a.reference, a.reason, a.authority_reference, a.evidence_id, a.requested_by, a.decided_by,
       a.decided_at, a.decision_reason, a.status, a.source_hold_id, h.reference AS source_reference,
       hp.name AS source_period,result.data->>'netSalary' AS original_net,a.posted_amount,a.paid_amount,
       a.review_on::text,a.reviewed_on::text,a.release_due_on::text,a.employee_notice_on::text,
       a.employee_notice_reference,a.direct_release,policy.code AS policy_code
     FROM payroll_wage_adjustments a
     JOIN employees e ON e.company_id = a.company_id AND e.id = a.employee_id
     JOIN payroll_periods p ON p.company_id = a.company_id AND p.id = a.period_id
     LEFT JOIN payroll_wage_adjustments h ON h.company_id = a.company_id AND h.id = a.source_hold_id
     LEFT JOIN payroll_periods hp ON hp.company_id = h.company_id AND hp.id = h.period_id
     LEFT JOIN payroll_wage_hold_policies policy ON (policy.company_id,policy.id)=(a.company_id,a.policy_id)
     LEFT JOIN payroll_runs run ON run.company_id = a.company_id AND run.id = COALESCE(h.run_id, a.run_id)
     LEFT JOIN LATERAL (
       SELECT data FROM jsonb_array_elements(run.results) AS items(data)
       WHERE data ->> 'employeeId' = a.employee_id::text AND data ->> 'currency' = a.currency
     ) result ON true
     WHERE a.company_id = $1 ORDER BY p.start_date, a.id`,
    [companyId],
  );
  const payments = await manager.query<Payment[]>(
    `WITH releases AS (
       SELECT a.id, a.run_id, a.currency, 'salary:' || a.employee_id AS target, a.posted_amount,
         (result.data ->> 'netSalary')::numeric - COALESCE((result.data #>> '{wageAdjustment,hold,amount}')::numeric, 0)
         + COALESCE(SUM(a.posted_amount) OVER (PARTITION BY a.run_id, a.employee_id, a.currency ORDER BY a.id
           ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS prior_amount
       FROM payroll_wage_adjustments a
       JOIN payroll_runs run ON run.company_id = a.company_id AND run.id = a.run_id
       CROSS JOIN LATERAL jsonb_array_elements(run.results) AS result(data)
       WHERE a.company_id = $1 AND a.source_hold_id IS NOT NULL
         AND result.data ->> 'employeeId' = a.employee_id::text AND result.data ->> 'currency' = a.currency
     ), running AS (
       SELECT e.*, SUM(e.amount) OVER (PARTITION BY e.run_id, e.target, e.currency ORDER BY e.id) AS cumulative
       FROM payroll_settlement_entries e WHERE e.company_id = $1 AND EXISTS (
         SELECT 1 FROM releases r WHERE r.run_id = e.run_id AND r.target = e.target AND r.currency = e.currency
       )
     )
     SELECT r.id AS adjustment_id, e.reference, e.settlement_date::text AS date, e.kind, e.reverses_id,
       LEAST(r.posted_amount, GREATEST(0, e.cumulative - r.prior_amount))
       - LEAST(r.posted_amount, GREATEST(0, e.cumulative - e.amount - r.prior_amount)) AS amount,
       NULL::varchar AS debit_account,NULL::varchar AS credit_account,e.id AS payment_id
     FROM releases r JOIN running e ON e.run_id = r.run_id AND e.target = r.target AND e.currency = r.currency
     UNION ALL
     SELECT r.release_id,r.reference,r.paid_on::text,
       CASE WHEN r.failed THEN 'FAILED' WHEN r.reversed_id IS NOT NULL THEN 'REVERSAL' ELSE 'SETTLEMENT' END,
       r.reversed_id,CASE WHEN r.failed THEN 0 WHEN r.reversed_id IS NOT NULL THEN -r.amount ELSE r.amount END,
       r.debit_account,r.credit_account,r.id
     FROM payroll_wage_release_receipts r WHERE r.company_id=$1
     ORDER BY adjustment_id,date,payment_id`,
    [companyId],
  );

  const book = new Workbook();
  const register = (
    name: string,
    headings: string[],
    data: Iterable<unknown[]>,
  ) => {
    const sheet = book.addWorksheet(name, {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = headings.map((heading) => ({
      header: heading,
      width: Math.max(18, heading.length + 4),
    }));
    sheet.getRow(1).font = { bold: true };
    for (const cells of data) sheet.addRow(cells);
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: headings.length },
    };
  };

  const holdPayments = new Map<number, bigint>();
  const releases = rows.filter((row) => row.source_hold_id !== null);
  for (const row of releases) {
    const id = row.source_hold_id!;
    holdPayments.set(id, (holdPayments.get(id) ?? 0n) + cents(row.paid_amount));
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  const evidence = (row: Adjustment) => [
    row.reason,
    row.authority_reference,
    row.evidence_id,
    row.status,
    row.requested_by,
    row.decided_by,
    row.decided_at?.toISOString(),
    row.decision_reason,
    row.policy_code,
    row.review_on,
    row.reviewed_on,
    row.release_due_on,
    row.employee_notice_on,
    row.employee_notice_reference,
  ];
  const evidenceColumns = [
    'Reason',
    'Evidence reference',
    'Verified document ID',
    'Approval status',
    'Requested by',
    'Decided by',
    'Decision timestamp (UTC)',
    'Decision reason',
    'Approved hold rule',
    'Review due',
    'Reviewed on',
    'Release due',
    'Employee notice delivered',
    'Employee notice reference',
  ];
  const holdColumns = [
    'Employee number',
    'Employee',
    'Original payroll period',
    'Hold reference',
    'Currency',
    'Original net pay',
    'Held',
    'Released and paid',
    'Outstanding',
    'Balance status',
    ...evidenceColumns,
  ];
  const holds = rows
    .filter((row) => row.source_hold_id === null)
    .map((row) => {
      const held = cents(row.posted_amount);
      const paid = holdPayments.get(row.id) ?? 0n;
      const outstanding = held - paid;
      const status = !row.posted_amount
        ? 'Unposted'
        : !outstanding
          ? 'Fully released'
          : paid
            ? 'Partially released'
            : 'Held';
      return {
        row,
        held,
        paid,
        outstanding,
        status,
        cells: [
          row.employee_no,
          row.employee,
          row.period,
          row.reference,
          row.currency,
          row.original_net === null
            ? null
            : excelAmount(cents(row.original_net)),
          excelAmount(held),
          excelAmount(paid),
          excelAmount(outstanding),
          status,
          ...evidence(row),
        ],
      };
    });
  register(
    'Salary Hold Register',
    holdColumns,
    holds.map(({ cells }) => cells),
  );
  register(
    'Outstanding Held Salary',
    holdColumns,
    holds.filter((item) => item.outstanding > 0n).map(({ cells }) => cells),
  );
  register(
    'Fully Released Salary',
    holdColumns,
    holds
      .filter((item) => item.status === 'Fully released')
      .map(({ cells }) => cells),
  );
  register(
    'Partially Released Salary',
    holdColumns,
    holds
      .filter((item) => item.status === 'Partially released')
      .map(({ cells }) => cells),
  );
  const releaseColumns = [
    'Employee number',
    'Employee',
    'Original payroll period',
    'Original hold reference',
    'Release payroll period',
    'Release reference',
    'Currency',
    'Posted',
    'Paid',
    'Unpaid',
    ...evidenceColumns,
    'Release route',
  ];
  const releaseCells = (row: Adjustment) => [
    row.employee_no,
    row.employee,
    row.source_period,
    row.source_reference,
    row.period,
    row.reference,
    row.currency,
    excelAmount(cents(row.posted_amount)),
    excelAmount(cents(row.paid_amount)),
    excelAmount(cents(row.posted_amount) - cents(row.paid_amount)),
    ...evidence(row),
    row.direct_release ? 'Direct Treasury settlement' : 'Payroll',
  ];
  register(
    'Salary Release Register',
    releaseColumns,
    releases.map(releaseCells),
  );
  register(
    'Employee Hold History',
    ['Entry', ...releaseColumns],
    rows.map((row) =>
      row.source_hold_id
        ? ['Release', ...releaseCells(row)]
        : [
            'Hold',
            row.employee_no,
            row.employee,
            row.period,
            row.reference,
            null,
            null,
            row.currency,
            excelAmount(cents(row.posted_amount)),
            null,
            null,
            ...evidence(row),
            null,
          ],
    ),
  );
  register(
    'Release Payment History',
    [
      'Employee number',
      'Employee',
      'Original hold reference',
      'Release payroll period',
      'Release reference',
      'Currency',
      'Payment date',
      'Payment reference',
      'Result',
      'Reversed payment ID',
      'Amount applied',
      'Debit account',
      'Credit account',
    ],
    payments
      .filter(
        (payment) => cents(payment.amount) !== 0n || payment.kind === 'FAILED',
      )
      .map((payment) => {
        const row = byId.get(payment.adjustment_id)!;
        return [
          row.employee_no,
          row.employee,
          row.source_reference,
          row.period,
          row.reference,
          row.currency,
          payment.date,
          payment.reference,
          payment.kind,
          payment.reverses_id,
          excelAmount(cents(payment.amount)),
          payment.debit_account,
          payment.credit_account,
        ];
      }),
  );

  const currencies = [...new Set(rows.map((row) => row.currency))].sort();
  const sum = (values: bigint[]) =>
    values.reduce((total, value) => total + value, 0n);
  const summaryColumns = [
    'Currency',
    'Held',
    'Paid against these holds',
    'Outstanding on these holds',
    'Releases posted',
    'Releases paid',
  ];
  const summary = (byPeriod?: number) =>
    currencies.map((currency) => {
      const matching = (row: Adjustment) =>
        row.currency === currency &&
        (byPeriod === undefined || row.period_id === byPeriod);
      const filtered = holds.filter(({ row }) => matching(row));
      const payouts = releases.filter(matching);
      return [
        currency,
        excelAmount(sum(filtered.map((item) => item.held))),
        excelAmount(sum(filtered.map((item) => item.paid))),
        excelAmount(sum(filtered.map((item) => item.outstanding))),
        excelAmount(sum(payouts.map((row) => cents(row.posted_amount)))),
        excelAmount(sum(payouts.map((row) => cents(row.paid_amount)))),
      ];
    });
  register('Company Hold Summary', summaryColumns, summary());
  register(
    'Payroll Period Hold Summary',
    ['Payroll period ID', ...summaryColumns],
    summary(periodId).map((cells) => [periodId, ...cells]),
  );
  register(
    'Hold Release Reconciliation',
    [
      'Currency',
      'Held',
      'Released and paid',
      'Outstanding',
      'Payment ledger',
      'Payment difference',
    ],
    currencies.map((currency) => {
      const filtered = holds.filter(({ row }) => row.currency === currency);
      const paid = sum(filtered.map((item) => item.paid));
      const ledger = sum(
        payments
          .filter(
            (payment) => byId.get(payment.adjustment_id)?.currency === currency,
          )
          .map((payment) => cents(payment.amount)),
      );
      return [
        currency,
        excelAmount(sum(filtered.map((item) => item.held))),
        excelAmount(paid),
        excelAmount(sum(filtered.map((item) => item.outstanding))),
        excelAmount(ledger),
        excelAmount(paid - ledger),
      ];
    }),
  );
  return Buffer.from(await book.xlsx.writeBuffer());
}
