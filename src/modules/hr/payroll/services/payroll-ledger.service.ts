import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { replaceAsciiControls } from '../../../../common/utils/ascii-control.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  LedgerDecisionDto,
  LedgerDraftDto,
  LedgerErpDestinationDto,
  LedgerErpOutcomeDto,
  LedgerErpQueueDto,
} from '../dto/payroll-ledger.dto';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import {
  journalLines,
  monthOf,
  openLedgerPeriod,
  postJournal,
  reverseLines,
  sourceReversalOriginal,
  synchronizePayrollLedger,
  validateAccounts,
  type LedgerJournal,
  type LedgerLine,
  type LedgerSource,
} from './payroll-ledger-posting';
import { PayrollMoney as Money } from './payroll-money.util';
import { payrollBusinessDate } from './payroll-setup.helpers';

export const ledgerWrite = ['payroll:accounting'];
export const ledgerReview = ['payroll:runs-approve', 'payroll:workflow-manage'];
export const ledgerRead = [
  ...ledgerWrite,
  ...ledgerReview,
  'payroll:config-read',
  'payroll:config',
];
type Scope = { companyId: number; memberId: number };
type Draft = Omit<LedgerDraftDto, 'lines'> & {
  id: number;
  lines: LedgerLine[];
  state: 'SUBMITTED' | 'POSTED' | 'REJECTED';
  version: number;
  prepared_by: number;
};
type LedgerSettings = { starts_on: string };
type Destination = LedgerErpDestinationDto & { id: number };
type Delivery = {
  id: number;
  payload: Record<string, unknown>;
  status: 'READY' | 'EXPORTED' | 'ACKNOWLEDGED' | 'FAILED';
  attempts: number;
  destination_id: number;
  external_reference: string | null;
  delivery_note: string | null;
};

function assertMonth(date: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(date) || date.startsWith('0000-'))
    throw new BadRequestException('Use the first day of an accounting month.');
}

@Injectable()
export class PayrollLedgerService {
  private readonly logger = new Logger(PayrollLedgerService.name);

  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
  ) {}

  private async scope(
    actor: AuthenticatedUser,
    permissions: string[],
  ): Promise<Scope> {
    if (
      !permissions.some((permission) =>
        hasPermission(actor.permissions, permission),
      )
    )
      throw new ForbiddenException(
        'Payroll accounting permission is required.',
      );
    const narrowed = narrowActorToPermissions(actor, permissions);
    const companyId = this.access.ensureActorCompanyId(narrowed);
    if ((await this.access.getAccessibleEmployeeIds(narrowed)) !== null)
      throw new ForbiddenException(
        'Company-wide payroll access is required for the accounting ledger.',
      );
    return { companyId, memberId: this.access.ensureActorMembershipId(actor) };
  }

  private transaction<T>(
    companyId: number,
    work: (manager: EntityManager) => Promise<T>,
  ) {
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      return work(manager);
    });
  }

  private auditEvent(
    actor: AuthenticatedUser,
    company: number,
    manager: EntityManager,
    action: string,
    entityId: string | number,
    summary: Record<string, unknown>,
  ) {
    return this.audit.log(
      {
        actor,
        companyId: company,
        entityType: 'PAYROLL_ACCOUNTING',
        entityId,
        action: 'payroll.ledger.' + action,
        summary,
      },
      manager,
    );
  }

  private async settings(manager: EntityManager, company: number) {
    const [row] = await manager.query<LedgerSettings[]>(
      'SELECT starts_on::text FROM payroll_ledger_settings WHERE company_id=$1',
      [company],
    );
    return row;
  }

  @Cron('*/2 * * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    name: 'payroll-ledger-posting',
    waitForCompletion: true,
    disabled: process.env.NODE_ENV === 'test',
  })
  async synchronizeOpenLedgers() {
    const settings = await this.db.query<{ company_id: number }[]>(`
      SELECT s.company_id FROM payroll_ledger_settings s JOIN companies c ON c.id=s.company_id
      WHERE c.status='active' ORDER BY s.company_id
    `);
    for (const { company_id: company } of settings) {
      try {
        await this.transaction(company, (manager) =>
          synchronizePayrollLedger(manager, company),
        );
      } catch {
        this.logger.warn(
          'Payroll accounting synchronization failed for company ' +
            company +
            '.',
        );
      }
    }
  }

  async openPeriod(actor: AuthenticatedUser, month: string) {
    assertMonth(month);
    const { companyId, memberId } = await this.scope(actor, ledgerWrite);
    return this.transaction(companyId, async (manager) => {
      const settings = await this.settings(manager, companyId);
      if (settings && month < settings.starts_on)
        throw new ConflictException(
          'Choose an accounting period on or after the approved ledger start.',
        );
      if (!settings)
        await manager.query(
          'INSERT INTO payroll_ledger_settings(company_id,starts_on,configured_by) VALUES($1,$2,$3)',
          [companyId, month, memberId],
        );
      const [period] = await manager.query<{ month_start: string }[]>(
        `
        INSERT INTO payroll_ledger_periods(company_id,month_start,opened_by)
        VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING month_start::text
      `,
        [companyId, month, memberId],
      );
      if (!period) return { month_start: month };
      await this.auditEvent(actor, companyId, manager, 'period_opened', month, {
        month,
      });
      await synchronizePayrollLedger(manager, companyId);
      return period;
    });
  }

  async sync(actor: AuthenticatedUser) {
    const { companyId } = await this.scope(actor, ledgerWrite);
    return this.transaction(companyId, async (manager) => {
      const result = await synchronizePayrollLedger(manager, companyId);
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'synchronized',
        companyId,
        result,
      );
      return result;
    });
  }

  async closePeriod(actor: AuthenticatedUser, month: string, evidence: string) {
    assertMonth(month);
    const { companyId, memberId } = await this.scope(actor, ledgerReview);
    return this.transaction(companyId, async (manager) => {
      await openLedgerPeriod(manager, companyId, month);
      if (month >= monthOf(payrollBusinessDate()))
        throw new ConflictException(
          'Close the accounting period after its final calendar day.',
        );
      await synchronizePayrollLedger(manager, companyId);
      const [open] = await manager.query<
        { earlier: boolean; pending: boolean; drafts: boolean }[]
      >(
        `
        SELECT EXISTS (
          SELECT 1 FROM payroll_ledger_settings s
          CROSS JOIN LATERAL generate_series(s.starts_on,$2::date-interval '1 month',interval '1 month') m(start)
          LEFT JOIN payroll_ledger_periods p ON (p.company_id,p.month_start)=(s.company_id,m.start::date)
          WHERE s.company_id=$1 AND p.closed_at IS NULL
        ) AS earlier,
        EXISTS (SELECT 1 FROM payroll_ledger_sources s JOIN payroll_ledger_settings settings USING(company_id)
          WHERE s.company_id=$1 AND s.source_on>=settings.starts_on AND s.source_on<$2::date+interval '1 month'
            AND NOT EXISTS(SELECT 1 FROM payroll_ledger_journals j WHERE
              (j.company_id,j.source_kind,j.source_key,j.currency)=(s.company_id,s.source_kind,s.source_key,s.currency))) AS pending,
        EXISTS (SELECT 1 FROM payroll_ledger_drafts WHERE company_id=$1 AND state='SUBMITTED'
          AND posting_on<$2::date+interval '1 month') AS drafts
      `,
        [companyId, month],
      );
      if (open.earlier)
        throw new ConflictException('Close earlier accounting periods first.');
      if (open.pending || open.drafts)
        throw new ConflictException(
          'Resolve unposted payroll sources and pending journals before closing.',
        );
      await manager.query(
        `
        UPDATE payroll_ledger_periods SET closed_at=now(),closed_by=$3,close_evidence=$4
        WHERE (company_id,month_start)=($1,$2)
      `,
        [companyId, month, memberId, evidence.trim()],
      );
      await this.auditEvent(actor, companyId, manager, 'period_closed', month, {
        evidence: evidence.trim(),
      });
      return { month_start: month };
    });
  }

  async workspace(actor: AuthenticatedUser, month?: string) {
    const { companyId } = await this.scope(actor, ledgerRead);
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const settings = await this.settings(manager, companyId);
      const periods = await manager.query<
        { month_start: string; closed_at: Date | null }[]
      >(
        `
        SELECT month_start::text,closed_at,close_evidence FROM payroll_ledger_periods
        WHERE company_id=$1 ORDER BY month_start DESC
      `,
        [companyId],
      );
      const selected =
        month ?? periods[0]?.month_start ?? monthOf(payrollBusinessDate());
      assertMonth(selected);
      const accounts = await manager.query<
        {
          id: number;
          code: string;
          name: string;
          status: string;
          account_type: string;
        }[]
      >(
        `
        SELECT id,code,name,status,account_type FROM payroll_gl_accounts WHERE company_id=$1 ORDER BY code
      `,
        [companyId],
      );
      const journals = await manager.query<LedgerJournal[]>(
        `
        SELECT j.*,j.posting_on::text,j.source_on::text FROM payroll_ledger_journals j
        WHERE (j.company_id,j.month_start)=($1,$2) ORDER BY j.posting_on DESC,j.id DESC
      `,
        [companyId, selected],
      );
      const trialBalance = await this.trialBalance(
        manager,
        companyId,
        selected,
      );
      const pending = await manager.query<
        {
          source_kind: string;
          source_key: string;
          currency: string;
          source_on: string;
          reference: string;
          description: string;
          reason: string;
          employee_delta: string | null;
          employer_delta: string | null;
          amount: string | null;
          reverses_journal_id: number | null;
        }[]
      >(
        `
        SELECT s.source_kind,s.source_key,s.currency,s.source_on::text,s.reference,s.description,
          s.payload->>'employee_delta' AS employee_delta,s.payload->>'employer_delta' AS employer_delta,
          s.payload->>'amount' AS amount, original.id AS reverses_journal_id,
          COALESCE(i.reason,CASE WHEN p.closed_at IS NOT NULL THEN 'Source date falls in a closed accounting period'
            WHEN p.month_start IS NULL THEN 'Open the accounting period for the source date'
            ELSE 'Awaiting accounting synchronization' END) AS reason
        FROM payroll_ledger_sources s JOIN payroll_ledger_settings settings ON settings.company_id=s.company_id
        LEFT JOIN payroll_ledger_periods p ON p.company_id=s.company_id AND p.month_start=date_trunc('month',s.source_on)::date
        LEFT JOIN payroll_ledger_issues i ON (i.company_id,i.source_kind,i.source_key,i.currency)=
          (s.company_id,s.source_kind,s.source_key,s.currency)
        LEFT JOIN payroll_ledger_journals original ON (original.company_id,original.source_kind,original.source_key,original.currency)=
          (s.company_id,s.payload->>'reverse_kind',s.payload->>'reverse_key',s.currency)
        WHERE s.company_id=$1 AND s.source_on>=settings.starts_on AND s.source_on<$2::date+interval '1 month'
          AND NOT EXISTS(SELECT 1 FROM payroll_ledger_journals j WHERE
            (j.company_id,j.source_kind,j.source_key,j.currency)=(s.company_id,s.source_kind,s.source_key,s.currency))
        ORDER BY s.source_on,s.source_kind,s.source_key
      `,
        [companyId, selected],
      );
      const drafts = await manager.query<Draft[]>(
        `
        SELECT *,posting_on::text FROM payroll_ledger_drafts WHERE company_id=$1
          AND (state='SUBMITTED' OR (posting_on>=$2 AND posting_on<$2::date+interval '1 month')) ORDER BY id DESC
      `,
        [companyId, selected],
      );
      const destinations = await manager.query<Destination[]>(
        'SELECT id,code,label,account_map,cost_centre_map FROM payroll_ledger_erp_destinations WHERE company_id=$1 ORDER BY code',
        [companyId],
      );
      const deliveries = await manager.query<
        (Delivery & { journal_id: number })[]
      >(
        `
        SELECT d.id,d.destination_id,d.journal_id,d.status,d.attempts,d.external_reference,d.delivery_note
        FROM payroll_ledger_erp_deliveries d JOIN payroll_ledger_journals j ON (j.company_id,j.id)=(d.company_id,d.journal_id)
        WHERE (j.company_id,j.month_start)=($1,$2) ORDER BY d.id DESC
      `,
        [companyId, selected],
      );
      return {
        starts_on: settings?.starts_on ?? null,
        periods,
        month: selected,
        accounts,
        journals,
        balances: trialBalance,
        pending,
        drafts,
        destinations,
        deliveries,
      };
    });
  }

  private trialBalance(manager: EntityManager, company: number, month: string) {
    return manager.query<
      {
        account_id: number;
        code: string;
        name: string;
        account_type: string;
        currency: string;
        opening: string;
        debit: string;
        credit: string;
        closing: string;
      }[]
    >(
      `
      SELECT l.account_id,a.code,a.name,a.account_type,j.currency,
        COALESCE(SUM(l.debit-l.credit) FILTER(WHERE j.posting_on<$2),0)::text AS opening,
        COALESCE(SUM(l.debit) FILTER(WHERE j.posting_on>=$2),0)::text AS debit,
        COALESCE(SUM(l.credit) FILTER(WHERE j.posting_on>=$2),0)::text AS credit,
        SUM(l.debit-l.credit)::text AS closing
      FROM payroll_ledger_lines l JOIN payroll_ledger_journals j ON (j.company_id,j.id)=(l.company_id,l.journal_id)
      JOIN payroll_gl_accounts a ON (a.company_id,a.id)=(l.company_id,l.account_id)
      WHERE j.company_id=$1 AND j.posting_on<$2::date+interval '1 month'
      GROUP BY l.account_id,a.code,a.name,a.account_type,j.currency ORDER BY j.currency,a.code
    `,
      [company, month],
    );
  }

  async journal(actor: AuthenticatedUser, id: number) {
    const { companyId } = await this.scope(actor, ledgerRead);
    const journal = await this.requireJournal(this.db.manager, companyId, id);
    return {
      ...journal,
      lines: await journalLines(this.db.manager, companyId, id),
    };
  }

  async createDraft(actor: AuthenticatedUser, dto: LedgerDraftDto) {
    const { companyId, memberId } = await this.scope(actor, ledgerWrite);
    return this.transaction(companyId, async (manager) => {
      await openLedgerPeriod(manager, companyId, dto.posting_on);
      const { source, reversing, lines } = await this.draftPosting(
        manager,
        companyId,
        dto,
      );
      await validateAccounts(manager, companyId, lines, !reversing && !source);
      const [row] = await manager.query<{ id: number; version: number }[]>(
        `
        INSERT INTO payroll_ledger_drafts(company_id,reference,kind,posting_on,currency,description,evidence,lines,
          linked_kind,linked_key,reverses_id,prepared_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)
        ON CONFLICT(company_id,reference) DO NOTHING RETURNING id,version
      `,
        [
          companyId,
          dto.reference.toUpperCase(),
          dto.kind,
          dto.posting_on,
          dto.currency,
          dto.description.trim(),
          dto.evidence.trim(),
          JSON.stringify(lines),
          source?.source_kind ?? null,
          source?.source_key ?? null,
          reversing?.id ?? null,
          memberId,
        ],
      );
      if (!row)
        throw new ConflictException(
          'This accounting draft reference is already in use.',
        );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'draft_submitted',
        row.id,
        {
          reference: dto.reference,
          currency: dto.currency,
          kind: dto.kind,
          source: dto.linked_key,
        },
      );
      return row;
    });
  }

  private async draftPosting(
    manager: EntityManager,
    company: number,
    dto: LedgerDraftDto | Draft,
  ) {
    const preparedSource = dto.kind === 'SOURCE' && 'id' in dto;
    if (
      (!preparedSource &&
        (dto.kind === 'REVERSAL') !== Boolean(dto.reverses_id)) ||
      (dto.kind === 'SOURCE'
        ? !dto.linked_kind || !dto.linked_key
        : Boolean(dto.linked_kind || dto.linked_key))
    )
      throw new BadRequestException(
        'Link the original journal for a reversal or the payroll source for a reviewed posting.',
      );
    const settings = await this.settings(manager, company);
    if (dto.kind === 'OPENING' && settings?.starts_on !== dto.posting_on)
      throw new BadRequestException(
        'Date the opening journal on the first day of the ledger.',
      );
    const source = dto.linked_kind
      ? await this.requireUnpostedSource(manager, company, dto)
      : undefined;
    const manualOriginal =
      dto.kind === 'REVERSAL' && dto.reverses_id
        ? await this.requireJournal(manager, company, dto.reverses_id)
        : undefined;
    if (
      manualOriginal &&
      (!['MANUAL', 'OPENING'].includes(manualOriginal.source_kind) ||
        dto.currency !== manualOriginal.currency)
    )
      throw new ConflictException(
        'Use the matching source workflow to reverse payroll postings. Reverse manual journals in their original currency.',
      );
    const reversing =
      manualOriginal ??
      (source && (await sourceReversalOriginal(manager, source)));
    if (preparedSource && (dto.reverses_id ?? null) !== (reversing?.id ?? null))
      throw new ConflictException(
        'The original accounting source has changed. Reject this draft and prepare a new one.',
      );
    if (reversing) {
      if (manualOriginal?.source_kind === 'OPENING') {
        const [{ linked }] = await manager.query<{ linked: boolean }[]>(
          `
          SELECT EXISTS(SELECT 1 FROM payroll_opening_obligation_lines l
          JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
          WHERE l.company_id=$1 AND l.kind='GL' AND l.target_id=$2 AND b.status='POSTED') AS linked`,
          [company, reversing.id],
        );
        if (linked)
          throw new ConflictException(
            'Use a reviewed adjustment linked to the approved opening obligations.',
          );
      }
      if (dto.posting_on < reversing.posting_on)
        throw new BadRequestException(
          'Date the reversal on or after the original journal posting date.',
        );
      const [existing] = await manager.query<{ id: number }[]>(
        'SELECT id FROM payroll_ledger_journals WHERE (company_id,reverses_id)=($1,$2)',
        [company, reversing.id],
      );
      if (existing)
        throw new ConflictException('The journal has already been reversed.');
    }
    if (source && dto.posting_on < source.source_on)
      throw new BadRequestException(
        'Use a posting date on or after the source date.',
      );
    const lines = reversing
      ? await reverseLines(manager, company, reversing.id)
      : (dto.lines ?? []);
    const sourceAmount = Money.toCents(source?.payload.amount);
    if (
      !reversing &&
      sourceAmount !== 0n &&
      lines.reduce((sum, line) => sum + Money.toCents(line.debit), 0n) !==
        (sourceAmount > 0n ? sourceAmount : -sourceAmount)
    )
      throw new BadRequestException(
        'The journal total must equal the verified cash amount.',
      );
    return { source, reversing, lines };
  }

  async decideDraft(
    actor: AuthenticatedUser,
    id: number,
    dto: LedgerDecisionDto,
  ) {
    const { companyId, memberId } = await this.scope(actor, ledgerReview);
    return this.transaction(companyId, async (manager) => {
      const [draft] = await manager.query<Draft[]>(
        'SELECT *,posting_on::text FROM payroll_ledger_drafts WHERE (company_id,id)=($1,$2)',
        [companyId, id],
      );
      if (!draft)
        throw new NotFoundException('Payroll accounting draft not found.');
      if (draft.prepared_by === memberId)
        throw new ForbiddenException(
          'A separate reviewer must decide this draft.',
        );
      if (draft.version !== dto.expected_version || draft.state !== 'SUBMITTED')
        throw new ConflictException('The accounting draft has changed.');
      let journalId: number | null = null;
      if (dto.action === 'POST') {
        const { source, reversing, lines } = await this.draftPosting(
          manager,
          companyId,
          draft,
        );
        const key =
          source?.source_key ??
          (draft.kind === 'OPENING' ? 'BALANCES' : String(id));
        const kind =
          source?.source_kind ??
          (draft.kind === 'ADJUSTMENT' ? 'MANUAL' : draft.kind);
        journalId = await postJournal(
          manager,
          {
            company_id: companyId,
            posting_on: draft.posting_on,
            source_on: source?.source_on ?? draft.posting_on,
            source_kind: kind,
            source_key: key,
            currency: draft.currency,
            reference: source?.reference ?? draft.reference,
            description: draft.description,
            evidence: draft.evidence,
            draft_id: id,
            reverses_id: reversing?.id,
            posted_by: memberId,
          },
          lines,
          !reversing && !source,
        );
        if (!journalId)
          throw new ConflictException(
            'A journal is already posted for this source and currency.',
          );
      }
      const state = dto.action === 'POST' ? 'POSTED' : 'REJECTED';
      await manager.query(
        `
        UPDATE payroll_ledger_drafts SET state=$3,decided_by=$4,decided_at=now(),version=version+1
        WHERE (company_id,id)=($1,$2)
      `,
        [companyId, id, state, memberId],
      );
      await this.auditEvent(actor, companyId, manager, 'draft_decided', id, {
        state,
        journalId,
        decisionEvidence: dto.evidence.trim(),
      });
      return { id, state, journal_id: journalId };
    });
  }

  private async requireUnpostedSource(
    manager: EntityManager,
    company: number,
    dto: Pick<LedgerDraftDto, 'linked_kind' | 'linked_key' | 'currency'>,
  ) {
    const [source] = await manager.query<LedgerSource[]>(
      `
      SELECT s.*,s.source_on::text FROM payroll_ledger_sources s JOIN payroll_ledger_settings settings USING(company_id)
      WHERE (s.company_id,s.source_kind,s.source_key,s.currency)=($1,$2,$3,$4) AND s.source_on>=settings.starts_on
        AND NOT EXISTS(SELECT 1 FROM payroll_ledger_journals j WHERE
          (j.company_id,j.source_kind,j.source_key,j.currency)=(s.company_id,s.source_kind,s.source_key,s.currency))
    `,
      [company, dto.linked_kind, dto.linked_key, dto.currency],
    );
    if (!source)
      throw new ConflictException(
        'Select a current unposted payroll source in the same currency.',
      );
    return source;
  }

  private async requireJournal(
    manager: EntityManager,
    company: number,
    id: number,
  ) {
    const [journal] = await manager.query<LedgerJournal[]>(
      `
      SELECT *,posting_on::text,source_on::text FROM payroll_ledger_journals WHERE (company_id,id)=($1,$2)
    `,
      [company, id],
    );
    if (!journal)
      throw new NotFoundException('Posted payroll journal not found.');
    return journal;
  }

  async destination(actor: AuthenticatedUser, dto: LedgerErpDestinationDto) {
    const { companyId, memberId } = await this.scope(actor, ledgerWrite);
    const accountMap = this.cleanMapping(dto.account_map);
    const costMap = this.cleanMapping(dto.cost_centre_map);
    return this.transaction(companyId, async (manager) => {
      if (!(await this.settings(manager, companyId)))
        throw new ConflictException(
          'Open the payroll ledger before adding an ERP destination.',
        );
      const [row] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_ledger_erp_destinations(company_id,code,label,account_map,cost_centre_map,updated_by)
        VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)
        ON CONFLICT(company_id,code) DO UPDATE SET label=excluded.label,account_map=excluded.account_map,
          cost_centre_map=excluded.cost_centre_map,updated_by=excluded.updated_by RETURNING id
      `,
        [
          companyId,
          dto.code,
          dto.label.trim(),
          JSON.stringify(accountMap),
          JSON.stringify(costMap),
          memberId,
        ],
      );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'erp_destination_saved',
        row.id,
        {
          code: dto.code,
          mappedAccounts: Object.keys(accountMap).length,
          mappedCostCentres: Object.keys(costMap).length,
        },
      );
      return row;
    });
  }

  private cleanMapping(mapping: Record<string, string>) {
    const entries = Object.entries(mapping);
    if (
      entries.length > 500 ||
      entries.some(
        ([key, value]) =>
          !key.trim() ||
          key.length > 120 ||
          typeof value !== 'string' ||
          !value.trim() ||
          value.length > 120,
      )
    )
      throw new BadRequestException(
        'Use up to 500 local and external mapping codes.',
      );
    return Object.fromEntries(
      entries.map(([local, external]) => [local.trim(), external.trim()]),
    );
  }

  async queueExport(actor: AuthenticatedUser, dto: LedgerErpQueueDto) {
    const { companyId } = await this.scope(actor, ledgerWrite);
    return this.transaction(companyId, async (manager) => {
      const [already] = await manager.query<{ id: number }[]>(
        `
        SELECT id FROM payroll_ledger_erp_deliveries WHERE (company_id,destination_id,journal_id)=($1,$2,$3)
      `,
        [companyId, dto.destination_id, dto.journal_id],
      );
      if (already) return already;
      const journal = await this.requireJournal(
        manager,
        companyId,
        dto.journal_id,
      );
      const [destination] = await manager.query<Destination[]>(
        'SELECT * FROM payroll_ledger_erp_destinations WHERE (company_id,id)=($1,$2)',
        [companyId, dto.destination_id],
      );
      if (!destination)
        throw new NotFoundException('ERP destination not found.');
      const lines = await journalLines(manager, companyId, journal.id);
      const payload = {
        schema_version: 1,
        journal_key: 'HRMS-' + companyId + '-' + journal.id,
        company_id: companyId,
        journal_id: journal.id,
        source_kind: journal.source_kind,
        source_key: journal.source_key,
        source_on: journal.source_on,
        posting_on: journal.posting_on,
        reference: journal.reference,
        currency: journal.currency,
        total: journal.total,
        reverses_journal_id: journal.reverses_id,
        lines: lines.map((line) => {
          const account = Object.hasOwn(
            destination.account_map,
            line.account_code,
          )
            ? destination.account_map[line.account_code]
            : undefined;
          const centre =
            line.cost_centre &&
            Object.hasOwn(destination.cost_centre_map, line.cost_centre)
              ? destination.cost_centre_map[line.cost_centre]
              : undefined;
          if (!account || (line.cost_centre && !centre))
            throw new ConflictException(
              'Map every account and recorded cost centre before exporting the journal.',
            );
          return {
            account,
            local_account: line.account_code,
            cost_centre: centre ?? null,
            debit: line.debit,
            credit: line.credit,
            memo: line.memo ?? null,
          };
        }),
      };
      const [row] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_ledger_erp_deliveries(company_id,destination_id,journal_id,payload)
        VALUES($1,$2,$3,$4::jsonb) RETURNING id
      `,
        [companyId, destination.id, journal.id, JSON.stringify(payload)],
      );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'erp_export_queued',
        row.id,
        { journalId: journal.id, destination: destination.code },
      );
      return row;
    });
  }

  async downloadExport(
    actor: AuthenticatedUser,
    id: number,
    format: 'json' | 'csv',
  ) {
    const { companyId } = await this.scope(actor, ledgerWrite);
    return this.transaction(companyId, async (manager) => {
      const row = await this.requireDelivery(manager, companyId, id);
      if (row.status !== 'ACKNOWLEDGED')
        await manager.query(
          `
          UPDATE payroll_ledger_erp_deliveries SET status='EXPORTED',attempts=attempts+1,last_attempt_at=now()
          WHERE (company_id,id)=($1,$2)
        `,
          [companyId, id],
        );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'erp_export_downloaded',
        id,
        { format, journalKey: row.payload.journal_key },
      );
      if (format === 'json')
        return Buffer.from(JSON.stringify(row.payload, null, 2), 'utf8');
      const rows = [
        [
          'journal_key',
          'posting_on',
          'currency',
          'account',
          'cost_centre',
          'debit',
          'credit',
          'memo',
        ],
      ];
      for (const line of row.payload.lines as Record<string, string | null>[])
        rows.push([
          String(row.payload.journal_key),
          String(row.payload.posting_on),
          String(row.payload.currency),
          line.account!,
          line.cost_centre ?? '',
          line.debit!,
          line.credit!,
          line.memo ?? '',
        ]);
      const csv = rows
        .map((values) =>
          values
            .map((value) => {
              const text = replaceAsciiControls(value);
              return (
                '"' +
                (/^\s*[=+\-@]/.test(text) ? "'" : '') +
                text.replace(/"/g, '""') +
                '"'
              );
            })
            .join(','),
        )
        .join('\r\n');
      return Buffer.from(csv + '\r\n', 'utf8');
    });
  }

  async exportOutcome(
    actor: AuthenticatedUser,
    id: number,
    dto: LedgerErpOutcomeDto,
  ) {
    const { companyId } = await this.scope(actor, ledgerWrite);
    return this.transaction(companyId, async (manager) => {
      const row = await this.requireDelivery(manager, companyId, id);
      const external = dto.external_reference?.trim() ?? null;
      if (
        row.status === dto.status &&
        row.external_reference === external &&
        row.delivery_note === dto.evidence.trim()
      )
        return { id, status: row.status };
      if (row.status !== 'EXPORTED')
        throw new ConflictException(
          'Record the outcome against an exported journal attempt.',
        );
      if (dto.status === 'ACKNOWLEDGED' && !external)
        throw new BadRequestException('Enter the ERP journal reference.');
      if (external) {
        const [duplicate] = await manager.query<{ id: number }[]>(
          'SELECT id FROM payroll_ledger_erp_deliveries WHERE (company_id,destination_id,external_reference)=($1,$2,$3) AND id<>$4',
          [companyId, row.destination_id, external, id],
        );
        if (duplicate)
          throw new ConflictException(
            'This external reference is already assigned to another journal.',
          );
      }
      await manager.query(
        `
        UPDATE payroll_ledger_erp_deliveries SET status=$3,external_reference=$4,delivery_note=$5
        WHERE (company_id,id)=($1,$2)
      `,
        [companyId, id, dto.status, external, dto.evidence.trim()],
      );
      await this.auditEvent(
        actor,
        companyId,
        manager,
        'erp_export_outcome',
        id,
        { status: dto.status, externalReference: external },
      );
      return { id, status: dto.status };
    });
  }

  private async requireDelivery(
    manager: EntityManager,
    company: number,
    id: number,
  ) {
    const [row] = await manager.query<Delivery[]>(
      'SELECT * FROM payroll_ledger_erp_deliveries WHERE (company_id,id)=($1,$2)',
      [company, id],
    );
    if (!row) throw new NotFoundException('ERP delivery not found.');
    return row;
  }
}
