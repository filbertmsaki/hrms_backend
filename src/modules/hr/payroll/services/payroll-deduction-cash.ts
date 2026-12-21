import { BadRequestException, ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type {
  DeductionPaymentEvidenceDto,
  RecordDeductionRemittanceDto,
} from '../dto/employee-deduction.dto';
import type { PayrollRunResult } from '../entities/payroll-run.entity';
import { StatutorySchemeTypeEnum } from '../payroll.enums';
import { PayrollMoney as Money } from './payroll-money.util';
import { payrollBusinessDate } from './payroll-setup.helpers';

type DeductionOrigin =
  | { runId: number; settlementId?: never }
  | { runId?: never; settlementId: number };
type JournalCharge = {
  component_code: string;
  account_id: number;
  account_type: string;
  amount: string;
  payee_name: string;
  payee_reference: string;
  due_day: number;
};

export async function reserveDeductionPayables(
  manager: EntityManager,
  company: number,
  origin: DeductionOrigin,
  result: PayrollRunResult,
) {
  const charges = await manager.query<JournalCharge[]>(
    `
    SELECT p.component_code,p.payee_name,p.payee_reference,p.due_day,j."creditAccountId" AS account_id,g.account_type,
      SUM(j.amount)::text AS amount
    FROM jsonb_to_recordset($2::jsonb) j("componentCode" text,"creditAccountId" int,amount numeric)
    JOIN payroll_deduction_payees p ON p.company_id=$1 AND p.component_code=j."componentCode"
    JOIN payroll_gl_accounts g ON g.company_id=p.company_id AND g.id=j."creditAccountId"
    GROUP BY p.component_code,p.payee_name,p.payee_reference,p.due_day,j."creditAccountId",g.account_type
    HAVING SUM(j.amount) <> 0
  `,
    [company, JSON.stringify(result.journal)],
  );
  const seen = new Set<string>();
  for (const charge of charges) {
    if (
      charge.account_type !== 'LIABILITY' ||
      seen.has(charge.component_code) ||
      Money.toCents(charge.amount) <= 0n
    )
      throw new ConflictException(
        `Reconcile the deduction payable for ${charge.component_code}. Each positive withheld amount needs one liability account.`,
      );
    seen.add(charge.component_code);
  }
  if (!charges.length) return;
  await manager.query(
    `WITH basis AS (
      SELECT p.payment_date AS date FROM payroll_runs r JOIN payroll_periods p ON (r.company_id,r.period_id)=(p.company_id,p.id)
        WHERE r.company_id=$1 AND r.id=$3
      UNION ALL SELECT due_date FROM payroll_exit_settlements WHERE company_id=$1 AND id=$4
    ) INSERT INTO payroll_deduction_payables
    (company_id,employee_id,run_id,settlement_id,component_code,payee_name,payee_reference,due_date,currency,amount,account_id,collected,collected_on)
    SELECT $1,$2,$3,$4,j.component_code,j.payee_name,j.payee_reference,
      LEAST((date_trunc('month',basis.date)+interval '1 month')::date + (j.due_day-1),
            (date_trunc('month',basis.date)+interval '2 months')::date - 1),$5,j.amount,j.account_id,$6,CASE WHEN $6 THEN $8::date END
    FROM jsonb_to_recordset($7::jsonb) j(component_code text,payee_name text,payee_reference text,amount numeric,account_id int,due_day int) CROSS JOIN basis`,
    [
      company,
      result.employeeId,
      origin.runId ?? null,
      origin.settlementId ?? null,
      result.currency,
      origin.runId != null &&
        Money.toCents(result.wageAdjustment?.payable ?? result.netSalary) ===
          0n,
      JSON.stringify(charges),
      payrollBusinessDate(),
    ],
  );
}

export async function collectDeductionPayables(
  manager: EntityManager,
  company: number,
  employeeId: number,
  origin: DeductionOrigin,
  paid: boolean,
  date = payrollBusinessDate(),
) {
  await manager.query(
    `UPDATE payroll_deduction_payables SET collected=$5,collected_on=CASE WHEN $5 THEN $6::date END
    WHERE company_id=$1 AND employee_id=$2 AND (run_id=$3 OR settlement_id=$4) AND collected<>$5`,
    [
      company,
      employeeId,
      origin.runId ?? null,
      origin.settlementId ?? null,
      paid,
      date,
    ],
  );
}

const paidPerPayable = `SELECT SUM(CASE WHEN e.reverses_id IS NULL THEN j.amount ELSE -j.amount END) FROM payroll_deduction_cash_journal j
  JOIN payroll_deduction_cash_entries e ON (e.company_id,e.id)=(j.company_id,j.cash_entry_id)
  WHERE (j.company_id,j.payable_id)=(p.company_id,p.id) AND e.refund_id IS NULL`;
const refundedPerPayable = `SELECT SUM(j.amount) FROM payroll_deduction_cash_journal j
  JOIN payroll_deduction_cash_entries e ON (e.company_id,e.id)=(j.company_id,j.cash_entry_id)
  WHERE (j.company_id,j.payable_id)=(p.company_id,p.id) AND e.refund_id IS NOT NULL`;
const outstandingPayable = `p.amount-COALESCE((${paidPerPayable}),0)-COALESCE((${refundedPerPayable}),0)`;

export async function assertDeductionPayeesCanReverse(
  manager: EntityManager,
  company: number,
  employeeId: number,
  runId: number | null,
  settlementId: number | null,
) {
  const [paid] = await manager.query<{ id: number }[]>(
    `SELECT p.id FROM payroll_deduction_payables p
    WHERE p.company_id=$1 AND p.employee_id=$2 AND (p.run_id=$3 OR p.settlement_id=$4) AND COALESCE((${paidPerPayable}),0)>0 LIMIT 1`,
    [company, employeeId, runId, settlementId],
  );
  if (paid)
    throw new ConflictException(
      'Reverse or reconcile the beneficiary remittance before reversing the salary payment.',
    );
}

export async function deductionPayableRegister(
  manager: EntityManager,
  company: number,
) {
  return manager.query<
    {
      id: number;
      payee_name: string;
      payee_reference: string;
      component_code: string;
      currency: string;
      amount: string;
      collected: boolean;
      due_date: string;
      run_id: number | null;
      settlement_id: number | null;
      employee_id: number;
      employee_no: string;
      remitted: string;
      refunded: string;
      outstanding: string;
    }[]
  >(
    `SELECT p.id,p.payee_name,p.payee_reference,p.component_code,p.currency,p.amount::text,p.collected,p.due_date::text,
       p.run_id,p.settlement_id,p.employee_id,e.employee_no,
       COALESCE((${paidPerPayable}),0)::text AS remitted,
       COALESCE((${refundedPerPayable}),0)::text AS refunded, (${outstandingPayable})::text AS outstanding
     FROM payroll_deduction_payables p JOIN employees e ON (e.company_id,e.id)=(p.company_id,p.employee_id)
     WHERE p.company_id=$1 ORDER BY p.id DESC`,
    [company],
  );
}

export async function deductionCashJournal(
  manager: EntityManager,
  company: number,
) {
  return manager.query<
    {
      id: number;
      reference: string;
      paid_on: string;
      evidence: string;
      refund_id: number | null;
      reverses_id: number | null;
      reversed_by: number | null;
      payee_name: string | null;
      payee_reference: string | null;
      payable_id: number | null;
      debit_account: string;
      credit_account: string;
      currency: string;
      amount: string;
    }[]
  >(
    `SELECT e.id,e.reference,e.paid_on::text,e.evidence,e.refund_id,e.reverses_id,
       r.id AS reversed_by,p.payee_name,p.payee_reference,j.payable_id,d.code AS debit_account,c.code AS credit_account,j.currency,j.amount::text
     FROM payroll_deduction_cash_entries e JOIN payroll_deduction_cash_journal j ON (e.company_id,e.id)=(j.company_id,j.cash_entry_id)
     JOIN payroll_gl_accounts d ON d.id=j.debit_account_id JOIN payroll_gl_accounts c ON c.id=j.credit_account_id
     LEFT JOIN payroll_deduction_payables p ON (p.company_id,p.id)=(j.company_id,j.payable_id)
     LEFT JOIN payroll_deduction_cash_entries r ON r.company_id=e.company_id AND r.reverses_id=e.id
     WHERE e.company_id=$1 ORDER BY e.paid_on DESC,e.id DESC,j.id`,
    [company],
  );
}

function paymentEvidence(dto: DeductionPaymentEvidenceDto) {
  const reference = dto.reference.trim().toUpperCase();
  const evidence = dto.evidence.trim();
  if (!reference || !evidence || dto.paid_on > payrollBusinessDate())
    throw new BadRequestException(
      'Enter a payment reference, proof and a date through today.',
    );
  return { reference, evidence };
}

async function cashAccount(manager: EntityManager, company: number) {
  const [account] = await manager.query<{ id: number }[]>(
    `SELECT a.id FROM payroll_accounting_mappings m
    JOIN payroll_gl_accounts a ON (a.company_id,a.id)=(m.company_id,m.credit_account_id)
    WHERE m.company_id=$1 AND m.posting_event='NET_SALARY_PAYMENT' AND a.status='ACTIVE' AND a.account_type IN ('BANK','ASSET')`,
    [company],
  );
  if (!account)
    throw new ConflictException(
      'Configure an active bank or cash account in the net salary payment mapping.',
    );
  return account.id;
}

async function writeCashEntry(
  manager: EntityManager,
  company: number,
  member: number,
  dto: DeductionPaymentEvidenceDto,
  link?: { refund?: number; reverses?: number },
) {
  const { reference, evidence } = paymentEvidence(dto);
  const [entry] = await manager.query<{ id: number }[]>(
    `INSERT INTO payroll_deduction_cash_entries
    (company_id,reference,evidence,paid_on,recorded_by,refund_id,reverses_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
    [
      company,
      reference,
      evidence,
      dto.paid_on,
      member,
      link?.refund ?? null,
      link?.reverses ?? null,
    ],
  );
  if (!entry)
    throw new ConflictException(
      'This payment or reversal reference is already recorded.',
    );
  return entry.id;
}

export async function recordDeductionRemittance(
  manager: EntityManager,
  company: number,
  member: number,
  dto: RecordDeductionRemittanceDto,
) {
  const { reference, evidence } = paymentEvidence(dto);
  const requested = new Map(
    dto.items.map((item) => [item.payable_id, Money.toCents(item.amount)]),
  );
  if (
    !requested.size ||
    requested.size !== dto.items.length ||
    [...requested.values()].some((value) => value <= 0n)
  )
    throw new BadRequestException(
      'Choose each payable once and enter positive amounts.',
    );
  const [existing] = await manager.query<
    {
      id: number;
      evidence: string;
      paid_on: string;
      refund_id: number | null;
      reverses_id: number | null;
    }[]
  >(
    `
    SELECT id,evidence,paid_on::text,refund_id,reverses_id FROM payroll_deduction_cash_entries WHERE company_id=$1 AND reference=$2`,
    [company, reference],
  );
  if (existing) {
    const saved = await manager.query<{ payable_id: number; amount: string }[]>(
      `SELECT payable_id,amount::text
      FROM payroll_deduction_cash_journal WHERE company_id=$1 AND cash_entry_id=$2`,
      [company, existing.id],
    );
    if (
      !existing.refund_id &&
      !existing.reverses_id &&
      existing.evidence === evidence &&
      existing.paid_on === dto.paid_on &&
      saved.length === requested.size &&
      saved.every(
        (row) => requested.get(row.payable_id) === Money.toCents(row.amount),
      )
    )
      return { id: existing.id };
    throw new ConflictException(
      'This remittance reference belongs to a different payment.',
    );
  }
  const payables = await manager.query<
    {
      id: number;
      account_id: number;
      payee_reference: string;
      payee_name: string;
      currency: string;
      outstanding: string;
    }[]
  >(
    `
    SELECT p.id,p.account_id,p.payee_name,p.payee_reference,p.currency,(${outstandingPayable})::text AS outstanding
    FROM payroll_deduction_payables p WHERE p.company_id=$1 AND p.collected AND p.id=ANY($2::int[])
      AND (p.collected_on IS NULL OR p.collected_on <= $3::date) ORDER BY p.id FOR UPDATE`,
    [company, [...requested.keys()], dto.paid_on],
  );
  if (
    payables.length !== requested.size ||
    new Set(
      payables.map((p) =>
        JSON.stringify([p.payee_reference, p.payee_name, p.currency]),
      ),
    ).size !== 1 ||
    payables.some((p) => requested.get(p.id)! > Money.toCents(p.outstanding))
  )
    throw new ConflictException(
      'Choose collected balances for one beneficiary and currency, and keep each payment within its outstanding balance.',
    );
  const bank = await cashAccount(manager, company);
  const id = await writeCashEntry(manager, company, member, dto);
  for (const payable of payables)
    await manager.query(
      `INSERT INTO payroll_deduction_cash_journal
    (company_id,cash_entry_id,payable_id,debit_account_id,credit_account_id,amount,currency) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        company,
        id,
        payable.id,
        payable.account_id,
        bank,
        Money.fromCents(requested.get(payable.id)!),
        payable.currency,
      ],
    );
  return { id };
}

export async function reverseDeductionRemittance(
  manager: EntityManager,
  company: number,
  member: number,
  originalId: number,
  dto: DeductionPaymentEvidenceDto,
) {
  const [original] = await manager.query<{ paid_on: string }[]>(
    `SELECT paid_on::text FROM payroll_deduction_cash_entries e
    WHERE company_id=$1 AND id=$2 AND refund_id IS NULL AND reverses_id IS NULL AND EXISTS
    (SELECT 1 FROM payroll_deduction_cash_journal j WHERE (j.company_id,j.cash_entry_id)=(e.company_id,e.id) AND payable_id IS NOT NULL)`,
    [company, originalId],
  );
  if (!original || original.paid_on > dto.paid_on)
    throw new BadRequestException(
      'Choose a beneficiary payment and a reversal date on or after its payment date.',
    );
  const id = await writeCashEntry(manager, company, member, dto, {
    reverses: originalId,
  });
  await manager.query(
    `INSERT INTO payroll_deduction_cash_journal
    (company_id,cash_entry_id,payable_id,debit_account_id,credit_account_id,amount,currency)
    SELECT company_id,$3,payable_id,credit_account_id,debit_account_id,amount,currency FROM payroll_deduction_cash_journal
    WHERE company_id=$1 AND cash_entry_id=$2`,
    [company, originalId, id],
  );
  return { id };
}

export async function postDeductionRefund(
  manager: EntityManager,
  company: number,
  member: number,
  dto: DeductionPaymentEvidenceDto & { tax_correction_reference?: string },
  input: {
    refundId: number;
    deductionId: number;
    employeeId: number;
    amount: string;
    currency: string;
    runId: number | null;
    settlementId: number | null;
  },
) {
  const [source] = await manager.query<{ calculation: PayrollRunResult }[]>(
    `
    SELECT r.result AS calculation FROM payroll_runs run CROSS JOIN LATERAL jsonb_array_elements(run.results) r(result)
    WHERE run.company_id=$1 AND run.id=$2 AND (r.result->>'employeeId')::int=$4
    UNION ALL SELECT calculation FROM payroll_exit_settlements WHERE company_id=$1 AND id=$3 AND employee_id=$4`,
    [company, input.runId, input.settlementId, input.employeeId],
  );
  const charge = source?.calculation.employeeDeductions?.find(
    (item) => item.deductionId === input.deductionId,
  );
  const code = charge?.componentCode;
  const accounts = new Set(
    source?.calculation.journal
      .filter((line) => line.componentCode === code)
      .map((line) => line.creditAccountId),
  );
  if (!code || accounts.size !== 1)
    throw new ConflictException(
      'Reconcile the original payroll deduction posting before paying its refund.',
    );
  const taxReference = dto.tax_correction_reference?.trim();
  if (charge?.preTaxAuthority) {
    if (!taxReference)
      throw new BadRequestException(
        'Record the PAYE adjustment or authority review reference for this pre-tax refund.',
      );
    if (
      input.runId &&
      source?.calculation.report?.statutory.some(
        (line) =>
          line.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX &&
          Money.toCents(line.employee_amount) > 0n,
      )
    ) {
      const [correction] = await manager.query<{ id: number }[]>(
        `SELECT correction.id FROM payroll_statutory_corrections correction
        JOIN statutory_schemes s ON (s.company_id,s.code)=(correction.company_id,correction.scheme_code)
        WHERE correction.company_id=$1 AND correction.source_run_id=$2 AND correction.employee_id=$3
          AND correction.status='RECONCILED' AND s.scheme_type='INCOME_TAX'
          AND $4 IN (correction.reconciliation_reference, correction.filing_reference) LIMIT 1`,
        [company, input.runId, input.employeeId, taxReference],
      );
      if (!correction)
        throw new ConflictException(
          'Reconcile the PAYE correction for the original payroll run before paying this pre-tax refund.',
        );
    }
  }
  const [payable] = await manager.query<{ id: number; outstanding: string }[]>(
    `SELECT p.id,(${outstandingPayable})::text AS outstanding
    FROM payroll_deduction_payables p WHERE p.company_id=$1 AND p.employee_id=$2 AND p.component_code=$3
      AND (p.run_id=$4 OR p.settlement_id=$5) FOR UPDATE`,
    [company, input.employeeId, code, input.runId, input.settlementId],
  );
  if (
    payable &&
    Money.toCents(input.amount) > Money.toCents(payable.outstanding)
  )
    throw new ConflictException(
      'Reconcile or reverse the beneficiary payment before refunding a remitted deduction.',
    );
  const bank = await cashAccount(manager, company);
  const entry = await writeCashEntry(manager, company, member, dto, {
    refund: input.refundId,
  });
  await manager.query(
    `INSERT INTO payroll_deduction_cash_journal
    (company_id,cash_entry_id,debit_account_id,credit_account_id,amount,currency,payable_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      company,
      entry,
      [...accounts][0],
      bank,
      input.amount,
      input.currency,
      payable?.id ?? null,
    ],
  );
}
