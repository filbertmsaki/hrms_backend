import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
jest.mock('otplib', () => ({
  generateSecret: jest.fn(),
  generateURI: jest.fn(),
  verify: jest.fn(),
}));
jest.mock('qrcode', () => ({
  toDataURL: jest.fn(),
}));
import { AuthService } from './auth.service';
import { TokenBlacklistService } from './token-blacklist.service';
import { TwoFaService } from './2fa/2fa.service';
import { UsersService } from '../users/users.service';
import { MailService } from '../mail/mail.service';
import { CompaniesService } from '../companies/companies.service';
import { SecurityEventsService } from '../security/security-events.service';
import { TwoFactorPolicyService } from '../security/two-factor-policy.service';
import { SmsNotificationManagementService } from '../sms/sms-notification-management.service';
import { AuthSessionsService } from './auth-sessions.service';

describe('AuthService', () => {
  let service: AuthService;
  let usersService: {
    findById: jest.Mock;
    findByEmail: jest.Mock;
    updateVerificationToken: jest.Mock;
    updateLastLogin: jest.Mock;
    hasPendingImportedPasswordChange: jest.Mock;
  };
  let jwtService: {
    sign: jest.Mock;
    decode: jest.Mock;
    verify: jest.Mock;
  };
  let companiesService: {
    listUserCompanies: jest.Mock;
    setActiveMembership: jest.Mock;
    findActiveCompanyBySlug: jest.Mock;
  };
  let twoFaService: {
    getTwoFactorStatus: jest.Mock;
    verify2FALogin: jest.Mock;
  };
  let securityEventsService: { logBestEffort: jest.Mock };
  let twoFactorPolicyService: {
    isRequired: jest.Mock;
    isRecommended: jest.Mock;
  };
  let smsNotificationManagementService: {
    sendConfiguredNotification: jest.Mock;
  };
  let authSessionsService: {
    buildSessionDescriptor: jest.Mock;
    createSession: jest.Mock;
    touchSession: jest.Mock;
    listSessionsForUser: jest.Mock;
    revokeSession: jest.Mock;
    revokeAllSessionsForUser: jest.Mock;
    replaceActiveSession: jest.Mock;
    wasSessionReplaced: jest.Mock;
    findActiveSession: jest.Mock;
    getPolicy: jest.Mock;
  };
  let notificationQueueService: {
    enqueueMailMethod: jest.Mock;
    enqueueSmsConfiguredNotification: jest.Mock;
  };

  beforeEach(() => {
    usersService = {
      findById: jest.fn(),
      findByEmail: jest.fn(),
      updateVerificationToken: jest.fn(),
      updateLastLogin: jest.fn(),
      hasPendingImportedPasswordChange: jest.fn().mockResolvedValue(false),
    };
    jwtService = {
      sign: jest
        .fn()
        .mockReturnValueOnce('access-token')
        .mockReturnValueOnce('refresh-token')
        .mockReturnValue('temp-token'),
      decode: jest.fn().mockReturnValue({
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
      verify: jest.fn(),
    };
    companiesService = {
      listUserCompanies: jest.fn(),
      setActiveMembership: jest.fn(),
      findActiveCompanyBySlug: jest.fn(),
    };
    twoFaService = {
      getTwoFactorStatus: jest.fn(),
      verify2FALogin: jest.fn(),
    };
    securityEventsService = {
      logBestEffort: jest.fn(),
    };
    twoFactorPolicyService = {
      isRequired: jest.fn().mockReturnValue(false),
      isRecommended: jest.fn().mockReturnValue(false),
    };
    smsNotificationManagementService = {
      sendConfiguredNotification: jest.fn(),
    };
    authSessionsService = {
      buildSessionDescriptor: jest
        .fn()
        .mockReturnValue({ deviceName: 'Chrome on Windows', userAgent: null }),
      createSession: jest.fn(),
      touchSession: jest.fn(),
      listSessionsForUser: jest.fn().mockResolvedValue([]),
      revokeSession: jest.fn().mockResolvedValue(true),
      revokeAllSessionsForUser: jest.fn().mockResolvedValue(0),
      replaceActiveSession: jest.fn().mockResolvedValue({
        session: { id: 'session-1' },
        replacedCount: 0,
      }),
      wasSessionReplaced: jest.fn().mockResolvedValue(false),
      findActiveSession: jest.fn().mockResolvedValue({
        id: 'session-1',
      }),
      getPolicy: jest.fn().mockResolvedValue({
        access_seconds: 900,
        refresh_seconds: 604800,
        absolute_seconds: 604800,
        idle_seconds: 1800,
        max_sessions: 5,
      }),
    };
    notificationQueueService = {
      enqueueMailMethod: jest.fn().mockResolvedValue(undefined),
      enqueueSmsConfiguredNotification: jest.fn().mockResolvedValue(undefined),
    };

    service = new AuthService(
      usersService as unknown as UsersService,
      jwtService as unknown as JwtService,
      {
        get: jest.fn((key: string) => {
          switch (key) {
            case 'ENABLE_EMAIL_VERIFICATION':
              return true;
            case 'APP_FRONTEND_URL':
              return 'http://localhost:3000';
            case 'JWT_ACCESS_EXPIRATION':
              return '15m';
            case 'JWT_REFRESH_EXPIRATION':
              return '7d';
            case 'JWT_ISSUER':
              return 'hrms';
            case 'JWT_AUDIENCE':
              return 'hrms-client';
            default:
              return undefined;
          }
        }),
        getOrThrow: jest.fn(() => 'secret'),
      } as unknown as ConfigService,
      {
        addToBlacklist: jest.fn(),
        isBlacklisted: jest.fn().mockResolvedValue(false),
      } as unknown as TokenBlacklistService,
      {} as MailService,
      twoFaService as unknown as TwoFaService,
      companiesService as unknown as CompaniesService,
      securityEventsService as unknown as SecurityEventsService,
      twoFactorPolicyService as unknown as TwoFactorPolicyService,
      smsNotificationManagementService as unknown as SmsNotificationManagementService,
      notificationQueueService as never,
      authSessionsService as unknown as AuthSessionsService,
    );
  });

  it('publishes approved sign-in branding and keeps the target company through two-factor sign-in', async () => {
    const company = {
      id: 24,
      name: 'East office',
      metadata: {
        legal: { legal_name: 'East Services Limited', tin: 'PRIVATE-TIN' },
        sign_in_branding: {
          enabled: true,
          logo_url: '/uploads/companies/east.png',
        },
      },
    };
    companiesService.findActiveCompanyBySlug
      .mockResolvedValueOnce({ ...company, metadata: {} })
      .mockResolvedValue(company);
    await expect(service.signInBrand('east')).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.signInBrand('east')).resolves.toEqual({
      name: 'East office',
      legalName: 'East Services Limited',
      logoUrl: '/uploads/companies/east.png',
      supportEmail: null,
    });

    jest.spyOn(service, 'validateUser').mockResolvedValue({
      id: 9,
      email: 'staff@example.com',
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
    } as never);
    companiesService.listUserCompanies.mockResolvedValue([
      { companyId: 12, isDefault: true },
    ]);
    const credentials = {
      email: 'staff@example.com',
      password: 'fixture-password',
      company_slug: 'east',
    };
    await expect(service.login(credentials)).rejects.toMatchObject({
      status: 403,
    });
    expect(jwtService.sign).not.toHaveBeenCalled();

    companiesService.listUserCompanies.mockResolvedValue([
      { companyId: 12, isDefault: true },
      { companyId: 24 },
    ]);
    twoFaService.getTwoFactorStatus.mockResolvedValue({
      fullyConfigured: true,
    });
    await expect(service.login(credentials)).resolves.toMatchObject({
      requires2FA: true,
    });
    expect(jwtService.sign).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: 24, type: '2fa-temp' }),
      expect.any(Object),
    );
  });

  it('attributes branded password recovery only to a company the account can enter', async () => {
    usersService.findByEmail.mockResolvedValue({
      id: 9,
      email: 'staff@example.com',
      first_name: 'Amina',
      user_type: 'COMPANY_USER',
    });
    companiesService.findActiveCompanyBySlug.mockResolvedValue({
      id: 24,
      name: 'East office',
      metadata: { sign_in_branding: { enabled: true } },
    });
    companiesService.listUserCompanies.mockResolvedValue([
      { companyId: 12, isDefault: true },
    ]);
    const request = { email: 'staff@example.com', company_slug: 'east' };
    const reply = await service.forgotPassword(request);
    expect(notificationQueueService.enqueueMailMethod).not.toHaveBeenCalled();

    companiesService.listUserCompanies.mockResolvedValue([
      { companyId: 12, isDefault: true },
      { companyId: 24 },
    ]);
    await expect(service.forgotPassword(request)).resolves.toEqual(reply);
    expect(notificationQueueService.enqueueMailMethod).toHaveBeenCalledWith(
      'sendPasswordResetEmail',
      [
        'staff@example.com',
        'Amina',
        expect.stringMatching(/&company=east$/),
        24,
      ],
      { companyId: 24 },
    );
  });

  it('sends verification emails to the frontend verification page', async () => {
    usersService.findByEmail.mockResolvedValue({
      id: 9,
      email: 'staff@example.com',
      first_name: 'Amina',
      user_type: 'OWNER',
      is_email_verified: false,
    });

    await service.resendVerificationEmail('staff@example.com');

    expect(notificationQueueService.enqueueMailMethod).toHaveBeenCalledWith(
      'sendEmailVerification',
      [
        'staff@example.com',
        'Amina',
        expect.stringMatching(
          /^http:\/\/localhost:3000\/verify-email\?token=[^/]+$/,
        ),
      ],
      { companyId: null },
    );
  });

  it('returns a setup recommendation when 2FA was enabled by an administrator', async () => {
    jest.spyOn(service, 'validateUser').mockResolvedValue({
      id: 9,
      email: 'staff@example.com',
      first_name: 'Amina',
      last_name: 'Moshi',
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      is_two_factor_enabled: true,
      two_factor_setup_required: true,
    } as never);

    companiesService.listUserCompanies.mockResolvedValue([
      {
        companyId: 12,
        companyName: 'Acme HR',
        companySlug: 'acme-hr',
        membershipId: 44,
        employeeId: 81,
        employeeNo: 'EMP-0081',
        isDefault: true,
        modules: { roles: true, permissions: true },
        roles: ['COMPANY_ADMIN'],
        permissions: ['users:manage-2fa'],
      },
    ]);
    companiesService.setActiveMembership.mockResolvedValue({
      companyId: 12,
      companyName: 'Acme HR',
      companySlug: 'acme-hr',
      membershipId: 44,
      employeeId: 81,
      employeeNo: 'EMP-0081',
      isDefault: true,
      modules: { roles: true, permissions: true },
      roles: ['COMPANY_ADMIN'],
      permissions: ['users:manage-2fa'],
      status: 'active',
    });
    twoFaService.getTwoFactorStatus.mockResolvedValue({
      enabled: true,
      setupRequired: true,
      fullyConfigured: false,
    });

    const rawResult: unknown = await service.login(
      { email: 'staff@example.com', password: 'P@ssw0rd#2026' },
      { ipAddress: '197.250.10.22', userAgent: null, requestId: null },
    );
    const result = rawResult as {
      recommends2FA: boolean;
      message: string;
      access_token: string;
      refresh_token: string;
      user: {
        id: number;
        isTwoFactorEnabled: boolean;
        twoFactorSetupRequired: boolean;
      };
    };

    expect(usersService.updateLastLogin).toHaveBeenCalledWith(
      9,
      expect.any(Date),
      '197.250.10.22',
    );
    expect(result.recommends2FA).toBe(true);
    expect((result as { dashboard_type?: string }).dashboard_type).toBe(
      'employee',
    );
    expect(result.message).toBe(
      'Two-factor authentication setup is available for your account.',
    );
    expect(result.access_token).toBe('access-token');
    expect(result.refresh_token).toBe('refresh-token');
    expect(jwtService.sign).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'refresh', jti: expect.any(String) }),
      expect.any(Object),
    );
    expect(authSessionsService.createSession).toHaveBeenCalled();
    expect(authSessionsService.replaceActiveSession).not.toHaveBeenCalled();
    expect(result.user).toEqual({
      id: 9,
      email: 'staff@example.com',
      first_name: 'Amina',
      last_name: 'Moshi',
      user_type: 'COMPANY_USER',
      employee_id: 81,
      employee_no: 'EMP-0081',
      my_employee_url: '/employees/me',
      dashboard_type: 'employee',
      roles: ['COMPANY_ADMIN'],
      permissions: ['users:manage-2fa'],
      requiresPasswordChange: false,
      isTwoFactorEnabled: true,
      twoFactorSetupRequired: true,
    });
    await service.login(
      { email: 'staff@example.com', password: 'P@ssw0rd#2026' },
      { ipAddress: '197.250.10.22', userAgent: null, requestId: null },
    );
    const refreshIds = jwtService.sign.mock.calls
      .map(([payload]) => payload as { type?: string; jti?: string })
      .filter((payload) => payload.type === 'refresh')
      .map((payload) => payload.jti);
    expect(refreshIds).toHaveLength(2);
    expect(refreshIds[0]).not.toBe(refreshIds[1]);
  });

  it.each([
    ['imported employee', false, true],
    ['administrator-reset account', true, false],
  ])(
    'returns a password-change-required login response for an %s',
    async (_label, mustSetPassword, importedPending) => {
      jest.spyOn(service, 'validateUser').mockResolvedValue({
        id: 9,
        email: 'staff@example.com',
        first_name: 'Amina',
        last_name: 'Moshi',
        status: 'active',
        user_type: 'COMPANY_USER',
        is_email_verified: true,
        is_two_factor_enabled: false,
        two_factor_setup_required: false,
        must_set_password: mustSetPassword,
      } as never);

      companiesService.listUserCompanies.mockResolvedValue([
        {
          companyId: 12,
          companyName: 'Acme HR',
          companySlug: 'acme-hr',
          membershipId: 44,
          employeeId: 81,
          employeeNo: 'EMP-0081',
          isDefault: true,
          modules: { roles: true, permissions: true },
          roles: ['EMPLOYEE'],
          permissions: [],
        },
      ]);
      companiesService.setActiveMembership.mockResolvedValue({
        companyId: 12,
        companyName: 'Acme HR',
        companySlug: 'acme-hr',
        membershipId: 44,
        employeeId: 81,
        employeeNo: 'EMP-0081',
        isDefault: true,
        modules: { roles: true, permissions: true },
        roles: ['EMPLOYEE'],
        permissions: [],
        status: 'active',
      });
      twoFaService.getTwoFactorStatus.mockResolvedValue({
        enabled: false,
        setupRequired: false,
        fullyConfigured: false,
      });
      usersService.hasPendingImportedPasswordChange.mockResolvedValue(
        importedPending,
      );

      const rawResult: unknown = await service.login(
        { email: 'staff@example.com', password: 'ChangeMe@123' },
        { ipAddress: '197.250.10.22', userAgent: null, requestId: null },
      );
      const result = rawResult as {
        requiresPasswordChange: boolean;
        access_token: string;
        refresh_token: string;
        message: string;
        user: {
          requiresPasswordChange: boolean;
        };
      };

      expect(result.requiresPasswordChange).toBe(true);
      expect(result.message).toBe(
        'You must change your temporary password before continuing.',
      );
      expect(result.user.requiresPasswordChange).toBe(true);
      expect(result.access_token).toBe('access-token');
      expect(result.refresh_token).toBe('refresh-token');
    },
  );

  it('authenticates imported employees into the employee portal with their assigned self-service permissions', async () => {
    jest.spyOn(service, 'validateUser').mockResolvedValue({
      id: 19,
      email: 'employee@example.com',
      first_name: 'Grace',
      last_name: 'Mrema',
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      is_two_factor_enabled: false,
      two_factor_setup_required: false,
    } as never);

    companiesService.listUserCompanies.mockResolvedValue([
      {
        companyId: 12,
        companyName: 'Acme HR',
        companySlug: 'acme-hr',
        membershipId: 54,
        employeeId: 91,
        employeeNo: '00091',
        isDefault: true,
        modules: { roles: true, permissions: true },
        roles: ['EMPLOYEE'],
        permissions: [
          'data_scope:self',
          'leave_requests:create',
          'attendance_mobile_punches:create',
        ],
      },
    ]);
    companiesService.setActiveMembership.mockResolvedValue({
      companyId: 12,
      companyName: 'Acme HR',
      companySlug: 'acme-hr',
      membershipId: 54,
      employeeId: 91,
      employeeNo: '00091',
      isDefault: true,
      modules: { roles: true, permissions: true },
      roles: ['EMPLOYEE'],
      permissions: [
        'data_scope:self',
        'leave_requests:create',
        'attendance_mobile_punches:create',
      ],
      status: 'active',
    });
    twoFaService.getTwoFactorStatus.mockResolvedValue({
      enabled: false,
      setupRequired: false,
      fullyConfigured: false,
    });

    const rawResult: unknown = await service.login(
      { email: 'employee@example.com', password: 'ChangeMe@123' },
      { ipAddress: '197.250.10.22', userAgent: null, requestId: null },
    );
    const result = rawResult as {
      dashboard_type: string;
      user: {
        roles: string[];
        permissions: string[];
        dashboard_type: string;
      };
    };

    expect(result.dashboard_type).toBe('employee');
    expect(result.user.roles).toEqual(['EMPLOYEE']);
    expect(result.user.permissions).toEqual([
      'data_scope:self',
      'leave_requests:create',
      'attendance_mobile_punches:create',
    ]);
    expect(result.user.dashboard_type).toBe('employee');
  });

  describe('first sign-in of imported employees', () => {
    const companyContext = {
      companyId: 12,
      companyName: 'Acme HR',
      companySlug: 'acme-hr',
      membershipId: 54,
      employeeId: 91,
      employeeNo: '00091',
      isDefault: true,
      modules: { roles: true, permissions: true },
      roles: ['EMPLOYEE'],
      permissions: ['data_scope:self'],
    };
    const unverifiedUser = (overrides: Record<string, unknown>) =>
      ({
        id: 19,
        email: 'employee@example.com',
        first_name: 'Grace',
        last_name: 'Mrema',
        status: 'active',
        user_type: 'COMPANY_USER',
        is_email_verified: false,
        email_verification_exempt_reason: null,
        must_set_password: true,
        is_two_factor_enabled: false,
        two_factor_setup_required: false,
        ...overrides,
      }) as never;

    beforeEach(() => {
      companiesService.listUserCompanies.mockResolvedValue([companyContext]);
      companiesService.setActiveMembership.mockResolvedValue({
        ...companyContext,
        status: 'active',
      });
      twoFaService.getTwoFactorStatus.mockResolvedValue({
        enabled: false,
        setupRequired: false,
        fullyConfigured: false,
      });
    });

    it('signs an imported employee in with the temporary password and requires a new password, without email verification', async () => {
      jest.spyOn(service, 'validateUser').mockResolvedValue(
        unverifiedUser({
          email_verification_exempt_reason: 'EMPLOYEE_IMPORT',
        }),
      );

      const result = (await service.login(
        { email: 'employee@example.com', password: 'Tmp#Pass9word' },
        { ipAddress: '197.250.10.22', userAgent: null, requestId: null },
      )) as Record<string, unknown> & { user: Record<string, unknown> };

      expect(result.requiresEmailVerification).toBeUndefined();
      expect(result.access_token).toBe('access-token');
      expect(result.requiresPasswordChange).toBe(true);
      expect(result.user.requiresPasswordChange).toBe(true);
      expect(result.message).toBe(
        'You must change your temporary password before continuing.',
      );
    });

    it('still requires email verification for an unverified account that the import did not create', async () => {
      jest.spyOn(service, 'validateUser').mockResolvedValue(unverifiedUser({}));

      const result = (await service.login(
        { email: 'employee@example.com', password: 'Tmp#Pass9word' },
        { ipAddress: '197.250.10.22', userAgent: null, requestId: null },
      )) as Record<string, unknown>;

      expect(result).toEqual({
        requiresEmailVerification: true,
        message: 'Please verify your email address before continuing.',
        userId: 19,
        email: 'employee@example.com',
      });
      expect(usersService.updateLastLogin).not.toHaveBeenCalled();
    });
  });

  it('requires a 2FA challenge when the user has fully configured 2FA', async () => {
    jest.spyOn(service, 'validateUser').mockResolvedValue({
      id: 9,
      email: 'staff@example.com',
      first_name: 'Amina',
      last_name: 'Moshi',
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      is_two_factor_enabled: true,
      two_factor_setup_required: false,
    } as never);

    companiesService.listUserCompanies.mockResolvedValue([
      {
        companyId: 12,
        companyName: 'Acme HR',
        companySlug: 'acme-hr',
        membershipId: 44,
        employeeId: 81,
        employeeNo: 'EMP-0081',
        isDefault: true,
        modules: { roles: true, permissions: true },
        roles: ['COMPANY_ADMIN'],
        permissions: ['users:manage-2fa'],
      },
    ]);
    companiesService.setActiveMembership.mockResolvedValue({
      companyId: 12,
      companyName: 'Acme HR',
      companySlug: 'acme-hr',
      membershipId: 44,
      employeeId: 81,
      employeeNo: 'EMP-0081',
      isDefault: true,
      modules: { roles: true, permissions: true },
      roles: ['COMPANY_ADMIN'],
      permissions: ['users:manage-2fa'],
      status: 'active',
    });
    twoFaService.getTwoFactorStatus.mockResolvedValue({
      enabled: true,
      setupRequired: false,
      fullyConfigured: true,
    });

    const rawResult: unknown = await service.login(
      { email: 'staff@example.com', password: 'P@ssw0rd#2026' },
      { ipAddress: '197.250.10.22', userAgent: null, requestId: null },
    );
    const result = rawResult as {
      requires2FA: boolean;
      tempToken: string;
      message: string;
    };

    expect(result.requires2FA).toBe(true);
    expect(result.tempToken).toBe('access-token');
    expect(result.message).toContain('authenticator code');
    expect(jwtService.sign).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: 9,
        email: 'staff@example.com',
        scope: 'company',
        userType: 'COMPANY_USER',
        companyId: 12,
        temp: true,
        type: '2fa-temp',
      }),
      { secret: 'secret', expiresIn: '5m' },
    );
    expect(usersService.updateLastLogin).not.toHaveBeenCalled();
    expect(companiesService.setActiveMembership).not.toHaveBeenCalled();
  });

  it('allows a platform owner with company membership to switch into company scope', async () => {
    usersService.findById.mockResolvedValue({
      id: 1,
      email: 'info@alliance.co.tz',
      first_name: 'Alliance',
      last_name: 'Insurance',
      status: 'active',
      user_type: 'OWNER',
      is_two_factor_enabled: false,
      two_factor_setup_required: false,
    });
    companiesService.setActiveMembership.mockResolvedValue({
      companyId: 12,
      companyName: 'Acme HR',
      companySlug: 'acme-hr',
      membershipId: 44,
      employeeId: null,
      employeeNo: null,
      isDefault: true,
      modules: { roles: true, permissions: true },
      roles: ['COMPANY_ADMIN'],
      permissions: ['company_users:update', 'users:create'],
      status: 'active',
    });
    companiesService.listUserCompanies.mockResolvedValue([
      {
        companyId: 12,
        companyName: 'Acme HR',
        companySlug: 'acme-hr',
        membershipId: 44,
        employeeId: null,
        employeeNo: null,
        isDefault: true,
        modules: { roles: true, permissions: true },
        roles: ['COMPANY_ADMIN'],
        permissions: ['company_users:update', 'users:create'],
      },
    ]);
    authSessionsService.touchSession.mockResolvedValue({
      id: 'session-1',
    });

    const rawResult = await service.switchCompany(
      1,
      12,
      {
        id: 1,
        email: 'info@alliance.co.tz',
        scope: 'platform',
        userType: 'OWNER',
        sessionId: 'session-1',
        twoFactorVerified: true,
        roles: ['SUPER_ADMIN'],
        permissions: ['companies:read'],
      },
      {
        ipAddress: '197.250.10.22',
        userAgent: 'Chrome',
        requestId: 'req-1',
      },
    );
    const result = rawResult as {
      scope: string;
      company: { id: number; name: string; slug: string };
      user: {
        user_type: string;
        roles: string[];
        permissions: string[];
      };
      access_token: string;
      refresh_token: string;
    };

    expect(result.scope).toBe('company');
    expect(result.company).toEqual({
      id: 12,
      name: 'Acme HR',
      slug: 'acme-hr',
      modules: { roles: true, permissions: true },
    });
    expect(result.user).toMatchObject({
      user_type: 'OWNER',
      roles: ['COMPANY_ADMIN'],
      permissions: ['company_users:update', 'users:create'],
    });
    expect(result.access_token).toBe('access-token');
    expect(result.refresh_token).toBe('refresh-token');
    expect(jwtService.sign).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'access', twoFactorVerified: true }),
      expect.any(Object),
    );
    expect(authSessionsService.touchSession).toHaveBeenCalledWith(
      1,
      'session-1',
      expect.objectContaining({
        companyId: 12,
      }),
    );
  });

  it('rejects a revoked temporary 2FA login token before code verification', async () => {
    jwtService.verify.mockReturnValue({
      sub: 9,
      email: 'staff@example.com',
      scope: 'company',
      userType: 'COMPANY_USER',
      companyId: 12,
      temp: true,
      type: '2fa-temp',
      iat: Math.floor(new Date('2026-07-28T07:00:00Z').getTime() / 1000),
    });
    usersService.findById.mockResolvedValue({
      id: 9,
      email: 'staff@example.com',
      first_name: 'Amina',
      last_name: 'Moshi',
      status: 'active',
      user_type: 'COMPANY_USER',
      is_two_factor_enabled: true,
      two_factor_setup_required: false,
      auth_token_invalid_before: new Date('2026-07-28T08:00:00Z'),
    });

    await expect(
      service.complete2FALogin('temp-token', '123456', '197.250.10.22'),
    ).rejects.toThrow(
      new UnauthorizedException(
        'The 2FA login step is no longer valid. Please log in again.',
      ),
    );

    expect(twoFaService.verify2FALogin).not.toHaveBeenCalled();
  });

  it('lists sessions for the authenticated user', async () => {
    authSessionsService.listSessionsForUser.mockResolvedValue([
      {
        session_id: 'session-1',
        device_name: 'Chrome on Windows',
        is_current: true,
      },
    ]);

    await expect(
      service.listSessions({
        id: 9,
        email: 'staff@example.com',
        scope: 'company',
        userType: 'COMPANY_USER',
        sessionId: 'session-1',
        companyId: 12,
        roles: ['EMPLOYEE'],
        permissions: [],
      }),
    ).resolves.toEqual({
      data: [
        {
          session_id: 'session-1',
          device_name: 'Chrome on Windows',
          is_current: true,
        },
      ],
    });
  });
});
