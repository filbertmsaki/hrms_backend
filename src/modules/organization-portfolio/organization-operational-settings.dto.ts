import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { EMPLOYEE_NUMBER_PREFIX } from '../hr/employees/employee-number.service';

export class OperationalDefaultsDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(7)
  @Max(3650)
  attendance_queue_retention_days?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  allow_hr_own_leave?: boolean;
}

export class CompanyOperationalSettingsDto extends OperationalDefaultsDto {
  @ValidateIf((_, value) => value !== undefined)
  @Matches(EMPLOYEE_NUMBER_PREFIX)
  employee_number_prefix?: string;
}

class ExpectedOperationalSettingsDto extends OperationalDefaultsDto {
  @IsOptional()
  @Matches(EMPLOYEE_NUMBER_PREFIX)
  employee_number_prefix?: string | null;
}

class CompanyOperationalRowDto {
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9_-]{0,119}$/)
  company_slug: string;

  @IsObject()
  @ValidateNested()
  @Type(() => CompanyOperationalSettingsDto)
  settings: CompanyOperationalSettingsDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ExpectedOperationalSettingsDto)
  expected?: ExpectedOperationalSettingsDto;
}

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CompanyOperationalBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CompanyOperationalRowDto)
  rows: CompanyOperationalRowDto[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  defaults_revision?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(250)
  approval_reference?: string;
}

export class PublishOperationalDefaultsDto {
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER - 1)
  revision: number;

  @IsObject()
  @ValidateNested()
  @Type(() => OperationalDefaultsDto)
  settings: OperationalDefaultsDto;

  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(250)
  approval_reference: string;
}
