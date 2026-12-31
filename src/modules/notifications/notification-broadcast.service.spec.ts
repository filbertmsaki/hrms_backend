import { ForbiddenException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import type { NotificationChannelManagementService } from './notification-channel-management.service';
import {
  BROADCAST_PERMISSION,
  NotificationBroadcastService,
} from './notification-broadcast.service';
import type { NotificationsService } from './notifications.service';

const input = {
  requestId: '93005088-c7e9-4279-879b-cea011e9b817',
  title: 'Office hours',
  message: 'The office will open at 9 a.m. on Monday.',
};
const actor: AuthenticatedUser = {
  id: 10,
  email: 'broadcaster@example.test',
  scope: 'company',
  userType: 'COMPANY_USER',
  companyId: 4,
  companyMembershipId: 11,
  roles: [],
  permissions: [BROADCAST_PERMISSION],
  grants: [
    {
      role: null,
      permissions: [BROADCAST_PERMISSION],
      scopes: ['company'],
      branchIds: null,
      departmentIds: null,
    },
  ],
};

function fixture() {
  const createdAt = new Date('2026-12-30T10:00:00Z');
  const query = jest
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      { id: 21, firstName: 'Amina', lastName: 'Test' },
      { id: 27, firstName: 'Baraka', lastName: 'Test' },
    ])
    .mockResolvedValueOnce([{ createdAt }]);
  const manager = { query };
  const db = {
    manager,
    transaction: (callback: (value: EntityManager) => unknown) =>
      callback(manager as unknown as EntityManager),
  };
  const createAndPush = jest.fn();
  const resolveEnabledChannels = jest.fn().mockResolvedValue({
    enabledChannels: [
      NotificationChannelEnum.EMAIL,
      NotificationChannelEnum.IN_APP,
    ],
    disabledChannels: [],
  });
  const service = new NotificationBroadcastService(
    db as unknown as DataSource,
    { createAndPush } as unknown as NotificationsService,
    {
      resolveEnabledChannels,
    } as unknown as NotificationChannelManagementService,
  );
  return {
    query,
    manager,
    createAndPush,
    resolveEnabledChannels,
    service,
    createdAt,
  };
}

describe('company broadcasts', () => {
  it('allows a company-scoped HR send grant to broadcast to all employees', async () => {
    const { service } = fixture();
    const hrActor = {
      ...actor,
      permissions: ['notifications:send'],
      grants: [{ ...actor.grants![0], permissions: ['notifications:send'] }],
    };
    await expect(service.queue(hrActor, input)).resolves.toMatchObject({
      recipientCount: 2,
    });
  });
  it('queues the same notice once per active employee account and applies normal channel policy', async () => {
    const { service, query, createAndPush, manager, createdAt } = fixture();
    await expect(service.queue(actor, input)).resolves.toEqual({
      requestId: input.requestId,
      recipientCount: 2,
      createdAt,
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("employee.employment_status = 'active'"),
      [4],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("account.status = 'active'"),
      [4],
    );
    expect(createAndPush).toHaveBeenCalledTimes(2);
    for (const id of [21, 27]) {
      expect(createAndPush).toHaveBeenCalledWith(
        expect.objectContaining({
          company_id: 4,
          sender_company_user_id: 11,
          receiver_company_user_id: id,
          type: 'COMPANY_BROADCAST',
          channels: ['IN_APP', 'EMAIL', 'SMS', 'PUSH'],
          title: input.title,
          message: expect.stringContaining(input.message),
        }),
        manager,
      );
    }
  });

  it('rejects a grant narrowed to a branch even if a different permission has company scope', async () => {
    const { service, query } = fixture();
    await expect(
      service.queue(
        {
          ...actor,
          grants: [
            { ...actor.grants![0], scopes: ['branch'], branchIds: [3] },
            { ...actor.grants![0], permissions: ['notifications:read'] },
          ],
        },
        input,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });

  it('returns the original receipt on retry and rejects reuse with different content', async () => {
    const { service, query, createAndPush, createdAt } = fixture();
    const existing = { ...input, recipientCount: 2, createdAt, senderId: 11 };
    query
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([existing])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([existing]);
    await expect(service.queue(actor, input)).resolves.toEqual({
      requestId: input.requestId,
      recipientCount: 2,
      createdAt,
    });
    await expect(
      service.queue(actor, { ...input, title: 'Changed' }),
    ).rejects.toThrow('already been used');
    expect(createAndPush).not.toHaveBeenCalled();
  });

  it('does not create a receipt when every channel is disabled', async () => {
    const { service, query, createAndPush, resolveEnabledChannels } = fixture();
    resolveEnabledChannels.mockResolvedValue({
      enabledChannels: [],
      disabledChannels: [],
    });
    await expect(service.queue(actor, input)).rejects.toThrow(
      'No notification channels',
    );
    expect(query).toHaveBeenCalledTimes(2);
    expect(createAndPush).not.toHaveBeenCalled();
  });
});
