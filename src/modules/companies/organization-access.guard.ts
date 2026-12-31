import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import {
  ORGANIZATION_ACTION,
  type OrganizationAction,
} from './organization-access.policy';
import { OrganizationsService } from './organizations.service';

@Injectable()
export class OrganizationAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly organizations: OrganizationsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const action = this.reflector.get<OrganizationAction>(
      ORGANIZATION_ACTION,
      context.getHandler(),
    );
    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
      params?: { organizationId?: string };
    }>();
    if (!request.user || !action)
      throw new ForbiddenException('Organization access is required');
    if (action === 'discover') return true;
    const value = request.params?.organizationId ?? '';
    const organizationId = Number(value);
    if (
      !/^\d+$/.test(value) ||
      !Number.isInteger(organizationId) ||
      organizationId < 1 ||
      organizationId > 2_147_483_647
    ) {
      throw new BadRequestException('Invalid organization ID');
    }
    await this.organizations.authorize(request.user, organizationId, action);
    return true;
  }
}
