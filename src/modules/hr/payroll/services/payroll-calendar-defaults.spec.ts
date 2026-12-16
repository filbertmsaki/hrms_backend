import { In, Not } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import type { SavePayrollSettingsDto } from '../dto/payroll-setup.dto';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import {
  PayrollCalendarStatusEnum as CalendarStatus,
  PayrollFrequencyEnum as Frequency,
  PayrollPeriodStatusEnum as PeriodStatus,
} from '../payroll.enums';
import {
  DEFAULT_PAYROLL_SETTINGS,
  PayrollSettingsService,
} from './payroll-settings.service';

const actor = { companyMembershipId: 9 } as AuthenticatedUser;
const companyId = 42;
const settingsInput: SavePayrollSettingsDto = {
  expected_version: 1,
  country_code: 'TZ',
  jurisdiction_code: 'TZ_MAINLAND',
  currency: 'TZS',
  payroll_frequency: Frequency.MONTHLY,
  financial_year_start_month: 1,
  payment_day: 25,
  cutoff_day: 20,
  proration_method: DEFAULT_PAYROLL_SETTINGS.prorationMethod,
  decimal_precision: 2,
  payment_method: DEFAULT_PAYROLL_SETTINGS.paymentMethod,
  negative_net_salary_policy: DEFAULT_PAYROLL_SETTINGS.negativeNetSalaryPolicy,
  payroll_approval_required: false,
  salary_structure_approval_required: true,
  automatic_employee_enrollment: false,
};

function fixture() {
  const settings = {
    ...DEFAULT_PAYROLL_SETTINGS,
    companyId,
    id: 5,
    version: 1,
    weeklyPaymentDay: 5,
    weeklyCutoffDay: 3,
    fortnightlyPaymentDay: 12,
    fortnightlyCutoffDay: 10,
  };
  const passThrough = <T>(value: T) => value;
  const settingsRepo = {
    findOne: jest.fn().mockResolvedValue(settings),
    findOneBy: jest.fn().mockResolvedValue(settings),
    save: jest.fn(passThrough),
  };
  const calendars = {
    find: jest.fn(),
    findOne: jest.fn(),
    existsBy: jest.fn().mockResolvedValue(false),
    create: jest.fn(passThrough),
    save: jest.fn(passThrough),
  };
  const periods = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    create: jest.fn(passThrough),
    save: jest.fn(passThrough),
  };
  const repos = new Map<unknown, unknown>([
    [PayrollSettings, settingsRepo],
    [PayrollCalendar, calendars],
    [PayrollPeriod, periods],
  ]);
  const manager = {
    query: jest.fn().mockResolvedValue([]),
    getRepository: (entity: unknown) => repos.get(entity),
  };
  const audit = { log: jest.fn() };
  const service = new PayrollSettingsService(
    {
      transaction: (run: (transaction: typeof manager) => unknown) =>
        run(manager),
    } as never,
    { ensureActorCompanyId: () => companyId } as never,
    audit as never,
    settingsRepo as never,
    calendars as never,
    periods as never,
    {} as never,
  );
  return { service, settingsRepo, calendars, periods, audit };
}

function calendar(frequency: Frequency, inheritCompanyDays = true) {
  return {
    companyId,
    inheritCompanyDays,
    frequency,
    id: 7,
    code: frequency,
    name: 'Main calendar',
    status: CalendarStatus.ACTIVE,
    version: 1,
    startDate: '2027-01-01',
    endDate: frequency === Frequency.WEEKLY ? '2027-01-07' : '2027-01-14',
    paymentDay: 4,
    cutoffDay: 2,
    nonWorkingDayRule: 'NO_ADJUSTMENT' as const,
    monthRules: [],
  };
}

describe('company pay-cycle schedule defaults', () => {
  it.each([
    [Frequency.WEEKLY, '2027-01-07', 5, 3, '2027-01-05', '2027-01-03'],
    [Frequency.FORTNIGHTLY, '2027-01-14', 12, 10, '2027-01-12', '2027-01-10'],
  ])(
    'creates a %s calendar from the company defaults',
    async (frequency, until, pay, cutoff, paymentDate, cutoffDate) => {
      const { service, periods } = fixture();
      await expect(
        service.createCalendar(actor, {
          code: frequency,
          name: 'Regular pay cycle',
          frequency,
          start_date: '2027-01-01',
          end_date: until,
          inherit_company_days: true,
          non_working_day_rule: 'NO_ADJUSTMENT',
        }),
      ).resolves.toMatchObject({
        paymentDay: pay,
        cutoffDay: cutoff,
        inheritCompanyDays: true,
      });
      expect(periods.save).toHaveBeenCalledWith([
        expect.objectContaining({
          paymentDate,
          cutoffDate,
          nominalPaymentDay: pay,
          nominalCutoffDay: cutoff,
        }),
      ]);
    },
  );

  it('refreshes only inherited calendars of the changed frequency and preserves manual dates', async () => {
    const { service, calendars, periods } = fixture();
    const weekly = calendar(Frequency.WEEKLY);
    calendars.find.mockResolvedValue([weekly]);
    const regular = {
      startDate: '2027-01-01',
      endDate: '2027-01-07',
      paymentDate: '2027-01-04',
      cutoffDate: '2027-01-02',
      nominalPaymentDay: 4,
      nominalCutoffDay: 2,
    };
    const overridden = {
      ...regular,
      startDate: '2027-01-08',
      endDate: '2027-01-14',
      paymentDate: '2027-01-11',
      cutoffDate: '2027-01-09',
      processingDateOverride: '2027-01-10',
      datesOverridden: true,
    };
    periods.find.mockResolvedValue([regular, overridden]);

    await expect(
      service.saveSettings(actor, {
        ...settingsInput,
        weekly_payment_day: 7,
        weekly_cutoff_day: 6,
      }),
    ).resolves.toMatchObject({
      weeklyPaymentDay: 7,
      weeklyCutoffDay: 6,
      fortnightlyPaymentDay: 12,
      fortnightlyCutoffDay: 10,
    });
    expect(calendars.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          companyId,
          frequency: In([Frequency.WEEKLY]),
          inheritCompanyDays: true,
          status: Not(CalendarStatus.CLOSED),
        },
      }),
    );
    expect(periods.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          companyId,
          calendarId: weekly.id,
          status: PeriodStatus.SCHEDULED,
        },
      }),
    );
    expect(calendars.save).toHaveBeenCalledWith(
      expect.objectContaining({ paymentDay: 7, cutoffDay: 6 }),
    );
    expect(periods.save).toHaveBeenCalledWith([
      expect.objectContaining({
        paymentDate: '2027-01-07',
        cutoffDate: '2027-01-06',
        nominalPaymentDay: 7,
        nominalCutoffDay: 6,
      }),
      expect.objectContaining({
        paymentDate: '2027-01-11',
        cutoffDate: '2027-01-09',
        processingDateOverride: '2027-01-10',
        nominalPaymentDay: 7,
        nominalCutoffDay: 6,
      }),
    ]);
  });

  it('applies current fortnightly defaults when switching a calendar to inheritance', async () => {
    const { service, calendars } = fixture();
    calendars.findOne.mockResolvedValue(calendar(Frequency.FORTNIGHTLY, false));
    await expect(
      service.updateCalendar(actor, 7, {
        inherit_company_days: true,
        payment_day: 9,
        cutoff_day: 8,
      }),
    ).resolves.toMatchObject({
      paymentDay: 12,
      cutoffDay: 10,
      inheritCompanyDays: true,
    });
    await expect(
      service.updateCalendar(actor, 7, {
        inherit_company_days: false,
        payment_day: 11,
        cutoff_day: 9,
      }),
    ).resolves.toMatchObject({
      paymentDay: 11,
      cutoffDay: 9,
      inheritCompanyDays: false,
    });
  });

  it('extends an inherited weekly calendar using the current company days', async () => {
    const { service, calendars, periods } = fixture();
    calendars.findOne.mockResolvedValue(calendar(Frequency.WEEKLY));
    periods.findOne.mockResolvedValue({ sequence: 1, endDate: '2027-01-07' });
    await expect(
      service.extendCalendar(actor, 7, {
        end_date: '2027-01-14',
        payment_day: 7,
        cutoff_day: 6,
      }),
    ).resolves.toMatchObject({
      paymentDay: 5,
      cutoffDay: 3,
      endDate: '2027-01-14',
    });
    expect(periods.save).toHaveBeenCalledWith([
      expect.objectContaining({
        sequence: 2,
        paymentDate: '2027-01-12',
        cutoffDate: '2027-01-10',
      }),
    ]);
  });

  it('validates stored and submitted days together before propagating any change', async () => {
    const { service, settingsRepo, calendars } = fixture();
    await expect(
      service.saveSettings(actor, { ...settingsInput, weekly_payment_day: 2 }),
    ).rejects.toThrow(/weekly.*1 to 7/);
    await expect(
      service.saveSettings(actor, {
        ...settingsInput,
        fortnightly_payment_day: 15,
      }),
    ).rejects.toThrow(/fortnightly.*1 to 14/);
    expect(settingsRepo.save).not.toHaveBeenCalled();
    expect(calendars.find).not.toHaveBeenCalled();
  });
});
