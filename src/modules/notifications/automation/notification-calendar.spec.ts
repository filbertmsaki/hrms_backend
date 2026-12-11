import {
  birthdayInYear,
  isDuringQuietTime,
  notificationLocalInstant,
  notificationOccurrenceTime,
} from './notification-calendar';
import {
  classifyDeliveryFailure,
  nextDeliveryAttempt,
} from '../notification-retry';
import { NotificationDeliveryStatusEnum } from '../enums/notification-delivery-status.enum';

describe('Notification scheduling and retry policy', () => {
  it('uses the selected company time zone', () => {
    expect(
      notificationLocalInstant(
        '2026-12-11',
        '08:00',
        'Africa/Dar_es_Salaam',
      ).toISOString(),
    ).toBe('2026-12-11T05:00:00.000Z');
    expect(
      notificationLocalInstant(
        '2026-12-11',
        '08:00',
        'America/New_York',
      ).toISOString(),
    ).toBe('2026-12-11T13:00:00.000Z');
  });

  it('counts workdays across weekend and public holiday and supports Saturday work', () => {
    const holiday = (date: string) => date === '2027-01-04';
    expect(
      notificationOccurrenceTime(
        '2027-01-01',
        'Africa/Dar_es_Salaam',
        1440,
        { calendar: 'WORKING' },
        holiday,
      ).toISOString(),
    ).toBe('2027-01-05T05:00:00.000Z');
    expect(
      notificationOccurrenceTime(
        '2027-01-01',
        'Africa/Dar_es_Salaam',
        1440,
        { calendar: 'WORKING', workingDays: [1, 2, 3, 4, 5, 6] },
        holiday,
      ).toISOString(),
    ).toBe('2027-01-02T05:00:00.000Z');
  });

  it('resolves every leap-day behavior and overnight quiet hours', () => {
    expect(birthdayInYear('02-29', 2028, 'FEB_28')).toBe('2028-02-29');
    expect(birthdayInYear('02-29', 2027, 'FEB_28')).toBe('2027-02-28');
    expect(birthdayInYear('02-29', 2027, 'MAR_01')).toBe('2027-03-01');
    expect(birthdayInYear('02-29', 2027)).toBeNull();
    expect(
      isDuringQuietTime(
        new Date('2026-12-11T21:00:00Z'),
        'Africa/Dar_es_Salaam',
        '22:00',
        '07:00',
      ),
    ).toBe(true);
    expect(
      isDuringQuietTime(
        new Date('2026-12-11T04:00:00Z'),
        'Africa/Dar_es_Salaam',
        '22:00',
        '07:00',
      ),
    ).toBe(false);
  });

  it('retries defensible temporary failures and never guesses the outcome of timeouts', () => {
    expect(
      classifyDeliveryFailure({ response: { status: 429 } }, 1).status,
    ).toBe(NotificationDeliveryStatusEnum.RETRYING);
    expect(
      classifyDeliveryFailure({ response: { status: 429 } }, 5).status,
    ).toBe(NotificationDeliveryStatusEnum.PERMANENT_FAILURE);
    expect(classifyDeliveryFailure({ code: 'ETIMEDOUT' }, 1).status).toBe(
      NotificationDeliveryStatusEnum.UNKNOWN,
    );
    expect(classifyDeliveryFailure({ responseCode: 550 }, 1).status).toBe(
      NotificationDeliveryStatusEnum.PERMANENT_FAILURE,
    );
    expect(nextDeliveryAttempt(2, 0).getTime()).toBeGreaterThanOrEqual(120_000);
  });
});
