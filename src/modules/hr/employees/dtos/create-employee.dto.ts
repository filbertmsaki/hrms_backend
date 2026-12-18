import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { EmployeeAddressInputDto } from './employee-address-input.dto';
import { EmployeeAcademicQualificationInputDto } from './employee-academic-qualification-input.dto';
import { EmployeeBankAccountInputDto } from './employee-bank-account-input.dto';
import { EmployeeContactInputDto } from './employee-contact-input.dto';
import { EmployeeDepartmentInputDto } from './employee-department-input.dto';
import { EmployeeExperienceInputDto } from './employee-experience-input.dto';
import { EmployeeIdentificationInputDto } from './employee-identification-input.dto';
import { EmployeeProfessionalQualificationInputDto } from './employee-professional-qualification-input.dto';
import { EmployeeRelativeInputDto } from './employee-relative-input.dto';
import { EmploymentStatusEnum } from '../enums/employment-status.enum';
import { EmploymentTypeEnum } from '../enums/employment-type.enum';
import {
  EmployeeCategory,
  WorkingArrangement,
} from '../../shared/employment-classification';
import { EmployeeOnboardingInputDto } from '../../onboarding/dtos/employee-onboarding-input.dto';
import { EmployeeConfirmationStatusEnum } from '../enums/employee-confirmation-status.enum';
import { ProfileImageSourceEnum } from '../enums/profile-image-source.enum';

export class CreateEmployeeDto {
  @ApiPropertyOptional({
    description:
      'System generated. Only approved migration operations may supply this value.',
    example: '00001',
  })
  @Transform(({ value }: TransformFnParams): unknown => {
    if (typeof value !== 'string') {
      return value;
    }

    const normalized = value.trim();
    return normalized.length > 0 ? normalized : undefined;
  })
  @IsString()
  @IsOptional()
  employee_no?: string;

  @IsString()
  @IsNotEmpty()
  first_name: string;

  @IsString()
  @IsOptional()
  middle_name?: string;

  @IsString()
  @IsNotEmpty()
  last_name: string;

  @IsString()
  @IsOptional()
  preferred_name?: string;

  @ApiProperty({ enum: ['male', 'female'] })
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @IsIn(['male', 'female'])
  gender: string;

  @IsDateString()
  @IsOptional()
  date_of_birth?: string;

  @IsString()
  @IsOptional()
  marital_status?: string;

  @IsString()
  @IsOptional()
  nationality?: string;

  @IsString()
  @IsOptional()
  profile_photo_url?: string;

  @ApiPropertyOptional({ type: Number, nullable: true })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  default_avatar_id?: number | null;

  @ApiPropertyOptional({ enum: ProfileImageSourceEnum })
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEnum(ProfileImageSourceEnum)
  @IsOptional()
  profile_image_source?: ProfileImageSourceEnum;

  @ApiPropertyOptional({ type: Number })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  primary_branch_id?: number;

  @ApiPropertyOptional({ type: Number })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  primary_department_id?: number;

  @ApiPropertyOptional({ type: Number })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  primary_position_id?: number;

  @ApiPropertyOptional({ type: Number })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  grade_id?: number;

  @ApiPropertyOptional({ type: Number })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  cost_center_id?: number;

  @ApiPropertyOptional({
    type: Number,
    description:
      'Deprecated. Use primary_position_id. Kept temporarily for backward compatibility.',
  })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  position_id?: number;

  @ApiPropertyOptional({
    enum: EmploymentStatusEnum,
  })
  @IsEnum(EmploymentStatusEnum)
  @IsOptional()
  employment_status?: EmploymentStatusEnum;

  @ApiPropertyOptional({
    enum: EmploymentTypeEnum,
  })
  @IsEnum(EmploymentTypeEnum)
  @IsOptional()
  employment_type?: EmploymentTypeEnum;

  @IsOptional()
  @IsEnum(EmployeeCategory)
  employee_category?: EmployeeCategory | null;

  @IsOptional()
  @IsEnum(WorkingArrangement)
  working_arrangement?: WorkingArrangement | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  classification_change_reason?: string;

  @IsDateString()
  @IsOptional()
  hire_date?: string;

  @ApiPropertyOptional({
    description: 'Whether the employee has a probation period.',
  })
  @IsBoolean()
  @IsOptional()
  probation_required?: boolean;

  @IsDateString()
  @IsOptional()
  probation_start_date?: string;

  @IsDateString()
  @IsOptional()
  probation_end_date?: string;

  @IsDateString()
  @IsOptional()
  confirmation_due_date?: string;

  @IsDateString()
  @IsOptional()
  confirmation_date?: string;

  @ApiPropertyOptional({ enum: EmployeeConfirmationStatusEnum })
  @IsEnum(EmployeeConfirmationStatusEnum)
  @IsOptional()
  confirmation_status?: EmployeeConfirmationStatusEnum;

  @IsString()
  @IsOptional()
  confirmation_notes?: string;

  @IsDateString()
  @IsOptional()
  exit_date?: string;

  @ApiPropertyOptional({ type: Number })
  @Type(() => Number)
  @IsInt()
  @IsOptional()
  reports_to?: number;

  @IsString()
  @IsOptional()
  exit_reason?: string;

  @IsString()
  @IsOptional()
  notes?: string;

  @IsObject()
  @IsOptional()
  metadata?: Record<string, unknown>;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeDepartmentInputDto)
  @IsOptional()
  departments?: EmployeeDepartmentInputDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeContactInputDto)
  @IsOptional()
  contacts?: EmployeeContactInputDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeAddressInputDto)
  @IsOptional()
  addresses?: EmployeeAddressInputDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeRelativeInputDto)
  @IsOptional()
  relatives?: EmployeeRelativeInputDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeIdentificationInputDto)
  @IsOptional()
  identifications?: EmployeeIdentificationInputDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeBankAccountInputDto)
  @IsOptional()
  bank_accounts?: EmployeeBankAccountInputDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeAcademicQualificationInputDto)
  @IsOptional()
  academic_qualifications?: EmployeeAcademicQualificationInputDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeProfessionalQualificationInputDto)
  @IsOptional()
  professional_qualifications?: EmployeeProfessionalQualificationInputDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmployeeExperienceInputDto)
  @IsOptional()
  experience_details?: EmployeeExperienceInputDto[];

  @ValidateNested()
  @Type(() => EmployeeOnboardingInputDto)
  @ApiPropertyOptional({
    type: EmployeeOnboardingInputDto,
    description:
      'Omit to skip onboarding. When supplied, auto_start and submit default to true. Submission with missing approvers saves a draft and returns a warning.',
  })
  @IsOptional()
  onboarding?: EmployeeOnboardingInputDto;
}
