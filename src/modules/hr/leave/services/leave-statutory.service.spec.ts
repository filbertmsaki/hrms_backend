import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { LeaveStatutoryService } from './leave-statutory.service';

function service(env: Record<string, string> = {}) {
  const instance = Object.create(
    LeaveStatutoryService.prototype,
  ) as LeaveStatutoryService & Record<string, unknown>;
  Object.assign(instance, {
    configService: { get: (key: string) => env[key] },
  });
  return instance;
}

describe('LeaveStatutoryService.validateRuleSettings', () => {
  it('accepts a complete sick-leave rule', () => {
    expect(() =>
      service().validateRuleSettings({
        rule_type: 'sick_leave',
        leave_type_id: 3,
        settings: {
          reference_period_months: 36,
          stages: [
            { days: 63, pay_percent: 100 },
            { days: 63, pay_percent: 50 },
          ],
        },
      }),
    ).not.toThrow();
  });

  it('rejects missing values instead of inventing them', () => {
    expect(() =>
      service().validateRuleSettings({
        rule_type: 'annual_leave',
        leave_type_id: null,
        settings: {},
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      service().validateRuleSettings({
        rule_type: 'sick_leave',
        leave_type_id: 3,
        settings: {
          reference_period_months: 36,
          stages: [{ days: 5, pay_percent: 150 }],
        },
      }),
    ).toThrow('pay_percent');
  });
});

describe('LeaveStatutoryService.sickPayBreakdown', () => {
  it('counts earlier sick days first, then splits this request into stages', async () => {
    const instance = service();
    const stages = [
      { days: 63, pay_percent: 100 },
      { days: 63, pay_percent: 50 },
    ];
    Object.assign(instance, {
      ruleFor: jest.fn().mockResolvedValue({
        set: { id: 9 },
        rule: { leave_type_id: 3 },
        settings: { reference_period_months: 36, stages },
      }),
      dataSource: {
        manager: {
          getRepository: () => ({
            find: () => Promise.resolve([]),
            createQueryBuilder: () => {
              const qb = {
                select: () => qb,
                where: () => qb,
                andWhere: () => qb,
                getRawOne: () => Promise.resolve({ days: '60' }),
              };
              return qb;
            },
          }),
        },
      },
    });
    const result = await instance.sickPayBreakdown(
      10,
      { id: 1, company_id: 10 },
      3,
      { id: 5, start_date: '2026-11-01', total_days: '10' },
    );
    expect(result?.bands).toEqual([
      { days: 3, pay_percent: 100 },
      { days: 7, pay_percent: 50 },
    ]);
    expect(result?.rule_set_id).toBe(9);
  });

  describe('service requirement', () => {
    const withRule = (earlierDays: string, balances: unknown[] = []) => {
      const instance = service();
      const qb = {
        select: () => qb,
        where: () => qb,
        andWhere: () => qb,
        getRawOne: () => Promise.resolve({ days: earlierDays }),
      };
      Object.assign(instance, {
        ruleFor: jest.fn().mockResolvedValue({
          set: { id: 9 },
          rule: { leave_type_id: 3 },
          settings: {
            reference_period_months: 36,
            eligibility_months: 6,
            stages: [
              { days: 63, pay_percent: 100 },
              { days: 63, pay_percent: 50 },
            ],
          },
        }),
        dataSource: {
          manager: {
            getRepository: () => ({
              find: () => Promise.resolve(balances),
              createQueryBuilder: () => qb,
            }),
          },
        },
      });
      return instance;
    };
    const employee = { id: 1, company_id: 10, hire_date: '2026-05-10' };
    const request = (dates: string[]) => ({
      id: 5,
      start_date: dates[0],
      total_days: String(dates.length),
      calculation_snapshot: { included_dates: dates },
    });

    it('leaves sick days before six months of service unpaid', async () => {
      const result = await withRule('0').sickPayBreakdown(
        10,
        employee,
        3,
        request(['2026-09-01', '2026-09-02']),
      );
      expect(result?.bands).toEqual([{ days: 2, pay_percent: 0 }]);
    });

    it('pays from the day the service is reached within one request', async () => {
      const result = await withRule('0').sickPayBreakdown(
        10,
        employee,
        3,
        request(['2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11']),
      );
      expect(result?.bands).toEqual([
        { days: 2, pay_percent: 0 },
        { days: 2, pay_percent: 100 },
      ]);
    });

    it('does not hold back pay when no hire date is recorded', async () => {
      const result = await withRule('0').sickPayBreakdown(
        10,
        { id: 1, company_id: 10 },
        3,
        request(['2026-09-01']),
      );
      expect(result?.bands).toEqual([{ days: 1, pay_percent: 100 }]);
    });

    describe('sick days from an imported balance', () => {
      const longServing = { id: 1, company_id: 10, hire_date: '2015-01-01' };
      const dates = ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04'];

      it('count before this request, with earlier requests', async () => {
        // 46 imported + 15 requested = 61 taken: 2 full-pay days are left.
        const result = await withRule('15', [
          { fiscal_year: '2026', adjusted_days: '-46.00' },
        ]).sickPayBreakdown(10, longServing, 3, request(dates));
        expect(result?.bands).toEqual([
          { days: 2, pay_percent: 100 },
          { days: 2, pay_percent: 50 },
        ]);
      });

      it('count when imported into the current leave year', async () => {
        const result = await withRule('0', [
          { fiscal_year: '2027', adjusted_days: '-124.50' },
        ]).sickPayBreakdown(10, longServing, 3, request(dates));
        expect(result?.bands).toEqual([
          { days: 1.5, pay_percent: 50 },
          { days: 2.5, pay_percent: 0 },
        ]);
      });

      it('ignore added days and years outside the period', async () => {
        const result = await withRule('0', [
          { fiscal_year: '2026', adjusted_days: '20.00' },
          { fiscal_year: '2023', adjusted_days: '-100.00' },
          { fiscal_year: '2028', adjusted_days: '-100.00' },
        ]).sickPayBreakdown(10, longServing, 3, request(dates));
        expect(result?.bands).toEqual([{ days: 4, pay_percent: 100 }]);
      });
    });

    it('reports the period entitlement only once service is reached', async () => {
      const instance = withRule('0');
      await expect(
        instance.sickCycle(10, employee, 3, '2026-11-09'),
      ).resolves.toEqual({ statutoryDays: null, windowStart: '2023-11-09' });
      await expect(
        instance.sickCycle(10, employee, 3, '2026-11-10'),
      ).resolves.toEqual({ statutoryDays: 126, windowStart: '2023-11-10' });
      await expect(
        instance.sickCycle(10, employee, 4, '2026-11-10'),
      ).resolves.toBeNull();
    });
  });

  it('returns nothing when no rule governs the leave type', async () => {
    const instance = service();
    Object.assign(instance, { ruleFor: jest.fn().mockResolvedValue(null) });
    await expect(
      instance.sickPayBreakdown(10, { id: 1, company_id: 10 }, 3, {
        id: 5,
        start_date: '2026-11-01',
        total_days: '2',
      }),
    ).resolves.toBeNull();
  });
});

describe('LeaveStatutoryService.familyLeaveIssues', () => {
  it('limits paternity days and the window after birth', async () => {
    const instance = service();
    Object.assign(instance, {
      ruleFor: jest.fn((_c, _e, type: string) =>
        Promise.resolve(
          type === 'paternity_leave'
            ? {
                set: { id: 2, name: 'Test set' },
                rule: { leave_type_id: 8 },
                settings: { days: 3, within_days_of_birth: 7 },
              }
            : null,
        ),
      ),
    });
    const ok = await instance.familyLeaveIssues(
      10,
      { id: 1, company_id: 10 },
      8,
      {
        start_date: '2026-11-05',
        total_days: 3,
        event_date: '2026-11-01',
      },
    );
    expect(ok).toEqual([]);
    const issues = await instance.familyLeaveIssues(
      10,
      { id: 1, company_id: 10 },
      8,
      {
        start_date: '2026-11-20',
        total_days: 5,
        event_date: '2026-11-01',
      },
    );
    expect(issues.join(' ')).toContain('limited to 3 day(s)');
    expect(issues.join(' ')).toContain('within 7 day(s)');
    const missing = await instance.familyLeaveIssues(
      10,
      { id: 1, company_id: 10 },
      8,
      {
        start_date: '2026-11-05',
        total_days: 1,
      },
    );
    expect(missing.join(' ')).toContain('date of birth');
  });
});

describe('activation guard', () => {
  it('refuses unverified sets and test sets in production', async () => {
    const actor = {
      companyMembershipId: 4,
      permissions: ['leave_statutory:approve'],
    } as unknown as AuthenticatedUser;
    const makeManager = (set: Record<string, unknown>) => ({
      getRepository: () => ({
        findOne: jest.fn().mockResolvedValue(set),
        find: jest.fn().mockResolvedValue([]),
        save: jest.fn(),
      }),
    });
    const run = (env: Record<string, string>, set: Record<string, unknown>) => {
      const instance = service(env);
      Object.assign(instance, {
        dataSource: {
          transaction: (fn: (m: unknown) => unknown) => fn(makeManager(set)),
        },
      });
      return instance.activateRuleSet(
        10,
        1,
        { effective_from: '2026-12-01' },
        actor,
      );
    };
    await expect(
      run(
        {},
        {
          id: 1,
          status: 'draft',
          verification_status: 'unverified',
          is_test_configuration: false,
        },
      ),
    ).rejects.toThrow('legal verification');
    await expect(
      run(
        { APP_ENV: 'production' },
        {
          id: 1,
          status: 'draft',
          verification_status: 'unverified',
          is_test_configuration: true,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
