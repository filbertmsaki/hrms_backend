import { NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { CompanyUser } from '../companies/entities/company-user.entity';
import { AppNotification } from './entities/app-notification.entity';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { NotificationMailLog } from './entities/notification-mail-log.entity';
import { NotificationOrchestratorService } from './notification-orchestrator.service';
import { NotificationQueueService } from './notification-queue.service';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationsService } from './notifications.service';
import { NotificationChannelEnum } from './enums/notification-channel.enum';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let notificationRepository: Partial<jest.Mocked<Repository<AppNotification>>>;
  let companyUserRepository: Partial<jest.Mocked<Repository<CompanyUser>>>;
  let deliveryRepository: Partial<
    jest.Mocked<Repository<NotificationDelivery>>
  >;
  let mailLogRepository: Partial<jest.Mocked<Repository<NotificationMailLog>>>;
  let gateway: jest.Mocked<Partial<NotificationsGateway>>;
  let orchestrator: { create: jest.Mock };
  let notificationQueueService: { enqueueMailMethod: jest.Mock };

  beforeEach(() => {
    notificationRepository = {
      findOne: jest.fn(),
      save: jest.fn(),
      create: jest.fn(),
      findOneOrFail: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      update: jest.fn(),
      createQueryBuilder: jest.fn(),
    };

    companyUserRepository = {
      findOne: jest.fn(),
    };
    deliveryRepository = {
      findOne: jest.fn(),
      createQueryBuilder: jest.fn(),
    };
    mailLogRepository = {
      findOne: jest.fn(),
      createQueryBuilder: jest.fn(),
    };

    gateway = {
      emitToCompanyUser: jest.fn(),
      emitUnreadCount: jest.fn(),
      emitNotificationUpdate: jest.fn(),
      emitNotificationBulkUpdate: jest.fn(),
    };

    orchestrator = {
      create: jest.fn(),
    };
    notificationQueueService = {
      enqueueMailMethod: jest.fn().mockResolvedValue(undefined),
    };

    service = new NotificationsService(
      notificationRepository as Repository<AppNotification>,
      companyUserRepository as Repository<CompanyUser>,
      deliveryRepository as Repository<NotificationDelivery>,
      mailLogRepository as Repository<NotificationMailLog>,
      gateway as NotificationsGateway,
      orchestrator as unknown as NotificationOrchestratorService,
      notificationQueueService as unknown as NotificationQueueService,
    );
  });

  it('delegates createAndPush to the notification orchestrator with a default IN_APP channel', async () => {
    orchestrator.create.mockResolvedValue({ id: 12 });

    const result = await service.createAndPush({
      company_id: 4,
      receiver_company_user_id: 8,
      title: 'Existing',
      message: 'Existing notification',
      dedupe_key: 'dup-key',
    });

    expect(orchestrator.create).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 4,
        receiver_company_user_id: 8,
        dedupe_key: 'dup-key',
        channels: ['IN_APP'],
      }),
    );
    expect(result).toEqual({ id: 12 });
  });

  it('preserves explicitly requested notification channels', async () => {
    orchestrator.create.mockResolvedValue({ id: 13 });

    await service.createAndPush({
      company_id: 4,
      receiver_company_user_id: 8,
      title: 'Onboarding task assigned',
      message: 'Prepare a laptop for the new employee.',
      channels: [
        NotificationChannelEnum.IN_APP,
        NotificationChannelEnum.EMAIL,
        NotificationChannelEnum.SMS,
      ],
    });

    expect(orchestrator.create).toHaveBeenCalledWith(
      expect.objectContaining({
        channels: ['IN_APP', 'EMAIL', 'SMS'],
      }),
    );
  });

  it('rejects markAsRead when the notification does not belong to the active tenant membership', async () => {
    notificationRepository.findOne!.mockResolvedValue(null);

    await expect(service.markAsRead(4, 8, 99)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('archives only a notification owned by the active tenant membership', async () => {
    const notification = {
      id: 42,
      company_id: 4,
      receiver_company_user_id: 8,
      status: 'READ',
    } as AppNotification;
    notificationRepository.findOne!.mockResolvedValue(notification);
    jest
      .spyOn(
        service as unknown as { emitUnreadCount: () => Promise<void> },
        'emitUnreadCount',
      )
      .mockResolvedValue(undefined);

    await expect(service.remove(4, 8, 42)).resolves.toEqual({
      id: 42,
      deleted: true,
    });

    expect(notificationRepository.findOne).toHaveBeenCalledWith({
      where: {
        id: 42,
        company_id: 4,
        receiver_company_user_id: 8,
        in_app_visible: true,
      },
    });
    expect(notificationRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42, archived_at: expect.any(Date) }),
    );
    expect(gateway.emitNotificationUpdate).toHaveBeenCalledWith(8, {
      id: 42,
      deleted: true,
    });
  });

  it('rejects archival outside the active tenant membership', async () => {
    notificationRepository.findOne!.mockResolvedValue(null);

    await expect(service.remove(4, 8, 99)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(notificationRepository.save).not.toHaveBeenCalled();
  });

  it('dismisses every notification owned by the active tenant membership', async () => {
    notificationRepository.update!.mockResolvedValue({
      affected: 3,
      raw: {},
    });
    jest
      .spyOn(
        service as unknown as { emitUnreadCount: () => Promise<void> },
        'emitUnreadCount',
      )
      .mockResolvedValue(undefined);

    await expect(service.removeAll(4, 8)).resolves.toEqual({
      deleted_count: 3,
    });

    expect(notificationRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 4,
        receiver_company_user_id: 8,
        in_app_visible: true,
      }),
      { archived_at: expect.any(Date) },
    );
    expect(gateway.emitNotificationBulkUpdate).toHaveBeenCalledWith(8, {
      action: 'dismiss_all',
      deleted_count: 3,
    });
  });
});
