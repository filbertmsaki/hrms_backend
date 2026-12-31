import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service';
import { Company } from '../companies/entities/company.entity';
import { CompanyUser } from '../companies/entities/company-user.entity';
import { NotificationChannelManagementService } from './notification-channel-management.service';
import { SmsNotificationManagementService } from '../sms/sms-notification-management.service';
import {
  NotificationJobName,
  type NotificationMailJobData,
  type NotificationOutboxJobData,
  type NotificationSmsJobData,
} from './notification-job.constants';
import { NotificationDeliveryDispatcherService } from './notification-delivery-dispatcher.service';
import { NotificationMailLog } from './entities/notification-mail-log.entity';
import { NotificationMailLogStatusEnum } from './enums/notification-mail-log-status.enum';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import { ALLOWED_NOTIFICATION_MAIL_METHODS } from './notification-mail-method.constants';
import { PostgresAdvisoryLockService } from '../../common/database/postgres-advisory-lock.service';
import {
  classifyDeliveryFailure,
  nextDeliveryAttempt,
} from './notification-retry';
import { NotificationDeliveryStatusEnum } from './enums/notification-delivery-status.enum';

const REMINDER_RECIPIENT_FIELDS = new Map([
  ['sendOffboardingTaskOverdueNotification', 'assigneeCompanyUserId'],
  ['sendOffboardingApprovalReminderNotification', 'approverCompanyUserId'],
  ['sendOffboardingClearanceOverdueNotification', 'ownerCompanyUserId'],
  ['sendOffboardingAssetOverdueNotification', 'ownerCompanyUserId'],
  ['sendOffboardingSettlementOverdueNotification', 'ownerCompanyUserId'],
]);

@Injectable()
export class NotificationQueuedTaskRunnerService {
  private readonly logger = new Logger(
    NotificationQueuedTaskRunnerService.name,
  );

  constructor(
    private readonly dispatcher: NotificationDeliveryDispatcherService,
    private readonly mailService: MailService,
    private readonly notificationChannelManagementService: NotificationChannelManagementService,
    private readonly smsNotificationManagementService: SmsNotificationManagementService,
    @InjectRepository(NotificationMailLog)
    private readonly mailLogRepository: Repository<NotificationMailLog>,
    private readonly locks: PostgresAdvisoryLockService,
    @InjectRepository(Company)
    private readonly companies: Repository<Company>,
    @InjectRepository(CompanyUser)
    private readonly members: Repository<CompanyUser>,
  ) {}

  async handle(jobName: string, data: unknown): Promise<void> {
    const resolvedJobName = this.resolveJobName(jobName);

    switch (resolvedJobName) {
      case NotificationJobName.PROCESS_OUTBOX_EVENT:
        await this.dispatcher.processOutboxEvent(
          (data as NotificationOutboxJobData).outboxEventId,
        );
        return;
      case NotificationJobName.SEND_MAIL_METHOD:
        await this.runPersistedMailJob(
          (data as NotificationMailJobData).mailLogId,
        );
        return;
      case NotificationJobName.SEND_SMS_NOTIFICATION: {
        const { input } = data as NotificationSmsJobData;
        if (
          input.companyId &&
          !(await this.companies.existsBy({
            id: input.companyId,
            status: 'active',
          }))
        )
          return;
        await this.smsNotificationManagementService.sendConfiguredNotification(
          input,
        );
        return;
      }
      default:
        this.logger.warn(`Ignoring unsupported notification job ${jobName}`);
    }
  }

  @Interval(15_000)
  async recoverMailJobs() {
    const now = new Date();
    const jobs = await this.mailLogRepository.find({
      where: [
        { status: NotificationMailLogStatusEnum.PENDING },
        { status: NotificationMailLogStatusEnum.SENDING },
        {
          status: NotificationMailLogStatusEnum.RETRYING,
          nextRetryAt: LessThanOrEqual(now),
        },
      ],
      order: { id: 'ASC' },
      take: 20,
      select: { id: true },
    });
    for (const job of jobs) await this.runPersistedMailJob(job.id);
  }

  private async runPersistedMailJob(id?: number) {
    if (!id) return;
    await this.locks.runWithLock('notification-mail:' + id, async () => {
      const job = await this.mailLogRepository.findOneBy({ id });
      if (!job) return;
      if (job.status === NotificationMailLogStatusEnum.SENDING) {
        await this.mailLogRepository.update(id, {
          status: NotificationMailLogStatusEnum.UNKNOWN,
          errorMessage:
            'Provider submission could not be confirmed after worker interruption',
          processedAt: new Date(),
        });
        return;
      }
      if (
        ![
          NotificationMailLogStatusEnum.PENDING,
          NotificationMailLogStatusEnum.RETRYING,
        ].includes(job.status) ||
        (job.nextRetryAt && job.nextRetryAt > new Date())
      )
        return;
      await this.invokeMailMethod(job);
    });
  }

  private async invokeMailMethod(mailLog: NotificationMailLog): Promise<void> {
    if (
      mailLog.companyId &&
      !(await this.companies.existsBy({
        id: mailLog.companyId,
        status: 'active',
      }))
    ) {
      await this.mailLogRepository.update(mailLog.id, {
        status: NotificationMailLogStatusEnum.SKIPPED,
        processedAt: new Date(),
        errorMessage: 'The delivery company is inactive',
        args: null,
      });
      return;
    }
    const method: unknown = (
      this.mailService as unknown as Record<string, unknown>
    )[mailLog.method];
    if (
      !ALLOWED_NOTIFICATION_MAIL_METHODS.has(mailLog.method) ||
      typeof method !== 'function' ||
      !mailLog.args
    ) {
      await this.mailLogRepository.update(mailLog.id, {
        status: NotificationMailLogStatusEnum.FAILED,
        processedAt: new Date(),
        errorMessage: 'Invalid queued email method or parameters',
        args: null,
      });
      return;
    }

    if (!(await this.reminderRecipientIsCurrent(mailLog))) {
      await this.mailLogRepository.update(mailLog.id, {
        status: NotificationMailLogStatusEnum.SKIPPED,
        processedAt: new Date(),
        errorMessage:
          'The reminder recipient or their verified email has changed',
        args: null,
      });
      return;
    }

    const verdict =
      await this.notificationChannelManagementService.evaluateChannel(
        NotificationChannelEnum.EMAIL,
        mailLog.method,
        { companyId: mailLog?.companyId },
      );
    if (!verdict.enabled) {
      mailLog.status = NotificationMailLogStatusEnum.SKIPPED;
      mailLog.processedAt = new Date();
      mailLog.errorMessage =
        verdict.reason ?? 'Email notifications are disabled';
      mailLog.providerMessageId = null;
      mailLog.providerResponse = null;
      mailLog.args = null;
      await this.mailLogRepository.save(mailLog);
      return;
    }

    const attemptCount = mailLog.attemptCount + 1;
    await this.mailLogRepository.update(mailLog.id, {
      status: NotificationMailLogStatusEnum.SENDING,
      attemptCount,
      nextRetryAt: null,
    });
    try {
      const result: unknown = await (
        method as (...args: unknown[]) => Promise<unknown>
      ).apply(this.mailService, mailLog.args);

      await this.mailLogRepository.update(mailLog.id, {
        status: NotificationMailLogStatusEnum.SENT,
        processedAt: new Date(),
        errorMessage: null,
        args: null,
        providerMessageId: this.isMailSendResult(result)
          ? (result.messageId ?? null)
          : null,
        providerResponse: null,
      });
    } catch (error) {
      const failure = classifyDeliveryFailure(error, attemptCount);
      const status =
        failure.status === NotificationDeliveryStatusEnum.RETRYING
          ? NotificationMailLogStatusEnum.RETRYING
          : failure.status === NotificationDeliveryStatusEnum.UNKNOWN
            ? NotificationMailLogStatusEnum.UNKNOWN
            : NotificationMailLogStatusEnum.FAILED;
      await this.mailLogRepository.update(mailLog.id, {
        status,
        processedAt:
          status === NotificationMailLogStatusEnum.RETRYING ? null : new Date(),
        nextRetryAt:
          status === NotificationMailLogStatusEnum.RETRYING
            ? nextDeliveryAttempt(attemptCount)
            : null,
        errorMessage: failure.reason,
      });
    }
  }

  private async reminderRecipientIsCurrent(mailLog: NotificationMailLog) {
    const field = REMINDER_RECIPIENT_FIELDS.get(mailLog.method);
    if (!field) return true;
    const event = mailLog.args?.[1];
    if (!event || typeof event !== 'object' || !mailLog.companyId) return false;
    const membershipId = (event as Record<string, unknown>)[field];
    if (
      typeof membershipId !== 'number' ||
      !Number.isSafeInteger(membershipId) ||
      membershipId < 1
    )
      return false;
    const member = await this.members.findOne({
      where: {
        id: membershipId,
        company_id: mailLog.companyId,
        status: 'active',
        user: { status: 'active', is_email_verified: true },
      },
      relations: { user: true },
    });
    const email = member?.user.email?.trim().toLowerCase();
    const address = mailLog.args?.[0];
    return (
      !!email &&
      typeof address === 'string' &&
      email === address.trim().toLowerCase()
    );
  }

  private isMailSendResult(
    value: unknown,
  ): value is { messageId?: string | null; response?: string | null } {
    return typeof value === 'object' && value !== null;
  }

  private resolveJobName(jobName: string): NotificationJobName | null {
    return (
      Object.values(NotificationJobName).find(
        (value) => String(value) === jobName,
      ) ?? null
    );
  }
}
