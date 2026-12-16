import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import {
  NegativeNetSalaryPolicyEnum,
  DEFAULT_PAYROLL_CARRY_FORWARD_RULES,
  PayrollFrequencyEnum,
  PayrollPaymentMethodEnum,
  PayrollProrationMethodEnum,
  PayrollSettingsStatusEnum,
  type PayrollCarryForwardRules,
} from '../payroll.enums';
import type { PayrollRoundingMode } from '../services/payroll-period-settings';

/** Employer sector; statutory eligibility rules (NSSF vs PSSSF) depend on it. */
export const PAYROLL_EMPLOYER_SECTORS = ['PUBLIC', 'PRIVATE'] as const;
export type PayrollEmployerSector = (typeof PAYROLL_EMPLOYER_SECTORS)[number];

/**
 * Payroll → Setup → General Settings. One row per company; every employee's
 * payroll in the company is processed under these settings.
 */
@Entity('payroll_settings')
@Unique('UQ_payroll_settings_company', ['companyId'])
@Check(
  'CHK_payroll_settings_days',
  '"payment_day" BETWEEN 1 AND 31 AND "cutoff_day" BETWEEN 1 AND 31',
)
@Check(
  'CHK_payroll_settings_weekly_days',
  '"weekly_payment_day" BETWEEN 1 AND 7 AND "weekly_cutoff_day" BETWEEN 1 AND "weekly_payment_day"',
)
@Check(
  'CHK_payroll_settings_fortnightly_days',
  '"fortnightly_payment_day" BETWEEN 1 AND 14 AND "fortnightly_cutoff_day" BETWEEN 1 AND "fortnightly_payment_day"',
)
@Check('CHK_payroll_settings_precision', '"decimal_precision" BETWEEN 0 AND 2')
@Check(
  'CHK_payroll_settings_processing_lead',
  '"processing_lead_days" BETWEEN 0 AND 31',
)
@Check(
  'CHK_payroll_settings_rounding_mode',
  `"rounding_mode" IN ('HALF_UP', 'HALF_EVEN', 'DOWN')`,
)
@Check(
  'CHK_payroll_settings_fy_month',
  '"financial_year_start_month" BETWEEN 1 AND 12',
)
@Check(
  'CHK_payroll_settings_employer_sector',
  `"employer_sector" IN ('PUBLIC', 'PRIVATE')`,
)
export class PayrollSettings {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id' })
  companyId: number;

  @Column({ name: 'country_code', type: 'varchar', length: 2, default: 'TZ' })
  countryCode: string;

  /** Tax jurisdiction, e.g. TZ_MAINLAND (Zanzibar has separate rules). */
  @Column({
    name: 'jurisdiction_code',
    type: 'varchar',
    length: 40,
    default: 'TZ_MAINLAND',
  })
  jurisdictionCode: string;

  @Column({ type: 'varchar', length: 3, default: 'TZS' })
  currency: string;

  @Column({
    name: 'payroll_frequency',
    type: 'varchar',
    length: 20,
    default: PayrollFrequencyEnum.MONTHLY,
  })
  payrollFrequency: PayrollFrequencyEnum;

  /** 1 = January. The financial year runs twelve months from this month. */
  @Column({ name: 'financial_year_start_month', type: 'smallint', default: 1 })
  financialYearStartMonth: number;

  @Column({ name: 'opening_period_start', type: 'date', nullable: true })
  openingPeriodStart: string | null;

  @Column({ name: 'processing_lead_days', type: 'smallint', default: 0 })
  processingLeadDays: number;

  @Column({ name: 'automatic_preparer_id', type: 'int', nullable: true })
  automaticPreparerId: number | null;

  @Column({
    name: 'run_reference_format',
    type: 'varchar',
    length: 60,
    default: 'RUN-{run}',
  })
  runReferenceFormat: string;

  /** Day of month salaries are paid; clamped to the month's last day. */
  @Column({ name: 'payment_day', type: 'smallint', default: 25 })
  paymentDay: number;

  /** Day of month after which inputs move to the next period. */
  @Column({ name: 'cutoff_day', type: 'smallint', default: 20 })
  cutoffDay: number;

  /** Days counted from the start of each seven- or fourteen-day payroll period. */
  @Column({ name: 'weekly_payment_day', type: 'smallint', default: 7 })
  weeklyPaymentDay: number;

  @Column({ name: 'weekly_cutoff_day', type: 'smallint', default: 6 })
  weeklyCutoffDay: number;

  @Column({ name: 'fortnightly_payment_day', type: 'smallint', default: 14 })
  fortnightlyPaymentDay: number;

  @Column({ name: 'fortnightly_cutoff_day', type: 'smallint', default: 13 })
  fortnightlyCutoffDay: number;

  @Column({
    name: 'proration_method',
    type: 'varchar',
    length: 30,
    default: PayrollProrationMethodEnum.CALENDAR_DAYS,
  })
  prorationMethod: PayrollProrationMethodEnum;

  /**
   * PUBLIC or PRIVATE; null until HR sets it. Statutory schemes whose
   * eligibility rules name a sector apply only to employers in that sector.
   */
  @Column({
    name: 'employer_sector',
    type: 'varchar',
    length: 16,
    nullable: true,
  })
  employerSector: PayrollEmployerSector | null;

  @Column({ name: 'decimal_precision', type: 'smallint', default: 2 })
  decimalPrecision: number;

  @Column({
    name: 'rounding_mode',
    type: 'varchar',
    length: 15,
    default: 'HALF_UP',
  })
  roundingMode: PayrollRoundingMode;

  @Column({
    name: 'payment_method',
    type: 'varchar',
    length: 30,
    default: PayrollPaymentMethodEnum.BANK_TRANSFER,
  })
  paymentMethod: PayrollPaymentMethodEnum;

  @Column({
    name: 'negative_net_salary_policy',
    type: 'varchar',
    length: 30,
    default: NegativeNetSalaryPolicyEnum.BLOCK_PAYROLL,
  })
  negativeNetSalaryPolicy: NegativeNetSalaryPolicyEnum;

  @Column({
    name: 'carry_forward_rules',
    type: 'jsonb',
    default: () =>
      `'${JSON.stringify(DEFAULT_PAYROLL_CARRY_FORWARD_RULES)}'::jsonb`,
  })
  carryForwardRules: PayrollCarryForwardRules;

  @Column({ name: 'payroll_approval_required', default: false })
  payrollApprovalRequired: boolean;

  @Column({ name: 'salary_structure_approval_required', default: true })
  salaryStructureApprovalRequired: boolean;

  @Column({ name: 'automatic_employee_enrollment', default: false })
  automaticEmployeeEnrollment: boolean;

  @Column({
    name: 'automatic_enrollment_preparer_id',
    type: 'int',
    nullable: true,
  })
  automaticEnrollmentPreparerId: number | null;

  /**
   * The preparer or submitter of a payroll record may approve it themselves
   * (see payrollSelfApprovalAllowed). Every such approval is audited.
   */
  @Column({ name: 'allow_self_approval', default: false })
  allowSelfApproval: boolean;

  @Column({
    type: 'varchar',
    length: 20,
    default: PayrollSettingsStatusEnum.DRAFT,
  })
  status: PayrollSettingsStatusEnum;

  @Column({ name: 'activated_at', type: 'timestamptz', nullable: true })
  activatedAt: Date | null;

  @Column({
    name: 'activated_by_company_user_id',
    type: 'int',
    nullable: true,
  })
  activatedByCompanyUserId: number | null;

  @Column({ name: 'updated_by_company_user_id', type: 'int', nullable: true })
  updatedByCompanyUserId: number | null;

  @VersionColumn()
  version: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
