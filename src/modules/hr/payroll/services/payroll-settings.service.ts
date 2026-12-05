import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  CreatePayrollCalendarDto,
  ExtendPayrollCalendarDto,
  SavePayrollPolicyDto,
  SavePayrollSettingsDto,
  UpdatePayrollCalendarDto,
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
  PayrollCalendarStatusEnum,
  PayrollFrequencyEnum,
  PayrollPaymentMethodEnum,
  PayrollPeriodStatusEnum,
  PayrollProrationMethodEnum,
  PayrollSettingsStatusEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import {
  generateMonthlyPeriods,
  monthlyCalendarProblems,
} from './payroll-period-generator';
import {
  assertExpectedVersion,
  cleanText,
  isoDay,
} from './payroll-setup.helpers';

/** Values a company starts from before saving General Settings. */
export const DEFAULT_PAYROLL_SETTINGS = {
  countryCode: 'TZ',
  jurisdictionCode: 'TZ_MAINLAND',
  currency: 'TZS',
  payrollFrequency: PayrollFrequencyEnum.MONTHLY,
  financialYearStartMonth: 1,
  paymentDay: 25,
  cutoffDay: 20,
  prorationMethod: PayrollProrationMethodEnum.CALENDAR_DAYS,
  employerSector: null as PayrollEmployerSector | null,
  decimalPrecision: 2,
  paymentMethod: PayrollPaymentMethodEnum.BANK_TRANSFER,
  negativeNetSalaryPolicy: NegativeNetSalaryPolicyEnum.BLOCK_PAYROLL,
  payrollApprovalRequired: true,
  salaryStructureApprovalRequired: true,
  automaticEmployeeEnrollment: false,
};

const JURISDICTIONS = ['TZ_MAINLAND', 'TZ_ZANZIBAR'];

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
        jurisdictions: JURISDICTIONS,
        proration_methods: Object.values(PayrollProrationMethodEnum),
        payment_methods: Object.values(PayrollPaymentMethodEnum),
        negative_net_salary_policies: Object.values(
          NegativeNetSalaryPolicyEnum,
        ),
        frequencies: Object.values(PayrollFrequencyEnum),
      },
    };
  }

  async saveSettings(actor: AuthenticatedUser, dto: SavePayrollSettingsDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!JURISDICTIONS.includes(dto.jurisdiction_code))
      throw new BadRequestException(
        `Jurisdiction must be one of ${JURISDICTIONS.join(', ')}.`,
      );
    if (dto.cutoff_day > dto.payment_day)
      throw new BadRequestException(
        'The payroll cut-off day must be on or before the salary payment day.',
      );

    return this.dataSource.transaction(async (manager) => {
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
      const settings =
        existing ??
        repository.create({
          companyId,
          status: PayrollSettingsStatusEnum.DRAFT,
        });
      Object.assign(settings, {
        countryCode: dto.country_code.toUpperCase(),
        jurisdictionCode: dto.jurisdiction_code,
        currency: dto.currency.toUpperCase(),
        payrollFrequency: dto.payroll_frequency,
        financialYearStartMonth: dto.financial_year_start_month,
        paymentDay: dto.payment_day,
        cutoffDay: dto.cutoff_day,
        prorationMethod: dto.proration_method,
        employerSector:
          dto.employer_sector === undefined
            ? (settings.employerSector ?? null)
            : dto.employer_sector,
        decimalPrecision: dto.decimal_precision,
        paymentMethod: dto.payment_method,
        negativeNetSalaryPolicy: dto.negative_net_salary_policy,
        payrollApprovalRequired: dto.payroll_approval_required,
        salaryStructureApprovalRequired: dto.salary_structure_approval_required,
        automaticEmployeeEnrollment: dto.automatic_employee_enrollment,
        updatedByCompanyUserId: actor.companyMembershipId ?? null,
      });
      const saved = await repository.save(settings);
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
    return this.periodRepository.find({
      where: { companyId, calendarId },
      order: { sequence: 'ASC' },
    });
  }

  async createCalendar(
    actor: AuthenticatedUser,
    dto: CreatePayrollCalendarDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const periods = this.planPeriods(dto);
    if (
      dto.number_of_periods !== undefined &&
      dto.number_of_periods !== periods.length
    )
      throw new BadRequestException(
        `The dates produce ${periods.length} periods, not ${dto.number_of_periods}.`,
      );
    return this.dataSource.transaction(async (manager) => {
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
          paymentDay: dto.payment_day,
          cutoffDay: dto.cutoff_day,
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
      const calendar = await this.findCalendar(companyId, id, manager, true);
      assertExpectedVersion(calendar, dto.expected_version, 'The calendar');
      if (calendar.status === PayrollCalendarStatusEnum.CLOSED)
        throw new BadRequestException('A closed calendar cannot be changed.');
      const before = { ...calendar };
      const next = {
        startDate: dto.start_date ?? calendar.startDate,
        endDate: dto.end_date ?? calendar.endDate,
        paymentDay: dto.payment_day ?? calendar.paymentDay,
        cutoffDay: dto.cutoff_day ?? calendar.cutoffDay,
      };
      const scheduleChanged =
        next.startDate !== calendar.startDate ||
        next.endDate !== calendar.endDate ||
        next.paymentDay !== calendar.paymentDay ||
        next.cutoffDay !== calendar.cutoffDay;
      if (scheduleChanged) {
        const nonScheduled = await manager
          .getRepository(PayrollPeriod)
          .createQueryBuilder('period')
          .where('period.calendarId = :id', { id: calendar.id })
          .andWhere('period.status <> :status', {
            status: PayrollPeriodStatusEnum.SCHEDULED,
          })
          .getCount();
        if (nonScheduled)
          throw new BadRequestException(
            'Dates cannot change once a period of this calendar has been opened.',
          );
        const periods = this.planPeriods({
          start_date: next.startDate,
          end_date: next.endDate,
          payment_day: next.paymentDay,
          cutoff_day: next.cutoffDay,
        });
        await manager
          .getRepository(PayrollPeriod)
          .delete({ calendarId: calendar.id });
        Object.assign(calendar, next);
        await this.savePeriods(manager, calendar, periods);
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
          action: scheduleChanged
            ? 'payroll.calendar.rescheduled'
            : 'payroll.calendar.updated',
          entityType: 'PAYROLL_CALENDAR',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
        },
        manager,
      );
      return saved;
    });
  }

  async activateCalendar(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const calendar = await this.findCalendar(companyId, id, manager, true);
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
      const payment_day = dto.payment_day ?? calendar.paymentDay;
      const cutoff_day = dto.cutoff_day ?? calendar.cutoffDay;
      const periods = this.planPeriods({
        start_date: isoDay(start),
        end_date: dto.end_date,
        payment_day,
        cutoff_day,
      });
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

  private planPeriods(input: {
    start_date: string;
    end_date: string;
    payment_day: number;
    cutoff_day: number;
  }) {
    if (input.cutoff_day > input.payment_day)
      throw new BadRequestException(
        'The cut-off day must be on or before the payment day.',
      );
    const problems = monthlyCalendarProblems(input.start_date, input.end_date);
    if (problems.length) throw new BadRequestException(problems.join(' '));
    return generateMonthlyPeriods({
      startDate: input.start_date,
      endDate: input.end_date,
      paymentDay: input.payment_day,
      cutoffDay: input.cutoff_day,
    });
  }

  private async savePeriods(
    manager: EntityManager,
    calendar: PayrollCalendar,
    periods: ReturnType<typeof generateMonthlyPeriods>,
  ) {
    const repository = manager.getRepository(PayrollPeriod);
    await repository.save(
      periods.map((period) =>
        repository.create({
          ...period,
          companyId: calendar.companyId,
          calendarId: calendar.id,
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
      const repository = manager.getRepository(PayrollPolicy);
      const existing = await repository.findOne({
        where: { companyId, policyKey: key },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing)
        assertExpectedVersion(existing, dto.expected_version, definition.label);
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
