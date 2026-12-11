import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

export class RequestPayrollWageAdjustmentDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  source_hold_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  evidence_id?: number;

  @IsIn(['AMOUNT', 'PERCENTAGE'])
  mode: 'AMOUNT' | 'PERCENTAGE';

  @Matches(/^\d{1,16}(?:\.\d{1,2})?$/)
  value: string;

  @Matches(/^[A-Z]{3}$/)
  currency: string;

  @IsString()
  @MaxLength(120)
  reference: string;

  @IsString()
  @MaxLength(1000)
  reason: string;

  @IsString()
  @MaxLength(300)
  authority_reference: string;
}

export class DecidePayrollWageAdjustmentDto {
  @IsIn(['APPROVED', 'CANCELLED'])
  decision: 'APPROVED' | 'CANCELLED';

  @IsString()
  @MaxLength(1000)
  reason: string;
}
