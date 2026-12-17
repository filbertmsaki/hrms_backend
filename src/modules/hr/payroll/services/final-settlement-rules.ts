import { BadRequestException } from '@nestjs/common';
import type { SeparationReason } from '../dto/final-settlement.dto';
import { PayrollMoney } from './payroll-money.util';

export function finalPayDeadline(
  exitDate: string,
  jurisdiction: 'TZ_MAINLAND' | 'TZ_ZANZIBAR',
) {
  if (jurisdiction === 'TZ_MAINLAND') return exitDate;
  // Zanzibar Employment Act, 2005, section 101(5).
  const deadline = new Date(`${exitDate}T00:00:00Z`);
  deadline.setUTCDate(deadline.getUTCDate() + 7);
  return deadline.toISOString().slice(0, 10);
}

export function completedServiceYears(from: string, through: string) {
  const years = Number(through.slice(0, 4)) - Number(from.slice(0, 4));
  return Math.max(0, years - Number(through.slice(5) < from.slice(5)));
}

/** Mainland Tanzania ELRA Cap. 366, section 27 and the First Schedule. */
export function mainlandMonthlyDailyWage(
  monthly: string,
  ordinaryDaysPerWeek: number,
) {
  return PayrollMoney.multiplyRatio(monthly, 1000, 4333 * ordinaryDaysPerWeek);
}

export function mainlandIncompleteAnnualLeavePay(
  monthly: string,
  ordinaryDaysPerWeek: number,
  entitledWorkDays: number,
  usedOrPrepaidDays: string,
  carriedDays = '0.00',
) {
  const accruedHundredths =
    BigInt(entitledWorkDays) * 100n -
    (PayrollMoney.toCents(usedOrPrepaidDays) -
      PayrollMoney.toCents(carriedDays)) *
      13n;
  if (accruedHundredths <= 0n) return '0.00';
  return PayrollMoney.multiplyRatio(
    monthly,
    accruedHundredths * 1000n,
    BigInt(4333 * ordinaryDaysPerWeek * 1300),
  );
}

/** Section 43 excludes fair misconduct, time expiry and retirement. */
export function mainlandSeverance(input: {
  start: string;
  end: string;
  reason: SeparationReason;
  refusedReasonableAlternative: boolean;
  monthlyBasic: string;
  ordinaryDaysPerWeek: number;
  daysPerYear: number;
  maximumYears: number;
}) {
  const serviceYears = completedServiceYears(input.start, input.end);
  if (input.daysPerYear < 7 || input.maximumYears < 10) {
    throw new BadRequestException(
      'The severance policy falls below the Mainland statutory scale.',
    );
  }
  const eligible =
    serviceYears > 0 &&
    (input.reason === 'REDUNDANCY' || input.reason === 'EMPLOYER_OTHER') &&
    !input.refusedReasonableAlternative;
  const eligibleYears = eligible
    ? Math.min(serviceYears, input.maximumYears)
    : 0;
  const days = eligibleYears * input.daysPerYear;
  const amount = PayrollMoney.multiplyRatio(
    input.monthlyBasic,
    days * 1000,
    4333 * input.ordinaryDaysPerWeek,
  );
  return { eligible, serviceYears, eligibleYears, days, amount };
}

export function mainlandNoticeMinimum(
  hireDate: string,
  noticeDate: string,
  wageBasis: 'DAILY' | 'WEEKLY' | 'MONTHLY',
) {
  const hired = new Date(`${hireDate}T00:00:00Z`);
  const nextMonth = new Date(
    Date.UTC(hired.getUTCFullYear(), hired.getUTCMonth() + 1, 1),
  );
  const monthEnd = new Date(
    Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 0),
  );
  nextMonth.setUTCDate(Math.min(hired.getUTCDate(), monthEnd.getUTCDate()));
  return noticeDate < nextMonth.toISOString().slice(0, 10)
    ? 7
    : wageBasis === 'MONTHLY'
      ? 28
      : 4;
}

export function mainlandMonthlyNoticeMinimum(
  hireDate: string,
  noticeDate: string,
) {
  return mainlandNoticeMinimum(hireDate, noticeDate, 'MONTHLY');
}

/** Zanzibar Employment Act, section 121(6)–(8), for redundancy only. */
export function zanzibarRedundancyMinimum(
  hireDate: string,
  exitDate: string,
  dailyBasicWage: string,
) {
  if (PayrollMoney.toCents(dailyBasicWage) <= 0n)
    throw new BadRequestException(
      'Enter the verified positive basic daily wage for redundancy.',
    );
  return PayrollMoney.multiplyRatio(
    dailyBasicWage,
    Math.min(completedServiceYears(hireDate, exitDate), 10) * 7,
    1,
  );
}

export function zanzibarReviewedLeave(
  reviewedTotal?: string,
  eligibleDays?: string,
  dailyPay?: string,
) {
  if (eligibleDays != null && dailyPay != null) {
    if (
      PayrollMoney.toCents(eligibleDays) > 0n &&
      PayrollMoney.toCents(dailyPay) <= 0n
    )
      throw new BadRequestException(
        'Enter positive remuneration for the verified leave days.',
      );
    const calculated = PayrollMoney.multiplyRatio(
      dailyPay,
      PayrollMoney.toCents(eligibleDays),
      100,
    );
    if (
      reviewedTotal != null &&
      PayrollMoney.toCents(reviewedTotal) !== PayrollMoney.toCents(calculated)
    )
      throw new BadRequestException(
        'The reviewed leave total must match the days and rate.',
      );
    return calculated;
  }
  if (reviewedTotal == null || eligibleDays != null || dailyPay != null)
    throw new BadRequestException(
      'Enter the reviewed leave total or both the verified leave days and daily remuneration.',
    );
  return reviewedTotal;
}
