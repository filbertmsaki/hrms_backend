import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import {
  addDaysToDateOnly,
  attendanceWallTime,
  formatDateInTimeZone,
  zonedDayBounds,
  buildDateOnlyRange,
  formatDateOnly,
  normalizeDateInput,
} from './hr.utils';

describe('hr.utils date-only helpers', () => {
  it('keeps UTC-midnight dates on the same calendar day', () => {
    expect(formatDateOnly(new Date('2026-06-12T00:00:00.000Z'))).toBe(
      '2026-06-12',
    );
  });

  it('builds an inclusive date range without shifting days', () => {
    expect(buildDateOnlyRange('2026-06-12', '2026-06-14')).toEqual([
      '2026-06-12',
      '2026-06-13',
      '2026-06-14',
    ]);
  });

  it('adds days to date-only values without timezone drift', () => {
    expect(addDaysToDateOnly('2026-06-12', 1)).toBe('2026-06-13');
  });

  it('stays stable when the process timezone is behind UTC', () => {
    const script = `
      const utils = require(${JSON.stringify(
        join(process.cwd(), 'src/modules/hr/shared/hr.utils.ts'),
      )});
      console.log(JSON.stringify({
        formatted: utils.formatDateOnly(new Date('2026-06-12T00:00:00.000Z')),
        normalized: utils.normalizeDateInput('2026-06-12T00:00:00.000Z', 'x'),
        range: utils.buildDateOnlyRange('2026-06-12', '2026-06-14'),
        plusOne: utils.addDaysToDateOnly('2026-06-12', 1),
      }));
    `;

    const output = execFileSync(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', '-e', script],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          TZ: 'America/Los_Angeles',
        },
        encoding: 'utf8',
      },
    );

    expect(JSON.parse(output)).toEqual({
      formatted: '2026-06-12',
      normalized: '2026-06-12',
      range: ['2026-06-12', '2026-06-13', '2026-06-14'],
      plusOne: '2026-06-13',
    });
  });

  it('normalizes ISO date-time inputs without changing the day', () => {
    expect(normalizeDateInput('2026-06-12T00:00:00.000Z', 'date')).toBe(
      '2026-06-12',
    );
  });
});

describe('formatDateInTimeZone (attendance day ends 23:59 local)', () => {
  const tz = 'Africa/Dar_es_Salaam';

  it('keeps 23:59 EAT on the same day', () => {
    expect(formatDateInTimeZone(new Date('2026-11-26T20:59:00Z'), tz)).toBe(
      '2026-11-26',
    );
  });

  it('moves 00:00 EAT to the next day even though UTC is still the day before', () => {
    expect(formatDateInTimeZone(new Date('2026-11-26T21:00:00Z'), tz)).toBe(
      '2026-11-27',
    );
    expect(formatDateInTimeZone(new Date('2026-11-26T23:30:00Z'), tz)).toBe(
      '2026-11-27',
    );
  });
});

describe('zonedDayBounds', () => {
  it.each([
    ['2026-03-08', '2026-03-08T05:00:00.000Z', 23],
    ['2026-11-01', '2026-11-01T04:00:00.000Z', 25],
  ])(
    'bounds a New York date spanning a clock change',
    (date, expectedStart, hours) => {
      const { start, end } = zonedDayBounds(date, 'America/New_York');
      expect(start.toISOString()).toBe(expectedStart);
      expect(end.getTime() - start.getTime() + 1).toBe(hours * 3_600_000);
    },
  );

  it.each([
    ['2026-03-08', '01:30', '2026-03-08T06:30:00.000Z'],
    ['2026-03-08', '02:30', '2026-03-08T07:30:00.000Z'],
    ['2026-11-01', '01:30', '2026-11-01T05:30:00.000Z'],
    ['2026-11-01', '02:30', '2026-11-01T07:30:00.000Z'],
  ])('resolves New York wall time %s %s', (date, time, expected) => {
    expect(
      attendanceWallTime(date, time, 'America/New_York').toISOString(),
    ).toBe(expected);
  });

  it('spans 00:00 to 23:59:59.999 local time in EAT', () => {
    const { start, end } = zonedDayBounds('2026-11-25', 'Africa/Dar_es_Salaam');
    expect(start.toISOString()).toBe('2026-11-24T21:00:00.000Z');
    expect(end.toISOString()).toBe('2026-11-25T20:59:59.999Z');
  });

  it('excludes the previous evening punch from the next attendance day', () => {
    const { start } = zonedDayBounds('2026-11-25', 'Africa/Dar_es_Salaam');
    const previousEvening = new Date('2026-11-24T20:34:02+03:00');
    expect(previousEvening.getTime()).toBeLessThan(start.getTime());
  });
});
