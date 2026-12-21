import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';
import { RoleAssignmentScopeDto } from './assign-company-user-role.dto';

export class AssignCompanyUserPermissionDto extends RoleAssignmentScopeDto {
  @ApiProperty({ example: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  permission_id: number;
}
