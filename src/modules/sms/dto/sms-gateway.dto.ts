import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

class SmsTariffDto {
  @Matches(/^[A-Z]{3}$/) currency: string;
  @Matches(/^\d{1,8}(\.\d{1,6})?$/) per_segment: string;
}

export class UpdateSmsGatewayDto {
  @IsBoolean() enabled: boolean;
  @IsString() @IsNotEmpty() @MaxLength(2048) endpoint: string;
  @IsString() @IsNotEmpty() @MaxLength(160) username: string;
  @IsString() @IsNotEmpty() @MaxLength(80) shortcode: string;
  @IsString() @MaxLength(80) channel: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(2048) password?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => SmsTariffDto)
  tariff?: SmsTariffDto | null;
}
