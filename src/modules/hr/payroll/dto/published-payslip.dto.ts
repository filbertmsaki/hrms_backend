import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  PublishedPayslipLineCategory,
  PublishedPayslipPaymentStatus,
} from '../entities/published-payslip.entity';

const PERIOD_PATTERN = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const NONNEGATIVE_MONEY_PATTERN = /^\d{1,16}(\.\d{1,2})?$/;
const MONEY_PATTERN = /^-?\d{1,16}(\.\d{1,2})?$/;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

export class PublishedPayslipLineDto {
  @IsIn(Object.values(PublishedPayslipLineCategory))
  category: PublishedPayslipLineCategory;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  code: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  label: string;

  @IsString()
  @Matches(MONEY_PATTERN)
  amount: string;
}

class PayslipPaymentDetailsDto {
  @IsIn(Object.values(PublishedPayslipPaymentStatus))
  payment_status: PublishedPayslipPaymentStatus;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DAY_PATTERN)
  payment_date?: string | null;
}

export class PublishPayslipDto extends PayslipPaymentDetailsDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  reference: string;

  @IsString()
  @Matches(PERIOD_PATTERN)
  period: string;

  @Transform(upper)
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  currency: string;

  @IsString()
  @Matches(NONNEGATIVE_MONEY_PATTERN)
  basic_salary: string;

  @IsString()
  @Matches(NONNEGATIVE_MONEY_PATTERN)
  gross_salary: string;

  @IsString()
  @Matches(NONNEGATIVE_MONEY_PATTERN)
  net_salary: string;

  @IsString()
  @Matches(NONNEGATIVE_MONEY_PATTERN)
  total_deductions: string;

  @IsString()
  @Matches(NONNEGATIVE_MONEY_PATTERN)
  employer_contributions: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(120)
  @ValidateNested({ each: true })
  @Type(() => PublishedPayslipLineDto)
  lines: PublishedPayslipLineDto[];

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  approval_reference: string;

  @Equals(true)
  confirmed_approved: true;
}

export class UpdatePayslipPaymentDto extends PayslipPaymentDetailsDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  payment_reference: string;
}

export class PayslipQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(9999)
  year?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month?: number;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DAY_PATTERN)
  from?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DAY_PATTERN)
  to?: string;

  @IsOptional()
  @IsIn(Object.values(PublishedPayslipPaymentStatus))
  payment_status?: PublishedPayslipPaymentStatus;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
