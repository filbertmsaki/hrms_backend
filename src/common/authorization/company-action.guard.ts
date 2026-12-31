import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Type,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import {
  authorizeCompanyAction,
  companyPermissionDecision,
} from './company-action-authorization';
import {
  COMPANY_ACTION_POLICY,
  COMPANY_WIDE_PERMISSIONS,
  CompanyAction,
} from './company-action-policy';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  PERMISSION_MATCH_MODE_KEY,
  PERMISSIONS_KEY,
  PermissionMatchMode,
} from '../decorators/permissions.decorator';
import { PermissionsGuard } from '../guards/permissions.guard';
import { hasLegacyServicePolicy } from './legacy-service-policies';
import { companyFeatureKeys } from './company-features';
import { SecurityEventsService } from '../../modules/security/security-events.service';
import { SecurityEventType } from '../../modules/security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../../modules/security/enums/security-event-outcome.enum';
import { getRouteTemplate } from '../utils/route-template.util';
import { OrganizationAccessGuard } from '../../modules/companies/organization-access.guard';
import {
  ORGANIZATION_ACTION,
  type OrganizationAction,
} from '../../modules/companies/organization-access.policy';

@Injectable()
export class CompanyActionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly securityEvents: SecurityEventsService,
  ) {}

  routePolicy(
    controller: Type<unknown>,
    handler: ReturnType<ExecutionContext['getHandler']>,
  ) {
    const targets = [handler, controller];
    const action = this.reflector.getAllAndOverride<CompanyAction | undefined>(
      COMPANY_ACTION_POLICY,
      targets,
    );
    const permissions =
      this.reflector.getAllAndMerge<string[]>(PERMISSIONS_KEY, targets) ?? [];
    const publicRoute = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      targets,
    );
    const kpiPermissions = this.reflector.getAllAndOverride<string[]>(
      'kpi_permissions',
      targets,
    );
    const organizationAction = this.reflector.get<OrganizationAction>(
      ORGANIZATION_ACTION,
      handler,
    );
    if (publicRoute) {
      return !action &&
        !permissions.length &&
        !kpiPermissions?.length &&
        !organizationAction
        ? { type: 'public' as const }
        : null;
    }
    const guards =
      this.reflector.getAllAndMerge<Type<unknown>[]>(
        GUARDS_METADATA,
        targets,
      ) ?? [];
    if (organizationAction) {
      return !action &&
        !permissions.length &&
        !kpiPermissions?.length &&
        guards.includes(OrganizationAccessGuard)
        ? { type: 'organization' as const }
        : null;
    }
    if (action) return { type: 'action' as const, action };
    if (permissions.length && guards.includes(PermissionsGuard)) {
      const companyWide = this.reflector.getAllAndOverride<boolean>(
        COMPANY_WIDE_PERMISSIONS,
        targets,
      );
      const mode = this.reflector.getAllAndOverride<PermissionMatchMode>(
        PERMISSION_MATCH_MODE_KEY,
        targets,
      );
      return { type: 'permissions' as const, permissions, companyWide, mode };
    }
    if (
      kpiPermissions?.length &&
      guards.some((guard) => guard.name === 'KpiRolesGuard')
    ) {
      return { type: 'kpi' as const };
    }
    if (hasLegacyServicePolicy(controller.name, handler.name)) {
      return { type: 'service' as const };
    }
    return null;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
      route?: unknown;
      method?: string;
    }>();
    const route = getRouteTemplate(request.route);
    const controller = context.getClass();
    const policy = this.routePolicy(controller, context.getHandler());
    if (policy?.type === 'public') return true;
    try {
      if (!policy || !request.user)
        throw new ForbiddenException(
          'This route has no active authorization policy',
        );
      if (request.user.scope === 'company') {
        const disabled = companyFeatureKeys(controller.name, route ?? '').find(
          (feature) =>
            request.user?.companyModules?.features?.[feature] === false,
        );
        if (disabled)
          throw new ForbiddenException({
            message: 'This feature is disabled for the active company',
            code: 'COMPANY_FEATURE_DISABLED',
            feature: disabled,
          });
      }
      if (policy.type === 'action')
        authorizeCompanyAction(request.user, policy.action);
      if (policy.type === 'permissions' && policy.companyWide) {
        companyPermissionDecision(
          request.user,
          policy.mode === PermissionMatchMode.ANY
            ? [policy.permissions]
            : policy.permissions.map((permission) => [permission]),
          'company',
        );
      }
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) {
        await this.securityEvents.logBestEffort({
          eventType: SecurityEventType.ACCESS_DENIED,
          outcome: SecurityEventOutcome.DENIED,
          actor: request.user,
          reason: error.message,
          metadata: {
            method: request.method,
            path: route,
            policy: policy?.type === 'action' ? policy.action : policy?.type,
          },
        });
      }
      throw error;
    }
  }
}
