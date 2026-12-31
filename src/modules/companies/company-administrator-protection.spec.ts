import type { EntityManager } from 'typeorm';
import { assertCompanyAdministrationPreserved } from './company-administrator-protection';
import { todayIsoDate } from '../../common/utils/access-grants.util';

const permissionNames = [
  'company_users:read',
  'company_users:update',
  'roles:read',
];

function administrator(
  id: number,
  window?: { valid_from?: string; valid_to?: string },
) {
  return {
    id,
    company_id: 9,
    role_assignments: [
      {
        ...window,
        role: {
          name: 'COMPANY_ADMIN',
          company_id: 9,
          default_scope_type: 'company',
          permissions: permissionNames.map((name) => ({
            name,
            scope: 'company',
          })),
        },
      },
    ],
  };
}

function managerWith(
  ...members: ReturnType<typeof administrator>[]
): EntityManager {
  return {
    getRepository: () => ({ find: async () => members }),
  } as unknown as EntityManager;
}

describe('administrator continuity', () => {
  const today = todayIsoDate();
  const nextDay = new Date();
  nextDay.setDate(nextDay.getDate() + 1);
  const tomorrow = todayIsoDate(nextDay);

  it('blocks an end date that would leave no administrator', async () => {
    await expect(
      assertCompanyAdministrationPreserved(
        managerWith(administrator(1, { valid_to: today })),
        9,
        [1],
      ),
    ).rejects.toThrow(/expiry.*administrator/i);
  });

  it('accepts a scheduled handoff with no gap', async () => {
    await expect(
      assertCompanyAdministrationPreserved(
        managerWith(
          administrator(1, { valid_to: today }),
          administrator(2, { valid_from: tomorrow }),
        ),
        9,
        [1],
      ),
    ).resolves.toBeUndefined();
  });
});
