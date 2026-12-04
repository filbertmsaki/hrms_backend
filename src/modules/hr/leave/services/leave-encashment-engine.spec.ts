import { BadRequestException } from '@nestjs/common';
import { LeaveEncashmentCalculatorService } from './leave-encashment-calculator.service';

function qbReturning(value: unknown) {
  const qb = {
    where: () => qb,
    andWhere: () => qb,
    orderBy: () => qb,
    addOrderBy: () => qb,
    getOne: () => Promise.resolve(value),
  };
  return qb;
}

function calculator(
  compensation: unknown,
  profile: unknown = { currency: 'TZS' },
) {
  const instance = Object.create(
    LeaveEncashmentCalculatorService.prototype,
  ) as LeaveEncashmentCalculatorService;
  Object.assign(instance, {
    dataSource: {
      manager: {
        getRepository: (entity: { name?: string }) =>
          entity.name === 'EmployeeCompensationVersion'
            ? { createQueryBuilder: () => qbReturning(compensation) }
            : { findOne: () => Promise.resolve(profile) },
      },
    },
  });
  return instance;
}

describe('LeaveEncashmentCalculatorService', () => {
  const compensation = {
    id: 3,
    baseSalary: '2600000.00',
    currency: 'TZS',
    componentOverrides: {
      HOUSING: { amount: '520000' },
      OLD: { amount: '100000', excluded: true },
    },
  };

  it('prices days from basic salary ÷ divisor', async () => {
    const result = await calculator(compensation).calculate({
      companyId: 1,
      employeeId: 2,
      policyType: {
        encashment_rate_divisor: '26',
        encashment_salary_basis: 'basic',
      },
      days: 3,
      asOf: '2026-12-31',
    });
    expect(result).toMatchObject({
      salary_basis: 'basic',
      salary_amount: 2600000,
      daily_rate: 100000,
      amount: 300000,
      currency: 'TZS',
    });
  });

  it('adds non-excluded recurring components for a gross basis', async () => {
    const result = await calculator(compensation).calculate({
      companyId: 1,
      employeeId: 2,
      policyType: {
        encashment_rate_divisor: '26',
        encashment_salary_basis: 'gross',
      },
      days: 1,
      asOf: '2026-12-31',
    });
    expect(result.salary_amount).toBe(3120000);
    expect(result.amount).toBe(120000);
  });

  it('refuses to guess a missing divisor or salary', async () => {
    await expect(
      calculator(compensation).calculate({
        companyId: 1,
        employeeId: 2,
        policyType: {
          encashment_rate_divisor: null,
          encashment_salary_basis: 'basic',
        },
        days: 1,
        asOf: '2026-12-31',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      calculator(null).calculate({
        companyId: 1,
        employeeId: 2,
        policyType: {
          encashment_rate_divisor: '26',
          encashment_salary_basis: 'basic',
        },
        days: 1,
        asOf: '2026-12-31',
      }),
    ).rejects.toThrow('No effective compensation');
  });
});
