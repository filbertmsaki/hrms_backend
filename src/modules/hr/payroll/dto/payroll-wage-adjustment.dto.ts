import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

export class RequestPayrollWageAdjustmentDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  policy_id?: number;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  review_on?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  release_due_on?: string;

  @IsOptional()
  @IsBoolean()
  protect_arrears?: boolean;

  @IsOptional()
  @IsBoolean()
  direct_release?: boolean;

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

export class WageHoldPolicyDto {
  @IsIn(['TZ_MAINLAND', 'TZ_ZANZIBAR'])
  jurisdiction: string;

  @Matches(/^[A-Z][A-Z0-9_]{0,39}$/)
  code: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  effective_from: string;

  @Matches(/^\d{1,3}(?:\.\d{1,2})?$/)
  max_percent: string;

  @IsInt()
  @Min(0)
  max_days: number;

  @IsBoolean()
  evidence_required: boolean;

  @IsBoolean()
  allow_arrears: boolean;

  @IsString()
  @MaxLength(300)
  authority_reference: string;
}

export class WageHoldNoticeDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  delivered_on: string;

  @IsString()
  @MaxLength(300)
  reference: string;
}

export class DirectWageReleaseReceiptDto {
  @IsOptional()
  @IsBoolean()
  failed?: boolean;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  paid_on: string;

  @Matches(/^\d{1,16}(?:\.\d{1,2})?$/)
  amount: string;

  @IsString()
  @MaxLength(120)
  reference: string;

  @IsString()
  @MaxLength(300)
  evidence: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  reverses_id?: number;
}

export class DecidePayrollWageAdjustmentDto {
  @IsIn(['APPROVED', 'CANCELLED'])
  decision: 'APPROVED' | 'CANCELLED';

  @IsString()
  @MaxLength(1000)
  reason: string;
}
