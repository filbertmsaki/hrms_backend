import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class LedgerPeriodDto {
  @Matches(/^\d{4}-\d{2}-01$/)
  @IsDateString({ strict: true })
  month_start: string;
}

export class LedgerEvidenceDto {
  @Matches(/\S/)
  @MaxLength(300)
  evidence: string;
}

export class LedgerLineDto {
  @IsInt()
  @Min(1)
  account_id: number;

  @Matches(/^\d{1,16}(?:\.\d{1,2})?$/)
  debit: string;

  @Matches(/^\d{1,16}(?:\.\d{1,2})?$/)
  credit: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(120)
  cost_centre?: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(200)
  memo?: string;
}

export class LedgerDraftDto extends LedgerEvidenceDto {
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/)
  reference: string;

  @IsIn(['ADJUSTMENT', 'OPENING', 'SOURCE', 'REVERSAL'])
  kind: 'ADJUSTMENT' | 'OPENING' | 'SOURCE' | 'REVERSAL';

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  posting_on: string;

  @Matches(/^[A-Z]{3}$/)
  currency: string;

  @Matches(/\S/)
  @MaxLength(300)
  description: string;

  @IsOptional()
  @Matches(/^[A-Z][A-Z_]{0,39}$/)
  linked_kind?: string;

  @IsOptional()
  @Matches(/^[A-Za-z0-9_.-]{1,120}$/)
  linked_key?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  reverses_id?: number;

  @IsOptional()
  @ArrayMinSize(2)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => LedgerLineDto)
  lines?: LedgerLineDto[];
}

export class LedgerDecisionDto extends LedgerEvidenceDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @IsIn(['POST', 'REJECT'])
  action: 'POST' | 'REJECT';
}

export class LedgerErpDestinationDto {
  @Matches(/^[A-Z][A-Z0-9_]{0,39}$/)
  code: string;

  @Matches(/\S/)
  @MaxLength(120)
  label: string;

  @IsObject()
  account_map: Record<string, string>;

  @IsObject()
  cost_centre_map: Record<string, string>;
}

export class LedgerErpQueueDto {
  @IsInt()
  @Min(1)
  journal_id: number;

  @IsInt()
  @Min(1)
  destination_id: number;
}

export class LedgerErpOutcomeDto extends LedgerEvidenceDto {
  @IsIn(['FAILED', 'ACKNOWLEDGED'])
  status: 'FAILED' | 'ACKNOWLEDGED';

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(150)
  external_reference?: string;
}
