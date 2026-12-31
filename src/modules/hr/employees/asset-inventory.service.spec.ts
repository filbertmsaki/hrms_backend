import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AssetInventoryService } from './asset-inventory.service';
import {
  InventoryAsset,
  InventoryAssetStatus,
} from './entities/inventory-asset.entity';
import { EmployeeAsset } from './entities/employee-asset.entity';
import { BadRequestException } from '@nestjs/common';

describe('AssetInventoryService', () => {
  const actor = {
    companyId: 4,
    companyMembershipId: 9,
    employeeId: 8,
  } as never;
  const inventory = {
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => ({ id: 10, ...value })),
  };
  const employees = { findOne: jest.fn() };
  const categories = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => ({ id: 7, ...value })),
  };
  const batches = {
    findOne: jest.fn(),
    find: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => ({ id: 8, ...value })),
  };
  const issues = {
    findOne: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => ({ id: 20, ...value })),
  };
  const locked = {
    findOne: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn(async (value) => ({ id: 10, ...value })),
  };
  const manager = {
    query: jest.fn().mockResolvedValue([]),
    getRepository: jest.fn((entity) =>
      entity === InventoryAsset
        ? locked
        : entity === EmployeeAsset
          ? issues
          : null,
    ),
  };
  const db = { transaction: jest.fn((callback) => callback(manager)) };
  const access = { assertCanAccessEmployee: jest.fn() };
  const service = new AssetInventoryService(
    inventory as never,
    categories as never,
    batches as never,
    employees as never,
    db as never,
    access as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    employees.findOne.mockResolvedValue({ id: 25, company_id: 4 });
    categories.findOne.mockResolvedValue({
      id: 7,
      company_id: 4,
      name: 'IT equipment',
    });
    batches.findOne.mockResolvedValue({
      id: 8,
      company_id: 4,
      batch_number: 'B-1',
    });
    locked.findOne.mockResolvedValue({
      id: 10,
      company_id: 4,
      tag: 'LT-10',
      name: 'Laptop',
      asset_type: 'laptop',
      status: InventoryAssetStatus.AVAILABLE,
    });
    issues.findOne.mockResolvedValue(null);
  });

  it('creates an available inventory asset without assigning an employee', async () => {
    await expect(
      service.create(4, {
        asset_type: 'laptop',
        name: 'Laptop',
        tag: 'LT-10',
        category_id: 7,
      }),
    ).resolves.toMatchObject({ status: InventoryAssetStatus.AVAILABLE });
    expect(locked.save).toHaveBeenCalledWith(
      expect.objectContaining({ company_id: 4, tag: 'LT-10', category_id: 7 }),
    );
  });

  it('rejects an inventory tag already issued outside the inventory flow', async () => {
    issues.findOne.mockResolvedValue({ id: 5 });
    await expect(
      service.create(4, {
        asset_type: 'laptop',
        name: 'Laptop',
        tag: 'LT-10',
        category_id: 7,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(locked.save).not.toHaveBeenCalled();
  });

  it('rejects a category outside the active company', async () => {
    categories.findOne.mockResolvedValue(null);
    await expect(
      service.create(4, {
        asset_type: 'laptop',
        name: 'Laptop',
        tag: 'LT-10',
        category_id: 7,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('creates company-scoped categories and batches', async () => {
    await expect(
      service.createCategory(4, 'IT equipment'),
    ).resolves.toMatchObject({ company_id: 4, name: 'IT equipment' });
    await expect(service.createBatch(4, 'B-1')).resolves.toMatchObject({
      company_id: 4,
      batch_number: 'B-1',
    });
  });

  it('issues an available asset once to an authorized employee and links its history', async () => {
    await expect(service.issue(4, 10, 25, actor)).resolves.toMatchObject({
      inventory_asset_id: 10,
      employee_id: 25,
    });
    expect(access.assertCanAccessEmployee).toHaveBeenCalled();
    expect(issues.save).toHaveBeenCalledWith(
      expect.objectContaining({
        inventory_asset_id: 10,
        company_id: 4,
        employee_id: 25,
      }),
    );
    expect(locked.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: InventoryAssetStatus.ISSUED }),
    );
  });

  it('rejects an already issued asset and a self-issued asset', async () => {
    locked.findOne.mockResolvedValue({
      id: 10,
      company_id: 4,
      status: InventoryAssetStatus.ISSUED,
    });
    await expect(service.issue(4, 10, 25, actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.issue(4, 10, 8, actor)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('does not expose another company inventory item', async () => {
    locked.findOne.mockResolvedValue(null);
    await expect(service.issue(4, 10, 25, actor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(locked.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 10, company_id: 4 } }),
    );
  });
});
