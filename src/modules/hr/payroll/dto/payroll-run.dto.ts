import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PAYROLL_RUN_STAGES, type PayrollRunStage } from '../payroll.enums';

export class PayrollPeriodInputDto {
  @IsInt()
  @Min(1)
  period_id: number;

  @IsString()
  @Matches(/^[A-Z0-9_][A-Z0-9_.-]{0,79}$/)
  component_code: string;

  @IsString()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount: string;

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
