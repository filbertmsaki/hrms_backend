import { BadRequestException, ConflictException } from '@nestjs/common';
import { formatDateInTimeZone } from '../../shared/hr.utils';
import { PayrollMoney } from './payroll-money.util';

export function cleanText(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function normalizeCode(value: string | null | undefined) {
  const trimmed = value?.trim().toUpperCase();
  return trimmed ? trimmed : null;
}

/** Optimistic lock check against the version the client last read. */
export function assertExpectedVersion(
  current: { version: number },
  expected: number | undefined,
  label: string,
) {
  if (expected !== undefined && expected !== current.version)
    throw new ConflictException(
      `${label} was changed by someone else. Reload and try again.`,
    );
}

/** Money as a 2-decimal string, or null; rejects negatives. */
export function money(
  value: string | null | undefined,
  label: string,
): string | null {
  if (value === null || value === undefined || value === '') return null;
  const normalized = PayrollMoney.add(value);
  if (PayrollMoney.toCents(normalized) < 0n)
    throw new BadRequestException(`${label} cannot be negative.`);
  return normalized;
}

export function percent(
  value: string | null | undefined,
  label: string,
  max = 100,
): string | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > max)
    throw new BadRequestException(`${label} must be between 0 and ${max}.`);
  return String(value).trim();
}

export function isoDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function payrollBusinessDate(now = new Date()) {
  return formatDateInTimeZone(now, 'Africa/Dar_es_Salaam');
}

/** The calendar day before an ISO date. */
export function dayBefore(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - 1);
  return isoDay(value);
}

export function compareMoney(left: string, right: string) {
  const a = PayrollMoney.toCents(left);
  const b = PayrollMoney.toCents(right);
  return a === b ? 0 : a < b ? -1 : 1;
}
