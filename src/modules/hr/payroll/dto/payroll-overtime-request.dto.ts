import {
  IsDateString,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreatePayrollOvertimeRequestDto {
  @IsOptional()
  @IsIn(['ORDINARY', 'CALL_OUT'])
  pay_kind?: 'ORDINARY' | 'CALL_OUT';

  @IsDateString()
  work_date: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1440)
  requested_minutes: number;

  @IsString()
  @MaxLength(2000)
  reason: string;
}

export class DecidePayrollOvertimeRequestDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  approved_night_minutes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comments?: string;
}
