import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { NotificationPriorityEnum } from '../../../notifications/enums/notification-priority.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  CreateEmployeeFinanceAdjustmentDto,
  DecideEmployeeFinanceServicingRequestDto,
} from '../dto/employee-finance.dto';
import {
  EmployeeFinanceAccount,
  EmployeeFinanceInstallment,
} from '../entities/employee-finance-account.entities';
import { EmployeeFinanceApplication } from '../entities/employee-finance-application.entities';
import { EmployeeFinanceAdjustment } from '../entities/employee-finance-servicing.entities';
import {
  EmployeeFinanceAccountStatusEnum,
  EmployeeFinanceAdjustmentTypeEnum,
  EmployeeFinanceApplicationStatusEnum,
  EmployeeFinanceApprovalStageEnum,
  EmployeeFinanceInstallmentStatusEnum,
  EmployeeFinanceLedgerEntryTypeEnum,
  EmployeeFinanceRequestStatusEnum,
} from '../employee-finance.enums';
import { actorMembershipId, recordValue } from '../employee-finance.utils';
import {
  EmployeeFinanceAuditService,
  EmployeeFinanceLedgerService,
  OPEN_INSTALLMENT_STATUSES,
  assertFinanceAccountScope,
  installmentRemainder,
} from './employee-finance-core.services';
import { EmployeeFinanceMoney } from './employee-finance-money.util';
import {
  EMPLOYEE_FINANCE_STAGE_PERMISSION,
  EmployeeFinanceAccountStatusService,
  EmployeeFinanceDelegationService,
  EmployeeFinanceNotifierService,
  EmployeeFinancePermissionDirectoryService,
  EmployeeFinanceRoutableStage,
  approvalTimingPolicy,
  assertDecidable,
  stageForStatus,
} from './employee-finance-policy.services';

const PENDING_STAGE_STATUSES = [
  EmployeeFinanceApplicationStatusEnum.PENDING_MANAGER_RECOMMENDATION,
  EmployeeFinanceApplicationStatusEnum.PENDING_HR_APPROVAL,
  EmployeeFinanceApplicationStatusEnum.PENDING_FINANCE_APPROVAL,
  EmployeeFinanceApplicationStatusEnum.PENDING_MANAGEMENT_APPROVAL,
];

/** Who hears about an application stuck at each stage, by escalation level. */
const ESCALATION_TARGETS: Record<
  EmployeeFinanceRoutableStage,
  EmployeeFinanceRoutableStage[]
> = {
  [EmployeeFinanceApprovalStageEnum.MANAGER]: [
    EmployeeFinanceApprovalStageEnum.HR,
    EmployeeFinanceApprovalStageEnum.MANAGEMENT,
  ],
  [EmployeeFinanceApprovalStageEnum.HR]: [
    EmployeeFinanceApprovalStageEnum.FINANCE,
    EmployeeFinanceApprovalStageEnum.MANAGEMENT,
  ],
  [EmployeeFinanceApprovalStageEnum.FINANCE]: [
    EmployeeFinanceApprovalStageEnum.MANAGEMENT,
    EmployeeFinanceApprovalStageEnum.MANAGEMENT,
  ],
  [EmployeeFinanceApprovalStageEnum.MANAGEMENT]: [
    EmployeeFinanceApprovalStageEnum.MANAGEMENT,
    EmployeeFinanceApprovalStageEnum.MANAGEMENT,
  ],
};

// ---------------------------------------------------------------------------
// Approval reminders and escalation
// ---------------------------------------------------------------------------

@Injectable()
export class EmployeeFinanceEscalationService {
  private readonly logger = new Logger(EmployeeFinanceEscalationService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly notifier: EmployeeFinanceNotifierService,
    private readonly directory: EmployeeFinancePermissionDirectoryService,
    private readonly delegationService: EmployeeFinanceDelegationService,
    private readonly auditService: EmployeeFinanceAuditService,
    @InjectRepository(EmployeeFinanceApplication)
    private readonly applicationRepository: Repository<EmployeeFinanceApplication>,
  ) {}

  @Cron(process.env.EMPLOYEE_FINANCE_APPROVAL_SWEEP_CRON || '0 0 * * * *')
  async scheduledSweep() {
    try {
      return await this.sweep();
    } catch (error) {
      this.logger.error(
        `Approval escalation sweep failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * Reminds the current approvers (and their active delegates) when a stage
   * waits past its reminder window, then escalates to the next authority
   * after the escalation window, and again at twice that window.
   */
  async sweep(now = new Date(), companyId?: number) {
    const applications = await this.applicationRepository.find({
      where: {
        status: In(PENDING_STAGE_STATUSES),
        ...(companyId ? { companyId } : {}),
      },
      order: { id: 'ASC' },
    });
    let reminded = 0;
    let escalated = 0;
    for (const application of applications) {
      const stage = stageForStatus(application.status);
      if (!stage) continue;
      if (
        await this.notifier.usesCentralReminders?.(
          application,
          'hr.task.overdue',
          now,
        )
      )
        continue;
      const policy = approvalTimingPolicy(
        recordValue(application.productSnapshot),
        this.configService,
      );
      const enteredAt =
        application.stageEnteredAt ??
        application.submittedAt ??
        application.updatedAt;
      if (!enteredAt) continue;
      const hoursWaiting =
        (now.getTime() - new Date(enteredAt).getTime()) / 3_600_000;
      let changed = false;
      const sinceReminder = application.lastRemindedAt
        ? (now.getTime() - new Date(application.lastRemindedAt).getTime()) /
          3_600_000
        : Number.POSITIVE_INFINITY;
      if (
        hoursWaiting >= policy.reminderHours &&
        sinceReminder >= policy.reminderHours
      ) {
        const approvers = await this.notifier.approverMembershipIds(
          application,
          stage,
        );
        const delegates = await this.delegationService.activeDelegatesFor(
          application.companyId,
          approvers,
          stage,
        );
        await this.notifier.notifyMemberships(
          application.companyId,
          [...approvers, ...delegates],
          {
            title: 'Reminder: loan application waiting for you',
            message: `${application.applicationNo} has waited ${Math.floor(hoursWaiting)} hours for ${stage.toLowerCase()} review.`,
            entityType: 'EMPLOYEE_FINANCE_APPLICATION',
            entityId: application.id,
            actionUrl: '/dashboard/finance/applications',
            dedupeKey: `ef-reminder:${application.id}:${application.approvalCycle}:${stage}:${Math.floor(hoursWaiting / policy.reminderHours)}`,
          },
        );
        application.lastRemindedAt = now;
        reminded += 1;
        changed = true;
      }
      const dueLevel = Math.min(
        2,
        Math.floor(hoursWaiting / policy.escalationHours),
      );
      if (dueLevel > (application.escalationLevel ?? 0)) {
        const target = ESCALATION_TARGETS[stage][dueLevel - 1];
        const recipients = await this.directory.membershipIdsWithPermission(
          application.companyId,
          EMPLOYEE_FINANCE_STAGE_PERMISSION[target],
        );
        await this.notifier.notifyMemberships(
          application.companyId,
          recipients,
          {
            title: 'Escalation: overdue loan approval',
            message: `${application.applicationNo} has waited ${Math.floor(hoursWaiting)} hours at ${stage.toLowerCase()} review, beyond the ${policy.escalationHours}-hour limit.`,
            entityType: 'EMPLOYEE_FINANCE_APPLICATION',
            entityId: application.id,
            actionUrl: '/dashboard/finance/applications',
            priority: NotificationPriorityEnum.HIGH,
            dedupeKey: `ef-escalation:${application.id}:${application.approvalCycle}:${stage}:${dueLevel}`,
          },
        );
        await this.auditService.log({
          companyId: application.companyId,
          action: 'finance.application.escalated',
          entityType: 'EMPLOYEE_FINANCE_APPLICATION',
          entityId: application.id,
          summary: {
            stage,
            escalation_level: dueLevel,
            escalated_to: target,
            hours_waiting: Math.floor(hoursWaiting),
          },
        });
        application.escalationLevel = dueLevel;
        escalated += 1;
        changed = true;
      }
      if (changed) {
        await this.applicationRepository.update(
          { id: application.id, companyId: application.companyId },
          {
            lastRemindedAt: application.lastRemindedAt,
            escalationLevel: application.escalationLevel,
          },
        );
      }
    }
    return {
      checked: applications.length,
      reminded,
      escalated,
    };
  }
}

// ---------------------------------------------------------------------------
// Penalties, waivers, and write-offs (maker-checker)
// ---------------------------------------------------------------------------

const ADJUSTABLE_ACCOUNT_STATUSES = [
  EmployeeFinanceAccountStatusEnum.ACTIVE,
  EmployeeFinanceAccountStatusEnum.IN_ARREARS,
  EmployeeFinanceAccountStatusEnum.RESTRUCTURED,
  EmployeeFinanceAccountStatusEnum.DEFERRED,
  EmployeeFinanceAccountStatusEnum.EXIT_RECOVERY,
];

@Injectable()
export class EmployeeFinanceAdjustmentService {
  constructor(
    private readonly ledgerService: EmployeeFinanceLedgerService,
    private readonly auditService: EmployeeFinanceAuditService,
    private readonly accountStatusService: EmployeeFinanceAccountStatusService,
    private readonly notifier: EmployeeFinanceNotifierService,
    @InjectRepository(EmployeeFinanceAdjustment)
    private readonly adjustmentRepository: Repository<EmployeeFinanceAdjustment>,
    @InjectRepository(EmployeeFinanceAccount)
    private readonly accountRepository: Repository<EmployeeFinanceAccount>,
    @InjectRepository(EmployeeFinanceInstallment)
    private readonly installmentRepository: Repository<EmployeeFinanceInstallment>,
    @Optional()
    private readonly servicingAccess?: HrAccessService,
  ) {}

  async list(
    actor: AuthenticatedUser,
    query: { status?: string; account_id?: number },
  ) {
    const accessible =
      await this.servicingAccess?.getAccessibleEmployeeIds(actor);
    let scopedAccounts: number[] | null = null;
    if (accessible) {
      const accounts = await this.accountRepository.find({
        select: { id: true },
        where: {
          companyId: actor.companyId!,
          employeeId: In(accessible),
          ...(query.account_id ? { id: query.account_id } : {}),
        },
      });
      scopedAccounts = accounts.map((row) => row.id);
    }
    return this.adjustmentRepository.find({
      where: {
        companyId: actor.companyId!,
        ...(query.status ? { status: query.status } : {}),
        ...(scopedAccounts
          ? { accountId: In(scopedAccounts) }
          : query.account_id
            ? { accountId: Number(query.account_id) }
            : {}),
      },
      order: { id: 'DESC' },
      take: 500,
    });
  }

  async create(
    actor: AuthenticatedUser,
    accountId: number,
    dto: CreateEmployeeFinanceAdjustmentDto,
  ) {
    const account = await this.loadAdjustableAccount(
      actor.companyId!,
      accountId,
    );
    await assertFinanceAccountScope(this.servicingAccess, actor, account);
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < 3) {
      throw new BadRequestException('A reason is required.');
    }
    const amounts = await this.validatedAmounts(
      account,
      dto.adjustment_type,
      dto.amount,
      dto.installment_id,
    );
    const adjustment = await this.adjustmentRepository.save(
      this.adjustmentRepository.create({
        companyId: account.companyId,
        accountId: account.id,
        installmentId: amounts.installmentId,
        adjustmentType: dto.adjustment_type,
        principalAmount: amounts.principal,
        interestAmount: amounts.interest,
        feeAmount: amounts.fee,
        reason,
        source: 'MANUAL',
        status: EmployeeFinanceRequestStatusEnum.PENDING,
        idempotencyKey: `manual:${dto.adjustment_type}:${account.id}:${Date.now()}:${actorMembershipId(actor)}`,
        createdByCompanyUserId: actorMembershipId(actor),
      }),
    );
    await this.auditService.log({
      actor,
      action: 'finance.adjustment.requested',
      entityType: 'EMPLOYEE_FINANCE_ADJUSTMENT',
      entityId: adjustment.id,
      summary: {
        account_id: account.id,
        adjustment_type: adjustment.adjustmentType,
        principal: adjustment.principalAmount,
        interest: adjustment.interestAmount,
        fee: adjustment.feeAmount,
      },
    });
    return adjustment;
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    dto: DecideEmployeeFinanceServicingRequestDto,
  ) {
    const adjustment = await this.adjustmentRepository.findOne({
      where: { id, companyId: actor.companyId! },
    });
    if (!adjustment) throw new NotFoundException('Adjustment not found.');
    assertDecidable(adjustment, actor, adjustment.createdByCompanyUserId);
    const approved = dto.decision === EmployeeFinanceRequestStatusEnum.APPROVED;
    if (
      !approved &&
      dto.decision !== EmployeeFinanceRequestStatusEnum.REJECTED
    ) {
      throw new BadRequestException('Decision must be APPROVED or REJECTED.');
    }
    const account = await this.loadAdjustableAccount(
      adjustment.companyId,
      adjustment.accountId,
    );
    await assertFinanceAccountScope(this.servicingAccess, actor, account);
    if (approved) {
      await this.apply(adjustment, account, actor);
    }
    adjustment.status = approved
      ? EmployeeFinanceRequestStatusEnum.APPROVED
      : EmployeeFinanceRequestStatusEnum.REJECTED;
    adjustment.decidedByCompanyUserId = actorMembershipId(actor);
    adjustment.decidedAt = new Date();
    adjustment.decisionComments = dto.comments?.trim() || null;
    const saved = await this.adjustmentRepository.save(adjustment);
    await this.auditService.log({
      actor,
      action: approved
        ? 'finance.adjustment.approved'
        : 'finance.adjustment.rejected',
      entityType: 'EMPLOYEE_FINANCE_ADJUSTMENT',
      entityId: saved.id,
      summary: {
        account_id: saved.accountId,
        adjustment_type: saved.adjustmentType,
      },
    });
    if (approved) {
      const label: Record<string, string> = {
        [EmployeeFinanceAdjustmentTypeEnum.PENALTY]: `A late-payment charge of ${saved.feeAmount} was added to`,
        [EmployeeFinanceAdjustmentTypeEnum.INTEREST_WAIVER]: `Interest of ${saved.interestAmount} was waived on`,
        [EmployeeFinanceAdjustmentTypeEnum.FEE_WAIVER]: `Fees of ${saved.feeAmount} were waived on`,
        [EmployeeFinanceAdjustmentTypeEnum.WRITE_OFF]:
          'The remaining balance was written off on',
      };
      await this.notifier.notifyEmployee(
        account.companyId,
        account.employeeId,
        {
          title: 'Loan account updated',
          message: `${label[saved.adjustmentType] ?? 'An adjustment was applied to'} ${account.accountNo}.`,
          entityType: 'EMPLOYEE_FINANCE_ACCOUNT',
          entityId: account.id,
          actionUrl: '/dashboard/me/finance',
          dedupeKey: `ef-adjustment:${saved.id}`,
        },
      );
    }
    return saved;
  }

  private async loadAdjustableAccount(companyId: number, accountId: number) {
    const account = await this.accountRepository.findOne({
      where: { id: accountId, companyId },
    });
    if (!account) throw new NotFoundException('Finance account not found.');
    if (!ADJUSTABLE_ACCOUNT_STATUSES.includes(account.status)) {
      throw new ConflictException(
        `A ${account.status.toLowerCase()} account cannot be adjusted.`,
      );
    }
    return account;
  }

  private async openInstallments(account: EmployeeFinanceAccount) {
    return this.installmentRepository.find({
      where: {
        companyId: account.companyId,
        accountId: account.id,
        status: In(OPEN_INSTALLMENT_STATUSES),
      },
      order: { dueDate: 'ASC', id: 'ASC' },
    });
  }

  private async validatedAmounts(
    account: EmployeeFinanceAccount,
    type: EmployeeFinanceAdjustmentTypeEnum,
    amount: string | undefined,
    installmentId: number | undefined,
  ) {
    await this.ledgerService.ensureInterestAccrued(
      account.companyId,
      account.id,
    );
    const balance = await this.ledgerService.calculateBalance(
      account.companyId,
      account.id,
    );
    const open = await this.openInstallments(account);
    const zero = '0.00';
    if (type === EmployeeFinanceAdjustmentTypeEnum.WRITE_OFF) {
      if (EmployeeFinanceMoney.toCents(balance.total) <= 0n) {
        throw new ConflictException('Nothing is left to write off.');
      }
      const positive = (value: string) =>
        EmployeeFinanceMoney.toCents(value) > 0n ? value : zero;
      return {
        installmentId: null,
        principal: positive(balance.principal),
        interest: positive(balance.interest),
        fee: positive(balance.fees),
      };
    }
    const cents = EmployeeFinanceMoney.toCents(amount ?? '0');
    if (cents <= 0n) {
      throw new BadRequestException('Amount must be above zero.');
    }
    const value = EmployeeFinanceMoney.fromCents(cents);
    if (type === EmployeeFinanceAdjustmentTypeEnum.PENALTY) {
      const target = installmentId
        ? open.find((item) => item.id === installmentId)
        : (open.find(
            (item) =>
              item.status === EmployeeFinanceInstallmentStatusEnum.OVERDUE,
          ) ?? open[0]);
      if (!target) {
        throw new ConflictException(
          'Penalties can only be charged to an unpaid instalment.',
        );
      }
      return {
        installmentId: target.id,
        principal: zero,
        interest: zero,
        fee: value,
      };
    }
    if (type === EmployeeFinanceAdjustmentTypeEnum.INTEREST_WAIVER) {
      const waivable = open.reduce(
        (sum, item) => sum + installmentRemainder(item).interest,
        0n,
      );
      const limit = EmployeeFinanceMoney.toCents(balance.interest);
      const cap = waivable < limit ? waivable : limit;
      if (cents > cap) {
        throw new BadRequestException(
          `At most ${EmployeeFinanceMoney.fromCents(cap > 0n ? cap : 0n)} of interest can be waived.`,
        );
      }
      return {
        installmentId: null,
        principal: zero,
        interest: value,
        fee: zero,
      };
    }
    const waivableFees = open.reduce(
      (sum, item) => sum + installmentRemainder(item).fee,
      0n,
    );
    const feeLimit = EmployeeFinanceMoney.toCents(balance.fees);
    const feeCap = waivableFees < feeLimit ? waivableFees : feeLimit;
    if (cents > feeCap) {
      throw new BadRequestException(
        `At most ${EmployeeFinanceMoney.fromCents(feeCap > 0n ? feeCap : 0n)} of fees can be waived.`,
      );
    }
    return { installmentId: null, principal: zero, interest: zero, fee: value };
  }

  /** Posts the adjustment to the ledger and keeps the schedule in step. */
  private async apply(
    adjustment: EmployeeFinanceAdjustment,
    account: EmployeeFinanceAccount,
    actor: AuthenticatedUser,
  ) {
    const key = `adjustment:${adjustment.id}`;
    const today = new Date().toISOString().slice(0, 10);
    const postedBy = actorMembershipId(actor);
    const open = await this.openInstallments(account);
    if (
      (adjustment.adjustmentType as EmployeeFinanceAdjustmentTypeEnum) ===
      EmployeeFinanceAdjustmentTypeEnum.PENALTY
    ) {
      const target =
        open.find((item) => item.id === adjustment.installmentId) ?? open[0];
      if (!target) {
        throw new ConflictException('The instalment is no longer unpaid.');
      }
      target.feeDue = EmployeeFinanceMoney.add(
        target.feeDue,
        adjustment.feeAmount,
      );
      target.totalDue = EmployeeFinanceMoney.add(
        target.totalDue,
        adjustment.feeAmount,
      );
      await this.installmentRepository.save(target);
      await this.ledgerService.post({
        companyId: account.companyId,
        accountId: account.id,
        installmentId: target.id,
        entryType: EmployeeFinanceLedgerEntryTypeEnum.PENALTY,
        direction: 'DEBIT',
        feeAmount: adjustment.feeAmount,
        effectiveDate: today,
        sourceType: 'ADJUSTMENT',
        sourceId: String(adjustment.id),
        idempotencyKey: key,
        postedByCompanyUserId: postedBy,
        description: adjustment.reason,
      });
      await this.accountStatusService.refresh(account.companyId, account.id);
      return;
    }
    if (
      (adjustment.adjustmentType as EmployeeFinanceAdjustmentTypeEnum) ===
        EmployeeFinanceAdjustmentTypeEnum.INTEREST_WAIVER ||
      (adjustment.adjustmentType as EmployeeFinanceAdjustmentTypeEnum) ===
        EmployeeFinanceAdjustmentTypeEnum.FEE_WAIVER
    ) {
      const interestWaiver =
        (adjustment.adjustmentType as EmployeeFinanceAdjustmentTypeEnum) ===
        EmployeeFinanceAdjustmentTypeEnum.INTEREST_WAIVER;
      let remaining = EmployeeFinanceMoney.toCents(
        interestWaiver ? adjustment.interestAmount : adjustment.feeAmount,
      );
      // Interest is waived from the latest instalments back (future interest
      // first); fees from the earliest forward.
      const ordered = interestWaiver ? [...open].reverse() : open;
      const changed: EmployeeFinanceInstallment[] = [];
      for (const installment of ordered) {
        if (remaining <= 0n) break;
        const owed = installmentRemainder(installment);
        const available = interestWaiver ? owed.interest : owed.fee;
        const cut = available < remaining ? available : remaining;
        if (cut <= 0n) continue;
        if (interestWaiver) {
          installment.interestDue = EmployeeFinanceMoney.fromCents(
            EmployeeFinanceMoney.toCents(installment.interestDue) - cut,
          );
        } else {
          installment.feeDue = EmployeeFinanceMoney.fromCents(
            EmployeeFinanceMoney.toCents(installment.feeDue) - cut,
          );
        }
        installment.totalDue = EmployeeFinanceMoney.fromCents(
          EmployeeFinanceMoney.toCents(installment.totalDue) - cut,
        );
        if (
          EmployeeFinanceMoney.toCents(installment.paidAmount) >=
          EmployeeFinanceMoney.toCents(installment.totalDue)
        ) {
          installment.status = EmployeeFinanceInstallmentStatusEnum.PAID;
          installment.overdueSince = null;
        }
        remaining -= cut;
        changed.push(installment);
      }
      if (remaining > 0n) {
        throw new ConflictException(
          'The schedule no longer has enough to waive; raise a new request.',
        );
      }
      await this.installmentRepository.save(changed);
      await this.ledgerService.post({
        companyId: account.companyId,
        accountId: account.id,
        entryType: interestWaiver
          ? EmployeeFinanceLedgerEntryTypeEnum.INTEREST_WAIVER
          : EmployeeFinanceLedgerEntryTypeEnum.FEE_WAIVER,
        direction: 'CREDIT',
        interestAmount: interestWaiver ? adjustment.interestAmount : '0.00',
        feeAmount: interestWaiver ? '0.00' : adjustment.feeAmount,
        effectiveDate: today,
        sourceType: 'ADJUSTMENT',
        sourceId: String(adjustment.id),
        idempotencyKey: key,
        postedByCompanyUserId: postedBy,
        description: adjustment.reason,
      });
      await this.accountStatusService.refresh(account.companyId, account.id);
      return;
    }
    // Write-off clears whatever is still owed today.
    const balance = await this.ledgerService.calculateBalance(
      account.companyId,
      account.id,
    );
    const positive = (value: string) =>
      EmployeeFinanceMoney.toCents(value) > 0n ? value : '0.00';
    adjustment.principalAmount = positive(balance.principal);
    adjustment.interestAmount = positive(balance.interest);
    adjustment.feeAmount = positive(balance.fees);
    await this.ledgerService.post({
      companyId: account.companyId,
      accountId: account.id,
      entryType: EmployeeFinanceLedgerEntryTypeEnum.PRINCIPAL_WRITE_OFF,
      direction: 'CREDIT',
      principalAmount: adjustment.principalAmount,
      interestAmount: adjustment.interestAmount,
      feeAmount: adjustment.feeAmount,
      effectiveDate: today,
      sourceType: 'ADJUSTMENT',
      sourceId: String(adjustment.id),
      idempotencyKey: key,
      postedByCompanyUserId: postedBy,
      description: adjustment.reason,
    });
    for (const installment of open) {
      installment.status = EmployeeFinanceInstallmentStatusEnum.CANCELLED;
    }
    await this.installmentRepository.save(open);
    await this.accountRepository.update(
      { id: account.id, companyId: account.companyId },
      { status: EmployeeFinanceAccountStatusEnum.WRITTEN_OFF },
    );
  }
}
