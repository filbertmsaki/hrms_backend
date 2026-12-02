import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasAnyPermission } from '../../../common/utils/permission.util';
import { narrowActorToRolesOrPermissions } from '../../../common/utils/access-grants.util';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';

/** Any one of the listed permissions authorizes the route. */
export const KpiPermissions = (...permissions: string[]) =>
  SetMetadata('kpi_permissions', permissions);
@Injectable()
export class KpiRolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(context: ExecutionContext): boolean {
    if (process.env.KPI_ENABLED === 'false')
      throw new NotFoundException('KPI and Performance is disabled');
    const request = context
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser }>();
    const user = request.user;
    const permissions =
      this.reflector.getAllAndOverride<string[]>('kpi_permissions', [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    if (!user?.companyId || !hasAnyPermission(user.permissions, permissions))
      throw new ForbiddenException(
        'KPI permission and active company are required',
      );
    // Scope KPI data to the grants that authorized this route
    // (no-op unless RBAC_SCOPED_GRANTS is on).
    request.user = narrowActorToRolesOrPermissions(user, [], permissions);
    return true;
  }
}
