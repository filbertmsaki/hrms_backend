import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { EmployeePayrollEnrollmentStatusEnum } from '../payroll.enums';
import { ExpectedVersionDto } from './payroll-setup.dto';

/** Statuses Payroll → Activation works with. */
export const ACTIVATION_STATUSES = [
  EmployeePayrollEnrollmentStatusEnum.APPROVED,
  EmployeePayrollEnrollmentStatusEnum.SCHEDULED,
  EmployeePayrollEnrollmentStatusEnum.ACTIVE,
] as const;
export type ActivationStatus = (typeof ACTIVATION_STATUSES)[number];

export class ActivationEnrollmentQueryDto {
  @IsOptional()
  @IsIn(ACTIVATION_STATUSES)
  status?: ActivationStatus;

  /** Filters on the stored validation result; never-validated counts as not ready. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true
      ? true
      : value === 'false' || value === false
        ? false
        : value,
  )
  @IsBoolean()
  ready?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class ValidateAllEnrollmentsDto {
  @IsOptional()
  @IsIn(ACTIVATION_STATUSES)
  status?: ActivationStatus;
}

export class HoldEnrollmentDto {
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  reason: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  review_on?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  expected_release_on?: string;
}

export class EndEnrollmentDto extends ExpectedVersionDto {
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effective_to must be YYYY-MM-DD.',
  })
  effective_to: string;

  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  reason: string;
}

export class ActivationPeriodQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  calendar_id?: number;
}
