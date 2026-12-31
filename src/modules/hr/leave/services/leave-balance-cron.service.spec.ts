import { LeaveBalanceCronService } from './leave-balance-cron.service';
import { LeaveBalanceService } from './leave-balance.service';
import type { CompanyBusinessClock } from '../../shared/company-operations.service';

type MockRepo = Record<string, jest.Mock>;

const createOperationsMock = (): MockRepo => ({
  runDaily: jest.fn(),
});

describe('LeaveBalanceCronService', () => {
  let service: LeaveBalanceCronService;
  let operations: MockRepo;
  let leaveBalanceService: {
    getFiscalYearFromDate: jest.Mock;
    generateBalancesForCompany: jest.Mock;
  };
  let configService: {
    get: jest.Mock;
  };

  beforeEach(() => {
    operations = createOperationsMock();
    leaveBalanceService = {
      getFiscalYearFromDate: jest.fn((date: string) => date.slice(0, 4)),
      generateBalancesForCompany: jest
        .fn()
        .mockResolvedValue({ generated_balances: 5 }),
    };
    configService = {
      get: jest.fn().mockReturnValue(undefined),
    };

    service = new LeaveBalanceCronService(
      operations as never,
      leaveBalanceService as unknown as LeaveBalanceService,
      configService as never,
    );
  });

  it('backfills current-year balances for all companies on module init', async () => {
    operations.runDaily.mockImplementation(
      async (
        _job: string,
        _time: string,
        work: (clock: CompanyBusinessClock) => Promise<void>,
      ) => {
        await work({
          companyId: 1,
          date: '2027-01-01',
          time: '01:05',
          timezone: 'Africa/Dar_es_Salaam',
        });
        await work({
          companyId: 2,
          date: '2026-12-31',
          time: '22:05',
          timezone: 'UTC',
        });
      },
    );

    await service.onModuleInit();

    expect(operations.runDaily).toHaveBeenCalledWith(
      'leave-balances',
      '00:00',
      expect.any(Function),
    );
    expect(
      leaveBalanceService.generateBalancesForCompany,
    ).toHaveBeenCalledTimes(2);
    expect(
      leaveBalanceService.generateBalancesForCompany,
    ).toHaveBeenNthCalledWith(1, 1, '2027', {
      forceRecalculate: true,
      asOfDate: '2027-01-01',
    });
    expect(
      leaveBalanceService.generateBalancesForCompany,
    ).toHaveBeenNthCalledWith(2, 2, '2026', {
      forceRecalculate: true,
      asOfDate: '2026-12-31',
    });
  });

  it('skips startup backfill in the test environment', async () => {
    configService.get.mockImplementation((key: string) =>
      key === 'APP_ENV' ? 'test' : undefined,
    );

    await service.onModuleInit();

    expect(operations.runDaily).not.toHaveBeenCalled();
    expect(
      leaveBalanceService.generateBalancesForCompany,
    ).not.toHaveBeenCalled();
  });

  it('skips startup backfill when NODE_ENV is test', async () => {
    configService.get.mockImplementation((key: string) => {
      if (key === 'APP_ENV') return 'development';
      if (key === 'NODE_ENV') return 'test';
      return undefined;
    });

    await service.onModuleInit();

    expect(operations.runDaily).not.toHaveBeenCalled();
    expect(
      leaveBalanceService.generateBalancesForCompany,
    ).not.toHaveBeenCalled();
  });
});
