import { OmitType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { CreateCompanyDto } from './create-company.dto';

const trimText = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class UpdateOrganizationProfileDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  version: string;

  @Transform(trimText)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @Transform(trimText)
  @IsString()
  @MaxLength(120)
  legal_name: string;

  @Transform(trimText)
  @IsString()
  @MaxLength(80)
  registration_number: string;

  @Transform(trimText)
  @IsString()
  @ValidateIf((dto: UpdateOrganizationProfileDto) => dto.contact_email !== '')
  @IsEmail()
  @MaxLength(254)
  contact_email: string;

  @Transform(trimText)
  @IsString()
  @MaxLength(40)
  contact_phone: string;

  @Transform(trimText)
  @IsString()
  @MaxLength(250)
  address: string;
}

export class OrganizationCompanyDto extends OmitType(CreateCompanyDto, [
  'metadata',
] as const) {
  @MaxLength(120)
  declare company_name: string;

  @MaxLength(120)
  declare company_slug?: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  declare admin_email: string;
}

export class OrganizationCandidateQueryDto {
  @Transform(trimText)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  search: string;
}

export class UpdateOrganizationWorkforceDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  version: string;

  @IsBoolean()
  enabled: boolean;

  @Transform(trimText)
  @IsString()
  @MinLength(3)
  @MaxLength(250)
  reason: string;
}
