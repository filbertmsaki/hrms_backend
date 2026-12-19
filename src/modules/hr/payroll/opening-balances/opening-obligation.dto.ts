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

export const obligationKinds = [
  'STATUTORY',
  'HOLD',
  'ARREARS',
  'RECOVERY',
  'GL',
] as const;
export type OpeningObligationKind = (typeof obligationKinds)[number];
const date = /^(?:19|20|21)\d{2}-\d{2}-\d{2}$/;
const reference = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}$/;
const currency = /^[A-Z]{3}$/;
const amount = /^-?\d{1,16}(?:\.\d{1,2})?$/;

export class OpeningObligationLineDto {
  @IsIn(obligationKinds, {
    message:
      'Choose an opening obligation type. Import historical YTD from the Opening balances Excel screen.',
  })
  kind: OpeningObligationKind;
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
  @IsOptional() @Matches(/\S/) @MaxLength(300) authority_reference?: string;
  @IsOptional() @IsIn(['DEBIT', 'CREDIT']) side?: 'DEBIT' | 'CREDIT';
}

export class OpeningObligationControlDto {
  @IsIn(obligationKinds) kind: OpeningObligationKind;
  @Matches(currency) currency: string;
  @IsInt() @Min(1) count: number;
  @Matches(amount) amount: string;
}

export class OpeningObligationBatchDto {
  @Matches(reference) reference: string;
  @Matches(date) @IsDateString({ strict: true }) go_live_on: string;
  @Matches(/\S/) @MaxLength(500) source_evidence: string;
  @ArrayMinSize(1)
  @ArrayMaxSize(25000)
  @ValidateNested({ each: true })
  @Type(() => OpeningObligationLineDto)
  lines: OpeningObligationLineDto[];
  @ArrayMinSize(1)
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => OpeningObligationControlDto)
  controls: OpeningObligationControlDto[];
}

export class OpeningObligationDecisionDto {
  @IsIn(['POST', 'REJECT']) decision: 'POST' | 'REJECT';
  @Matches(/\S/) @MaxLength(500) evidence: string;
}

export class OpeningObligationRemittanceDto {
  @Matches(reference) reference: string;
  @Matches(date) @IsDateString({ strict: true }) paid_on: string;
  @Matches(/\S/) @MaxLength(500) evidence: string;
  @Matches(amount) amount: string;
  @IsInt() @Min(1) bank_account_id: number;
  @IsOptional() @IsInt() @Min(1) reverses_id?: number;
}
