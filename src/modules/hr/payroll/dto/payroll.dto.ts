import type { AttendanceDeductionRules } from '../services/payroll-attendance-deductions.util';
import { Base64FileDto } from '../../../files/dtos/base64-file.dto';
import {
  PayrollApprovalDelegation,
  PayrollApprovalWorkflowScopeEnum,
  PayrollApprovalWorkflowStage,
} from '../entities/payroll-approval-workflow.entities';
import {
  PayrollRecoveryLegalBasisEnum,
  PayrollRecoveryMethodEnum,
} from '../entities/payroll-recovery.entities';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsEnum,
  IsInt,
  IsNumber,
  IsNumberString,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationDto } from '../../../../common/dto/pagination.dto';
import {
  PayrollApprovalStageEnum,
  UnpaidLeaveTreatment,
  PayrollCalculationMethodEnum,
  PayrollComponentFrequencyEnum,
  PayrollComponentTypeEnum,
  PayrollPaymentDayAdjustment,
  PayrollInputStatusEnum,
  PayrollRunTypeEnum,
  PayrollTaxTreatmentEnum,
  SalaryStructureStatusEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';

export class PayrollQueryDto extends PaginationDto {
  @IsOptional()
  @Type(() => Number)
  employee_id?: number;

  @IsOptional()
  @Type(() => Number)
  payroll_period_id?: number;

  @IsOptional()
  @IsString()
  status?: string;
}

export class UpsertEmployeePayrollProfileDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  expected_version?: number;

  @IsOptional()
  @IsBoolean()
  preserve_existing_identifiers?: boolean;

  @Type(() => Number)
  @IsNumber()
  employee_id: number;

  @IsString()
  payroll_number: string;

  @IsOptional()
  @IsString()
  taxpayer_identification_number?: string;

  @IsOptional()
  @IsString()
  social_security_scheme_code?: string;

  @IsOptional()
  @IsString()
  social_security_number?: string;

  @IsOptional()
  @IsString()
  health_insurance_scheme_code?: string;

  @IsOptional()
  @IsString()
  health_insurance_number?: string;

  @IsOptional()
  @IsString()
  tax_residency_code?: string;

  @IsOptional()
  @IsString()
  employment_tax_category?: string;

  @IsOptional()
  @IsString()
  payment_method?: string;

  @IsOptional()
  @Type(() => Number)
  primary_bank_account_id?: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsString()
  pay_frequency?: string;

  @IsOptional()
  @IsBoolean()
  payroll_enabled?: boolean;

  @IsOptional()
  @IsBoolean()
  payroll_hold?: boolean;

  @IsOptional()
  @IsString()
  payroll_hold_reason?: string;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string;
}

export class CreatePayrollComponentDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsEnum(PayrollComponentTypeEnum)
  component_type: PayrollComponentTypeEnum;

  @IsOptional()
  @IsEnum(PayrollComponentFrequencyEnum)
  frequency?: PayrollComponentFrequencyEnum;

  @IsEnum(PayrollCalculationMethodEnum)
  calculation_method: PayrollCalculationMethodEnum;

  @IsOptional()
  @IsEnum(PayrollTaxTreatmentEnum)
  tax_treatment?: PayrollTaxTreatmentEnum;

  @IsOptional()
  @IsString()
  taxable_percentage?: string;

  @IsOptional()
  @IsBoolean()
  pensionable?: boolean;

  @IsOptional()
  @IsBoolean()
  health_insurance_applicable?: boolean;

  @IsOptional()
  @IsBoolean()
  included_in_gross?: boolean;

  @IsOptional()
  @IsBoolean()
  included_in_net?: boolean;

  @IsOptional()
  @IsBoolean()
  included_in_employer_cost?: boolean;

  @IsOptional()
  @IsBoolean()
  subject_to_proration?: boolean;

  @IsOptional()
  @IsBoolean()
  allow_manual_input?: boolean;

  @IsOptional()
  @Type(() => Number)
  calculation_order?: number;

  @IsOptional()
  calculation_configuration?: Record<string, unknown>;
}

export class SalaryStructureComponentDto {
  @Type(() => Number)
  @IsNumber()
  component_id: number;

  @IsOptional()
  @IsNumberString()
  default_amount?: string;

  @IsOptional()
  @IsNumberString()
  default_rate?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  calculation_order?: number;

  @IsOptional()
  @IsObject()
  configuration?: Record<string, unknown>;
}

export class CreateSalaryStructureDto {
  @IsString()
  @MaxLength(100)
  code: string;

  @IsString()
  @MaxLength(180)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SalaryStructureComponentDto)
  components: SalaryStructureComponentDto[];
}

/**
 * DRAFT versions accept every field. ACTIVE versions only accept name,
 * description, effective_to and metadata; line changes need a new version.
 */
export class UpdateSalaryStructureDto {
  @IsOptional()
  @IsString()
  @MaxLength(180)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsOptional()
  @IsDateString()
  effective_from?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsDateString()
  effective_to?: string | null;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SalaryStructureComponentDto)
  components?: SalaryStructureComponentDto[];
}

export class SalaryStructureQueryDto {
  @IsOptional()
  @IsEnum(SalaryStructureStatusEnum)
  status?: SalaryStructureStatusEnum;

  @IsOptional()
  @IsString()
  code?: string;

  @IsOptional()
  @IsString()
  search?: string;
}

export class CreateSalaryStructureVersionDto {
  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  name?: string;
}

export class SalaryComponentOverrideDto {
  @IsString()
  @MaxLength(80)
  component_code: string;

  @IsOptional()
  @IsNumberString()
  amount?: string;

  @IsOptional()
  @IsNumberString()
  rate?: string;

  @IsOptional()
  @IsBoolean()
  excluded?: boolean;
}

/** Initial salary set-up for an employee who has no active compensation. */
export class AssignEmployeeSalaryDto {
  @IsString()
  @MaxLength(100)
  salary_structure_code: string;

  @IsNumberString()
  base_salary: string;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsDateString()
  effective_from: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  assigned_approver_company_user_id: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SalaryComponentOverrideDto)
  component_overrides?: SalaryComponentOverrideDto[];

  @IsOptional()
  @IsString()
  @MaxLength(100)
  revision_reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  justification?: string;
}

export class AssignSalaryApproversDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  company_user_ids: number[];
}

export class EmployeeSalaryPreviewQueryDto {
  @IsOptional()
  @IsDateString()
  as_of?: string;
}

export class CreatePayrollCalendarDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  cutoff_day?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  payment_day?: number;

  @IsOptional()
  @IsEnum(PayrollPaymentDayAdjustment)
  payment_day_adjustment?: PayrollPaymentDayAdjustment;

  @IsOptional()
  @IsString()
  timezone?: string;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsOptional()
  @IsBoolean()
  is_default?: boolean;
}

export class UpdatePayrollCalendarDto {
  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(180)
  name?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  cutoff_day?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(31)
  payment_day?: number;

  @IsOptional()
  @IsEnum(PayrollPaymentDayAdjustment)
  payment_day_adjustment?: PayrollPaymentDayAdjustment;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  timezone?: string;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsOptional()
  @IsBoolean()
  is_default?: boolean;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;
}

export class SavePayrollSetupDto {
  @IsInt()
  @Min(1)
  @Max(12)
  step: number;
}

export class RecordStatutoryRemittanceDto {
  @IsString()
  @Matches(/^[A-Z0-9_-]{1,80}$/)
  component_code: string;

  @IsString()
  @Matches(/^\d{1,18}(\.\d{1,2})?$/)
  amount: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  paid_on: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(150)
  reference: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  replaces_remittance_id?: number;
}

export class ReverseStatutoryRemittanceDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;
}

export class ActivatePayrollSetupDto {
  @IsInt()
  @Min(1)
  run_id: number;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  calculation_hash: string;
}

export class GeneratePayrollPeriodDto {
  @Type(() => Number)
  @IsNumber()
  payroll_calendar_id: number;

  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(9998)
  year: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month: number;
}

export class UpdatePayrollPeriodDatesDto {
  @IsOptional()
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  cutoff_date?: string;

  @IsOptional()
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  payment_date?: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;
}

export class UpdatePayrollSecurityPolicyDto {
  @IsBoolean()
  allow_verified_login: boolean;

  @IsBoolean()
  allow_fresh_authenticator: boolean;

  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;
}

export class ProcessPayrollRunDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/)
  authenticator_code?: string;
}

export class CreateStatutorySchemeDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsEnum(StatutorySchemeTypeEnum)
  scheme_type: StatutorySchemeTypeEnum;

  @IsOptional()
  @IsString()
  jurisdiction?: string;
}

export class StatutoryTaxBandDto {
  @IsString()
  lower_limit: string;

  @IsOptional()
  @IsString()
  upper_limit?: string;

  @IsOptional()
  @IsString()
  base_tax?: string;

  @IsString()
  rate_percent: string;

  @IsOptional()
  @Type(() => Number)
  sort_order?: number;
}

export class CreateStatutoryRuleDto {
  @Type(() => Number)
  @IsNumber()
  scheme_id: number;

  @Type(() => Number)
  @IsNumber()
  version_number: number;

  @IsEnum(PayrollCalculationMethodEnum)
  calculation_method: PayrollCalculationMethodEnum;

  @IsOptional()
  @IsString()
  employee_rate?: string;

  @IsOptional()
  @IsString()
  employer_rate?: string;

  @IsOptional()
  @IsString()
  minimum_basis?: string;

  @IsOptional()
  @IsString()
  maximum_basis?: string;

  @IsOptional()
  @IsBoolean()
  deduct_employee_before_tax?: boolean;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string;

  @IsOptional()
  configuration?: Record<string, unknown>;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  source_reference: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StatutoryTaxBandDto)
  bands?: StatutoryTaxBandDto[];
}

export class CreatePayrollInputDto {
  /** Run type that pays this item; omitted = the regular run. */
  @IsOptional()
  @IsEnum(PayrollRunTypeEnum)
  target_run_type?: PayrollRunTypeEnum;

  /** Required after the period cutoff; marks a controlled late adjustment. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  late_adjustment_reason?: string;

  @Type(() => Number)
  @IsNumber()
  payroll_period_id: number;

  @IsOptional()
  @Type(() => Number)
  employee_id?: number;

  @IsString()
  component_code: string;

  @IsOptional()
  @IsString()
  source_module?: string;

  @IsOptional()
  @IsString()
  source_reference?: string;

  @IsString()
  amount: string;

  @IsOptional()
  @IsString()
  quantity?: string;

  @IsOptional()
  @IsString()
  rate?: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsEnum(PayrollInputStatusEnum)
  status?: PayrollInputStatusEnum;

  @IsOptional()
  payload?: Record<string, unknown>;
}

export class CreatePayrollRunDto {
  @Type(() => Number)
  @IsNumber()
  payroll_period_id: number;

  @IsOptional()
  @Type(() => Number)
  payroll_group_id?: number;

  @IsOptional()
  @IsEnum(PayrollRunTypeEnum)
  run_type?: PayrollRunTypeEnum;

  @IsOptional()
  @Type(() => Number)
  parent_run_id?: number;

  @IsOptional()
  @Type(() => Number)
  offboarding_request_id?: number;
}

export class ApprovePayrollRunDto {
  @IsEnum(PayrollApprovalStageEnum)
  stage: PayrollApprovalStageEnum;

  @IsString()
  calculation_hash: string;

  @IsOptional()
  @IsString()
  comments?: string;
}

export class PayrollReasonDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason: string;
}

export class ConfirmPayrollPaymentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  payment_reference: string;

  @IsDateString()
  payment_date: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  confirmation_note: string;
}

export class ReversePayrollRunDto extends PayrollReasonDto {
  /** Actor confirms any generated bank file was not sent or was withdrawn. */
  @IsOptional()
  @IsBoolean()
  bank_file_withdrawn?: boolean;
}

export class RejectPayrollRunDto {
  @IsEnum(PayrollApprovalStageEnum)
  stage: PayrollApprovalStageEnum;

  @IsString()
  calculation_hash: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason: string;
}

export class CreatePayrollAccountingMappingDto {
  @IsString()
  component_code: string;

  @IsString()
  debit_account_code: string;

  @IsString()
  credit_account_code: string;

  @IsOptional()
  dimensions?: Record<string, unknown>;
}

export class CreatePayrollGroupDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  frequency?: string;

  @IsOptional()
  @Type(() => Number)
  payroll_calendar_id?: number;

  @IsOptional()
  @Type(() => Number)
  branch_id?: number;

  @IsOptional()
  @Type(() => Number)
  department_id?: number;

  @IsOptional()
  @IsString()
  employee_category?: string;

  @IsOptional()
  @IsString()
  employment_type?: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  policy?: Record<string, unknown>;
}

export class CreatePayrollGroupAssignmentDto {
  @Type(() => Number)
  @IsNumber()
  payroll_group_id: number;

  @Type(() => Number)
  @IsNumber()
  employee_id: number;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string;

  @IsOptional()
  metadata?: Record<string, unknown>;
}

export class CreatePayrollOvertimePolicyDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  component_code?: string;

  @IsOptional()
  @IsString()
  regular_multiplier?: string;

  @IsOptional()
  @IsString()
  weekend_multiplier?: string;

  @IsOptional()
  @IsString()
  holiday_multiplier?: string;

  @IsOptional()
  @Type(() => Number)
  minimum_minutes?: number;

  @IsOptional()
  @IsBoolean()
  approval_required?: boolean;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string;

  @IsOptional()
  configuration?: Record<string, unknown>;
}

export class CreatePayrollLeaveRuleDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsString()
  leave_type_code: string;

  @IsOptional()
  @IsEnum(UnpaidLeaveTreatment)
  unpaid_treatment?: UnpaidLeaveTreatment;

  @IsOptional()
  @IsString()
  paid_percentage?: string;

  @IsOptional()
  @IsString()
  paid_days_cap?: string;

  @IsOptional()
  @IsString()
  half_pay_after_days?: string;

  @IsOptional()
  @IsString()
  unpaid_after_days?: string;

  @IsOptional()
  @IsString()
  carry_forward_cap_days?: string;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string;

  @IsOptional()
  configuration?: Record<string, unknown>;
}

export class CreatePayrollBonusSchemeDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  scheme_type?: string;

  @IsString()
  component_code: string;

  @IsOptional()
  @IsString()
  calculation_method?: string;

  @IsOptional()
  @IsString()
  default_amount?: string;

  @IsOptional()
  @IsString()
  default_rate?: string;

  @IsOptional()
  @IsBoolean()
  approval_required?: boolean;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string;

  @IsOptional()
  configuration?: Record<string, unknown>;
}

export class CreatePayrollAdjustmentDto {
  @IsOptional()
  @IsBoolean()
  automatic_statutory?: boolean;

  /** Run type that pays this item; omitted = the regular run. */
  @IsOptional()
  @IsEnum(PayrollRunTypeEnum)
  target_run_type?: PayrollRunTypeEnum;

  /** Paid run being corrected; the input is then paid only by a correction run. */
  @IsOptional()
  @IsInt()
  correction_of_run_id?: number;

  /** Required after the period cutoff; marks a controlled late adjustment. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  late_adjustment_reason?: string;

  @Type(() => Number)
  @IsNumber()
  payroll_period_id: number;

  @Type(() => Number)
  @IsNumber()
  employee_id: number;

  @IsString()
  component_code: string;

  @IsString()
  amount: string;

  @IsString()
  reason: string;

  @IsOptional()
  @IsString()
  adjustment_type?: string;

  @IsOptional()
  @IsString()
  effective_period_code?: string;
}

export class CreatePayrollSourceRecordDto {
  @Type(() => Number)
  @IsNumber()
  payroll_period_id: number;

  @IsOptional()
  @Type(() => Number)
  employee_id?: number;

  @IsString()
  source_type: string;

  @IsOptional()
  @IsString()
  source_reference?: string;

  @IsOptional()
  @IsString()
  scheme_code?: string;

  @IsString()
  component_code: string;

  @IsOptional()
  @IsString()
  source_amount?: string;

  @IsOptional()
  @IsString()
  quantity?: string;

  @IsOptional()
  @IsString()
  rate?: string;

  @IsOptional()
  @IsString()
  calculated_amount?: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  payload?: Record<string, unknown>;
}

export class CreatePayrollSourceRecordBatchDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreatePayrollSourceRecordDto)
  records: CreatePayrollSourceRecordDto[];

  @IsOptional()
  @IsBoolean()
  auto_approve?: boolean;
}

export class ImportPayrollSourceRowDto {
  @IsOptional()
  @Type(() => Number)
  employee_id?: number;

  @IsOptional()
  @IsString()
  employee_no?: string;

  @IsOptional()
  @IsString()
  source_type?: string;

  @IsOptional()
  @IsString()
  source_reference?: string;

  @IsOptional()
  @IsString()
  scheme_code?: string;

  @IsOptional()
  @IsString()
  component_code?: string;

  @IsOptional()
  @IsString()
  source_amount?: string;

  @IsOptional()
  @IsString()
  quantity?: string;

  @IsOptional()
  @IsString()
  rate?: string;

  @IsOptional()
  @IsString()
  calculated_amount?: string;

  @IsOptional()
  payload?: Record<string, unknown>;
}

export class ImportPayrollSourceFileDto {
  @Type(() => Number)
  @IsNumber()
  payroll_period_id: number;

  @IsOptional()
  @IsString()
  provider_key?: string;

  @IsOptional()
  @IsString()
  source_type?: string;

  @IsOptional()
  @IsString()
  component_code?: string;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsString()
  file_text?: string;

  @IsOptional()
  @IsString()
  delimiter?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ImportPayrollSourceRowDto)
  rows?: ImportPayrollSourceRowDto[];

  @IsOptional()
  @IsBoolean()
  auto_approve?: boolean;

  @IsOptional()
  @IsBoolean()
  auto_post?: boolean;
}

export class PayrollOvertimeApprovalQueryDto extends PaginationDto {
  @IsOptional()
  @Type(() => Number)
  employee_id?: number;

  @IsOptional()
  @IsDateString()
  start_date?: string;

  @IsOptional()
  @IsDateString()
  end_date?: string;

  @IsOptional()
  @IsString()
  status?: string;
}

export class DecidePayrollOvertimeDto {
  @IsOptional()
  @IsString()
  comments?: string;
}

export class PayrollReportQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  export_all?: boolean;

  @IsOptional()
  @Type(() => Number)
  payroll_run_id?: number;

  @IsOptional()
  @Type(() => Number)
  payroll_period_id?: number;

  @IsOptional()
  @Type(() => Number)
  year?: number;

  @IsOptional()
  @Type(() => Number)
  employee_id?: number;
}

export class ReviewPayrollVarianceDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  employee_id: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  explanation: string;
}

export class ReconcilePayrollPaymentDto {
  @IsString()
  payment_reference: string;

  @IsDateString()
  payment_date: string;

  @IsString()
  paid_amount: string;

  @IsOptional()
  @Type(() => Number)
  bank_batch_id?: number;

  @IsOptional()
  snapshot?: Record<string, unknown>;
}

export enum PayrollFinalSettlementDecision {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
}

export class DecidePayrollFinalSettlementDto {
  @IsEnum(PayrollFinalSettlementDecision)
  decision: PayrollFinalSettlementDecision;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comments?: string;
}

export class RecordFinalSettlementPaymentDto {
  @IsString()
  @Matches(/^-?\d{1,18}(\.\d{1,2})?$/)
  amount: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  paid_on: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(150)
  reference: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => Base64FileDto)
  file: Base64FileDto;
}

export class DecideFinalSettlementEvidenceDto extends DecidePayrollFinalSettlementDto {
  @IsInt()
  @Min(1)
  document_id: number;
}

export class ImportPayrollBankStatementRowDto {
  @IsOptional()
  @Type(() => Number)
  employee_id?: number;

  @IsOptional()
  @IsString()
  employee_no?: string;

  @IsOptional()
  @IsString()
  account_number?: string;

  @IsOptional()
  @IsString()
  account_number_masked?: string;

  @IsOptional()
  @IsString()
  reference?: string;

  @IsOptional()
  @IsString()
  amount?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsDateString()
  payment_date?: string;

  @IsOptional()
  payload?: Record<string, unknown>;
}

export class ImportPayrollBankStatementDto {
  @Type(() => Number)
  @IsNumber()
  payroll_run_id: number;

  @IsOptional()
  @Type(() => Number)
  bank_batch_id?: number;

  @IsOptional()
  @IsString()
  provider_key?: string;

  @IsOptional()
  @IsString()
  payment_reference?: string;

  @IsOptional()
  @IsDateString()
  payment_date?: string;

  @IsOptional()
  @IsString()
  file_text?: string;

  @IsOptional()
  @IsString()
  delimiter?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ImportPayrollBankStatementRowDto)
  rows?: ImportPayrollBankStatementRowDto[];
}

export class PostPayrollJournalDto {
  @IsOptional()
  @IsString()
  provider_key?: string;

  @IsOptional()
  @IsString()
  external_reference?: string;

  @IsOptional()
  @IsString()
  format?: string;

  @IsOptional()
  payload?: Record<string, unknown>;
}

export class LateAdjustmentDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  late_adjustment_reason?: string;
}

export class CreatePayrollRecoveryDto {
  @IsInt()
  employee_id: number;

  @IsInt()
  original_payroll_run_id: number;

  @IsOptional()
  @IsInt()
  correction_payroll_run_id?: number;

  @IsString()
  overpaid_amount: string;

  @IsEnum(PayrollRecoveryMethodEnum)
  method: PayrollRecoveryMethodEnum;

  @IsOptional()
  @IsString()
  installment_amount?: string;

  @IsEnum(PayrollRecoveryLegalBasisEnum)
  legal_basis: PayrollRecoveryLegalBasisEnum;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  consent_reference?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason: string;
}

export class PayrollRecoveryDecisionDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class RecordPayrollRecoverySettlementDto {
  @IsString()
  amount: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  reference: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  evidence: string;
}

export class SavePayrollApprovalWorkflowDto {
  @IsEnum(PayrollApprovalWorkflowScopeEnum)
  scope: PayrollApprovalWorkflowScopeEnum;

  @IsOptional()
  @IsInt()
  branch_id?: number;

  @IsOptional()
  @IsInt()
  payroll_group_id?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  /** [{ stage, label?, approver_company_user_ids?, max_net_pay_total? }] — validated in the service. */
  @IsArray()
  stages: PayrollApprovalWorkflowStage[];

  @IsOptional()
  @IsArray()
  delegations?: PayrollApprovalDelegation[];
}

export class SaveAttendanceDeductionPolicyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsDateString()
  effective_from: string;

  @IsOptional()
  @IsDateString()
  effective_to?: string;

  /** Validated by validateAttendanceDeductionRules in the service. */
  @IsObject()
  rules: AttendanceDeductionRules;
}

export class ActivateAttendanceDeductionPolicyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  legal_review_reference: string;
}
