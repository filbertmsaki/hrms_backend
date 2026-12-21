import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  CreatePayrollCalendarDto,
  ExtendPayrollCalendarDto,
  SavePayrollPolicyDto,
  SavePayrollSettingsDto,
  UpdatePayrollCalendarDto,
  UpdatePayrollPeriodDatesDto,
} from '../dto/payroll-setup.dto';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import { PayrollPolicy } from '../entities/payroll-policy.entity';
import {
  PayrollEmployerSector,
  PayrollSettings,
} from '../entities/payroll-settings.entity';
import {
  defaultPolicyParameters,
  PAYROLL_POLICY_CATALOG,
  payrollPolicyDefinition,
} from '../payroll-policy-catalog';
import {
  NegativeNetSalaryPolicyEnum,
  DEFAULT_PAYROLL_CARRY_FORWARD_RULES,
  PAYROLL_CARRY_FORWARD_SOURCES,
  PAYROLL_JURISDICTIONS,
  PayrollCalendarStatusEnum,
  PayrollFrequencyEnum,
  PayrollPaymentMethodEnum,
  PayrollPeriodStatusEnum,
  PayrollProrationMethodEnum,
  PayrollSettingsStatusEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney } from './payroll-money.util';
import { lockPayrollLifecycle } from './payroll-change-window';
import {
  DEFAULT_PAYROLL_REFERENCE_FORMAT,
  isPayrollReferenceFormat,
  periodSettings,
  statutoryPayrollYear,
} from './payroll-period-settings';
import { loadPayrollHolidayLookup } from './payroll-non-working-days';
import { isSubmonthly } from './payroll-statutory-pay-cycle';
import {
  describeDate,
  generateFixedDayPeriods,
  generateMonthlyPeriods,
  monthlyCalendarProblems,
  monthRuleProblems,
  nonWorkingReason,
  PayrollDateAdjustment,
  PayrollDateRules,
  PayrollMonthRule,
  PayrollNonWorkingDayRule,
  scheduleMonthDates,
  schedulePayCycleDates,
} from './payroll-period-generator';
import {
  assertExpectedVersion,
  cleanText,
  isoDay,
  payrollBusinessDate,
} from './payroll-setup.helpers';

/** Values a company starts from before saving General Settings. */
export const DEFAULT_PAYROLL_SETTINGS = {
  countryCode: 'TZ',
  jurisdictionCode: 'TZ_MAINLAND',
  currency: 'TZS',
  payrollFrequency: PayrollFrequencyEnum.MONTHLY,
  financialYearStartMonth: 1,
  openingPeriodStart: null,
  processingLeadDays: 0,
  automaticPreparerId: null,
  runReferenceFormat: DEFAULT_PAYROLL_REFERENCE_FORMAT,
  paymentDay: 25,
  cutoffDay: 20,
  weeklyPaymentDay: 7,
  weeklyCutoffDay: 6,
  fortnightlyPaymentDay: 14,
  fortnightlyCutoffDay: 13,
  prorationMethod: PayrollProrationMethodEnum.CALENDAR_DAYS,
  employerSector: null as PayrollEmployerSector | null,
  decimalPrecision: 2,
  roundingMode: 'HALF_UP' as const,
  paymentMethod: PayrollPaymentMethodEnum.BANK_TRANSFER,
  negativeNetSalaryPolicy: NegativeNetSalaryPolicyEnum.BLOCK_PAYROLL,
  carryForwardRules: DEFAULT_PAYROLL_CARRY_FORWARD_RULES,
  payrollApprovalRequired: false,
  salaryStructureApprovalRequired: true,
  automaticEmployeeEnrollment: false,
  automaticEnrollmentPreparerId: null,
  allowSelfApproval: false,
};

function calendarDefaultDays(
  frequency: PayrollFrequencyEnum,
  settings: Pick<
    PayrollSettings,
    | 'paymentDay'
    | 'cutoffDay'
    | 'weeklyPaymentDay'
    | 'weeklyCutoffDay'
    | 'fortnightlyPaymentDay'
    | 'fortnightlyCutoffDay'
  >,
) {
  switch (frequency) {
    case PayrollFrequencyEnum.WEEKLY:
      return {
        paymentDay: settings.weeklyPaymentDay,
        cutoffDay: settings.weeklyCutoffDay,
      };
    case PayrollFrequencyEnum.FORTNIGHTLY:
      return {
        paymentDay: settings.fortnightlyPaymentDay,
        cutoffDay: settings.fortnightlyCutoffDay,
      };
    case PayrollFrequencyEnum.MONTHLY:
      return { paymentDay: settings.paymentDay, cutoffDay: settings.cutoffDay };
  }
}

@Injectable()
export class PayrollSettingsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollSettings)
    private readonly settingsRepository: Repository<PayrollSettings>,
    @InjectRepository(PayrollCalendar)
    private readonly calendarRepository: Repository<PayrollCalendar>,
    @InjectRepository(PayrollPeriod)
    private readonly periodRepository: Repository<PayrollPeriod>,
    @InjectRepository(PayrollPolicy)
    private readonly policyRepository: Repository<PayrollPolicy>,
  ) {}

  /* ---------- Step 1: General settings ---------- */

  async getSettings(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const settings = await this.settingsRepository.findOneBy({ companyId });
    return {
      configured: Boolean(settings),
      settings: settings ?? {
        ...DEFAULT_PAYROLL_SETTINGS,
        id: null,
        companyId,
        status: null,
        version: 0,
      },
      options: {
        jurisdictions: PAYROLL_JURISDICTIONS,
        proration_methods: Object.values(PayrollProrationMethodEnum),
        payment_methods: Object.values(PayrollPaymentMethodEnum),
        negative_net_salary_policies: Object.values(
          NegativeNetSalaryPolicyEnum,
        ),
        carry_forward_sources: PAYROLL_CARRY_FORWARD_SOURCES,
        frequencies: Object.values(PayrollFrequencyEnum),
        calendar_frequencies: Object.values(PayrollFrequencyEnum),
      },
      taxYear: statutoryPayrollYear(payrollBusinessDate()),
    };
  }

  async saveSettings(actor: AuthenticatedUser, dto: SavePayrollSettingsDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (
      isSubmonthly(dto.payroll_frequency) &&
      dto.proration_method !== PayrollProrationMethodEnum.CALENDAR_DAYS
    )
      throw new BadRequestException(
        'Weekly and fortnightly payroll require calendar-day proration.',
      );
    if (!PAYROLL_JURISDICTIONS.includes(dto.jurisdiction_code))
      throw new BadRequestException(
        `Jurisdiction must be one of ${PAYROLL_JURISDICTIONS.join(', ')}.`,
      );
    if (dto.cutoff_day > dto.payment_day)
      throw new BadRequestException(
        'The payroll cut-off day must be on or before the salary payment day.',
      );
    if (
      dto.run_reference_format != null &&
      !isPayrollReferenceFormat(dto.run_reference_format)
    )
      throw new BadRequestException(
        'Use letters, digits, hyphens or underscores, and include {run}. Other tokens are {company} and {period}.',
      );

    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(PayrollSettings);
      const existing = await repository.findOne({
        where: { companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing)
        assertExpectedVersion(
          existing,
          dto.expected_version,
          'Payroll settings',
        );
      const before = existing ? { ...existing } : null;
      const openingStart =
        dto.opening_period_start === undefined
          ? (existing?.openingPeriodStart ?? null)
          : dto.opening_period_start;
      if (
        dto.payroll_frequency === PayrollFrequencyEnum.MONTHLY &&
        openingStart &&
        !openingStart.endsWith('-01') &&
        openingStart !== existing?.openingPeriodStart
      )
        throw new BadRequestException(
          'Select the first day of a month for the monthly opening period.',
        );
      if (
        dto.proration_method !== PayrollProrationMethodEnum.CALENDAR_DAYS &&
        (await manager.getRepository(PayrollCalendar).existsBy({
          companyId,
          status: PayrollCalendarStatusEnum.ACTIVE,
          frequency: Not(PayrollFrequencyEnum.MONTHLY),
        }))
      )
        throw new ConflictException(
          'Active weekly or fortnightly calendars require calendar-day proration.',
        );
      if (
        openingStart !== (existing?.openingPeriodStart ?? null) &&
        (await manager.getRepository(PayrollPeriod).existsBy({
          companyId,
          status: Not(PayrollPeriodStatusEnum.SCHEDULED),
        }))
      )
        throw new ConflictException(
          'The opening period is fixed once the company has opened payroll.',
        );
      const enrollmentPreparer =
        dto.automatic_enrollment_preparer_id === undefined
          ? (existing?.automaticEnrollmentPreparerId ?? null)
          : dto.automatic_enrollment_preparer_id;
      if (dto.automatic_employee_enrollment && enrollmentPreparer === null)
        throw new BadRequestException(
          'Select a preparer for automatic enrollment drafts.',
        );
      for (const preparerId of [
        dto.automatic_preparer_id,
        dto.automatic_enrollment_preparer_id,
      ]) {
        if (preparerId == null) continue;
        const [preparer] = await manager.query<{ id: number }[]>(
          `SELECT id FROM company_users WHERE id = $1 AND company_id = $2 AND status = 'active'`,
          [preparerId, companyId],
        );
        if (!preparer)
          throw new BadRequestException(
            'Select an active payroll preparer in this company.',
          );
      }
      const settings =
        existing ??
        repository.create({
          companyId,
          status: PayrollSettingsStatusEnum.DRAFT,
        });
      const scheduleDays = {
        paymentDay: dto.payment_day,
        cutoffDay: dto.cutoff_day,
        weeklyPaymentDay:
          dto.weekly_payment_day ??
          settings.weeklyPaymentDay ??
          DEFAULT_PAYROLL_SETTINGS.weeklyPaymentDay,
        weeklyCutoffDay:
          dto.weekly_cutoff_day ??
          settings.weeklyCutoffDay ??
          DEFAULT_PAYROLL_SETTINGS.weeklyCutoffDay,
        fortnightlyPaymentDay:
          dto.fortnightly_payment_day ??
          settings.fortnightlyPaymentDay ??
          DEFAULT_PAYROLL_SETTINGS.fortnightlyPaymentDay,
        fortnightlyCutoffDay:
          dto.fortnightly_cutoff_day ??
          settings.fortnightlyCutoffDay ??
          DEFAULT_PAYROLL_SETTINGS.fortnightlyCutoffDay,
      };
      const changedFrequencies = Object.values(PayrollFrequencyEnum).filter(
        (frequency) => {
          const next = calendarDefaultDays(frequency, scheduleDays);
          this.validateCalendarDays(frequency, next.paymentDay, next.cutoffDay);
          if (!before) return true;
          const previous = calendarDefaultDays(frequency, before);
          return (
            previous.paymentDay !== next.paymentDay ||
            previous.cutoffDay !== next.cutoffDay
          );
        },
      );
      Object.assign(settings, {
        countryCode: dto.country_code.toUpperCase(),
        jurisdictionCode: dto.jurisdiction_code,
        currency: dto.currency.toUpperCase(),
        payrollFrequency: dto.payroll_frequency,
        financialYearStartMonth: dto.financial_year_start_month,
        openingPeriodStart: openingStart,
        processingLeadDays:
          dto.processing_lead_days ?? settings.processingLeadDays ?? 0,
        automaticPreparerId:
          dto.automatic_preparer_id === undefined
            ? (settings.automaticPreparerId ?? null)
            : dto.automatic_preparer_id,
        runReferenceFormat:
          dto.run_reference_format ??
          settings.runReferenceFormat ??
          DEFAULT_PAYROLL_REFERENCE_FORMAT,
        ...scheduleDays,
        prorationMethod: dto.proration_method,
        employerSector:
          dto.employer_sector === undefined
            ? (settings.employerSector ?? null)
            : dto.employer_sector,
        decimalPrecision: dto.decimal_precision,
        roundingMode: dto.rounding_mode ?? settings.roundingMode ?? 'HALF_UP',
        paymentMethod: dto.payment_method,
        negativeNetSalaryPolicy: dto.negative_net_salary_policy,
        carryForwardRules: dto.carry_forward_rules
          ? {
              priority: dto.carry_forward_rules.priority,
              protected_net: PayrollMoney.add(
                dto.carry_forward_rules.protected_net,
              ),
            }
          : (settings.carryForwardRules ?? DEFAULT_PAYROLL_CARRY_FORWARD_RULES),
        payrollApprovalRequired: dto.payroll_approval_required,
        salaryStructureApprovalRequired: dto.salary_structure_approval_required,
        automaticEmployeeEnrollment: dto.automatic_employee_enrollment,
        automaticEnrollmentPreparerId: enrollmentPreparer,
        allowSelfApproval:
          dto.allow_self_approval ?? settings.allowSelfApproval ?? false,
        updatedByCompanyUserId: actor.companyMembershipId ?? null,
      });
      const saved = await repository.save(settings);
      let calendarsUpdated = 0;
      let periodsRecalculated = 0;
      if (changedFrequencies.length) {
        const calendars = manager.getRepository(PayrollCalendar);
        const inherited = await calendars.find({
          where: {
            companyId,
            inheritCompanyDays: true,
            frequency: In(changedFrequencies),
            status: Not(PayrollCalendarStatusEnum.CLOSED),
          },
          order: { id: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        });
        for (const calendar of inherited) {
          const days = calendarDefaultDays(calendar.frequency, saved);
          Object.assign(calendar, days);
          calendar.updatedByCompanyUserId = saved.updatedByCompanyUserId;
          periodsRecalculated += await this.recalculateScheduledPeriods(
            manager,
            calendar,
            true,
          );
          await calendars.save(calendar);
          calendarsUpdated++;
        }
      }
      await this.auditService.log(
        {
          actor,
          companyId,
          action: existing
            ? 'payroll.settings.updated'
            : 'payroll.settings.created',
          entityType: 'PAYROLL_SETTINGS',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
          ...(calendarsUpdated && {
            summary: {
              calendars_updated: calendarsUpdated,
              periods_recalculated: periodsRecalculated,
            },
          }),
        },
        manager,
      );
      return saved;
    });
  }

  async activateSettings(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const settings = await this.settingsRepository.findOneBy({ companyId });
    if (!settings)
      throw new BadRequestException('Save the general settings first.');
    if (settings.status === PayrollSettingsStatusEnum.ACTIVE) return settings;
    settings.status = PayrollSettingsStatusEnum.ACTIVE;
    settings.activatedAt = new Date();
    settings.activatedByCompanyUserId = actor.companyMembershipId ?? null;
    const saved = await this.settingsRepository.save(settings);
    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.settings.activated',
      entityType: 'PAYROLL_SETTINGS',
      entityId: saved.id,
    });
    return saved;
  }

  async findSettings(companyId: number, manager?: EntityManager) {
    return (
      manager?.getRepository(PayrollSettings) ?? this.settingsRepository
    ).findOneBy({ companyId });
  }

  /* ---------- Step 2: Calendars ---------- */

  async listCalendars(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const calendars = await this.calendarRepository.find({
      where: { companyId },
      order: { startDate: 'DESC', id: 'DESC' },
    });
    const counts: { calendar_id: number; status: string; count: string }[] =
      calendars.length
        ? await this.periodRepository
            .createQueryBuilder('period')
            .select('period.calendarId', 'calendar_id')
            .addSelect('period.status', 'status')
            .addSelect('COUNT(*)', 'count')
            .where('period.companyId = :companyId', { companyId })
            .groupBy('period.calendarId')
            .addGroupBy('period.status')
            .getRawMany()
        : [];
    return calendars.map((calendar) => {
      const rows = counts.filter(
        (row) => Number(row.calendar_id) === calendar.id,
      );
      return {
        ...calendar,
        number_of_periods: rows.reduce(
          (sum, row) => sum + Number(row.count),
          0,
        ),
        period_status_counts: Object.fromEntries(
          rows.map((row) => [row.status, Number(row.count)]),
        ),
      };
    });
  }

  async listPeriods(actor: AuthenticatedUser, calendarId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.findCalendar(companyId, calendarId);
    const [periods, settings] = await Promise.all([
      this.periodRepository.find({
        where: { companyId, calendarId },
        order: { sequence: 'ASC' },
      }),
      this.findSettings(companyId),
    ]);
    return periods.map((period) => ({
      ...period,
      ...periodSettings(period, settings),
    }));
  }

  async createCalendar(
    actor: AuthenticatedUser,
    dto: CreatePayrollCalendarDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const nonWorkingDayRule =
      dto.non_working_day_rule ?? 'PREVIOUS_WORKING_DAY';
    const monthRules = this.cleanMonthRules(dto.month_rules);
    if (dto.frequency !== PayrollFrequencyEnum.MONTHLY && monthRules.length)
      throw new BadRequestException(
        'Month rules are only available for monthly calendars.',
      );
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const defaults = dto.inherit_company_days
        ? await this.inheritedCalendarDays(manager, companyId, dto.frequency)
        : null;
      const paymentDay = defaults?.paymentDay ?? dto.payment_day;
      const cutoffDay = defaults?.cutoffDay ?? dto.cutoff_day;
      if (paymentDay == null || cutoffDay == null)
        throw new BadRequestException(
          'Set a payment day and a cut-off day, or follow General Settings.',
        );
      const periods = this.planPeriods(
        { ...dto, payment_day: paymentDay, cutoff_day: cutoffDay },
        await this.dateRules(manager, companyId, {
          nonWorkingDayRule,
          monthRules,
        }),
      );
      if (
        dto.number_of_periods !== undefined &&
        dto.number_of_periods !== periods.length
      )
        throw new BadRequestException(
          `The dates produce ${periods.length} periods, not ${dto.number_of_periods}.`,
        );
      const repository = manager.getRepository(PayrollCalendar);
      if (await repository.existsBy({ companyId, code: dto.code }))
        throw new ConflictException(
          `A payroll calendar with code ${dto.code} already exists.`,
        );
      if (dto.is_default) await this.clearDefault(manager, companyId);
      const calendar = await repository.save(
        repository.create({
          companyId,
          code: dto.code,
          name: dto.name.trim(),
          frequency: dto.frequency,
          startDate: dto.start_date,
          endDate: dto.end_date,
          paymentDay,
          cutoffDay,
          inheritCompanyDays: dto.inherit_company_days ?? false,
          nonWorkingDayRule,
          monthRules,
          status: PayrollCalendarStatusEnum.DRAFT,
          isDefault: dto.is_default ?? false,
          createdByCompanyUserId: actor.companyMembershipId ?? null,
          updatedByCompanyUserId: actor.companyMembershipId ?? null,
        }),
      );
      await this.savePeriods(manager, calendar, periods);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.calendar.created',
          entityType: 'PAYROLL_CALENDAR',
          entityId: calendar.id,
          afterValues: { ...calendar, number_of_periods: periods.length },
        },
        manager,
      );
      return { ...calendar, number_of_periods: periods.length };
    });
  }

  async updateCalendar(
    actor: AuthenticatedUser,
    id: number,
    dto: UpdatePayrollCalendarDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const calendar = await this.findCalendar(companyId, id, manager, true);
      assertExpectedVersion(calendar, dto.expected_version, 'The calendar');
      if (calendar.status === PayrollCalendarStatusEnum.CLOSED)
        throw new BadRequestException('A closed calendar cannot be changed.');
      const before = { ...calendar };
      const inheritCompanyDays =
        dto.inherit_company_days ?? calendar.inheritCompanyDays;
      if (
        calendar.frequency !== PayrollFrequencyEnum.MONTHLY &&
        dto.month_rules?.length
      )
        throw new BadRequestException(
          'Month rules are only available for monthly calendars.',
        );
      const defaults = inheritCompanyDays
        ? await this.inheritedCalendarDays(
            manager,
            companyId,
            calendar.frequency,
          )
        : null;
      const next = {
        startDate: dto.start_date ?? calendar.startDate,
        endDate: dto.end_date ?? calendar.endDate,
        paymentDay:
          defaults?.paymentDay ?? dto.payment_day ?? calendar.paymentDay,
        cutoffDay: defaults?.cutoffDay ?? dto.cutoff_day ?? calendar.cutoffDay,
      };
      const nextRules = {
        nonWorkingDayRule:
          dto.non_working_day_rule ?? calendar.nonWorkingDayRule,
        monthRules:
          dto.month_rules === undefined
            ? calendar.monthRules
            : this.cleanMonthRules(dto.month_rules),
      };
      const rangeChanged =
        next.startDate !== calendar.startDate ||
        next.endDate !== calendar.endDate;
      const daysChanged =
        next.paymentDay !== calendar.paymentDay ||
        next.cutoffDay !== calendar.cutoffDay;
      this.validateCalendarDays(
        calendar.frequency,
        next.paymentDay,
        next.cutoffDay,
      );
      const rulesChanged =
        nextRules.nonWorkingDayRule !== calendar.nonWorkingDayRule ||
        !sameMonthRules(nextRules.monthRules, calendar.monthRules);
      Object.assign(calendar, nextRules);
      calendar.inheritCompanyDays = inheritCompanyDays;
      let recalculated = 0;
      if (rangeChanged) {
        const periodRepository = manager.getRepository(PayrollPeriod);
        const existing = await periodRepository.find({
          where: { companyId, calendarId: id },
          order: { sequence: 'ASC' },
          lock: { mode: 'pessimistic_write' },
        });
        if (
          existing.some(
            (period) => period.status !== PayrollPeriodStatusEnum.SCHEDULED,
          )
        )
          throw new BadRequestException(
            'The calendar range cannot change once a period has been opened.',
          );
        if (existing.some((period) => period.datesOverridden))
          throw new BadRequestException(
            'Reset manual period date overrides before changing the calendar range.',
          );
        const periods = this.planPeriods(
          {
            start_date: next.startDate,
            end_date: next.endDate,
            frequency: calendar.frequency,
            payment_day: next.paymentDay,
            cutoff_day: next.cutoffDay,
          },
          await this.dateRules(manager, companyId, nextRules),
        );
        await periodRepository.delete({ companyId, calendarId: id });
        Object.assign(calendar, next);
        await this.savePeriods(manager, calendar, periods);
      } else if (daysChanged || rulesChanged) {
        if (next.cutoffDay > next.paymentDay)
          throw new BadRequestException(
            'The cut-off day must be on or before the payment day.',
          );
        Object.assign(calendar, next);
        recalculated = await this.recalculateScheduledPeriods(
          manager,
          calendar,
          daysChanged,
        );
      }
      if (dto.name !== undefined) calendar.name = dto.name.trim();
      if (dto.is_default === true && !calendar.isDefault) {
        if (calendar.status !== PayrollCalendarStatusEnum.ACTIVE)
          throw new BadRequestException(
            'Only an active calendar can be the default.',
          );
        await this.clearDefault(manager, companyId);
        calendar.isDefault = true;
      } else if (dto.is_default === false) calendar.isDefault = false;
      calendar.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const saved = await manager.getRepository(PayrollCalendar).save(calendar);
      await this.auditService.log(
        {
          actor,
          companyId,
          action:
            rangeChanged || daysChanged
              ? 'payroll.calendar.rescheduled'
              : 'payroll.calendar.updated',
          entityType: 'PAYROLL_CALENDAR',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
          ...(!rangeChanged && (rulesChanged || daysChanged)
            ? { summary: { periods_recalculated: recalculated } }
            : {}),
        },
        manager,
      );
      return saved;
    });
  }

  async activateCalendar(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const calendar = await this.findCalendar(companyId, id, manager, true);
      if (isSubmonthly(calendar.frequency)) {
        const settings = await manager
          .getRepository(PayrollSettings)
          .findOneBy({ companyId });
        if (
          settings?.prorationMethod !== PayrollProrationMethodEnum.CALENDAR_DAYS
        )
          throw new ConflictException(
            'Save calendar-day proration in General Settings before activating a weekly or fortnightly calendar.',
          );
      }
      if (calendar.status !== PayrollCalendarStatusEnum.DRAFT)
        throw new BadRequestException(
          'Only a draft calendar can be activated.',
        );
      const periods = await manager
        .getRepository(PayrollPeriod)
        .count({ where: { calendarId: calendar.id } });
      if (!periods)
        throw new BadRequestException('The calendar has no periods.');
      const hasDefault = await manager.getRepository(PayrollCalendar).existsBy({
        companyId,
        isDefault: true,
        status: PayrollCalendarStatusEnum.ACTIVE,
      });
      calendar.status = PayrollCalendarStatusEnum.ACTIVE;
      if (!hasDefault) {
        await this.clearDefault(manager, companyId);
        calendar.isDefault = true;
      }
      calendar.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const saved = await manager.getRepository(PayrollCalendar).save(calendar);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.calendar.activated',
          entityType: 'PAYROLL_CALENDAR',
          entityId: saved.id,
        },
        manager,
      );
      return saved;
    });
  }

  /** Append periods without changing employee assignments or earlier dates. */
  async extendCalendar(
    actor: AuthenticatedUser,
    id: number,
    dto: ExtendPayrollCalendarDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const calendar = await this.findCalendar(companyId, id, manager, true);
      assertExpectedVersion(calendar, dto.expected_version, 'The calendar');
      if (calendar.status !== PayrollCalendarStatusEnum.ACTIVE) {
        throw new BadRequestException(
          'Only an active calendar can be extended.',
        );
      }
      const latest = await manager.getRepository(PayrollPeriod).findOne({
        where: { companyId, calendarId: id },
        order: { sequence: 'DESC' },
      });
      if (!latest || latest.endDate !== calendar.endDate) {
        throw new BadRequestException(
          'The existing calendar periods do not match the calendar end date.',
        );
      }
      const start = new Date(`${latest.endDate}T00:00:00.000Z`);
      start.setUTCDate(start.getUTCDate() + 1);
      const defaults = calendar.inheritCompanyDays
        ? await this.inheritedCalendarDays(
            manager,
            companyId,
            calendar.frequency,
          )
        : null;
      const payment_day =
        defaults?.paymentDay ?? dto.payment_day ?? calendar.paymentDay;
      const cutoff_day =
        defaults?.cutoffDay ?? dto.cutoff_day ?? calendar.cutoffDay;
      const periods = this.planPeriods(
        {
          start_date: isoDay(start),
          end_date: dto.end_date,
          frequency: calendar.frequency,
          payment_day,
          cutoff_day,
        },
        await this.dateRules(manager, companyId, calendar),
      );
      if (latest.sequence + periods.length > 32767) {
        throw new BadRequestException(
          'This calendar cannot hold more periods.',
        );
      }
      const before = { ...calendar };
      await this.savePeriods(
        manager,
        calendar,
        periods.map((period) => ({
          ...period,
          sequence: period.sequence + latest.sequence,
        })),
        { paymentDay: payment_day, cutoffDay: cutoff_day },
      );
      calendar.endDate = dto.end_date;
      calendar.paymentDay = payment_day;
      calendar.cutoffDay = cutoff_day;
      calendar.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const saved = await manager.getRepository(PayrollCalendar).save(calendar);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.calendar.extended',
          entityType: 'PAYROLL_CALENDAR',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
          summary: { periods_added: periods.length },
        },
        manager,
      );
      return saved;
    });
  }

  async closeCalendar(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const calendar = await this.findCalendar(companyId, id, manager, true);
      if (calendar.status !== PayrollCalendarStatusEnum.ACTIVE)
        throw new BadRequestException('Only an active calendar can be closed.');
      const inProgress = await manager
        .getRepository(PayrollPeriod)
        .createQueryBuilder('period')
        .where('period.calendarId = :id', { id: calendar.id })
        .andWhere('period.status IN (:...statuses)', {
          statuses: [
            PayrollPeriodStatusEnum.OPEN,
            PayrollPeriodStatusEnum.PROCESSING,
            PayrollPeriodStatusEnum.LOCKED,
          ],
        })
        .getCount();
      if (inProgress)
        throw new BadRequestException(
          'Close or finish the open periods before closing the calendar.',
        );
      calendar.status = PayrollCalendarStatusEnum.CLOSED;
      calendar.isDefault = false;
      calendar.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const saved = await manager.getRepository(PayrollCalendar).save(calendar);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.calendar.closed',
          entityType: 'PAYROLL_CALENDAR',
          entityId: saved.id,
        },
        manager,
      );
      return saved;
    });
  }

  async deleteCalendar(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const calendar = await this.findCalendar(companyId, id);
    if (calendar.status !== PayrollCalendarStatusEnum.DRAFT)
      throw new BadRequestException('Only a draft calendar can be deleted.');
    await this.calendarRepository.delete({ id: calendar.id, companyId });
    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.calendar.deleted',
      entityType: 'PAYROLL_CALENDAR',
      entityId: calendar.id,
      beforeValues: { ...calendar },
    });
    return { deleted: true };
  }

  private planPeriods(
    input: {
      start_date: string;
      end_date: string;
      payment_day: number;
      cutoff_day: number;
      frequency: PayrollFrequencyEnum;
    },
    rules: PayrollDateRules,
  ) {
    this.validateCalendarDays(
      input.frequency,
      input.payment_day,
      input.cutoff_day,
    );
    if (input.frequency !== PayrollFrequencyEnum.MONTHLY) {
      const days = input.frequency === PayrollFrequencyEnum.WEEKLY ? 7 : 14;
      try {
        return generateFixedDayPeriods({
          startDate: input.start_date,
          endDate: input.end_date,
          paymentDay: input.payment_day,
          cutoffDay: input.cutoff_day,
          days,
          ...rules,
        });
      } catch (error) {
        if (error instanceof Error)
          throw new BadRequestException(error.message);
        throw error;
      }
    }
    const problems = monthlyCalendarProblems(input.start_date, input.end_date);
    if (problems.length) throw new BadRequestException(problems.join(' '));
    return generateMonthlyPeriods({
      startDate: input.start_date,
      endDate: input.end_date,
      paymentDay: input.payment_day,
      cutoffDay: input.cutoff_day,
      ...rules,
    });
  }

  private validateCalendarDays(
    frequency: PayrollFrequencyEnum,
    payment: number,
    cutoff: number,
  ) {
    const limit =
      frequency === PayrollFrequencyEnum.WEEKLY
        ? 7
        : frequency === PayrollFrequencyEnum.FORTNIGHTLY
          ? 14
          : 31;
    if (
      !Number.isInteger(payment) ||
      !Number.isInteger(cutoff) ||
      cutoff < 1 ||
      cutoff > payment ||
      payment > limit
    )
      throw new BadRequestException(
        `Set the ${frequency.toLowerCase()} cut-off and payment days from 1 to ${limit}, with cut-off on or before payment.`,
      );
  }

  private async inheritedCalendarDays(
    manager: EntityManager,
    companyId: number,
    frequency: PayrollFrequencyEnum,
  ) {
    const settings = await this.findSettings(companyId, manager);
    return calendarDefaultDays(frequency, settings ?? DEFAULT_PAYROLL_SETTINGS);
  }

  /** Re-applies the calendar's rules and current holidays to its periods. */
  async recalculateDates(
    actor: AuthenticatedUser,
    id: number,
    expectedVersion?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const calendar = await this.findCalendar(companyId, id, manager, true);
      assertExpectedVersion(calendar, expectedVersion, 'The calendar');
      if (calendar.status === PayrollCalendarStatusEnum.CLOSED)
        throw new BadRequestException('A closed calendar cannot be changed.');
      const updated = await this.recalculateScheduledPeriods(manager, calendar);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.calendar.dates_recalculated',
          entityType: 'PAYROLL_CALENDAR',
          entityId: calendar.id,
          summary: { periods_updated: updated },
        },
        manager,
      );
      return { updated };
    });
  }

  /**
   * Sets one period's payment and cut-off dates by hand (or resets them to the
   * calendar's rules). Allowed while the period is scheduled or open.
   */
  async updatePeriodDates(
    actor: AuthenticatedUser,
    calendarId: number,
    periodId: number,
    dto: UpdatePayrollPeriodDatesDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const calendar = await this.findCalendar(
        companyId,
        calendarId,
        manager,
        true,
      );
      if (calendar.status === PayrollCalendarStatusEnum.CLOSED)
        throw new BadRequestException('A closed calendar cannot be changed.');
      const repository = manager.getRepository(PayrollPeriod);
      const period = await repository.findOne({
        where: { id: periodId, calendarId, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!period) throw new NotFoundException('Payroll period not found.');
      assertExpectedVersion(period, dto.expected_version, 'The period');
      if (
        period.status !== PayrollPeriodStatusEnum.SCHEDULED &&
        period.status !== PayrollPeriodStatusEnum.OPEN
      )
        throw new BadRequestException(
          'Dates can change only while the period is scheduled or open.',
        );
      const before = { ...period };
      const lookup = await loadPayrollHolidayLookup(manager, companyId);
      const planned = this.scheduleFor(period, calendar, lookup);

      const reset =
        dto.reset ||
        (dto.payment_date === planned.paymentDate &&
          dto.cutoff_date === planned.cutoffDate &&
          !dto.processing_date &&
          (dto.processing_date === null || !period.processingDateOverride));
      if (reset) {
        Object.assign(period, planned, {
          datesOverridden: false,
          processingDateOverride: null,
          overrideReason: null,
          overriddenByCompanyUserId: null,
          overriddenAt: null,
        });
      } else {
        const payment = dto.payment_date!;
        const cutoff = dto.cutoff_date!;
        const processing =
          dto.processing_date === undefined
            ? period.processingDateOverride
            : dto.processing_date;
        const latestPayment = isoDay(
          new Date(Date.parse(`${period.endDate}T00:00:00.000Z`) + 15 * 864e5),
        );
        if (cutoff < period.startDate || cutoff > period.endDate)
          throw new BadRequestException(
            `The cut-off date must fall within ${period.name}.`,
          );
        if (payment < cutoff)
          throw new BadRequestException(
            'The payment date must be on or after the cut-off date.',
          );
        if (processing && (processing < cutoff || processing > payment))
          throw new BadRequestException(
            'Set processing on or after cutoff and on or before payment.',
          );
        if (payment > latestPayment)
          throw new BadRequestException(
            `The payment date can be at most 15 days after ${period.name} ends.`,
          );
        const reason = cleanText(dto.reason);
        if (!reason || reason.length < 3)
          throw new BadRequestException(
            'Enter a reason for overriding the dates.',
          );
        const manual = (
          field: 'PAYMENT' | 'CUTOFF',
          from: string,
          to: string,
        ): PayrollDateAdjustment[] => {
          if (from === to) return [];
          const offDay = nonWorkingReason(to, lookup);
          return [
            {
              field,
              reason: 'MANUAL',
              from,
              to,
              detail: offDay
                ? `${reason} (${describeDate(to)} is ${offDay})`
                : reason,
            },
          ];
        };
        Object.assign(period, {
          paymentDate: payment,
          cutoffDate: cutoff,
          processingDateOverride: processing ?? null,
          dateAdjustments: [
            ...manual('PAYMENT', planned.paymentDate, payment),
            ...manual('CUTOFF', planned.cutoffDate, cutoff),
          ],
          datesOverridden: true,
          overrideReason: reason,
          overriddenByCompanyUserId: actor.companyMembershipId ?? null,
          overriddenAt: new Date(),
        });
      }
      const saved = await repository.save(period);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: reset
            ? 'payroll.period.dates_reset'
            : 'payroll.period.dates_overridden',
          entityType: 'PAYROLL_PERIOD',
          entityId: saved.id,
          beforeValues: {
            paymentDate: before.paymentDate,
            cutoffDate: before.cutoffDate,
            processingDateOverride: before.processingDateOverride,
            datesOverridden: before.datesOverridden,
          },
          afterValues: {
            paymentDate: saved.paymentDate,
            cutoffDate: saved.cutoffDate,
            processingDateOverride: saved.processingDateOverride,
            datesOverridden: saved.datesOverridden,
            overrideReason: saved.overrideReason,
          },
        },
        manager,
      );
      return saved;
    });
  }

  /** Scheduled periods without a manual override get fresh dates. */
  private async recalculateScheduledPeriods(
    manager: EntityManager,
    calendar: PayrollCalendar,
    updateNominalDays = false,
  ) {
    const repository = manager.getRepository(PayrollPeriod);
    const periods = await repository.find({
      where: {
        companyId: calendar.companyId,
        calendarId: calendar.id,
        status: PayrollPeriodStatusEnum.SCHEDULED,
        ...(!updateNominalDays ? { datesOverridden: false } : {}),
      },
      order: { sequence: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
    const lookup = await loadPayrollHolidayLookup(manager, calendar.companyId);
    const changed = periods.filter((period) => {
      const baselineChanged =
        updateNominalDays &&
        (period.nominalPaymentDay !== calendar.paymentDay ||
          period.nominalCutoffDay !== calendar.cutoffDay);
      if (baselineChanged) {
        period.nominalPaymentDay = calendar.paymentDay;
        period.nominalCutoffDay = calendar.cutoffDay;
      }
      if (period.datesOverridden) return baselineChanged;

      const next = this.scheduleFor(period, calendar, lookup);
      const differs =
        next.paymentDate !== period.paymentDate ||
        next.cutoffDate !== period.cutoffDate ||
        !sameDateAdjustments(next.dateAdjustments, period.dateAdjustments);
      if (differs) Object.assign(period, next);
      return differs || baselineChanged;
    });
    if (changed.length) await repository.save(changed);
    return changed.length;
  }

  private scheduleFor(
    period: PayrollPeriod,
    calendar: PayrollCalendar,
    lookup: PayrollDateRules['isNonWorkingDay'],
  ) {
    if (calendar.frequency !== PayrollFrequencyEnum.MONTHLY) {
      return schedulePayCycleDates({
        startDate: period.startDate,
        endDate: period.endDate,
        paymentDay: period.nominalPaymentDay ?? calendar.paymentDay,
        cutoffDay: period.nominalCutoffDay ?? calendar.cutoffDay,
        rules: {
          nonWorkingDayRule: calendar.nonWorkingDayRule,
          isNonWorkingDay: lookup,
        },
      });
    }
    const [year, month] = period.startDate.split('-').map(Number);
    return scheduleMonthDates({
      year,
      month,
      paymentDay: period.nominalPaymentDay ?? calendar.paymentDay,
      cutoffDay: period.nominalCutoffDay ?? calendar.cutoffDay,
      rules: {
        nonWorkingDayRule: calendar.nonWorkingDayRule,
        monthRules: calendar.monthRules,
        isNonWorkingDay: lookup,
      },
    });
  }

  private async dateRules(
    manager: EntityManager,
    companyId: number,
    calendar: {
      nonWorkingDayRule: PayrollNonWorkingDayRule;
      monthRules: PayrollMonthRule[] | null;
    },
  ): Promise<PayrollDateRules> {
    return {
      nonWorkingDayRule: calendar.nonWorkingDayRule,
      monthRules: calendar.monthRules,
      isNonWorkingDay:
        calendar.nonWorkingDayRule === 'NO_ADJUSTMENT'
          ? undefined
          : await loadPayrollHolidayLookup(manager, companyId),
    };
  }

  private cleanMonthRules(
    rules: PayrollMonthRule[] | null | undefined,
  ): PayrollMonthRule[] {
    const cleaned = (rules ?? [])
      .map((rule) => ({
        month: rule.month,
        payment_day: rule.payment_day,
        cutoff_day: rule.cutoff_day,
        note: cleanText(rule.note),
      }))
      .sort((a, b) => a.month - b.month);
    const problems = monthRuleProblems(cleaned);
    if (problems.length) throw new BadRequestException(problems.join(' '));
    return cleaned;
  }

  private async savePeriods(
    manager: EntityManager,
    calendar: PayrollCalendar,
    periods: ReturnType<typeof generateMonthlyPeriods>,
    baseline: Pick<PayrollCalendar, 'paymentDay' | 'cutoffDay'> = calendar,
  ) {
    const repository = manager.getRepository(PayrollPeriod);
    await repository.save(
      periods.map((period) =>
        repository.create({
          ...period,
          companyId: calendar.companyId,
          calendarId: calendar.id,
          nominalPaymentDay: baseline.paymentDay,
          nominalCutoffDay: baseline.cutoffDay,
          status: PayrollPeriodStatusEnum.SCHEDULED,
        }),
      ),
    );
  }

  private async clearDefault(manager: EntityManager, companyId: number) {
    await manager
      .getRepository(PayrollCalendar)
      .update({ companyId, isDefault: true }, { isDefault: false });
  }

  private async findCalendar(
    companyId: number,
    id: number,
    manager?: EntityManager,
    lock = false,
  ) {
    const calendar = await (
      manager?.getRepository(PayrollCalendar) ?? this.calendarRepository
    ).findOne({
      where: { id, companyId },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!calendar) throw new NotFoundException('Payroll calendar not found.');
    return calendar;
  }

  /* ---------- Step 7: Payroll policies ---------- */

  async listPolicies(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const rows = await this.policyRepository.find({ where: { companyId } });
    const byKey = new Map(rows.map((row) => [row.policyKey, row]));
    return PAYROLL_POLICY_CATALOG.map((definition) => ({
      definition,
      policy: byKey.get(definition.key) ?? null,
    }));
  }

  async savePolicy(
    actor: AuthenticatedUser,
    key: string,
    dto: SavePayrollPolicyDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const definition = payrollPolicyDefinition(key);
    if (!definition) throw new NotFoundException('Unknown payroll policy.');
    if (!definition.treatments.some((item) => item.value === dto.treatment))
      throw new BadRequestException(
        `${definition.label}: treatment must be one of ${definition.treatments.map((item) => item.value).join(', ')}.`,
      );
    const parameters = validatePolicyParameters(definition, dto.parameters);

    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(PayrollPolicy);
      const existing = await repository.findOne({
        where: { companyId, policyKey: key },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing)
        assertExpectedVersion(existing, dto.expected_version, definition.label);
      const [locked] = await manager.query<{ found: boolean }[]>(
        `
        SELECT EXISTS (SELECT 1 FROM payroll_periods WHERE company_id=$1
          AND status IN ('LOCKED','CLOSED') AND end_date >= $2) AS found`,
        [companyId, dto.effective_from],
      );
      if (locked.found)
        throw new ConflictException(
          'Choose an effective date after the last locked payroll period. Use a payroll correction for historical pay.',
        );
      const before = existing ? { ...existing } : null;
      const policy =
        existing ?? repository.create({ companyId, policyKey: key });
      policy.treatment = dto.treatment;
      policy.parameters = parameters;
      policy.notes = cleanText(dto.notes);
      policy.effectiveFrom = dto.effective_from;
      policy.isActive = dto.is_active ?? true;
      policy.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const saved = await repository.save(policy);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.policy.saved',
          entityType: 'PAYROLL_POLICY',
          entityId: key,
          beforeValues: before,
          afterValues: { ...saved },
        },
        manager,
      );
      return saved;
    });
  }
}

function sameMonthRules(left: PayrollMonthRule[], right: PayrollMonthRule[]) {
  return (
    left.length === right.length &&
    left.every((rule, index) => {
      const other = right[index];
      return (
        rule.month === other.month &&
        rule.payment_day === other.payment_day &&
        rule.cutoff_day === other.cutoff_day &&
        (rule.note ?? null) === (other.note ?? null)
      );
    })
  );
}

function sameDateAdjustments(
  left: PayrollDateAdjustment[],
  right: PayrollDateAdjustment[],
) {
  return (
    left.length === right.length &&
    left.every((adjustment, index) => {
      const other = right[index];
      return (
        adjustment.field === other.field &&
        adjustment.reason === other.reason &&
        adjustment.from === other.from &&
        adjustment.to === other.to &&
        adjustment.detail === other.detail
      );
    })
  );
}

/** Checks policy parameters against the catalog and fills defaults. */
export function validatePolicyParameters(
  definition: NonNullable<ReturnType<typeof payrollPolicyDefinition>>,
  input: Record<string, unknown> | null | undefined,
) {
  const defaults = defaultPolicyParameters(definition);
  if (!definition.parameters?.length) {
    if (input && Object.keys(input).length)
      throw new BadRequestException(`${definition.label} has no parameters.`);
    return null;
  }
  const allowed = new Set(definition.parameters.map((item) => item.key));
  for (const key of Object.keys(input ?? {}))
    if (!allowed.has(key))
      throw new BadRequestException(
        `${definition.label}: unknown parameter ${key}.`,
      );
  const result: Record<string, unknown> = { ...defaults };
  for (const parameter of definition.parameters) {
    const raw = input?.[parameter.key];
    if (raw === undefined || raw === null || raw === '') continue;
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      (parameter.min !== undefined && value < parameter.min) ||
      (parameter.max !== undefined && value > parameter.max)
    )
      throw new BadRequestException(
        `${definition.label}: ${parameter.label} must be between ${parameter.min ?? '-∞'} and ${parameter.max ?? '∞'}.`,
      );
    result[parameter.key] = value;
  }
  return result;
}
