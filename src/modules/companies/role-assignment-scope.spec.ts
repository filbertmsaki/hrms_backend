import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import {
  hasRoleAssignmentScope,
  normalizeRoleAssignmentScope,
} from './role-assignment-scope';

const manager = (count: number) =>
  ({
    getRepository: () => ({ count: jest.fn().mockResolvedValue(count) }),
  }) as unknown as EntityManager;

const actor = (permissions: string[]): AuthenticatedUser => ({
  id: 9,
  email: 'admin@example.test',
  scope: 'company',
  userType: 'COMPANY_USER',
  companyId: 1,
  companyMembershipId: 3,
  roles: ['SYSTEM_ADMIN'],
  permissions,
});

describe('role assignment scope', () => {
  it('treats an empty body as "leave scope unchanged"', () => {
    expect(hasRoleAssignmentScope(undefined)).toBe(false);
    expect(hasRoleAssignmentScope({})).toBe(false);
    expect(hasRoleAssignmentScope({ valid_to: null })).toBe(true);
  });

  it('normalizes a branch scope with dates and reason', async () => {
    await expect(
      normalizeRoleAssignmentScope(
        manager(2),
        1,
        {
          scope_type: 'branch',
          scope_ids: [4, 5, 4],
          valid_from: '2026-12-01',
          valid_to: '2027-03-31T00:00:00.000Z',
          reason: '  cover  ',
        },
        actor(['data_scope:company']),
      ),
    ).resolves.toEqual({
      scope_type: 'branch',
      scope_ids: [4, 5],
      valid_from: '2026-12-01',
      valid_to: '2027-03-31',
      reason: 'cover',
    });
  });

  it('rejects ids for scopes that do not take ids', async () => {
    await expect(
      normalizeRoleAssignmentScope(
        manager(1),
        1,
        { scope_type: 'team', scope_ids: [1] },
        actor(['data_scope:company']),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects branches from another company', async () => {
    await expect(
      normalizeRoleAssignmentScope(
        manager(1),
        1,
        { scope_type: 'branch', scope_ids: [1, 2] },
        actor(['data_scope:company']),
      ),
    ).rejects.toThrow('Unknown branch');
  });

  it('rejects an inverted validity window', async () => {
    await expect(
      normalizeRoleAssignmentScope(
        manager(0),
        1,
        { valid_from: '2027-01-02', valid_to: '2027-01-01' },
        actor(['data_scope:company']),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stops an actor from handing out a reach they do not hold', async () => {
    await expect(
      normalizeRoleAssignmentScope(
        manager(0),
        1,
        { scope_type: 'company' },
        actor(['data_scope:branch']),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
