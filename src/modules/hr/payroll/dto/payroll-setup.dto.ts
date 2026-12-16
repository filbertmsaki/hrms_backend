import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
import type { PayrollReportGroup } from '../entities/payroll-run.entity';
import {
  ContributionFrequencyEnum,
  GlAccountTypeEnum,
  NegativeNetSalaryPolicyEnum,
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
  @Matches(/^\d{4}-\d{2}-01$/)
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

  @IsInt()
  @Min(1)
  @Max(31)
  payment_day: number;

  @IsInt()
  @Min(1)
  @Max(31)
  cutoff_day: number;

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

export class StatutoryEligibilityRulesDto {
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
  @IsString({ each: true })
  tax_residency_codes?: string[] | null;
}

export class SaveStatutoryVersionDto extends ExpectedVersionDto {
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
  @IsIn(['DAYS_AFTER', 'NEXT_MONTH_END'])
  remittance_due_type?: 'DAYS_AFTER' | 'NEXT_MONTH_END';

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

export class StatutoryPreviewDto {
  @IsNumberString()
  gross: string;

  @IsOptional()
  @IsNumberString()
  basic?: string;

  @IsOptional()
  @IsNumberString()
  pensionable?: string;

  @IsOptional()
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

export class SalaryComponentCalculationConfigDto {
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
}

export class SaveSalaryComponentDto extends ExpectedVersionDto {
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

  @IsDateString()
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
  @IsDateString()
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
