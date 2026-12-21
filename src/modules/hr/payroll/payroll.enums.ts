/**
 * Company payroll configuration (Payroll → Setup). Everything an employee's
 * payroll is calculated from is configured once per company here and reused.
 */

export enum PayrollFrequencyEnum {
  MONTHLY = 'MONTHLY',
  WEEKLY = 'WEEKLY',
  FORTNIGHTLY = 'FORTNIGHTLY',
}

export const PAYROLL_JURISDICTIONS = ['TZ_MAINLAND', 'TZ_ZANZIBAR'];

export enum PayrollProrationMethodEnum {
  /** Actual calendar days in the period. */
  CALENDAR_DAYS = 'CALENDAR_DAYS',
  /** Scheduled working days in the period. */
  WORKING_DAYS = 'WORKING_DAYS',
  /** A fixed 30-day month. */
  FIXED_30_DAYS = 'FIXED_30_DAYS',
}

export enum PayrollPaymentMethodEnum {
  BANK_TRANSFER = 'BANK_TRANSFER',
  MOBILE_MONEY = 'MOBILE_MONEY',
  CHEQUE = 'CHEQUE',
  CASH = 'CASH',
}

export enum NegativeNetSalaryPolicyEnum {
  /** Payroll cannot be finalized while any employee has a negative net. */
  BLOCK_PAYROLL = 'BLOCK_PAYROLL',
  /** Calculate a draft for review, and block approval and publication. */
  REVIEW = 'REVIEW',
  /** Hold the shortfall and recover it in the next period. */
  CARRY_FORWARD = 'CARRY_FORWARD',
}

export const PAYROLL_CARRY_FORWARD_SOURCES = [
  'STAFF_FINANCE',
  'APPROVED_RECOVERIES',
] as const;
export type PayrollCarryForwardSource =
  (typeof PAYROLL_CARRY_FORWARD_SOURCES)[number];
export type PayrollCarryForwardRules = {
  priority: PayrollCarryForwardSource[];
  protected_net: string;
};

export const DEFAULT_PAYROLL_CARRY_FORWARD_RULES: PayrollCarryForwardRules = {
  priority: ['STAFF_FINANCE'],
  protected_net: '0.00',
};

export enum PayrollSettingsStatusEnum {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
}

export enum PayrollCalendarStatusEnum {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  CLOSED = 'CLOSED',
}

export enum PayrollPeriodStatusEnum {
  SCHEDULED = 'SCHEDULED',
  OPEN = 'OPEN',
  PROCESSING = 'PROCESSING',
  LOCKED = 'LOCKED',
  CLOSED = 'CLOSED',
}

export enum StatutorySchemeTypeEnum {
  INCOME_TAX = 'INCOME_TAX',
  PENSION = 'PENSION',
  HEALTH_INSURANCE = 'HEALTH_INSURANCE',
  STUDENT_LOAN = 'STUDENT_LOAN',
  EMPLOYER_LEVY = 'EMPLOYER_LEVY',
  WORKERS_COMPENSATION = 'WORKERS_COMPENSATION',
}

export enum StatutoryCalculationMethodEnum {
  /** Flat employee/employer percentages of the calculation base. */
  PERCENTAGE = 'PERCENTAGE',
  /** Banded progressive tax table (PAYE). */
  PROGRESSIVE = 'PROGRESSIVE',
}

/**
 * The amount a statutory rate applies to. Component inclusion flags decide
 * which earnings make up each base.
 */
export enum StatutoryCalculationBaseEnum {
  /** Gross earnings. */
  GROSS = 'GROSS',
  /** Basic salary only. */
  BASIC = 'BASIC',
  /** Pensionable earnings (components flagged for pension). */
  PENSIONABLE = 'PENSIONABLE',
  /** Taxable income after qualifying pre-tax deductions. */
  TAXABLE_INCOME = 'TAXABLE_INCOME',
  /** Earnings flagged for SDL. */
  SDL_BASE = 'SDL_BASE',
  /** Earnings flagged for WCF. */
  WCF_BASE = 'WCF_BASE',
  CONSOLIDATED_SALARY = 'CONSOLIDATED_SALARY',
}

export enum StatutoryVersionStatusEnum {
  DRAFT = 'DRAFT',
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  APPROVED = 'APPROVED',
  SUPERSEDED = 'SUPERSEDED',
  REJECTED = 'REJECTED',
}

/** Who a statutory scheme applies to; checked during enrollment. */
export enum StatutoryApplicabilityEnum {
  ALL_EMPLOYEES = 'ALL_EMPLOYEES',
  /** Employees enrolled in the scheme (membership number on file). */
  ENROLLED_MEMBERS = 'ENROLLED_MEMBERS',
  /** Employees flagged as loan beneficiaries (HESLB). */
  LOAN_BENEFICIARIES = 'LOAN_BENEFICIARIES',
  /** Company-level obligation, not per employee choice. */
  EMPLOYER = 'EMPLOYER',
}

export enum ContributionFrequencyEnum {
  MONTHLY = 'MONTHLY',
}

export enum SalaryComponentCategoryEnum {
  EARNING = 'EARNING',
  DEDUCTION = 'DEDUCTION',
  EMPLOYER_CONTRIBUTION = 'EMPLOYER_CONTRIBUTION',
}

export enum SalaryComponentCalculationEnum {
  /** Amount set per employee (Basic Salary). */
  EMPLOYEE_SPECIFIC = 'EMPLOYEE_SPECIFIC',
  FIXED_AMOUNT = 'FIXED_AMOUNT',
  PERCENTAGE = 'PERCENTAGE',
  /** Hours × hourly rate × multiplier (overtime). */
  HOURLY_FORMULA = 'HOURLY_FORMULA',
  /** Days × daily rate (per diem). */
  DAILY_RATE = 'DAILY_RATE',
  /** Entered per period (bonus, commission). */
  VARIABLE = 'VARIABLE',
  FORMULA = 'FORMULA',
  /** Computed by the engine (arrears). */
  CALCULATED = 'CALCULATED',
  /** From a statutory scheme (PAYE, NSSF, SDL…). */
  STATUTORY = 'STATUTORY',
  /** Approved repayment schedule (loans, advances, recoveries). */
  INSTALMENT = 'INSTALMENT',
  /** Driven by a payroll or benefit policy (leave allowance, medical). */
  POLICY_BASED = 'POLICY_BASED',
}

export enum SalaryComponentBaseEnum {
  BASIC = 'BASIC',
  GROSS = 'GROSS',
}

export enum SalaryComponentFrequencyEnum {
  MONTHLY = 'MONTHLY',
  ONE_OFF = 'ONE_OFF',
  ANNUAL = 'ANNUAL',
}

export enum PayrollRecordStatusEnum {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
}

export enum SalaryStructureStatusEnum {
  DRAFT = 'DRAFT',
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  ACTIVE = 'ACTIVE',
  RETIRED = 'RETIRED',
  REJECTED = 'REJECTED',
}

/** Whether a structure line always applies or only when the employee qualifies. */
export enum StructureLineApplicabilityEnum {
  ALWAYS = 'ALWAYS',
  IF_APPLICABLE = 'IF_APPLICABLE',
}

export enum GlAccountTypeEnum {
  EXPENSE = 'EXPENSE',
  LIABILITY = 'LIABILITY',
  ASSET = 'ASSET',
  BANK = 'BANK',
  EQUITY = 'EQUITY',
}

/** Postings that are not a salary component. */
export enum PayrollPostingEventEnum {
  COMPONENT = 'COMPONENT',
  NET_SALARY_PAYMENT = 'NET_SALARY_PAYMENT',
  RECOVERY_RECEIPT = 'RECOVERY_RECEIPT',
}

export enum PayrollApprovalWorkflowTypeEnum {
  EMPLOYEE_ENROLLMENT = 'EMPLOYEE_ENROLLMENT',
  PAYROLL_RUN = 'PAYROLL_RUN',
  ARREARS = 'ARREARS',
  RECOVERY = 'RECOVERY',
}

export const PAYROLL_RUN_STAGES = ['Review', 'Approval'] as const;
export type PayrollRunStage = (typeof PAYROLL_RUN_STAGES)[number];

export enum PayrollApproverTypeEnum {
  ROLE = 'ROLE',
  USER = 'USER',
}

/** Phase 2: an employee's enrollment on payroll (Payroll → Enrollment). */
export enum EmployeePayrollEnrollmentStatusEnum {
  /** Being prepared; editable. */
  DRAFT = 'DRAFT',
  /** Moving through the EMPLOYEE_ENROLLMENT approval levels. */
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  /** Every level approved; waiting for validation and activation (phase 3). */
  APPROVED = 'APPROVED',
  /** Approved and waiting for its payroll start date. */
  SCHEDULED = 'SCHEDULED',
  /** Validated and activated: the employee is on payroll (phase 3). */
  ACTIVE = 'ACTIVE',
  /** Rejected at a level; the preparer may edit and resubmit (back to DRAFT). */
  REJECTED = 'REJECTED',
  /** Returned by an approver for correction and a new submission. */
  RETURNED = 'RETURNED',
  /** Closed without taking effect. */
  CANCELLED = 'CANCELLED',
  /** Replaced by a newer enrollment or taken off payroll (phase 3). */
  ENDED = 'ENDED',
}

export enum EnrollmentApprovalDecisionEnum {
  APPROVED = 'APPROVED',
  OVERRIDDEN = 'OVERRIDDEN',
  REJECTED = 'REJECTED',
  RETURNED = 'RETURNED',
  /** Recorded when no active workflow/levels exist and submit approves directly. */
  AUTO_APPROVED = 'AUTO_APPROVED',
}
