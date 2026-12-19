import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { companyPermissionDecision } from '../../../../common/authorization/company-action-authorization';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { stableStringify } from '../../shared/hr.utils';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import type {
  OpeningObligationBatchDto,
  OpeningObligationDecisionDto,
  OpeningObligationLineDto,
  OpeningObligationRemittanceDto,
} from './opening-obligation.dto';
import { PayrollAuditService } from '../services/payroll-audit.service';
import { lockPayrollLifecycle } from '../services/payroll-change-window';
import {
  obligationAccountTotals,
  requireCleanOpeningObligation,
  validateOpeningObligation,
  type OpeningObligationPeriod,
} from './opening-obligation-validation';
import {
  journalLines,
  monthOf,
  pair,
  postJournal,
  reverseLines,
  type LedgerLine,
} from '../services/payroll-ledger-posting';
import { PayrollMoney as Money } from '../services/payroll-money.util';
import { payrollBusinessDate } from '../services/payroll-setup.helpers';

export const obligationWrite = ['payroll:accounting'];
export const obligationReview = [
  'payroll:runs-approve',
  'payroll:workflow-manage',
];
export const obligationRead = [
  ...obligationWrite,
  ...obligationReview,
  'payroll:payments-confirm',
];
type Batch = Pick<
  OpeningObligationBatchDto,
  'reference' | 'cutover_on' | 'controls' | 'source_evidence'
> & {
  id: number;
  status: 'STAGED' | 'POSTED' | 'REJECTED';
  payload_hash: string;
  prepared_by: number;
  reviewed_by: number | null;
  review_evidence: string | null;
  has_historical_ytd: boolean;
};
type SavedLine = {
  id: number;
  kind: OpeningObligationLineDto['kind'] | 'YTD';
  detail: OpeningObligationLineDto;
};
type Remittance = Omit<OpeningObligationRemittanceDto, 'reverses_id'> & {
  id: number;
  liability_id: number;
  journal_id: number;
  reverses_id: number | null;
};
const cents = (value: string | number | null | undefined) =>
  Money.toCents(value);
const money = (value: bigint) => Money.fromCents(value);

@Injectable()
export class OpeningObligationService {
  constructor(
    private readonly db: DataSource,
    private readonly audit: PayrollAuditService,
  ) {}

  private company(actor: AuthenticatedUser, needed: string[]) {
    return companyPermissionDecision(actor, [needed], 'company');
  }

  async workspace(actor: AuthenticatedUser) {
    const { companyId, membershipId } = this.company(actor, obligationRead);
    const [batches, periods, accounts] = await Promise.all([
      this.db.query<Batch[]>(
        `SELECT id,reference,cutover_on::text,status,prepared_by,reviewed_by,review_evidence,
        source_evidence,controls,prepared_at,reviewed_at FROM payroll_opening_obligation_batches WHERE company_id=$1 ORDER BY id DESC LIMIT 50`,
        [companyId],
      ),
      this.db.query<
        {
          id: number;
          name: string;
          start_date: string;
          end_date: string;
          calendar: string;
        }[]
      >(
        `SELECT p.id,p.name,p.start_date::text,p.end_date::text,c.code AS calendar
        FROM payroll_periods p JOIN payroll_calendars c ON (c.company_id,c.id)=(p.company_id,p.calendar_id)
        WHERE p.company_id=$1 AND p.status IN ('SCHEDULED','OPEN','PROCESSING') ORDER BY p.start_date,p.id LIMIT 150`,
        [companyId],
      ),
      this.db.query<
        { id: number; code: string; name: string; account_type: string }[]
      >(
        `SELECT id,code,name,account_type FROM payroll_gl_accounts WHERE company_id=$1 AND status='ACTIVE' ORDER BY code`,
        [companyId],
      ),
    ]);
    return { membership_id: membershipId, batches, periods, accounts };
  }

  async detail(actor: AuthenticatedUser, id: number, after?: number) {
    const { companyId } = this.company(actor, obligationRead);
    const batch = await this.requireBatch(this.db.manager, companyId, id);
    const rows = await this.db.query<{ id: number }[]>(
      `
      SELECT l.id,l.detail,l.target_id,e.employee_no,
        CASE WHEN b.status='POSTED' THEN (CASE l.kind
          WHEN 'STATUTORY' THEN l.amount-COALESCE(remitted.total,0)
          WHEN 'HOLD' THEN l.amount-COALESCE(released.total,0)
          WHEN 'ARREARS' THEN l.amount-COALESCE(arrears.total,0)
          WHEN 'RECOVERY' THEN l.amount-COALESCE(recovered.direct,0)-COALESCE(recovered.payroll,0)
        END)::text END remaining,
        COALESCE(remitted.entries,'[]'::jsonb) AS remittances
      FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
      LEFT JOIN employees e ON (e.company_id,e.id)=(l.company_id,l.employee_id)
      LEFT JOIN payroll_recovery_balances recovered ON (recovered.company_id,recovered.deduction_id)=(l.company_id,l.target_id) AND l.kind='RECOVERY'
      LEFT JOIN LATERAL (SELECT SUM(amount) FILTER (WHERE paid) AS total FROM payroll_arrears_allocation_status a
        WHERE l.kind='ARREARS' AND (a.company_id,a.arrears_id)=(l.company_id,l.target_id)) arrears ON true
      LEFT JOIN LATERAL (SELECT SUM(paid_amount) AS total FROM payroll_wage_adjustments w
        WHERE l.kind='HOLD' AND (w.company_id,w.source_hold_id)=(l.company_id,l.target_id)) released ON true
      LEFT JOIN LATERAL (SELECT SUM(CASE WHEN r.reverses_id IS NULL THEN amount ELSE -amount END) AS total,
        jsonb_agg(jsonb_build_object('id',r.id,'reference',r.reference,'paid_on',r.paid_on,'amount',r.amount::text,
          'journal_id',r.journal_id,'bank_account_id',r.bank_account_id,'reverses_id',r.reverses_id) ORDER BY r.id) AS entries
        FROM payroll_opening_obligation_remittances r WHERE (r.company_id,r.liability_id)=(l.company_id,l.id)) remitted ON true
      WHERE (l.company_id,l.batch_id)=($1,$2) AND l.id>$3 ORDER BY l.id LIMIT 101`,
      [companyId, id, after ?? 0],
    );
    return {
      batch,
      lines: rows.slice(0, 100),
      next_after_id: rows.length > 100 ? rows[99].id : null,
    };
  }

  async dryRun(actor: AuthenticatedUser, dto: OpeningObligationBatchDto) {
    const { companyId } = this.company(actor, obligationWrite);
    const validation = await this.db.transaction('REPEATABLE READ', (manager) =>
      validateOpeningObligation(manager, companyId, dto),
    );
    return { issues: validation.issues, totals: validation.totals };
  }

  async evidence(actor: AuthenticatedUser, id: number) {
    const { companyId } = this.company(actor, obligationRead);
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const batch = await this.requireBatch(manager, companyId, id);
      const lines = await manager.query<
        {
          id: number;
          source: OpeningObligationLineDto;
          target_id: number | null;
        }[]
      >(
        `SELECT id,detail AS source,target_id FROM payroll_opening_obligation_lines
        WHERE (company_id,batch_id)=($1,$2) ORDER BY id`,
        [companyId, id],
      );
      const remittances = await manager.query<
        (Remittance & {
          company_id: number;
          recorded_by: number;
          recorded_at: Date;
        })[]
      >(
        `SELECT r.* FROM payroll_opening_obligation_remittances r JOIN payroll_opening_obligation_lines l
        ON (l.company_id,l.id)=(r.company_id,r.liability_id) WHERE (l.company_id,l.batch_id)=($1,$2) ORDER BY r.id`,
        [companyId, id],
      );
      const audit = await manager.getRepository(PayrollAuditLog).find({
        select: ['actorCompanyUserId', 'action', 'summary', 'createdAt'],
        where: {
          companyId,
          entityId: String(id),
          entityType: In(['PAYROLL_CUTOVER', 'PAYROLL_OPENING_OBLIGATIONS']),
        },
        order: { createdAt: 'ASC', id: 'ASC' },
      });
      return { batch, lines, remittances, audit };
    });
  }

  async stage(actor: AuthenticatedUser, dto: OpeningObligationBatchDto) {
    const { companyId, membershipId } = this.company(actor, obligationWrite);
    const hash = createHash('sha256')
      .update(
        stableStringify({
          ...dto,
          lines: [...dto.lines].sort((a, b) =>
            a.source_reference.localeCompare(b.source_reference),
          ),
          controls: [...dto.controls].sort((a, b) =>
            (a.kind + a.currency).localeCompare(b.kind + b.currency),
          ),
        }),
      )
      .digest('hex');
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [existing] = await manager.query<Batch[]>(
        'SELECT id,status,payload_hash FROM payroll_opening_obligation_batches WHERE (company_id,reference)=($1,$2)',
        [companyId, dto.reference],
      );
      if (existing) {
        if (hash !== existing.payload_hash)
          throw new ConflictException(
            'Use a new opening obligations reference for a changed source file.',
          );
        return { id: existing.id, status: existing.status };
      }
      const { issues, totals } = await validateOpeningObligation(
        manager,
        companyId,
        dto,
      );
      requireCleanOpeningObligation(issues);
      const [{ id }] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_opening_obligation_batches(company_id,reference,cutover_on,source_evidence,payload_hash,controls,prepared_by)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [
          companyId,
          dto.reference,
          dto.cutover_on,
          dto.source_evidence.trim(),
          hash,
          JSON.stringify(dto.controls),
          membershipId,
        ],
      );
      await manager.query(
        `
        INSERT INTO payroll_opening_obligation_lines(company_id,batch_id,source_reference,kind,currency,source_on,employee_id,account_id,amount,detail)
        SELECT $1,$2,z.row->>'source_reference',z.row->>'kind',z.row->>'currency',(z.row->>'source_on')::date,
          (z.row->>'employee_id')::int,(z.row->>'account_id')::int,(z.row->>'amount')::numeric,z.row
        FROM jsonb_array_elements($3::jsonb) z(row)`,
        [companyId, id, JSON.stringify(dto.lines)],
      );
      await this.log(manager, actor, companyId, id, 'staged', {
        reference: dto.reference,
        groups: totals.length,
        lines: dto.lines.length,
      });
      return { id, status: 'STAGED' };
    });
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    dto: OpeningObligationDecisionDto,
  ) {
    const { companyId, membershipId } = this.company(actor, obligationReview);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const batch = await this.requireBatch(manager, companyId, id);
      if (batch.prepared_by === membershipId)
        throw new ForbiddenException(
          'A separate Finance reviewer must decide the opening obligations batch.',
        );
      const next = dto.decision === 'POST' ? 'POSTED' : 'REJECTED';
      if (batch.status !== 'STAGED') {
        if (
          batch.status === next &&
          batch.reviewed_by === membershipId &&
          batch.review_evidence === dto.evidence.trim()
        )
          return { id, status: next };
        throw new ConflictException('This batch has already been decided.');
      }
      if (next === 'POSTED') {
        const lines = await manager.query<SavedLine[]>(
          'SELECT id,kind,detail FROM payroll_opening_obligation_lines WHERE (company_id,batch_id)=($1,$2) ORDER BY id',
          [companyId, id],
        );
        if (
          batch.has_historical_ytd ||
          lines.some(({ kind }) => kind === 'YTD')
        )
          throw new ConflictException(
            'Reject this historical batch and submit historical YTD and opening obligations in their respective imports.',
          );
        const result = await validateOpeningObligation(manager, companyId, {
          ...batch,
          lines: lines.map(({ detail }) => detail),
        });
        requireCleanOpeningObligation(result.issues);
        const journalIds = await this.openingJournals(
          manager,
          companyId,
          batch,
          membershipId,
          result.journal,
        );
        const anchor = new Map<string, number>();
        for (const line of lines) {
          const target = await this.postLine(
            manager,
            companyId,
            batch,
            membershipId,
            line,
            journalIds,
            result.periods,
            anchor,
          );
          if (target)
            await manager.query(
              'UPDATE payroll_opening_obligation_lines SET target_id=$3 WHERE (company_id,id)=($1,$2)',
              [companyId, line.id, target],
            );
        }
        await manager.query(
          `UPDATE payroll_settings SET opening_period_start=$2,version=version+1,updated_at=now()
          WHERE company_id=$1 AND opening_period_start IS NULL`,
          [companyId, batch.cutover_on],
        );
      }
      await manager.query(
        `UPDATE payroll_opening_obligation_batches SET status=$3,reviewed_by=$4,review_evidence=$5,reviewed_at=now()
        WHERE (company_id,id)=($1,$2)`,
        [companyId, id, next, membershipId, dto.evidence.trim()],
      );
      await this.log(manager, actor, companyId, id, next.toLowerCase(), {
        reference: batch.reference,
        goLiveOn: batch.cutover_on,
      });
      return { id, status: next };
    });
  }

  private async requireBatch(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const [batch] = await manager.query<Batch[]>(
      `SELECT *,cutover_on::text, controls @> '[{"kind":"YTD"}]' AS has_historical_ytd
       FROM payroll_opening_obligation_batches WHERE (company_id,id)=($1,$2)`,
      [companyId, id],
    );
    if (!batch)
      throw new NotFoundException('Opening obligations batch not found.');
    return batch;
  }

  private async openingJournals(
    manager: EntityManager,
    companyId: number,
    batch: Batch,
    member: number,
    journals: Map<string, LedgerLine[]>,
  ) {
    const result = new Map<string, number>();
    for (const [currency, lines] of journals) {
      const [opening] = await manager.query<
        { id: number; reversed: boolean }[]
      >(
        `
        SELECT j.id,EXISTS(SELECT 1 FROM payroll_ledger_journals r WHERE r.reverses_id=j.id) reversed
        FROM payroll_ledger_journals j WHERE (j.company_id,j.source_kind,j.source_key,j.currency)=($1,'OPENING','BALANCES',$2)`,
        [companyId, currency],
      );
      if (opening) {
        const existing = obligationAccountTotals(
          await journalLines(manager, companyId, opening.id),
        );
        const incoming = obligationAccountTotals(lines);
        if (
          opening.reversed ||
          existing.size !== incoming.size ||
          [...incoming].some(
            ([account, total]) => existing.get(account) !== total,
          )
        )
          throw new ConflictException(
            `The existing ${currency} opening journal does not match the obligation controls.`,
          );
        result.set(currency, opening.id);
      } else {
        const journalId = await postJournal(
          manager,
          {
            company_id: companyId,
            currency,
            source_kind: 'OPENING',
            source_key: 'BALANCES',
            source_on: batch.cutover_on,
            posting_on: monthOf(batch.cutover_on),
            reference: batch.reference,
            description: 'Approved payroll opening obligations',
            evidence: batch.source_evidence.slice(0, 300),
            posted_by: member,
          },
          lines,
          true,
        );
        if (!journalId)
          throw new ConflictException(
            'The ledger opening journal changed during posting.',
          );
        result.set(currency, journalId);
      }
    }
    return result;
  }

  private async postLine(
    manager: EntityManager,
    company: number,
    batch: Batch,
    reviewer: number,
    saved: SavedLine,
    journals: Map<string, number>,
    periods: Map<number, OpeningObligationPeriod>,
    anchors: Map<string, number>,
  ) {
    const line = saved.detail;
    if (line.kind === 'GL') return journals.get(line.currency);
    if (line.kind === 'STATUTORY') return;
    const period = line.start_period_id
      ? periods.get(line.start_period_id)
      : undefined;
    if (!period)
      throw new ConflictException('The opening payroll period is unavailable.');
    const reference = `OPENING-${saved.id}`;
    const reason = `Legacy source ${line.source_reference}. ${line.authority_reference}`;
    if (line.kind === 'RECOVERY') {
      const [{ id }] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_employee_deductions(company_id,employee_id,category_id,initial_period_id,status,
          reference,reason,currency,amount,installment_amount,evidence_id,consent_id,prepared_by,approved_by)
        VALUES($1,$2,$3,$4,'APPROVED',$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [
          company,
          line.employee_id,
          line.category_id,
          period.id,
          reference,
          reason,
          line.currency,
          line.amount,
          line.installment ?? null,
          line.evidence_id ?? null,
          line.consent_id ?? null,
          batch.prepared_by,
          reviewer,
        ],
      );
      return id;
    }
    const legacy = await this.legacyPeriod(
      manager,
      company,
      period.calendar_id,
      batch.cutover_on,
      line.source_on,
      anchors,
    );
    if (line.kind === 'ARREARS') {
      const [{ id }] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_arrears(company_id,employee_id,source_period_id,start_period_id,source_module,source_reference,
          earning_code,component_code,currency,original,corrected,previously_adjusted,amount,installment,reason,evidence_id,status,prepared_by,decided_by)
        VALUES($1,$2,$3,$4,'OPENING_OBLIGATION',$5,$6,$7,$8,0,$9,0,$9,$10,$11,$12,'APPROVED',$13,$14) RETURNING id`,
        [
          company,
          line.employee_id,
          legacy,
          period.id,
          reference,
          line.earning_code,
          line.component_code,
          line.currency,
          line.amount,
          line.installment ?? null,
          reason,
          line.evidence_id ?? null,
          batch.prepared_by,
          reviewer,
        ],
      );
      return id;
    }
    const [{ id }] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_wage_adjustments(company_id,employee_id,period_id,status,entry_mode,value,currency,reference,reason,
        authority_reference,requested_by,decided_by,decision_reason,decided_at,posted_amount,release_due_on,opening_cutover_line_id)
      VALUES($1,$2,$3,'APPROVED','AMOUNT',$4,$5,$6,$7,$8,$9,$10,$11,now(),$4,$12,$13) RETURNING id`,
      [
        company,
        line.employee_id,
        legacy,
        line.amount,
        line.currency,
        reference,
        reason,
        line.authority_reference,
        batch.prepared_by,
        reviewer,
        'Approved opening obligation',
        line.due_on,
        saved.id,
      ],
    );
    return id;
  }

  private async legacyPeriod(
    manager: EntityManager,
    company: number,
    calendar: number,
    cutover: string,
    source: string,
    anchors: Map<string, number>,
  ) {
    const key = `${calendar}:${source}`;
    const cached = anchors.get(key);
    if (cached) return cached;
    const [existing] = await manager.query<{ id: number }[]>(
      `SELECT id FROM payroll_periods WHERE (company_id,calendar_id)=($1,$2)
      AND start_date<=$3 AND end_date>=$3 AND end_date<$4 ORDER BY sequence DESC LIMIT 1`,
      [company, calendar, source, cutover],
    );
    if (existing) {
      anchors.set(key, existing.id);
      return existing.id;
    }
    const [{ id }] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_periods(company_id,calendar_id,sequence,code,name,start_date,end_date,cutoff_date,payment_date,status,version)
      SELECT $1,$2,LEAST(0,MIN(sequence))-1,$4,$5,$3,$3,$3,$3,'CLOSED',1
      FROM payroll_periods WHERE (company_id,calendar_id)=($1,$2) RETURNING id`,
      [
        company,
        calendar,
        source,
        `LEGACY-${source}`,
        `Legacy reference ${source}`,
      ],
    );
    anchors.set(key, id);
    return id;
  }

  async remittance(
    actor: AuthenticatedUser,
    liabilityId: number,
    dto: OpeningObligationRemittanceDto,
  ) {
    const { companyId: company, membershipId: member } = this.company(actor, [
      'payroll:payments-confirm',
    ]);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, company);
      const [previous] = await manager.query<Remittance[]>(
        `SELECT *,paid_on::text FROM payroll_opening_obligation_remittances
        WHERE (company_id,reference)=($1,$2)`,
        [company, dto.reference],
      );
      if (previous) {
        if (
          previous.liability_id !== liabilityId ||
          previous.paid_on !== dto.paid_on ||
          previous.evidence !== dto.evidence.trim() ||
          cents(previous.amount) !== cents(dto.amount) ||
          previous.bank_account_id !== dto.bank_account_id ||
          previous.reverses_id !== (dto.reverses_id ?? null)
        )
          throw new ConflictException(
            'This payment reference already carries different evidence.',
          );
        return { id: previous.id, journal_id: previous.journal_id };
      }
      const [liability] = await manager.query<
        {
          batch_id: number;
          cutover_on: string;
          account_id: number;
          currency: string;
          remaining: string;
        }[]
      >(
        `
        SELECT b.id AS batch_id,b.cutover_on::text,l.account_id,l.currency,(l.amount-COALESCE((SELECT SUM(CASE WHEN r.reverses_id IS NULL
          THEN r.amount ELSE -r.amount END) FROM payroll_opening_obligation_remittances r WHERE (r.company_id,r.liability_id)=(l.company_id,l.id)),0))::text remaining
        FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
        WHERE (l.company_id,l.id)=($1,$2) AND l.kind='STATUTORY' AND b.status='POSTED'`,
        [company, liabilityId],
      );
      if (!liability)
        throw new NotFoundException('Opening statutory liability not found.');
      const amount = cents(dto.amount);
      if (
        amount <= 0n ||
        dto.paid_on < liability.cutover_on ||
        dto.paid_on > payrollBusinessDate()
      )
        throw new BadRequestException(
          'Use a positive payment and a verified date from go-live through today.',
        );
      const [bank] = await manager.query<{ valid: boolean }[]>(
        `SELECT EXISTS(SELECT 1 FROM payroll_gl_accounts
        WHERE (company_id,id)=($1,$2) AND status='ACTIVE' AND account_type IN ('BANK','ASSET')) AS valid`,
        [company, dto.bank_account_id],
      );
      if (!bank.valid)
        throw new BadRequestException('Choose an active bank or cash account.');
      let original: Remittance | undefined;
      if (dto.reverses_id) {
        [original] = await manager.query<Remittance[]>(
          `SELECT r.*,r.paid_on::text FROM payroll_opening_obligation_remittances r
          WHERE (r.company_id,r.liability_id,r.id)=($1,$2,$3) AND r.reverses_id IS NULL
          AND NOT EXISTS(SELECT 1 FROM payroll_opening_obligation_remittances x WHERE x.reverses_id=r.id)`,
          [company, liabilityId, dto.reverses_id],
        );
        if (
          !original ||
          cents(original.amount) !== amount ||
          original.bank_account_id !== dto.bank_account_id ||
          original.paid_on > dto.paid_on
        )
          throw new ConflictException(
            'Link the full return to an unreversed remittance on the same account.',
          );
      } else if (amount > cents(liability.remaining))
        throw new ConflictException(
          'The payment exceeds the outstanding liability.',
        );
      const entries = original
        ? await reverseLines(manager, company, original.journal_id)
        : pair(liability.account_id, dto.bank_account_id, amount);
      const journalId = await postJournal(
        manager,
        {
          company_id: company,
          source_kind: 'OPENING_REMITTANCE',
          source_key: dto.reference,
          currency: liability.currency,
          posting_on: dto.paid_on,
          source_on: dto.paid_on,
          reference: dto.reference,
          evidence: dto.evidence.trim().slice(0, 300),
          description: original
            ? 'Reversal of migrated statutory remittance'
            : 'Payment of migrated statutory liability',
          posted_by: member,
          reverses_id: original?.journal_id,
        },
        entries,
        !original,
      );
      if (!journalId)
        throw new ConflictException('This bank reference is already posted.');
      const [{ id }] = await manager.query<{ id: number }[]>(
        `INSERT INTO payroll_opening_obligation_remittances(company_id,liability_id,
        reference,paid_on,evidence,amount,bank_account_id,reverses_id,journal_id,recorded_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [
          company,
          liabilityId,
          dto.reference,
          dto.paid_on,
          dto.evidence.trim(),
          money(amount),
          dto.bank_account_id,
          original?.id ?? null,
          journalId,
          member,
        ],
      );
      await this.log(
        manager,
        actor,
        company,
        liability.batch_id,
        'remittance_recorded',
        { liabilityId, journalId, paymentId: id },
      );
      return { id, journal_id: journalId };
    });
  }

  private log(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    id: number,
    action: string,
    summary: Record<string, unknown>,
  ) {
    return this.audit.log(
      {
        actor,
        companyId,
        entityType: 'PAYROLL_OPENING_OBLIGATIONS',
        entityId: id,
        action: `payroll.opening_obligations.${action}`,
        summary,
      },
      manager,
    );
  }
}
