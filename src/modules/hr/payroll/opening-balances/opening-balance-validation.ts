import {
  progressiveTax,
  type TaxBandInput,
} from '../services/statutory-calculator';
import { PayrollMoney as Money } from '../services/payroll-money.util';

export const earnings = [
  'basic',
  'housing_allowance',
  'transport_allowance',
  'other_taxable_allowances',
  'overtime',
  'bonus',
  'non_taxable_benefits',
] as const;
export const deductions = [
  'pension_employee',
  'paye',
  'heslb_deducted',
  'loan_deductions',
  'union_dues',
  'other_deductions',
] as const;
export const employer = [
  'pension_employer',
  'sdl',
  'wcf',
  'health_insurance_employer',
] as const;
export const moneyFields = [...earnings, ...deductions, ...employer] as const;
export const amountFields = [
  ...moneyFields,
  'gross',
  'taxable_income',
  'net_pay',
] as const;
export const loanTypes = [
  'HESLB',
  'SACCOS',
  'BANK',
  'SALARY_ADVANCE',
  'STAFF_LOAN',
  'OTHER',
] as const;
export const reconFields = [
  'gross',
  'paye',
  'pension_employee',
  'pension_employer',
  'sdl',
  'wcf',
  'heslb_deducted',
  'net_pay',
] as const;

export type Issue = {
  level: 'ERROR' | 'WARN';
  sheet: 'Opening_Balances' | 'Loans' | 'Leave' | 'Settings';
  row: number | null;
  employeeNo: string | null;
  field: string;
  code: string;
  message: string;
  hint: string;
};
export type Employee = {
  id: number;
  employee_no: string;
  first_name: string;
  last_name: string;
  hire_date: string | null;
  exit_date: string | null;
  tin?: string | null;
  pension_fund?: string | null;
  pension_member_no?: string | null;
  tax_residency_code?: string | null;
  employment_tax_category?: string | null;
};
export type PayElement = {
  id: number;
  category: string;
  include_in_gross: boolean;
  include_in_paye: boolean;
};
export type Rates = {
  pension: Map<string, string>;
  pensionEmployer?: Map<string, string>;
  sdl: string | null;
  wcf: string | null;
  heslb: string | null;
  bands: TaxBandInput[];
  tolerance: string;
};
export type Input = Record<string, unknown>;
export type EmployeeInput = {
  employeeNo: string;
  ytd?: Input;
  loans?: Input[];
  leave?: Input[];
  items?: Input[];
};
type ValidationContext = {
  employee?: Employee;
  cutoff: string;
  locked?: boolean;
  duplicate?: boolean;
  rates: Rates;
  leaveTypes: Map<string, number>;
  payElements: Map<number, PayElement>;
};

const requiredMoney = new Set<string>(['basic', 'pension_employee', 'paye']);
const nullableMoney = new Set(['original_principal', 'repaid_ytd']);
const loanMoney = [
  'original_principal',
  'repaid_ytd',
  'outstanding_balance',
  'monthly_installment',
] as const;
const leaveDays = [
  'annual_entitlement',
  'carried_forward',
  'earned_ytd',
  'taken_ytd',
] as const;

export function calendarDate(input: unknown): input is string {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input))
    return false;
  const date = new Date(input + 'T00:00:00.000Z');
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input
  );
}

export function previousDay(date: string) {
  const previous = new Date(date + 'T00:00:00.000Z');
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}

export function validationIssue(
  level: Issue['level'],
  sheet: Issue['sheet'],
  field: string,
  code: string,
  message: string,
  hint: string,
  employeeNo: string | null = null,
  row: number | null = null,
): Issue {
  return { level, sheet, row, employeeNo, field, code, message, hint };
}

export function validationStatus(issues: Issue[]) {
  if (issues.some(({ level }) => level === 'ERROR')) return 'ERROR';
  return issues.length ? 'WARN' : 'OK';
}

function centsApart(a: string, b: string, tolerance: string | bigint) {
  const diff = Money.toCents(a) - Money.toCents(b);
  const allowed =
    typeof tolerance === 'bigint' ? tolerance : Money.toCents(tolerance);
  return diff > allowed || diff < -allowed;
}

function coveredMonths(hire: string, cutoff: string) {
  if (hire > cutoff) return 0;
  return Math.max(
    0,
    (Number(cutoff.slice(0, 4)) - Number(hire.slice(0, 4))) * 12 +
      Number(cutoff.slice(5, 7)) -
      Number(hire.slice(5, 7)) +
      1,
  );
}

export function validateOpeningEmployee(
  input: EmployeeInput,
  context: ValidationContext,
) {
  const issues: Issue[] = [];
  const { employee, cutoff, rates } = context;
  const { employeeNo } = input;
  const emit =
    (sheet: Issue['sheet'], row: unknown) =>
    (
      field: string,
      code: string,
      message: string,
      hint: string,
      level: Issue['level'] = 'ERROR',
    ) =>
      issues.push(
        validationIssue(
          level,
          sheet,
          field,
          code,
          message,
          hint,
          employeeNo,
          typeof row === 'number' ? row : null,
        ),
      );
  const ytdIssue = emit('Opening_Balances', input.ytd?.row);
  if (!employee)
    ytdIssue(
      'employee_no',
      'EMPLOYEE_UNKNOWN',
      'Employee number was not found in this company.',
      'Select a company employee or correct their number.',
    );
  if (context.duplicate)
    ytdIssue(
      'employee_no',
      'DUPLICATE_EMPLOYEE',
      'This employee has multiple opening rows.',
      'Keep one YTD row for this employee.',
    );
  if (context.locked)
    ytdIssue(
      'employee_no',
      'ALREADY_LOCKED',
      'This employee already has locked YTD for this year.',
      'Review or reverse the locked batch before replacing it.',
    );

  const amount = (
    value: unknown,
    field: string,
    report: ReturnType<typeof emit>,
    required = false,
    precision = 16,
  ) => {
    const text =
      typeof value === 'number' || typeof value === 'string'
        ? String(value).trim()
        : '';
    if (!text && (value == null || typeof value === 'string')) {
      if (required)
        report(
          field,
          'REQUIRED',
          'An amount is required.',
          'Enter zero if there was no amount.',
        );
      return null;
    }
    if (!/^\+?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) {
      report(
        field,
        text.startsWith('-') ? 'NEGATIVE' : 'INVALID_AMOUNT',
        'Enter a non-negative amount.',
        'Use digits and an optional decimal or thousands separator.',
      );
      return null;
    }
    const normalized = Money.add(text.replaceAll(',', ''));
    if (normalized.split('.')[0].length > precision) {
      report(
        field,
        'AMOUNT_TOO_LARGE',
        'Amount exceeds the storage precision.',
        'Check the amount and currency.',
      );
      return null;
    }
    return normalized;
  };

  const raw = input.ytd ?? {};
  const normalized = Object.fromEntries(
    moneyFields.map((field) => {
      const required = requiredMoney.has(field);
      return [
        field,
        amount(raw[field], field, ytdIssue, required) ??
          (required ? null : '0.00'),
      ];
    }),
  ) as Record<(typeof moneyFields)[number], string | null>;
  const fund =
    typeof raw.pension_fund === 'string'
      ? raw.pension_fund.trim().toUpperCase()
      : '';
  if (!['NSSF', 'PSSSF', 'NONE'].includes(fund))
    ytdIssue(
      'pension_fund',
      'PENSION_FUND',
      'Choose a pension fund.',
      'Select NSSF, PSSSF or None.',
    );
  const member =
    typeof raw.pension_member_no === 'string'
      ? raw.pension_member_no.trim()
      : '';
  if (member.length > 100)
    ytdIssue(
      'pension_member_no',
      'PENSION_REFERENCE',
      'The membership number is too long.',
      'Use a membership number of 100 characters or fewer.',
    );

  const monthsInput =
    typeof raw.months_covered === 'number' ||
    typeof raw.months_covered === 'string'
      ? String(raw.months_covered).trim()
      : '';
  const months = /^\d{1,2}$/.test(monthsInput) ? Number(monthsInput) : null;
  if (months === 0 && employee?.exit_date && employee.exit_date < cutoff)
    ytdIssue(
      'months_covered',
      'LEAVER_ZERO_MONTHS',
      'Leaver has zero covered months.',
      'Confirm the historical register and explain the zero months.',
      'WARN',
    );
  else if (months == null || months < 1 || months > 12)
    ytdIssue(
      'months_covered',
      'MONTHS_RANGE',
      'Covered months must be between 1 and 12.',
      'Count the payroll months before go-live.',
    );
  if (
    months != null &&
    employee?.hire_date &&
    months > coveredMonths(employee.hire_date, cutoff)
  )
    ytdIssue(
      'months_covered',
      'MONTHS_BEFORE_HIRE',
      'Covered months extend before the employee’s hire date.',
      'Review the hire date and count only eligible months.',
    );

  const usedItems = new Set<number>();
  const items = (input.items ?? []).flatMap((item) => {
    const id = Number(item.pay_element_id);
    const element = context.payElements.get(id);
    if (
      !element ||
      usedItems.has(id) ||
      !['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION'].includes(
        element.category,
      )
    ) {
      ytdIssue(
        'pay_element_id',
        'PAY_ELEMENT',
        'Choose a valid company pay element once.',
        'Use the company’s payroll component catalog.',
      );
      return [];
    }
    usedItems.add(id);
    const value = amount(item.amount, 'amount', ytdIssue, true);
    return value == null
      ? []
      : [{ element, pay_element_id: id, amount: value }];
  });
  const sumItems = (predicate: (element: PayElement) => boolean) =>
    items
      .filter(({ element }) => predicate(element))
      .map(({ amount: value }) => value);
  const gross = Money.add(
    ...earnings.map((field) => normalized[field]),
    ...sumItems(
      (element) => element.category === 'EARNING' && element.include_in_gross,
    ),
  );
  const taxable = Money.fromCents(
    Money.toCents(
      Money.add(
        ...earnings
          .filter((field) => field !== 'non_taxable_benefits')
          .map((field) => normalized[field]),
        ...sumItems(
          (element) =>
            element.category === 'EARNING' && element.include_in_paye,
        ),
      ),
    ) - Money.toCents(normalized.pension_employee),
  );
  const net = Money.fromCents(
    Money.toCents(gross) -
      Money.toCents(
        Money.add(
          ...deductions.map((field) => normalized[field]),
          ...sumItems((element) => element.category === 'DEDUCTION'),
        ),
      ),
  );
  if (Money.toCents(net) < 0n)
    ytdIssue(
      'net_pay',
      'NEGATIVE_NET',
      'Deductions exceed gross pay.',
      'Verify earnings and deductions against the source register.',
    );
  for (const [field, value] of Object.entries({
    gross,
    taxable_income: taxable,
    net_pay: net,
  })) {
    if (value.replace('-', '').split('.')[0].length > 16)
      ytdIssue(
        field,
        'AMOUNT_TOO_LARGE',
        'Derived amount exceeds the storage precision.',
        'Check the imported source amounts.',
      );
  }
  const pensionRate = fund === 'NONE' ? '0' : rates.pension.get(fund);
  if (
    pensionRate != null &&
    normalized.pension_employee != null &&
    centsApart(
      normalized.pension_employee,
      Money.multiplyPercent(gross, pensionRate),
      rates.tolerance,
    )
  )
    ytdIssue(
      'pension_employee',
      'PENSION_VARIANCE',
      'Pension differs from the configured fund rate.',
      'Verify caps or exemptions and explain the variance.',
      'WARN',
    );
  for (const [field, rate] of [
    ['sdl', rates.sdl],
    ['wcf', rates.wcf],
  ] as const) {
    const observed = normalized[field];
    if (
      rate != null &&
      observed != null &&
      Money.toCents(observed) > 0n &&
      centsApart(observed, Money.multiplyPercent(gross, rate), rates.tolerance)
    )
      ytdIssue(
        field,
        'EMPLOYER_VARIANCE',
        'Employer amount differs from the configured rate.',
        'Verify the charge basis, eligibility and supporting schedule.',
        'WARN',
      );
  }
  if (months && rates.bands.length && normalized.paye != null) {
    const estimate = progressiveTax(
      Money.multiplyRatio(taxable, 1, months),
      rates.bands,
    );
    if (
      centsApart(
        normalized.paye,
        Money.fromCents(Money.toCents(estimate) * BigInt(months)),
        Money.toCents(rates.tolerance) * BigInt(months),
      )
    )
      ytdIssue(
        'paye',
        'PAYE_VARIANCE',
        'PAYE differs from the monthly-band estimate.',
        'Compare with actual monthly withholding and explain variation.',
        'WARN',
      );
  }

  const usedReferences = new Set<string>();
  const loans = (input.loans ?? []).map((loan) => {
    const report = emit('Loans', loan.row);
    const reference =
      typeof loan.reference_no === 'string' ? loan.reference_no.trim() : '';
    const key = reference.toLowerCase();
    if (!reference || reference.length > 150)
      report(
        'reference_no',
        'LOAN_REFERENCE',
        'A loan reference is required.',
        'Use the lender’s reference, up to 150 characters.',
      );
    if (reference && usedReferences.has(key))
      report(
        'reference_no',
        'DUPLICATE_LOAN',
        'Loan reference is duplicated for this employee.',
        'Keep one row for each loan.',
      );
    usedReferences.add(key);
    const type = (typeof loan.loan_type === 'string' ? loan.loan_type : '')
      .trim()
      .toUpperCase()
      .replaceAll(' ', '_')
      .replace(/^BANK_LOAN$/, 'BANK');
    if (!(loanTypes as readonly string[]).includes(type))
      report(
        'loan_type',
        'LOAN_TYPE',
        'Choose a valid loan type.',
        'Select a loan type from the supported list.',
      );
    const amounts = Object.fromEntries(
      loanMoney.map((field) => [
        field,
        amount(loan[field], field, report, !nullableMoney.has(field)),
      ]),
    ) as Record<(typeof loanMoney)[number], string | null>;
    const continueDeducting = loan.continue_deducting;
    const toggle =
      typeof continueDeducting === 'boolean'
        ? String(continueDeducting)
        : typeof continueDeducting === 'string'
          ? continueDeducting.trim().toLowerCase()
          : '';
    const deduct = ['true', 'yes'].includes(toggle);
    if (!['true', 'yes', 'false', 'no'].includes(toggle))
      report(
        'continue_deducting',
        'LOAN_CONTINUE',
        'Choose whether deductions continue.',
        'Select Yes or No.',
      );
    if (
      deduct &&
      Money.toCents(amounts.outstanding_balance) > 0n &&
      Money.toCents(amounts.monthly_installment) <= 0n
    )
      report(
        'monthly_installment',
        'LOAN_ZERO_INSTALLMENT',
        'An outstanding loan needs an installment.',
        'Enter the installment or set Continue Deducting to No.',
      );
    if (
      amounts.original_principal != null &&
      Money.toCents(amounts.outstanding_balance) >
        Money.toCents(amounts.original_principal)
    )
      report(
        'outstanding_balance',
        'LOAN_ABOVE_PRINCIPAL',
        'The balance exceeds the original principal.',
        'Check lender evidence and explain interest or fees.',
        'WARN',
      );
    if (loan.start_date && !calendarDate(loan.start_date))
      report(
        'start_date',
        'LOAN_START_DATE',
        'Start date is invalid.',
        'Enter a calendar date.',
      );
    if (typeof loan.lender === 'string' && loan.lender.trim().length > 150)
      report(
        'lender',
        'LENDER_NAME',
        'The lender name is too long.',
        'Use up to 150 characters.',
      );
    return {
      ...amounts,
      loan_type: type,
      reference_no: reference,
      continue_deducting: deduct,
      lender: typeof loan.lender === 'string' ? loan.lender.trim() : null,
      start_date: calendarDate(loan.start_date) ? loan.start_date : null,
    };
  });

  const usedLeaveTypes = new Set<number>();
  const leave = (input.leave ?? []).map((entry) => {
    const report = emit('Leave', entry.row);
    const leaveType = entry.leave_type_id ?? entry.leave_type;
    const key =
      typeof leaveType === 'number' || typeof leaveType === 'string'
        ? String(leaveType).trim().toLowerCase()
        : '';
    const type = context.leaveTypes.get(key);
    if (type == null)
      report(
        'leave_type_id',
        'LEAVE_TYPE',
        'Choose a company leave type.',
        'Use a leave type from the company’s catalog.',
      );
    else if (usedLeaveTypes.has(type))
      report(
        'leave_type_id',
        'DUPLICATE_LEAVE',
        'Leave type is duplicated for this employee.',
        'Keep one row per leave type.',
      );
    if (type != null) usedLeaveTypes.add(type);
    const days = Object.fromEntries(
      leaveDays.map((field) => [
        field,
        amount(entry[field], field, report, false, 6) ?? '0.00',
      ]),
    ) as Record<(typeof leaveDays)[number], string>;
    if (
      Money.toCents(days.carried_forward) + Money.toCents(days.earned_ytd) <
      Money.toCents(days.taken_ytd)
    )
      report(
        'balance',
        'NEGATIVE_LEAVE',
        'The derived leave balance is negative.',
        'Check the leave register and explain the balance.',
        'WARN',
      );
    return { ...days, leave_type_id: type };
  });
  return {
    ytd: {
      ...normalized,
      pension_fund: ['NSSF', 'PSSSF', 'NONE'].includes(fund) ? fund : null,
      months_covered: months != null && months <= 12 ? months : null,
      pension_member_no: member || null,
      gross,
      taxable_income: taxable,
      net_pay: net,
    },
    items: items.map(({ pay_element_id, amount: value }) => ({
      pay_element_id,
      amount: value,
    })),
    loans,
    leave,
    issues,
    status: validationStatus(issues),
  };
}
