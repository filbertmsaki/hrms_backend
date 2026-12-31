import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ROLE_ASSIGNMENT_SCOPE_TYPES } from '../entities/company-user-role.entity';
import type { RoleAssignmentScopeType } from '../entities/company-user-role.entity';

/** Optional reach and validity of a role assignment. Part of the role restructure (docs/rbac-role-restructure-plan.md). */
export class RoleAssignmentScopeDto {
  @ApiPropertyOptional({
    enum: ROLE_ASSIGNMENT_SCOPE_TYPES,
    description:
      "Reach of this assignment. Omit to keep the role's built-in reach.",
  })
  @IsOptional()
  @IsIn(ROLE_ASSIGNMENT_SCOPE_TYPES)
  scope_type?: RoleAssignmentScopeType | null;

  @ApiPropertyOptional({
    type: [Number],
    description:
      'Branch ids (branch scope) or department ids (department scope). Omit to use the member’s branch/department access.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  scope_ids?: number[] | null;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @IsDateString({ strict: true })
  valid_from?: string | null;

  @ApiPropertyOptional({ example: '2027-03-31' })
  @IsOptional()
  @IsDateString({ strict: true })
  valid_to?: string | null;

  @ApiPropertyOptional({ example: 'Acting HR officer while on leave cover' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class AssignCompanyUserRoleDto extends RoleAssignmentScopeDto {
  @ApiProperty({ example: 4 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  role_id: number;
}

export class EditCompanyUserRolesDto {
  @IsArray()
  @ArrayMaxSize(200)
  @Type(() => AssignCompanyUserRoleDto)
  @ValidateNested({ each: true })
  assignments: AssignCompanyUserRoleDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  remove_role_ids?: number[];

  @IsOptional()
  @IsBoolean()
  preview?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
