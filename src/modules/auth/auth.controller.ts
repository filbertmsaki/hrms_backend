import {
  Body,
  Controller,
  Delete,
  Post,
  UseGuards,
  Req,
  Headers,
  Header,
  Get,
  Patch,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { ApiQuery, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import { Throttle, SkipThrottle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { AuthSessionsService } from './auth-sessions.service';
import type { Request as ExpressRequest } from 'express';
import { CurrentAuditContext } from '../../common/decorators/audit-request-context.decorator';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { LoginDto } from './dtos/login.dto';
import { RefreshTokenDto } from './dtos/refresh-token.dto';
import { LogoutDto } from './dtos/logout.dto';
import { ForgotPasswordDto } from './dtos/forgot-password.dto';
import { ResetPasswordDto } from './dtos/reset-password.dto';
import { Complete2FALoginDto } from './dtos/complete-2fa-login.dto';
import { ResendVerificationDto } from './dtos/resend-verification.dto';
import { SwitchCompanyDto } from './dtos/switch-company.dto';
import {
  ApiAuthRequired,
  ApiAuthErrorResponses,
  ApiOperationSummary,
  ApiSuccessResponse,
  ApiValidationErrorResponse,
  ApiTooManyRequestsResponse,
  ApiGoneResponse,
} from '../../docs/swagger-decorators';
import { Public } from '../../common/decorators/public.decorator';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly sessions: AuthSessionsService,
  ) {}

  // ────────────────────────────────
  //  Step 1: Login
  // ────────────────────────────────

  @Post('login')
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperationSummary(
    'Login with email and password',
    'Authenticates the user and returns JWT access and refresh tokens. ' +
      'If 2FA is enabled, a temporary token is returned instead for the next verification step.',
    'Auth_login',
  )
  @ApiSuccessResponse(200, 'Login successful', {
    schema: {
      example: {
        access_token: 'eyJhbGciOiJIUzI1NiIs...',
        refresh_token: 'dGhpcyBpcyBhIHJlZnJl...',
        user: { id: 1, email: 'amina.moshi@acme.co.tz', requires_2fa: false },
      },
    },
  })
  @ApiValidationErrorResponse()
  @ApiAuthErrorResponses()
  @ApiTooManyRequestsResponse()
  async login(@Body() loginDto: LoginDto, @Req() req: ExpressRequest) {
    return this.authService.login(loginDto, {
      ipAddress: req.ip ?? null,
      userAgent:
        typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent']
          : null,
      requestId:
        typeof req.headers['x-request-id'] === 'string'
          ? req.headers['x-request-id']
          : null,
    });
  }

  @Get('sign-in-brand/:companySlug')
  @Public()
  @Header('Cache-Control', 'private, no-store')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  signInBrand(@Param('companySlug') companySlug: string) {
    return this.authService.signInBrand(companySlug);
  }

  // ────────────────────────────────
  //  Step 3: 2FA Login
  // ────────────────────────────────

  @Post('2fa/complete-login')
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperationSummary(
    'Complete two-factor authentication login',
    'Validates a TOTP or backup code using the temporary token obtained from the login step. ' +
      'Returns the final JWT access and refresh tokens upon successful verification.',
    'Auth_complete2FALogin',
  )
  @ApiSuccessResponse(200, '2FA verification successful', {
    schema: {
      example: {
        access_token: 'eyJhbGciOiJIUzI1NiIs...',
        refresh_token: 'dGhpcyBpcyBhIHJlZnJl...',
        user: { id: 1, email: 'amina.moshi@acme.co.tz' },
      },
    },
  })
  @ApiValidationErrorResponse()
  @ApiTooManyRequestsResponse()
  async complete2FALogin(
    @Body() dto: Complete2FALoginDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.complete2FALogin(dto.tempToken, dto.code, context);
  }

  // ────────────────────────────────
  //  Step 4: Refresh Token
  // ────────────────────────────────

  @Post('refresh')
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperationSummary(
    'Refresh access token',
    'Exchanges a valid refresh token for a new access/refresh token pair. ' +
      'Use this when the current access token has expired.',
    'Auth_refresh',
  )
  @ApiSuccessResponse(200, 'Token refreshed successfully', {
    schema: {
      example: {
        access_token: 'eyJhbGciOiJIUzI1NiIs...',
        refresh_token: 'dGhpcyBpcyBhIHJlZnJl...',
      },
    },
  })
  @ApiValidationErrorResponse()
  async refresh(
    @Body() dto: RefreshTokenDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.refreshTokens(dto, context);
  }

  // ────────────────────────────────
  //  Step 5: Switch Company
  // ────────────────────────────────

  @Post('switch-company')
  @UseGuards(AuthGuard('jwt'))
  @SkipThrottle()
  @ApiOperationSummary(
    'Switch active company context',
    'Changes the active tenant for a multi-company user and returns a refreshed JWT with the new company context.',
    'Auth_switchCompany',
  )
  @ApiAuthRequired()
  @ApiValidationErrorResponse()
  @ApiSuccessResponse(200, 'Company switched successfully', {
    schema: {
      example: {
        access_token: 'eyJhbGciOiJIUzI1NiIs...',
        company_id: 2,
        company_name: 'Acme Corp',
      },
    },
  })
  async switchCompany(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: SwitchCompanyDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.switchCompany(
      req.user.id,
      dto.company_id,
      req.user,
      context,
    );
  }

  @Get('companies')
  @Header('Cache-Control', 'private, no-store')
  @ApiAuthRequired()
  listCompanyChoices(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.authService.listCompanyChoices(req.user);
  }

  @Patch('company-preference')
  @Header('Cache-Control', 'private, no-store')
  @ApiAuthRequired()
  setCompanyPreference(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: SwitchCompanyDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.setCompanyPreference(
      req.user,
      dto.company_id,
      context,
    );
  }

  // ────────────────────────────────
  //  Step 6: Verify Email
  // ────────────────────────────────

  @Get('verify-email')
  @Public()
  @Throttle({ default: { limit: 10, ttl: 3600000 } })
  @ApiOperationSummary(
    'Verify email address',
    'Confirms account ownership using the verification token sent to the user email. ' +
      'The token is typically a UUID received via email.',
    'Auth_verifyEmail',
  )
  @ApiQuery({
    name: 'token',
    required: true,
    description: 'Email verification token received in the user inbox.',
    example: '3f9d6f2c-fb2d-4e7b-8f71-3939fda76f65',
  })
  @ApiSuccessResponse(200, 'Email verified successfully')
  @ApiGoneResponse('Verification token')
  async verifyEmail(
    @Query('token') token: string,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.verifyEmail(token, context);
  }

  // ────────────────────────────────
  //  Step 7: Resend Verification
  // ────────────────────────────────

  @Post('resend-verification')
  @Public()
  @Throttle({ default: { limit: 3, ttl: 3600000 } })
  @ApiOperationSummary(
    'Resend verification email',
    'Resends the email verification link to the specified email address. ' +
      'Rate-limited to 3 requests per hour.',
    'Auth_resendVerification',
  )
  @ApiSuccessResponse(200, 'Verification email sent')
  @ApiValidationErrorResponse()
  @ApiTooManyRequestsResponse()
  async resendVerification(@Body() dto: ResendVerificationDto) {
    return this.authService.resendVerificationEmail(dto.email);
  }

  // ────────────────────────────────
  //  Step 8: Forgot Password
  // ────────────────────────────────

  @Post('forgot-password')
  @Public()
  @Throttle({ default: { limit: 3, ttl: 3600000 } })
  @ApiOperationSummary(
    'Request password reset',
    'Sends a password reset token to the registered email address. ' +
      'The token is required for the reset-password endpoint.',
    'Auth_forgotPassword',
  )
  @ApiSuccessResponse(200, 'Password reset instructions sent to your email')
  @ApiValidationErrorResponse()
  @ApiTooManyRequestsResponse()
  async forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.forgotPassword(dto, context);
  }

  // ────────────────────────────────
  //  Step 9: Reset Password
  // ────────────────────────────────

  @Post('reset-password')
  @Public()
  @Throttle({ default: { limit: 5, ttl: 600000 } })
  @ApiOperationSummary(
    'Reset password',
    'Resets the account password using the token received from the forgot-password endpoint.',
    'Auth_resetPassword',
  )
  @ApiSuccessResponse(200, 'Password reset successful')
  @ApiValidationErrorResponse()
  @ApiGoneResponse('Reset token')
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.resetPassword(dto, context);
  }

  // ────────────────────────────────
  //  Step 10: Logout
  // ────────────────────────────────

  @Post('logout')
  @UseGuards(AuthGuard('jwt'))
  @SkipThrottle()
  @ApiOperationSummary(
    'Logout',
    'Blacklists the current refresh token and access token. ' +
      'After calling this endpoint the user must log in again to obtain new tokens.',
    'Auth_logout',
  )
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Logged out successfully')
  @ApiValidationErrorResponse()
  async logout(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: LogoutDto,
    @Headers('authorization') authHeader: string,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    const token = authHeader?.replace(/^Bearer\s+/i, '');
    return this.authService.logout(req.user.id, dto, token, req.user, context);
  }

  @Get('session')
  @Header('Cache-Control', 'no-store')
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Verified current authentication snapshot')
  currentSession(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    const actor = req.user;
    const effectivePermissions = new Set(actor.permissions);
    return {
      id: actor.id,
      companyId: actor.companyId,
      employeeId: actor.employeeId ?? null,
      scope: actor.scope,
      userType: actor.userType,
      dashboardType: actor.dashboardType,
      roles: actor.roles,
      permissions: actor.permissions,
      companyWidePermissions: [
        ...new Set(
          (actor.grants ?? [])
            .filter((grant) => grant.scopes.includes('company'))
            .flatMap((grant) => grant.permissions)
            .filter((permission) => effectivePermissions.has(permission)),
        ),
      ],
    };
  }

  @Get('sessions')
  @UseGuards(AuthGuard('jwt'))
  @SkipThrottle()
  @ApiOperationSummary(
    'List active sessions',
    'Returns the authenticated user active sessions and devices.',
    'Auth_listSessions',
  )
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Sessions retrieved successfully')
  async listSessions(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.authService.listSessions(req.user);
  }

  @Get('session-policy')
  @UseGuards(AuthGuard('jwt'))
  @Header('Cache-Control', 'no-store')
  @ApiAuthRequired()
  @ApiOperationSummary(
    'Get effective session policy',
    'Returns non-secret settings currently enforced for authentication sessions.',
    'Auth_getSessionPolicy',
  )
  getSessionPolicy(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.sessions.describeSession(req.user);
  }

  @Post('sessions/activity')
  @Header('Cache-Control', 'no-store')
  @UseGuards(AuthGuard('jwt'))
  recordActivity(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.sessions.describeSession(req.user, true);
  }

  @Delete('sessions/:sessionId')
  @UseGuards(AuthGuard('jwt'))
  @SkipThrottle()
  @ApiOperationSummary(
    'Revoke a specific session',
    'Revokes a selected session for the authenticated user.',
    'Auth_revokeSession',
  )
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'Session revoked successfully')
  async revokeSession(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.revokeSession(req.user, sessionId, context);
  }

  @Post('logout-all')
  @UseGuards(AuthGuard('jwt'))
  @SkipThrottle()
  @ApiOperationSummary(
    'Logout all sessions',
    'Revokes all active sessions for the authenticated user.',
    'Auth_logoutAll',
  )
  @ApiAuthRequired()
  @ApiSuccessResponse(200, 'All sessions revoked successfully')
  async logoutAll(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.authService.logoutAll(req.user, context);
  }
}
