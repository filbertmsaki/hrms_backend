import { SmsDeliveryDisabledError } from '../sms/sms-settings.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThanOrEqual, Repository } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../common/database/postgres-advisory-lock.service';
import { MailService } from '../mail/mail.service';
import { SmsService } from '../sms/sms.service';
import { normalizeTanzaniaPhone } from '../../common/utils/tanzania-phone.util';
import { onboardingNotificationVisibilitySql } from '../hr/onboarding/utils/workflow-visibility';
import { payrollContractNotificationVisibilitySql } from '../hr/payroll/services/payroll-contract-warning';
import { NotificationsGateway } from './notifications.gateway';
import { AppNotification } from './entities/app-notification.entity';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { NotificationOutboxEvent } from './entities/notification-outbox-event.entity';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import { NotificationDeliveryStatusEnum } from './enums/notification-delivery-status.enum';
import { NotificationTypeEnum } from './enums/notification-type.enum';
import { unsupportedNotificationChannelMessage } from './notification-channel-policy';
import { NotificationChannelManagementService } from './notification-channel-management.service';
import { PushNotificationService } from './push-notification.service';
import { WebPushService } from './web-push.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import {
  classifyDeliveryFailure,
  nextDeliveryAttempt,
} from './notification-retry';
import { NotificationEligibilityService } from './automation/notification-eligibility.service';
import { NotificationDeliveryEvidenceService } from './notification-delivery-evidence.service';
import { ReportSmtpService } from '../scheduled-reporting/services/report-smtp.service';
import { NotificationEmployeeAttachmentsService } from './notification-employee-attachments.service';

const MAX_OUTBOX_ATTEMPTS = 5;

@Injectable()
export class NotificationDeliveryDispatcherService {
  private readonly logger = new Logger(
    NotificationDeliveryDispatcherService.name,
  );

  constructor(
    @InjectRepository(NotificationOutboxEvent)
    private readonly outboxRepository: Repository<NotificationOutboxEvent>,
    @InjectRepository(NotificationDelivery)
    private readonly deliveryRepository: Repository<NotificationDelivery>,
    @InjectRepository(AppNotification)
    private readonly notificationRepository: Repository<AppNotification>,
    private readonly advisoryLockService: PostgresAdvisoryLockService,
    private readonly mailService: MailService,
    private readonly smsService: SmsService,
    private readonly gateway: NotificationsGateway,
    private readonly notificationChannelManagementService: NotificationChannelManagementService,
    private readonly pushNotificationService: PushNotificationService,
    private readonly webPushService: WebPushService,
    private readonly preferencesService: NotificationPreferencesService,
    private readonly eligibility: NotificationEligibilityService,
    private readonly evidence: NotificationDeliveryEvidenceService,
    private readonly companySmtp: ReportSmtpService,
    @Optional()
    private readonly employeeAttachments?: NotificationEmployeeAttachmentsService,
  ) {}

  @Interval(10000)
  async dispatch(): Promise<void> {
    const now = new Date();
    const candidates = await this.outboxRepository.find({
      where: [
        { status: 'PENDING' },
        { status: 'PROCESSING' },
        { status: 'FAILED', nextAttemptAt: LessThanOrEqual(now) },
      ],
      order: { id: 'ASC' },
      take: 20,
    });
    for (const candidate of candidates) {
      await this.processOutboxEvent(candidate.id);
    }
    await this.releaseFallbackDeliveries();

    const retryable = await this.deliveryRepository.find({
      where: [
        {
          status: In([
            NotificationDeliveryStatusEnum.FAILED,
            NotificationDeliveryStatusEnum.RETRYING,
          ]),
          nextRetryAt: LessThanOrEqual(now),
        },
        {
          status: NotificationDeliveryStatusEnum.SENDING,
          lastAttemptAt: LessThanOrEqual(new Date(now.getTime() - 300_000)),
        },
      ],
      order: { nextRetryAt: 'ASC', id: 'ASC' },
      take: 20,
    });
    for (const delivery of retryable) {
      await this.deliverOne(delivery.id);
    }
  }

  private async releaseFallbackDeliveries() {
    await this.deliveryRepository.query(`
      WITH ready AS (
        SELECT fallback.id,
          bool_or(primary_delivery.status = 'PERMANENT_FAILURE') any_failure,
          bool_or(primary_delivery.status IN ('ACCEPTED', 'DELIVERED', 'UNKNOWN')) any_sufficient
        FROM notification_deliveries fallback JOIN notification_deliveries primary_delivery
          ON primary_delivery.notification_id = fallback.notification_id AND primary_delivery.id <> fallback.id
        WHERE fallback.status = 'WAITING_FALLBACK'
        GROUP BY fallback.id
        HAVING NOT bool_or(
          primary_delivery.status IN ('PENDING', 'SENDING', 'FAILED', 'RETRYING', 'WAITING_FALLBACK')
        )
        ORDER BY fallback.id LIMIT 100
      )
      UPDATE notification_deliveries fallback
      SET status = CASE WHEN ready.any_failure AND NOT ready.any_sufficient THEN 'RETRYING' ELSE 'SKIPPED' END,
        next_retry_at = CASE WHEN ready.any_failure AND NOT ready.any_sufficient THEN now() ELSE NULL END,
        last_error = CASE WHEN ready.any_failure AND NOT ready.any_sufficient THEN NULL
          ELSE 'Fallback is unnecessary or provider outcome is uncertain' END,
        updated_at = now()
      FROM ready WHERE fallback.id = ready.id AND fallback.status = 'WAITING_FALLBACK'
    `);
  }

  async processOutboxEvent(id: number): Promise<void> {
    await this.advisoryLockService.runWithLock(
      'notification-outbox:' + id,
      async () => {
        const event = await this.outboxRepository.findOneBy({ id });
        if (
          !event ||
          ['PROCESSED', 'ABANDONED'].includes(event.status) ||
          (event.nextAttemptAt && event.nextAttemptAt.getTime() > Date.now())
        ) {
          return;
        }

        try {
          await this.outboxRepository.update(id, {
            status: 'PROCESSING',
            nextAttemptAt: null,
          });
          const deliveries = await this.deliveryRepository.find({
            where: {
              notificationId: event.notificationId,
              status: In([
                NotificationDeliveryStatusEnum.PENDING,
                NotificationDeliveryStatusEnum.SENDING,
              ]),
            },
          });
          for (const delivery of deliveries) {
            await this.deliverOne(delivery.id);
          }
          await this.outboxRepository.update(id, {
            status: 'PROCESSED',
            processedAt: new Date(),
            lastError: null,
          });
        } catch {
          const attemptCount = event.attemptCount + 1;
          await this.outboxRepository.update(id, {
            attemptCount,
            status:
              attemptCount >= MAX_OUTBOX_ATTEMPTS ? 'ABANDONED' : 'FAILED',
            nextAttemptAt:
              attemptCount >= MAX_OUTBOX_ATTEMPTS
                ? null
                : nextDeliveryAttempt(attemptCount),
            lastError: 'Outbox processing failed',
          });
          this.logger.error(
            'Notification outbox processing failed for event ' + id,
          );
        }
      },
    );
  }

  async deliverOne(deliveryId: number): Promise<void> {
    await this.advisoryLockService.runWithLock(
      'notification-delivery:' + deliveryId,
      () => this.processDelivery(deliveryId),
    );
  }

  private async processDelivery(deliveryId: number): Promise<void> {
    const delivery = await this.deliveryRepository.findOne({
      where: { id: deliveryId },
      relations: {
        notification: {
          company: true,
          receiver_company_user: { user: true },
          sender_company_user: { user: true },
        },
      },
    });

    if (
      !delivery ||
      ![
        NotificationDeliveryStatusEnum.PENDING,
        NotificationDeliveryStatusEnum.SENDING,
        NotificationDeliveryStatusEnum.FAILED,
        NotificationDeliveryStatusEnum.RETRYING,
      ].includes(delivery.status)
    ) {
      return;
    }
    if (delivery.status === NotificationDeliveryStatusEnum.SENDING) {
      await this.finishDelivery(
        delivery,
        delivery.channel === NotificationChannelEnum.IN_APP
          ? NotificationDeliveryStatusEnum.DELIVERED
          : NotificationDeliveryStatusEnum.UNKNOWN,
        delivery.channel === NotificationChannelEnum.IN_APP
          ? null
          : 'Provider submission could not be confirmed after worker interruption',
      );
      return;
    }
    if (delivery.nextRetryAt && delivery.nextRetryAt.getTime() > Date.now())
      return;

    const notification = delivery.notification;
    const receiver = notification?.receiver_company_user;
    const sender = notification?.sender_company_user;
    const sendBy = notification?.metadata?.delivery_window_ends_at;
    if (
      !receiver ||
      notification.company?.status !== 'active' ||
      receiver.status !== 'active' ||
      receiver.user?.status !== 'active' ||
      receiver.company_id !== notification.company_id ||
      (notification.sender_company_user_id != null &&
        (!sender ||
          sender.company_id !== notification.company_id ||
          sender.status !== 'active' ||
          sender.user?.status !== 'active')) ||
      (notification.expires_at && notification.expires_at <= new Date()) ||
      (typeof sendBy === 'string' && Date.parse(sendBy) <= Date.now())
    ) {
      await this.finishDelivery(
        delivery,
        NotificationDeliveryStatusEnum.CANCELLED,
        'The company, sender, recipient or delivery window is no longer eligible',
      );
      return;
    }

    if (
      delivery.channel === NotificationChannelEnum.EMAIL &&
      !receiver.user.is_email_verified
    ) {
      await this.finishDelivery(
        delivery,
        NotificationDeliveryStatusEnum.CANCELLED,
        'The recipient account has no verified email address',
      );
      return;
    }

    if (
      (notification.type === NotificationTypeEnum.PAYROLL_CONTRACT_WARNING ||
        notification.related_module === 'onboarding') &&
      !(await this.notificationRepository
        .createQueryBuilder('notification')
        .where('notification.id = :id', { id: delivery.notificationId })
        .andWhere(payrollContractNotificationVisibilitySql())
        .andWhere(onboardingNotificationVisibilitySql())
        .getExists())
    ) {
      await this.finishDelivery(
        delivery,
        NotificationDeliveryStatusEnum.CANCELLED,
        'The source activity is no longer actionable for the recipient',
      );
      return;
    }

    if (
      !notification.is_mandatory &&
      !(
        await this.preferencesService.filterEnabledChannels(
          receiver.id,
          notification.type,
          [delivery.channel],
        )
      ).includes(delivery.channel)
    ) {
      await this.finishDelivery(
        delivery,
        NotificationDeliveryStatusEnum.SKIPPED,
        'Channel disabled by the recipient',
      );
      return;
    }

    if (
      delivery.channel === NotificationChannelEnum.EMAIL ||
      delivery.channel === NotificationChannelEnum.IN_APP ||
      delivery.channel === NotificationChannelEnum.PUSH ||
      delivery.channel === NotificationChannelEnum.SMS
    ) {
      const verdict =
        await this.notificationChannelManagementService.evaluateChannel(
          delivery.channel,
          this.notificationChannelManagementService.resolveDeliveryCode({
            type: delivery.notification?.type ?? null,
            eventKey: delivery.notification?.event_key ?? null,
            templateCode: delivery.notification?.template_code ?? null,
          }),
          {
            companyId: delivery.notification?.company_id,
            module: delivery.notification?.related_module ?? null,
            typeCode: delivery.notification?.type ?? null,
          },
        );

      if (!verdict.enabled) {
        await this.finishDelivery(
          delivery,
          NotificationDeliveryStatusEnum.SKIPPED,
          verdict.reason ?? 'Notification channel is disabled',
        );
        return;
      }
    }

    delivery.attemptCount += 1;
    delivery.lastAttemptAt = new Date();
    delivery.recipientAddress = this.resolveRecipientAddress(delivery);
    delivery.nextRetryAt = null;
    delivery.status = NotificationDeliveryStatusEnum.SENDING;
    await this.deliveryRepository.save(delivery);
    await this.evidence.start(delivery);
    if (!(await this.eligibility.isCurrent(notification, delivery.channel))) {
      await this.finishDelivery(
        delivery,
        NotificationDeliveryStatusEnum.CANCELLED,
        'The scheduled source, policy or recipient changed',
      );
      return;
    }

    try {
      if (delivery.channel === NotificationChannelEnum.EMAIL) {
        const requiresAttachment =
          delivery.notification.metadata?.employee_attachment_id !== undefined;
        const secured = requiresAttachment
          ? await this.employeeAttachments?.prepare(delivery.notification)
          : null;
        if (requiresAttachment && !secured) {
          await this.finishDelivery(
            delivery,
            NotificationDeliveryStatusEnum.CANCELLED,
            'The employee attachment or its authorization is no longer available',
          );
          return;
        }
        const recipientEmail =
          secured?.email ??
          delivery.notification?.receiver_company_user?.user?.email;

        if (!recipientEmail) {
          delivery.status = NotificationDeliveryStatusEnum.PERMANENT_FAILURE;
          delivery.lastError = 'Recipient has no email address';
        } else {
          const emailSubject =
            this.readNotificationMetadataString(
              delivery.notification,
              'email_subject',
            ) ?? delivery.notification.title;
          const emailBody =
            this.readNotificationMetadataString(
              delivery.notification,
              'email_body',
            ) ?? delivery.notification.message;
          const label =
            this.readNotificationMetadataString(
              delivery.notification,
              'action_label',
            ) ?? 'View details';
          const actionUrl = delivery.notification.action_url;
          const useCompanySmtp =
            !!secured ||
            delivery.notification.metadata?.use_company_smtp === true;
          const mailResult = useCompanySmtp
            ? await this.companySmtp.sendCompanyEmail(
                delivery.notification.company_id,
                {
                  to: recipientEmail,
                  subject: emailSubject,
                  sourceModule: 'notifications',
                  requireTls: true,
                  ...(secured && { attachments: [secured.attachment] }),
                  ...this.mailService.renderGenericNotificationEmail(
                    emailBody,
                    actionUrl,
                    label,
                  ),
                },
              )
            : await this.mailService.sendGenericNotificationEmail(
                recipientEmail,
                emailSubject,
                emailBody,
                actionUrl,
                label,
              );
          delivery.status = NotificationDeliveryStatusEnum.ACCEPTED;
          delivery.acceptedAt = new Date();
          delivery.providerMessageId = mailResult.messageId;
          delivery.metadata = {
            ...(delivery.metadata ?? {}),
            provider_code: useCompanySmtp ? 'COMPANY_SMTP' : 'PLATFORM_MAIL',
          };
          delivery.lastError = null;
        }
      } else if (delivery.channel === NotificationChannelEnum.SMS) {
        const recipientPhone =
          delivery.notification?.receiver_company_user?.user?.phone;

        if (!recipientPhone) {
          delivery.status = NotificationDeliveryStatusEnum.PERMANENT_FAILURE;
          delivery.lastError = 'Recipient has no phone number';
        } else {
          const smsResult = await this.smsService.sendGenericNotificationSms(
            recipientPhone,
            delivery.notification.title,
            delivery.notification.message,
            delivery.notification.action_url,
            delivery.notification.company_id,
          );
          delivery.status = NotificationDeliveryStatusEnum.ACCEPTED;
          delivery.acceptedAt = new Date();
          delivery.providerMessageId = smsResult.reference;
          delivery.metadata = {
            ...(delivery.metadata ?? {}),
            provider_code: smsResult.providerCode,
            sms_segments: smsResult.segmentCount,
            ...(smsResult.estimatedCost && {
              sms_estimated_cost: smsResult.estimatedCost.amount,
              sms_cost_currency: smsResult.estimatedCost.currency,
            }),
          };
          delivery.lastError = null;
        }
      } else if (delivery.channel === NotificationChannelEnum.PUSH) {
        const notification = delivery.notification;
        if (!notification) {
          delivery.status = NotificationDeliveryStatusEnum.FAILED;
          delivery.lastError = 'Notification record is unavailable';
        } else {
          const result = await this.pushNotificationService.sendToNotification(
            notification,
            delivery.id,
          );
          const browserAccepted = await this.webPushService
            .sendToNotification(notification)
            .catch(() => 0);
          const accepted = result.accepted + browserAccepted;
          delivery.status =
            accepted > 0
              ? NotificationDeliveryStatusEnum.ACCEPTED
              : NotificationDeliveryStatusEnum.SKIPPED;
          delivery.acceptedAt = accepted > 0 ? new Date() : null;
          delivery.providerMessageId =
            result.ticketIds.slice(0, 3).join(',') || null;
          delivery.metadata = {
            ...(delivery.metadata ?? {}),
            accepted_devices: result.accepted,
            accepted_web_subscriptions: browserAccepted,
            rejected_devices: result.rejected,
            expo_ticket_ids: result.ticketIds,
          };
          delivery.lastError = null;
        }
      } else if (delivery.channel !== NotificationChannelEnum.IN_APP) {
        delivery.status = NotificationDeliveryStatusEnum.SKIPPED;
        delivery.lastError = unsupportedNotificationChannelMessage(
          delivery.channel,
        );
      } else {
        if (!notification.in_app_visible) {
          await this.notificationRepository.update(notification.id, {
            in_app_visible: true,
          });
        }
        this.gateway.emitToCompanyUser(
          delivery.notification.receiver_company_user_id,
          {
            id: delivery.notification.id,
            company_id: delivery.notification.company_id,
            sender_company_user_id:
              delivery.notification.sender_company_user_id,
            sender_name: null,
            sender_email: null,
            receiver_company_user_id:
              delivery.notification.receiver_company_user_id,
            receiver_name: null,
            receiver_email: null,
            type: delivery.notification.type,
            category: delivery.notification.category,
            priority: delivery.notification.priority,
            title: delivery.notification.title,
            message: delivery.notification.message,
            related_module: delivery.notification.related_module,
            entity_type: delivery.notification.entity_type,
            entity_id: delivery.notification.entity_id,
            branch_id: delivery.notification.branch_id,
            department_id: delivery.notification.department_id,
            action_url: delivery.notification.action_url,
            metadata: delivery.notification.metadata,
            status: delivery.notification.status,
            seen_at: delivery.notification.seen_at,
            read_at: delivery.notification.read_at,
            delivery_channel: delivery.notification.delivery_channel,
            delivery_status: NotificationDeliveryStatusEnum.DELIVERED,
            dedupe_key: delivery.notification.dedupe_key,
            expires_at: delivery.notification.expires_at,
            archived_at: delivery.notification.archived_at,
            is_read: false,
            is_seen: false,
            is_archived: false,
            created_at: delivery.notification.created_at,
            updated_at: delivery.notification.updated_at,
          },
        );
        const unreadCount = await this.notificationRepository
          .createQueryBuilder('notification')
          .where({
            company_id: delivery.notification.company_id,
            receiver_company_user_id:
              delivery.notification.receiver_company_user_id,
            status: 'UNREAD',
          })
          .andWhere(
            'notification.in_app_visible = true AND notification.archived_at IS NULL',
          )
          .andWhere(
            '(notification.expires_at IS NULL OR notification.expires_at > now())',
          )
          .andWhere(onboardingNotificationVisibilitySql())
          .andWhere(payrollContractNotificationVisibilitySql())
          .getCount();
        this.gateway.emitUnreadCount(
          delivery.notification.receiver_company_user_id,
          unreadCount,
        );
        if (!notification.metadata?.managed_occurrence_id) {
          await this.webPushService
            .sendToNotification(notification)
            .catch(() => {
              this.logger.warn(
                'Browser push delivery could not be queued for notification ' +
                  notification.id,
              );
            });
        }
        delivery.status = NotificationDeliveryStatusEnum.DELIVERED;
        delivery.deliveredAt = new Date();
      }
    } catch (error) {
      const failure =
        error instanceof SmsDeliveryDisabledError
          ? {
              status: NotificationDeliveryStatusEnum.SKIPPED,
              reason: 'SMS delivery is disabled',
            }
          : classifyDeliveryFailure(error, delivery.attemptCount);
      delivery.status = failure.status;
      delivery.lastError = failure.reason;
      delivery.nextRetryAt =
        failure.status === NotificationDeliveryStatusEnum.RETRYING
          ? nextDeliveryAttempt(delivery.attemptCount)
          : null;
    }

    await this.finishDelivery(
      delivery,
      delivery.status,
      delivery.lastError,
      delivery.nextRetryAt,
    );
  }

  private async finishDelivery(
    delivery: NotificationDelivery,
    status: NotificationDeliveryStatusEnum,
    reason: string | null,
    nextRetryAt: Date | null = null,
  ) {
    delivery.status = status;
    delivery.lastError = reason;
    delivery.nextRetryAt = nextRetryAt;
    if (
      status === NotificationDeliveryStatusEnum.DELIVERED &&
      !delivery.deliveredAt
    ) {
      delivery.deliveredAt = new Date();
    }
    await this.deliveryRepository.save(delivery);
    await this.evidence.finish(delivery);
    const notification = delivery.notification;
    if (!notification) return;

    const update: Partial<
      Pick<AppNotification, 'delivery_status' | 'in_app_visible'>
    > = {};
    if (delivery.channel === notification.delivery_channel) {
      update.delivery_status = status;
    }
    if (
      delivery.channel === NotificationChannelEnum.IN_APP &&
      [
        NotificationDeliveryStatusEnum.SKIPPED,
        NotificationDeliveryStatusEnum.CANCELLED,
      ].includes(status)
    ) {
      update.in_app_visible = false;
    }
    if (
      delivery.channel === NotificationChannelEnum.IN_APP &&
      status === NotificationDeliveryStatusEnum.DELIVERED
    ) {
      update.in_app_visible = true;
    }
    if (Object.keys(update).length) {
      await this.notificationRepository.update(delivery.notificationId, update);
    }
  }

  private resolveRecipientAddress(
    delivery: NotificationDelivery,
  ): string | null {
    if (delivery.channel === NotificationChannelEnum.EMAIL) {
      return (
        delivery.notification?.receiver_company_user?.user?.email
          ?.trim()
          .toLowerCase() ?? null
      );
    }

    if (delivery.channel === NotificationChannelEnum.SMS) {
      return (
        normalizeTanzaniaPhone(
          delivery.notification?.receiver_company_user?.user?.phone ?? null,
        ) ?? null
      );
    }

    if (delivery.channel === NotificationChannelEnum.IN_APP) {
      if (
        typeof delivery.recipientAddress === 'string' &&
        delivery.recipientAddress.startsWith('company-user:')
      ) {
        return delivery.recipientAddress;
      }

      return `company-user:${delivery.notification?.receiver_company_user_id ?? 'unknown'}`;
    }

    return delivery.recipientAddress ?? null;
  }

  private readNotificationMetadataString(
    notification: AppNotification | null | undefined,
    key: string,
  ): string | null {
    const value = notification?.metadata?.[key];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }
}
