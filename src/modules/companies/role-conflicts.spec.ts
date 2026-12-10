import type { EntityManager } from 'typeorm';
import { COMPANY_ROLE_SEEDS } from '../roles/company-role-catalog';
import { CompanyUserPermission } from './entities/company-user-permission.entity';
import {
  evaluateRoleConflicts,
  getRoleAssignmentWarnings,
  type RoleForPolicy,
} from './role-conflicts';

const seed = (
  name: string,
  extra: Partial<RoleForPolicy> = {},
): RoleForPolicy => {
  const role = COMPANY_ROLE_SEEDS.find((entry) => entry.name === name);
  if (!role) throw new Error(`missing ${name}`);
  return { name, permissions: role.permissionNames, ...extra };
};

const managerWith = (
  current: Array<{
    name: string;
    permissions: string[];
    role_id: number;
    valid_from?: string | null;
    valid_to?: string | null;
  }>,
  direct: string[] = [],
) =>
  ({
    getRepository: (entity: unknown) => ({
      find: jest.fn().mockResolvedValue(
        entity === CompanyUserPermission
          ? direct.map((name, index) => ({
              permission: { id: index + 1, name },
            }))
          : current.map((entry) => ({
              role_id: entry.role_id,
              valid_from: entry.valid_from ?? null,
              valid_to: entry.valid_to ?? null,
              role: {
                name: entry.name,
                permissions: entry.permissions.map((name) => ({ name })),
              },
            })),
      ),
    }),
  }) as unknown as EntityManager;

describe('segregation of duties', () => {
  it('accepts every system role on its own', () => {
    for (const role of COMPANY_ROLE_SEEDS) {
      expect({
        role: role.name,
        conflicts: evaluateRoleConflicts([seed(role.name)]),
      }).toEqual({ role: role.name, conflicts: [] });
    }
  });

  it('reports payroll preparation and approval as an advisory finding', () => {
    const conflicts = evaluateRoleConflicts([
      seed('PAYROLL_OFFICER'),
      seed('PAYROLL_APPROVER'),
    ]);
    expect(conflicts).toEqual([
      expect.objectContaining({
        rule: 'payroll-maker-checker',
        severity: 'warning',
      }),
    ]);
    expect(conflicts[0].message).toContain('Payroll Officer');
    expect(conflicts[0].message).toContain('Payroll Approver');
  });

  it('reports a custom role that carries both payroll sides', () => {
    const conflicts = evaluateRoleConflicts([
      {
        name: 'PAYROLL_ALL',
        permissions: ['payroll:runs', 'payroll:runs-approve'],
      },
    ]);
    expect(conflicts[0]).toMatchObject({
      rule: 'payroll-maker-checker',
      severity: 'warning',
      roles: ['PAYROLL_ALL'],
    });
  });

  it('allows preparer and approver in windows that do not overlap', () => {
    expect(
      evaluateRoleConflicts([
        seed('PAYROLL_OFFICER', { validTo: '2026-12-31' }),
        seed('PAYROLL_APPROVER', { validFrom: '2027-01-01' }),
      ]),
    ).toEqual([]);
  });

  it('reports system admin and auditor combinations for review', () => {
    const rules = (names: string[]) =>
      evaluateRoleConflicts(names.map((name) => seed(name))).map((c) => c.rule);
    expect(rules(['SYSTEM_ADMIN', 'HR_OFFICER'])).toContain(
      'system-admin-separation',
    );
    expect(rules(['AUDITOR', 'HR_OFFICER'])).toContain('auditor-independence');
    expect(rules(['AUDITOR', 'EMPLOYEE', 'VIEWER'])).toEqual([]);
  });

  it('only warns for HR officer + payroll officer', () => {
    expect(
      evaluateRoleConflicts([seed('HR_OFFICER'), seed('PAYROLL_OFFICER')]),
    ).toEqual([
      expect.objectContaining({
        rule: 'hr-and-payroll-preparer',
        severity: 'warning',
      }),
    ]);
  });

  it('returns a warning when an assignment gives a preparer the approver role', async () => {
    const officer = seed('PAYROLL_OFFICER');
    await expect(
      getRoleAssignmentWarnings(
        managerWith([
          { name: officer.name, permissions: officer.permissions, role_id: 1 },
        ]),
        5,
        [{ ...seed('PAYROLL_APPROVER'), roleId: 2 }],
      ),
    ).resolves.toEqual([
      expect.objectContaining({
        rule: 'payroll-maker-checker',
        severity: 'warning',
      }),
    ]);
  });

  it('ignores expired assignments and returns warnings', async () => {
    const approver = seed('PAYROLL_APPROVER');
    const hr = seed('HR_OFFICER');
    const warnings = await getRoleAssignmentWarnings(
      managerWith([
        {
          name: approver.name,
          permissions: approver.permissions,
          role_id: 2,
          valid_to: '2020-01-01',
        },
        { name: hr.name, permissions: hr.permissions, role_id: 3 },
      ]),
      5,
      [{ ...seed('PAYROLL_OFFICER'), roleId: 1 }],
    );
    expect(warnings.map((w) => w.rule)).toEqual(['hr-and-payroll-preparer']);
  });

  it('returns a warning when a direct approval grant overlaps a preparer role', async () => {
    await expect(
      getRoleAssignmentWarnings(
        managerWith([], ['payroll:salary-approve']),
        5,
        [{ ...seed('PAYROLL_OFFICER'), roleId: 1 }],
      ),
    ).resolves.toEqual([
      expect.objectContaining({
        rule: 'payroll-maker-checker',
        severity: 'warning',
      }),
    ]);
  });

  it('omits findings unrelated to a new assignment', async () => {
    const officer = seed('PAYROLL_OFFICER');
    const approver = seed('PAYROLL_APPROVER');
    await expect(
      getRoleAssignmentWarnings(
        managerWith([
          { name: officer.name, permissions: officer.permissions, role_id: 1 },
          {
            name: approver.name,
            permissions: approver.permissions,
            role_id: 2,
          },
        ]),
        5,
        [{ ...seed('VIEWER'), roleId: 9 }],
      ),
    ).resolves.toEqual([]);
  });
});
