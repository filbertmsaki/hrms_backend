import { platformAccess } from '../../../common/utils/permission-scope.util';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import {
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../common/utils/permission.util';
import { isDebugModeEnabled } from '../../../common/utils/debug-mode.util';
import { CompaniesService } from '../../companies/companies.service';
import { UsersService } from '../../users/users.service';
import { TokenBlacklistService } from '../token-blacklist.service';
import { Request } from 'express';
import { User } from '../../users/entities/user.entity';
import { AuthSessionsService } from '../auth-sessions.service';
import { TwoFactorPolicyService } from '../../security/two-factor-policy.service';

type JwtAccessPayload = {
  sub: number;
  email: string;
  scope?: 'platform' | 'company';
  userType?: 'OWNER' | 'COMPANY_USER';
  dashboardType?: 'admin' | 'employee';
  sessionId?: string;
  companyId?: number;
  companyContextVersion?: number;
  companyName?: string;
  companySlug?: string;
  membershipId?: number;
  employeeId?: number;
  employeeNo?: string;
  type?: string;
  iat?: number;
  tokenVersion?: number;
  twoFactorVerified?: boolean;
};

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly logger = new Logger(JwtStrategy.name);

  private buildInternalErrorMessage(error: unknown, fallback: string): string {
    const isProduction = process.env.APP_ENV === 'production';
    const showRealError =
      (!isProduction || isDebugModeEnabled()) && error instanceof Error;

    return showRealError ? error.message : fallback;
  }

  private resolveDashboardType(
    permissions: string[] | undefined,
  ): 'admin' | 'employee' {
    return hasPermission(permissions, 'company_dashboard:read')
      ? 'admin'
      : 'employee';
  }

  private resolveAuthenticatedUserType(
    user: Pick<User, 'user_type'>,
  ): AuthenticatedUser['userType'] {
    return user.user_type === 'OWNER' ? 'OWNER' : 'COMPANY_USER';
  }

  /**
   * The only calls allowed while the user still has a temporary password:
   * setting the new password, signing out, keeping the session alive, and
   * the read-only "who am I" snapshots the update-password page needs to
   * load. Paths must match exactly (after the global prefix).
   */
  private static readonly PASSWORD_CHANGE_ALLOWED_ROUTES = new Set([
    'POST /users/me/change-password',
    'POST /auth/logout',
    'POST /auth/refresh',
    'GET /users/me',
    // Read-only session/access snapshot. The web app checks it on every
    // page, including /change-password; blocking it signed the user out
    // before they could set their new password.
    'GET /auth/session',
    'GET /auth/session-policy',
    'POST /auth/sessions/activity',
  ]);

  private isPasswordChangeAllowedRoute(req: Request): boolean {
    const method = req.method.toUpperCase();
    const prefix = `/${(
      this.configService.get<string>('APP_GLOBAL_PREFIX') ?? 'api'
    ).replace(/^\/+|\/+$/g, '')}`;
    let path = (req.originalUrl ?? req.url ?? '').split('?')[0].toLowerCase();
    path = path.replace(/\/+$/, '') || '/';
    if (prefix !== '/' && path.startsWith(`${prefix}/`)) {
      path = path.slice(prefix.length);
    } else if (prefix !== '/') {
      return false;
    }

    return JwtStrategy.PASSWORD_CHANGE_ALLOWED_ROUTES.has(`${method} ${path}`);
  }

  constructor(
    private configService: ConfigService,
    private blacklistService: TokenBlacklistService,
    private readonly companiesService: CompaniesService,
    private readonly usersService: UsersService,
    private readonly authSessionsService: AuthSessionsService,
    private readonly twoFactorPolicyService: TwoFactorPolicyService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
      passReqToCallback: true,
    });
  }

  async validate(
    req: Request,
    payload: JwtAccessPayload,
  ): Promise<AuthenticatedUser> {
    if (
      payload.type !== 'access' ||
      !payload.sub ||
      !payload.email ||
      !payload.sessionId
    ) {
      throw new UnauthorizedException('Invalid access token');
    }

    const token = ExtractJwt.fromAuthHeaderAsBearerToken()(req);

    if (!token) {
      throw new UnauthorizedException('No token provided');
    }

    const isBlacklisted = await this.blacklistService.isBlacklisted(token);
    if (isBlacklisted) {
      throw new UnauthorizedException('Token has been revoked');
    }

    let user: User;

    try {
      user = await this.usersService.findById(payload.sub);
    } catch (error) {
      if (!(error instanceof NotFoundException)) {
        this.logger.error(
          `Failed to load user ${payload.sub} during token validation`,
          error instanceof Error ? error.stack : undefined,
        );
        throw new InternalServerErrorException(
          this.buildInternalErrorMessage(error, 'Failed to validate session'),
        );
      }

      throw new UnauthorizedException('User account is no longer available');
    }

    if (user.status !== 'active') {
      throw new UnauthorizedException('User account is inactive');
    }

    if (
      typeof payload.tokenVersion !== 'number' ||
      payload.tokenVersion !== (user.auth_token_version ?? 0)
    ) {
      throw new UnauthorizedException('Session has been revoked');
    }

    if (
      payload.iat &&
      user.auth_token_invalid_before &&
      payload.iat <= Math.floor(user.auth_token_invalid_before.getTime() / 1000)
    ) {
      throw new UnauthorizedException('Session has been revoked');
    }

    if (payload.sessionId) {
      const activeSession = await this.authSessionsService.findActiveSession(
        user.id,
        payload.sessionId,
      );

      if (
        activeSession &&
        (activeSession.scope !== payload.scope ||
          (payload.scope === 'company' &&
            (activeSession.company_id !== payload.companyId ||
              (activeSession.company_context_version ?? 0) !==
                (payload.companyContextVersion ?? 0))))
      )
        throw new UnauthorizedException('The active company changed.');

      if (!activeSession) {
        const wasReplaced = await this.authSessionsService.wasSessionReplaced(
          user.id,
          payload.sessionId,
        );

        if (wasReplaced) {
          throw new UnauthorizedException({
            statusCode: 401,
            message:
              'Your session ended because this account was signed in on another device.',
            code: 'SESSION_REPLACED',
          });
        }

        throw new UnauthorizedException('Session has been revoked');
      }
    }

    if (payload.scope === 'platform') {
      if (user.user_type !== 'OWNER' || payload.userType !== 'OWNER') {
        throw new UnauthorizedException('Invalid platform access token');
      }

      return {
        id: user.id,
        email: user.email,
        scope: 'platform',
        userType: 'OWNER',
        sessionId: payload.sessionId,
        dashboardType: 'admin',
        ...platformAccess(user),
      };
    }

    const resolvedUserType = this.resolveAuthenticatedUserType(user);

    if (
      payload.scope !== 'company' ||
      payload.userType !== resolvedUserType ||
      !payload.companyId
    ) {
      throw new UnauthorizedException('Invalid company access token');
    }

    const requiresPasswordChange =
      user.must_set_password ||
      (await this.usersService.hasPendingImportedPasswordChange(
        user.id,
        payload.companyId,
      ));
    if (requiresPasswordChange && !this.isPasswordChangeAllowedRoute(req)) {
      throw new UnauthorizedException(
        'You must change your temporary password before continuing.',
      );
    }

    try {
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

      const twoFactorRecommended =
        user.force_two_factor ||
        this.twoFactorPolicyService.isRecommended(companyContext.roles);

      return {
        id: user.id,
        email: user.email,
        scope: 'company',
        userType: resolvedUserType,
        sessionId: payload.sessionId,
        dashboardType: this.resolveDashboardType(companyContext.permissions),
        companyId: companyContext.companyId,
        companyContextVersion: payload.companyContextVersion ?? 0,
        companyName: companyContext.companyName,
        companySlug: companyContext.companySlug,
        companyMembershipId: companyContext.membershipId,
        companyModules: companyContext.modules,
        employeeId: companyContext.employeeId ?? undefined,
        employeeNo: companyContext.employeeNo ?? undefined,
        requiresPasswordChange,
        forceTwoFactor: twoFactorRecommended,
        twoFactorVerified: payload.twoFactorVerified === true,
        roles: companyContext.roles,
        systemRoles: companyContext.systemRoles,
        permissions: companyContext.permissions,
        grants: companyContext.grants,
      };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new UnauthorizedException(
          'Company access is no longer available',
        );
      }

      if (error instanceof HttpException) {
        throw error;
      }

      this.logger.error(
        `Failed to load membership context for user ${payload.sub} in company ${payload.companyId}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new InternalServerErrorException(
        this.buildInternalErrorMessage(error, 'Failed to validate session'),
      );
    }
  }
}
