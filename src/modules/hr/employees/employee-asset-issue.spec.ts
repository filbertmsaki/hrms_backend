import { ConflictException, ForbiddenException } from '@nestjs/common';
import { EmployeesService } from './employees.service';

describe('EmployeesService asset issue', () => {
  const actor = { companyId: 10, companyMembershipId: 20 } as never;
  const assets = {
    findOne: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => ({ id: 88, ...value })),
  };
  const query = jest.fn().mockResolvedValue([]);
  const service = Object.create(EmployeesService.prototype) as EmployeesService;

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(service, {
      findEmployeeByIdOrFail: jest
        .fn()
        .mockResolvedValue({ id: 501, company_id: 10 }),
      hrAccessService: { assertCanAccessEmployee: jest.fn() },
      dataSource: {
        transaction: jest.fn((callback) =>
          callback({ getRepository: () => assets, query }),
        ),
      },
    });
  });

  it('serializes duplicate-tag checks before recording a direct issue', async () => {
    assets.findOne.mockResolvedValue(null);
    const result = await service.createEmployeeAsset(
      10,
      501,
      {
        asset_type: 'laptop',
        asset_label: 'Laptop',
        asset_identifier: 'TAG-1',
      },
      actor,
    );
    expect(query).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock($1, hashtext($2))',
      [10, 'TAG-1'],
    );
    expect(assets.save).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 10,
        employee_id: 501,
        asset_identifier: 'TAG-1',
        status: 'ACTIVE',
      }),
    );
    expect(result.id).toBe(88);
  });

  it('rejects a duplicate company tag without issuing another asset', async () => {
    assets.findOne.mockResolvedValue({ id: 7 });
    await expect(
      service.createEmployeeAsset(
        10,
        501,
        {
          asset_type: 'laptop',
          asset_label: 'Laptop',
          asset_identifier: 'TAG-1',
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(assets.save).not.toHaveBeenCalled();
  });

  it('does not let an employee issue an asset to themselves', async () => {
    await expect(
      service.createEmployeeAsset(
        10,
        501,
        {
          asset_type: 'laptop',
          asset_label: 'Laptop',
        },
        { companyId: 10, companyMembershipId: 20, employeeId: 501 } as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(assets.save).not.toHaveBeenCalled();
  });
});
