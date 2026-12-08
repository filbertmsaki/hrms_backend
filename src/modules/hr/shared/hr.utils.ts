import { createHash } from 'crypto';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { isAssignmentActive } from '../../../common/utils/access-grants.util';

export function hasHrRole(actor: AuthenticatedUser): boolean {
  return (
    actor.scope === 'company' &&
    actor.roles.some((role) =>
      ['HR_ADMIN', 'HR_OFFICER', 'HR_MANAGER'].includes(role),
    )
  );
}

export function requiresDifferentProfileReviewer(
  actor: AuthenticatedUser,
  requesterUserId: number | null,
): boolean {
  return requesterUserId === actor.id && !hasHrRole(actor);
}

export function buildPaginationMeta(
  totalItems: number,
  itemCount: number,
  itemsPerPage: number,
  currentPage: number,
) {
  return {
    totalItems,
    itemCount,
    itemsPerPage,
    totalPages: Math.ceil(totalItems / itemsPerPage),
    currentPage,
    hasNextPage: currentPage * itemsPerPage < totalItems,
    hasPreviousPage: currentPage > 1,
  };
}

export function getMembershipRoles(
  membership?: Pick<CompanyUser, 'role_assignments'> | null,
): string[] {
  return (
    membership?.role_assignments
      ?.filter((assignment) => isAssignmentActive(assignment))
      .map((assignment) => assignment.role?.name) ?? []
  ).filter((name): name is string => Boolean(name));
}

export function getMembershipPermissions(
  membership?: Pick<
    CompanyUser,
    'permission_assignments' | 'role_assignments'
  > | null,
): string[] {
  const permissions = new Set<string>();

  membership?.permission_assignments?.forEach((assignment) => {
    if (assignment.permission?.name) {
      permissions.add(assignment.permission.name);
    }
  });

  membership?.role_assignments?.forEach((assignment) => {
    if (!isAssignmentActive(assignment)) return;
    assignment.role?.permissions?.forEach((permission) => {
      if (permission?.name) {
        permissions.add(permission.name);
      }
    });
  });

  return Array.from(permissions);
}

function padDatePart(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatDateOnly(value: Date): string {
  // Date-only values must be stable regardless of the Node process timezone.
  // Using UTC calendar parts prevents rebuilds from drifting a day backward
  // or forward when the server runs outside the attendance timezone.
  return [
    value.getUTCFullYear(),
    padDatePart(value.getUTCMonth() + 1),
    padDatePart(value.getUTCDate()),
  ].join('-');
}

export const DEFAULT_ATTENDANCE_TIMEZONE = 'Africa/Dar_es_Salaam';

/**
 * Calendar date (YYYY-MM-DD) of an instant in the attendance timezone.
 * The attendance day runs 00:00–23:59 local time, so a punch at 00:30 EAT
 * belongs to that new day even though it is still the previous UTC day.
 */
export function formatDateInTimeZone(
  value: Date,
  timeZone: string = process.env.APP_TIMEZONE?.trim() ||
    DEFAULT_ATTENDANCE_TIMEZONE,
): string {
  try {
    // en-CA formats dates as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(value);
  } catch {
    return formatDateOnly(value);
  }
}

/**
 * Instants bounding an attendance day in a timezone: 00:00:00.000 to
 * 23:59:59.999 local time.
 */
export function zonedDayBounds(
  date: string,
  timeZone: string = process.env.APP_TIMEZONE?.trim() ||
    DEFAULT_ATTENDANCE_TIMEZONE,
): { start: Date; end: Date } {
  const offsetFor = (day: string) => {
    try {
      const probe = new Date(`${day}T12:00:00Z`);
      const name =
        new Intl.DateTimeFormat('en-US', {
          timeZone,
          timeZoneName: 'longOffset',
        })
          .formatToParts(probe)
          .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
      const match = /GMT([+-]\d{2}):?(\d{2})?/.exec(name);
      return match ? `${match[1]}:${match[2] ?? '00'}` : '+00:00';
    } catch {
      return '+00:00';
    }
  };
  const start = new Date(`${date}T00:00:00${offsetFor(date)}`);
  const nextDay = addDaysToDateOnly(date, 1);
  const end = new Date(
    new Date(`${nextDay}T00:00:00${offsetFor(nextDay)}`).getTime() - 1,
  );
  return { start, end };
}

export function normalizeDateInput(value: string, field: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }

  const leadingDateMatch = value.match(/^(\d{4}-\d{2}-\d{2})T/);
  if (leadingDateMatch) {
    return leadingDateMatch[1];
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${field} must be a valid date`);
  }

  return formatDateOnly(parsed);
}

export function buildDateOnlyRange(
  startDate: string,
  endDate: string,
): string[] {
  const out: string[] = [];
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);

  for (
    let d = new Date(start);
    d.getTime() <= end.getTime();
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    out.push(formatDateOnly(d));
  }

  return out;
}

export function addDaysToDateOnly(date: string, days: number): string {
  const base = new Date(`${date}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + days);
  return formatDateOnly(base);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }

  const keys = Object.keys(value).sort();
  const body = keys
    .map(
      (key) =>
        `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`,
    )
    .join(',');
  return `{${body}}`;
}

export function hashStableJson(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}
