/**
 * Payroll policies a company configures (Payroll → Setup → Payroll Policies):
 * how employment, attendance and leave events affect pay. Keys and allowed
 * treatments are fixed here so the payroll engine can act on them; companies
 * choose a treatment and its parameters.
 */

export type PayrollPolicyParameterDefinition = {
  key: string;
  label: string;
  type: 'number';
  min?: number;
  max?: number;
  default: number;
};

export type PayrollPolicyDefinition = {
  key: string;
  label: string;
  description: string;
  treatments: { value: string; label: string }[];
  defaultTreatment: string;
  parameters?: PayrollPolicyParameterDefinition[];
};

export const PAYROLL_POLICY_CATALOG: PayrollPolicyDefinition[] = [
  {
    key: 'NEW_EMPLOYEE_PRORATION',
    label: 'New employee proration',
    description: 'Pay for employees who join during a period.',
    treatments: [
      { value: 'FROM_START_DATE', label: 'From employment start date' },
      { value: 'NEXT_PERIOD', label: 'Pay from the next full period' },
    ],
    defaultTreatment: 'FROM_START_DATE',
  },
  {
    key: 'TERMINATED_EMPLOYEE_PRORATION',
    label: 'Terminated employee proration',
    description: 'Pay for employees who leave during a period.',
    treatments: [
      { value: 'UP_TO_LAST_PAYABLE_DAY', label: 'Up to last payable day' },
    ],
    defaultTreatment: 'UP_TO_LAST_PAYABLE_DAY',
  },
  {
    key: 'UNPAID_LEAVE',
    label: 'Unpaid leave',
    description: 'Approved unpaid leave days in the period.',
    treatments: [
      {
        value: 'DEDUCT_APPROVED_UNPAID_DAYS',
        label: 'Deduct approved unpaid days',
      },
      { value: 'NO_DEDUCTION', label: 'Do not deduct' },
    ],
    defaultTreatment: 'DEDUCT_APPROVED_UNPAID_DAYS',
  },
  {
    key: 'ANNUAL_LEAVE',
    label: 'Annual leave',
    description: 'Approved annual leave.',
    treatments: [{ value: 'FULLY_PAID', label: 'Fully paid' }],
    defaultTreatment: 'FULLY_PAID',
  },
  {
    key: 'SICK_LEAVE',
    label: 'Sick leave',
    description:
      'Use the pay bands approved on the Leave request, or pay sick leave in full under company policy.',
    treatments: [
      {
        value: 'STATUTORY_AND_COMPANY_POLICY',
        label: 'According to statutory and company policy',
      },
      { value: 'FULLY_PAID', label: 'Fully paid' },
    ],
    defaultTreatment: 'STATUTORY_AND_COMPANY_POLICY',
  },
  {
    key: 'OFFICIAL_DUTY',
    label: 'Official duty',
    description: 'Days away on authorized official duty.',
    treatments: [
      { value: 'PAID_WHEN_AUTHORIZED', label: 'Paid when authorized' },
    ],
    defaultTreatment: 'PAID_WHEN_AUTHORIZED',
  },
  {
    key: 'TRAINING',
    label: 'Training',
    description: 'Days on authorized training.',
    treatments: [
      { value: 'PAID_WHEN_AUTHORIZED', label: 'Paid when authorized' },
    ],
    defaultTreatment: 'PAID_WHEN_AUTHORIZED',
  },
  {
    key: 'BUSINESS_TRIPS',
    label: 'Business trips',
    description: 'Days on authorized business trips.',
    treatments: [
      { value: 'PAID_WHEN_AUTHORIZED', label: 'Paid when authorized' },
    ],
    defaultTreatment: 'PAID_WHEN_AUTHORIZED',
  },
  {
    key: 'OVERTIME',
    label: 'Overtime',
    description: 'Overtime hours paid through the OVERTIME component.',
    treatments: [
      { value: 'APPROVED_HOURS_ONLY', label: 'Approved hours only' },
      { value: 'NOT_PAID', label: 'Overtime not paid' },
    ],
    defaultTreatment: 'APPROVED_HOURS_ONLY',
  },
  {
    key: 'LATENESS',
    label: 'Lateness and early departure',
    description:
      'How finalized late arrival and early departure minutes affect scheduled pay.',
    treatments: [
      { value: 'NO_DEDUCTION', label: 'No pay deduction' },
      {
        value: 'APPROVED_POLICY',
        label: 'According to lawful approved policy',
      },
    ],
    defaultTreatment: 'NO_DEDUCTION',
  },
  {
    key: 'CONFIRMED_ABSENCE',
    label: 'Confirmed absence',
    description:
      'Pay treatment for a scheduled workday confirmed absent during attendance approval.',
    treatments: [
      { value: 'NO_DEDUCTION', label: 'No pay deduction' },
      { value: 'APPROVED_POLICY', label: 'Deduct confirmed unpaid time' },
    ],
    defaultTreatment: 'NO_DEDUCTION',
  },
  {
    key: 'SALARY_INCREMENT',
    label: 'Salary increment',
    description: 'When an approved increment starts to apply.',
    treatments: [{ value: 'EFFECTIVE_DATE', label: 'Effective-date based' }],
    defaultTreatment: 'EFFECTIVE_DATE',
  },
  {
    key: 'LOAN_RECOVERY',
    label: 'Loan recovery',
    description: 'How staff loans and advances are recovered.',
    treatments: [
      { value: 'APPROVED_SCHEDULE', label: 'Approved repayment schedule' },
    ],
    defaultTreatment: 'APPROVED_SCHEDULE',
  },
  {
    key: 'SALARY_ARREARS',
    label: 'Salary arrears',
    description: 'Back pay after a backdated change.',
    treatments: [
      {
        value: 'AUTOMATIC_DIFFERENCE',
        label: 'Automatic difference calculation',
      },
      { value: 'MANUAL', label: 'Entered manually' },
    ],
    defaultTreatment: 'AUTOMATIC_DIFFERENCE',
  },
  {
    key: 'MID_MONTH_SALARY_REVISION',
    label: 'Mid-month salary revision',
    description: 'A salary change that takes effect inside a period.',
    treatments: [
      { value: 'SPLIT_PERIOD', label: 'Split-period calculation' },
      { value: 'NEXT_PERIOD', label: 'Apply from the next period' },
    ],
    defaultTreatment: 'SPLIT_PERIOD',
  },
  {
    key: 'PUBLIC_HOLIDAYS',
    label: 'Public holidays',
    description:
      'Set holiday work rates through an approved holiday-work earning in Components and include it in the applicable salary structure.',
    treatments: [
      {
        value: 'PAID_PER_LAW',
        label: 'According to employment policy and law',
      },
    ],
    defaultTreatment: 'PAID_PER_LAW',
  },
];

export const PAYROLL_POLICY_KEYS = PAYROLL_POLICY_CATALOG.map(
  (item) => item.key,
);

export function payrollPolicyDefinition(key: string) {
  return PAYROLL_POLICY_CATALOG.find((item) => item.key === key) ?? null;
}

/** Default parameters for a policy, from the catalog. */
export function defaultPolicyParameters(
  definition: PayrollPolicyDefinition,
): Record<string, unknown> | null {
  if (!definition.parameters?.length) return null;
  return Object.fromEntries(
    definition.parameters.map((item) => [item.key, item.default]),
  );
}
