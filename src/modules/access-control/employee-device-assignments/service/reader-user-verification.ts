import type {
  HikvisionDeviceUserInput,
  HikvisionNormalizedUser,
} from '../../../hikvision/hikvision-user-management.service';

export type ReaderUserVerification = {
  status: 'VERIFIED' | 'MISMATCH' | 'UNAVAILABLE';
  checked_at: string;
  differences: string[];
};

function normalizeList(value?: string | null): string {
  return [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ]
    .sort()
    .join(',');
}

function normalizePlans(
  plans?: HikvisionDeviceUserInput['right_plan'],
): string {
  return (plans ?? [])
    .map(
      ({ door_no, plan_template_no }) =>
        `${door_no}:${normalizeList(plan_template_no)}`,
    )
    .sort()
    .join(';');
}

function normalizeDate(value?: string | null): string | undefined {
  return value?.replace(' ', 'T').replace(/\.0+(?=Z|[+-]|$)/, '');
}

export function compareReaderUser(
  expected: HikvisionDeviceUserInput,
  observed: HikvisionNormalizedUser | null,
): ReaderUserVerification {
  const checked_at = new Date().toISOString();
  if (!observed || observed.employee_no !== expected.employee_no) {
    return {
      status: 'MISMATCH',
      checked_at,
      differences: ['Device user number'],
    };
  }

  const differences: string[] = [];
  if (
    expected.user_verify_mode &&
    expected.user_verify_mode.toLowerCase() !==
      observed.user_verify_mode?.toLowerCase()
  ) {
    differences.push('Verify mode');
  }
  if (
    normalizeList(expected.door_right) !== normalizeList(observed.door_right)
  ) {
    differences.push('Door access');
  }
  if (
    normalizePlans(expected.right_plan) !== normalizePlans(observed.right_plan)
  ) {
    differences.push('Door schedules');
  }
  if (
    (expected.local_ui_right ?? false) !== (observed.local_ui_right ?? false)
  ) {
    differences.push('Reader interface access');
  }
  if (
    (expected.close_delay_enabled ?? false) !==
      (observed.close_delay_enabled ?? false) ||
    (expected.max_open_door_time ?? 0) !== (observed.max_open_door_time ?? 0) ||
    (expected.open_door_time ?? 0) !== (observed.open_door_time ?? 0)
  ) {
    differences.push('Door timing');
  }
  const validity = expected.valid;
  if (
    validity &&
    ((validity.enable !== undefined &&
      validity.enable !== observed.valid.enable) ||
      (validity.enable !== false &&
        ((validity.begin_time &&
          normalizeDate(validity.begin_time) !==
            normalizeDate(observed.valid.begin_time)) ||
          (validity.end_time &&
            normalizeDate(validity.end_time) !==
              normalizeDate(observed.valid.end_time)) ||
          (validity.time_type &&
            validity.time_type !== observed.valid.time_type))))
  ) {
    differences.push('Validity');
  }

  return {
    status: differences.length ? 'MISMATCH' : 'VERIFIED',
    checked_at,
    differences,
  };
}
