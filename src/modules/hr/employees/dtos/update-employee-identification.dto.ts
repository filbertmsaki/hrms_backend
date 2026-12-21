import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Base64FileDto } from '../../../files/dtos/base64-file.dto';
import { IdentificationTypeEnum } from '../enums/identification-type.enum';

export class UpdateEmployeeIdentificationDto {
  @ApiPropertyOptional({ enum: IdentificationTypeEnum })
  @IsEnum(IdentificationTypeEnum)
  @IsOptional()
  identification_type?: IdentificationTypeEnum;

  @IsString()
  @IsOptional()
  identification_number?: string;

  @IsString()
  @IsOptional()
  issued_country?: string;

  @IsDateString()
  @IsOptional()
  expiry_date?: string | null;

  @IsDateString()
  @IsOptional()
  issue_date?: string;

  @IsString()
  @IsOptional()
  issuing_authority?: string;

  @IsString()
  @IsOptional()
  document_url?: string;

  @ApiPropertyOptional({
    type: Base64FileDto,
    description: 'Replacement PDF copy of this identification',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => Base64FileDto)
  file?: Base64FileDto;

  @ApiPropertyOptional({ default: false })
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  is_primary?: boolean;
}

export class VerifyEmployeeTaxIdentificationDto {
  @IsDateString()
  expected_updated_at: string;
}
