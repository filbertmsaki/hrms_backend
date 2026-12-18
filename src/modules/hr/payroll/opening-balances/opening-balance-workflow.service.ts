import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { lockPayrollLifecycle } from '../services/payroll-change-window';
import { PayrollAuditService } from '../services/payroll-audit.service';
import {
  type Batch,
  failIssues,
  obApprove,
  obPrepare,
  obReview,
  OpeningBalanceService,
} from './opening-balance.service';
import { OpeningBalancePostingService } from './opening-balance-posting.service';
import { type Input, type Issue } from './opening-balance-validation';

export const openingBalanceAdmin = 'company_users:manage';

export async function openingBalanceBlocked(
  manager: EntityManager,
  company: number,
  period: number,
) {
  const [{ blocked }] = await manager.query<{ blocked: boolean }[]>(
    `
    SELECT EXISTS (
      SELECT 1 FROM ob_company_settings s WHERE s.company_id=$1 AND s.opening_balance_v2
        AND s.go_live_period_id=$2
        AND NOT EXISTS (
          SELECT 1 FROM ob_go_live_waivers w WHERE (w.company_id,w.period_id)=($1,$2)
        ) AND NOT EXISTS (
          SELECT 1 FROM ob_batches b
          WHERE b.company_id=$1 AND b.status='LOCKED' AND b.source<>'REVERSAL'
            AND (b.go_live_period_id=$2 OR (b.source='MIGRATED' AND EXISTS (
              SELECT 1 FROM payroll_periods p WHERE (p.company_id,p.id,p.start_date)=(b.company_id,$2,b.go_live_on)
            )))
            AND EXISTS (
              SELECT 1 FROM ob_employee_ytd_locks l
              WHERE (l.company_id,l.batch_id)=(b.company_id,b.id) AND l.reversal_batch_id IS NULL
            )
        )
    ) AS blocked`,
    [company, period],
  );
  return blocked;
}

export async function requireOpeningBalance(
  manager: EntityManager,
  company: number,
  period: number,
) {
  if (await openingBalanceBlocked(manager, company, period))
    throw new ConflictException(
      'Lock the payroll opening balances or record a no-opening-balances waiver before processing go-live payroll.',
    );
}

function comment(value: unknown, required = true) {
  const text = typeof value === 'string' ? value.trim() : '';
  if ((required && !text) || text.length > 2000)
    throw new BadRequestException('Enter a comment of up to 2,000 characters.');
  return text;
}

@Injectable()
export class OpeningBalanceWorkflowService {
  constructor(
    private readonly opening: OpeningBalanceService,
    private readonly posting: OpeningBalancePostingService,
    private readonly audit: PayrollAuditService,
  ) {}

  private async transition(
    manager: EntityManager,
    batch: Batch,
    next: Batch['status'],
    member: number,
    reason: string,
  ) {
    await manager.query(
      `
      UPDATE ob_batches SET status=$3::text,updated_by=$4::int,updated_at=now(),
        submitted_at=CASE WHEN $3::text='SUBMITTED' THEN now() ELSE submitted_at END,
        approved_by=CASE WHEN $3::text='APPROVED' THEN $4::int ELSE approved_by END,
        locked_at=CASE WHEN $3::text='LOCKED' THEN now() ELSE locked_at END,
        review_comment=CASE WHEN $3::text IN ('RETURNED','APPROVED') THEN $5::text ELSE review_comment END
      WHERE (company_id,id)=($1,$2)`,
      [batch.company_id, batch.id, next, member, reason],
    );
    await this.opening.log(
      manager,
      batch,
      member,
      'batch',
      batch.id,
      'status',
      batch.status,
      next,
      reason,
    );
    return { ...batch, status: next };
  }

  private requireClean(issues: Issue[], warningsComment: unknown) {
    const errors = issues.filter(({ level }) => level === 'ERROR');
    if (errors.length) failIssues(errors);
    return comment(
      warningsComment,
      issues.some(({ level }) => level === 'WARN'),
    );
  }

  async submit(actor: AuthenticatedUser, id: number, body: Input) {
    const { companyId, membershipId } = this.opening.scope(actor, [obPrepare]);
    return this.opening.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const batch = await this.opening.batch(manager, companyId, id, true);
      if (batch.status === 'SUBMITTED') return batch;
      this.opening.editable(batch);
      const { issues } = await this.opening.checkedBatch(manager, batch);
      const reason =
        this.requireClean(issues, body.comment) ||
        'Submitted for independent review.';
      return this.transition(manager, batch, 'SUBMITTED', membershipId, reason);
    });
  }

  async returnToPreparer(actor: AuthenticatedUser, id: number, body: Input) {
    const { companyId, membershipId } = this.opening.scope(actor, [
      obReview,
      obApprove,
    ]);
    const reason = comment(body.comment);
    return this.opening.db.transaction(async (manager) => {
      const batch = await this.opening.batch(manager, companyId, id, true);
      if (batch.prepared_by === membershipId)
        throw new ForbiddenException(
          'A separate reviewer must return this batch.',
        );
      if (batch.status === 'RETURNED') return batch;
      if (batch.status !== 'SUBMITTED')
        throw new ConflictException('Only a submitted batch can be returned.');
      return this.transition(manager, batch, 'RETURNED', membershipId, reason);
    });
  }

  async approve(actor: AuthenticatedUser, id: number, body: Input) {
    const { companyId, membershipId } = this.opening.scope(actor, [obApprove]);
    const reason = comment(body.comment);
    if (body.confirm !== true)
      throw new BadRequestException(
        'Confirm that you want to lock this opening balance batch.',
      );
    return this.opening.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const batch = await this.opening.batch(manager, companyId, id, true);
      if (batch.prepared_by === membershipId)
        throw new ForbiddenException(
          'The preparer cannot approve an opening balance batch.',
        );
      const [{ prepared }] = await manager.query<{ prepared: boolean }[]>(
        `
        SELECT EXISTS (
          SELECT 1 FROM ob_audit_log WHERE (company_id,batch_id,created_by)=($1,$2,$3)
            AND (entity='employee_ytd' OR (field='status' AND new_value='"SUBMITTED"'::jsonb))
        ) AS prepared`,
        [companyId, id, membershipId],
      );
      if (prepared)
        throw new ForbiddenException(
          'An independent approver must lock this batch.',
        );
      if (batch.status === 'LOCKED') return batch;
      if (batch.status !== 'SUBMITTED')
        throw new ConflictException('Submit the batch before approving it.');
      const [{ enabled }] = await manager.query<{ enabled: boolean }[]>(
        `
        SELECT EXISTS (SELECT 1 FROM ob_company_settings
          WHERE company_id=$1 AND opening_balance_v2 AND go_live_period_id=$2) AS enabled`,
        [companyId, batch.go_live_period_id],
      );
      if (!enabled)
        throw new ConflictException(
          'Enable the opening balance workflow for the selected go-live period first.',
        );
      const { issues } = await this.opening.checkedBatch(manager, batch);
      this.requireClean(issues, reason);
      const reconciliation = await this.opening.reconciliationData(
        manager,
        batch,
      );
      if (reconciliation.rows.some(({ result }) => result === 'MISSING'))
        throw new BadRequestException(
          'Record the independent filing or payroll-register total for every reconciliation item.',
        );
      await manager.query(
        `
        INSERT INTO ob_employee_ytd_locks(company_id,payroll_year,employee_id,batch_id,ytd_id,created_by,updated_by)
        SELECT company_id,$3,employee_id,batch_id,id,$4,$4 FROM ob_employee_ytd
        WHERE (company_id,batch_id)=($1,$2)`,
        [companyId, id, batch.payroll_year, membershipId],
      );
      await this.posting.post(manager, batch, membershipId);
      const approved = await this.transition(
        manager,
        batch,
        'APPROVED',
        membershipId,
        reason,
      );
      await manager.query(
        'UPDATE payroll_periods SET automatic_calculation_attempted_on=NULL WHERE (company_id,id)=($1,$2)',
        [companyId, batch.go_live_period_id],
      );
      return this.transition(manager, approved, 'LOCKED', membershipId, reason);
    });
  }

  async reverse(actor: AuthenticatedUser, id: number, body: Input) {
    const { companyId, membershipId } = this.opening.scope(actor, [obApprove]);
    const reason = comment(body.comment);
    if (body.confirm !== true)
      throw new BadRequestException('Confirm the opening balance reversal.');
    return this.opening.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const original = await this.opening.batch(manager, companyId, id, true);
      if (original.prepared_by === membershipId)
        throw new ForbiddenException(
          'An independent approver must reverse this batch.',
        );
      if (original.status !== 'LOCKED' || original.source === 'REVERSAL')
        throw new ConflictException(
          'Only an original locked opening balance batch can be reversed.',
        );
      const [existing] = await manager.query<{ id: number }[]>(
        'SELECT id FROM ob_batches WHERE (company_id,reverses_batch_id)=($1,$2)',
        [companyId, id],
      );
      if (existing) return this.opening.batch(manager, companyId, existing.id);
      const [created] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO ob_batches(company_id,reference,payroll_year,cutoff_date,go_live_on,go_live_period_id,
          currency,source,prepared_by,created_by,updated_by,reverses_batch_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,'REVERSAL',$8,$9,$9,$10) RETURNING id`,
        [
          companyId,
          `OB-REV-${id}`,
          original.payroll_year,
          original.cutoff_date,
          original.go_live_on,
          original.go_live_period_id,
          original.currency,
          original.prepared_by,
          membershipId,
          id,
        ],
      );
      const base = await this.opening.batch(manager, companyId, created.id);
      await this.posting.reverse(manager, original, base, membershipId);
      await manager.query(
        `
        UPDATE ob_employee_ytd_locks SET reversal_batch_id=$3,updated_by=$4,updated_at=now()
        WHERE (company_id,batch_id)=($1,$2) AND reversal_batch_id IS NULL`,
        [companyId, id, base.id, membershipId],
      );
      const submitted = await this.transition(
        manager,
        base,
        'SUBMITTED',
        membershipId,
        reason,
      );
      const approved = await this.transition(
        manager,
        submitted,
        'APPROVED',
        membershipId,
        reason,
      );
      return this.transition(manager, approved, 'LOCKED', membershipId, reason);
    });
  }

  async configure(actor: AuthenticatedUser, body: Input) {
    const { companyId, membershipId } = this.opening.scope(actor, [
      openingBalanceAdmin,
    ]);
    const periodId = Number(body.periodId);
    const reason = comment(body.reason);
    if (
      !Number.isInteger(periodId) ||
      periodId <= 0 ||
      typeof body.enabled !== 'boolean'
    )
      throw new BadRequestException(
        'Choose the go-live period and whether to enable opening balances.',
      );
    const value = body.tolerance ?? '1000';
    const tolerance =
      typeof value === 'string' || typeof value === 'number'
        ? String(value)
        : '';
    if (!/^\d{1,16}(?:\.\d{1,2})?$/.test(tolerance))
      throw new BadRequestException('Enter a valid variance tolerance.');
    return this.opening.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const period = await this.opening.period(manager, companyId, periodId);
      const [{ locked }] = await manager.query<{ locked: boolean }[]>(
        `
        SELECT EXISTS (
          SELECT 1 FROM ob_batches b JOIN ob_employee_ytd_locks l ON (l.company_id,l.batch_id)=(b.company_id,b.id)
          WHERE b.company_id=$1 AND b.source IN ('MANUAL','IMPORT') AND b.status='LOCKED' AND l.reversal_batch_id IS NULL
        ) AS locked`,
        [companyId],
      );
      if (locked && body.enabled === false)
        throw new ConflictException(
          'Reverse operational opening balances and reconcile their effects before switching off the workflow.',
        );
      await manager.query(
        `
        INSERT INTO ob_company_settings(company_id,opening_balance_v2,variance_tolerance,go_live_period_id,created_by,updated_by)
        VALUES($1,$2,$3,$4,$5,$5)
        ON CONFLICT (company_id) DO UPDATE SET opening_balance_v2=EXCLUDED.opening_balance_v2,
          variance_tolerance=EXCLUDED.variance_tolerance,go_live_period_id=EXCLUDED.go_live_period_id,
          updated_by=EXCLUDED.updated_by,updated_at=now()`,
        [companyId, body.enabled, tolerance, periodId, membershipId],
      );
      if (body.enabled)
        await manager.query(
          `
          UPDATE payroll_settings SET opening_period_start=$2,updated_at=now(),version=version+1
          WHERE company_id=$1 AND opening_period_start IS NULL`,
          [companyId, period.start_date],
        );
      if (body.waive === true) {
        await manager.query(
          `
          INSERT INTO ob_go_live_waivers(company_id,period_id,reason,created_by,updated_by)
          VALUES($1,$2,$3,$4,$4)
          ON CONFLICT (company_id,period_id) DO NOTHING`,
          [companyId, periodId, reason, membershipId],
        );
        await manager.query(
          'UPDATE payroll_periods SET automatic_calculation_attempted_on=NULL WHERE (company_id,id)=($1,$2)',
          [companyId, periodId],
        );
      }
      await this.audit.log(
        {
          actor,
          companyId,
          entityType: 'PAYROLL_SETTINGS',
          entityId: periodId,
          action: 'payroll.opening_balance.configured',
          summary: {
            enabled: body.enabled,
            waived: body.waive === true,
            tolerance,
            reason,
          },
        },
        manager,
      );
      return {
        enabled: body.enabled,
        period,
        blocked: await openingBalanceBlocked(manager, companyId, periodId),
      };
    });
  }
}
