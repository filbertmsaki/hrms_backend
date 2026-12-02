import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Min } from 'class-validator';
import { RoleAssignmentScopeDto } from '../../companies/dtos/assign-company-user-role.dto';

export class AssignRoleUserDto extends RoleAssignmentScopeDto {
  @ApiProperty({ example: 5 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  user_id: number;
}
