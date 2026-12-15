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
} from 'class-validator';

export const earningSources = [
  'SALARY',
  'CONTRACT',
  'PROMOTION',
  'DEMOTION',
  'TRANSFER',
  'SALARY_STRUCTURE',
  'ALLOWANCE',
  'ACTING',
  'ATTENDANCE',
  'SHIFT',
  'OVERTIME',
  'LEAVE',
  'OFFICIAL_DUTY',
  'BONUS',
  'COMMISSION',
  'REWARD',
  'PERFORMANCE',
  'EMPLOYMENT_DATES',
  'PAYROLL',
  'OTHER_ENTITLEMENT',
] as const;

export class PayrollArrearsQueryDto {
  @IsOptional()
  @Matches(/^\d{1,9}$/)
  employee_id?: string;

  @IsOptional()
  @Matches(/^\d{1,9}$/)
  original_period_id?: string;

  @IsOptional()
  @Matches(/^\d{1,9}$/)
  settlement_period_id?: string;

  @IsOptional()
  @IsIn(earningSources)
  source_module?: string;

  @IsOptional()
  @Matches(/^\d{1,9}$/)
  branch_id?: string;

  @IsOptional()
  @Matches(/^\d{1,9}$/)
  department_id?: string;

  @IsOptional()
  @IsIn(['DRAFT', 'SUBMITTED', 'APPROVED', 'CANCELLED', 'REJECTED'])
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class CreatePayrollArrearsDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @IsInt()
  @Min(1)
  source_period_id: number;

  @IsInt()
  @Min(1)
  start_period_id: number;

  @IsIn(earningSources)
  source_module: (typeof earningSources)[number];

  @Matches(/\S/)
  @MaxLength(100)
  source_reference: string;

  @Matches(/^[A-Z][A-Z0-9_]{0,79}$/)
  earning_code: string;

  @Matches(/^[A-Z][A-Z0-9_]{0,79}$/)
  component_code: string;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  corrected: string;

  @IsOptional()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  installment?: string;

  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;

  @IsInt()
  @Min(1)
  evidence_id: number;
}

export class GenerateSalaryArrearsDto {
  @IsInt()
  @Min(1)
  compensation_id: number;

  @IsInt()
  @Min(1)
  start_period_id: number;

  @Matches(/^[A-Z][A-Z0-9_]{0,79}$/)
  component_code: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  recovery_category_id?: number;
}

export class PayrollArrearsDecisionDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @IsIn(['SUBMIT', 'APPROVE', 'REJECT', 'CANCEL'])
  action: 'SUBMIT' | 'APPROVE' | 'REJECT' | 'CANCEL';

  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;
}

export class PayrollArrearsPolicyDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsBoolean()
  automatic_salary: boolean;

  @IsOptional()
  @IsBoolean()
  automatic_recovery?: boolean;

  @Matches(/\S/)
  @MaxLength(300)
  treatment_reference: string;
}
