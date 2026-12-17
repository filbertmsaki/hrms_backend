import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const paymentFileFields = [
  'LINE_REFERENCE',
  'DEBIT_ACCOUNT',
  'BENEFICIARY_ACCOUNT',
  'BENEFICIARY_NAME',
  'BANK_CODE',
  'BRANCH_CODE',
  'AMOUNT',
  'CURRENCY',
  'VALUE_DATE',
  'PAYROLL_NUMBER',
  'BATCH_REFERENCE',
] as const;
export type PaymentFileField = (typeof paymentFileFields)[number];

export class PaymentFileColumnDto {
  @IsIn(paymentFileFields)
  field: PaymentFileField;

  @Matches(/^[A-Za-z0-9_ .-]{1,80}$/)
  label: string;
}

export class FundingAccountDto {
  @Matches(/\S/)
  @MaxLength(120)
  label: string;

  @Matches(/^[A-Za-z0-9][A-Za-z0-9.-]{0,29}$/)
  bank_code: string;

  @Matches(/^[A-Z]{3}$/)
  currency: string;

  @Matches(/^[A-Za-z0-9][A-Za-z0-9 -]{1,49}$/)
  account: string;

  @Matches(/\S/)
  @MaxLength(120)
  statement_source: string;

  @IsInt()
  @Min(1)
  gl_account_id: number;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  max_batch_amount: string;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  max_line_amount: string;

  @IsIn([',', ';', '\t'])
  delimiter: ',' | ';' | '\t';

  @IsBoolean()
  include_header: boolean;

  @ArrayMinSize(4)
  @ArrayMaxSize(paymentFileFields.length)
  @ArrayUnique((item: PaymentFileColumnDto) => item.field)
  @ValidateNested({ each: true })
  @Type(() => PaymentFileColumnDto)
  columns: PaymentFileColumnDto[];
}

export class PaymentEvidenceDto {
  @Matches(/\S/)
  @MaxLength(300)
  evidence: string;
}

export class CreatePaymentBatchDto {
  @IsInt()
  @Min(1)
  funding_id: number;

  @Matches(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/)
  reference: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  value_date: string;

  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  employee_ids: number[];
}

export class DecidePaymentBatchDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @IsIn(['APPROVE', 'RELEASE', 'CANCEL'])
  action: 'APPROVE' | 'RELEASE' | 'CANCEL';

  @Matches(/\S/)
  @MaxLength(300)
  evidence: string;
}

export class SubmitPaymentBatchDto extends PaymentEvidenceDto {
  @Matches(/\S/)
  @MaxLength(160)
  bank_reference: string;

  @Matches(/^[a-f0-9]{64}$/)
  file_hash: string;
}

export class PaymentBatchResultDto extends PaymentEvidenceDto {
  @Matches(/^[A-Za-z0-9_-]{1,100}$/)
  line_reference: string;

  @IsIn(['CONFIRMED', 'REJECTED', 'RETURNED'])
  kind: 'CONFIRMED' | 'REJECTED' | 'RETURNED';

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  paid_on: string;

  @Matches(/\S/)
  @MaxLength(160)
  bank_reference: string;

  @IsOptional()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount?: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(160)
  original_reference?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  statement_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  line_number?: number;
}

export class RecordPaymentBatchResultsDto {
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PaymentBatchResultDto)
  results: PaymentBatchResultDto[];
}

export class ImportPaymentBatchResultsDto {
  @Matches(/\S/)
  @MaxLength(150000)
  csv: string;
}
