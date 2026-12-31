import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { JwtStrategy } from './jwt.strategy';
import { UsersService } from '../../users/users.service';
import { CompaniesService } from '../../companies/companies.service';
import { TokenBlacklistService } from '../token-blacklist.service';
import { AuthSessionsService } from '../auth-sessions.service';
import { TwoFactorPolicyService } from '../../security/two-factor-policy.service';

describe('JwtStrategy temporary password enforcement', () => {
  const payload = {
    type: 'access',
    sub: 19,
    email: 'employee@example.com',
    sessionId: 'session-1',
    scope: 'company' as const,
    userType: 'COMPANY_USER' as const,
    companyId: 12,
    tokenVersion: 0,
    iat: Math.floor(Date.now() / 1000),
  };
  let mustSetPassword: boolean;
  let strategy: JwtStrategy;

  const request = (method: string, url: string) =>
    ({
      method,
      originalUrl: url,
      url,
      headers: { authorization: 'Bearer access-token' },
    }) as unknown as Request;

  beforeEach(() => {
    mustSetPassword = true;
    strategy = new JwtStrategy(
      {
        get: jest.fn((key: string) =>
          key === 'APP_GLOBAL_PREFIX' ? 'api' : undefined,
        ),
        getOrThrow: jest.fn(() => 'secret'),
      } as unknown as ConfigService,
      {
        isBlacklisted: jest.fn().mockResolvedValue(false),
      } as unknown as TokenBlacklistService,
      {
        getMembershipContext: jest.fn().mockResolvedValue({
          companyId: 12,
          companyName: 'Acme HR',
          companySlug: 'acme-hr',
          membershipId: 54,
          modules: {},
          employeeId: 91,
          employeeNo: '00091',
          roles: ['EMPLOYEE'],
          systemRoles: [],
          permissions: ['data_scope:self'],
          grants: [],
        }),
      } as unknown as CompaniesService,
      {
        findById: jest.fn(() =>
          Promise.resolve({
            id: 19,
            email: 'employee@example.com',
            status: 'active',
            user_type: 'COMPANY_USER',
            auth_token_version: 0,
            auth_token_invalid_before: null,
            must_set_password: mustSetPassword,
            force_two_factor: false,
          }),
        ),
        hasPendingImportedPasswordChange: jest.fn().mockResolvedValue(false),
      } as unknown as UsersService,
      {
        findActiveSession: jest
          .fn()
          .mockResolvedValue({ scope: 'company', company_id: 12 }),
        wasSessionReplaced: jest.fn().mockResolvedValue(false),
      } as unknown as AuthSessionsService,
      {
        isRecommended: jest.fn().mockReturnValue(false),
      } as unknown as TwoFactorPolicyService,
    );
  });

  it.each([
    ['GET', '/api/employees'],
    ['GET', '/api/employees/me'],
    ['GET', '/api/leave/requests'],
    ['POST', '/api/users/me/avatar'],
    ['PATCH', '/api/users/me'],
    // Suffix look-alikes must not pass for the allowed routes.
    ['GET', '/api/employees/users/me'],
    ['POST', '/api/hr/x/auth/logout'],
    ['GET', '/users/me'],
  ])(
    'blocks %s %s until the temporary password is changed',
    async (method, url) => {
      await expect(
        strategy.validate(request(method, url), payload),
      ).rejects.toThrow(
        new UnauthorizedException(
          'You must change your temporary password before continuing.',
        ),
      );
    },
  );

  it.each([
    ['POST', '/api/users/me/change-password'],
    ['POST', '/api/auth/logout'],
    ['POST', '/api/auth/refresh'],
    ['GET', '/api/users/me'],
    ['GET', '/api/users/me/'],
    ['GET', '/api/auth/session?fresh=1'],
    ['GET', '/api/auth/session-policy'],
    ['POST', '/api/auth/sessions/activity'],
  ])(
    'allows %s %s so the employee can set a password or sign out',
    async (method, url) => {
      const user = await strategy.validate(request(method, url), payload);
      expect(user.requiresPasswordChange).toBe(true);
    },
  );

  it('allows every route once the password has been changed', async () => {
    mustSetPassword = false;
    const user = await strategy.validate(
      request('GET', '/api/employees'),
      payload,
    );
    expect(user.requiresPasswordChange).toBe(false);
  });
});
