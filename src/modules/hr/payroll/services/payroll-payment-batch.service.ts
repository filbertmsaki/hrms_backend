import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  decryptField,
  encryptField,
  fieldFingerprint,
} from '../../../../common/crypto/field-encryption';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import {
  containsAsciiControl,
  replaceAsciiControls,
} from '../../../../common/utils/ascii-control.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { EmployeeBankAccount } from '../../employees/entities/employee-bank-account.entity';
import {
  coversEmployeeDate,
  selectEmployeePayrollBank,
} from '../../employees/employee-payroll-source';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  CreatePaymentBatchDto,
  DecidePaymentBatchDto,
  FundingAccountDto,
  PaymentBatchResultDto,
  PaymentFileField,
  SubmitPaymentBatchDto,
} from '../dto/payroll-payment-batch.dto';
import type { PayrollSettlementDto } from '../dto/payroll-run.dto';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollRun } from '../entities/payroll-run.entity';
import {
  PublishedPayslip,
  PublishedPayslipPaymentStatus,
} from '../entities/published-payslip.entity';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { parsePayrollBankResults } from './payroll-payment-bank-results';
import { PayrollMoney as Money } from './payroll-money.util';
import { synchronizePayrollLedger } from './payroll-ledger-posting';
import { PayrollSettlementService } from './payroll-settlement.service';
import { payrollBusinessDate } from './payroll-setup.helpers';

const maker = ['payroll:runs-process'];
const checker = ['payroll:runs-approve', 'payroll:workflow-manage'];
const treasury = ['payroll:payments-confirm'];
const readers = ['payroll:runs-read', ...maker, ...checker, ...treasury];
const cents = (value: string | number | null | undefined) =>
  Money.toCents(value);
const money = (value: bigint) => Money.fromCents(value);
const digest = (data: string) =>
  createHash('sha256').update(data, 'utf8').digest('hex');
const activeStates = ['RESERVED', 'PENDING', 'PARTIAL'];
const retryStates = ['REJECTED', 'RETURNED'];
const fundingContext = (company: number) =>
  'payroll.funding-account:' + company;
const fileContext = (company: number, reference: string) =>
  'payroll.payment-file:' + company + ':' + reference;
const mask = (account: string) => '••••' + account.slice(-4);

type Funding = {
  id: number;
  company_id: number;
  label: string;
  bank_code: string;
  currency: string;
  statement_source: string;
  gl_account_id: number;
  max_batch_amount: string;
  max_line_amount: string;
  salary_payable_id: number;
  layout: Pick<FundingAccountDto, 'delimiter' | 'include_header' | 'columns'>;
  masked_account: string;
  encrypted_account: string;
  prepared_by: number;
  verified_by: number | null;
  disabled_at: Date | null;
};
type Batch = {
  id: number;
  company_id: number;
  period_id: number;
  run_id: number;
  funding_id: number;
  reference: string;
  request_hash: string;
  value_date: string;
  currency: string;
  total: string;
  line_count: number;
  version: number;
  status: 'DRAFT' | 'APPROVED' | 'RELEASED' | 'SUBMITTED' | 'CANCELLED';
  prepared_by: number;
  approved_by: number | null;
  released_by: number | null;
  bank_reference: string | null;
  submission_evidence: string | null;
  file_hash: string;
  encrypted_file: string;
  created_at: Date;
};
type Line = {
  id: number;
  employee_id: number;
  employee_name: string;
  amount: string;
  paid: string;
  account_id: number;
  account_mask: string;
  destination_hash: string;
  line_reference: string;
  state:
    | 'RESERVED'
    | 'PENDING'
    | 'PARTIAL'
    | 'PAID'
    | 'REJECTED'
    | 'RETURNED'
    | 'CANCELLED';
  retry_of: number | null;
};
type Event = {
  id: number;
  line_id: number;
  kind: PaymentBatchResultDto['kind'];
  amount: string;
  paid_on: string;
  bank_reference: string;
  evidence: string;
  event_hash: string;
  settlement_id: number;
  reverses_id: number | null;
  debit_account_id: number | null;
  credit_account_id: number | null;
};
type Scoping = { companyId: number; memberId: number };
type Candidate = {
  account: EmployeeBankAccount;
  destinationHash: string;
  employeeId: number;
  name: string;
  amount: string;
  payrollNumber: string;
};

function encodeCell(value: string, delimiter: string) {
  if (containsAsciiControl(value) || /^\s*[=+\-@]/.test(value))
    throw new BadRequestException(
      'The configured payment file contains an unsupported field value.',
    );
  return value.includes(delimiter) || value.includes('"')
    ? '"' + value.replace(/"/g, '""') + '"'
    : value;
}

@Injectable()
export class PayrollPaymentBatchService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
    private readonly settlements: PayrollSettlementService,
  ) {}

  private async scope(
    actor: AuthenticatedUser,
    permissions: string[],
  ): Promise<Scoping> {
    if (
      !permissions.some((permission) =>
        hasPermission(actor.permissions, permission),
      )
    )
      throw new ForbiddenException(
        'Payroll payment execution permission is required.',
      );
    const narrowed = narrowActorToPermissions(actor, permissions);
    const companyId = this.access.ensureActorCompanyId(narrowed);
    if ((await this.access.getAccessibleEmployeeIds(narrowed)) !== null)
      throw new ForbiddenException(
        'Company-wide payroll access is required to execute salary payments.',
      );
    return { companyId, memberId: this.access.ensureActorMembershipId(actor) };
  }

  private async transaction<T>(
    companyId: number,
    work: (manager: EntityManager) => Promise<T>,
  ) {
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      return work(manager);
    });
  }

  private encrypt(value: string, context: string) {
    try {
      return encryptField(value, context);
    } catch {
      throw new ServiceUnavailableException(
        'Configure the payroll field encryption key before storing bank payment data.',
      );
    }
  }

  private auditEvent(
    actor: AuthenticatedUser,
    companyId: number,
    manager: EntityManager,
    entityType: string,
    entityId: number,
    action: string,
    summary: Record<string, unknown>,
  ) {
    return this.audit.log(
      { actor, companyId, entityType, entityId, action, summary },
      manager,
    );
  }

  private async cashAccount(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const [row] = await manager.query<{ id: number }[]>(
      `
      SELECT id FROM payroll_gl_accounts WHERE (company_id,id)=($1,$2)
        AND status='ACTIVE' AND account_type IN ('BANK','ASSET')
    `,
      [companyId, id],
    );
    if (!row)
      throw new ConflictException(
        'Choose an active cash or bank account in Payroll accounting.',
      );
  }

  async fundingAccounts(actor: AuthenticatedUser) {
    const { companyId } = await this.scope(actor, readers);
    const [accounts, cash_accounts] = await Promise.all([
      this.db.query<Funding[]>(
        `
        SELECT id,label,bank_code,currency,masked_account,statement_source,gl_account_id,max_batch_amount,
          max_line_amount,layout,verified_by,verified_at,approval_evidence,disabled_at
        FROM payroll_funding_accounts WHERE company_id=$1 ORDER BY id DESC
      `,
        [companyId],
      ),
      this.db.query<{ id: number; code: string; name: string }[]>(
        `
        SELECT id,code,name FROM payroll_gl_accounts WHERE company_id=$1 AND status='ACTIVE'
          AND account_type IN ('BANK','ASSET') ORDER BY code,id
      `,
        [companyId],
      ),
    ]);
    return { accounts, cash_accounts };
  }

  async createFundingAccount(actor: AuthenticatedUser, dto: FundingAccountDto) {
    const { companyId, memberId } = await this.scope(actor, maker);
    if (
      cents(dto.max_line_amount) <= 0n ||
      cents(dto.max_line_amount) > cents(dto.max_batch_amount)
    )
      throw new BadRequestException(
        'Enter a positive line limit within the batch limit.',
      );
    const fields = new Set(dto.columns.map(({ field }) => field));
    if (
      ![
        'LINE_REFERENCE',
        'BENEFICIARY_ACCOUNT',
        'BENEFICIARY_NAME',
        'AMOUNT',
        'BANK_CODE',
      ].every((field) => fields.has(field as PaymentFileField))
    )
      throw new BadRequestException(
        'Map the payment reference, beneficiary account and name, receiving bank code and amount.',
      );
    const labels = new Set(
      dto.columns.map(({ label }) => label.trim().toUpperCase()),
    );
    if (labels.size !== dto.columns.length)
      throw new BadRequestException(
        'Use a distinct heading for every bank file column.',
      );
    return this.transaction(companyId, async (manager) => {
      await this.cashAccount(manager, companyId, dto.gl_account_id);
      const [payable] = await manager.query<{ id: number }[]>(
        `
        SELECT g.id FROM payroll_accounting_mappings m JOIN payroll_gl_accounts g
          ON (g.company_id,g.id)=(m.company_id,m.debit_account_id)
        WHERE m.company_id=$1 AND m.posting_event='NET_SALARY_PAYMENT'
          AND g.account_type='LIABILITY' AND g.status='ACTIVE'
      `,
        [companyId],
      );
      if (!payable)
        throw new ConflictException(
          'Configure the active salary payable account in the net salary payment mapping.',
        );
      const [row] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_funding_accounts (company_id,label,bank_code,currency,encrypted_account,masked_account,
          statement_source,gl_account_id,salary_payable_id,max_batch_amount,max_line_amount,layout,prepared_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13) RETURNING id
      `,
        [
          companyId,
          dto.label.trim(),
          dto.bank_code.toUpperCase(),
          dto.currency,
          this.encrypt(dto.account.trim(), fundingContext(companyId)),
          mask(dto.account.trim()),
          dto.statement_source.trim(),
          dto.gl_account_id,
          payable.id,
          dto.max_batch_amount,
          dto.max_line_amount,
          JSON.stringify({
            delimiter: dto.delimiter,
            include_header: dto.include_header,
            columns: dto.columns,
          }),
          memberId,
        ],
      );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'PAYROLL_FUNDING_ACCOUNT',
        row.id,
        'payroll.funding_account.drafted',
        {
          currency: dto.currency,
          bankCode: dto.bank_code,
          account: mask(dto.account.trim()),
        },
      );
      return row;
    });
  }

  async decideFundingAccount(
    actor: AuthenticatedUser,
    id: number,
    evidence: string,
    disable = false,
  ) {
    const { companyId, memberId } = await this.scope(actor, checker);
    return this.transaction(companyId, async (manager) => {
      const account = await this.requireFunding(manager, companyId, id);
      if (account.prepared_by === memberId)
        throw new ForbiddenException(
          'An independent finance reviewer must verify or disable funding accounts.',
        );
      if (
        disable
          ? account.disabled_at
          : account.verified_by && !account.disabled_at
      )
        return { id };
      if (account.disabled_at)
        throw new ConflictException('Prepare a new funding account version.');
      if (disable) {
        await manager.query(
          'UPDATE payroll_funding_accounts SET disabled_at=now() WHERE (company_id,id)=($1,$2)',
          [companyId, id],
        );
      } else {
        await this.cashAccount(manager, companyId, account.gl_account_id);
        await manager.query(
          `
          UPDATE payroll_funding_accounts SET verified_by=$3,verified_at=now(),approval_evidence=$4 WHERE (company_id,id)=($1,$2)
        `,
          [companyId, id, memberId, evidence.trim()],
        );
      }
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'PAYROLL_FUNDING_ACCOUNT',
        id,
        disable
          ? 'payroll.funding_account.disabled'
          : 'payroll.funding_account.verified',
        { evidence: evidence.trim() },
      );
      return { id };
    });
  }

  async workspace(actor: AuthenticatedUser, periodId: number) {
    const { companyId } = await this.scope(actor, readers);
    return this.transaction(companyId, async (manager) => {
      const { run, period } = await this.lockedRun(
        manager,
        companyId,
        periodId,
      );
      const balances = await this.settlements.balances(manager, run);
      const [batches, lines, events] = await Promise.all([
        manager.query<
          (Omit<Batch, 'encrypted_file'> & { funding_label: string })[]
        >(
          `
          SELECT b.id,b.funding_id,b.reference,b.value_date::text,b.currency,b.total,b.line_count,b.status,b.version,
            b.bank_reference,b.submission_evidence,b.file_hash,b.prepared_by,b.approved_by,b.released_by,b.created_at,
            f.label AS funding_label,f.statement_source,f.masked_account AS funding_mask,g.code AS cash_account
          FROM payroll_payment_batches b JOIN payroll_funding_accounts f ON (f.company_id,f.id)=(b.company_id,b.funding_id)
          JOIN payroll_gl_accounts g ON (g.company_id,g.id)=(f.company_id,f.gl_account_id)
          WHERE (b.company_id,b.period_id)=($1,$2) ORDER BY b.id DESC
        `,
          [companyId, periodId],
        ),
        manager.query<
          (Omit<Line, 'destination_hash'> & { batch_id: number })[]
        >(
          `
          SELECT l.id,l.batch_id,l.employee_id,l.employee_name,l.amount,l.paid,l.account_mask,l.line_reference,l.state,l.retry_of
          FROM payroll_payment_batch_lines l WHERE l.company_id=$1 AND l.run_id=$2 ORDER BY l.id
        `,
          [companyId, run.id],
        ),
        manager.query<Event[]>(
          `
          SELECT e.id,e.line_id,e.kind,e.amount,e.paid_on::text,e.bank_reference,e.evidence,e.settlement_id,e.reverses_id,
            d.code AS debit_account,c.code AS credit_account
          FROM payroll_payment_batch_events e JOIN payroll_payment_batch_lines l ON (l.company_id,l.id)=(e.company_id,e.line_id)
          LEFT JOIN payroll_gl_accounts d ON (d.company_id,d.id)=(e.company_id,e.debit_account_id)
          LEFT JOIN payroll_gl_accounts c ON (c.company_id,c.id)=(e.company_id,e.credit_account_id)
          WHERE l.company_id=$1 AND l.run_id=$2 ORDER BY e.id
        `,
          [companyId, run.id],
        ),
      ]);
      const reserved = new Set(
        lines
          .filter(({ state }) => activeStates.includes(state))
          .map(({ employee_id }) => employee_id),
      );
      const enrollments = await manager
        .getRepository(EmployeePayrollEnrollment)
        .findBy({
          companyId,
          id: In(run.results.map(({ enrollmentId }) => enrollmentId)),
        });
      const bankEmployees = new Set(
        enrollments
          .filter(({ paymentMethod }) => paymentMethod === 'BANK_TRANSFER')
          .map(({ employeeId }) => employeeId),
      );
      const paidByBatch = new Map<number, bigint>();
      for (const line of lines)
        paidByBatch.set(
          line.batch_id,
          (paidByBatch.get(line.batch_id) ?? 0n) + cents(line.paid),
        );
      return {
        due_on: period.paymentDate,
        obligations: balances.flatMap((balance) =>
          balance.employeeId &&
          bankEmployees.has(balance.employeeId) &&
          cents(balance.outstanding) > 0n &&
          !balance.correctionReference
            ? [
                {
                  employee_id: balance.employeeId,
                  name: balance.label,
                  currency: balance.currency,
                  outstanding: balance.outstanding,
                  reserved: reserved.has(balance.employeeId),
                },
              ]
            : [],
        ),
        batches: batches.map((batch) => {
          const paid = paidByBatch.get(batch.id) ?? 0n;
          return {
            ...batch,
            confirmed_amount: money(paid),
            unconfirmed_amount: money(
              batch.status === 'CANCELLED' ? 0n : cents(batch.total) - paid,
            ),
          };
        }),
        lines,
        events,
      };
    });
  }

  async reconciliationReport(actor: AuthenticatedUser, periodId: number) {
    const { companyId } = await this.scope(actor, ['payroll:runs-export']);
    const { batches, lines, events } = await this.workspace(actor, periodId);
    const byId = new Map(batches.map((batch) => [batch.id, batch]));
    const evidence = new Map<number, string[]>();
    for (const event of events) {
      const prior = evidence.get(event.line_id) ?? [];
      prior.push(
        [
          event.paid_on,
          event.kind,
          event.bank_reference,
          event.amount,
          event.settlement_id,
        ].join(' / '),
      );
      evidence.set(event.line_id, prior);
    }
    const csvCell = (value: string | number | null) => {
      const input = replaceAsciiControls(String(value ?? ''));
      return (
        '"' +
        (/^\s*[=+\-@]/.test(input) ? "'" : '') +
        input.replace(/"/g, '""') +
        '"'
      );
    };
    const table = [
      [
        'Batch',
        'Bank submission',
        'Funding account',
        'Currency',
        'Value date',
        'Payment reference',
        'Employee',
        'Destination',
        'Instruction',
        'Confirmed',
        'Status',
        'Retry of',
        'Settlement evidence',
      ],
      ...lines.map((line) => {
        const batch = byId.get(line.batch_id)!;
        return [
          batch.reference,
          batch.bank_reference,
          batch.funding_label,
          batch.currency,
          batch.value_date,
          line.line_reference,
          line.employee_name,
          line.account_mask,
          line.amount,
          line.paid,
          line.state,
          line.retry_of,
          (evidence.get(line.id) ?? []).join(' | '),
        ];
      }),
    ];
    await this.audit.log({
      actor,
      companyId,
      entityType: 'PAYROLL_PERIOD',
      entityId: periodId,
      action: 'payroll.payment_batch.reconciliation_exported',
      summary: { lines: lines.length },
    });
    return Buffer.from(
      table.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
      'utf8',
    );
  }

  async createBatch(
    actor: AuthenticatedUser,
    periodId: number,
    dto: CreatePaymentBatchDto,
  ) {
    const { companyId, memberId } = await this.scope(actor, maker);
    const reference = dto.reference.toUpperCase();
    const selected = [...dto.employee_ids].sort((a, b) => a - b);
    const requestHash = digest(
      JSON.stringify([periodId, dto.funding_id, dto.value_date, selected]),
    );
    return this.transaction(companyId, async (manager) => {
      const [existing] = await manager.query<Batch[]>(
        `
        SELECT * FROM payroll_payment_batches WHERE (company_id,reference)=($1,$2)
      `,
        [companyId, reference],
      );
      if (existing) {
        if (
          existing.request_hash === requestHash &&
          existing.prepared_by === memberId
        )
          return { id: existing.id, version: existing.version };
        throw new ConflictException(
          'The payment batch reference is already in use.',
        );
      }
      this.requireExecutionDate(dto.value_date);
      const { run } = await this.lockedRun(manager, companyId, periodId);
      const account = await this.activeFunding(
        manager,
        companyId,
        dto.funding_id,
      );
      const candidates = await this.candidates(
        manager,
        run,
        account,
        dto.value_date,
        selected,
      );
      const prior = await manager.query<
        Pick<Line, 'id' | 'employee_id' | 'state'>[]
      >(
        `
        SELECT id,employee_id,state FROM payroll_payment_batch_lines WHERE (company_id,run_id)=($1,$2)
          AND employee_id=ANY($3::int[]) ORDER BY id DESC
      `,
        [companyId, run.id, selected],
      );
      if (prior.some(({ state }) => activeStates.includes(state)))
        throw new ConflictException(
          'An existing batch already reserves one of the selected salaries.',
        );
      const total = candidates.reduce(
        (sum, item) => sum + cents(item.amount),
        0n,
      );
      if (total > cents(account.max_batch_amount))
        throw new ConflictException(
          'The selected payment amounts exceed the verified funding account batch limit.',
        );
      const file = this.file(account, reference, dto.value_date, candidates);
      const hash = digest(file);
      const [saved] = await manager.query<{ id: number; version: number }[]>(
        `
        INSERT INTO payroll_payment_batches (company_id,period_id,run_id,funding_id,reference,request_hash,value_date,
          currency,total,line_count,prepared_by,encrypted_file,file_hash)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id,version
      `,
        [
          companyId,
          periodId,
          run.id,
          account.id,
          reference,
          requestHash,
          dto.value_date,
          account.currency,
          money(total),
          selected.length,
          memberId,
          this.encrypt(file, fileContext(companyId, reference)),
          hash,
        ],
      );
      const lines = candidates.map((item, i) => {
        const previous = prior.find(
          ({ employee_id, state }) =>
            employee_id === item.employeeId && retryStates.includes(state),
        );
        return {
          employee_id: item.employeeId,
          employee_name: item.name,
          account_id: item.account.id,
          account_mask: mask(item.account.account_number),
          destination_hash: item.destinationHash,
          line_reference: this.lineReference(reference, i),
          amount: item.amount,
          retry_of: previous?.id ?? null,
        };
      });
      await manager.query(
        `
        INSERT INTO payroll_payment_batch_lines (company_id,batch_id,run_id,employee_id,employee_name,account_id,
          account_mask,destination_hash,line_reference,amount,retry_of)
        SELECT $1,$2,$3,l.employee_id,l.employee_name,l.account_id,l.account_mask,l.destination_hash,l.line_reference,l.amount,l.retry_of
        FROM jsonb_to_recordset($4::jsonb) AS l(employee_id int,employee_name text,account_id int,
          account_mask text,destination_hash text,line_reference text,amount numeric,retry_of int)
      `,
        [companyId, saved.id, run.id, JSON.stringify(lines)],
      );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'PAYROLL_PAYMENT_BATCH',
        saved.id,
        'payroll.payment_batch.drafted',
        {
          reference,
          total: money(total),
          currency: account.currency,
          count: selected.length,
          fileHash: hash,
        },
      );
      return saved;
    });
  }

  async decideBatch(
    actor: AuthenticatedUser,
    id: number,
    dto: DecidePaymentBatchDto,
  ) {
    const { companyId, memberId } = await this.scope(
      actor,
      dto.action === 'RELEASE'
        ? treasury
        : dto.action === 'APPROVE'
          ? checker
          : [...maker, ...checker, ...treasury],
    );
    return this.transaction(companyId, async (manager) => {
      const batch = await this.requireBatch(manager, companyId, id);
      if (batch.version !== dto.expected_version)
        throw new ConflictException(
          'The batch changed. Review the current version.',
        );
      if (dto.action === 'APPROVE') {
        if (batch.status !== 'DRAFT')
          throw new ConflictException('Only a draft batch can be approved.');
        if (batch.prepared_by === memberId)
          throw new ForbiddenException(
            'A separate officer must approve the payment batch.',
          );
        await this.assertCurrentBatch(manager, batch);
        await manager.query(
          `
          UPDATE payroll_payment_batches SET status='APPROVED',approved_by=$3,approved_at=now(),version=version+1
          WHERE (company_id,id)=($1,$2)
        `,
          [companyId, id, memberId],
        );
      } else if (dto.action === 'RELEASE') {
        if (batch.status !== 'APPROVED')
          throw new ConflictException(
            'Approve payment instructions before release.',
          );
        if (batch.prepared_by === memberId || batch.approved_by === memberId)
          throw new ForbiddenException(
            'A separate Treasury officer must release the payment file.',
          );
        await this.assertCurrentBatch(manager, batch);
        await manager.query(
          `
          UPDATE payroll_payment_batches SET status='RELEASED',released_by=$3,released_at=now(),version=version+1
          WHERE (company_id,id)=($1,$2)
        `,
          [companyId, id, memberId],
        );
      } else {
        if (!['DRAFT', 'APPROVED', 'RELEASED'].includes(batch.status))
          throw new ConflictException(
            'Reconcile the bank outcome for an already submitted batch.',
          );
        if (
          batch.status === 'RELEASED' &&
          (!hasPermission(actor.permissions, 'payroll:payments-confirm') ||
            batch.prepared_by === memberId ||
            batch.approved_by === memberId)
        )
          throw new ForbiddenException(
            'Treasury must confirm a released file was never submitted.',
          );
        if (batch.status === 'APPROVED' && batch.prepared_by === memberId)
          throw new ForbiddenException(
            'An independent reviewer must cancel an approved batch.',
          );
        await manager.query(
          `
          UPDATE payroll_payment_batch_lines SET state='CANCELLED' WHERE (company_id,batch_id)=($1,$2)
        `,
          [companyId, id],
        );
        await manager.query(
          `
          UPDATE payroll_payment_batches SET status='CANCELLED',version=version+1 WHERE (company_id,id)=($1,$2)
        `,
          [companyId, id],
        );
      }
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'PAYROLL_PAYMENT_BATCH',
        id,
        'payroll.payment_batch.' + dto.action.toLowerCase(),
        { evidence: dto.evidence.trim(), fileHash: batch.file_hash },
      );
      return { id, version: batch.version + 1 };
    });
  }

  async download(actor: AuthenticatedUser, id: number) {
    const { companyId, memberId } = await this.scope(actor, treasury);
    return this.transaction(companyId, async (manager) => {
      const batch = await this.requireBatch(manager, companyId, id);
      if (!['RELEASED', 'SUBMITTED'].includes(batch.status))
        throw new ConflictException(
          'Release the approved batch before accessing the bank file.',
        );
      if (batch.prepared_by === memberId || batch.approved_by === memberId)
        throw new ForbiddenException(
          'Bank file access is restricted to independent Treasury staff.',
        );
      if (batch.status === 'RELEASED')
        await this.assertCurrentBatch(manager, batch);
      const file = decryptField(
        batch.encrypted_file,
        fileContext(companyId, batch.reference),
      );
      if (digest(file) !== batch.file_hash)
        throw new ConflictException(
          'The stored payment file failed its integrity check.',
        );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'PAYROLL_PAYMENT_BATCH',
        id,
        'payroll.payment_batch.file_downloaded',
        { reference: batch.reference, fileHash: batch.file_hash },
      );
      return {
        buffer: Buffer.from(file, 'utf8'),
        filename: batch.reference + '.csv',
      };
    });
  }

  async submitted(
    actor: AuthenticatedUser,
    id: number,
    dto: SubmitPaymentBatchDto,
  ) {
    const { companyId, memberId } = await this.scope(actor, treasury);
    const reference = dto.bank_reference.trim().toUpperCase();
    const evidence = dto.evidence.trim();
    return this.transaction(companyId, async (manager) => {
      const batch = await this.requireBatch(manager, companyId, id);
      if (batch.prepared_by === memberId || batch.approved_by === memberId)
        throw new ForbiddenException(
          'An independent Treasury officer must verify the bank submission.',
        );
      if (batch.file_hash !== dto.file_hash)
        throw new ConflictException(
          'Match the submission evidence with the released file hash.',
        );
      if (
        batch.status === 'SUBMITTED' &&
        batch.bank_reference === reference &&
        batch.submission_evidence === evidence
      )
        return { id, version: batch.version };
      if (batch.status !== 'RELEASED')
        throw new ConflictException(
          'Record submission against the released payment file.',
        );
      const [duplicate] = await manager.query<unknown[]>(
        `
        SELECT id FROM payroll_payment_batches WHERE (company_id,funding_id,bank_reference)=($1,$2,$3)
      `,
        [companyId, batch.funding_id, reference],
      );
      if (duplicate)
        throw new ConflictException(
          'This bank submission reference is already attached to another batch.',
        );
      await manager.query(
        `
        UPDATE payroll_payment_batches SET status='SUBMITTED',bank_reference=$3,submission_evidence=$4,
          submitted_at=now(),version=version+1 WHERE (company_id,id)=($1,$2)
      `,
        [companyId, id, reference, evidence],
      );
      await manager.query(
        "UPDATE payroll_payment_batch_lines SET state='PENDING' WHERE (company_id,batch_id)=($1,$2)",
        [companyId, id],
      );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'PAYROLL_PAYMENT_BATCH',
        id,
        'payroll.payment_batch.submitted',
        { bankReference: reference, evidence, fileHash: batch.file_hash },
      );
      return { id, version: batch.version + 1 };
    });
  }

  async recordResults(
    actor: AuthenticatedUser,
    id: number,
    results: PaymentBatchResultDto[],
  ) {
    const { companyId, memberId } = await this.scope(actor, treasury);
    return this.transaction(companyId, async (manager) => {
      const batch = await this.requireBatch(manager, companyId, id);
      if (batch.prepared_by === memberId || batch.approved_by === memberId)
        throw new ForbiddenException(
          'An independent Treasury officer must record bank outcomes.',
        );
      if (batch.status !== 'SUBMITTED')
        throw new ConflictException(
          'Record the bank submission before importing outcomes.',
        );
      const { run } = await this.lockedRun(manager, companyId, batch.period_id);
      const funding = await this.requireFunding(
        manager,
        companyId,
        batch.funding_id,
      );
      let recorded = 0;
      for (const result of results) {
        if (
          await this.applyResult(
            manager,
            actor,
            memberId,
            batch,
            run,
            funding,
            result,
          )
        )
          recorded++;
      }
      if (recorded)
        await manager.query(
          'UPDATE payroll_payment_batches SET version=version+1 WHERE (company_id,id)=($1,$2)',
          [companyId, id],
        );
      return { id, recorded, version: batch.version + Number(recorded > 0) };
    });
  }

  async importResults(actor: AuthenticatedUser, id: number, csv: string) {
    return this.recordResults(actor, id, await parsePayrollBankResults(csv));
  }

  private async applyResult(
    manager: EntityManager,
    actor: AuthenticatedUser,
    member: number,
    batch: Batch,
    run: PayrollRun,
    funding: Funding,
    result: PaymentBatchResultDto,
  ) {
    const companyId = batch.company_id;
    const reference = result.bank_reference.trim().toUpperCase();
    const evidence = result.evidence.trim();
    const originalReference = result.original_reference?.trim().toUpperCase();
    const eventHash = digest(
      JSON.stringify([
        result.line_reference.toUpperCase(),
        result.kind,
        result.paid_on,
        result.amount == null ? null : money(cents(result.amount)),
        originalReference,
        evidence,
        result.statement_id ?? null,
        result.line_number ?? null,
      ]),
    );
    const [line] = await manager.query<Line[]>(
      `
      SELECT * FROM payroll_payment_batch_lines WHERE (company_id,batch_id,line_reference)=($1,$2,$3)
    `,
      [companyId, batch.id, result.line_reference.toUpperCase()],
    );
    if (!line)
      throw new NotFoundException(
        'The bank result references a line outside this batch.',
      );
    const [existing] = await manager.query<Event[]>(
      `
      SELECT * FROM payroll_payment_batch_events WHERE (company_id,funding_id,bank_reference)=($1,$2,$3)
    `,
      [companyId, funding.id, reference],
    );
    if (existing) {
      if (existing.line_id === line.id && existing.event_hash === eventHash)
        return false;
      throw new ConflictException(
        'A different result already uses this bank reference.',
      );
    }
    if (
      result.paid_on > payrollBusinessDate() ||
      (result.kind === 'CONFIRMED' && result.paid_on < batch.value_date)
    )
      throw new BadRequestException(
        'Use a verified bank date through today, on or after the approved value date for a payment.',
      );
    if (
      Boolean(result.statement_id) !== Boolean(result.line_number) ||
      (result.statement_id && result.kind !== 'CONFIRMED') ||
      (result.kind === 'RETURNED') !== Boolean(originalReference)
    )
      throw new BadRequestException(
        'Link bank statement lines to confirmations and original bank references to returns.',
      );
    let amount = cents(result.amount);
    let paid = cents(line.paid);
    let next: Line['state'];
    let original: Event | undefined;
    let kind: PayrollSettlementDto['kind'];
    switch (result.kind) {
      case 'CONFIRMED':
        if (
          !['PENDING', 'PARTIAL'].includes(line.state) ||
          amount <= 0n ||
          paid + amount > cents(line.amount)
        )
          throw new ConflictException(
            'This confirmation exceeds the pending payment on the batch line.',
          );
        paid += amount;
        next = paid === cents(line.amount) ? 'PAID' : 'PARTIAL';
        kind = 'SETTLEMENT';
        break;
      case 'REJECTED':
        if (!['PENDING', 'PARTIAL'].includes(line.state) || amount)
          throw new ConflictException(
            'Record a terminal rejection for the remaining amount on a pending payment.',
          );
        next = 'REJECTED';
        kind = 'FAILED';
        break;
      case 'RETURNED':
        [original] = await manager.query<Event[]>(
          `
          SELECT e.*,e.paid_on::text FROM payroll_payment_batch_events e
          WHERE (e.company_id,e.line_id,e.bank_reference)=($1,$2,$3) AND e.kind='CONFIRMED'
            AND NOT EXISTS(SELECT 1 FROM payroll_payment_batch_events r WHERE r.reverses_id=e.id)
        `,
          [companyId, line.id, originalReference],
        );
        if (
          !original ||
          result.paid_on < original.paid_on ||
          (result.amount != null && amount !== cents(original.amount))
        )
          throw new ConflictException(
            'Link the full return to an unreversed bank confirmation.',
          );
        amount = cents(original.amount);
        paid -= amount;
        next = ['PENDING', 'PARTIAL'].includes(line.state)
          ? paid
            ? 'PARTIAL'
            : 'PENDING'
          : 'RETURNED';
        kind = 'REVERSAL';
        break;
    }
    if (result.statement_id)
      await this.requireStatementLine(
        manager,
        batch,
        funding,
        run,
        line,
        result,
        amount,
      );
    const posted = await this.settlements.record(
      manager,
      actor,
      run,
      {
        target: 'salary:' + line.employee_id,
        currency: batch.currency,
        kind,
        date: result.paid_on,
        reference,
        evidence,
        ...(kind === 'SETTLEMENT' && { amount: money(amount) }),
        statement_id: result.statement_id,
        line_number: result.line_number,
        reverses_id: original?.settlement_id,
      },
      { lineId: line.id },
    );
    if (!posted.recorded || !posted.settlementId)
      throw new ConflictException(
        'This bank evidence was already applied through a different payment workflow.',
      );
    await manager.query(
      `
      INSERT INTO payroll_payment_batch_events (company_id,funding_id,line_id,kind,amount,paid_on,bank_reference,
        evidence,event_hash,settlement_id,reverses_id,recorded_by,debit_account_id,credit_account_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    `,
      [
        companyId,
        funding.id,
        line.id,
        result.kind,
        money(amount),
        result.paid_on,
        reference,
        evidence,
        eventHash,
        posted.settlementId,
        original?.id ?? null,
        member,
        original
          ? original.credit_account_id
          : kind === 'SETTLEMENT'
            ? funding.salary_payable_id
            : null,
        original
          ? original.debit_account_id
          : kind === 'SETTLEMENT'
            ? funding.gl_account_id
            : null,
      ],
    );
    await manager.query(
      `
      UPDATE payroll_payment_batch_lines SET state=$3,paid=$4 WHERE (company_id,id)=($1,$2)
    `,
      [companyId, line.id, next, money(paid)],
    );
    if (kind !== 'FAILED')
      await synchronizePayrollLedger(manager, companyId, 1, {
        kind: 'RUN_CASH',
        key: String(posted.settlementId),
      });
    await this.auditEvent(
      actor,
      companyId,
      manager,
      'PAYROLL_PAYMENT_BATCH',
      batch.id,
      'payroll.payment_batch.result',
      {
        line: line.line_reference,
        result: result.kind,
        amount: money(amount),
        paidOn: result.paid_on,
        bankReference: reference,
        settlementId: posted.settlementId,
      },
    );
    return true;
  }

  private async requireStatementLine(
    manager: EntityManager,
    batch: Batch,
    funding: Funding,
    run: PayrollRun,
    line: Line,
    result: PaymentBatchResultDto,
    amount: bigint,
  ) {
    const [statement] = await manager.query<
      {
        source: string;
        rows: {
          lineNumber: number;
          date: string;
          currency: string;
          reference: string;
          amount: string;
          payrollNumber: string;
        }[];
      }[]
    >(
      `
      SELECT source,rows FROM payroll_statement_batches WHERE (company_id,run_id,id)=($1,$2,$3)
    `,
      [batch.company_id, batch.run_id, result.statement_id],
    );
    const entry = statement?.rows.find(
      ({ lineNumber }) => lineNumber === result.line_number,
    );
    const payrollNumber =
      run.results.find(({ employeeId }) => line.employee_id === employeeId)
        ?.report?.identity.number ??
      run.reportContext?.legacyIdentities?.[String(line.employee_id)]?.number;
    if (
      statement?.source.toLowerCase() !==
        funding.statement_source.toLowerCase() ||
      !entry ||
      entry.currency !== batch.currency ||
      entry.date !== result.paid_on ||
      cents(entry.amount) !== amount ||
      !payrollNumber ||
      entry.payrollNumber.trim().toUpperCase() !==
        payrollNumber.toUpperCase() ||
      entry.reference.trim().toUpperCase() !==
        result.bank_reference.trim().toUpperCase()
    )
      throw new ConflictException(
        'The statement line must match the employee, funding account, date, currency, amount and bank reference.',
      );
  }

  private async assertCurrentBatch(manager: EntityManager, batch: Batch) {
    this.requireExecutionDate(batch.value_date);
    const { run } = await this.lockedRun(
      manager,
      batch.company_id,
      batch.period_id,
    );
    const funding = await this.activeFunding(
      manager,
      batch.company_id,
      batch.funding_id,
    );
    const lines = await manager.query<Line[]>(
      `
      SELECT * FROM payroll_payment_batch_lines WHERE (company_id,batch_id)=($1,$2) ORDER BY id
    `,
      [batch.company_id, batch.id],
    );
    const current = await this.candidates(
      manager,
      run,
      funding,
      batch.value_date,
      lines.map(({ employee_id }) => employee_id),
    );
    if (
      batch.run_id !== run.id ||
      current.some(
        (it, i) =>
          it.destinationHash !== lines[i].destination_hash ||
          it.amount !== lines[i].amount ||
          it.account.id !== lines[i].account_id,
      ) ||
      digest(this.file(funding, batch.reference, batch.value_date, current)) !==
        batch.file_hash
    )
      throw new ConflictException(
        'The payable balance or verified destination changed. Review and prepare a new batch.',
      );
  }

  private async candidates(
    manager: EntityManager,
    run: PayrollRun,
    funding: Funding,
    date: string,
    ids: number[],
  ): Promise<Candidate[]> {
    const balances = new Map(
      (await this.settlements.balances(manager, run)).map((row) => [
        row.employeeId,
        row,
      ]),
    );
    const runs = new Map(run.results.map((row) => [row.employeeId, row]));
    const enrollmentIds = ids.flatMap((id) => runs.get(id)?.enrollmentId ?? []);
    const payslipIds = ids.flatMap(
      (id) => runs.get(id)?.publishedPayslipId ?? [],
    );
    const [enrollments, accounts, markedPaid] = await Promise.all([
      manager
        .getRepository(EmployeePayrollEnrollment)
        .findBy({ companyId: run.companyId, id: In(enrollmentIds) }),
      manager
        .getRepository(EmployeeBankAccount)
        .findBy({ employee_id: In(ids) }),
      manager.getRepository(PublishedPayslip).find({
        where: {
          companyId: run.companyId,
          id: In(payslipIds),
          paymentStatus: PublishedPayslipPaymentStatus.PAID,
        },
        select: { id: true },
      }),
    ]);
    const enrollmentById = new Map(enrollments.map((item) => [item.id, item]));
    const paidSlips = new Set(markedPaid.map(({ id }) => id));
    return ids.map((employeeId) => {
      const result = runs.get(employeeId);
      const balance = balances.get(employeeId);
      const enrollment = result && enrollmentById.get(result.enrollmentId);
      if (
        !result ||
        !balance ||
        balance.correctionReference ||
        balance.currency !== funding.currency ||
        cents(balance.outstanding) <= 0n ||
        enrollment?.employeeId !== employeeId ||
        enrollment.paymentMethod !== 'BANK_TRANSFER'
      )
        throw new ConflictException(
          'Employee #' +
            employeeId +
            ' has no eligible bank-transfer salary in this currency.',
        );
      if (result.publishedPayslipId && paidSlips.has(result.publishedPayslipId))
        throw new ConflictException(
          'Reconcile the already-paid payslip before creating another instruction for employee #' +
            employeeId +
            '.',
        );
      const account = selectEmployeePayrollBank(
        accounts.filter(
          (row) =>
            row.employee_id === employeeId &&
            row.verification_status !== 'ARCHIVED' &&
            coversEmployeeDate(row.effective_from, row.effective_to, date),
        ),
        funding.currency,
      );
      if (
        !account ||
        !account.verified_at ||
        !account.bank_code ||
        !account.account_name
      )
        throw new ConflictException(
          'Verify the beneficiary account for employee #' +
            employeeId +
            ' before preparing the batch.',
        );
      if (cents(balance.outstanding) > cents(funding.max_line_amount))
        throw new ConflictException(
          'Employee #' + employeeId + ' exceeds the approved transfer limit.',
        );
      const destinationHash = fieldFingerprint(
        JSON.stringify([
          account.id,
          account.account_number,
          account.account_name,
          account.bank_code,
          account.bank_branch_code,
          account.updated_at,
          account.verified_at,
        ]),
        'payroll.bank-destination:' + run.companyId,
      );
      if (!destinationHash)
        throw new ServiceUnavailableException(
          'Configure the payroll field encryption key before preparing bank instructions.',
        );
      return {
        account,
        destinationHash,
        employeeId,
        name: balance.label,
        amount: balance.outstanding,
        payrollNumber:
          result.report?.identity.number ??
          run.reportContext?.legacyIdentities?.[String(employeeId)]?.number ??
          String(employeeId),
      };
    });
  }

  private file(
    funding: Funding,
    reference: string,
    date: string,
    rows: Candidate[],
  ) {
    const { columns, delimiter, include_header: header } = funding.layout;
    const debit = decryptField(
      funding.encrypted_account,
      fundingContext(funding.company_id),
    );
    const line = (values: string[]) =>
      values.map((value) => encodeCell(value, delimiter)).join(delimiter);
    const rowsText = rows.map((row, index) => {
      const values: Record<PaymentFileField, string> = {
        LINE_REFERENCE: this.lineReference(reference, index),
        DEBIT_ACCOUNT: debit,
        BENEFICIARY_ACCOUNT: row.account.account_number,
        BENEFICIARY_NAME: row.account.account_name!,
        BANK_CODE: row.account.bank_code!,
        BRANCH_CODE: row.account.bank_branch_code ?? '',
        AMOUNT: row.amount,
        CURRENCY: funding.currency,
        VALUE_DATE: date,
        PAYROLL_NUMBER: row.payrollNumber,
        BATCH_REFERENCE: reference,
      };
      if (columns.some(({ field }) => !values[field].trim()))
        throw new ConflictException(
          'Complete the destination fields required by the approved bank layout.',
        );
      return line(columns.map(({ field }) => values[field]));
    });
    return (
      [
        ...(header ? [line(columns.map(({ label }) => label))] : []),
        ...rowsText,
      ].join('\r\n') + '\r\n'
    );
  }

  private lineReference(reference: string, index: number) {
    return reference + '-' + String(index + 1).padStart(4, '0');
  }

  private requireExecutionDate(date: string) {
    if (date < payrollBusinessDate())
      throw new ConflictException('Choose today or a future bank value date.');
  }

  private async activeFunding(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const account = await this.requireFunding(manager, companyId, id);
    if (!account.verified_by || account.disabled_at)
      throw new ConflictException(
        'Choose a verified active funding account and bank layout.',
      );
    await this.cashAccount(manager, companyId, account.gl_account_id);
    return account;
  }

  private async requireFunding(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const [row] = await manager.query<Funding[]>(
      'SELECT * FROM payroll_funding_accounts WHERE (company_id,id)=($1,$2)',
      [companyId, id],
    );
    if (!row) throw new NotFoundException('Payroll funding account not found.');
    return row;
  }

  private async lockedRun(
    manager: EntityManager,
    companyId: number,
    periodId: number,
  ) {
    const period = await manager
      .getRepository(PayrollPeriod)
      .findOneBy({ companyId, id: periodId });
    if (!period) throw new NotFoundException('Payroll period not found.');
    const run = await manager
      .getRepository(PayrollRun)
      .findOneBy({ companyId, periodId, status: 'LOCKED' });
    if (!run)
      throw new ConflictException(
        'Lock payroll before preparing salary payment batches.',
      );
    return { run, period };
  }

  private async requireBatch(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const [row] = await manager.query<Batch[]>(
      `
      SELECT *,value_date::text FROM payroll_payment_batches WHERE (company_id,id)=($1,$2)
    `,
      [companyId, id],
    );
    if (!row) throw new NotFoundException('Payroll payment batch not found.');
    return row;
  }
}
