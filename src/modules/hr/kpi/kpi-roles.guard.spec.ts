import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import { KpiRolesGuard } from './kpi-roles.guard';

describe('KPI permission guard', () => {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) =>
      key === 'kpi_permissions' ? ['kpi_assignments:create'] : undefined,
    ),
  };
  const guard = new KpiRolesGuard(reflector as unknown as Reflector);
  function context(user?: {
    companyId?: number;
    roles: string[];
    systemRoles?: string[];
    permissions?: string[];
  }) {
    return {
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as unknown as ExecutionContext;
  }
  it('allows a company actor holding the permission on any role', () =>
    expect(
      guard.canActivate(
        context({
          companyId: 7,
          roles: ['TEST'],
          permissions: ['kpi_assignments:create'],
        }),
      ),
    ).toBe(true));
  it('ignores role names without the permission', () => {
    expect(() =>
      guard.canActivate(
        context({
          companyId: 7,
          roles: ['COMPANY_ADMIN'],
          systemRoles: ['COMPANY_ADMIN'],
        }),
      ),
    ).toThrow(ForbiddenException);
  });
  it('rejects a missing permission and missing tenant', () => {
    expect(() =>
      guard.canActivate(
        context({ companyId: 7, roles: ['EMPLOYEE'], permissions: [] }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        context({ roles: ['X'], permissions: ['kpi_assignments:create'] }),
      ),
    ).toThrow(ForbiddenException);
    expect(() => guard.canActivate(context())).toThrow(ForbiddenException);
  });
  it('hides KPI endpoints when the rollout switch is off', () => {
    const previous = process.env.KPI_ENABLED;
    process.env.KPI_ENABLED = 'false';
    try {
      expect(() =>
        guard.canActivate(
          context({
            companyId: 7,
            roles: ['X'],
            permissions: ['kpi_assignments:create'],
          }),
        ),
      ).toThrow(NotFoundException);
    } finally {
      if (previous === undefined) delete process.env.KPI_ENABLED;
      else process.env.KPI_ENABLED = previous;
    }
  });
});
