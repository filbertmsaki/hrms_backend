import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SaturdayRotationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  department_id?: number;

  @IsOptional()
  @IsIn(['COMPANY', 'BRANCH', 'DEPARTMENT', 'GROUP'])
  scope_type?: 'COMPANY' | 'BRANCH' | 'DEPARTMENT' | 'GROUP';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  scope_id?: number;

  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(500)
  minimum_staff: number;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekdays?: number[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  rest_days_per_employee?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(4)
  week_interval?: number;
}

export class SaturdayRotationRowDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string;
}

export class PublishSaturdayRotationDto extends SaturdayRotationQueryDto {
  @IsArray()
  @ArrayMaxSize(6000)
  @ValidateNested({ each: true })
  @Type(() => SaturdayRotationRowDto)
  assignments: SaturdayRotationRowDto[];
}

export class AttendanceScheduleChangeDto {
  @IsIn(['SHIFT_CHANGE', 'SATURDAY_SWAP'])
  request_type: 'SHIFT_CHANGE' | 'SATURDAY_SWAP';

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  schedule_date: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  replacement_date?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  shift_id?: number;

  @IsString()
  @MaxLength(1000)
  reason: string;
}

export class ReviewAttendanceScheduleChangeDto {
  @IsIn(['APPROVED', 'REJECTED'])
  status: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
