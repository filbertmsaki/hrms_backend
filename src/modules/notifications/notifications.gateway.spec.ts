import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';
import { Repository } from 'typeorm';
import { AuthSessionsService } from '../auth/auth-sessions.service';
import { TokenBlacklistService } from '../auth/token-blacklist.service';
import { CompanyUser } from '../companies/entities/company-user.entity';
import { User } from '../users/entities/user.entity';
import { NotificationsGateway } from './notifications.gateway';

describe('NotificationsGateway', () => {
  const createGateway = (
    config: Record<string, string | undefined>,
    session = {
      findActiveSession: jest.fn().mockResolvedValue({ company_id: 10 }),
    },
  ) => {
    const configService = {
      get: jest.fn((key: string) => config[key]),
    } as unknown as ConfigService;

    return new NotificationsGateway(
      {
        verify: jest.fn().mockReturnValue({
          type: 'access',
          scope: 'company',
          sub: 1,
          membershipId: 11,
          companyId: 10,
          sessionId: 'session',
          tokenVersion: 0,
          exp: Math.floor(Date.now() / 1000) + 300,
        }),
      } as unknown as JwtService,
      configService,
      {
        findOne: jest.fn().mockResolvedValue({
          id: 11,
          company_id: 10,
          company: { metadata: null },
          user: { status: 'active' },
        }),
      } as unknown as Repository<CompanyUser>,
      {
        isBlacklisted: jest.fn().mockResolvedValue(false),
      } as unknown as TokenBlacklistService,
      {
        findOneBy: jest.fn().mockResolvedValue({ status: 'active' }),
      } as unknown as Repository<User>,
      session as unknown as AuthSessionsService,
    );
  };

  const getRedisChannel = (gateway: NotificationsGateway): string =>
    (gateway as unknown as { redisChannel: string }).redisChannel;

  it.each([
    ['production', 'hrms:production:notifications:realtime'],
    ['uat', 'hrms:uat:notifications:realtime'],
  ])('uses an environment-specific channel for %s', (appEnv, expected) => {
    const gateway = createGateway({ APP_ENV: appEnv });

    expect(getRedisChannel(gateway)).toBe(expected);
  });

  it.each([
    { label: 'revoked', current: null },
    {
      label: 'switched away and back',
      current: { company_id: 10, company_context_version: 1 },
    },
  ])(
    'stops company inbox delivery when the socket session has $label',
    async ({ current }) => {
      const session = {
        findActiveSession: jest.fn().mockResolvedValue({ company_id: 10 }),
      };
      const gateway = createGateway({ APP_ENV: 'uat' }, session);
      const emit = jest.fn();
      const disconnect = jest.fn();
      const socket = {
        id: 'socket',
        handshake: { auth: { token: 'token' } },
        data: {},
        emit,
        disconnect,
        join: jest.fn(),
      };
      const inRoom = jest.fn().mockReturnValue({
        fetchSockets: jest.fn().mockResolvedValue([socket]),
      });
      Object.assign(gateway, { server: { local: { in: inRoom } } });
      await gateway.handleConnection(socket as unknown as Socket);
      await gateway.onActionInboxChanged({ companyId: 10 });
      expect(inRoom).toHaveBeenCalledWith('company:10');
      expect(emit).toHaveBeenCalledWith('action-inbox:changed', {});
      inRoom.mockClear();
      await gateway.onActionInboxChanged({ companyId: 0 });
      expect(inRoom).not.toHaveBeenCalled();
      emit.mockClear();
      session.findActiveSession.mockResolvedValue(current);
      await gateway.onActionInboxChanged({ companyId: 10 });
      expect(disconnect).toHaveBeenCalledWith(true);
      expect(emit).not.toHaveBeenCalled();
    },
  );

  it('uses the configured notification channel when provided', () => {
    const gateway = createGateway({
      APP_ENV: 'uat',
      REDIS_NOTIFICATION_CHANNEL: 'custom:notifications',
    });

    expect(getRedisChannel(gateway)).toBe('custom:notifications');
  });
});
