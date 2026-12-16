import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import type { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import { NotificationsService } from '../../../notifications/notifications.service';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  PayrollSettlementDto,
  PayrollStatementDto,
} from '../dto/payroll-run.dto';
import type { PayrollRun } from '../entities/payroll-run.entity';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney } from './payroll-money.util';
import { payrollAdjustmentChannels } from './payroll-adjustment-reminders.service';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { PublishedPayslipService } from './published-payslip.service';
import { EmployeeDeductionsService } from './employee-deductions.service';
import { FinalSettlementPostingService } from './final-settlement-posting.service';
import {
  PayrollWageAdjustmentsService,
  wagesPayable,
} from './payroll-wage-adjustments.service';

type StatementLine = {
  lineNumber: number;
  payrollNumber: string;
  date: string;
  currency: string;
  amount: string;
  reference: string;
};

type Statement = {
  id: number;
  source: string;
  fileName: string;
  rows: StatementLine[];
};

type Entry = {
  id: number;
  target: string;
  currency: string;
  amount: string;
  kind: PayrollSettlementDto['kind'];
  date: string;
  reference: string;
  evidence: string | null;
  transactionKey: string | null;
  reversesId: number | null;
};

type Obligation = {
  target: string;
  label: string;
  currency: string;
  due: string;
  employeeId?: number;
  dueDate?: string | null;
  legalReference?: string | null;
};

const money = (value: bigint) => PayrollMoney.fromCents(value);
const cents = (value?: string) => PayrollMoney.toCents(value);
const digest = (...inputs: unknown[]) =>
  createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
const bankKey = (source: string, reference: string) =>
  digest('BANK', source.toUpperCase(), reference.toUpperCase());

export function validPayrollDate(date: string) {
  const parsed = new Date(`${date}T00:00:00Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === date
  );
}

function listObligations(run: PayrollRun): Obligation[] {
  const statutory = new Map<string, Obligation>();
  for (const result of run.results) {
    for (const line of result.report?.statutory ?? []) {
      if (!line.generates_liability) continue;
      const target = `statutory:${line.scheme_code}:${line.version_id ?? 0}`;
      const key = `${target}:${result.currency}`;
      const amount = cents(line.employee_amount) + cents(line.employer_amount);
      if (!amount) continue;
      const rule = line.remittance_due_rule;
      const period = run.reportContext?.period;
      let dueDate: string | null = null;
      if (rule && period) {
        const basis = new Date(
          `${rule.basis === 'PAYMENT_DATE' ? period.paymentDate : period.endDate}T00:00:00Z`,
        );
        if (rule.type === 'NEXT_MONTH_END') {
          basis.setUTCMonth(basis.getUTCMonth() + 2, 0);
        } else {
          basis.setUTCDate(basis.getUTCDate() + (rule.days ?? 0));
        }
        dueDate = basis.toISOString().slice(0, 10);
      }
      statutory.set(key, {
        target,
        label: line.scheme_name,
        currency: result.currency,
        due: money(cents(statutory.get(key)?.due) + amount),
        dueDate,
        legalReference: line.legal_reference,
      });
    }
  }
  return [
    ...run.results.map((result) => ({
      target: `salary:${result.employeeId}`,
      label:
        result.report?.identity.name ??
        run.reportContext?.legacyIdentities?.[result.employeeId]?.name ??
        `Employee #${result.employeeId}`,
      currency: result.currency,
      due: wagesPayable(result),
      employeeId: result.employeeId,
    })),
    ...statutory.values(),
  ];
}

@Injectable()
export class PayrollSettlementService {
  constructor(
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
    private readonly payslips: PublishedPayslipService,
    private readonly deductions: EmployeeDeductionsService,
    private readonly finalSettlementPosting: FinalSettlementPostingService,
    private readonly wages: PayrollWageAdjustmentsService,
    private readonly notifications: NotificationsService,
  ) {}

  private async entries(manager: EntityManager, run: PayrollRun) {
    return manager.query<Entry[]>(
      `
      SELECT id, target, currency, amount, kind, settlement_date::text AS date, reference, evidence,
             transaction_key AS "transactionKey", reverses_id AS "reversesId"
      FROM payroll_settlement_entries WHERE company_id = $1 AND run_id = $2 ORDER BY id
    `,
      [run.companyId, run.id],
    );
  }

  async balances(manager: EntityManager, run: PayrollRun) {
    const entries = await this.entries(manager, run);
    const corrections = await manager.query<
      { employee_id: number; reference: string; transferred: string }[]
    >(
      `SELECT employee_id, reference, inputs #>> '{decision,prior_payroll,transferred}' AS transferred
         FROM payroll_exit_settlements WHERE company_id = $1 AND inputs #>> '{decision,prior_payroll,run_id}' = $2
          AND status IN ('APPROVED','IN_PAYMENT','PAID')
          AND coalesce((inputs #>> '{decision,prior_payroll,transferred}')::numeric, 0) > 0`,
      [run.companyId, String(run.id)],
    );
    const transferredByEmployee = new Map(
      corrections.map((row) => [row.employee_id, row]),
    );
    const groups = new Map<string, Entry[]>();
    for (const entry of entries) {
      const key = `${entry.target}:${entry.currency}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(entry);
    }
    const asOf = payrollBusinessDate();
    return listObligations(run).map((item) => {
      const history = groups.get(`${item.target}:${item.currency}`) ?? [];
      const settled = history.reduce(
        (total, entry) => total + cents(entry.amount),
        0n,
      );
      const correction = item.employeeId
        ? transferredByEmployee.get(item.employeeId)
        : undefined;
      const transferred = cents(correction?.transferred);
      const outstanding = cents(item.due) - settled - transferred;
      const status = correction
        ? 'TRANSFERRED'
        : !cents(item.due)
          ? 'NOT_DUE'
          : !outstanding
            ? 'PAID'
            : settled > 0n
              ? 'PARTIAL'
              : history.at(-1)?.kind === 'FAILED'
                ? 'FAILED'
                : 'PENDING';
      return {
        ...item,
        settled: money(settled),
        outstanding: money(outstanding),
        ...(correction && {
          transferred: money(transferred),
          correctionReference: correction.reference,
        }),
        status,
        history,
        overdue: Boolean(
          item.dueDate && item.dueDate < asOf && outstanding > 0n,
        ),
      };
    });
  }

  async statements(manager: EntityManager, run: PayrollRun) {
    const batches = await manager.query<Statement[]>(
      `
      SELECT id, source, file_name AS "fileName", rows FROM payroll_statement_batches
      WHERE company_id = $1 AND run_id = $2 ORDER BY id DESC
    `,
      [run.companyId, run.id],
    );
    const balances = await this.balances(manager, run);
    const remaining = new Map(
      balances.map((item) => [item.target, cents(item.outstanding)]),
    );
    const payrollNumbers = new Map<string, number[]>();
    for (const result of run.results) {
      const number =
        result.report?.identity.number ??
        run.reportContext?.legacyIdentities?.[result.employeeId]?.number;
      if (!number) continue;
      const key = `${number}:${result.currency}`;
      if (!payrollNumbers.has(key)) payrollNumbers.set(key, []);
      payrollNumbers.get(key)!.push(result.employeeId);
    }
    const keys = batches.flatMap((batch) =>
      batch.rows.map((line) => bankKey(batch.source, line.reference)),
    );
    const used = new Set(
      (
        await manager.query<{ transaction_key: string }[]>(
          `
      SELECT transaction_key FROM payroll_settlement_entries
      WHERE company_id = $1 AND transaction_key = ANY($2::varchar[])
    `,
          [run.companyId, keys],
        )
      ).map((row) => row.transaction_key),
    );
    return batches.map((batch) => ({
      ...batch,
      rows: batch.rows.map((line) => {
        const matches =
          payrollNumbers.get(`${line.payrollNumber}:${line.currency}`) ?? [];
        const recorded = used.has(bankKey(batch.source, line.reference));
        const target = matches.length === 1 ? `salary:${matches[0]}` : null;
        return {
          ...line,
          recorded,
          suggestedTarget:
            !recorded &&
            target &&
            (remaining.get(target) ?? 0n) >= cents(line.amount)
              ? target
              : null,
        };
      }),
    }));
  }

  async importStatement(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    dto: PayrollStatementDto,
  ) {
    const rows: StatementLine[] = [];
    const expected = [
      'payroll_number',
      'currency',
      'amount',
      'payment_date',
      'transaction_reference',
    ];
    let worksheet: ExcelJS.Worksheet;
    try {
      worksheet = await new ExcelJS.Workbook().csv.read(
        Readable.from([dto.csv]),
        {
          map: (value: string) => value.trim(),
        },
      );
    } catch {
      throw new BadRequestException('The bank statement is not a valid CSV.');
    }
    const headers = new Map(expected.map((header) => [header, 0]));
    worksheet.getRow(1).eachCell((cell, column) => {
      const key = cell.text.replace(/^\uFEFF/, '').toLowerCase();
      if (headers.has(key) && headers.get(key))
        throw new BadRequestException(`Duplicate CSV column: ${key}.`);
      if (headers.has(key)) headers.set(key, column);
    });
    if ([...headers.values()].some((index) => !index))
      throw new BadRequestException(
        `CSV columns required: ${expected.join(', ')}.`,
      );
    if (worksheet.rowCount > 20_001)
      throw new BadRequestException(
        'Use up to 20,000 transactions per statement.',
      );
    const references = new Set<string>();
    worksheet.eachRow((row, lineNumber) => {
      if (lineNumber === 1) return;
      const [payrollNumber, currency, amount, date, reference] = expected.map(
        (header) => row.getCell(headers.get(header)!).text,
      );
      if (
        !reference ||
        reference.length > 200 ||
        payrollNumber.length > 60 ||
        !/^[A-Z]{3}$/.test(currency) ||
        !/^\d{1,16}(\.\d{1,2})?$/.test(amount) ||
        cents(amount) <= 0n ||
        !validPayrollDate(date) ||
        date > payrollBusinessDate()
      )
        throw new BadRequestException(
          `Invalid bank statement transaction on row ${lineNumber}.`,
        );
      if (references.has(reference.toUpperCase()))
        throw new BadRequestException(
          `Duplicate transaction reference on row ${lineNumber}.`,
        );
      references.add(reference.toUpperCase());
      rows.push({
        lineNumber,
        payrollNumber,
        currency,
        amount: money(cents(amount)),
        date,
        reference,
      });
    });
    if (!rows.length)
      throw new BadRequestException('The statement has no transactions.');
    const source = dto.source.trim().toUpperCase();
    const checksum = digest(rows);
    const [saved] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_statement_batches (company_id, run_id, source, file_name, digest, rows, recorded_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (company_id, run_id, source, digest) DO NOTHING RETURNING id
    `,
      [
        run.companyId,
        run.id,
        source,
        dto.file_name.trim(),
        checksum,
        JSON.stringify(rows),
        this.access.ensureActorMembershipId(actor),
      ],
    );
    if (saved) {
      await this.audit.log(
        {
          actor,
          companyId: run.companyId,
          action: 'payroll.statement.imported',
          entityType: 'PAYROLL_RUN',
          entityId: run.id,
          summary: {
            statementId: saved.id,
            records: rows.length,
            digest: checksum,
          },
        },
        manager,
      );
    }
    return { imported: Boolean(saved), records: rows.length };
  }

  async record(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    dto: PayrollSettlementDto,
  ) {
    if (dto.reverses_id && dto.kind !== 'REVERSAL')
      throw new BadRequestException(
        'A reversed entry can only be supplied for a reversal.',
      );
    const balance = (await this.balances(manager, run)).find(
      (item) => item.target === dto.target && item.currency === dto.currency,
    );
    if (!balance) throw new NotFoundException('Payroll obligation not found.');
    if (
      !balance.employeeId &&
      !hasPermission(actor.permissions, 'payroll:payments-confirm')
    )
      throw new ForbiddenException(
        'Finance payment confirmation permission is required for statutory remittances.',
      );
    const statement = dto.statement_id
      ? (
          await manager.query<Statement[]>(
            `
          SELECT id, source, rows FROM payroll_statement_batches WHERE id = $1 AND company_id = $2 AND run_id = $3
        `,
            [dto.statement_id, run.companyId, run.id],
          )
        )[0]
      : undefined;
    const line = statement?.rows.find(
      (item) => item.lineNumber === dto.line_number,
    );
    if (
      (dto.statement_id || dto.line_number) &&
      (!line ||
        !statement ||
        dto.kind !== 'SETTLEMENT' ||
        line.currency !== dto.currency)
    )
      throw new BadRequestException(
        'Choose an available statement line in the obligation currency.',
      );
    const original = balance.history.find(
      (entry) => entry.id === dto.reverses_id && entry.kind === 'SETTLEMENT',
    );
    if (dto.kind === 'REVERSAL' && !original)
      throw new ConflictException('Choose the original settlement entry.');
    const date = line?.date ?? dto.date;
    const reference = line?.reference ?? dto.reference?.trim();
    const evidence =
      statement && line
        ? `Statement #${statement.id}, line ${line.lineNumber}`
        : dto.evidence?.trim();
    if (
      !date ||
      !validPayrollDate(date) ||
      date > payrollBusinessDate() ||
      !reference ||
      !evidence ||
      (dto.kind === 'REVERSAL' && original && date < original.date)
    )
      throw new BadRequestException(
        'Provide a valid settlement date, reference, and evidence.',
      );
    const amount =
      dto.kind === 'SETTLEMENT'
        ? cents(line?.amount ?? dto.amount)
        : dto.kind === 'REVERSAL'
          ? -cents(original!.amount)
          : 0n;
    const transactionKey =
      statement && line
        ? bankKey(statement.source, line.reference)
        : digest(
            run.id,
            dto.target,
            dto.currency,
            dto.kind,
            reference.toUpperCase(),
            date,
          );
    const [existing] = await manager.query<
      {
        run_id: number;
        target: string;
        amount: string;
        currency: string;
      }[]
    >(
      `
      SELECT run_id, target, amount, currency FROM payroll_settlement_entries
      WHERE company_id = $1 AND transaction_key = $2
    `,
      [run.companyId, transactionKey],
    );
    if (existing) {
      if (
        existing.run_id === run.id &&
        existing.target === dto.target &&
        existing.currency === dto.currency &&
        cents(existing.amount) === amount
      )
        return { recorded: false };
      throw new ConflictException(
        'This transaction reference has already been allocated.',
      );
    }
    if (
      original &&
      balance.history.some((entry) => entry.reversesId === original.id)
    )
      throw new ConflictException('This settlement has already been reversed.');
    if (dto.kind === 'REVERSAL' && balance.employeeId) {
      await this.deductions.assertCollectionCanReverse(
        manager,
        run.companyId,
        balance.employeeId,
        run.id,
        null,
      );
      const [correction] = await manager.query<unknown[]>(
        `SELECT 1 FROM payroll_exit_settlements WHERE company_id = $1 AND employee_id = $2
           AND inputs #>> '{decision,prior_payroll,run_id}' = $3::text
           AND status IN ('APPROVED', 'IN_PAYMENT', 'PAID') LIMIT 1`,
        [run.companyId, balance.employeeId, String(run.id)],
      );
      if (correction)
        throw new ConflictException(
          'Reconcile the linked final wage correction before reversing the original payroll transfer.',
        );
    }
    if (balance.correctionReference) {
      throw new ConflictException(
        `The unpaid salary was transferred to final settlement ${balance.correctionReference}.`,
      );
    }
    if (
      dto.kind === 'SETTLEMENT' &&
      (amount <= 0n || amount > cents(balance.outstanding))
    )
      throw new ConflictException(
        'The settlement must be positive and cannot exceed the outstanding amount.',
      );
    if (dto.kind === 'FAILED' && !cents(balance.outstanding))
      throw new ConflictException(
        'There is no outstanding payment to mark failed.',
      );
    const [saved] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_settlement_entries
        (company_id, run_id, target, currency, amount, kind, settlement_date, reference, evidence, transaction_key, reverses_id, recorded_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id
    `,
      [
        run.companyId,
        run.id,
        dto.target,
        dto.currency,
        money(amount),
        dto.kind,
        date,
        reference,
        evidence,
        transactionKey,
        original?.id ?? null,
        this.access.ensureActorMembershipId(actor),
      ],
    );
    const result = run.results.find(
      (item) => item.employeeId === balance.employeeId,
    );
    if (result?.publishedPayslipId) {
      if (dto.kind === 'SETTLEMENT')
        await this.deductions.assertPayableAllocations(
          manager,
          run.companyId,
          result.employeeDeductions?.map((line) => line.deductionId) ?? [],
        );
      const outstanding = cents(balance.outstanding) - amount;
      await this.wages.reconcileReleasePayments(
        manager,
        run,
        result,
        cents(balance.settled) + amount,
      );
      const reversed = new Set(
        balance.history.map((entry) => entry.reversesId),
      );
      const latest =
        dto.kind === 'SETTLEMENT' && outstanding === 0n
          ? balance.history
              .filter(
                (entry) =>
                  entry.kind === 'SETTLEMENT' &&
                  !reversed.has(entry.id) &&
                  entry.date > date,
              )
              .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)[0]
          : undefined;
      await this.payslips.applyInternalSettlement(
        manager,
        actor,
        run,
        result,
        outstanding === 0n
          ? 'PAID'
          : dto.kind === 'FAILED'
            ? 'FAILED'
            : 'PENDING',
        latest?.date ?? date,
        latest?.reference ?? reference,
      );
      if (result.employeeDeductions?.length) {
        await this.deductions.reconcile(
          manager,
          run,
          result.employeeId,
          outstanding === 0n,
        );
      }
      if (
        dto.kind === 'SETTLEMENT' &&
        outstanding === 0n &&
        (result.arrears?.length || result.employeeDeductions?.length)
      ) {
        const employee = await manager.getRepository(Employee).findOne({
          where: { company_id: run.companyId, id: result.employeeId },
          select: { company_user_id: true },
        });
        if (employee?.company_user_id)
          await this.notifications.createAndPush(
            {
              company_id: run.companyId,
              receiver_company_user_id: employee.company_user_id,
              sender_company_user_id:
                this.access.ensureActorMembershipId(actor),
              title: 'Payroll adjustments settled',
              message:
                'Your settled payroll adjustments are available in My Finance.',
              related_module: 'PAYROLL',
              entity_type: 'PAYROLL_SETTLEMENT',
              entity_id: String(saved.id),
              action_url: result.arrears?.length
                ? '/dashboard/me/finance/arrears'
                : '/dashboard/me/finance/deductions',
              dedupe_key: `payroll:adjustments:settled:${saved.id}`,
              event_key: 'payroll.adjustment.settled',
              channels: payrollAdjustmentChannels,
            },
            manager,
          );
      }
      await this.finalSettlementPosting.onRunPayment(
        manager,
        actor,
        run,
        result,
        outstanding === 0n,
        date,
        reference,
      );
    }
    await this.audit.log(
      {
        actor,
        companyId: run.companyId,
        action: `payroll.settlement.${dto.kind.toLowerCase()}`,
        entityType: 'PAYROLL_RUN',
        entityId: run.id,
        summary: {
          settlementId: saved.id,
          target: dto.target,
          currency: dto.currency,
          amount: money(amount),
        },
      },
      manager,
    );
    return { recorded: true };
  }
}
