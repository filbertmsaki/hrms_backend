import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DataSource } from 'typeorm';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { NotificationDeliveryStatusEnum } from './enums/notification-delivery-status.enum';

type ReceiptProvider = 'email' | 'sms';

export type NotificationProviderReceipt = {
  companyId: number;
  eventId: string;
  reference: string;
  status: 'DELIVERED' | 'PERMANENT_FAILURE';
};

export function notificationReceiptPayload(
  provider: ReceiptProvider,
  timestamp: string,
  receipt: NotificationProviderReceipt,
) {
  return JSON.stringify([
    provider,
    timestamp,
    receipt.companyId,
    receipt.eventId,
    receipt.reference,
    receipt.status,
  ]);
}

@Injectable()
export class NotificationDeliveryEvidenceService {
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly config: ConfigService,
  ) {}

  async start(delivery: NotificationDelivery): Promise<void> {
    await this.database.query(
      `
      INSERT INTO notification_delivery_attempts
        (delivery_id, attempt_number, started_at, status)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING
    `,
      [
        delivery.id,
        delivery.attemptCount,
        delivery.lastAttemptAt,
        delivery.status,
      ],
    );
  }

  async finish(delivery: NotificationDelivery): Promise<void> {
    if (!delivery.attemptCount) return;
    await this.database.query(
      `
      UPDATE notification_delivery_attempts
      SET finished_at = now(), status = $3, outcome = $4
      WHERE delivery_id = $1 AND attempt_number = $2 AND finished_at IS NULL
    `,
      [
        delivery.id,
        delivery.attemptCount,
        delivery.status,
        delivery.lastError?.slice(0, 300) ?? null,
      ],
    );
  }

  async acceptReceipt(
    provider: string,
    timestamp: string | undefined,
    signature: string | undefined,
    receipt: NotificationProviderReceipt,
  ) {
    if (provider !== 'email' && provider !== 'sms')
      throw new UnauthorizedException();
    const secret = this.config.get<string>(
      'NOTIFICATION_' + provider.toUpperCase() + '_RECEIPT_SECRET',
    );
    if (
      !secret ||
      secret.length < 32 ||
      !timestamp ||
      !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300 ||
      !signature ||
      !/^[a-fA-F0-9]{64}$/.test(signature)
    ) {
      throw new UnauthorizedException();
    }
    const expected = createHmac('sha256', secret)
      .update(notificationReceiptPayload(provider, timestamp, receipt))
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex')))
      throw new UnauthorizedException();

    return this.database.transaction(async (manager) => {
      const rows = await manager.query<
        {
          id: number;
          status: NotificationDeliveryStatusEnum;
          notification_id: number;
          channel: string;
        }[]
      >(
        `
        SELECT d.id, d.status, d.notification_id, d.channel
        FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
        WHERE n.company_id = $1 AND d.channel = $2 AND d.provider_message_id = $3
        ORDER BY d.id LIMIT 2 FOR UPDATE OF d
      `,
        [receipt.companyId, provider.toUpperCase(), receipt.reference],
      );
      if (rows.length !== 1)
        throw new ConflictException(
          'No unique accepted delivery matches this receipt',
        );
      const [delivery] = rows;
      const [inserted] = await manager.query<{ event_id: string }[]>(
        `
        INSERT INTO notification_provider_receipts (provider, company_id, event_id, delivery_id, status)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING event_id
      `,
        [
          provider,
          receipt.companyId,
          receipt.eventId,
          delivery.id,
          receipt.status,
        ],
      );
      if (
        !inserted ||
        delivery.status === NotificationDeliveryStatusEnum.DELIVERED
      )
        return { recorded: true };
      if (
        ![
          NotificationDeliveryStatusEnum.ACCEPTED,
          NotificationDeliveryStatusEnum.UNKNOWN,
          NotificationDeliveryStatusEnum.PERMANENT_FAILURE,
        ].includes(delivery.status)
      ) {
        throw new ConflictException(
          'Delivery is not awaiting provider confirmation',
        );
      }
      await manager.query(
        `
        UPDATE notification_deliveries
        SET status = $2::varchar, delivered_at = CASE WHEN $2::varchar = 'DELIVERED' THEN now() ELSE NULL END,
          last_error = CASE WHEN $2::varchar = 'PERMANENT_FAILURE' THEN 'Provider confirmed delivery failure' ELSE NULL END,
          next_retry_at = NULL, updated_at = now()
        WHERE id = $1
      `,
        [delivery.id, receipt.status],
      );
      await manager.query(
        'UPDATE notifications SET delivery_status = $2 WHERE id = $1 AND delivery_channel = $3',
        [delivery.notification_id, receipt.status, delivery.channel],
      );
      return { recorded: true };
    });
  }
}
