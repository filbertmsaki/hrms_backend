import type { PayrollCarryForwardSource } from '../payroll.enums';
import { PayrollMoney as Money } from './payroll-money.util';

export type PayrollDeferredDeduction = {
  source: PayrollCarryForwardSource;
  sourceId: number;
  code: string;
  label: string;
  requested: string;
  collected: string;
  deferred: string;
};

/** Cash here excludes discretionary finance. Priority recoveries have already claimed their share. */
export function financeCollectionLimit(
  availableCash: bigint,
  financeDue: bigint,
  protectedNet: bigint,
  priorityRecoveries = 0n,
) {
  const room = availableCash - protectedNet - priorityRecoveries;
  if (room <= 0n) return 0n;
  return room < financeDue ? room : financeDue;
}
export function capStaffFinance<
  T extends { accountId?: number; amount: string; code: string; name: string },
>(lines: T[], limit: bigint) {
  const deferred: PayrollDeferredDeduction[] = [];
  const collected = lines.flatMap((line) => {
    if (line.accountId == null) return [line];
    const requested = Money.toCents(line.amount);
    const applied = requested < limit ? requested : limit;
    limit -= applied;
    if (applied < requested)
      deferred.push({
        source: 'STAFF_FINANCE',
        sourceId: line.accountId,
        code: line.code,
        label: line.name,
        requested: line.amount,
        collected: Money.fromCents(applied),
        deferred: Money.fromCents(requested - applied),
      });
    return applied > 0n ? [{ ...line, amount: Money.fromCents(applied) }] : [];
  });
  return { collected, deferred };
}
