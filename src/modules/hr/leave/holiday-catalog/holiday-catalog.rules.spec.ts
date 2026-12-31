import Holidays from 'date-holidays';
import {
  classifyHoliday,
  matchCatalog,
  offlineCatalog,
  parseGoogleHolidayFeed,
  provisionalUpdates,
} from './holiday-catalog.rules';

const event = (
  start: string,
  end: string,
  summary: string,
  description: string,
) =>
  [
    'BEGIN:VEVENT',
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    `DESCRIPTION:${description}`,
    `SUMMARY:${summary}`,
    'END:VEVENT',
  ].join('\r\n');

const FEED = [
  'BEGIN:VCALENDAR',
  event('20270112', '20270113', 'Zanzibar Revolution Day', 'Public holiday'),
  event('20270310', '20270311', 'Eid el Fitri (tentative)', 'Public holiday'),
  event(
    '20270311',
    '20270312',
    'Eid el Fitri Holiday (tentative)',
    'Public holiday',
  ),
  event('20270326', '20270327', 'Good Friday', 'Public holiday'),
  event(
    '20270328',
    '20270329',
    'Easter Sunday',
    'Observance\\nTo hide observances\\, go to Google Calendar Setting',
  ),
  event('20271209', '20271210', 'Republic Day', 'Public holiday'),
  event('20271226', '20271227', 'Boxing Day', 'Public holiday'),
  event('20271224', '20271226', 'Two-day Test', 'Public holiday'),
  'END:VCALENDAR',
].join('\r\n');

describe('holiday catalog rules', () => {
  it('keeps public holidays from the Google feed and marks tentative dates provisional', () => {
    const rows = parseGoogleHolidayFeed(FEED);
    expect(rows.map((row) => `${row.date} ${row.name}`)).toEqual([
      '2027-01-12 Zanzibar Revolution Day',
      '2027-03-10 Eid el Fitri',
      '2027-03-11 Eid el Fitri Holiday',
      '2027-03-26 Good Friday',
      '2027-12-09 Republic Day',
      '2027-12-24 Two-day Test',
      '2027-12-25 Two-day Test (Day 2)',
      '2027-12-26 Boxing Day',
    ]);
    const eid = rows.find((row) => row.name === 'Eid el Fitri')!;
    expect(eid).toMatchObject({ type: 'RELIGIOUS', isProvisional: true });
    expect(rows.find((row) => row.name === 'Republic Day')).toMatchObject({
      type: 'PUBLIC',
      isProvisional: false,
    });
  });

  it('classifies religious holidays by name', () => {
    for (const name of [
      'Idd ul-Fitr',
      'Eid al-Adha',
      'Maulid',
      'Good Friday',
      'Easter Monday',
      'Christmas Day',
    ]) {
      expect(classifyHoliday(name)).toBe('RELIGIOUS');
    }
    for (const name of ['Boxing Day', 'Saba Saba', 'Union Day', 'Labour Day']) {
      expect(classifyHoliday(name)).toBe('PUBLIC');
    }
  });

  it('fixes the offline Tanzania list: Zanzibar date, both Eid days, Boxing Day', () => {
    const rows = offlineCatalog(
      'TZ',
      2027,
      new Holidays('TZ', { languages: ['en'] }).getHolidays(2027),
    );
    const byName = (name: string) =>
      rows.filter((row) => row.name.startsWith(name));
    expect(byName('Zanzibar Revolution Day').map((row) => row.date)).toEqual([
      '2027-01-12',
    ]);
    expect(
      byName('End of Ramadan').map((row) => [row.date, row.isProvisional]),
    ).toEqual([
      ['2027-03-09', true],
      ['2027-03-10', true],
    ]);
    expect(rows.find((row) => row.date === '2027-12-26')?.name).toBe(
      'Boxing Day',
    );
    expect(rows.find((row) => row.name === 'Good Friday')).toMatchObject({
      type: 'RELIGIOUS',
      isProvisional: false,
    });
    expect(rows.some((row) => /easter sunday/i.test(row.name))).toBe(false);
  });

  it('matches same-date holidays and moved moon-based dates once each', () => {
    const catalog = [
      { name: 'Eid el Fitri', date: '2027-03-10' },
      { name: 'Eid el Fitri Holiday', date: '2027-03-11' },
      { name: 'Republic Day', date: '2027-12-09' },
      { name: 'Zanzibar Revolution Day', date: '2027-01-12' },
      { name: 'Union Day', date: '2027-04-26' },
    ];
    const existing = [
      { id: 1, name: 'End of Ramadan (Eid al-Fitr)', date: '2027-03-09' },
      { id: 2, name: 'Independence Day', date: '2027-12-09' },
      { id: 3, name: 'Zanzibar Revolution Day', date: '2027-01-02' },
      { id: 4, name: 'Union Day', date: '2027-04-26' },
    ];
    expect(matchCatalog(catalog, existing)).toEqual([
      { status: 'moved', existing: existing[0] },
      { status: 'new' },
      { status: 'exists', existing: existing[1] },
      { status: 'new' },
      { status: 'exists', existing: existing[3] },
    ]);
  });

  it('does not match a moon-based holiday more than three days away', () => {
    expect(
      matchCatalog(
        [{ name: 'Eid al-Adha', date: '2027-05-17' }],
        [{ id: 9, name: 'Eid al-Adha', date: '2027-05-12' }],
      ),
    ).toEqual([{ status: 'new' }]);
  });

  describe('provisionalUpdates', () => {
    const source = (date: string, name: string, isProvisional: boolean) => ({
      name,
      date,
      type: 'RELIGIOUS' as const,
      isProvisional,
    });

    it('moves a two-day Eid in order and confirms it', () => {
      const rows = [
        { id: 1, name: 'End of Ramadan (Eid al-Fitr)', date: '2027-03-09' },
        {
          id: 2,
          name: 'End of Ramadan (Eid al-Fitr) (Day 2)',
          date: '2027-03-10',
        },
      ];
      expect(
        provisionalUpdates(rows, [
          source('2027-03-10', 'Eid el Fitri', false),
          source('2027-03-11', 'Eid el Fitri Holiday', false),
        ]),
      ).toEqual([
        { row: rows[0], date: '2027-03-10', confirmed: true },
        { row: rows[1], date: '2027-03-11', confirmed: true },
      ]);
    });

    it('confirms a date that did not move and leaves unchanged estimates out', () => {
      const rows = [
        { id: 3, name: 'Maulid', date: '2027-08-15' },
        { id: 4, name: 'Eid al-Adha', date: '2027-05-17' },
      ];
      expect(
        provisionalUpdates(rows, [
          source('2027-08-15', 'Maulid', false),
          source('2027-05-17', 'Eid al-Adha', true),
        ]),
      ).toEqual([{ row: rows[0], date: '2027-08-15', confirmed: true }]);
    });

    it('ignores source dates more than three days away or of another holiday', () => {
      expect(
        provisionalUpdates(
          [{ id: 5, name: 'Eid al-Adha', date: '2027-05-10' }],
          [
            source('2027-05-17', 'Eid al-Adha', false),
            source('2027-05-11', 'Maulid', false),
          ],
        ),
      ).toEqual([]);
    });
  });
});
