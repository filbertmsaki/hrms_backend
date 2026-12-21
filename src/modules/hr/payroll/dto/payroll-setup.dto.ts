import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumberString,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  EmployeeTaxCategory,
  EmployeeTaxResidency,
} from '../../employees/entities/employee-tax-details.entity';
import { EmploymentTypeEnum } from '../../employees/enums/employment-type.enum';
import type { PayrollReportGroup } from '../entities/payroll-run.entity';
import {
  PAYE_EARNING_METHODS,
  PAYE_EARNING_SOURCES,
  type PayeEarningSource,
} from '../entities/statutory.entities';
import {
  ContributionFrequencyEnum,
  GlAccountTypeEnum,
  NegativeNetSalaryPolicyEnum,
  PAYROLL_CARRY_FORWARD_SOURCES,
  PAYROLL_JURISDICTIONS,
  PayrollApproverTypeEnum,
  PayrollFrequencyEnum,
  PayrollPaymentMethodEnum,
  PayrollPostingEventEnum,
  PayrollProrationMethodEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryComponentFrequencyEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  type PayrollCarryForwardSource,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import {
  PAYROLL_NON_WORKING_DAY_RULES,
  type PayrollNonWorkingDayRule,
} from '../services/payroll-period-generator';

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]*$/;
const CODE_MESSAGE =
  'Use capital letters, digits, "_" or "-", starting with a letter or digit.';

/** Upper-cases and trims codes before validation. */
const toCode = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

export class ExpectedVersionDto {
  /** Optimistic lock: the version the client last read. */
  @IsOptional()
  @IsInt()
  @Min(0)
  expected_version?: number;
}

export class MapPositionSalaryGradeDto {
  @ValidateIf((_, value: unknown) => value !== null)
  @IsInt()
  @Min(1)
  salary_grade_id: number | null;

  @IsDateString()
  expected_updated_at: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class MapEmploymentSalaryGradeDto {
  @ValidateIf((_, value: unknown) => value !== null)
  @IsInt()
  @Min(1)
  salary_grade_id: number | null;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ReviewGradeChangeDto {
  @IsBoolean()
  approve: boolean;

  @IsOptional()
  @IsBoolean()
  acknowledge_impact?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ReasonDto {
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  reason: string;
}

export class OptionalReasonDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

export class PayrollSetupStatusQueryDto {
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  target_date?: string;
}

/* ---------- Step 1: General settings ---------- */

export class PayrollCarryForwardRulesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PAYROLL_CARRY_FORWARD_SOURCES.length)
  @ArrayUnique()
  @IsIn(PAYROLL_CARRY_FORWARD_SOURCES, { each: true })
  priority: PayrollCarryForwardSource[];

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  protected_net: string;
}

export class SavePayrollSettingsDto extends ExpectedVersionDto {
  @IsString()
  @Length(2, 2)
  country_code: string;

  @IsString()
  @MaxLength(40)
  jurisdiction_code: string;

  @IsString()
  @Length(3, 3)
  currency: string;

  @IsEnum(PayrollFrequencyEnum)
  payroll_frequency: PayrollFrequencyEnum;

  @IsInt()
  @Min(1)
  @Max(12)
  financial_year_start_month: number;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  opening_period_start?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(31)
  processing_lead_days?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  automatic_preparer_id?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  run_reference_format?: string;

  @IsInt()
  @Min(1)
  @Max(31)
  payment_day: number;

  @IsInt()
  @Min(1)
  @Max(31)
  cutoff_day: number;

  @ValidateIf((_settings, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(7)
  weekly_payment_day?: number;

  @ValidateIf((_settings, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(7)
  weekly_cutoff_day?: number;

  @ValidateIf((_settings, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(14)
  fortnightly_payment_day?: number;

  @ValidateIf((_settings, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(14)
  fortnightly_cutoff_day?: number;

  @IsEnum(PayrollProrationMethodEnum)
  proration_method: PayrollProrationMethodEnum;

  /** PUBLIC or PRIVATE; null clears it, omitted keeps the saved value. */
  @IsOptional()
  @IsIn(['PUBLIC', 'PRIVATE'])
  employer_sector?: 'PUBLIC' | 'PRIVATE' | null;

  @IsInt()
  @Min(0)
  @Max(2)
  decimal_precision: number;

  @IsOptional()
  @IsIn(['HALF_UP', 'HALF_EVEN', 'DOWN'])
  rounding_mode?: import('../services/payroll-period-settings').PayrollRoundingMode;

  @IsEnum(PayrollPaymentMethodEnum)
  payment_method: PayrollPaymentMethodEnum;

  @IsEnum(NegativeNetSalaryPolicyEnum)
  negative_net_salary_policy: NegativeNetSalaryPolicyEnum;

  @ValidateIf((_settings, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => PayrollCarryForwardRulesDto)
  carry_forward_rules?: PayrollCarryForwardRulesDto;

  @IsBoolean()
  payroll_approval_required: boolean;

  @IsBoolean()
  salary_structure_approval_required: boolean;

  @IsBoolean()
  automatic_employee_enrollment: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  automatic_enrollment_preparer_id?: number | null;

  @IsOptional()
  @IsBoolean()
  allow_self_approval?: boolean;
}

/* ---------- Step 2: Calendars ---------- */

/** A recurring payment/cut-off rule for one month of the year. */
export class PayrollMonthRuleDto {
  @IsInt()
  @Min(1)
  @Max(12)
  month: number;

  @IsInt()
  @Min(1)
  @Max(31)
  payment_day: number;

  @IsInt()
  @Min(1)
  @Max(31)
  cutoff_day: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string | null;
}

export class CreatePayrollCalendarDto {
  @IsOptional()
  @IsBoolean()
  inherit_company_days?: boolean;

  @Transform(toCode)
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  @MaxLength(40)
  code: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @IsEnum(PayrollFrequencyEnum)
  frequency: PayrollFrequencyEnum;

  @IsDateString()
  start_date: string;

  @IsDateString()
  end_date: string;

  /** Optional check: must equal the number of periods the dates produce. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(104)
  number_of_periods?: number;

  @ValidateIf(
    (calendar: CreatePayrollCalendarDto, value) =>
      !calendar.inherit_company_days || value !== undefined,
  )
  @IsInt()
  @Min(1)
  @Max(31)
  payment_day?: number;

  @ValidateIf(
    (calendar: CreatePayrollCalendarDto, value) =>
      !calendar.inherit_company_days || value !== undefined,
  )
  @IsInt()
  @Min(1)
  @Max(31)
  cutoff_day?: number;

  @IsOptional()
  @IsIn(PAYROLL_NON_WORKING_DAY_RULES)
  non_working_day_rule?: PayrollNonWorkingDayRule;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => PayrollMonthRuleDto)
  month_rules?: PayrollMonthRuleDto[];

  @IsOptional()
  @IsBoolean()
  is_default?: boolean;
}

export class UpdatePayrollCalendarDto extends ExpectedVersionDto {
  @IsOptional()
  @IsBoolean()
  inherit_company_days?: boolean;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsDateString()
  start_date?: string;

  @IsOptional()
  @IsDateString()
  end_date?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  payment_day?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  cutoff_day?: number;

  @IsOptional()
  @IsIn(PAYROLL_NON_WORKING_DAY_RULES)
  non_working_day_rule?: PayrollNonWorkingDayRule;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => PayrollMonthRuleDto)
  month_rules?: PayrollMonthRuleDto[];

  @IsOptional()
  @IsBoolean()
  is_default?: boolean;
}

export class ExtendPayrollCalendarDto extends ExpectedVersionDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  end_date: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  payment_day?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  cutoff_day?: number;
}

/** Set one period's dates by hand, or reset them to the calendar's rules. */
export class UpdatePayrollPeriodDatesDto extends ExpectedVersionDto {
  @IsOptional()
  @IsBoolean()
  reset?: boolean;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  processing_date?: string | null;

  @ValidateIf((dto: UpdatePayrollPeriodDatesDto) => !dto.reset)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  payment_date?: string;

  @ValidateIf((dto: UpdatePayrollPeriodDatesDto) => !dto.reset)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  cutoff_date?: string;

  @ValidateIf((dto: UpdatePayrollPeriodDatesDto) => !dto.reset)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason?: string;
}

/* ---------- Step 3: Statutory configuration ---------- */

export class CreateStatutorySchemeDto {
  @Transform(toCode)
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  @MaxLength(30)
  code: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @IsEnum(StatutorySchemeTypeEnum)
  scheme_type: StatutorySchemeTypeEnum;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  jurisdiction_code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  employee_component_code?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  employer_component_code?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;
}

export class UpdateStatutorySchemeDto extends ExpectedVersionDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  employee_component_code?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  employer_component_code?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class StatutoryTaxBandDto {
  @IsNumberString()
  lower_bound: string;

  @IsOptional()
  @IsNumberString()
  upper_bound?: string | null;

  @IsNumberString()
  fixed_amount: string;

  @IsNumberString()
  rate: string;
}

export class StatutoryPayCycleRuleDto {
  @IsIn(['WEEKLY', 'FORTNIGHTLY'])
  frequency: PayrollFrequencyEnum.WEEKLY | PayrollFrequencyEnum.FORTNIGHTLY;

  @IsIn(['MONTH_TO_DATE', 'PER_PAY_RUN'])
  method: 'MONTH_TO_DATE' | 'PER_PAY_RUN';

  @IsOptional()
  @IsNumberString()
  base_ceiling?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StatutoryTaxBandDto)
  tax_bands?: StatutoryTaxBandDto[];
}

export class StatutoryEligibilityRulesDto {
  @IsOptional()
  @Matches(/\S/)
  @MaxLength(255)
  employer_exemption_reference?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  minimum_employer_headcount?: number | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  employment_types?: string[] | null;

  @IsOptional()
  @IsIn(['PUBLIC', 'PRIVATE'])
  sector?: 'PUBLIC' | 'PRIVATE' | null;

  @IsOptional()
  @IsArray()
  @IsEnum(EmployeeTaxResidency, { each: true })
  tax_residency_codes?: string[] | null;

  @IsOptional()
  @IsArray()
  @IsEnum(EmployeeTaxCategory, { each: true })
  employment_tax_categories?: string[] | null;
}

export class PayeEarningTreatmentDto {
  @IsIn(PAYE_EARNING_SOURCES)
  source: PayeEarningSource;

  @IsOptional()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  @MaxLength(40)
  component_code?: string | null;

  @IsNumberString()
  @Matches(/^\d{1,3}(\.\d{1,4})?$/)
  taxable_percent: string;

  @IsString()
  @MaxLength(255)
  authority_reference: string;

  @IsOptional()
  @IsIn(PAYE_EARNING_METHODS)
  method?: (typeof PAYE_EARNING_METHODS)[number];

  @IsOptional()
  @Matches(/^\d{1,3}(\.\d{1,4})?$/)
  withholding_rate?: string;
}

export class SaveStatutoryVersionDto extends ExpectedVersionDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PayeEarningTreatmentDto)
  paye_earning_treatments?: PayeEarningTreatmentDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @ValidateNested({ each: true })
  @Type(() => StatutoryPayCycleRuleDto)
  pay_cycle_rules?: StatutoryPayCycleRuleDto[];

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string | null;

  @IsEnum(StatutoryCalculationMethodEnum)
  calculation_method: StatutoryCalculationMethodEnum;

  @IsEnum(StatutoryCalculationBaseEnum)
  calculation_base: StatutoryCalculationBaseEnum;

  @IsOptional()
  @IsNumberString()
  employee_rate?: string | null;

  @IsOptional()
  @IsNumberString()
  employer_rate?: string | null;

  @IsOptional()
  @IsNumberString()
  base_ceiling?: string | null;

  @IsEnum(ContributionFrequencyEnum)
  contribution_frequency: ContributionFrequencyEnum;

  @IsEnum(StatutoryApplicabilityEnum)
  applicability: StatutoryApplicabilityEnum;

  @IsOptional()
  @ValidateNested()
  @Type(() => StatutoryEligibilityRulesDto)
  eligibility_rules?: StatutoryEligibilityRulesDto | null;

  @IsBoolean()
  deduct_before_paye: boolean;

  @IsBoolean()
  membership_number_required: boolean;

  @IsBoolean()
  generates_liability: boolean;

  @IsOptional()
  @IsIn(['PERIOD_END', 'PAYMENT_DATE'])
  remittance_basis?: 'PERIOD_END' | 'PAYMENT_DATE';

  @IsOptional()
  @IsIn(['DAYS_AFTER', 'NEXT_MONTH_END', 'NEXT_MONTH_DAY'])
  remittance_due_type?: 'DAYS_AFTER' | 'NEXT_MONTH_END' | 'NEXT_MONTH_DAY';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(366)
  remittance_due_days?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  legal_reference?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  change_reason?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StatutoryTaxBandDto)
  tax_bands?: StatutoryTaxBandDto[];
}

export class ApproveStatutoryVersionDto {
  /** Approver confirms the rates were checked against the authority. */
  @IsBoolean()
  rates_verified: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class PayePreviewEarlierPaymentDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  payment_date: string;

  @IsNumberString()
  taxable_income: string;

  @IsNumberString()
  paye_withheld: string;
}

export class PayePayCyclePreviewDto {
  @IsIn([PayrollFrequencyEnum.WEEKLY, PayrollFrequencyEnum.FORTNIGHTLY])
  frequency: PayrollFrequencyEnum.WEEKLY | PayrollFrequencyEnum.FORTNIGHTLY;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  scheduled_payment_date: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  actual_payment_date?: string;

  @IsOptional()
  @IsNumberString()
  pre_tax_deductions?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => PayePreviewEarlierPaymentDto)
  earlier_payments?: PayePreviewEarlierPaymentDto[];
}

export class StatutoryPreviewDto {
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PayePayCyclePreviewDto)
  paye_pay_cycle?: PayePayCyclePreviewDto;

  @IsOptional()
  @IsIn(PAYROLL_JURISDICTIONS)
  jurisdiction_code?: string;

  @IsOptional()
  @IsIn(['RESIDENT', 'NON_RESIDENT'])
  tax_residency_code?: string;

  @IsOptional()
  @IsIn(['PRIMARY_EMPLOYMENT', 'SECONDARY_EMPLOYMENT'])
  employment_tax_category?: string;

  @ValidateIf(
    (dto: StatutoryPreviewDto, value: unknown) =>
      !dto.paye_pay_cycle || value !== undefined,
  )
  @IsNumberString()
  gross?: string;

  @IsOptional()
  @IsNumberString()
  basic?: string;

  @IsOptional()
  @IsNumberString()
  pensionable?: string;

  @IsOptional()
  @IsNumberString()
  consolidated_salary?: string;

  @ValidateIf(
    (dto: StatutoryPreviewDto, value: unknown) =>
      Boolean(dto.paye_pay_cycle) || value != null,
  )
  @IsNumberString()
  paye_earnings?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  memberships?: string[];

  @IsOptional()
  @IsBoolean()
  loan_beneficiary?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  employer_headcount?: number;

  /** Defaults to the employer sector in the company's payroll settings. */
  @IsOptional()
  @IsIn(['PUBLIC', 'PRIVATE'])
  employer_sector?: 'PUBLIC' | 'PRIVATE';

  @IsOptional()
  @IsDateString()
  as_of?: string;

  /** Preview a draft version instead of the approved one for its scheme. */
  @IsOptional()
  @IsInt()
  draft_version_id?: number;
}

/* ---------- Step 4: Salary components ---------- */

import {
  earningAttendanceMetrics,
  type EarningAttendanceMetric,
} from '../earning-attendance-source';
import {
  benefitValuationKinds,
  type BenefitValuationKind,
} from '../benefit-valuation';

export class SalaryComponentCalculationConfigDto {
  @IsOptional()
  @Transform(toCode)
  @Matches(/^[A-Z0-9][A-Z0-9_-]{0,19}$/)
  period_input_source?: string | null;

  @IsOptional()
  @IsIn(benefitValuationKinds)
  benefit_valuation?: BenefitValuationKind | null;

  @IsOptional()
  @IsIn(earningAttendanceMetrics)
  attendance_metric?: EarningAttendanceMetric | null;

  @IsOptional()
  @Transform(toCode)
  @IsString()
  @Matches(CODE_PATTERN)
  @MaxLength(40)
  leave_type_code?: string | null;

  @IsOptional()
  @IsNumberString()
  annual_amount?: string | null;

  @IsOptional()
  @IsNumberString()
  hourly_multiplier?: string | null;

  @IsOptional()
  @IsNumberString()
  monthly_hours_divisor?: string | null;

  @IsOptional()
  @IsNumberString()
  daily_rate?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  policy_key?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  formula?: string | null;
}

export class SaveSalaryComponentDto extends ExpectedVersionDto {
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from?: string;

  @Transform(toCode)
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  @MaxLength(40)
  code: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @IsEnum(SalaryComponentCategoryEnum)
  category: SalaryComponentCategoryEnum;

  @IsEnum(SalaryComponentCalculationEnum)
  calculation_method: SalaryComponentCalculationEnum;

  @IsOptional()
  @IsEnum(SalaryComponentBaseEnum)
  calculation_base?: SalaryComponentBaseEnum | null;

  @IsOptional()
  @IsNumberString()
  default_amount?: string | null;

  @IsOptional()
  @IsNumberString()
  default_percentage?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => SalaryComponentCalculationConfigDto)
  calculation_config?: SalaryComponentCalculationConfigDto | null;

  @IsEnum(SalaryComponentFrequencyEnum)
  frequency: SalaryComponentFrequencyEnum;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  statutory_scheme_code?: string | null;

  @IsBoolean()
  include_in_gross: boolean;

  @IsBoolean()
  include_in_paye: boolean;

  @IsBoolean()
  include_in_pension: boolean;

  @IsBoolean()
  include_in_sdl: boolean;

  @IsBoolean()
  include_in_wcf: boolean;

  @IsOptional()
  @IsBoolean()
  include_in_consolidated_salary?: boolean;

  @IsBoolean()
  allow_employee_override: boolean;

  @IsBoolean()
  prorate: boolean;

  @IsBoolean()
  show_on_payslip: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  statutory_treatment_note?: string | null;

  @IsOptional()
  @IsIn(['ARREARS', 'ACTING', 'LOAN', 'ADVANCE'])
  report_group?: PayrollReportGroup | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  display_order?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;
}

/* ---------- Step 5: Salary grades ---------- */

export class SaveSalaryGradeDto extends ExpectedVersionDto {
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsNumberString({}, { each: true })
  steps?: string[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(120)
  progression_months?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @Transform(toCode)
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  @MaxLength(20)
  code: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsNumberString()
  minimum_amount: string;

  @IsNumberString()
  midpoint_amount: string;

  @IsNumberString()
  maximum_amount: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sort_order?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;
}

/* ---------- Step 6: Salary structures ---------- */

export class SalaryStructureLineDto {
  @IsString()
  @MaxLength(40)
  component_code: string;

  @IsOptional()
  @IsEnum(SalaryComponentCalculationEnum)
  calculation_method?: SalaryComponentCalculationEnum;

  @IsOptional()
  @IsEnum(SalaryComponentBaseEnum)
  calculation_base?: SalaryComponentBaseEnum | null;

  @IsOptional()
  @IsNumberString()
  amount?: string | null;

  @IsOptional()
  @IsNumberString()
  percentage?: string | null;

  @IsOptional()
  @IsEnum(StructureLineApplicabilityEnum)
  applicability?: StructureLineApplicabilityEnum;

  @IsOptional()
  @IsEnum(EmploymentTypeEnum)
  applicable_employment_type?: EmploymentTypeEnum | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  display_order?: number;
}

export class SaveSalaryStructureDto extends ExpectedVersionDto {
  @Transform(toCode)
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  @MaxLength(40)
  code: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  salary_grade_code?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  target_employees?: string | null;

  @IsOptional()
  @IsEnum(EmploymentTypeEnum)
  eligible_employment_type?: EmploymentTypeEnum | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  eligible_position_id?: number | null;

  @IsEnum(PayrollFrequencyEnum)
  frequency: PayrollFrequencyEnum;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsOptional()
  @IsNumberString()
  minimum_basic?: string | null;

  @IsOptional()
  @IsNumberString()
  maximum_basic?: string | null;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  change_reason?: string | null;

  @IsArray()
  @ArrayMaxSize(80)
  @ValidateNested({ each: true })
  @Type(() => SalaryStructureLineDto)
  lines: SalaryStructureLineDto[];
}

export class NewSalaryStructureVersionDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  change_reason: string;
}

export class SalaryStructureQueryDto {
  @IsOptional()
  @IsIn(['latest', 'all'])
  versions?: 'latest' | 'all';
}

export class SalaryStructurePreviewQueryDto {
  @IsOptional()
  @IsNumberString()
  basic?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  as_of?: string;

  @IsOptional()
  @IsEnum(EmploymentTypeEnum)
  employment_type?: EmploymentTypeEnum;
}

export class SalaryStructureRetirementDateDto {
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  last_active_date?: string;
}

export class RetireSalaryStructureDto extends SalaryStructureRetirementDateDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

/* ---------- Step 7: Payroll policies ---------- */

export class SavePayrollPolicyDto extends ExpectedVersionDto {
  @IsString()
  @MaxLength(60)
  treatment: string;

  @IsOptional()
  @IsObject()
  parameters?: Record<string, unknown> | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

/* ---------- Step 8: Accounting & approvals ---------- */

export class SaveGlAccountDto extends ExpectedVersionDto {
  @Transform(toCode)
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  @MaxLength(40)
  code: string;

  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @IsEnum(GlAccountTypeEnum)
  account_type: GlAccountTypeEnum;

  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class AccountingMappingDto {
  @IsEnum(PayrollPostingEventEnum)
  posting_event: PayrollPostingEventEnum;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  component_code?: string | null;

  @IsString()
  @MaxLength(40)
  debit_account_code: string;

  @IsString()
  @MaxLength(40)
  credit_account_code: string;
}

export class SaveAccountingMappingsDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => AccountingMappingDto)
  mappings: AccountingMappingDto[];
}

export class ApprovalLevelDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  responsibility?: string | null;

  @IsEnum(PayrollApproverTypeEnum)
  approver_type: PayrollApproverTypeEnum;

  @IsOptional()
  @IsInt()
  role_id?: number | null;

  @IsOptional()
  @IsInt()
  company_user_id?: number | null;
}

export class SaveApprovalWorkflowDto extends ExpectedVersionDto {
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @IsBoolean()
  is_active: boolean;

  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => ApprovalLevelDto)
  levels: ApprovalLevelDto[];
}

export class PayrollAuditQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  entity_type?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  entity_id?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
