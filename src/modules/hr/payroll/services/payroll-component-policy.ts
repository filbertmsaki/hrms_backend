import { BadRequestException } from '@nestjs/common';
import { PayrollMoney } from './payroll-money.util';

export type RecurringComponentPolicy = {
  base_component?: string;
  minimum_amount?: string;
  maximum_amount?: string;
  employment_type?: string;
  department_id?: number;
  effective_from?: string;
  effective_to?: string;
};

export function recurringComponentPolicy(
  config: Record<string, unknown> | null | undefined,
): RecurringComponentPolicy {
  const rule = config?.recurring_policy;
  if (rule == null) return {};
  if (typeof rule !== 'object' || Array.isArray(rule))
    throw new BadRequestException('Invalid recurring component policy.');
  const values = rule as Record<string, unknown>;
  for (const [field, value] of Object.entries(values)) {
    let valid = false;
    if (field === 'base_component' || field === 'employment_type')
      valid = typeof value === 'string' && /^[A-Z0-9_-]{1,80}$/.test(value);
    if (field === 'department_id')
      valid =
        typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
    if (field === 'minimum_amount' || field === 'maximum_amount')
      valid = typeof value === 'string' && /^\d{1,16}(\.\d{1,2})?$/.test(value);
    if (field === 'effective_from' || field === 'effective_to') {
      const day =
        typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
          ? new Date(value + 'T00:00:00Z')
          : null;
      valid =
        !!day &&
        Number.isFinite(day.getTime()) &&
        day.toISOString().slice(0, 10) === value;
    }
    if (!valid)
      throw new BadRequestException(
        'Invalid recurring component policy field ' + field + '.',
      );
  }
  const policy = values as RecurringComponentPolicy;
  if (
    policy.minimum_amount &&
    policy.maximum_amount &&
    PayrollMoney.toCents(policy.minimum_amount) >
      PayrollMoney.toCents(policy.maximum_amount)
  )
    throw new BadRequestException('Component minimum exceeds its maximum.');
  if (
    policy.effective_from &&
    policy.effective_to &&
    policy.effective_from > policy.effective_to
  )
    throw new BadRequestException(
      'Component end date precedes its effective date.',
    );
  return policy;
}
