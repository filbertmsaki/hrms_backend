import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

const amount = /^\d{1,16}(\.\d{1,2})?$/;
const signedAmount = /^-?\d{1,16}(\.\d{1,2})?$/;

export class CreatePayrollStatutoryCorrectionDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @IsInt()
  @Min(1)
  original_period_id: number;

  @Matches(/^[A-Z][A-Z0-9_]{0,79}$/)
  scheme_code: string;

  @Matches(amount)
  corrected_employee: string;

  @Matches(amount)
  corrected_employer: string;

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
