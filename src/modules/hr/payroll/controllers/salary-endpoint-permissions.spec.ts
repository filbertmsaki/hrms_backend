import { PERMISSIONS_KEY } from '../../../../common/decorators/permissions.decorator';
import { hasPermission } from '../../../../common/utils/permission.util';
import { COMPANY_ROLE_SEEDS } from '../../../roles/company-role-catalog';
import {
  EmployeePayrollController,
  PayrollConfigurationController,
} from './payroll.controllers';

/**
 * Salary amounts must never be reachable through a self-service permission.
 * `onboarding_requests:update` used to unlock these routes, and every
 * employee holds it.
 */
const SALARY_ROUTES: Array<[object, string]> = [
  [EmployeePayrollController.prototype, 'getSalary'],
  [EmployeePayrollController.prototype, 'assignSalary'],
  [EmployeePayrollController.prototype, 'approveSalary'],
  [EmployeePayrollController.prototype, 'listSalaryApprovals'],
  [EmployeePayrollController.prototype, 'listSalaryApprovers'],
  [PayrollConfigurationController.prototype, 'listStructures'],
  [PayrollConfigurationController.prototype, 'getStructure'],
];

const NO_SALARY_ROLES = ['EMPLOYEE', 'MANAGER'];
const SALARY_ROLES = ['COMPANY_ADMIN', 'HR_ADMIN', 'HR_OFFICER'];

function routePermissions(prototype: object, handler: string): string[] {
  const method = (prototype as Record<string, unknown>)[handler];
  const permissions = Reflect.getMetadata(PERMISSIONS_KEY, method as object) as
    | string[]
    | undefined;
  if (!permissions?.length) throw new Error(`${handler} has no permissions`);
  return permissions;
}

function role(name: string) {
  const seed = COMPANY_ROLE_SEEDS.find((item) => item.name === name);
  if (!seed) throw new Error(`Missing role ${name}`);
  return seed;
}

describe('salary endpoint permissions', () => {
  it.each(SALARY_ROUTES)(
    'does not accept onboarding_requests:update (%#)',
    (prototype, handler) => {
      expect(routePermissions(prototype, handler)).not.toContain(
        'onboarding_requests:update',
      );
    },
  );

  it.each(NO_SALARY_ROLES)('%s cannot reach any salary route', (name) => {
    const granted = role(name).permissionNames;
    const reachable = SALARY_ROUTES.filter(([prototype, handler]) =>
      routePermissions(prototype, handler).some((permission) =>
        hasPermission(granted, permission),
      ),
    ).map(([, handler]) => handler);
    expect(reachable).toEqual([]);
  });

  it.each(['HR_ADMIN', 'HR_OFFICER'])(
    '%s cannot approve salaries by default',
    (name) => {
      expect(
        routePermissions(
          EmployeePayrollController.prototype,
          'approveSalary',
        ).some((permission) =>
          hasPermission(role(name).permissionNames, permission),
        ),
      ).toBe(false);
    },
  );

  it.each(SALARY_ROLES)('%s can read and assign salaries', (name) => {
    const granted = role(name).permissionNames;
    for (const handler of [
      'getSalary',
      'assignSalary',
      'listSalaryApprovals',
      'listSalaryApprovers',
    ]) {
      expect(
        routePermissions(EmployeePayrollController.prototype, handler).some(
          (permission) => hasPermission(granted, permission),
        ),
      ).toBe(true);
    }
  });
});
