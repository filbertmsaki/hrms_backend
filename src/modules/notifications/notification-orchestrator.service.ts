import { isInternalNotificationPath } from './notification-action-path';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { CompanyUser } from '../companies/entities/company-user.entity';
import { normalizeTanzaniaPhone } from '../../common/utils/tanzania-phone.util';
import { NotificationCategoryEnum } from './enums/notification-category.enum';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import { NotificationDeliveryStatusEnum } from './enums/notification-delivery-status.enum';
import { NotificationPriorityEnum } from './enums/notification-priority.enum';
import { NotificationStatusEnum } from './enums/notification-status.enum';
import { NotificationTypeEnum } from './enums/notification-type.enum';
import { AppNotification } from './entities/app-notification.entity';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { NotificationOutboxEvent } from './entities/notification-outbox-event.entity';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationPreferencesService } from './notification-preferences.service';
import {
  partitionNotificationChannels,
  unsupportedNotificationChannelMessage,
} from './notification-channel-policy';
import { NotificationQueueService } from './notification-queue.service';
import { NotificationChannelManagementService } from './notification-channel-management.service';
import { NotificationConfigurationService } from './notification-configuration.service';

export type CreateNotificationInput = {
  company_id: number;
  sender_company_user_id?: number | null;
  receiver_company_user_id: number;
  type?: NotificationTypeEnum | string;
  category?: NotificationCategoryEnum;
  priority?: NotificationPriorityEnum;
  title: string;
  message: string;
  related_module?: string | null;
  entity_type?: string | null;
  entity_id?: string | number | null;
  branch_id?: number | null;
  department_id?: number | null;
  action_url?: string | null;
  metadata?: Record<string, unknown> | null;
  delivery_channel?: NotificationChannelEnum;
  delivery_status?: NotificationDeliveryStatusEnum;
  dedupe_key?: string | null;
  expires_at?: Date | null;
  event_key?: string | null;
  template_code?: string | null;
  is_mandatory?: boolean;
  payload?: Record<string, unknown> | null;
  channels?: NotificationChannelEnum[];
  recipient_type?: string;
  managed_occurrence_id?: number;
  fallback_channel?: NotificationChannelEnum;
  use_company_smtp?: boolean;
};

@Injectable()
export class NotificationOrchestratorService {
  private readonly logger = new Logger(NotificationOrchestratorService.name);

  constructor(
    @InjectRepository(AppNotification)
    private readonly notificationRepository: Repository<AppNotification>,
    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,
    @InjectRepository(NotificationDelivery)
    private readonly deliveryRepository: Repository<NotificationDelivery>,
    @InjectRepository(NotificationOutboxEvent)
    private readonly outboxRepository: Repository<NotificationOutboxEvent>,
    private readonly gateway: NotificationsGateway,
    private readonly preferencesService: NotificationPreferencesService,
    private readonly notificationChannelManagementService: NotificationChannelManagementService,
    private readonly notificationQueueService: NotificationQueueService,
    private readonly notificationConfigurationService: NotificationConfigurationService,
  ) {}

  async create(input: CreateNotificationInput, manager?: EntityManager) {
    if (input.action_url && !isInternalNotificationPath(input.action_url)) {
      throw new BadRequestException(
        'Notification links must use an internal application path',
      );
    }
    if (manager?.queryRunner?.isTransactionActive) {
      return this.persist(input, manager);
    }
    let outboxId: number | undefined;
    const notification = await (
      manager ?? this.notificationRepository.manager
    ).transaction((transaction) =>
      this.persist(input, transaction, (id) => {
        outboxId = id;
      }),
    );
    if (outboxId !== undefined) {
      void this.notificationQueueService
        .enqueueOutboxEvent(outboxId)
        .catch(() =>
          this.logger.warn(
            'Notification queue hint failed. PostgreSQL will pick up the outbox event.',
          ),
        );
    }
    return notification;
  }

  private async persist(
    input: CreateNotificationInput,
    manager: EntityManager,
    onOutboxCreated?: (id: number) => void,
  ) {
    const notifications =
      manager?.getRepository(AppNotification) ?? this.notificationRepository;
    const memberships =
      manager?.getRepository(CompanyUser) ?? this.companyUserRepository;
    const deliveries =
      manager?.getRepository(NotificationDelivery) ?? this.deliveryRepository;
    const outbox =
      manager?.getRepository(NotificationOutboxEvent) ?? this.outboxRepository;
    const receiver = await memberships.findOne({
      where: {
        id: input.receiver_company_user_id,
        company_id: input.company_id,
        status: 'active',
      },
      relations: {
        user: true,
      },
    });

    if (!receiver) {
      throw new NotFoundException('Notification receiver not found');
    }

    const dedupeKey = input.dedupe_key?.trim() || null;

    if (dedupeKey) {
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [
          JSON.stringify([
            'notification',
            input.company_id,
            input.receiver_company_user_id,
            dedupeKey,
          ]),
        ],
      );
      const existing = await notifications.findOne({
        where: {
          company_id: input.company_id,
          receiver_company_user_id: input.receiver_company_user_id,
          dedupe_key: dedupeKey,
        },
        relations: {
          sender_company_user: { user: true },
          receiver_company_user: { user: true },
        },
      });

      if (existing) {
        return this.mapNotification(existing);
      }
    }

    const type = (input.type ??
      NotificationTypeEnum.GENERAL) as NotificationTypeEnum;
    const payload = input.payload ?? input.metadata ?? {};
    // Older callers put template_code inside metadata; accept both.
    const metadataTemplateCode = input.metadata?.template_code;
    const callerTemplateCode =
      input.template_code?.trim() ||
      (typeof metadataTemplateCode === 'string'
        ? metadataTemplateCode.trim()
        : '') ||
      null;
    const eventKey = input.event_key?.trim() || null;

    // An admin-managed rule for the event overrides channels and priority,
    // and a disabled rule suppresses the notification entirely.
    const rule =
      eventKey && !input.managed_occurrence_id
        ? await this.notificationConfigurationService.resolveRule(
            input.company_id,
            eventKey,
            type,
            input.recipient_type,
          )
        : null;
    if (rule && !rule.enabled && !input.is_mandatory) {
      return null;
    }

    const templateCode = rule?.templateCode ?? callerTemplateCode;
    const renderedTemplate = templateCode
      ? await this.notificationConfigurationService.renderTemplate(
          input.company_id,
          templateCode,
          payload,
        )
      : null;
    const requestedChannels = rule?.channels?.length
      ? rule.channels
      : input.channels?.length
        ? input.channels
        : [input.delivery_channel ?? NotificationChannelEnum.IN_APP];
    const priority =
      rule?.priority ?? input.priority ?? NotificationPriorityEnum.MEDIUM;
    const fallback =
      input.fallback_channel &&
      !requestedChannels.includes(input.fallback_channel)
        ? input.fallback_channel
        : undefined;
    const { supported: supportedRequestedChannels, unsupported } =
      partitionNotificationChannels(
        fallback ? [...requestedChannels, fallback] : requestedChannels,
      );

    const {
      enabledChannels: systemEnabledChannels,
      disabledChannels: systemDisabledChannels,
    } = await this.notificationChannelManagementService.resolveEnabledChannels({
      companyId: input.company_id,
      channels: supportedRequestedChannels,
      notificationType: type,
      eventKey,
      templateCode,
      relatedModule: input.related_module ?? null,
    });

    const allowedChannels = input.is_mandatory
      ? systemEnabledChannels
      : await this.preferencesService.filterEnabledChannels(
          receiver.id,
          type,
          systemEnabledChannels,
        );

    const created = await notifications.save(
      notifications.create({
        company_id: input.company_id,
        sender_company_user_id: input.sender_company_user_id ?? null,
        receiver_company_user_id: input.receiver_company_user_id,
        type,
        category: input.category ?? NotificationCategoryEnum.GENERAL,
        priority,
        title: renderedTemplate?.title ?? input.title,
        message: renderedTemplate?.systemMessage ?? input.message,
        related_module: input.related_module ?? null,
        entity_type: input.entity_type ?? null,
        entity_id:
          input.entity_id === undefined || input.entity_id === null
            ? null
            : String(input.entity_id),
        branch_id: input.branch_id ?? null,
        department_id: input.department_id ?? null,
        action_url: input.action_url ?? null,
        metadata: {
          ...(input.metadata ?? {}),
          ...(input.managed_occurrence_id
            ? { managed_occurrence_id: input.managed_occurrence_id }
            : {}),
          ...(input.use_company_smtp ? { use_company_smtp: true } : {}),
          ...(renderedTemplate
            ? {
                notification_template_id: renderedTemplate.template.id,
                notification_template_version:
                  renderedTemplate.template.version ?? 1,
              }
            : {}),
          ...(renderedTemplate?.emailSubject
            ? { email_subject: renderedTemplate.emailSubject }
            : {}),
          ...(renderedTemplate?.emailBody
            ? { email_body: renderedTemplate.emailBody }
            : {}),
          ...(renderedTemplate?.mobileMessage
            ? { mobile_message: renderedTemplate.mobileMessage }
            : {}),
        },
        status: NotificationStatusEnum.UNREAD,
        seen_at: null,
        read_at: null,
        delivery_channel:
          requestedChannels[0] ?? NotificationChannelEnum.IN_APP,
        delivery_status:
          input.delivery_status ?? NotificationDeliveryStatusEnum.PENDING,
        dedupe_key: dedupeKey,
        in_app_visible:
          !input.managed_occurrence_id &&
          allowedChannels.includes(NotificationChannelEnum.IN_APP),
        expires_at: input.expires_at ?? null,
        archived_at: null,
        event_key: eventKey,
        template_code: templateCode,
        is_mandatory: input.is_mandatory ?? false,
        payload: input.payload ?? null,
      }),
    );

    await this.createDeliveryRows(
      created.id,
      allowedChannels.filter((channel) => channel !== fallback),
      receiver,
      deliveries,
    );
    if (fallback && allowedChannels.includes(fallback)) {
      await deliveries.save(
        deliveries.create({
          notificationId: created.id,
          channel: fallback,
          recipientAddress: this.resolveRecipientAddress(fallback, receiver),
          status: NotificationDeliveryStatusEnum.WAITING_FALLBACK,
        }),
      );
    }

    for (const { channel, reason } of systemDisabledChannels) {
      await deliveries.save(
        deliveries.create({
          notificationId: created.id,
          channel,
          recipientAddress: this.resolveRecipientAddress(channel, receiver),
          status: NotificationDeliveryStatusEnum.SKIPPED,
          lastError: `Skipped: ${reason}`,
        }),
      );
    }

    for (const channel of systemEnabledChannels.filter(
      (c) => !allowedChannels.includes(c),
    )) {
      await deliveries.save(
        deliveries.create({
          notificationId: created.id,
          channel,
          recipientAddress: this.resolveRecipientAddress(channel, receiver),
          status: NotificationDeliveryStatusEnum.SKIPPED,
          lastError: 'Skipped: disabled by recipient notification preferences',
        }),
      );
    }

    for (const channel of unsupported) {
      await deliveries.save(
        deliveries.create({
          notificationId: created.id,
          channel,
          recipientAddress: this.resolveRecipientAddress(channel, receiver),
          status: NotificationDeliveryStatusEnum.SKIPPED,
          lastError: unsupportedNotificationChannelMessage(channel),
        }),
      );
    }

    const outboxEvent = await outbox.save(
      outbox.create({ notificationId: created.id }),
    );
    // The outbox sweep will pick up transactional events after commit.
    onOutboxCreated?.(outboxEvent.id);

    const notification = await notifications.findOneOrFail({
      where: { id: created.id },
      relations: {
        sender_company_user: { user: true },
        receiver_company_user: { user: true },
      },
    });
    return this.mapNotification(
      notification,
      allowedChannels.map((channel) => ({
        channel,
        status: NotificationDeliveryStatusEnum.PENDING,
      })),
    );
  }

  private async createDeliveryRows(
    notificationId: number,
    channels: NotificationChannelEnum[],
    receiver: CompanyUser,
    deliveries: Repository<NotificationDelivery>,
  ) {
    for (const channel of channels) {
      await deliveries.save(
        deliveries.create({
          notificationId,
          channel,
          recipientAddress: this.resolveRecipientAddress(channel, receiver),
          status: NotificationDeliveryStatusEnum.PENDING,
          deliveredAt: null,
        }),
      );
    }
  }

  private resolveRecipientAddress(
    channel: NotificationChannelEnum,
    receiver: CompanyUser,
  ): string | null {
    if (channel === NotificationChannelEnum.EMAIL) {
      return receiver.user?.email?.trim().toLowerCase() ?? null;
    }

    if (channel === NotificationChannelEnum.SMS) {
      return normalizeTanzaniaPhone(receiver.user?.phone ?? null);
    }

    if (channel === NotificationChannelEnum.IN_APP) {
      return `company-user:${receiver.id}`;
    }

    if (channel === NotificationChannelEnum.PUSH) {
      return `company-user:${receiver.id}`;
    }

    return null;
  }

  mapNotification(
    notification: AppNotification,
    deliveryChannels: Array<{ channel: string; status: string }> = [],
  ) {
    const senderUser = notification.sender_company_user?.user;
    const receiverUser = notification.receiver_company_user?.user;

    const senderName = senderUser
      ? `${senderUser.first_name ?? ''} ${senderUser.last_name ?? ''}`.trim() ||
        senderUser.email
      : null;

    const receiverName = receiverUser
      ? `${receiverUser.first_name ?? ''} ${receiverUser.last_name ?? ''}`.trim() ||
        receiverUser.email
      : null;

    return {
      id: notification.id,
      company_id: notification.company_id,
      sender_company_user_id: notification.sender_company_user_id,
      sender_name: senderName,
      sender_email: senderUser?.email ?? null,
      receiver_company_user_id: notification.receiver_company_user_id,
      receiver_name: receiverName,
      receiver_email: receiverUser?.email ?? null,
      type: notification.type,
      category: notification.category,
      priority: notification.priority,
      title: notification.title,
      message: notification.message,
      related_module: notification.related_module,
      entity_type: notification.entity_type,
      entity_id: notification.entity_id,
      branch_id: notification.branch_id,
      department_id: notification.department_id,
      action_url: notification.action_url,
      metadata: notification.metadata,
      status: notification.status,
      seen_at: notification.seen_at,
      read_at: notification.read_at,
      delivery_channel: notification.delivery_channel,
      delivery_channels: deliveryChannels,
      delivery_status: notification.delivery_status,
      dedupe_key: notification.dedupe_key,
      expires_at: notification.expires_at,
      archived_at: notification.archived_at,
      event_key: notification.event_key,
      template_code: notification.template_code,
      is_mandatory: notification.is_mandatory,
      payload: notification.payload,
      is_read: notification.status === NotificationStatusEnum.READ,
      is_seen: Boolean(notification.seen_at),
      is_archived: Boolean(notification.archived_at),
      created_at: notification.created_at,
      updated_at: notification.updated_at,
    };
  }
}
