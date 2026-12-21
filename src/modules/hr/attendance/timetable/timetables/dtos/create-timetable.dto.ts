import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { TimetableStatusEnum } from '../enums/timetable-status.enum';
import { TimetableTypeEnum } from '../enums/timetable-type.enum';

export class CreateTimetableDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branch_id?: number | null;

  @IsString()
  @MaxLength(150)
  name: string;

  @IsString()
  @MaxLength(50)
  code: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsEnum(TimetableTypeEnum)
  timetable_type: TimetableTypeEnum;

  @IsString()
  @MaxLength(100)
  timezone: string;

  @ApiPropertyOptional({ default: false })
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  is_default?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Leave empty to use the attendance policy.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  late_after_minutes?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Leave empty to use the attendance policy.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  half_day_after_minutes?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Leave empty to use the attendance policy.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  absent_after_minutes?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Leave empty to use the attendance policy.',
  })
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  allow_early_checkin?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Leave empty to use the attendance policy.',
  })
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  allow_late_checkout?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Leave empty to use the attendance policy.',
  })
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  auto_absent_if_no_checkin?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Leave empty to use the attendance policy.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  max_overtime_minutes?: number | null;

  @ApiPropertyOptional({ enum: TimetableStatusEnum })
  @IsEnum(TimetableStatusEnum)
  @IsOptional()
  status?: TimetableStatusEnum;
}
