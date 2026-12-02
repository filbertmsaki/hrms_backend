import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { RoleAssignmentScopeDto } from '../../../companies/dtos/assign-company-user-role.dto';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  Min,
  ValidateNested,
} from 'class-validator';
import { OnboardingAttendanceModeEnum } from '../enums/onboarding-attendance-mode.enum';
import { OnboardingDeviceProvisioningDto } from './onboarding-device-provisioning.dto';
import { OnboardingShiftProvisioningDto } from './onboarding-shift-provisioning.dto';
import { OnboardingTimetableProvisioningDto } from './onboarding-timetable-provisioning.dto';

/** Reach and validity for one of the picked roles. */
export class OnboardingRoleScopeDto extends RoleAssignmentScopeDto {
  @ApiProperty({ example: 4 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  role_id: number;
}

/** role_scopes as a role_id -> scope map (last entry wins). */
export function roleScopesById(
  scopes: OnboardingRoleScopeDto[] | null | undefined,
): Record<number, RoleAssignmentScopeDto> | undefined {
  if (!scopes?.length) return undefined;
  const map: Record<number, RoleAssignmentScopeDto> = {};
  for (const { role_id, ...scope } of scopes) {
    if (Number.isInteger(role_id) && role_id > 0) map[role_id] = scope;
  }
  return map;
}

export class OnboardingProvisioningDto {
  @ApiPropertyOptional({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @IsOptional()
  role_ids?: number[];

  @ApiPropertyOptional({
    type: [OnboardingRoleScopeDto],
    description:
      'Optional reach (scope_type, scope_ids) and validity (valid_from, valid_to) per picked role. Roles without an entry keep their built-in reach.',
  })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OnboardingRoleScopeDto)
  @IsOptional()
  role_scopes?: OnboardingRoleScopeDto[];

  @ApiPropertyOptional({ type: [Number] })
  @IsArray()
  @ArrayMinSize(1)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @IsOptional()
  branch_access_ids?: number[];

  @ApiPropertyOptional({ enum: OnboardingAttendanceModeEnum })
  @IsEnum(OnboardingAttendanceModeEnum)
  @IsOptional()
  attendance_mode?: OnboardingAttendanceModeEnum;

  @ApiPropertyOptional({
    description:
      'Explicit active attendance policy to bind to this employee onboarding.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  attendance_policy_id?: number;

  @ApiPropertyOptional({
    description:
      'Explicit leave policy to use when assigning onboarding leave balances.',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  leave_policy_id?: number;

  @ValidateNested()
  @Type(() => OnboardingShiftProvisioningDto)
  @IsOptional()
  shift_assignment?: OnboardingShiftProvisioningDto;

  @ValidateNested()
  @Type(() => OnboardingTimetableProvisioningDto)
  @IsOptional()
  timetable_assignment?: OnboardingTimetableProvisioningDto;

  @ValidateNested()
  @Type(() => OnboardingDeviceProvisioningDto)
  @IsOptional()
  device_assignment?: OnboardingDeviceProvisioningDto;
}
