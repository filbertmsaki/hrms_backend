import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class MovementCaseTermsDto {
  @IsOptional()
  @IsIn([
    'POSITION',
    'GRADE',
    'RESTRUCTURING',
    'PERFORMANCE',
    'DISCIPLINARY',
    'VOLUNTARY',
    'RESPONSIBILITY_CHANGE',
  ])
  demotion_category?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  temporary_end_date?: string;

  @IsOptional()
  @IsBoolean()
  require_pre_effective_acknowledgement?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  legal_basis?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  consultation_reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  agreement_reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  related_case_reference?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  performance_evaluation_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  duties_summary?: string;
}

export class MovementCaseDecisionDto {
  @IsIn([
    'LEGAL_APPROVED',
    'APPEAL_OPENED',
    'APPEAL_UPHELD',
    'APPEAL_DISMISSED',
  ])
  action:
    | 'LEGAL_APPROVED'
    | 'APPEAL_OPENED'
    | 'APPEAL_UPHELD'
    | 'APPEAL_DISMISSED';

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  evidence_reference: string;
}

export class CreateMovementReturnDto {
  @IsDateString({ strict: true })
  effective_date: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;

  @ValidateNested()
  @Type(() => MovementCaseTermsDto)
  @IsOptional()
  case_terms?: MovementCaseTermsDto;
}

export class SubmitMovementAppealDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}
