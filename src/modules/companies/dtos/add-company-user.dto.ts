import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  ArrayMaxSize,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { AssignCompanyUserRoleDto } from './assign-company-user-role.dto';

export class AddCompanyUserDto {
  @ApiProperty({ example: 12 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  user_id: number;

  @ApiPropertyOptional({ example: false })
  @Type(() => Boolean)
  @IsBoolean()
  @IsOptional()
  is_default?: boolean;

  @ApiPropertyOptional({ example: [1, 2] })
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @IsOptional()
  role_ids?: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @Type(() => AssignCompanyUserRoleDto)
  @ValidateNested({ each: true })
  role_scopes?: AssignCompanyUserRoleDto[];

  @ApiPropertyOptional({ example: ['COMPANY_ADMIN'] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  role_names?: string[];
}
