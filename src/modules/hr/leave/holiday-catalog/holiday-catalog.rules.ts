/**
 * Pure rules for the public-holiday catalog: reading Google's holiday feed,
 * the offline date-holidays fallback, public/religious classification and
 * matching catalog dates against holidays already in a company calendar.
 */

export type CatalogHolidayType = 'PUBLIC' | 'RELIGIOUS';

export interface CatalogHoliday {
  name: string;
  /** YYYY-MM-DD */
  date: string;
  type: CatalogHolidayType;
  /** Moon-based or announced date that may still move. */
  isProvisional: boolean;
}

export interface ExistingCalendarHoliday {
  id: number;
  name: string;
  date: string;
  importCountryCode?: string | null;
}

export type CatalogMatch =
  | { status: 'new' }
  | { status: 'exists' | 'moved'; existing: ExistingCalendarHoliday };

const RELIGIOUS_NAME =
  /\b(eid|idd|id el|fitr|fitri|adha|haji|hajj|arafat|maulid|mawlid|milad|mouloud|prophet|islamic new year|hijri|muharram|ashura|good friday|holy saturday|easter|christmas|epiphany|ascension|whit|pentecost|assumption|all saints|true cross|meskel|timkat|genna|fasika|diwali|deepavali)\b/i;

/** Families of moon-based holidays, so a moved date still matches. */
const LUNAR_FAMILIES: Array<[string, RegExp]> = [
  ['eid-al-fitr', /fitr|fitri|end of ramadan/i],
  ['eid-al-adha', /adha|haji|hajj|sacrifice|arafat/i],
  ['maulid', /maulid|mawlid|milad|mouloud|prophet/i],
  ['islamic-new-year', /islamic new year|hijri|muharram/i],
  ['ashura', /ashura/i],
];

const HIJRI_RULE =
  /(muharram|safar|rabi|jumada|rajab|sha.?ban|ramadan|shawwal|dhu)/i;

/** A moved moon-based date is matched within this many days. */
export const LUNAR_MATCH_WINDOW_DAYS = 3;

export function classifyHoliday(name: string): CatalogHolidayType {
  return RELIGIOUS_NAME.test(name) ? 'RELIGIOUS' : 'PUBLIC';
}

export function lunarFamily(name: string): string | null {
  return LUNAR_FAMILIES.find(([, pattern]) => pattern.test(name))?.[0] ?? null;
}

export function normalizeHolidayName(name: string) {
  return name
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function dayDistance(left: string, right: string) {
  return Math.round(
    (Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) /
      86_400_000,
  );
}

function icsDate(value: string | undefined) {
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(value ?? '');
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function unescapeIcs(value: string) {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\([,;\\])/g, '$1')
    .trim();
}

/** Adds "(Day n)" rows for a holiday that spans several days. */
function expandDays(
  base: Omit<CatalogHoliday, 'date'>,
  start: string,
  days: number,
): CatalogHoliday[] {
  return Array.from({ length: Math.max(1, days) }, (_, index) => ({
    ...base,
    name: index === 0 ? base.name : `${base.name} (Day ${index + 1})`,
    date: addDays(start, index),
  }));
}

function uniqueSorted(rows: CatalogHoliday[]) {
  const seen = new Set<string>();
  return rows
    .filter((row) => {
      const key = `${row.date}:${normalizeHolidayName(row.name)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (left, right) =>
        left.date.localeCompare(right.date) ||
        left.name.localeCompare(right.name),
    );
}

/**
 * Reads Google's public holiday calendar (iCalendar). Keeps only events Google
 * describes as "Public holiday"; observances such as Mothers' Day are dropped.
 * "(tentative)" in the title marks a provisional date.
 */
export function parseGoogleHolidayFeed(text: string): CatalogHoliday[] {
  const unfolded = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
  const rows: CatalogHoliday[] = [];
  for (const block of unfolded.split('BEGIN:VEVENT').slice(1)) {
    const fields = new Map<string, string>();
    for (const line of block.split('END:VEVENT')[0].split('\n')) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const key = line.slice(0, colon).split(';')[0].toUpperCase();
      if (!fields.has(key)) fields.set(key, line.slice(colon + 1));
    }
    if ((fields.get('STATUS') ?? '').toUpperCase() === 'CANCELLED') continue;
    const description = unescapeIcs(fields.get('DESCRIPTION') ?? '');
    if (!/^public holiday/i.test(description)) continue;
    const start = icsDate(fields.get('DTSTART'));
    const rawName = unescapeIcs(fields.get('SUMMARY') ?? '');
    if (!start || !rawName) continue;
    const end = icsDate(fields.get('DTEND'));
    const isProvisional = /\(tentative\)/i.test(rawName);
    const name = rawName.replace(/\s*\(tentative\)\s*/gi, ' ').trim();
    const days = end ? dayDistance(end, start) : 1;
    rows.push(
      ...expandDays(
        { name, type: classifyHoliday(name), isProvisional },
        start,
        days,
      ),
    );
  }
  return uniqueSorted(rows);
}

/** Minimal shape of a date-holidays entry, so this file stays pure. */
export interface OfflineHolidayEntry {
  date: string;
  start: Date;
  end: Date;
  name: string;
  type: string;
  rule: string;
}

/** Known errors in the offline package's data, corrected per country. */
const OFFLINE_DATE_FIXES: Record<
  string,
  Array<{ name: RegExp; monthDay: string }>
> = {
  // date-holidays has 2 January; the revolution was on 12 January 1964.
  TZ: [{ name: /^zanzibar revolution day$/i, monthDay: '01-12' }],
};

/** Converts date-holidays output for one year into catalog rows. */
export function offlineCatalog(
  country: string,
  year: number,
  entries: OfflineHolidayEntry[],
): CatalogHoliday[] {
  const rows: CatalogHoliday[] = [];
  for (const entry of entries) {
    if (String(entry.type).toLowerCase() !== 'public') continue;
    let name = entry.name.replace(/’/g, "'").trim();
    let start = entry.date.slice(0, 10);
    const fix = OFFLINE_DATE_FIXES[country]?.find((item) =>
      item.name.test(name),
    );
    if (fix) start = `${year}-${fix.monthDay}`;
    if (/christmas/i.test(name) && start.endsWith('-12-26')) {
      name = 'Boxing Day';
    }
    const days = Math.round(
      (entry.end.getTime() - entry.start.getTime()) / 86_400_000,
    );
    rows.push(
      ...expandDays(
        {
          name,
          type: classifyHoliday(name),
          isProvisional: HIJRI_RULE.test(entry.rule ?? ''),
        },
        start,
        days,
      ),
    );
  }
  return uniqueSorted(rows.filter((row) => row.date.startsWith(`${year}-`)));
}

/**
 * Matches catalog dates against holidays already in the company calendar,
 * each existing holiday at most once:
 *  1. same date and same name → exists
 *  2. same date, other name (e.g. "Republic Day" vs "Independence Day") → exists
 *  3. moon-based holiday of the same family within a few days → moved
 */
export function matchCatalog(
  catalog: Array<Pick<CatalogHoliday, 'name' | 'date'>>,
  existing: ExistingCalendarHoliday[],
): CatalogMatch[] {
  const used = new Set<number>();
  const result: CatalogMatch[] = catalog.map(() => ({ status: 'new' }));
  const take = (
    index: number,
    status: 'exists' | 'moved',
    row: ExistingCalendarHoliday,
  ) => {
    used.add(row.id);
    result[index] = { status, existing: row };
  };

  catalog.forEach((item, index) => {
    const row = existing.find(
      (candidate) =>
        !used.has(candidate.id) &&
        candidate.date === item.date &&
        normalizeHolidayName(candidate.name) ===
          normalizeHolidayName(item.name),
    );
    if (row) take(index, 'exists', row);
  });

  catalog.forEach((item, index) => {
    if (result[index].status !== 'new') return;
    const row = existing.find(
      (candidate) => !used.has(candidate.id) && candidate.date === item.date,
    );
    if (row) take(index, 'exists', row);
  });

  catalog
    .map((item, index) => ({ item, index }))
    .sort((left, right) => left.item.date.localeCompare(right.item.date))
    .forEach(({ item, index }) => {
      if (result[index].status !== 'new') return;
      const family = lunarFamily(item.name);
      if (!family) return;
      const row = existing
        .filter(
          (candidate) =>
            !used.has(candidate.id) &&
            lunarFamily(candidate.name) === family &&
            Math.abs(dayDistance(candidate.date, item.date)) <=
              LUNAR_MATCH_WINDOW_DAYS,
        )
        .sort(
          (left, right) =>
            Math.abs(dayDistance(left.date, item.date)) -
            Math.abs(dayDistance(right.date, item.date)),
        )[0];
      if (row) take(index, 'moved', row);
    });

  return result;
}

export interface ProvisionalUpdate {
  row: ExistingCalendarHoliday;
  /** Date the source now gives; may equal the row's date. */
  date: string;
  /** The source no longer marks the date as tentative. */
  confirmed: boolean;
}

/**
 * Pairs estimated calendar rows with the source's current dates for the same
 * holiday (same moon-based family, or same name for other estimated days)
 * within a few days. Rows and source dates are paired in date order, so a
 * two-day Eid keeps day 1 before day 2. Rows with nothing to change are left out.
 */
export function provisionalUpdates(
  rows: ExistingCalendarHoliday[],
  source: CatalogHoliday[],
): ProvisionalUpdate[] {
  const groupOf = (name: string) =>
    lunarFamily(name) ?? `name:${normalizeHolidayName(name)}`;
  const byDate = <T extends { date: string }>(items: T[]) =>
    [...items].sort((left, right) => left.date.localeCompare(right.date));
  const used = new Set<CatalogHoliday>();
  const updates: ProvisionalUpdate[] = [];
  let previous: { group: string; date: string } | null = null;
  for (const row of byDate(rows)) {
    const group = groupOf(row.name);
    const match = byDate(source).find(
      (entry) =>
        !used.has(entry) &&
        groupOf(entry.name) === group &&
        Math.abs(dayDistance(entry.date, row.date)) <=
          LUNAR_MATCH_WINDOW_DAYS &&
        // Keep the order of a multi-day holiday.
        !(previous?.group === group && entry.date <= previous.date),
    );
    if (!match) continue;
    used.add(match);
    previous = { group, date: match.date };
    if (match.date !== row.date || !match.isProvisional) {
      updates.push({
        row,
        date: match.date,
        confirmed: !match.isProvisional,
      });
    }
  }
  return updates;
}
