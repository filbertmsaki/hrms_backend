import { EntityManager } from 'typeorm';
import { AccessGroupDevice } from '../../../../modules/access-control/access-group-devices/entity/access-group-device.entity';
import { AccessGroup } from '../../../../modules/access-control/access-groups/entity/access-group.entity';
import { AccessOrganization } from '../../../../modules/access-control/access-organizations/entity/access-organization.entity';
import { AttendanceDevice } from '../../../../modules/access-control/attendance-devices/entities/attendance-device.entity';
import { Branch } from '../../../../modules/hr/branches/entities/branch.entity';
import { SeedContext } from '../../seed-context';
import { seedAllAccessGroup, seedHqDevice } from './access-control';

const company = { id: 1, name: 'Alliance' };
const context: SeedContext = { dryRun: false, log: jest.fn() };

function managerWith(repositories: Map<unknown, unknown>): EntityManager {
  return {
    getRepository: (entity: unknown) => repositories.get(entity),
  } as unknown as EntityManager;
}

describe('Alliance access control seed', () => {
  it('leaves an existing device unchanged without loading its password', async () => {
    const findOne = jest.fn(async (options: { select?: { id: boolean } }) => {
      if (!options.select?.id || Object.keys(options.select).length !== 1) {
        throw new Error('Device lookup must not load encrypted credentials');
      }
      return { id: 42 };
    });
    const save = jest.fn();
    const id = await seedHqDevice(
      managerWith(new Map([[AttendanceDevice, { findOne, save }]])),
      company,
      context,
    );
    expect(id).toBe(42);
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('creates a missing HQ device on the HQ branch with its fixed login', async () => {
    const save = jest.fn(async (value: object) => ({ ...value, id: 7 }));
    const id = await seedHqDevice(
      managerWith(
        new Map<unknown, unknown>([
          [
            AttendanceDevice,
            {
              findOne: jest.fn().mockResolvedValue(null),
              create: (value: object) => value,
              save,
            },
          ],
          [Branch, { findOne: jest.fn().mockResolvedValue({ id: 5 }) }],
        ]),
      ),
      company,
      context,
    );
    expect(id).toBe(7);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceCode: '255',
        companyId: company.id,
        branchId: 5,
        apiUsername: 'admin',
        ipAddress: '192.168.1.216',
      }),
    );
  });

  it('leaves an existing access group and device link unchanged', async () => {
    const groupSave = jest.fn();
    const linkSave = jest.fn();
    await seedAllAccessGroup(
      managerWith(
        new Map<unknown, unknown>([
          [
            AccessGroup,
            {
              findOne: jest.fn().mockResolvedValue({ id: 3 }),
              save: groupSave,
            },
          ],
          [
            AccessGroupDevice,
            { findOne: jest.fn().mockResolvedValue({ id: 4 }), save: linkSave },
          ],
        ]),
      ),
      company,
      context,
      42,
      { id: 2 } as AccessOrganization,
    );
    expect(groupSave).not.toHaveBeenCalled();
    expect(linkSave).not.toHaveBeenCalled();
  });
});
