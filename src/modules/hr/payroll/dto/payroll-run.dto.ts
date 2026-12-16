import {
  IsIn,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PAYROLL_RUN_STAGES, type PayrollRunStage } from '../payroll.enums';
import {
  payrollMovementTypes,
  type PayrollMovementType,
} from '../entities/payroll-run.entity';

export class PayrollMovementDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  employee_id?: number;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(60)
  payroll_number?: string;

  @IsOptional()
  @IsBoolean()
  remove?: boolean;

  @IsOptional()
  @Matches(/^[A-Z0-9_][A-Z0-9_.-]{0,39}$/)
  component_code?: string;

  @IsOptional()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  acting_position_salary?: string;

  @IsIn(payrollMovementTypes)
  movement_type: PayrollMovementType;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string;

  @Matches(/\S/)
  @MaxLength(300)
  reason: string;

  @Matches(/\S/)
  @MaxLength(100)
  reference: string;
}

export class PayrollStatementDto {
  @Matches(/\S/)
  @MaxLength(100)
  source: string;

  @Matches(/\S/)
  @MaxLength(200)
  file_name: string;

  @IsString()
  @MaxLength(2_000_000)
  csv: string;
}

export class PayrollSettlementDto {
  @Matches(/^(salary:\d+|statutory:[A-Z0-9_.-]{1,40}:\d+)$/i)
  target: string;

  @Matches(/^[A-Z]{3}$/)
  currency: string;

  @IsIn(['SETTLEMENT', 'FAILED', 'REVERSAL'])
  kind: 'SETTLEMENT' | 'FAILED' | 'REVERSAL';

  @IsOptional()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(200)
  reference?: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(300)
  evidence?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  statement_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  line_number?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  reverses_id?: number;
}

export class PayrollPeriodInputDto {
  @IsInt()
  @Min(1)
  period_id: number;

  @IsString()
  @Matches(/^[A-Z0-9_][A-Z0-9_.-]{0,79}$/)
  component_code: string;

  /** Required unless the component is paid per day. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,3}(\.\d{1,2})?$/)
  days?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  daily_rate?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  source_period_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string;
}

export class PayrollRunVersionDto {
  @IsInt()
  @Min(0)
  expected_version: number;
}

export class CancelPayrollCalculationDto extends PayrollRunVersionDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(2000)
  reason: string;
}

export class PayrollWorkflowOverrideDto extends PayrollRunVersionDto {
  @IsString()
  @Matches(/\S/, { message: 'Enter a reason for the override.' })
  @MaxLength(2000)
  reason: string;
}

export class PayrollRunOverrideDto extends PayrollWorkflowOverrideDto {
  @IsIn(PAYROLL_RUN_STAGES)
  stage: PayrollRunStage;
}
