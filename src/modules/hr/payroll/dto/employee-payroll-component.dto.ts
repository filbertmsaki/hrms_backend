import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { EmployeePayrollComponentSection } from '../entities/employee-payroll-component.entity';
import { PayrollRunVersionDto } from './payroll-run.dto';
import type { BenefitValuationEvidence } from '../benefit-valuation';

export class EmployeePayrollComponentDto {
  @IsString()
  @MaxLength(40)
  component_code: string;

  @IsIn(['EARNING', 'DEDUCTION', 'BENEFIT', 'EXTERNAL_LOAN'])
  section: EmployeePayrollComponentSection;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_to?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount?: string;

  @IsOptional()
  @IsObject()
  valuation_evidence?: BenefitValuationEvidence;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,4}(\.\d{1,4})?$/)
  rate?: string;

  @IsOptional()
  @IsBoolean()
  stopped?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  previous_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  provider?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  reference?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  document_id?: number;

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  reason: string;
}

export class DecidePayrollComponentDto extends PayrollRunVersionDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}
