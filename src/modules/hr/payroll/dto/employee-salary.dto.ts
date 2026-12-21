import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  Matches,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsNumber,
  IsNumberString,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class PayrollProfileQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  employee_id?: number;
}

export class UpsertEmployeePayrollProfileDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  expected_version?: number;

  @Type(() => Number)
  @IsNumber()
  employee_id: number;

  @IsOptional()
  @IsString()
  payment_method?: string;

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

export class SalaryGradeOptionsDto {
  @IsString()
  @MaxLength(100)
  salary_structure_code: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  position_id?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  employment_grade_id?: number;
}

export class SalaryProposalDto extends SalaryGradeOptionsDto {
  @IsNumberString()
  base_salary: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  salary_step_number?: number | null;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SalaryComponentOverrideDto)
  component_overrides?: SalaryComponentOverrideDto[];
}

/** Initial salary set-up for an employee who has no active compensation. */
export class AssignEmployeeSalaryDto extends SalaryProposalDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  assigned_approver_company_user_id?: number;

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

export class RejectStartingSalaryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason: string;
}

export class EmployeeSalaryPreviewQueryDto {
  @IsOptional()
  @IsDateString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  as_of?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  history_page?: number;
}
