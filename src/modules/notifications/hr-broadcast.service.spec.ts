import { BadRequestException } from '@nestjs/common';
import { HrBroadcastService } from './hr-broadcast.service';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import { NotificationTypeEnum } from './enums/notification-type.enum';

describe('HrBroadcastService', () => {
  const actor = { companyId: 10, companyMembershipId: 30 } as never;
  const query = {
    innerJoin: jest.fn(),
    where: jest.fn(),
    andWhere: jest.fn(),
    select: jest.fn(),
    addSelect: jest.fn(),
    orderBy: jest.fn(),
    addOrderBy: jest.fn(),
    limit: jest.fn(),
    getRawMany: jest.fn(),
  };
  for (const method of [
    'innerJoin',
    'where',
    'andWhere',
    'select',
    'addSelect',
    'orderBy',
    'addOrderBy',
    'limit',
  ] as const) {
    query[method].mockReturnValue(query);
  }
  const employees = { createQueryBuilder: jest.fn().mockReturnValue(query) };
  const preferences = { find: jest.fn() };
  const access = { getAccessibleEmployeeIds: jest.fn() };
  const notifications = { createAndPush: jest.fn() };
  const service = new HrBroadcastService(
    employees as never,
    preferences as never,
    access as never,
    notifications as never,
  );
  const dto = {
    requestId: '28f6ad8a-808b-4c8b-847d-526cf4117171',
    employeeIds: [1, 2],
    title: 'Document requirement',
    message: 'Please provide your updated document.',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    access.getAccessibleEmployeeIds.mockResolvedValue(null);
    query.getRawMany.mockResolvedValue([
      {
        id: 1,
        company_user_id: 101,
        first_name: 'Amina',
        last_name: 'Test',
        employee_no: 'E1',
      },
      {
        id: 2,
        company_user_id: 102,
        first_name: 'Baraka',
        last_name: 'Test',
        employee_no: 'E2',
      },
    ]);
    preferences.find.mockResolvedValue([]);
    notifications.createAndPush.mockResolvedValue({ id: 41 });
  });

  it('personalizes one message per recipient and uses the existing notification service', async () => {
    const result = await service.send(actor, dto);
    expect(result).toMatchObject({
      selected: 2,
      accepted: 2,
      skipped: 0,
      failed: 0,
    });
    expect(notifications.createAndPush).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        receiver_company_user_id: 101,
        message: 'Hello Amina,\n\nPlease provide your updated document.',
        dedupe_key: `hr:broadcast:${dto.requestId}:101`,
        channels: [NotificationChannelEnum.IN_APP],
      }),
    );
    expect(notifications.createAndPush).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        receiver_company_user_id: 102,
        message: 'Hello Baraka,\n\nPlease provide your updated document.',
      }),
    );
  });

  it('uses each employee enabled general channel and respects disabled preferences', async () => {
    preferences.find.mockResolvedValue([
      {
        companyMembershipId: 101,
        notificationType: NotificationTypeEnum.GENERAL,
        channel: NotificationChannelEnum.EMAIL,
        isEnabled: true,
      },
      {
        companyMembershipId: 102,
        notificationType: NotificationTypeEnum.GENERAL,
        channel: NotificationChannelEnum.IN_APP,
        isEnabled: false,
      },
    ]);
    const result = await service.send(actor, dto);
    expect(result).toMatchObject({ accepted: 1, skipped: 1 });
    expect(notifications.createAndPush).toHaveBeenCalledTimes(1);
    expect(notifications.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({ channels: [NotificationChannelEnum.EMAIL] }),
    );
  });

  it('rejects the whole request when any employee is out of scope', async () => {
    query.getRawMany.mockResolvedValueOnce([
      {
        id: 1,
        company_user_id: 101,
        first_name: 'Amina',
        last_name: 'Test',
        employee_no: 'E1',
      },
    ]);
    await expect(service.send(actor, dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(notifications.createAndPush).not.toHaveBeenCalled();
  });
});
