import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OrganizationEmployeeQueryDto } from '../dto/organization-employee-query.dto';
import { AccessOrganizationsService } from './access-organizations.service';

function setup() {
  const member = {
    id: 5,
    organizationId: 9,
    employeeId: 31,
    employeeNo: 'EMP-031',
    employeeName: 'Amina Juma',
    metadata: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  };
  const qb = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[member], 41]),
  };
  const repository = {
    createQueryBuilder: jest.fn(() => qb),
    find: jest.fn().mockResolvedValue([member]),
  };
  const findOrFail = jest.fn().mockResolvedValue({ id: 9 });
  const service = Object.assign(
    Object.create(AccessOrganizationsService.prototype),
    { findOrFail, organizationEmployeeRepository: repository },
  ) as AccessOrganizationsService;
  return { service, qb, repository, findOrFail };
}

describe('organization employee search', () => {
  it('matches name or number case-insensitively and returns one limited page', async () => {
    const { service, qb, findOrFail } = setup();
    const result = await service.listEmployees(1, 9, {
      search: 'am%',
      page: 2,
      limit: 20,
    });

    expect(findOrFail).toHaveBeenCalledWith(1, 9);
    expect(qb.where).toHaveBeenCalledWith(
      'member.organization_id = :organizationId',
      { organizationId: 9 },
    );
    expect(qb.andWhere).toHaveBeenCalledWith(
      '(member.employee_name ILIKE :term OR member.employee_no ILIKE :term)',
      { term: '%am\\%%' },
    );
    expect(qb.skip).toHaveBeenCalledWith(20);
    expect(qb.take).toHaveBeenCalledWith(20);
    expect(result.data).toEqual([
      expect.objectContaining({
        employee_id: 31,
        employee_no: 'EMP-031',
        employee_name: 'Amina Juma',
      }),
    ]);
    expect(result).toHaveProperty('meta');
  });

  it('keeps returning every member when no search or paging is sent', async () => {
    const { service, repository } = setup();
    const result = await service.listEmployees(1, 9);

    expect(repository.createQueryBuilder).not.toHaveBeenCalled();
    expect(repository.find).toHaveBeenCalled();
    expect(result).not.toHaveProperty('meta');
    expect(result.data).toHaveLength(1);
  });
});

describe('OrganizationEmployeeQueryDto', () => {
  async function errorsFor(query: Record<string, unknown>) {
    const errors = await validate(
      plainToInstance(OrganizationEmployeeQueryDto, query),
    );
    return errors.map((error) => error.property);
  }

  it('needs at least 2 characters after trimming', async () => {
    expect(await errorsFor({ search: ' a ' })).toEqual(['search']);
    expect(await errorsFor({ search: ' am ' })).toEqual([]);
  });

  it('caps the page size at 100', async () => {
    expect(await errorsFor({ limit: '101' })).toEqual(['limit']);
    expect(await errorsFor({ limit: '20', page: '2' })).toEqual([]);
  });
});
