import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Matches,
  Min,
} from 'class-validator';
import { OfficialDutyType } from '../../../official-duty/entities/official-duty-assignment.entity';

export class CreateAttendanceBusinessTripDto {
  @IsOptional()
  @IsEnum(OfficialDutyType)
  activity_type?: OfficialDutyType;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  location?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  organizer?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  field_start_at?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  field_end_at?: string;
  @ApiProperty({ example: 123 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  employee_id: number;

  @ApiProperty({ example: '2026-06-15' })
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  start_date: string;

  @ApiProperty({ example: '2026-06-17' })
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  end_date: string;

  @ApiPropertyOptional({ example: 'Client visit in Arusha' })
  @IsString()
  @MaxLength(3000)
  @IsOptional()
  reason?: string;

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  @IsOptional()
  submit?: boolean = true;

  @ApiPropertyOptional()
  @IsOptional()
  metadata?: Record<string, unknown>;
}
