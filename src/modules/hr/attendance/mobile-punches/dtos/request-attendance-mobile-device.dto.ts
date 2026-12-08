import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class RequestAttendanceMobileDeviceDto {
  @ApiProperty()
  @IsString()
  @MinLength(8)
  @MaxLength(255)
  deviceIdentifier: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  deviceInfo?: Record<string, unknown>;
}
