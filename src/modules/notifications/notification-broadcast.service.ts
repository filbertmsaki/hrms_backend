import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { companyPermissionDecision } from '../../common/authorization/company-action-authorization';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { NotificationCategoryEnum } from './enums/notification-category.enum';
import { NotificationTypeEnum } from './enums/notification-type.enum';
import { NotificationChannelManagementService } from './notification-channel-management.service';
import { SUPPORTED_NOTIFICATION_CHANNELS } from './notification-channel-policy';
import { NotificationsService } from './notifications.service';

export const BROADCAST_PERMISSION = 'notifications:broadcast';
const broadcastType = NotificationTypeEnum.COMPANY_BROADCAST;
const broadcastModule = 'notifications';

type BroadcastInput = { requestId: string; title: string; message: string };
type BroadcastRecord = BroadcastInput & {
  recipientCount: number;
  createdAt: Date;
};
type BroadcastHistoryEntry = Omit<BroadcastRecord, 'message'>;

@Injectable()
export class NotificationBroadcastService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly notifications: NotificationsService,
    private readonly channelSettings: NotificationChannelManagementService,
  ) {}

  private recipients(manager: EntityManager, companyId: number) {
    return manager.query<{ id: number; firstName: string; lastName: string }[]>(
      `SELECT DISTINCT membership.id, employee.first_name AS "firstName", employee.last_name AS "lastName"
       FROM company_users membership
       JOIN users account ON account.id = membership.user_id AND account.status = 'active'
       JOIN employees employee ON employee.company_id = membership.company_id
         AND employee.company_user_id = membership.id
       WHERE membership.company_id = $1 AND membership.status = 'active'
         AND employee.employment_status = 'active'
       ORDER BY membership.id`,
      [companyId],
    );
  }

  private channels(companyId: number) {
    return this.channelSettings.resolveEnabledChannels({
      companyId,
      channels: [...SUPPORTED_NOTIFICATION_CHANNELS],
      notificationType: broadcastType,
      relatedModule: broadcastModule,
    });
  }

  async overview(actor: AuthenticatedUser) {
    const { companyId } = companyPermissionDecision(
      actor,
      [[BROADCAST_PERMISSION, 'notifications:send']],
      'company',
    );
    const [recipients, channels, history] = await Promise.all([
      this.recipients(this.db.manager, companyId),
      this.channels(companyId),
      this.db.query<BroadcastHistoryEntry[]>(
        `SELECT request_id AS "requestId", title, recipient_count AS "recipientCount",
           created_at AS "createdAt"
         FROM notification_broadcasts
         WHERE company_id = $1 ORDER BY created_at DESC, request_id DESC LIMIT 20`,
        [companyId],
      ),
    ]);
    return { recipientCount: recipients.length, ...channels, history };
  }

  async queue(actor: AuthenticatedUser, input: BroadcastInput) {
    const { companyId, membershipId } = companyPermissionDecision(
      actor,
      [[BROADCAST_PERMISSION, 'notifications:send']],
      'company',
    );
    const title = input.title.trim();
    const message = input.message.trim();
    return this.db.transaction(async (manager) => {
      // Retain one receipt and one audience snapshot for retries of this send.
      const lock = JSON.stringify([
        'company-broadcast',
        companyId,
        input.requestId,
      ]);
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [lock],
      );
      const [existing] = await manager.query<
        (BroadcastRecord & { senderId: number })[]
      >(
        `SELECT request_id AS "requestId", title, message, sender_company_user_id AS "senderId",
           recipient_count AS "recipientCount", created_at AS "createdAt"
         FROM notification_broadcasts WHERE company_id = $1 AND request_id = $2`,
        [companyId, input.requestId],
      );
      if (existing) {
        if (
          existing.senderId !== membershipId ||
          existing.title !== title ||
          existing.message !== message
        )
          throw new ConflictException(
            'This broadcast request ID has already been used.',
          );
        return {
          requestId: existing.requestId,
          recipientCount: existing.recipientCount,
          createdAt: existing.createdAt,
        };
      }
      const { enabledChannels } = await this.channels(companyId);
      if (!enabledChannels.length)
        throw new BadRequestException(
          'No notification channels are enabled for company broadcasts.',
        );
      const recipients = await this.recipients(manager, companyId);
      if (!recipients.length)
        throw new BadRequestException(
          'No active employees have an active account for this company.',
        );
      const [receipt] = await manager.query<
        Pick<BroadcastRecord, 'createdAt'>[]
      >(
        `INSERT INTO notification_broadcasts
           (company_id, request_id, sender_company_user_id, title, message, recipient_count)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING created_at AS "createdAt"`,
        [
          companyId,
          input.requestId,
          membershipId,
          title,
          message,
          recipients.length,
        ],
      );
      for (const { id, firstName, lastName } of recipients) {
        const fullName = [firstName, lastName].filter(Boolean).join(' ');
        const hasToken =
          message.includes('{{first_name}}') ||
          message.includes('{{full_name}}');
        const personalized = message
          .replaceAll('{{first_name}}', firstName ?? '')
          .replaceAll('{{full_name}}', fullName);
        await this.notifications.createAndPush(
          {
            company_id: companyId,
            sender_company_user_id: membershipId,
            receiver_company_user_id: id,
            type: broadcastType,
            category: NotificationCategoryEnum.GENERAL,
            title,
            message: hasToken
              ? personalized
              : `Hello ${firstName || 'colleague'},\n\n${personalized}`,
            related_module: broadcastModule,
            entity_type: 'COMPANY_BROADCAST',
            entity_id: input.requestId,
            dedupe_key: `company-broadcast:${input.requestId}`,
            channels: [...SUPPORTED_NOTIFICATION_CHANNELS],
          },
          manager,
        );
      }
      return {
        requestId: input.requestId,
        recipientCount: recipients.length,
        createdAt: receipt.createdAt,
      };
    });
  }
}
