import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CompanySignInBrandingDto {
  @IsString()
  @MaxLength(40)
  @MinLength(1)
  version: string;

  @IsBoolean()
  enabled: boolean;

  @Transform(trim)
  @IsString()
  @MaxLength(420_000)
  logo_url: string;

  @Transform(trim)
  @ValidateIf((dto: CompanySignInBrandingDto) => dto.support_email !== '')
  @IsEmail()
  @MaxLength(254)
  support_email: string;

  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(250)
  reason: string;
}
