import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../../common/database/postgres-advisory-lock.service';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationChannelEnum } from '../../../notifications/enums/notification-channel.enum';
import { NotificationsService } from '../../../notifications/notifications.service';
import { AttendanceHoliday } from '../../attendance/holidays/entities/holiday.entity';
import { findHrAlertRecipients } from '../../notifications/notification-recipient.util';
import { formatDateInTimeZone } from '../../shared/hr.utils';
import { LeaveStatusEnum } from '../enums/leave-status.enum';
import { LeaveService } from '../leave.service';
import { LeaveAuditService } from '../services/leave-audit.service';
import { HolidayAutoLoadSetting } from './holiday-auto-load-setting.entity';
import {
  holidayCatalogCountry,
  type HolidayImportCountry,
} from './holiday-catalog.countries';
import {
  lunarFamily,
  normalizeHolidayName,
  provisionalUpdates,
} from './holiday-catalog.rules';
import { HolidayCatalogService } from './holiday-catalog.service';

const SCHEDULE_TIME_ZONE = 'Africa/Dar_es_Salaam';
const YEARLY_LOCK_KEY = 'holiday-auto-load:yearly';
const WEEKLY_LOCK_KEY = 'holiday-auto-load:estimated-dates';
const NOTIFICATION_TYPE = 'HOLIDAY_CALENDAR_UPDATED';
const HOLIDAYS_URL = '/dashboard/leave-management/holidays';
/** Leave requests whose day count may need review when a holiday is added or moved. */
const OPEN_LEAVE_STATUSES = [
  LeaveStatusEnum.SUBMITTED,
  LeaveStatusEnum.IN_REVIEW,
  LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER,
  LeaveStatusEnum.PENDING_HR,
  LeaveStatusEnum.RETURNED_FOR_CORRECTION,
  LeaveStatusEnum.APPROVED,
];

type DateChange = {
  id: number;
  name: string;
  from: string;
  to: string;
  confirmed: boolean;
};

function formatDay(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Automatic public-holiday load. Once a company turns it on:
 *  - every 1 January the year's holidays are added (a missed run is caught up
 *    on the next day the server runs);
 *  - every Monday, estimated dates the load or the Load public holidays
 *    drawer added are moved or confirmed from Google's holiday calendar.
 * Holidays HR edited are never changed; nothing is deleted. HR is notified of
 * every change, with the leave requests that cover the affected dates.
 */
@Injectable()
export class HolidayAutoLoadService {
  private readonly logger = new Logger(HolidayAutoLoadService.name);

  constructor(
    @InjectRepository(HolidayAutoLoadSetting)
    private readonly settingRepository: Repository<HolidayAutoLoadSetting>,
    @InjectRepository(AttendanceHoliday)
    private readonly holidayRepository: Repository<AttendanceHoliday>,
    private readonly catalogService: HolidayCatalogService,
    private readonly leaveService: LeaveService,
    private readonly leaveAuditService: LeaveAuditService,
    private readonly notificationsService: NotificationsService,
    private readonly advisoryLockService: PostgresAdvisoryLockService,
  ) {}

  async getSettings(companyId: number) {
    return this.view(await this.settingRepository.findOneBy({ companyId }));
  }

  async updateSettings(
    companyId: number,
    dto: { enabled: boolean; country: HolidayImportCountry },
    actor: AuthenticatedUser,
  ) {
    const year = this.currentYear();
    const setting =
      (await this.settingRepository.findOneBy({ companyId })) ??
      this.settingRepository.create({
        companyId,
        enabled: false,
        lastLoadedYear: null,
        lastLoadedAt: null,
        lastCheckedAt: null,
        lastResult: null,
      });
    // Turning it on does not load now; the first automatic load is the next
    // 1 January. HR loads the current year with the drawer if needed.
    if (dto.enabled && !setting.enabled) {
      setting.lastLoadedYear = Math.max(setting.lastLoadedYear ?? year, year);
    }
    setting.enabled = dto.enabled;
    setting.countryCode = dto.country;
    setting.updatedByCompanyUserId = actor.companyMembershipId ?? null;
    const saved = await this.settingRepository.save(setting);
    await this.leaveAuditService.log({
      company_id: companyId,
      action: 'holiday.auto_load_settings_updated',
      entity_name: 'holiday_auto_load_settings',
      entity_id: companyId,
      actor,
      payload: { enabled: dto.enabled, country: dto.country },
    });
    return this.view(saved);
  }

  @Cron('0 30 0 * * *', { timeZone: SCHEDULE_TIME_ZONE })
  async runYearlyLoads(): Promise<void> {
    const { acquired } = await this.advisoryLockService.runWithLock(
      YEARLY_LOCK_KEY,
      async () => {
        const year = this.currentYear();
        const due = (
          await this.settingRepository.findBy({ enabled: true })
        ).filter((setting) => (setting.lastLoadedYear ?? 0) < year);
        for (const setting of due) {
          await this.safely(
            `yearly holiday load for company ${setting.companyId}`,
            () => this.loadYear(setting, year),
          );
        }
      },
    );
    if (!acquired) this.logger.log('Skipped yearly holiday load: lock held');
  }

  @Cron('0 0 3 * * 1', { timeZone: SCHEDULE_TIME_ZONE })
  async runEstimatedDateChecks(): Promise<void> {
    const { acquired } = await this.advisoryLockService.runWithLock(
      WEEKLY_LOCK_KEY,
      async () => {
        for (const setting of await this.settingRepository.findBy({
          enabled: true,
        })) {
          await this.safely(
            `estimated holiday check for company ${setting.companyId}`,
            () => this.checkEstimatedDates(setting),
          );
        }
      },
    );
    if (!acquired)
      this.logger.log('Skipped estimated holiday check: lock held');
  }

  /** Adds the year's holidays that are not in the calendar yet. */
  async loadYear(setting: HolidayAutoLoadSetting, year: number) {
    const country = holidayCatalogCountry(setting.countryCode);
    if (!country) return;
    const catalog = await this.catalogService.catalog(
      setting.companyId,
      country.code,
      year,
    );
    if (!catalog.holidays.length) {
      // Neither source had dates; try again on the next daily run.
      await this.saveResult(setting, {
        load: { year, status: 'no_dates', at: new Date().toISOString() },
      });
      return;
    }
    const fresh = catalog.holidays.filter((entry) => entry.status === 'new');
    const added = fresh.length
      ? (
          await this.leaveService.importReviewedHolidays(
            setting.companyId,
            {
              country: country.code,
              year,
              approval_reference:
                catalog.source === 'google'
                  ? "Automatic yearly load from Google's holiday calendar"
                  : 'Automatic yearly load from the offline holiday list',
              holidays: fresh.map((entry) => ({
                name: entry.name,
                holiday_date: entry.holiday_date,
                type: entry.type,
                is_provisional: entry.is_provisional,
              })),
            },
            undefined,
            'holiday.automatic_load',
          )
        ).holidays
      : [];
    await this.settingRepository.update(
      { companyId: setting.companyId },
      { lastLoadedYear: year, lastLoadedAt: new Date() },
    );
    await this.saveResult(setting, {
      load: {
        year,
        status: 'done',
        source: catalog.source,
        added: added.length,
        already_in_calendar: catalog.holidays.length - fresh.length,
        at: new Date().toISOString(),
      },
    });
    if (!added.length) return;

    const estimated = added.filter((row) => row.is_provisional).length;
    const leave = await this.openLeaveCovering(
      setting.companyId,
      added.map((row) => row.holiday_date),
    );
    await this.notifyHr(setting.companyId, {
      title: `${year} public holidays added`,
      message: [
        `${added.length} ${country.name} public holiday${added.length === 1 ? '' : 's'} for ${year} ${added.length === 1 ? 'was' : 'were'} added to the calendar.`,
        estimated
          ? `${estimated} ${estimated === 1 ? 'date is an estimate' : 'dates are estimates'} and will be updated automatically when announced.`
          : '',
        catalog.source === 'offline'
          ? "Google's holiday calendar was not available, so the dates come from the offline list: check them against the government notice."
          : '',
        this.leaveSentence(leave),
      ]
        .filter(Boolean)
        .join(' '),
      dedupeKey: `holiday-auto-load:${setting.companyId}:${year}`,
      metadata: { year, country: country.code, added, leave_requests: leave },
    });
  }

  /** Moves or confirms estimated dates from Google's holiday calendar. */
  async checkEstimatedDates(setting: HolidayAutoLoadSetting) {
    const country = holidayCatalogCountry(setting.countryCode);
    if (!country) return;
    const today = this.today();
    const rows = await this.holidayRepository.find({
      select: { id: true, name: true, date: true },
      where: {
        companyId: setting.companyId,
        branchId: IsNull(),
        // Rows HR edited lose the import tag and are left alone.
        importCountryCode: country.code,
        isProvisional: true,
        date: MoreThanOrEqual(today),
      },
    });
    const changes: DateChange[] = [];
    for (const year of [
      ...new Set(rows.map((row) => Number(row.date.slice(0, 4)))),
    ]) {
      const source = await this.catalogService.loadSource(country.code, year);
      // Only Google reflects announcements; the offline list is an estimate too.
      if (source.source !== 'google') continue;
      const updates = provisionalUpdates(
        rows.filter((row) => row.date.startsWith(`${year}-`)),
        source.holidays,
      ).filter((update) => update.date >= today);
      changes.push(...(await this.applyUpdates(setting.companyId, updates)));
    }
    await this.settingRepository.update(
      { companyId: setting.companyId },
      { lastCheckedAt: new Date() },
    );
    await this.saveResult(setting, {
      check: { updated: changes.length, at: new Date().toISOString() },
    });
    if (!changes.length) return;

    const leave = await this.openLeaveCovering(
      setting.companyId,
      changes.flatMap((change) => [change.from, change.to]),
    );
    await this.notifyHr(setting.companyId, {
      title: 'Holiday dates updated',
      message: [
        changes
          .map((change) =>
            change.from === change.to
              ? `${change.name} on ${formatDay(change.to)} is confirmed.`
              : `${change.name} moved from ${formatDay(change.from)} to ${formatDay(change.to)}${change.confirmed ? ' (confirmed)' : ' (still an estimate)'}.`,
          )
          .join(' '),
        this.leaveSentence(leave),
      ]
        .filter(Boolean)
        .join(' '),
      dedupeKey: `holiday-estimated-dates:${setting.companyId}:${today}`,
      metadata: { changes, leave_requests: leave },
    });
  }

  private async applyUpdates(
    companyId: number,
    updates: ReturnType<typeof provisionalUpdates>,
  ): Promise<DateChange[]> {
    if (!updates.length) return [];
    const movingIds = updates.map((update) => update.row.id);
    return this.holidayRepository.manager.transaction(async (manager) => {
      const repo = manager.getRepository(AttendanceHoliday);
      const changes: DateChange[] = [];
      for (const update of updates) {
        const holiday = await repo.findOne({
          where: { id: update.row.id, companyId },
          lock: { mode: 'pessimistic_write' },
        });
        // Skip rows HR changed since they were read.
        if (
          !holiday ||
          !holiday.isProvisional ||
          !holiday.importCountryCode ||
          holiday.date !== update.row.date
        ) {
          continue;
        }
        if (update.date !== holiday.date) {
          const sameDay = await repo.find({
            select: { id: true, name: true },
            where: {
              companyId,
              branchId: IsNull(),
              date: update.date,
              id: Not(In(movingIds)),
            },
          });
          const family = lunarFamily(holiday.name);
          if (
            sameDay.some(
              (other) =>
                normalizeHolidayName(other.name) ===
                  normalizeHolidayName(holiday.name) ||
                (family !== null && lunarFamily(other.name) === family),
            )
          ) {
            continue; // the holiday is already recorded on the new date
          }
        }
        const before = { date: holiday.date, is_provisional: true };
        holiday.date = update.date;
        holiday.isProvisional = !update.confirmed;
        await repo.save(holiday);
        await this.leaveAuditService.log(
          {
            company_id: companyId,
            action: 'holiday.automatic_update',
            entity_name: 'holiday',
            entity_id: holiday.id,
            payload: {
              before,
              after: {
                date: holiday.date,
                is_provisional: holiday.isProvisional,
              },
              source: 'google',
            },
          },
          manager,
        );
        changes.push({
          id: holiday.id,
          name: holiday.name,
          from: before.date,
          to: holiday.date,
          confirmed: update.confirmed,
        });
      }
      return changes;
    });
  }

  /** Open or approved leave requests whose period covers any of the dates. */
  private async openLeaveCovering(companyId: number, dates: string[]) {
    if (!dates.length) return [];
    const rows = await this.holidayRepository.manager.query<
      Array<{ id: number; leave_no: string }>
    >(
      `SELECT DISTINCT request.id, request.leave_no
       FROM leave_requests request
       WHERE request.company_id = $1
         AND request.status::text = ANY($2::text[])
         AND EXISTS (
           SELECT 1 FROM unnest($3::date[]) AS holiday(day)
           WHERE holiday.day BETWEEN request.start_date AND request.end_date
         )
       ORDER BY request.leave_no
       LIMIT 50`,
      [companyId, OPEN_LEAVE_STATUSES, [...new Set(dates)]],
    );
    return rows.map((row) => ({ id: Number(row.id), leave_no: row.leave_no }));
  }

  private leaveSentence(leave: Array<{ leave_no: string }>) {
    if (!leave.length) return '';
    const shown = leave.slice(0, 10).map((row) => row.leave_no);
    const more =
      leave.length > shown.length
        ? ` and ${leave.length - shown.length} more`
        : '';
    return `${leave.length} leave request${leave.length === 1 ? ' covers' : 's cover'} these dates (${shown.join(', ')}${more}): check ${leave.length === 1 ? 'its' : 'their'} day count${leave.length === 1 ? '' : 's'}.`;
  }

  private async notifyHr(
    companyId: number,
    notice: {
      title: string;
      message: string;
      dedupeKey: string;
      metadata: Record<string, unknown>;
    },
  ) {
    const recipients = await findHrAlertRecipients(
      this.holidayRepository.manager,
      companyId,
    );
    for (const { id } of recipients) {
      try {
        await this.notificationsService.createAndPush({
          company_id: companyId,
          receiver_company_user_id: id,
          type: NOTIFICATION_TYPE,
          category: NotificationCategoryEnum.HR,
          title: notice.title,
          message: notice.message,
          related_module: 'leave',
          entity_type: 'HOLIDAY_CALENDAR',
          action_url: HOLIDAYS_URL,
          channels: [NotificationChannelEnum.IN_APP],
          dedupe_key: notice.dedupeKey,
          metadata: { ...notice.metadata, action_label: 'Review holidays' },
        });
      } catch (error) {
        this.logger.error(
          `Failed to notify company user ${id} about ${notice.dedupeKey}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
  }

  private async saveResult(
    setting: HolidayAutoLoadSetting,
    patch: Record<string, unknown>,
  ) {
    const current = await this.settingRepository.findOneBy({
      companyId: setting.companyId,
    });
    if (!current) return;
    current.lastResult = { ...(current.lastResult ?? {}), ...patch };
    await this.settingRepository.save(current);
  }

  private async safely(label: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (error) {
      this.logger.error(
        `Failed ${label}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private view(setting: HolidayAutoLoadSetting | null) {
    const year = this.currentYear();
    const nextYear = setting?.enabled
      ? (setting.lastLoadedYear ?? year - 1) + 1
      : null;
    return {
      enabled: setting?.enabled ?? false,
      country: setting?.countryCode ?? null,
      // A missed 1 January run is caught up at the next daily run.
      next_load_on:
        nextYear === null
          ? null
          : nextYear > year
            ? `${nextYear}-01-01`
            : this.today(),
      last_loaded_year: setting?.lastLoadedYear ?? null,
      last_loaded_at: setting?.lastLoadedAt ?? null,
      last_checked_at: setting?.lastCheckedAt ?? null,
      last_result: setting?.lastResult ?? null,
    };
  }

  private today() {
    return formatDateInTimeZone(new Date(), SCHEDULE_TIME_ZONE);
  }

  private currentYear() {
    return Number(this.today().slice(0, 4));
  }
}
