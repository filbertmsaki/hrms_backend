import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  EmployeeTaxCategory,
  EmployeeTaxResidency,
} from '../../employees/entities/employee-tax-details.entity';
import {
  PAYE_EARNING_SOURCES,
  type PayeEarningSource,
} from '../entities/statutory.entities';
import { PAYROLL_JURISDICTIONS } from '../payroll.enums';

const amount = /^\d{1,16}(\.\d{1,2})?$/;
const signedAmount = /^-?\d{1,16}(\.\d{1,2})?$/;

export const PAYE_BASE_ADJUSTMENT_KINDS = [
  'BASIC_PAY',
  'TAXABLE_EARNING',
  'TAXABLE_BENEFIT',
  'PRE_TAX_DEDUCTION',
  'ARREARS',
  'SEPARATELY_ASSESSED_EARNING',
] as const;

export class HistoricalPayeAdjustmentDto {
  @IsIn(PAYE_BASE_ADJUSTMENT_KINDS)
  kind: (typeof PAYE_BASE_ADJUSTMENT_KINDS)[number];

  @Matches(signedAmount)
  amount: string;

  @Matches(/\S/)
  @MaxLength(300)
  evidence_reference: string;

  @ValidateIf(
    (row: HistoricalPayeAdjustmentDto) =>
      row.kind === 'ARREARS' || row.arrears_id !== undefined,
  )
  @IsInt()
  @Min(1)
  arrears_id?: number;

  @ValidateIf(
    (row: HistoricalPayeAdjustmentDto) =>
      row.kind === 'SEPARATELY_ASSESSED_EARNING' || row.earning_source != null,
  )
  @IsIn(PAYE_EARNING_SOURCES)
  earning_source?: PayeEarningSource;

  @IsOptional()
  @Matches(/^[A-Z][A-Z0-9_]{0,79}$/)
  component_code?: string;
}

export class HistoricalPayeSourceDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @IsInt()
  @Min(1)
  original_period_id: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => HistoricalPayeAdjustmentDto)
  adjustments?: HistoricalPayeAdjustmentDto[];
}

class StatutoryCorrectionDetailsDto extends HistoricalPayeSourceDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  earning_source_correction_id?: number;

  @Matches(/\S/)
  @MaxLength(100)
  reference: string;

  @Matches(/\S/)
  @MaxLength(300)
  authority_reference: string;

  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;
}

export class CreatePayrollStatutoryCorrectionDto extends StatutoryCorrectionDetailsDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  settlement_id?: number;

  @IsOptional()
  @IsBoolean()
  use_actual_payment_rules?: boolean;

  @Matches(/^[A-Z][A-Z0-9_]{0,79}$/)
  scheme_code: string;

  @Matches(amount)
  corrected_employee: string;

  @Matches(amount)
  corrected_employer: string;
}

export class SubmitHistoricalPayeDto extends StatutoryCorrectionDetailsDto {
  @Matches(/^[a-f0-9]{64}$/)
  calculation_fingerprint: string;
}

export class CreatePayeReliefDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @Matches(/^[A-Z][A-Z0-9_-]{0,39}$/)
  relief_code: string;

  @IsIn(PAYROLL_JURISDICTIONS)
  jurisdiction: string;

  @IsIn(Object.values(EmployeeTaxResidency))
  tax_residency: EmployeeTaxResidency;

  @IsIn(Object.values(EmployeeTaxCategory))
  employment_tax_category: EmployeeTaxCategory;

  @Matches(/^[A-Z]{3}$/)
  currency: string;

  @Matches(amount)
  amount: string;

  @Matches(amount)
  maximum_per_payment: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_to: string;

  @Matches(/\S/)
  @MaxLength(300)
  authority_reference: string;

  @Matches(/\S/)
  @MaxLength(300)
  evidence_reference: string;
}

export class CreatePayeTransferReviewDto extends HistoricalPayeSourceDto {
  @IsOptional()
  @Matches(/^[A-Z0-9_.-]{1,80}$/)
  scheme_code?: string;

  @IsIn(['KEEP_SEPARATE', 'CARRY_FORWARD'])
  method: 'KEEP_SEPARATE' | 'CARRY_FORWARD';

  @Matches(/\S/)
  @MaxLength(300)
  authority_reference: string;
}

export class DecidePayeInputDto {
  @IsIn(['APPROVE', 'REJECT'])
  action: 'APPROVE' | 'REJECT';

  @Matches(/\S/)
  @MaxLength(300)
  reason: string;
}

export class DecidePayrollStatutoryCorrectionDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @IsIn(['APPROVE', 'REJECT', 'FILE', 'RECONCILE'])
  action: 'APPROVE' | 'REJECT' | 'FILE' | 'RECONCILE';

  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;

  @ValidateIf(
    (dto: DecidePayrollStatutoryCorrectionDto) =>
      dto.action === 'FILE' || dto.action === 'RECONCILE',
  )
  @Matches(/\S/)
  @MaxLength(300)
  evidence_reference?: string;

  @ValidateIf(
    (dto: DecidePayrollStatutoryCorrectionDto) =>
      dto.action === 'FILE' || dto.action === 'RECONCILE',
  )
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;

  @ValidateIf(
    (dto: DecidePayrollStatutoryCorrectionDto) => dto.action === 'RECONCILE',
  )
  @Matches(signedAmount)
  employee_difference?: string;

  @ValidateIf(
    (dto: DecidePayrollStatutoryCorrectionDto) => dto.action === 'RECONCILE',
  )
  @Matches(signedAmount)
  employer_difference?: string;
}

export class PayrollStatutoryCorrectionQueryDto {
  @IsOptional()
  @Matches(/^\d{1,9}$/)
  original_period_id?: string;
}
