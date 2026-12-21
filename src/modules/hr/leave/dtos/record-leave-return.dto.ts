import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class RecordLeaveReturnDto {
  @IsOptional()
  @IsDateString({ strict: true })
  expected_return_date?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  actual_return_date?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  evidence_reference: string;
}

export class ExtendApprovedLeaveDto {
  @IsDateString({ strict: true })
  end_date: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

export class ReassignLeaveApprovalDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  company_user_id: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}
