import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollPaymentMethodEnum,
} from '../payroll.enums';
import { ExpectedVersionDto } from './payroll-setup.dto';

const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_.-]*$/;
const CODE_MESSAGE =
  'Use capital letters, digits, ".", "_" or "-", starting with a letter or digit.';
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT_PATTERN = /^\d{1,16}(\.\d{1,2})?$/;

/** Upper-cases and trims codes before validation. */
const toCode = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/** Trims text; blank becomes null. */
const toNullableText = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

export class EnrollmentProfileDto {
  /** Unique per company; defaults to the employee number. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  payroll_number?: string;

  @IsOptional()
  @Transform(toNullableText)
  @IsString()
  @MaxLength(100)
  taxpayer_identification_number?: string | null;

  @IsOptional()
  @Transform(toCode)
  @IsString()
  @MaxLength(40)
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  tax_residency_code?: string;

  @IsOptional()
  @Transform(toCode)
  @IsString()
  @MaxLength(60)
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  employment_tax_category?: string;
}

export class EnrollmentMembershipDto {
  @Transform(toCode)
  @IsString()
  @MaxLength(30)
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  scheme_code: string;

  @IsOptional()
  @Transform(toNullableText)
  @IsString()
  @MaxLength(100)
  membership_number?: string | null;

  /** Defaults to the enrollment's effective date. */
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DATE_PATTERN)
  effective_from?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DATE_PATTERN)
  effective_to?: string | null;

  @IsOptional()
  @Transform(toNullableText)
  @IsString()
  @MaxLength(160)
  verification_reference?: string | null;

  @IsOptional()
  @Transform(toNullableText)
  @IsString()
  @MaxLength(160)
  exception_reference?: string | null;
}

export class EnrollmentDeductionDto {
  @Transform(toCode)
  @IsString()
  @MaxLength(40)
  @Matches(CODE_PATTERN)
  component_code: string;

  @Matches(AMOUNT_PATTERN)
  amount: string;

  @Transform(toNullableText)
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  authorization_reference: string;

  @IsDateString({ strict: true })
  @Matches(DATE_PATTERN)
  effective_from: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DATE_PATTERN)
  effective_to?: string | null;

  @IsOptional()
  @Matches(AMOUNT_PATTERN)
  maximum_amount?: string | null;
}

export class EnrollmentExpenseAllocationDto {
  @Transform(toCode)
  @IsString()
  @MaxLength(60)
  @Matches(CODE_PATTERN)
  cost_center: string;

  @Matches(/^\d{1,3}(\.\d{1,2})?$/)
  percentage: string;
}

export class EnrollmentOptionsQueryDto {
  @IsDateString({ strict: true })
  @Matches(DATE_PATTERN)
  effective_from: string;
}

/**
 * Create or edit an enrollment. On update omitted fields keep their value;
 * `employee_id` is create-only and `effective_from` is required on create.
 */
export class SaveEnrollmentDto extends ExpectedVersionDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  employee_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  calendar_id?: number;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DATE_PATTERN)
  effective_from?: string;

  @IsOptional()
  @Transform(toCode)
  @IsString()
  @MaxLength(40)
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  salary_structure_code?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  compensation_version_id?: number | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() || null : value,
  )
  @IsString()
  @MaxLength(20)
  grade_code?: string | null;

  @IsOptional()
  @IsEnum(PayrollPaymentMethodEnum)
  payment_method?: PayrollPaymentMethodEnum;

  @IsOptional()
  @IsInt()
  @Min(1)
  bank_account_id?: number | null;

  @IsOptional()
  @Transform(toNullableText)
  @IsString()
  @MaxLength(60)
  cost_center?: string | null;

  @IsOptional()
  @Transform(toNullableText)
  @IsString()
  @MaxLength(60)
  payroll_group?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => EnrollmentExpenseAllocationDto)
  expense_allocations?: EnrollmentExpenseAllocationDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => EnrollmentDeductionDto)
  deductions?: EnrollmentDeductionDto[];

  @IsOptional()
  @Transform(toNullableText)
  @IsString()
  @MaxLength(4000)
  notes?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => EnrollmentProfileDto)
  profile?: EnrollmentProfileDto;

  /** Replaces the employee's open memberships with this list. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => EnrollmentMembershipDto)
  memberships?: EnrollmentMembershipDto[];
}

export class BulkCreateEnrollmentsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  employee_ids: number[];

  @IsDateString({ strict: true })
  @Matches(DATE_PATTERN)
  effective_from: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  calendar_id?: number;
}

export class ApproveEnrollmentDto {
  @IsOptional()
  @Transform(toNullableText)
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class RejectEnrollmentDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  reason: string;
}

export class EnrollmentListQueryDto {
  @IsOptional()
  @IsEnum(EmployeePayrollEnrollmentStatusEnum)
  status?: EmployeePayrollEnrollmentStatusEnum;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class EnrollmentCandidateQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}
