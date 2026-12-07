import { Transform } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  normalizeTanzaniaOrUgandaPhone,
  TANZANIA_OR_UGANDA_PHONE_CANONICAL_REGEX,
} from '../../../../common/utils/tanzania-phone.util';

export const CONTACT_DESIGNATIONS = [
  'relative',
  'next_of_kin',
  'emergency_contact',
] as const;
export type ContactDesignation = (typeof CONTACT_DESIGNATIONS)[number];

function trimOptional(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() || null : value;
}

export class FamilyContactDto {
  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => trimOptional(value))
  @IsString()
  @MaxLength(150)
  full_name?: string;

  @ValidateIf((_, value) => value !== undefined)
  @Transform(({ value }) => trimOptional(value))
  @IsString()
  @MaxLength(100)
  relationship?: string;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string'
      ? (normalizeTanzaniaOrUgandaPhone(value) ?? trimOptional(value))
      : (value as unknown),
  )
  @Matches(TANZANIA_OR_UGANDA_PHONE_CANONICAL_REGEX, {
    message:
      'Enter a valid Tanzanian (+255) or Ugandan (+256) primary phone number.',
  })
  phone?: string | null;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string'
      ? (normalizeTanzaniaOrUgandaPhone(value) ?? trimOptional(value))
      : (value as unknown),
  )
  @Matches(TANZANIA_OR_UGANDA_PHONE_CANONICAL_REGEX, {
    message:
      'Enter a valid Tanzanian (+255) or Ugandan (+256) alternative phone number.',
  })
  alternative_phone?: string | null;

  @IsOptional()
  @Transform(({ value }) => trimOptional(value))
  @IsEmail()
  @MaxLength(150)
  email?: string | null;

  @IsOptional()
  @Transform(({ value }) => trimOptional(value))
  @IsString()
  @MaxLength(1000)
  address?: string | null;

  @IsOptional()
  @Transform(({ value }) => trimOptional(value))
  @IsString()
  @MaxLength(120)
  occupation?: string | null;

  @IsOptional()
  @Transform(({ value }) => trimOptional(value))
  @IsString()
  @MaxLength(40)
  gender?: string | null;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  date_of_birth?: string | null;

  @IsOptional()
  @Transform(({ value }) => trimOptional(value))
  @IsString()
  @MaxLength(80)
  national_id?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  supporting_document_id?: number | null;

  @IsOptional()
  @Transform(({ value }) => trimOptional(value))
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayUnique()
  @IsIn(CONTACT_DESIGNATIONS, { each: true })
  designations?: ContactDesignation[];

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  is_primary_next_of_kin?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2147483647)
  emergency_priority?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  revision?: string;

  // Existing employee and profile-record clients send these flags.
  @IsOptional()
  @IsBoolean()
  is_emergency_contact?: boolean;

  @IsOptional()
  @IsBoolean()
  is_primary?: boolean;
}

export class FamilyContactPolicyDto {
  @IsOptional() @IsInt() @Min(0) @Max(100) minimum_relatives?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) minimum_next_of_kin?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) minimum_emergency_contacts?: number;
  @IsOptional() @IsBoolean() allow_multiple_next_of_kin?: boolean;
  @IsOptional() @IsBoolean() allow_multiple_emergency_contacts?: boolean;
  @IsOptional() @IsBoolean() require_primary_next_of_kin?: boolean;
  @IsOptional() @IsBoolean() allow_non_relative_emergency_contacts?: boolean;
  @IsOptional() @IsBoolean() allow_multiple_designations?: boolean;
  @IsOptional() @IsBoolean() allow_self_service?: boolean;
  @IsOptional() @IsBoolean() require_hr_approval?: boolean;
  @IsOptional() @IsBoolean() include_in_profile_completion?: boolean;
  @IsOptional() @IsBoolean() maintain_change_history?: boolean;
  @IsOptional() @IsBoolean() allow_address?: boolean;
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(CONTACT_DESIGNATIONS, { each: true })
  address_required_for?: ContactDesignation[];
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(CONTACT_DESIGNATIONS, { each: true })
  national_id_required_for?: ContactDesignation[];
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(CONTACT_DESIGNATIONS, { each: true })
  documents_required_for?: ContactDesignation[];
}

export class FamilyContactExceptionDto {
  @Transform(({ value }) => trimOptional(value))
  @IsString()
  @MaxLength(500)
  reason: string;

  @IsISO8601({ strict: true })
  expires_at: string;
}
