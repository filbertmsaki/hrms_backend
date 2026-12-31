import { platformAccess } from '../../common/utils/permission-scope.util';
import {
  BadRequestException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import type { StringValue } from 'ms';
import type { SessionPolicyDto } from './dtos/session-policy.dto';

import {
  AuthScope,
  AuthenticatedUser,
  UserType,
} from '../../common/interfaces/authenticated-user.interface';
import { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import { comparePasswords, hashPassword } from '../../common/utils/hash.util';
import { hasPermission } from '../../common/utils/permission.util';
import { CompaniesService } from '../companies/companies.service';
import { publicCompanySignInBrand } from '../companies/company-issuer';
import {
  CompanyMembershipContext,
  CompanySummary,
} from '../companies/interfaces/company-membership-context.interface';
import { MailService } from '../mail/mail.service';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { isEmailVerificationExempt } from '../users/email-verification-exemption';
import { TwoFaService } from './2fa/2fa.service';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventsService } from '../security/security-events.service';
import { SmsNotificationManagementService } from '../sms/sms-notification-management.service';
import { NotificationQueueService } from '../notifications/notification-queue.service';
import { TwoFactorPolicyService } from '../security/two-factor-policy.service';
import { ForgotPasswordDto } from './dtos/forgot-password.dto';
import { LoginDto } from './dtos/login.dto';
import { LogoutDto } from './dtos/logout.dto';
import { RefreshTokenDto } from './dtos/refresh-token.dto';
import { ResetPasswordDto } from './dtos/reset-password.dto';
import { TokenBlacklistService } from './token-blacklist.service';
import { AuthSessionsService } from './auth-sessions.service';

/**
 * Deliberately excludes roles/permissions: JwtStrategy.validate() always
 * re-resolves them live from the database on every request (see
 * getMembershipContext / user.roles relations there) and never reads them
 * off the decoded token, so embedding them here only bloats the token -
 * every permission granted to the account's roles would otherwise make the
 * access token grow, with no corresponding benefit since the values are
 * never trusted. Clients get roles/permissions from the login response
 * body (generateCompanyAuthResponse/generatePlatformAuthResponse) instead.
 */
type AccessTokenPayload = {
  sub: number;
  email: string;
  scope: AuthScope;
  userType: UserType;
  dashboardType?: 'admin' | 'employee';
  companyId?: number;
  companySlug?: string;
  companyName?: string;
  membershipId?: number;
  employeeId?: number;
  employeeNo?: string;
  type: 'access';
  iss: string;
  aud: string;
  sessionId: string;
  companyContextVersion?: number;
  device: string;
  tokenVersion: number;
  twoFactorVerified?: boolean;
};

type RefreshTokenPayload = {
  sub: number;
  scope: AuthScope;
  userType: UserType;
  companyId?: number;
  membershipId?: number;
  sessionId?: string;
  companyContextVersion?: number;
  type: 'refresh';
  jti?: string;
  tokenVersion: number;
  twoFactorVerified?: boolean;
  iat?: number;
};

type TwoFactorTempTokenPayload = {
  sub: number;
  email: string;
  scope: AuthScope;
  userType: UserType;
  companyId?: number;
  temp: true;
  type: '2fa-temp';
  iat?: number;
};

type PlatformAccessContext = {
  scope: 'platform';
  userType: 'OWNER';
  roles: string[];
  permissions: string[];
};

type DashboardType = 'admin' | 'employee';
type SessionTokenContext = {
  sessionId: string;
  companyContextVersion?: number;
  device: string;
  refreshTokenId: string;
  policy: SessionPolicyDto;
  twoFactorVerified?: boolean;
};

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(forwardRef(() => UsersService))
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly tokenBlacklistService: TokenBlacklistService,
    private readonly mailService: MailService,
    @Inject(forwardRef(() => TwoFaService))
    private readonly twoFaService: TwoFaService,
    private readonly companiesService: CompaniesService,
    private readonly securityEventsService: SecurityEventsService,
    private readonly twoFactorPolicyService: TwoFactorPolicyService,
    private readonly smsNotificationManagementService: SmsNotificationManagementService,
    private readonly notificationQueueService: NotificationQueueService,
    private readonly authSessionsService: AuthSessionsService,
  ) {}

  async issuePasswordChangedTokens(userId: number) {
    const user = await this.usersService.findById(userId);
    if (this.isOwnerUser(user)) {
      const sessionContext = await this.buildSessionTokenContext();
      const response = this.generatePlatformAuthResponse(
        user,
        this.buildPlatformAccessContext(user),
        sessionContext,
      );
      await this.persistNewSession(
        user,
        sessionContext,
        'platform',
        'OWNER',
        response.refresh_expires_at,
      );
      return {
        accessToken: response.access_token,
        refreshToken: response.refresh_token,
      };
    }

    const companies = await this.companiesService.listUserCompanies(userId);
    if (!companies.length) {
      throw new ForbiddenException('No active company membership found.');
    }
    const activeCompany = this.resolveActiveCompany(companies);
    const companyContext = await this.companiesService.setActiveMembership(
      userId,
      activeCompany.companyId,
    );
    const availableCompanies =
      await this.companiesService.listUserCompanies(userId);
    const sessionContext = await this.buildSessionTokenContext();
    const response = this.generateCompanyAuthResponse(
      user,
      companyContext,
      availableCompanies,
      sessionContext,
    );
    await this.persistNewSession(
      user,
      sessionContext,
      'company',
      this.resolveAuthUserType(user),
      response.refresh_expires_at,
      undefined,
      companyContext.companyId,
    );
    return {
      accessToken: response.access_token,
      refreshToken: response.refresh_token,
    };
  }

  private buildFailureMetadata(context?: CompanySummary | null) {
    return context
      ? {
          companyId: context.companyId,
          companySlug: context.companySlug,
        }
      : undefined;
  }

  private async resolveNotificationCompanyId(
    user: Pick<User, 'id' | 'user_type'>,
    requestedId?: number,
  ): Promise<number | null> {
    if (this.isOwnerUser(user)) {
      return null;
    }

    const companies = await this.companiesService.listUserCompanies(user.id);
    if (requestedId !== undefined)
      return companies.some(({ companyId }) => companyId === requestedId)
        ? requestedId
        : null;
    if (!companies.length) {
      return null;
    }

    return this.resolveActiveCompany(companies).companyId;
  }

  private async logSecurityEvent(
    eventType: SecurityEventType,
    outcome: SecurityEventOutcome,
    options: {
      actor?: AccessTokenPayload | null;
      authenticatedUser?: User | null;
      companyId?: number | null;
      targetUserId?: number | null;
      metadata?: Record<string, unknown> | null;
      reason?: string | null;
      context?: AuditRequestContext | null;
    } = {},
  ) {
    await this.securityEventsService.logBestEffort({
      eventType,
      outcome,
      companyId: options.companyId ?? null,
      targetUserId:
        options.targetUserId ?? options.authenticatedUser?.id ?? null,
      reason: options.reason ?? null,
      metadata: options.metadata ?? null,
      context: options.context ?? null,
    });
  }

  async validateUser(email: string, pass: string) {
    const user = await this.usersService.findByEmailForAuth(email);

    if (!user) {
      return null;
    }

    const match = await comparePasswords(pass, user.password);
    if (!match) {
      return null;
    }

    const { password, ...result } = user;
    void password;
    return result;
  }

  async login(loginDto: LoginDto, context?: AuditRequestContext | null) {
    const user = await this.validateUser(loginDto.email, loginDto.password);
    if (!user) {
      await this.logSecurityEvent(
        SecurityEventType.LOGIN_FAILED,
        SecurityEventOutcome.FAILURE,
        {
          reason: 'Invalid credentials',
          metadata: {
            email: loginDto.email.trim().toLowerCase(),
          },
          context,
        },
      );
      throw new UnauthorizedException('Invalid credentials');
    }

    let companyId: number | undefined;
    if (loginDto.company_slug) {
      const approved = await this.approvedSignInCompany(loginDto.company_slug);
      if (
        !approved ||
        (await this.resolveNotificationCompanyId(user, approved.id)) === null
      ) {
        throw new ForbiddenException(
          'Company sign-in is unavailable for this account.',
        );
      }
      companyId = approved.id;
    }
    return this.finishVerifiedLogin(user as User, context, companyId);
  }

  private async approvedSignInCompany(slug: string) {
    if (slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
      return null;
    const company = await this.companiesService.findActiveCompanyBySlug(slug);
    if (!company) return null;
    const branding = publicCompanySignInBrand(company.name, company.metadata);
    return branding && { id: company.id, branding };
  }

  async signInBrand(slug: string) {
    const company = await this.approvedSignInCompany(slug);
    if (!company)
      throw new NotFoundException('Company sign-in branding is unavailable.');
    return company.branding;
  }

  async loginWithLinkedIdentity(
    userId: number,
    companyId: number,
    context: AuditRequestContext,
  ) {
    const user = await this.usersService.findById(userId);
    if (this.isOwnerUser(user))
      throw new ForbiddenException(
        'Company sign-in requires a company user account.',
      );
    await this.companiesService.getMembershipContext(userId, companyId);
    return this.finishVerifiedLogin(user, context, companyId);
  }

  private async finishVerifiedLogin(
    user: User,
    context?: AuditRequestContext | null,
    requestedCompany?: number,
  ) {
    if (user.status !== 'active') {
      await this.logSecurityEvent(
        SecurityEventType.LOGIN_BLOCKED,
        SecurityEventOutcome.DENIED,
        {
          authenticatedUser: user,
          reason: 'User account is inactive',
          context,
        },
      );
      throw new ForbiddenException(
        'Your account is inactive. Please contact an administrator.',
      );
    }

    const isVerificationEnabled = this.isFeatureEnabled(
      'ENABLE_EMAIL_VERIFICATION',
      true,
    );
    // Accounts from the employee import never get a verification email; HR
    // gives them a temporary password that must be changed at first sign-in.
    if (
      isVerificationEnabled &&
      !user.is_email_verified &&
      !isEmailVerificationExempt(user)
    ) {
      await this.logSecurityEvent(
        SecurityEventType.LOGIN_BLOCKED,
        SecurityEventOutcome.DENIED,
        {
          authenticatedUser: user,
          reason: 'Email verification is required',
          context,
        },
      );
      return {
        requiresEmailVerification: true,
        message: 'Please verify your email address before continuing.',
        userId: user.id,
        email: user.email,
      };
    }

    const loginTwoFactorStatus = await this.twoFaService.getTwoFactorStatus(
      user.id,
    );
    if (loginTwoFactorStatus.fullyConfigured) {
      const scope: AuthScope = this.isOwnerUser(user) ? 'platform' : 'company';
      const companies =
        scope === 'company'
          ? await this.companiesService.listUserCompanies(user.id)
          : [];
      if (scope === 'company' && companies.length === 0) {
        throw new ForbiddenException(
          'You do not belong to any active company in this system.',
        );
      }
      const companyId =
        scope === 'company'
          ? (requestedCompany ?? this.resolveActiveCompany(companies).companyId)
          : undefined;
      const tempToken = this.jwtService.sign<TwoFactorTempTokenPayload>(
        {
          sub: user.id,
          email: user.email,
          scope,
          userType: scope === 'platform' ? 'OWNER' : 'COMPANY_USER',
          companyId,
          temp: true,
          type: '2fa-temp',
        },
        { secret: this.getAccessTokenSecret(), expiresIn: '5m' },
      );
      return {
        requires2FA: true,
        tempToken,
        message: 'Enter your authenticator code to finish signing in.',
      };
    }

    if (this.isOwnerUser(user)) {
      const platformContext = this.buildPlatformAccessContext(user);
      const twoFactorStatus = await this.twoFaService.getTwoFactorStatus(
        user.id,
      );

      await this.usersService.updateLastLogin(
        user.id,
        new Date(),
        context?.ipAddress ?? null,
      );
      const sessionContext = await this.buildSessionTokenContext(context);
      const response = this.generatePlatformAuthResponse(
        user,
        platformContext,
        sessionContext,
      );
      await this.persistNewSession(
        user,
        sessionContext,
        'platform',
        'OWNER',
        response.refresh_expires_at,
        context,
      );

      await this.logSecurityEvent(
        SecurityEventType.LOGIN_SUCCEEDED,
        SecurityEventOutcome.SUCCESS,
        {
          authenticatedUser: user,
          context,
          metadata: {
            scope: 'platform',
            roles: platformContext.roles,
          },
        },
      );

      if (twoFactorStatus.enabled && twoFactorStatus.setupRequired) {
        return {
          ...response,
          recommends2FA: true,
          message:
            'Two-factor authentication setup is available for your account.',
        };
      }

      return response;
    }

    const companies = await this.companiesService.listUserCompanies(user.id);
    if (!companies.length) {
      await this.logSecurityEvent(
        SecurityEventType.LOGIN_BLOCKED,
        SecurityEventOutcome.DENIED,
        {
          authenticatedUser: user,
          reason: 'No active company memberships found',
          context,
        },
      );
      throw new ForbiddenException(
        'You do not belong to any active company in this system.',
      );
    }

    const activeCompany = requestedCompany
      ? companies.find((c) => c.companyId === requestedCompany)
      : this.resolveActiveCompany(companies);
    if (!activeCompany)
      throw new ForbiddenException('Company access is unavailable.');

    const twoFactorStatus = await this.twoFaService.getTwoFactorStatus(user.id);

    await this.usersService.updateLastLogin(
      user.id,
      new Date(),
      context?.ipAddress ?? null,
    );
    const activeCompanyContext =
      await this.companiesService.setActiveMembership(
        user.id,
        activeCompany.companyId,
      );
    const availableCompanies = await this.companiesService.listUserCompanies(
      user.id,
    );
    const sessionContext = await this.buildSessionTokenContext(context);

    const response = this.generateCompanyAuthResponse(
      user,
      activeCompanyContext,
      availableCompanies,
      sessionContext,
    );
    await this.persistNewSession(
      user,
      sessionContext,
      'company',
      this.resolveAuthUserType(user),
      response.refresh_expires_at,
      context,
      activeCompanyContext.companyId,
    );
    const responseWithPasswordRequirement =
      await this.applyCompanyPasswordChangeRequirement(
        user,
        activeCompanyContext.companyId,
        response,
      );

    const twoFactorRecommended = this.twoFactorPolicyService.isRecommended(
      activeCompanyContext.roles,
      activeCompanyContext.permissions,
    );
    const currentTwoFactorStatus = await this.twoFaService.getTwoFactorStatus(
      user.id,
    );
    const userForcesTwoFactor = user.force_two_factor;

    await this.logSecurityEvent(
      SecurityEventType.LOGIN_SUCCEEDED,
      SecurityEventOutcome.SUCCESS,
      {
        authenticatedUser: user,
        companyId: activeCompanyContext.companyId,
        context,
        metadata: {
          scope: 'company',
          roles: activeCompanyContext.roles,
        },
      },
    );

    if (twoFactorStatus.enabled && twoFactorStatus.setupRequired) {
      return {
        ...responseWithPasswordRequirement,
        recommends2FA: true,
        message: responseWithPasswordRequirement.requiresPasswordChange
          ? 'You must change your temporary password before continuing.'
          : 'Two-factor authentication setup is available for your account.',
      };
    }

    if (
      (userForcesTwoFactor || twoFactorRecommended) &&
      !currentTwoFactorStatus.fullyConfigured
    ) {
      return {
        ...responseWithPasswordRequirement,
        recommends2FA: true,
        message:
          'We recommend enabling two-factor authentication for your account.',
      };
    }

    return responseWithPasswordRequirement;
  }

  async complete2FALogin(
    tempToken: string,
    code: string,
    context?: AuditRequestContext | null,
  ) {
    try {
      const payload = this.jwtService.verify<TwoFactorTempTokenPayload>(
        tempToken,
        {
          secret: this.getAccessTokenSecret(),
        },
      );

      if (payload.type !== '2fa-temp' || !payload.temp || !payload.sub) {
        throw new UnauthorizedException('Invalid temporary token');
      }

      const user = await this.usersService.findById(payload.sub);
      if (user.status !== 'active') {
        throw new ForbiddenException(
          'Your account is inactive. Please contact an administrator.',
        );
      }

      this.assertTokenStillValid(
        payload.iat,
        user.auth_token_invalid_before,
        'The 2FA login step is no longer valid. Please log in again.',
      );

      const isValid = await this.twoFaService.verify2FALogin(payload.sub, code);
      if (!isValid) {
        throw new UnauthorizedException('Invalid 2FA code');
      }

      await this.usersService.updateLastLogin(
        user.id,
        new Date(),
        context?.ipAddress ?? null,
      );

      if (payload.scope === 'platform') {
        if (!this.isOwnerUser(user) || payload.userType !== 'OWNER') {
          throw new UnauthorizedException('Invalid platform login context');
        }

        await this.logSecurityEvent(
          SecurityEventType.TWO_FACTOR_VERIFICATION_SUCCEEDED,
          SecurityEventOutcome.SUCCESS,
          {
            authenticatedUser: user,
            context,
            metadata: {
              scope: 'platform',
            },
          },
        );

        const sessionContext = await this.buildSessionTokenContext(
          context,
          undefined,
          true,
        );
        const response = this.generatePlatformAuthResponse(
          user,
          this.buildPlatformAccessContext(user),
          sessionContext,
        );
        await this.persistNewSession(
          user,
          sessionContext,
          'platform',
          'OWNER',
          response.refresh_expires_at,
          context,
        );

        return response;
      }

      if (
        payload.userType !== this.resolveAuthUserType(user) ||
        payload.userType !== 'COMPANY_USER'
      ) {
        throw new UnauthorizedException('Invalid company login context');
      }

      if (!payload.companyId) {
        throw new UnauthorizedException('Company context is missing');
      }

      const companyContext = await this.companiesService.setActiveMembership(
        payload.sub,
        payload.companyId,
      );
      const companies = await this.companiesService.listUserCompanies(
        payload.sub,
      );

      await this.logSecurityEvent(
        SecurityEventType.TWO_FACTOR_VERIFICATION_SUCCEEDED,
        SecurityEventOutcome.SUCCESS,
        {
          authenticatedUser: user,
          companyId: companyContext.companyId,
          context,
          metadata: {
            scope: 'company',
            roles: companyContext.roles,
          },
        },
      );

      const sessionContext = await this.buildSessionTokenContext(
        context,
        undefined,
        true,
      );
      const response = this.generateCompanyAuthResponse(
        user,
        companyContext,
        companies,
        sessionContext,
      );
      await this.persistNewSession(
        user,
        sessionContext,
        'company',
        this.resolveAuthUserType(user),
        response.refresh_expires_at,
        context,
        companyContext.companyId,
      );

      return this.applyCompanyPasswordChangeRequirement(
        user,
        companyContext.companyId,
        response,
      );
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
      ) {
        await this.logSecurityEvent(
          SecurityEventType.TWO_FACTOR_VERIFICATION_FAILED,
          SecurityEventOutcome.FAILURE,
          {
            reason: error.message,
            context,
          },
        );
        throw error;
      }

      if (error instanceof NotFoundException) {
        throw new UnauthorizedException(
          'Company access is no longer available',
        );
      }

      if (this.isJwtError(error)) {
        throw new UnauthorizedException(
          'Temporary token is invalid or expired. Please log in again.',
        );
      }

      throw error;
    }
  }

  async switchCompany(
    userId: number,
    companyId: number,
    actor?: AuthenticatedUser | null,
    context?: AuditRequestContext | null,
  ) {
    const user = await this.usersService.findById(userId);
    if (user.status !== 'active') {
      throw new ForbiddenException(
        'Your account is inactive. Please contact an administrator.',
      );
    }

    let companyContext: CompanyMembershipContext;
    try {
      companyContext = await this.companiesService.setActiveMembership(
        userId,
        companyId,
      );
    } catch {
      throw new UnauthorizedException(
        'You do not have access to the selected company',
      );
    }

    await this.usersService.updateLastLogin(
      userId,
      new Date(),
      context?.ipAddress ?? null,
    );
    const companies = await this.companiesService.listUserCompanies(userId);

    const previousVersion = actor?.companyContextVersion ?? 0;
    const sessionContext = await this.buildSessionTokenContext(
      context,
      actor?.sessionId,
      actor?.twoFactorVerified ?? false,
      actor?.sessionId ? previousVersion + 1 : 0,
    );
    const response = this.generateCompanyAuthResponse(
      user,
      companyContext,
      companies,
      sessionContext,
    );

    if (actor?.sessionId) {
      await this.refreshExistingSession(
        user.id,
        sessionContext,
        response.refresh_expires_at,
        context,
        companyContext.companyId,
        {
          scope: actor.scope,
          companyId: actor.companyId ?? null,
          version: previousVersion,
        },
      );
    } else {
      await this.persistNewSession(
        user,
        sessionContext,
        'company',
        this.resolveAuthUserType(user),
        response.refresh_expires_at,
        context,
        companyContext.companyId,
      );
    }

    await this.logSecurityEvent(
      SecurityEventType.COMPANY_SWITCHED,
      SecurityEventOutcome.SUCCESS,
      {
        authenticatedUser: user,
        companyId: companyContext.companyId,
        context,
        metadata: { company_slug: companyContext.companySlug },
      },
    );
    return response;
  }

  async listCompanyChoices(actor: AuthenticatedUser) {
    if (actor.scope !== 'company') return [];
    const companies = await this.companiesService.listUserCompanies(actor.id);
    return companies.map(({ companyId, companyName, isDefault }) => ({
      id: companyId,
      name: companyName,
      is_default: isDefault,
    }));
  }

  setCompanyPreference(
    actor: AuthenticatedUser,
    companyId: number,
    context: AuditRequestContext,
  ) {
    if (actor.scope !== 'company')
      throw new ForbiddenException('A company account is required.');
    return this.companiesService.setPreferredCompany(actor, companyId, context);
  }

  async refreshTokens(
    refreshTokenDto: RefreshTokenDto,
    context?: AuditRequestContext | null,
  ) {
    const refreshToken = refreshTokenDto.refresh_token;

    try {
      const payload = this.jwtService.verify<RefreshTokenPayload>(
        refreshToken,
        {
          secret: this.getRefreshTokenSecret(),
        },
      );

      if (
        payload.type !== 'refresh' ||
        !payload.sub ||
        !payload.scope ||
        !payload.userType ||
        !payload.sessionId
      ) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      const user = await this.usersService.findById(payload.sub);
      if (user.status !== 'active') {
        throw new ForbiddenException(
          'Your account is inactive. Please contact an administrator.',
        );
      }

      if (
        typeof payload.tokenVersion !== 'number' ||
        payload.tokenVersion !== (user.auth_token_version ?? 0)
      ) {
        throw new UnauthorizedException(
          'Refresh token has been revoked. Please log in again.',
        );
      }

      this.assertTokenStillValid(
        payload.iat,
        user.auth_token_invalid_before,
        'Refresh token has been revoked. Please log in again.',
      );

      if (payload.scope === 'platform') {
        if (!this.isOwnerUser(user) || payload.userType !== 'OWNER') {
          throw new UnauthorizedException('Invalid platform refresh token');
        }

        if (payload.sessionId) {
          const activeSession =
            await this.authSessionsService.findActiveSession(
              user.id,
              payload.sessionId,
            );

          if (!activeSession) {
            const wasReplaced =
              await this.authSessionsService.wasSessionReplaced(
                user.id,
                payload.sessionId,
              );

            if (wasReplaced) {
              throw new UnauthorizedException({
                statusCode: 401,
                message:
                  'This refresh token is no longer valid because the account was signed in on another device.',
                code: 'SESSION_REPLACED',
              });
            }

            throw new UnauthorizedException(
              'Refresh token session has been revoked',
            );
          }
        }

        await this.tokenBlacklistService.addToBlacklist(
          refreshToken,
          this.getTokenBlacklistTtlSeconds(refreshToken, 60),
        );

        const sessionContext = await this.buildSessionTokenContext(
          context,
          payload.sessionId,
          payload.twoFactorVerified ?? false,
        );
        const response = this.generatePlatformAuthResponse(
          user,
          this.buildPlatformAccessContext(user),
          sessionContext,
        );

        if (payload.sessionId) {
          await this.rotateExistingSession(
            user.id,
            sessionContext,
            response.refresh_expires_at,
            payload.jti,
          );
        } else {
          await this.persistNewSession(
            user,
            sessionContext,
            'platform',
            'OWNER',
            response.refresh_expires_at,
            context,
          );
        }

        await this.logSecurityEvent(
          SecurityEventType.TOKEN_REFRESHED,
          SecurityEventOutcome.SUCCESS,
          { authenticatedUser: user, context, metadata: { scope: 'platform' } },
        );
        return response;
      }

      if (
        payload.userType !== this.resolveAuthUserType(user) ||
        !payload.companyId
      ) {
        throw new UnauthorizedException(
          'Refresh token company context is invalid',
        );
      }

      const companies = await this.companiesService.listUserCompanies(
        payload.sub,
      );

      if (!companies.length) {
        throw new UnauthorizedException(
          'Company access is no longer available',
        );
      }

      const companyContext = await this.companiesService.getMembershipContext(
        payload.sub,
        payload.companyId,
      );
      if (
        payload.membershipId !== undefined &&
        payload.membershipId !== companyContext.membershipId
      ) {
        throw new UnauthorizedException(
          'Company access is no longer available',
        );
      }
      const companyContextVersion = payload.companyContextVersion ?? 0;

      if (payload.sessionId) {
        const activeSession = await this.authSessionsService.findActiveSession(
          user.id,
          payload.sessionId,
        );

        if (!activeSession) {
          const wasReplaced = await this.authSessionsService.wasSessionReplaced(
            user.id,
            payload.sessionId,
          );

          if (wasReplaced) {
            throw new UnauthorizedException({
              statusCode: 401,
              message:
                'This refresh token is no longer valid because the account was signed in on another device.',
              code: 'SESSION_REPLACED',
            });
          }

          throw new UnauthorizedException(
            'Refresh token session has been revoked',
          );
        }
        if (
          activeSession.scope !== 'company' ||
          activeSession.company_id !== payload.companyId ||
          (activeSession.company_context_version ?? 0) !== companyContextVersion
        )
          throw new UnauthorizedException('The active company changed.');
      }

      await this.tokenBlacklistService.addToBlacklist(
        refreshToken,
        this.getTokenBlacklistTtlSeconds(refreshToken, 60),
      );

      const sessionContext = await this.buildSessionTokenContext(
        context,
        payload.sessionId,
        payload.twoFactorVerified ?? false,
        companyContextVersion,
      );
      const response = this.generateCompanyAuthResponse(
        user,
        companyContext,
        companies,
        sessionContext,
      );

      if (payload.sessionId) {
        await this.rotateExistingSession(
          user.id,
          sessionContext,
          response.refresh_expires_at,
          payload.jti,
          companyContext.companyId,
        );
      } else {
        await this.persistNewSession(
          user,
          sessionContext,
          'company',
          this.resolveAuthUserType(user),
          response.refresh_expires_at,
          context,
          companyContext.companyId,
        );
      }

      await this.logSecurityEvent(
        SecurityEventType.TOKEN_REFRESHED,
        SecurityEventOutcome.SUCCESS,
        {
          authenticatedUser: user,
          companyId: companyContext.companyId,
          context,
          metadata: { scope: 'company', roles: companyContext.roles },
        },
      );
      return response;
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
      ) {
        await this.logSecurityEvent(
          SecurityEventType.TOKEN_REFRESH_FAILED,
          SecurityEventOutcome.FAILURE,
          {
            reason: error.message,
            context,
          },
        );
        throw error;
      }

      if (error instanceof NotFoundException) {
        throw new UnauthorizedException(
          'Company access is no longer available',
        );
      }

      if (this.isJwtError(error)) {
        throw new UnauthorizedException('Invalid or expired refresh token');
      }

      throw error;
    }
  }

  async logout(
    userId: number,
    logoutDto: LogoutDto,
    accessToken?: string,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext | null,
  ) {
    if (actor?.sessionId) {
      await this.authSessionsService.revokeSession(
        userId,
        actor.sessionId,
        'logout',
      );
    } else {
      await this.usersService.revokeAllSessions(userId);
    }

    await this.tokenBlacklistService.addToBlacklist(
      logoutDto.refresh_token,
      this.getTokenBlacklistTtlSeconds(logoutDto.refresh_token, 60),
    );

    if (accessToken) {
      await this.tokenBlacklistService.addToBlacklist(
        accessToken,
        this.getTokenBlacklistTtlSeconds(accessToken, 60),
      );
    }

    await this.securityEventsService.logBestEffort({
      eventType: SecurityEventType.LOGOUT,
      outcome: SecurityEventOutcome.SUCCESS,
      actor: actor ?? null,
      targetUserId: userId,
      companyId: actor?.companyId ?? null,
      context,
    });

    return { message: 'Successfully logged out' };
  }

  async listSessions(actor: AuthenticatedUser) {
    return {
      data: await this.authSessionsService.listSessionsForUser(
        actor.id,
        actor.sessionId,
      ),
    };
  }

  async revokeSession(
    actor: AuthenticatedUser,
    sessionId: string,
    context?: AuditRequestContext | null,
  ) {
    const revoked = await this.authSessionsService.revokeSession(
      actor.id,
      sessionId,
      actor.sessionId === sessionId ? 'self_revoked' : 'user_revoked',
    );

    if (!revoked) {
      throw new NotFoundException('Session not found');
    }

    await this.securityEventsService.logBestEffort({
      eventType: SecurityEventType.SESSION_REVOKED,
      outcome: SecurityEventOutcome.SUCCESS,
      actor,
      targetUserId: actor.id,
      companyId: actor.companyId ?? null,
      sessionId,
      context,
    });

    return { message: 'Session revoked successfully' };
  }

  async logoutAll(
    actor: AuthenticatedUser,
    context?: AuditRequestContext | null,
  ) {
    await this.usersService.revokeAllSessions(actor.id);

    await this.securityEventsService.logBestEffort({
      eventType: SecurityEventType.SESSIONS_REVOKED,
      outcome: SecurityEventOutcome.SUCCESS,
      actor,
      targetUserId: actor.id,
      companyId: actor.companyId ?? null,
      context,
    });

    return { message: 'All sessions revoked successfully' };
  }

  async forgotPassword(
    dto: ForgotPasswordDto,
    context?: AuditRequestContext | null,
  ) {
    const user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      return { message: 'If the email exists, you will receive a reset link' };
    }

    const signInCompany = dto.company_slug
      ? await this.approvedSignInCompany(dto.company_slug)
      : null;
    const notificationCompanyId = await this.resolveNotificationCompanyId(
      user,
      signInCompany?.id,
    );
    if (
      dto.company_slug &&
      (!signInCompany || notificationCompanyId === null)
    ) {
      return { message: 'If the email exists, you will receive a reset link' };
    }
    const resetToken = this.jwtService.sign(
      {
        sub: user.id,
        type: 'password_reset',
        ...(notificationCompanyId !== null && {
          companyId: notificationCompanyId,
        }),
      },
      {
        secret: this.getResetTokenSecret(),
        expiresIn: '60m' as StringValue,
      },
    );

    const resetLink = this.buildFrontendAuthUrl(
      `auth/reset-password?token=${encodeURIComponent(resetToken)}${dto.company_slug ? `&company=${encodeURIComponent(dto.company_slug)}` : ''}`,
    );

    void this.notificationQueueService.enqueueMailMethod(
      'sendPasswordResetEmail',
      [
        user.email,
        user.first_name,
        resetLink,
        ...(notificationCompanyId === null ? [] : [notificationCompanyId]),
      ],
      { companyId: notificationCompanyId },
    );

    await this.logSecurityEvent(
      SecurityEventType.PASSWORD_RESET_REQUESTED,
      SecurityEventOutcome.SUCCESS,
      {
        authenticatedUser: user,
        context,
      },
    );

    this.sendSmsNotificationBestEffort({
      code: 'auth.password.reset.requested',
      module: 'auth',
      recipientPhone: user.phone ?? null,
      relatedEntityType: 'USER',
      relatedEntityId: user.id,
      variables: {
        first_name: user.first_name,
        last_name: user.last_name,
        email: user.email,
      },
      context: context ?? null,
    });

    return { message: 'If the email exists, you will receive a reset link' };
  }

  async resetPassword(
    dto: ResetPasswordDto,
    context?: AuditRequestContext | null,
  ) {
    try {
      const payload = this.jwtService.verify<{
        type: string;
        sub: number;
        companyId?: number;
      }>(dto.token, {
        secret: this.getResetTokenSecret(),
      });

      if (payload.type !== 'password_reset') {
        throw new BadRequestException('Invalid reset token');
      }

      const hashed = await hashPassword(dto.new_password);
      await this.usersService.updatePasswordAndRevokeSessions(
        payload.sub,
        hashed,
      );
      // The reset link proved the employee reads this mailbox, so an imported
      // account no longer waits for the verification email it never got.
      await this.usersService.exemptImportedAccountFromEmailVerification(
        payload.sub,
      );

      const user = await this.usersService.findById(payload.sub);
      const notificationCompanyId = await this.resolveNotificationCompanyId(
        user,
        payload.companyId,
      );
      void this.notificationQueueService.enqueueMailMethod(
        'sendPasswordChangedSuccessEmail',
        [
          user.email,
          user.first_name,
          ...(notificationCompanyId === null ? [] : [notificationCompanyId]),
        ],
        { companyId: notificationCompanyId },
      );

      await this.logSecurityEvent(
        SecurityEventType.PASSWORD_RESET_COMPLETED,
        SecurityEventOutcome.SUCCESS,
        {
          authenticatedUser: user,
          context,
        },
      );

      return {
        message: 'Password has been reset successfully. Please log in again.',
      };
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }

      if (this.isJwtError(error)) {
        throw new BadRequestException('Invalid or expired reset token');
      }

      throw error;
    }
  }

  async verifyEmail(token: string, context?: AuditRequestContext | null) {
    const isVerificationEnabled = this.isFeatureEnabled(
      'ENABLE_EMAIL_VERIFICATION',
      true,
    );

    if (!isVerificationEnabled) {
      return { message: 'Email verification is not required in this system' };
    }

    if (!token?.trim()) {
      throw new BadRequestException('Verification token is required');
    }

    const user = await this.usersService.findByVerificationToken(token.trim());
    if (!user) {
      throw new BadRequestException('Invalid or expired verification token');
    }

    await this.usersService.markEmailVerified(user.id);
    const notificationCompanyId = await this.resolveNotificationCompanyId(user);

    void this.notificationQueueService.enqueueMailMethod(
      'sendWelcomeEmailAfterVerification',
      [
        user.email,
        user.first_name || 'User',
        ...(notificationCompanyId === null ? [] : [notificationCompanyId]),
      ],
      { companyId: notificationCompanyId },
    );

    await this.logSecurityEvent(
      SecurityEventType.EMAIL_VERIFIED,
      SecurityEventOutcome.SUCCESS,
      {
        authenticatedUser: user,
        context,
      },
    );

    return { message: 'Email successfully verified! You can now log in.' };
  }

  async resendVerificationEmail(email: string) {
    const isVerificationEnabled = this.isFeatureEnabled(
      'ENABLE_EMAIL_VERIFICATION',
      true,
    );

    if (!isVerificationEnabled) {
      return { message: 'Email verification is not required in this system.' };
    }

    const user = await this.usersService.findByEmail(email);
    if (!user || user.is_email_verified) {
      return {
        message:
          'If the email is registered and unverified, a new link has been sent.',
      };
    }

    const verificationToken = randomUUID();
    const expires = new Date();
    expires.setHours(
      expires.getHours() +
        Number(
          this.configService.get<string>('EMAIL_VERIFICATION_EXPIRY_HOURS') ??
            24,
        ),
    );

    await this.usersService.updateVerificationToken(
      user.id,
      verificationToken,
      expires,
    );

    const verifyLink = this.buildFrontendAuthUrl(
      `verify-email?token=${encodeURIComponent(verificationToken)}`,
    );
    const notificationCompanyId = await this.resolveNotificationCompanyId(user);

    void this.notificationQueueService.enqueueMailMethod(
      'sendEmailVerification',
      [
        user.email,
        user.first_name || 'User',
        verifyLink,
        ...(notificationCompanyId === null ? [] : [notificationCompanyId]),
      ],
      { companyId: notificationCompanyId },
    );

    return { message: 'A new verification email has been sent.' };
  }

  private isOwnerUser(user: Pick<User, 'user_type'>): boolean {
    return user.user_type === 'OWNER';
  }

  private resolveAuthUserType(user: Pick<User, 'user_type'>): UserType {
    return this.isOwnerUser(user) ? 'OWNER' : 'COMPANY_USER';
  }

  private resolveDashboardType(permissions: string[]): DashboardType {
    return hasPermission(permissions, 'company_dashboard:read')
      ? 'admin'
      : 'employee';
  }

  private buildPlatformAccessContext(user: User): PlatformAccessContext {
    return {
      scope: 'platform',
      userType: 'OWNER',
      ...platformAccess(user),
    };
  }

  private resolveActiveCompany(companies: CompanySummary[]): CompanySummary {
    return companies.find((company) => company.isDefault) ?? companies[0];
  }

  private async buildSessionTokenContext(
    context?: AuditRequestContext | null,
    sessionId?: string,
    twoFactorVerified = false,
    companyContextVersion = 0,
  ): Promise<SessionTokenContext> {
    const descriptor = this.authSessionsService.buildSessionDescriptor({
      userAgent: context?.userAgent ?? null,
    });

    return {
      sessionId: sessionId?.trim().length ? sessionId : randomUUID(),
      companyContextVersion,
      device: descriptor.deviceName,
      refreshTokenId: randomUUID(),
      policy: await this.authSessionsService.getPolicy(sessionId),
      twoFactorVerified,
    };
  }

  private generatePlatformAuthResponse(
    user: User,
    platformContext: PlatformAccessContext,
    sessionContext: SessionTokenContext,
  ) {
    const tokens = this.generatePlatformTokenPair(
      user,
      platformContext,
      sessionContext,
    );
    const dashboardType: DashboardType = 'admin';

    return {
      scope: platformContext.scope,
      dashboard_type: dashboardType,
      access_token: tokens.accessToken,
      access_expires_at: tokens.accessExpiresAt,
      refresh_token: tokens.refreshToken,
      refresh_expires_at: tokens.refreshExpiresAt,
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        user_type: user.user_type,
        dashboard_type: dashboardType,
        roles: platformContext.roles,
        permissions: platformContext.permissions,
        isTwoFactorEnabled: user.is_two_factor_enabled,
        twoFactorSetupRequired: user.two_factor_setup_required,
      },
    };
  }

  private generateCompanyAuthResponse(
    user: User,
    companyContext: CompanySummary,
    companies: CompanySummary[],
    sessionContext: SessionTokenContext,
  ) {
    const tokens = this.generateCompanyTokenPair(
      user,
      companyContext,
      sessionContext,
    );
    const dashboardType = this.resolveDashboardType(companyContext.permissions);

    return {
      scope: 'company' as const,
      dashboard_type: dashboardType,
      access_token: tokens.accessToken,
      access_expires_at: tokens.accessExpiresAt,
      refresh_token: tokens.refreshToken,
      refresh_expires_at: tokens.refreshExpiresAt,
      company: {
        id: companyContext.companyId,
        name: companyContext.companyName,
        slug: companyContext.companySlug,
        modules: companyContext.modules,
      },
      companies,
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        user_type: user.user_type,
        employee_id: companyContext.employeeId,
        employee_no: companyContext.employeeNo,
        my_employee_url: '/employees/me',
        dashboard_type: dashboardType,
        roles: companyContext.roles,
        permissions: companyContext.permissions,
        isTwoFactorEnabled: user.is_two_factor_enabled,
        twoFactorSetupRequired: user.two_factor_setup_required,
        requiresPasswordChange: false,
      },
    };
  }

  private async applyCompanyPasswordChangeRequirement<T extends object>(
    user: User,
    companyId: number,
    response: T,
  ): Promise<T & { requiresPasswordChange: boolean }> {
    const requiresPasswordChange =
      user.must_set_password ||
      (await this.usersService.hasPendingImportedPasswordChange(
        user.id,
        companyId,
      ));

    const responseRecord = response as Record<string, unknown>;
    const responseUser =
      typeof responseRecord.user === 'object' && responseRecord.user !== null
        ? (responseRecord.user as Record<string, unknown>)
        : null;

    return {
      ...(response as Record<string, unknown>),
      requiresPasswordChange,
      ...(requiresPasswordChange
        ? {
            message:
              'You must change your temporary password before continuing.',
          }
        : {}),
      ...(responseUser
        ? {
            user: {
              ...responseUser,
              requiresPasswordChange,
            },
          }
        : {}),
    } as T & { requiresPasswordChange: boolean };
  }

  private buildCompanyAccessTokenPayload(
    user: User,
    companyContext: CompanySummary,
    sessionContext: SessionTokenContext,
  ): AccessTokenPayload {
    const dashboardType = this.resolveDashboardType(companyContext.permissions);

    return {
      sub: user.id,
      email: user.email,
      scope: 'company',
      userType: this.resolveAuthUserType(user),
      dashboardType,
      companyId: companyContext.companyId,
      companySlug: companyContext.companySlug,
      companyName: companyContext.companyName,
      membershipId: companyContext.membershipId,
      companyContextVersion: sessionContext.companyContextVersion,
      employeeId: companyContext.employeeId ?? undefined,
      employeeNo: companyContext.employeeNo ?? undefined,
      type: 'access',
      iss: this.configService.get<string>('JWT_ISSUER') ?? 'alliance-hrms',
      aud:
        this.configService.get<string>('JWT_AUDIENCE') ?? 'alliance-hrms-web',
      sessionId: sessionContext.sessionId,
      device: sessionContext.device,
      tokenVersion: user.auth_token_version ?? 0,
      twoFactorVerified: sessionContext.twoFactorVerified ?? false,
    };
  }

  private buildPlatformAccessTokenPayload(
    user: User,
    platformContext: PlatformAccessContext,
    sessionContext: SessionTokenContext,
  ): AccessTokenPayload {
    return {
      sub: user.id,
      email: user.email,
      scope: platformContext.scope,
      userType: platformContext.userType,
      dashboardType: 'admin',
      type: 'access',
      iss: this.configService.get<string>('JWT_ISSUER') ?? 'alliance-hrms',
      aud:
        this.configService.get<string>('JWT_AUDIENCE') ?? 'alliance-hrms-web',
      sessionId: sessionContext.sessionId,
      device: sessionContext.device,
      tokenVersion: user.auth_token_version ?? 0,
      twoFactorVerified: sessionContext.twoFactorVerified ?? false,
    };
  }

  private generateCompanyTokenPair(
    user: User,
    companyContext: CompanySummary,
    sessionContext: SessionTokenContext,
  ) {
    const accessPayload = this.buildCompanyAccessTokenPayload(
      user,
      companyContext,
      sessionContext,
    );
    const accessToken = this.jwtService.sign(accessPayload, {
      secret: this.getAccessTokenSecret(),
      expiresIn: sessionContext.policy.access_seconds,
    });

    const refreshToken = this.jwtService.sign<RefreshTokenPayload>(
      {
        sub: user.id,
        scope: 'company',
        userType: this.resolveAuthUserType(user),
        companyId: companyContext.companyId,
        membershipId: companyContext.membershipId,
        companyContextVersion: sessionContext.companyContextVersion,
        sessionId: sessionContext.sessionId,
        type: 'refresh',
        jti: sessionContext.refreshTokenId,
        tokenVersion: user.auth_token_version ?? 0,
        twoFactorVerified: sessionContext.twoFactorVerified ?? false,
      },
      {
        secret: this.getRefreshTokenSecret(),
        expiresIn: sessionContext.policy.refresh_seconds,
      },
    );

    return {
      accessToken,
      accessExpiresAt: this.getTokenExpiryTimestamp(accessToken),
      refreshToken,
      refreshExpiresAt: this.getTokenExpiryTimestamp(refreshToken),
    };
  }

  private generatePlatformTokenPair(
    user: User,
    platformContext: PlatformAccessContext,
    sessionContext: SessionTokenContext,
  ) {
    const accessPayload = this.buildPlatformAccessTokenPayload(
      user,
      platformContext,
      sessionContext,
    );
    const accessToken = this.jwtService.sign(accessPayload, {
      secret: this.getAccessTokenSecret(),
      expiresIn: sessionContext.policy.access_seconds,
    });

    const refreshToken = this.jwtService.sign<RefreshTokenPayload>(
      {
        sub: user.id,
        scope: 'platform',
        userType: 'OWNER',
        sessionId: sessionContext.sessionId,
        type: 'refresh',
        jti: sessionContext.refreshTokenId,
        tokenVersion: user.auth_token_version ?? 0,
        twoFactorVerified: sessionContext.twoFactorVerified ?? false,
      },
      {
        secret: this.getRefreshTokenSecret(),
        expiresIn: sessionContext.policy.refresh_seconds,
      },
    );

    return {
      accessToken,
      accessExpiresAt: this.getTokenExpiryTimestamp(accessToken),
      refreshToken,
      refreshExpiresAt: this.getTokenExpiryTimestamp(refreshToken),
    };
  }

  private async persistNewSession(
    user: User,
    sessionContext: SessionTokenContext,
    scope: AuthScope,
    userType: UserType,
    refreshExpiresAt: number,
    context?: AuditRequestContext | null,
    companyId?: number | null,
  ): Promise<void> {
    await this.authSessionsService.createSession({
      sessionId: sessionContext.sessionId,
      userId: user.id,
      companyId: companyId ?? null,
      scope,
      userType,
      refreshExpiresAt: new Date(refreshExpiresAt),
      refreshTokenId: sessionContext.refreshTokenId,
      policy: sessionContext.policy,
      context,
    });
  }

  private async refreshExistingSession(
    userId: number,
    sessionContext: SessionTokenContext,
    refreshExpiresAt: number,
    context: AuditRequestContext | null | undefined,
    companyId: number,
    previous: { scope: AuthScope; companyId: number | null; version: number },
  ): Promise<void> {
    const touchedSession = await this.authSessionsService.touchSession(
      userId,
      sessionContext.sessionId,
      {
        companyId,
        expectedScope: previous.scope,
        expectedCompanyId: previous.companyId,
        expectedCompanyContextVersion: previous.version,
        refreshExpiresAt: new Date(refreshExpiresAt),
        refreshTokenId: sessionContext.refreshTokenId,
        context,
      },
    );

    if (!touchedSession) {
      throw new UnauthorizedException(
        'The active company changed or the session ended.',
      );
    }
  }

  private async rotateExistingSession(
    userId: number,
    sessionContext: SessionTokenContext,
    refreshExpiresAt: number,
    previousId?: string,
    companyId?: number,
  ): Promise<void> {
    const rotated = await this.authSessionsService.rotateRefreshToken(
      userId,
      sessionContext.sessionId,
      previousId,
      sessionContext.refreshTokenId,
      new Date(refreshExpiresAt),
      companyId,
      sessionContext.companyContextVersion ?? 0,
    );
    if (!rotated) {
      if (companyId !== undefined) {
        const current = await this.authSessionsService.findActiveSession(
          userId,
          sessionContext.sessionId,
        );
        if (
          current &&
          (current.company_id !== companyId ||
            (current.company_context_version ?? 0) !==
              (sessionContext.companyContextVersion ?? 0))
        )
          throw new UnauthorizedException('The active company changed.');
      }
      await this.authSessionsService.revokeSession(
        userId,
        sessionContext.sessionId,
        'refresh_token_reuse',
        undefined,
        companyId === undefined
          ? undefined
          : {
              companyId,
              version: sessionContext.companyContextVersion ?? 0,
            },
      );
      throw new UnauthorizedException('Session ended; please sign in again');
    }
  }

  private getTokenExpiryTimestamp(token: string): number {
    const decoded = this.jwtService.decode<string | { exp?: number } | null>(
      token,
    );

    if (
      !decoded ||
      typeof decoded === 'string' ||
      typeof decoded.exp !== 'number'
    ) {
      throw new InternalServerErrorException(
        'Failed to determine token expiry',
      );
    }

    return decoded.exp * 1000;
  }

  private getTokenBlacklistTtlSeconds(
    token: string,
    fallbackSeconds: number,
  ): number {
    const decoded = this.jwtService.decode<string | { exp?: number } | null>(
      token,
    );

    if (
      !decoded ||
      typeof decoded === 'string' ||
      typeof decoded.exp !== 'number'
    ) {
      return fallbackSeconds;
    }

    const ttl = decoded.exp - Math.floor(Date.now() / 1000);
    return ttl > 0 ? ttl : 1;
  }

  private assertTokenStillValid(
    issuedAtSeconds: number | undefined,
    invalidBefore: Date | null,
    message: string,
  ): void {
    if (!issuedAtSeconds || !invalidBefore) {
      return;
    }

    const invalidBeforeSeconds = Math.floor(invalidBefore.getTime() / 1000);
    if (issuedAtSeconds <= invalidBeforeSeconds) {
      throw new UnauthorizedException(message);
    }
  }

  private getAccessTokenSecret(): string {
    return this.configService.getOrThrow<string>('JWT_ACCESS_SECRET');
  }

  private getRefreshTokenSecret(): string {
    return this.configService.getOrThrow<string>('JWT_REFRESH_SECRET');
  }

  private getResetTokenSecret(): string {
    return this.configService.getOrThrow<string>('JWT_RESET_SECRET');
  }

  private buildFrontendAuthUrl(path: string): string {
    const baseUrl = this.configService.get<string>('APP_FRONTEND_URL')!;

    return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  }

  private isFeatureEnabled(key: string, defaultValue: boolean): boolean {
    const value = this.configService.get<string | boolean>(key);

    if (typeof value === 'boolean') {
      return value;
    }

    if (typeof value === 'string') {
      return value.trim().toLowerCase() === 'true';
    }

    return defaultValue;
  }

  private isJwtError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    return [
      'TokenExpiredError',
      'JsonWebTokenError',
      'NotBeforeError',
    ].includes(error.name);
  }

  private sendSmsNotificationBestEffort(input: {
    code: string;
    module: string;
    recipientPhone?: string | null;
    relatedEntityType?: string | null;
    relatedEntityId?: string | number | null;
    variables?: Record<string, unknown>;
    context?: AuditRequestContext | null;
  }): void {
    void this.notificationQueueService.enqueueSmsConfiguredNotification({
      code: input.code,
      module: input.module,
      recipientPhone: input.recipientPhone ?? null,
      relatedEntityType: input.relatedEntityType ?? null,
      relatedEntityId: input.relatedEntityId ?? null,
      variables: input.variables,
      context: input.context ?? null,
    });
  }
}
