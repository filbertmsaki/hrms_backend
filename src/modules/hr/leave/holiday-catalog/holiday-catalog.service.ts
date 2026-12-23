import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Holidays from 'date-holidays';
import { Between, IsNull, Repository } from 'typeorm';
import { AttendanceHoliday } from '../../attendance/holidays/entities/holiday.entity';
import {
  holidayCatalogCountry,
  type HolidayImportCountry,
} from './holiday-catalog.countries';
import {
  addDays,
  type CatalogHoliday,
  type ExistingCalendarHoliday,
  LUNAR_MATCH_WINDOW_DAYS,
  matchCatalog,
  offlineCatalog,
  parseGoogleHolidayFeed,
} from './holiday-catalog.rules';

export type CatalogSource = 'google' | 'offline';

const GOOGLE_TIMEOUT_MS = 8_000;
const GOOGLE_CACHE_MS = 12 * 60 * 60 * 1000;
/** After a failed fetch, use the offline list for a while instead of waiting again. */
const GOOGLE_FAILURE_CACHE_MS = 10 * 60 * 1000;

interface CachedFeed {
  expiresAt: number;
  holidays: CatalogHoliday[] | null;
}

@Injectable()
export class HolidayCatalogService {
  private readonly logger = new Logger(HolidayCatalogService.name);
  private readonly feeds = new Map<string, CachedFeed>();
  private readonly inFlight = new Map<
    string,
    Promise<CatalogHoliday[] | null>
  >();

  constructor(
    @InjectRepository(AttendanceHoliday)
    private readonly holidayRepository: Repository<AttendanceHoliday>,
  ) {}

  /** Public and religious holidays for a country and year, checked against the company calendar. */
  async catalog(
    companyId: number,
    countryCode: HolidayImportCountry,
    year: number,
  ) {
    const country = holidayCatalogCountry(countryCode);
    if (!country) throw new BadRequestException('Unsupported country.');
    const loaded = await this.loadSource(countryCode, year);
    const existing = await this.existingCompanyHolidays(
      this.holidayRepository,
      companyId,
      `${year}-01-01`,
      `${year}-12-31`,
    );
    const matches = matchCatalog(loaded.holidays, existing);
    const matchedIds = new Set(
      matches.flatMap((match) =>
        match.status === 'new' ? [] : [match.existing.id],
      ),
    );
    const view = (row: ExistingCalendarHoliday) => ({
      id: row.id,
      name: row.name,
      holiday_date: row.date,
    });
    return {
      country: country.code,
      country_name: country.name,
      year,
      source: loaded.source,
      warning: loaded.warning,
      holidays: loaded.holidays.map((holiday, index) => {
        const match = matches[index];
        return {
          name: holiday.name,
          holiday_date: holiday.date,
          type: holiday.type,
          is_provisional: holiday.isProvisional,
          status: match.status,
          existing: match.status === 'new' ? null : view(match.existing),
        };
      }),
      // Earlier imports for this country that the source no longer lists.
      not_in_source: existing
        .filter(
          (row) =>
            row.importCountryCode === country.code &&
            row.date.startsWith(`${year}-`) &&
            !matchedIds.has(row.id),
        )
        .map(view),
    };
  }

  /** Company-wide holidays around a date range, widened for moved moon-based dates. */
  async existingCompanyHolidays(
    repository: Repository<AttendanceHoliday>,
    companyId: number,
    from: string,
    to: string,
  ): Promise<ExistingCalendarHoliday[]> {
    const rows = await repository.find({
      select: { id: true, name: true, date: true, importCountryCode: true },
      where: {
        companyId,
        branchId: IsNull(),
        date: Between(
          addDays(from, -LUNAR_MATCH_WINDOW_DAYS),
          addDays(to, LUNAR_MATCH_WINDOW_DAYS),
        ),
      },
      order: { date: 'ASC', id: 'ASC' },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      date: row.date,
      importCountryCode: row.importCountryCode,
    }));
  }

  /** The year's holidays from Google, or the offline list when Google has none. */
  async loadSource(
    country: HolidayImportCountry,
    year: number,
  ): Promise<{
    source: CatalogSource;
    holidays: CatalogHoliday[];
    warning: string | null;
  }> {
    const feed = await this.googleFeed(country);
    const fromGoogle =
      feed?.filter((row) => row.date.startsWith(`${year}-`)) ?? [];
    if (fromGoogle.length) {
      return { source: 'google', holidays: fromGoogle, warning: null };
    }
    return {
      source: 'offline',
      holidays: this.offline(country, year),
      warning: feed
        ? `Google's holiday calendar has no dates for ${year} yet. This list is calculated offline; check every date against the government notice.`
        : "Google's holiday calendar could not be reached. This list is calculated offline; check every date against the government notice.",
    };
  }

  private offline(country: HolidayImportCountry, year: number) {
    try {
      const calendar = new Holidays(country, { languages: ['en'] });
      return offlineCatalog(country, year, calendar.getHolidays(year) || []);
    } catch (error) {
      this.logger.warn(
        `Offline holiday list failed for ${country} ${year}: ${String(error)}`,
      );
      return [];
    }
  }

  private async googleFeed(country: HolidayImportCountry) {
    const cached = this.feeds.get(country);
    if (cached && cached.expiresAt > Date.now()) return cached.holidays;
    const pending = this.inFlight.get(country);
    if (pending) return pending;
    const request = this.fetchGoogleFeed(country)
      .then((holidays) => {
        this.feeds.set(country, {
          holidays,
          expiresAt: Date.now() + GOOGLE_CACHE_MS,
        });
        return holidays;
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Google holiday calendar unavailable for ${country}: ${String(error)}`,
        );
        this.feeds.set(country, {
          holidays: null,
          expiresAt: Date.now() + GOOGLE_FAILURE_CACHE_MS,
        });
        return null;
      })
      .finally(() => this.inFlight.delete(country));
    this.inFlight.set(country, request);
    return request;
  }

  /** Overridable in tests. */
  protected async fetchGoogleFeed(country: HolidayImportCountry) {
    const calendarId = `${holidayCatalogCountry(country)!.google}#holiday@group.v.calendar.google.com`;
    const response = await fetch(
      `https://calendar.google.com/calendar/ical/${encodeURIComponent(calendarId)}/public/basic.ics`,
      { signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (!text.includes('BEGIN:VCALENDAR')) {
      throw new Error('Response is not a calendar');
    }
    return parseGoogleHolidayFeed(text);
  }
}
