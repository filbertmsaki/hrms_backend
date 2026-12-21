import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { LedgerLineDto } from '../dto/payroll-ledger.dto';
import type { PayrollRunResult } from '../entities/payroll-run.entity';
import { PayrollMoney as Money } from './payroll-money.util';

export const monthOf = (date: string) => date.slice(0, 7) + '-01';
const cents = (value: string | null | undefined): bigint =>
  Money.toCents(value);
const money = (value: bigint) => Money.fromCents(value);
type Dimensions = {
  cost_centre?: string | null;
  branch?: string | null;
  department?: string | null;
  memo?: string | null;
};
export type LedgerLine = Omit<LedgerLineDto, 'cost_centre' | 'memo'> &
  Dimensions;
type Pair = { debit: number; credit: number; amount: string };
type SourcePayload = {
  amount?: string;
  results?: PayrollRunResult[];
  pairs?: Pair[];
  debit?: number | null;
  credit?: number | null;
  debit_code?: string | null;
  credit_code?: string | null;
  reverse_kind?: string;
  reverse_key?: string | null;
  target?: string;
  run_id?: number;
  evidence?: string | null;
  employee_delta?: string;
  employer_delta?: string;
};
export type LedgerSource = {
  company_id: number;
  source_kind: string;
  source_key: string;
  currency: string;
  source_on: string;
  reference: string;
  description: string;
  payload: SourcePayload;
};
type JournalPosting = Omit<LedgerSource, 'payload'> & {
  posting_on: string;
  evidence?: string | null;
  draft_id?: number;
  reverses_id?: number;
  posted_by?: number;
};
export type LedgerJournal = JournalPosting & {
  id: number;
  total: string;
  posted_at: Date;
};
type ChartAccount = {
  id: number;
  code: string;
  name: string;
  account_type: string;
  status: string;
};

export function pair(
  debit: number,
  credit: number,
  amount: bigint,
  dimensions: Dimensions = {},
): LedgerLine[] {
  if (amount === 0n) return [];
  if (!debit || !credit || debit === credit)
    throw new ConflictException(
      'Configure two distinct GL accounts for the source posting.',
    );
  const value = money(amount > 0n ? amount : -amount);
  return [
    {
      account_id: debit,
      debit: amount > 0n ? value : '0.00',
      credit: amount < 0n ? value : '0.00',
      ...dimensions,
    },
    {
      account_id: credit,
      debit: amount < 0n ? value : '0.00',
      credit: amount > 0n ? value : '0.00',
      ...dimensions,
    },
  ];
}

function total(lines: LedgerLine[]) {
  const [debits, credits] = lines.reduce(
    ([d, c], line) => {
      const debit = cents(line.debit);
      const credit = cents(line.credit);
      if (
        debit < 0n ||
        credit < 0n ||
        debit > 0n === credit > 0n ||
        !Number.isSafeInteger(line.account_id)
      )
        throw new BadRequestException(
          'Each journal line needs one positive debit or credit and a valid GL account.',
        );
      return [d + debit, c + credit];
    },
    [0n, 0n],
  );
  if (lines.length < 2 || !debits || debits !== credits)
    throw new BadRequestException(
      'The journal needs equal positive debit and credit totals.',
    );
  return money(debits);
}

export async function validateAccounts(
  manager: EntityManager,
  company: number,
  lines: LedgerLine[],
  active: boolean,
) {
  const amount = total(lines);
  const accounts = await manager.query<ChartAccount[]>(
    'SELECT id,code,name,account_type,status FROM payroll_gl_accounts WHERE company_id=$1 AND id=ANY($2::int[])',
    [company, [...new Set(lines.map(({ account_id }) => account_id))]],
  );
  const byId = new Map(accounts.map((account) => [account.id, account]));
  for (const line of lines) {
    const account = byId.get(line.account_id);
    if (!account || (active && account.status !== 'ACTIVE'))
      throw new ConflictException(
        'The journal references an unavailable or inactive GL account.',
      );
  }
  return { byId, amount };
}

export async function openLedgerPeriod(
  manager: EntityManager,
  company: number,
  date: string,
) {
  const [period] = await manager.query<{ closed_at: Date | null }[]>(
    'SELECT closed_at FROM payroll_ledger_periods WHERE (company_id,month_start)=($1,$2)',
    [company, monthOf(date)],
  );
  if (!period || period.closed_at)
    throw new ConflictException(
      'The posting date needs an open accounting period.',
    );
}

export async function postJournal(
  manager: EntityManager,
  posting: JournalPosting,
  lines: LedgerLine[],
  requireActive = false,
) {
  await openLedgerPeriod(manager, posting.company_id, posting.posting_on);
  const { byId, amount } = await validateAccounts(
    manager,
    posting.company_id,
    lines,
    requireActive,
  );
  const [row] = await manager.query<{ id: number }[]>(
    `
    INSERT INTO payroll_ledger_journals(company_id,month_start,posting_on,source_on,source_kind,source_key,currency,
      reference,description,evidence,total,draft_id,reverses_id,posted_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    ON CONFLICT(company_id,source_kind,source_key,currency) DO NOTHING RETURNING id
  `,
    [
      posting.company_id,
      monthOf(posting.posting_on),
      posting.posting_on,
      posting.source_on,
      posting.source_kind,
      posting.source_key,
      posting.currency,
      posting.reference,
      posting.description,
      posting.evidence ?? null,
      amount,
      posting.draft_id ?? null,
      posting.reverses_id ?? null,
      posting.posted_by ?? null,
    ],
  );
  if (!row) return null;
  await manager.query(
    `
    INSERT INTO payroll_ledger_lines(company_id,journal_id,sequence,account_id,account_code,account_name,account_type,
      debit,credit,cost_centre,branch,department,memo)
    SELECT $1,$2,z.sequence,z.account_id,z.account_code,z.account_name,z.account_type,z.debit,z.credit,
      z.cost_centre,z.branch,z.department,z.memo
    FROM jsonb_to_recordset($3::jsonb) z(sequence int,account_id int,account_code text,account_name text,
      account_type text,debit numeric,credit numeric,cost_centre text,branch text,department text,memo text)
  `,
    [
      posting.company_id,
      row.id,
      JSON.stringify(
        lines.map((line, index) => {
          const account = byId.get(line.account_id)!;
          return {
            ...line,
            sequence: index + 1,
            account_code: account.code,
            account_name: account.name,
            account_type: account.account_type,
          };
        }),
      ),
    ],
  );
  return row.id;
}

export async function journalLines(
  manager: EntityManager,
  company: number,
  journalId: number,
) {
  return manager.query<
    (LedgerLine & {
      account_code: string;
      account_name: string;
      sequence: number;
    })[]
  >(
    `
    SELECT * FROM payroll_ledger_lines WHERE (company_id,journal_id)=($1,$2) ORDER BY sequence
  `,
    [company, journalId],
  );
}

export async function reverseLines(
  manager: EntityManager,
  company: number,
  id: number,
) {
  const lines = await journalLines(manager, company, id);
  if (!lines.length)
    throw new NotFoundException('The original payroll journal was not found.');
  return lines.map((line) => ({
    account_id: line.account_id,
    debit: line.credit,
    credit: line.debit,
    cost_centre: line.cost_centre,
    branch: line.branch,
    department: line.department,
    memo: line.memo,
  }));
}

export async function sourceReversalOriginal(
  manager: EntityManager,
  source: LedgerSource,
) {
  if (!source.payload.reverse_key) return undefined;
  const [original] = await manager.query<{ id: number; posting_on: string }[]>(
    `
    SELECT id,posting_on::text FROM payroll_ledger_journals
    WHERE (company_id,source_kind,source_key,currency)=($1,$2,$3,$4)
  `,
    [
      source.company_id,
      source.payload.reverse_kind,
      source.payload.reverse_key,
      source.currency,
    ],
  );
  return original;
}

function accrualRows(res: PayrollRunResult): LedgerLine[] {
  const dimensions = {
    cost_centre: res.accountingDimensions?.costCentre,
    branch: res.accountingDimensions?.branch,
    department: res.accountingDimensions?.department,
  };
  return res.journal.flatMap((entry) => {
    const amount = cents(entry.amount);
    const allocations = res.organizationalAllocations ?? [];
    const employer = res.lines?.some(
      ({ code, category }) =>
        code === entry.componentCode && category === 'EMPLOYER_CONTRIBUTION',
    );
    const weighted = allocations
      .map((allocation) => ({
        ...allocation,
        weight: cents(
          employer ? allocation.employerContributions : allocation.gross,
        ),
      }))
      .filter(({ weight }) => weight > 0n);
    let remainingWeight = weighted.reduce(
      (sum, { weight }) => sum + weight,
      0n,
    );
    if (!remainingWeight)
      return pair(entry.debitAccountId, entry.creditAccountId, amount, {
        ...dimensions,
        memo: entry.componentCode,
      });
    let remaining = amount;
    return weighted.flatMap((allocation) => {
      const part = (remaining * allocation.weight) / remainingWeight;
      remaining -= part;
      remainingWeight -= allocation.weight;
      return pair(entry.debitAccountId, entry.creditAccountId, part, {
        cost_centre: allocation.costCentre,
        branch: allocation.branch,
        department: allocation.department,
        memo: entry.componentCode,
      });
    });
  });
}

async function remittanceLines(
  manager: EntityManager,
  source: LedgerSource,
  cash: number,
  amount: bigint,
) {
  const { target, run_id } = source.payload;
  const [, scheme, version] = target?.split(':') ?? [];
  const [snapshot] = await manager.query<{ results: PayrollRunResult[] }[]>(
    'SELECT results FROM payroll_runs WHERE (company_id,id)=($1,$2)',
    [source.company_id, run_id],
  );
  const accountIds = new Set<number>();
  for (const result of snapshot?.results ?? []) {
    if (result.currency !== source.currency) continue;
    const liabilities =
      result.report?.statutory.filter(
        ({ scheme_code, version_id }) =>
          scheme_code === scheme && String(version_id ?? 0) === version,
      ) ?? [];
    for (const line of liabilities) {
      for (const [code, value] of [
        [line.employee_component_code, line.employee_amount],
        [line.employer_component_code, line.employer_amount],
      ]) {
        if (!cents(value)) continue;
        const mapping = result.journal.find(
          ({ componentCode }) => componentCode === code,
        );
        if (!mapping)
          throw new ConflictException(
            'Review the statutory remittance GL accounts from the locked run.',
          );
        accountIds.add(mapping.creditAccountId);
      }
    }
  }
  if (accountIds.size !== 1)
    throw new ConflictException(
      'Submit a reviewed journal allocating this remittance across its statutory payable accounts.',
    );
  return pair([...accountIds][0], cash, amount);
}

async function sourcePosting(
  manager: EntityManager,
  source: LedgerSource,
): Promise<{ lines: LedgerLine[]; reverses_id?: number }> {
  const data = source.payload;
  if (source.source_kind === 'STATUTORY_CORRECTION')
    throw new ConflictException(
      'Submit a reviewed journal for the reconciled statutory correction.',
    );
  if (data.reverse_key) {
    const original = await sourceReversalOriginal(manager, source);
    if (!original)
      throw new ConflictException(
        'Post the original accounting source or review the reversal against the opening balances.',
      );
    if (source.source_on < original.posting_on)
      throw new ConflictException(
        'Review the reversal in an open period on or after the original journal posting date.',
      );
    return {
      lines: await reverseLines(manager, source.company_id, original.id),
      reverses_id: original.id,
    };
  }
  if (data.results) return { lines: data.results.flatMap(accrualRows) };
  if (data.pairs)
    return {
      lines: data.pairs.flatMap((line) =>
        pair(line.debit, line.credit, cents(line.amount)),
      ),
    };
  const amount = cents(data.amount);
  if (data.debit && data.credit)
    return { lines: pair(data.debit, data.credit, amount) };
  if (data.debit_code && data.credit_code) {
    const accounts = await manager.query<ChartAccount[]>(
      'SELECT id,code FROM payroll_gl_accounts WHERE company_id=$1 AND code=ANY($2::text[])',
      [source.company_id, [data.debit_code, data.credit_code]],
    );
    const byCode = new Map(accounts.map(({ code, id }) => [code, id]));
    return {
      lines: pair(
        byCode.get(data.debit_code) ?? 0,
        byCode.get(data.credit_code) ?? 0,
        amount,
      ),
    };
  }
  const [mapping] = await manager.query<
    { debit_account_id: number; credit_account_id: number }[]
  >(
    `
    SELECT debit_account_id,credit_account_id FROM payroll_accounting_mappings
    WHERE company_id=$1 AND posting_event='NET_SALARY_PAYMENT'
  `,
    [source.company_id],
  );
  if (!mapping)
    throw new ConflictException(
      'Configure the wage liability and cash accounts in the net salary payment mapping.',
    );
  const cash = mapping.credit_account_id;
  return {
    lines: data.target?.startsWith('statutory:')
      ? await remittanceLines(manager, source, cash, amount)
      : pair(mapping.debit_account_id, cash, amount),
  };
}

export async function synchronizePayrollLedger(
  manager: EntityManager,
  company: number,
  limit = 200,
  only?: { kind: string; key: string },
) {
  const sources = await manager.query<LedgerSource[]>(
    `
    SELECT s.*,s.source_on::text FROM payroll_ledger_sources s
    JOIN payroll_ledger_settings settings ON settings.company_id=s.company_id AND s.source_on>=settings.starts_on
    JOIN payroll_ledger_periods p ON p.company_id=s.company_id AND p.month_start=date_trunc('month',s.source_on)::date
      AND p.closed_at IS NULL
    LEFT JOIN payroll_ledger_issues i ON (i.company_id,i.source_kind,i.source_key,i.currency)=
      (s.company_id,s.source_kind,s.source_key,s.currency)
    WHERE s.company_id=$1 AND ($3::text IS NULL OR (s.source_kind,s.source_key)=($3,$4::text))
      AND NOT EXISTS(SELECT 1 FROM payroll_ledger_journals j
      WHERE (j.company_id,j.source_kind,j.source_key,j.currency)=(s.company_id,s.source_kind,s.source_key,s.currency))
      AND NOT EXISTS(SELECT 1 FROM payroll_ledger_drafts d WHERE d.company_id=s.company_id AND d.state='SUBMITTED'
        AND (d.linked_kind,d.linked_key,d.currency)=(s.source_kind,s.source_key,s.currency))
    ORDER BY i.attempted_at NULLS FIRST,CASE WHEN s.payload->>'reverse_key' IS NULL THEN 0 ELSE 1 END,
      s.source_on,s.source_kind,s.source_key LIMIT $2
  `,
    [company, limit, only?.kind ?? null, only?.key ?? null],
  );
  let posted = 0;
  for (const source of sources) {
    let resolved: Awaited<ReturnType<typeof sourcePosting>>;
    try {
      resolved = await sourcePosting(manager, source);
      await validateAccounts(manager, company, resolved.lines, false);
    } catch (error) {
      if (
        !(
          error instanceof ConflictException ||
          error instanceof BadRequestException ||
          error instanceof NotFoundException
        )
      )
        throw error;
      await manager.query(
        `
        INSERT INTO payroll_ledger_issues(company_id,source_kind,source_key,currency,reason)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(company_id,source_kind,source_key,currency)
        DO UPDATE SET reason=excluded.reason,attempted_at=now()
      `,
        [
          company,
          source.source_kind,
          source.source_key,
          source.currency,
          error.message,
        ],
      );
      continue;
    }
    const id = await postJournal(
      manager,
      {
        ...source,
        posting_on: source.source_on,
        evidence: source.payload.evidence ?? null,
        reverses_id: resolved.reverses_id,
      },
      resolved.lines,
    );
    posted += Number(Boolean(id));
    if (id)
      await manager.query(
        `
        DELETE FROM payroll_ledger_issues WHERE (company_id,source_kind,source_key,currency)=($1,$2,$3,$4)
      `,
        [company, source.source_kind, source.source_key, source.currency],
      );
  }
  return { posted, examined: sources.length };
}
