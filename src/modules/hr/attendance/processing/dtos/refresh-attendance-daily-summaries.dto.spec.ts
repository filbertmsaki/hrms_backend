import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RefreshAttendanceDailySummariesDto } from './refresh-attendance-daily-summaries.dto';

describe('RefreshAttendanceDailySummariesDto dates', () => {
  it('accepts valid camelCase dates', async () => {
    const dto = plainToInstance(RefreshAttendanceDailySummariesDto, {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
    });
    expect(await validate(dto)).toHaveLength(0);
  });

  it('rejects invalid camelCase dates', async () => {
    const dto = plainToInstance(RefreshAttendanceDailySummariesDto, {
      startDate: 'invalid',
      endDate: 'invalid',
    });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(['startDate', 'endDate']),
    );
  });

  it('accepts valid snake_case dates', async () => {
    const dto = plainToInstance(RefreshAttendanceDailySummariesDto, {
      start_date: '2026-11-01',
      end_date: '2026-11-30',
    });
    expect(await validate(dto)).toHaveLength(0);
  });
});
