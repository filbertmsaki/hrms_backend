import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Base64FileDto } from '../../../files/dtos/base64-file.dto';
import { LeaveDurationTypeEnum } from '../enums/leave-duration-type.enum';
import { LeaveHalfDaySessionEnum } from '../enums/leave-half-day-session.enum';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Leave fields HR can set or correct. All optional when correcting. */
export class HrLeaveFieldsDto {
  @ApiPropertyOptional()
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  leave_type_id?: number;

  @ApiPropertyOptional({ enum: LeaveDurationTypeEnum })
  @IsEnum(LeaveDurationTypeEnum)
  @IsOptional()
  duration_type?: LeaveDurationTypeEnum;

  @ApiPropertyOptional({ description: 'Past, current or future date.' })
  @IsDateString()
  @IsOptional()
  start_date?: string;

  @ApiPropertyOptional()
  @IsDateString()
  @IsOptional()
  end_date?: string;

  @ApiPropertyOptional({ enum: LeaveHalfDaySessionEnum })
  @IsEnum(LeaveHalfDaySessionEnum)
  @IsOptional()
  half_day_session?: LeaveHalfDaySessionEnum;

  @ApiPropertyOptional({ example: '09:00' })
  @Matches(TIME_PATTERN)
  @IsOptional()
  start_time?: string;

  @ApiPropertyOptional({ example: '12:00' })
  @Matches(TIME_PATTERN)
  @IsOptional()
  end_time?: string;

  @ApiPropertyOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @IsOptional()
  reason?: string;

  @ApiPropertyOptional({
    description: 'Life event the leave relates to, e.g. date of birth.',
  })
  @IsDateString()
  @IsOptional()
  event_date?: string;
}

/** What HR confirms after reading the preview warnings. */
export class HrLeaveConfirmationDto extends HrLeaveFieldsDto {
  @ApiPropertyOptional({
    description:
      'Required (at least 5 characters) when the leave takes a balance below zero.',
  })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  balance_override_reason?: string;

  @ApiPropertyOptional({
    description: 'Required when some of the dates already have clock-ins.',
  })
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  confirm_clock_in_conflicts?: boolean;

  @ApiPropertyOptional({
    description:
      'Days shown in the preview HR confirmed. If the server now counts a different number, nothing is saved and HR must preview again.',
  })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @IsOptional()
  expected_total_days?: number;

  @ApiPropertyOptional({
    description:
      'Required (at least 5 characters) when HR records or activates their own leave. Edits and cancellations use their own reason instead.',
  })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  own_leave_reason?: string;
}

export class PreviewHrLeaveRecordDto extends HrLeaveFieldsDto {
  @ApiPropertyOptional({
    description:
      'Existing request being activated, taken over or edited. Omit for new leave.',
  })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  leave_request_id?: number;

  @ApiPropertyOptional({ description: 'Required for new leave.' })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  employee_id?: number;
}

/**
 * New leave. leave_type_id, start_date, end_date and reason are required;
 * the service checks them (the shared field DTO keeps them optional for
 * corrections).
 */
export class CreateHrLeaveRecordDto extends HrLeaveConfirmationDto {
  @Type(() => Number)
  @IsInt()
  employee_id: number;

  @ApiProperty({ enum: ['draft', 'active'] })
  @IsIn(['draft', 'active'])
  status: 'draft' | 'active';

  @ApiPropertyOptional({ type: Base64FileDto })
  @Type(() => Base64FileDto)
  @ValidateNested()
  @IsOptional()
  attachment?: Base64FileDto;
}

/** Activate an HR draft, or complete and activate a pending request. */
export class ActivateHrLeaveRecordDto extends HrLeaveConfirmationDto {
  @ApiPropertyOptional({ type: Base64FileDto })
  @Type(() => Base64FileDto)
  @ValidateNested()
  @IsOptional()
  attachment?: Base64FileDto;
}

export class UpdateHrLeaveRecordDto extends HrLeaveConfirmationDto {
  @ApiProperty({ description: 'Why the active leave is being changed.' })
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  change_reason: string;
}

export class UpdateHrLeaveRecordSettingsDto {
  @ApiProperty({
    description: 'HR may record their own leave without approval.',
  })
  @IsBoolean()
  allow_own_leave: boolean;
}

export class CancelHrLeaveRecordDto {
  @ApiProperty()
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  reason: string;
}
