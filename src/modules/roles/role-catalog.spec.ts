import { PERMISSION_SEEDS } from '../permissions/permission-catalog';
import { PLATFORM_ROLE_SEEDS } from './platform-role-catalog';
import {
  COMPANY_ROLE_SEEDS,
  PAYROLL_APPROVE_PERMISSIONS,
  PAYROLL_PREPARE_PERMISSIONS,
  PAYROLL_READ_PERMISSIONS,
} from './company-role-catalog';

describe('authorization seed catalog', () => {
  it('defines every permission used by the seeded roles', () => {
    const names = new Set(
      PERMISSION_SEEDS.map((permission) => permission.name),
    );
    const missing = [...PLATFORM_ROLE_SEEDS, ...COMPANY_ROLE_SEEDS].flatMap(
      (role) =>
        role.permissionNames
          .filter((name) => !names.has(name))
          .map((name) => `${role.name}: ${name}`),
    );
    expect(missing).toEqual([]);
  });

  it('keeps reach out of company role permissions', () => {
    const scopes = ['self', 'team', 'department', 'branch', 'company'];
    for (const seed of COMPANY_ROLE_SEEDS) {
      expect(
        seed.permissionNames.filter((name) => name.startsWith('data_scope:')),
      ).toEqual([]);
      expect(scopes).toContain(seed.defaultScope);
    }
  });
});

describe('segregation of duties in company roles', () => {
  const role = (name: string) => {
    const seed = COMPANY_ROLE_SEEDS.find((entry) => entry.name === name);
    if (!seed) throw new Error(`missing role ${name}`);
    return new Set(seed.permissionNames);
  };

  it('gives payroll and staff-loan approval only to PAYROLL_APPROVER', () => {
    const holders = COMPANY_ROLE_SEEDS.flatMap((seed) =>
      seed.permissionNames
        .filter((name) => PAYROLL_APPROVE_PERMISSIONS.includes(name))
        .map((name) => `${seed.name}: ${name}`),
    ).filter((entry) => !entry.startsWith('PAYROLL_APPROVER:'));
    expect(holders).toEqual([]);
  });

  it('never combines payroll preparation and approval in one role', () => {
    const preparerOnly = PAYROLL_PREPARE_PERMISSIONS.filter(
      (name) => !PAYROLL_READ_PERMISSIONS.includes(name),
    );
    for (const seed of COMPANY_ROLE_SEEDS) {
      const granted = new Set(seed.permissionNames);
      const prepares = preparerOnly.some((name) => granted.has(name));
      const approves = PAYROLL_APPROVE_PERMISSIONS.some((name) =>
        granted.has(name),
      );
      expect({ role: seed.name, conflict: prepares && approves }).toEqual({
        role: seed.name,
        conflict: false,
      });
    }
  });

  it('keeps PAYROLL_APPROVER read-only outside its approval stages', () => {
    const approver = role('PAYROLL_APPROVER');
    for (const name of PAYROLL_PREPARE_PERMISSIONS) {
      if (PAYROLL_READ_PERMISSIONS.includes(name)) continue;
      expect(approver.has(name)).toBe(false);
    }
    for (const name of PAYROLL_APPROVE_PERMISSIONS) {
      expect(approver.has(name)).toBe(true);
    }
  });

  it('keeps role-permission administration away from HR roles', () => {
    for (const name of ['HR_ADMIN', 'HR_OFFICER']) {
      expect(role(name).has('roles:assign-permission')).toBe(false);
      expect(role(name).has('roles:revoke-permission')).toBe(false);
    }
  });

  it('lets an HR officer prepare enrollment and read the setup it inherits', () => {
    const officer = role('HR_OFFICER');
    expect([...officer]).toEqual(
      expect.arrayContaining([
        'payroll:profiles',
        'payroll:profiles-read',
        'payroll:config-read',
      ]),
    );
    expect(officer.has('payroll:config')).toBe(false);
    expect(officer.has('payroll:activate')).toBe(false);
  });

  it('keeps leave policy overrides with HR managers, not officers', () => {
    expect(role('HR_OFFICER').has('leave_requests:override')).toBe(false);
    expect(role('HR_ADMIN').has('leave_requests:override')).toBe(true);
  });

  it('lets only company administrators decide if HR may record their own leave', () => {
    const permission = 'leave_requests:hr_record_settings';
    expect(role('COMPANY_ADMIN').has(permission)).toBe(true);
    for (const seed of COMPANY_ROLE_SEEDS)
      if (seed.name !== 'COMPANY_ADMIN')
        expect(seed.permissionNames).not.toContain(permission);
  });

  it('lists each permission once per role', () => {
    for (const seed of COMPANY_ROLE_SEEDS) {
      expect(new Set(seed.permissionNames).size).toBe(
        seed.permissionNames.length,
      );
    }
  });
});
