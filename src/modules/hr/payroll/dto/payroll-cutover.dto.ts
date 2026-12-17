import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const cutoverKinds = [
  'YTD',
  'STATUTORY',
  'HOLD',
  'ARREARS',
  'RECOVERY',
  'GL',
] as const;
export type CutoverKind = (typeof cutoverKinds)[number];
const date = /^(?:19|20|21)\d{2}-\d{2}-\d{2}$/;
const reference = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}$/;
const currency = /^[A-Z]{3}$/;
const amount = /^-?\d{1,16}(?:\.\d{1,2})?$/;

export class CutoverYtdDto {
  @Matches(amount) basic: string;
  @IsOptional() @Matches(amount) taxable?: string;
  @Matches(amount) paye: string;
  @Matches(amount) employee_contributions: string;
  @Matches(amount) employer_contributions: string;
  @Matches(amount) deductions: string;
  @Matches(amount) net: string;
}

export class CutoverLineDto {
  @IsIn(cutoverKinds) kind: CutoverKind;
  @Matches(reference) source_reference: string;
  @Matches(currency) currency: string;
  @Matches(date) @IsDateString({ strict: true }) source_on: string;
  @Matches(amount) amount: string;
  @IsOptional() @IsInt() @Min(1) employee_id?: number;
  @IsOptional() @IsInt() @Min(1) account_id?: number;
  @IsOptional() @IsInt() @Min(1) start_period_id?: number;
  @IsOptional() @IsInt() @Min(1) category_id?: number;
  @IsOptional() @IsInt() @Min(1) evidence_id?: number;
  @IsOptional() @IsInt() @Min(1) consent_id?: number;
  @IsOptional() @Matches(amount) installment?: string;
  @IsOptional() @Matches(/^[A-Z0-9_]{1,80}$/) component_code?: string;
  @IsOptional() @Matches(/^[A-Z0-9_]{1,80}$/) earning_code?: string;
  @IsOptional() @Matches(/^[A-Z0-9_]{1,30}$/) scheme_code?: string;
  @IsOptional() @Matches(date) @IsDateString({ strict: true }) due_on?: string;
  @IsOptional()
  @Matches(date)
  @IsDateString({ strict: true })
  coverage_from?: string;
  @IsOptional() @Matches(/\S/) @MaxLength(300) authority_reference?: string;
  @IsOptional() @IsIn(['DEBIT', 'CREDIT']) side?: 'DEBIT' | 'CREDIT';
  @IsOptional()
  @ValidateNested()
  @Type(() => CutoverYtdDto)
  ytd?: CutoverYtdDto;
}

export class CutoverControlDto {
  @IsIn(cutoverKinds) kind: CutoverKind;
  @Matches(currency) currency: string;
  @IsInt() @Min(1) count: number;
  @Matches(amount) amount: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => CutoverYtdDto)
  ytd?: CutoverYtdDto;
}

export class CutoverBatchDto {
  @Matches(reference) reference: string;
  @Matches(date) @IsDateString({ strict: true }) cutover_on: string;
  @Matches(/\S/) @MaxLength(500) source_evidence: string;
  @ArrayMinSize(1)
  @ArrayMaxSize(25000)
  @ValidateNested({ each: true })
  @Type(() => CutoverLineDto)
  lines: CutoverLineDto[];
  @ArrayMinSize(1)
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => CutoverControlDto)
  controls: CutoverControlDto[];
}

export class CutoverDecisionDto {
  @IsIn(['POST', 'REJECT']) decision: 'POST' | 'REJECT';
  @Matches(/\S/) @MaxLength(500) evidence: string;
}

export class CutoverRemittanceDto {
  @Matches(reference) reference: string;
  @Matches(date) @IsDateString({ strict: true }) paid_on: string;
  @Matches(/\S/) @MaxLength(500) evidence: string;
  @Matches(amount) amount: string;
  @IsInt() @Min(1) bank_account_id: number;
  @IsOptional() @IsInt() @Min(1) reverses_id?: number;
}
