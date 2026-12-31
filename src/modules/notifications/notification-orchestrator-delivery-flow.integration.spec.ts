import { EntityManager, FindOperator, Repository } from 'typeorm';
import { CompanyUser } from '../companies/entities/company-user.entity';
import { AppNotification } from './entities/app-notification.entity';
import { NotificationDelivery } from './entities/notification-delivery.entity';
import { NotificationOutboxEvent } from './entities/notification-outbox-event.entity';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import { NotificationDeliveryStatusEnum } from './enums/notification-delivery-status.enum';
import { NotificationTypeEnum } from './enums/notification-type.enum';
import { NotificationDeliveryDispatcherService } from './notification-delivery-dispatcher.service';
import { NotificationOrchestratorService } from './notification-orchestrator.service';

const receiver = {
  id: 8,
  company_id: 4,
  status: 'active',
  user: {
    email: 'staff@example.test',
    phone: '+255712345678',
    status: 'active',
    is_email_verified: true,
  },
};
const base = {
  company_id: receiver.company_id,
  receiver_company_user_id: receiver.id,
  title: 'A pending activity',
  message: 'Open HRMS for details.',
};

function fixture(canSend = true, companyStatus = 'active') {
  const notifications = new Map<number, AppNotification>();
  const deliveries = new Map<number, NotificationDelivery>();
  const outbox = new Map<number, NotificationOutboxEvent>();

  function save<T extends { id: number }>(rows: Map<number, T>, row: T) {
    const saved = { ...row, id: row.id ?? rows.size + 1 };
    rows.set(saved.id, saved);
    return saved;
  }
  const packet = (id: number) => ({
    ...notifications.get(id)!,
    company: { id: receiver.company_id, status: companyStatus },
    receiver_company_user: receiver,
  });
  const notificationRepository = {
    findOne: jest.fn(
      async ({ where }: { where: Partial<AppNotification> }) =>
        [...notifications.values()].find((row) =>
          Object.entries(where).every(
            ([key, value]) => row[key as keyof AppNotification] === value,
          ),
        ) ?? null,
    ),
    create: (input: AppNotification) => input,
    save: async (row: AppNotification) => save(notifications, row),
    findOneOrFail: async ({ where }: { where: { id: number } }) =>
      packet(where.id),
    update: async (id: number, data: Partial<AppNotification>) =>
      Object.assign(notifications.get(id)!, data),
    createQueryBuilder: () => {
      const builder = {
        where: jest.fn(),
        andWhere: jest.fn(),
        getCount: async () => 1,
      };
      builder.where.mockReturnValue(builder);
      builder.andWhere.mockReturnValue(builder);
      return builder;
    },
    manager: {
      transaction: <T>(callback: (manager: EntityManager) => Promise<T>) =>
        callback({
          query: jest.fn(),
          getRepository: (entity: unknown) => repos.get(entity),
        } as unknown as EntityManager),
    },
  };
  const companyUsers = { findOne: jest.fn().mockResolvedValue(receiver) };
  const deliveryRepository = {
    create: (row: NotificationDelivery) => ({ attemptCount: 0, ...row }),
    save: async (row: NotificationDelivery) => save(deliveries, row),
    findOne: async ({ where }: { where: { id: number } }) => {
      const row = deliveries.get(where.id);
      return row ? { ...row, notification: packet(row.notificationId) } : null;
    },
    find: async ({
      where,
    }: {
      where: { notificationId?: number; status?: FindOperator<unknown> };
    }) =>
      [...deliveries.values()].filter(
        (row) =>
          row.notificationId === where.notificationId &&
          (!where.status ||
            (where.status.value as unknown[]).includes(row.status)),
      ),
  };
  const outboxRepository = {
    create: (row: NotificationOutboxEvent) => ({
      ...row,
      status: 'PENDING',
      attemptCount: 0,
    }),
    save: async (row: NotificationOutboxEvent) => save(outbox, row),
    findOneBy: async ({ id }: { id: number }) => outbox.get(id),
    update: async (id: number, data: Partial<NotificationOutboxEvent>) =>
      Object.assign(outbox.get(id)!, data),
  };
  const repos = new Map<unknown, unknown>([
    [AppNotification, notificationRepository],
    [CompanyUser, companyUsers],
    [NotificationDelivery, deliveryRepository],
    [NotificationOutboxEvent, outboxRepository],
  ]);
  const preferences = {
    filterEnabledChannels: async (
      _id: number,
      _type: string,
      channels: string[],
    ) => channels,
  };
  const channelPolicy = {
    resolveEnabledChannels: async ({ channels }: { channels: string[] }) => ({
      enabledChannels: channels,
      disabledChannels: [],
    }),
    resolveDeliveryCode: () => null,
    evaluateChannel: async () => ({ enabled: true }),
  };
  const gateway = { emitToCompanyUser: jest.fn(), emitUnreadCount: jest.fn() };
  const locked = new Set<string>();
  const locks = {
    runWithLock: async (key: string, callback: () => Promise<void>) => {
      if (locked.has(key)) return { acquired: false };
      locked.add(key);
      try {
        return { acquired: true, result: await callback() };
      } finally {
        locked.delete(key);
      }
    },
  };
  const mail = {
    sendGenericNotificationEmail: jest
      .fn()
      .mockResolvedValue({ messageId: 'mail-1' }),
  };
  const sms = {
    sendGenericNotificationSms: jest
      .fn()
      .mockResolvedValue({ reference: 'sms-1', providerCode: '200' }),
  };
  const push = { sendToNotification: jest.fn() };
  const eligibility = { isCurrent: jest.fn().mockResolvedValue(canSend) };
  const evidence = { start: jest.fn(), finish: jest.fn() };
  const queue = { enqueueOutboxEvent: jest.fn().mockResolvedValue(undefined) };
  const orchestrator = new NotificationOrchestratorService(
    notificationRepository as unknown as Repository<AppNotification>,
    companyUsers as unknown as Repository<CompanyUser>,
    deliveryRepository as unknown as Repository<NotificationDelivery>,
    outboxRepository as unknown as Repository<NotificationOutboxEvent>,
    gateway as never,
    preferences as never,
    channelPolicy as never,
    queue as never,
    {} as never,
  );
  const dispatcher = new NotificationDeliveryDispatcherService(
    outboxRepository as unknown as Repository<NotificationOutboxEvent>,
    deliveryRepository as unknown as Repository<NotificationDelivery>,
    notificationRepository as unknown as Repository<AppNotification>,
    locks as never,
    mail as never,
    sms as never,
    gateway as never,
    channelPolicy as never,
    push as never,
    push as never,
    preferences as never,
    eligibility as never,
    evidence as never,
    {} as never,
  );
  return {
    orchestrator,
    dispatcher,
    notifications,
    deliveries,
    outbox,
    mail,
    sms,
    gateway,
    eligibility,
    evidence,
  };
}

describe('Notification workflow and provider submission', () => {
  it('dispatches a company broadcast through email, SMS, and the app inbox', async () => {
    const system = fixture();
    const notice = await system.orchestrator.create({
      ...base,
      type: NotificationTypeEnum.COMPANY_BROADCAST,
      channels: [
        NotificationChannelEnum.IN_APP,
        NotificationChannelEnum.EMAIL,
        NotificationChannelEnum.SMS,
      ],
    });
    expect(system.notifications.get(notice!.id)?.in_app_visible).toBe(true);
    await system.dispatcher.processOutboxEvent(1);
    expect(system.mail.sendGenericNotificationEmail).toHaveBeenCalledTimes(1);
    expect(system.sms.sendGenericNotificationSms).toHaveBeenCalledTimes(1);
    expect(system.gateway.emitToCompanyUser).toHaveBeenCalled();
    expect(system.outbox.get(1)?.status).toBe('PROCESSED');
  });

  it.each([NotificationChannelEnum.EMAIL, NotificationChannelEnum.SMS])(
    'records %s as accepted and claims only once',
    async (channel) => {
      const system = fixture();
      const notice = await system.orchestrator.create({
        ...base,
        channels: [channel],
      });
      expect(notice?.id).toBe(1);
      expect(system.notifications.get(1)?.in_app_visible).toBe(false);
      expect(system.deliveries.get(1)?.status).toBe(
        NotificationDeliveryStatusEnum.PENDING,
      );

      await Promise.all([
        system.dispatcher.processOutboxEvent(1),
        system.dispatcher.processOutboxEvent(1),
      ]);
      await system.dispatcher.processOutboxEvent(1);

      const expectedProvider =
        channel === NotificationChannelEnum.EMAIL
          ? system.mail.sendGenericNotificationEmail
          : system.sms.sendGenericNotificationSms;
      expect(expectedProvider).toHaveBeenCalledTimes(1);
      expect(system.outbox.get(1)?.status).toBe('PROCESSED');
      expect(system.deliveries.get(1)).toMatchObject({
        status: NotificationDeliveryStatusEnum.ACCEPTED,
        acceptedAt: expect.any(Date),
      });
      expect(system.deliveries.get(1)?.deliveredAt).toBeNull();
      expect(system.evidence.start).toHaveBeenCalledTimes(1);
    },
  );

  it('deduplicates a replay after the recipient archives the item', async () => {
    const system = fixture();
    const input = { ...base, dedupe_key: 'source:14:stage:1' };
    const notice = await system.orchestrator.create(input);
    system.notifications.get(notice!.id)!.archived_at = new Date();
    expect((await system.orchestrator.create(input))?.id).toBe(notice!.id);
    expect(system.outbox.size).toBe(1);
  });

  it('cancels delivery when a source no longer permits it', async () => {
    const system = fixture(false);
    await system.orchestrator.create({
      ...base,
      channels: [NotificationChannelEnum.EMAIL],
    });
    await system.dispatcher.processOutboxEvent(1);
    expect(system.eligibility.isCurrent).toHaveBeenCalled();
    expect(system.mail.sendGenericNotificationEmail).not.toHaveBeenCalled();
    expect(system.deliveries.get(1)?.status).toBe(
      NotificationDeliveryStatusEnum.CANCELLED,
    );
  });

  it('cancels queued mail for a suspended company before contacting a provider', async () => {
    const system = fixture(true, 'suspended');
    await system.orchestrator.create({
      ...base,
      channels: [NotificationChannelEnum.EMAIL],
    });
    await system.dispatcher.processOutboxEvent(1);
    expect(system.mail.sendGenericNotificationEmail).not.toHaveBeenCalled();
    expect(system.deliveries.get(1)?.status).toBe(
      NotificationDeliveryStatusEnum.CANCELLED,
    );
  });

  it('keeps interrupted provider submissions in unknown state without resending', async () => {
    const system = fixture();
    await system.orchestrator.create({
      ...base,
      channels: [NotificationChannelEnum.EMAIL],
    });
    Object.assign(system.outbox.get(1)!, { status: 'PROCESSING' });
    Object.assign(system.deliveries.get(1)!, {
      status: NotificationDeliveryStatusEnum.SENDING,
      attemptCount: 1,
    });
    await system.dispatcher.processOutboxEvent(1);
    expect(system.mail.sendGenericNotificationEmail).not.toHaveBeenCalled();
    expect(system.deliveries.get(1)?.status).toBe(
      NotificationDeliveryStatusEnum.UNKNOWN,
    );
  });

  it('publishes a visible notification only through its in-app delivery', async () => {
    const system = fixture();
    await system.orchestrator.create({ ...base, managed_occurrence_id: 7 });
    expect(system.notifications.get(1)?.in_app_visible).toBe(false);
    await system.dispatcher.processOutboxEvent(1);
    expect(system.notifications.get(1)?.in_app_visible).toBe(true);
    expect(system.gateway.emitToCompanyUser).toHaveBeenCalledTimes(1);
    expect(system.deliveries.get(1)?.status).toBe(
      NotificationDeliveryStatusEnum.DELIVERED,
    );
  });
});
