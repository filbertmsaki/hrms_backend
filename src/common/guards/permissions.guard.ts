import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import {
  PERMISSION_MATCH_MODE_KEY,
  PERMISSIONS_KEY,
  PermissionMatchMode,
} from '../decorators/permissions.decorator';
import { hasPermission } from '../utils/permission.util';
import { narrowActorToPermissions } from '../utils/access-grants.util';
import { getRouteTemplate } from '../utils/route-template.util';
import { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import { SecurityEventsService } from '../../modules/security/security-events.service';
import { SecurityEventType } from '../../modules/security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../../modules/security/enums/security-event-outcome.enum';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly securityEventsService: SecurityEventsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions = this.reflector.getAllAndMerge<string[]>(
      PERMISSIONS_KEY,
      [context.getClass(), context.getHandler()],
    );

    if (!requiredPermissions?.length) {
      return true;
    }

    const matchMode =
      this.reflector.getAllAndOverride<PermissionMatchMode>(
        PERMISSION_MATCH_MODE_KEY,
        [context.getHandler(), context.getClass()],
      ) ?? PermissionMatchMode.ALL;

    const request = context.switchToHttp().getRequest<
      Request & {
        user?: AuthenticatedUser;
      }
    >();
    const user = request.user;

    if (!user) {
      await this.securityEventsService.logBestEffort({
        eventType: SecurityEventType.ACCESS_DENIED,
        outcome: SecurityEventOutcome.DENIED,
        reason: 'No authenticated user resolved before permission check',
        metadata: {
          required_permissions: requiredPermissions,
          match_mode: matchMode,
          method: request.method,
          path: getRouteTemplate(request.route),
        },
      });

      throw new UnauthorizedException('Authentication is required');
    }

    // Legacy self-service permissions overlap with management endpoints.
    const employeeOnly =
      user.scope === 'company' &&
      user.roles?.length > 0 &&
      user.roles.every((role) => role === 'EMPLOYEE');
    const path = (request.originalUrl ?? request.url ?? '')
      .split('?')[0]
      .replace(/^\/api(?=\/)/, '');
    const restricted = [
      '/employees',
      '/users',
      '/offboarding/notice-policies',
      '/attendance/config/policies',
      '/hr/attendance/setup',
      '/attendance/exemptions',
      '/attendance/daily-summaries',
      '/attendance/reports',
      '/employment-letters',
      '/leave/requests',
      '/leave/balances',
      '/leave/team-calendar',
    ];
    let actorForScope = user;
    if (
      employeeOnly &&
      path !== '/employees/me' &&
      restricted.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      )
    ) {
      const directGrants = (user.grants ?? []).filter(
        (grant) => grant.role === null && grant.scopes.length > 0,
      );
      const directlyGranted = (permission: string) =>
        directGrants.some((grant) =>
          hasPermission(grant.permissions, permission),
        );
      const directAccess =
        matchMode === PermissionMatchMode.ANY
          ? requiredPermissions.some(directlyGranted)
          : requiredPermissions.every(directlyGranted);
      if (!directAccess) {
        await this.securityEventsService.logBestEffort({
          eventType: SecurityEventType.ACCESS_DENIED,
          outcome: SecurityEventOutcome.DENIED,
          actor: user,
          reason: 'Employee access to management requires a direct grant',
          metadata: {
            method: request.method,
            path: getRouteTemplate(request.route),
          },
        });
        throw new ForbiddenException('Use the employee self-service workspace');
      }
      actorForScope = { ...user, grants: directGrants };
    }

    const missingPermissions = requiredPermissions.filter(
      (permission) => !hasPermission(user.permissions, permission),
    );

    const allowed =
      matchMode === PermissionMatchMode.ANY
        ? missingPermissions.length < requiredPermissions.length
        : missingPermissions.length === 0;

    if (!allowed) {
      await this.securityEventsService.logBestEffort({
        eventType: SecurityEventType.ACCESS_DENIED,
        outcome: SecurityEventOutcome.DENIED,
        actor: user,
        reason: 'Required permission check failed',
        metadata: {
          required_permissions: requiredPermissions,
          missing_permissions: missingPermissions,
          match_mode: matchMode,
          method: request.method,
          path: getRouteTemplate(request.route),
        },
      });

      throw new ForbiddenException(
        'You do not have permission to perform this action',
      );
    }

    // Scope the rest of the request to the roles that grant this route, so a
    // wide scope on one role cannot widen another role's actions.
    if (user.scope === 'company') {
      const scopedActor = narrowActorToPermissions(
        actorForScope,
        requiredPermissions,
        matchMode === PermissionMatchMode.ALL,
      );
      request.user = { ...scopedActor, grants: user.grants };
    }

    return true;
  }
}
