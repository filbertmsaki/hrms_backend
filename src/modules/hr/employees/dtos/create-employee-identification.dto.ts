import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsObject,
  IsNotEmpty,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Base64FileDto } from '../../../files/dtos/base64-file.dto';
import { IdentificationTypeEnum } from '../enums/identification-type.enum';

export class CreateEmployeeIdentificationDto {
  @ApiPropertyOptional({
    enum: IdentificationTypeEnum,
    default: IdentificationTypeEnum.NATIONAL_ID,
  })
  @IsEnum(IdentificationTypeEnum)
  identification_type: IdentificationTypeEnum;

  @IsString()
  @IsNotEmpty()
  identification_number: string;

  @IsString()
  @IsOptional()
  issued_country?: string;

  @IsDateString()
  @IsOptional()
  expiry_date?: string;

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
    description: 'PDF copy of this identification',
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
