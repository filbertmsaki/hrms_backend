import type { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import {
  buildAccessGrant,
  isAssignmentActive,
  narrowActorToPermissions,
  narrowActorToRolesOrPermissions,
  widestScope,
} from './access-grants.util';

const managerGrant = buildAccessGrant({
  roleName: 'MANAGER',
  permissions: [
    'manager_team:read',
    'leave_requests:approve',
    'data_scope:department',
  ],
  scopeType: null,
  scopeIds: null,
});
const timeGrant = buildAccessGrant({
  roleName: 'TIME_OFFICER',
  permissions: ['attendance_processing:execute', 'data_scope:company'],
  scopeType: null,
  scopeIds: null,
});

const actor = (grants = [managerGrant, timeGrant]): AuthenticatedUser => ({
  id: 1,
  email: 'a@example.test',
  scope: 'company',
  userType: 'COMPANY_USER',
  companyId: 1,
  companyMembershipId: 1,
  roles: grants.map((grant) => grant.role!),
  permissions: [
    'manager_team:read',
    'leave_requests:approve',
    'attendance_processing:execute',
    'data_scope:department',
    'data_scope:company',
  ],
  grants,
});

describe('access grants', () => {
  it('narrows by default', () => {
    const narrowed = narrowActorToPermissions(actor(), [
      'leave_requests:approve',
    ]);
    expect(narrowed.permissions).not.toContain('data_scope:company');
  });

  describe('permission matching', () => {
    it('does not let one role widen another role’s actions', () => {
      const narrowed = narrowActorToPermissions(actor(), [
        'leave_requests:approve',
      ]);
      expect(narrowed.permissions).toContain('data_scope:department');
      expect(narrowed.permissions).not.toContain('data_scope:company');
      // Feature permissions are untouched.
      expect(narrowed.permissions).toContain('attendance_processing:execute');
    });

    it('keeps the wide scope for the role that grants the route', () => {
      const narrowed = narrowActorToPermissions(actor(), [
        'attendance_processing:execute',
      ]);
      expect(narrowed.permissions).toContain('data_scope:company');
      expect(narrowed.permissions).not.toContain('data_scope:department');
    });

    it('unions scopes when several roles grant the route', () => {
      const both = buildAccessGrant({
        roleName: 'HR_OFFICER',
        permissions: ['leave_requests:approve', 'data_scope:company'],
        scopeType: null,
        scopeIds: null,
      });
      const narrowed = narrowActorToPermissions(actor([managerGrant, both]), [
        'leave_requests:approve',
      ]);
      expect(narrowed.permissions).toEqual(
        expect.arrayContaining(['data_scope:department', 'data_scope:company']),
      );
    });

    it('uses an explicit assignment scope and ids over the role default', () => {
      const branchOfficer = buildAccessGrant({
        roleName: 'HR_OFFICER',
        permissions: ['employees:update', 'data_scope:company'],
        scopeType: 'branch',
        scopeIds: [7, 9],
      });
      const narrowed = narrowActorToPermissions(actor([branchOfficer]), [
        'employees:update',
      ]);
      expect(narrowed.permissions).toContain('data_scope:branch');
      expect(narrowed.permissions).not.toContain('data_scope:company');
      expect(narrowed.scopeOverrides?.branchIds).toEqual([7, 9]);
    });

    it('keeps the narrower grant when both permissions are required', () => {
      const narrowed = narrowActorToPermissions(
        actor(),
        ['leave_requests:approve', 'attendance_processing:execute'],
        true,
      );
      expect(narrowed.permissions).toContain('data_scope:department');
      expect(narrowed.permissions).not.toContain('data_scope:company');
    });

    it('carries separate scope groups for required permissions with different reach', () => {
      const second = {
        ...timeGrant,
        scopes: ['branch' as const],
        branchIds: [9],
      };
      const narrowed = narrowActorToPermissions(
        actor([managerGrant, second]),
        ['leave_requests:approve', 'attendance_processing:execute'],
        true,
      );
      expect(narrowed.permissionScopeGroups).toEqual([
        [managerGrant],
        [second],
      ]);
      expect(
        narrowed.permissions.filter((permission) =>
          permission.startsWith('data_scope:'),
        ),
      ).toEqual([]);
    });

    it('falls back to membership access rows when any grant lacks ids', () => {
      const explicit = buildAccessGrant({
        roleName: 'HR_OFFICER',
        permissions: ['employees:update'],
        scopeType: 'branch',
        scopeIds: [7],
      });
      const implicit = buildAccessGrant({
        roleName: 'MANAGER',
        permissions: ['employees:update', 'data_scope:branch'],
        scopeType: null,
        scopeIds: null,
      });
      const narrowed = narrowActorToPermissions(actor([explicit, implicit]), [
        'employees:update',
      ]);
      expect(narrowed.scopeOverrides?.branchIds).toBeUndefined();
    });

    it('narrows KPI routes authorized by role name', () => {
      const narrowed = narrowActorToRolesOrPermissions(
        actor(),
        ['MANAGER'],
        [],
      );
      expect(narrowed.permissions).toContain('data_scope:department');
      expect(narrowed.permissions).not.toContain('data_scope:company');
    });

    it('leaves the actor unchanged when no role grants the permission', () => {
      const user = actor();
      expect(narrowActorToPermissions(user, ['payroll:runs'])).toBe(user);
    });

    it('supports a team scope for line managers', () => {
      const lineManager = buildAccessGrant({
        roleName: 'MANAGER',
        permissions: ['leave_requests:approve', 'data_scope:department'],
        scopeType: 'team',
        scopeIds: null,
      });
      const narrowed = narrowActorToPermissions(actor([lineManager]), [
        'leave_requests:approve',
      ]);
      expect(narrowed.permissions).toContain('data_scope:team');
      expect(narrowed.permissions).not.toContain('data_scope:department');
    });
  });

  it('treats validity dates as inclusive and open-ended when empty', () => {
    expect(isAssignmentActive({}, '2026-12-02')).toBe(true);
    expect(
      isAssignmentActive(
        { valid_from: '2026-12-02', valid_to: '2026-12-02' },
        '2026-12-02',
      ),
    ).toBe(true);
    expect(isAssignmentActive({ valid_to: '2026-12-01' }, '2026-12-02')).toBe(
      false,
    );
    expect(isAssignmentActive({ valid_from: '2026-12-03' }, '2026-12-02')).toBe(
      false,
    );
  });

  it('reports the widest scope', () => {
    expect(widestScope([managerGrant, timeGrant])).toBe('company');
    expect(widestScope([managerGrant])).toBe('department');
    expect(widestScope([])).toBeNull();
  });
});
