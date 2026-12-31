import { NotFoundException } from '@nestjs/common';
import { AssetRegisterService } from './asset-register.service';

describe('AssetRegisterService', () => {
  const actor = { companyId: 10, companyMembershipId: 20 } as never;
  const assets = {
    findOne: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const access = { getAccessibleEmployeeIds: jest.fn() };
  const service = new AssetRegisterService(assets as never, access as never);

  beforeEach(() => jest.clearAllMocks());

  it('does not disclose an asset from another company', async () => {
    assets.findOne.mockResolvedValue(null);
    await expect(service.get(10, actor, 7)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(assets.findOne).toHaveBeenCalledWith({
      where: { id: 7, company_id: 10 },
    });
  });

  it('does not disclose an asset outside the manager scope', async () => {
    assets.findOne.mockResolvedValue({
      id: 7,
      company_id: 10,
      employee_id: 501,
    });
    access.getAccessibleEmployeeIds.mockResolvedValue([502]);
    await expect(service.get(10, actor, 7)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns an in-scope asset', async () => {
    const asset = { id: 7, company_id: 10, employee_id: 501 };
    assets.findOne.mockResolvedValue(asset);
    access.getAccessibleEmployeeIds.mockResolvedValue([501]);
    await expect(service.get(10, actor, 7)).resolves.toBe(asset);
  });

  it('returns an empty register for an actor without accessible employees', async () => {
    access.getAccessibleEmployeeIds.mockResolvedValue([]);
    await expect(
      service.list(10, actor, { page: 1, limit: 20 }),
    ).resolves.toEqual({
      rows: [],
      total: 0,
      page: 1,
      limit: 20,
      statuses: {},
    });
    expect(assets.createQueryBuilder).not.toHaveBeenCalled();
  });
});
