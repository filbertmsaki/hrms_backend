import type { SalaryComponent } from './entities/salary-component.entity';

export const earningAttendanceMetrics = [
  'approved_overtime_minutes',
  'approved_call_out_minutes',
  'qualifying_shift_work',
  'night_work_minutes',
  'holiday_work_minutes',
  'rest_day_work_minutes',
  'on_call_minutes',
  'standby_minutes',
] as const;

export type EarningAttendanceMetric = (typeof earningAttendanceMetrics)[number];

const originalCodes: Partial<Record<string, EarningAttendanceMetric>> = {
  OVERTIME: 'approved_overtime_minutes',
  SHIFT_ALLOWANCE: 'qualifying_shift_work',
  NIGHT_SHIFT_PREMIUM: 'night_work_minutes',
  HOLIDAY_WORK_PREMIUM: 'holiday_work_minutes',
  REST_DAY_WORK_PREMIUM: 'rest_day_work_minutes',
};

export function earningAttendanceMetric(
  component: Pick<SalaryComponent, 'code' | 'calculationConfig'>,
) {
  return (
    component.calculationConfig?.attendance_metric ??
    originalCodes[component.code]
  );
}
