import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional } from 'class-validator';
import { PaginationDto } from '../../../../common/dto/pagination.dto';
import { EmploymentStatusEnum } from '../enums/employment-status.enum';
import {
  EmployeeCategory,
  WorkingArrangement,
} from '../../shared/employment-classification';

export class EmployeeQueryDto extends PaginationDto {
  @IsEnum(EmploymentStatusEnum)
  @IsOptional()
  employment_status?: EmploymentStatusEnum;

  @IsEnum(EmployeeCategory)
  @IsOptional()
  employee_category?: EmployeeCategory;

  @IsEnum(WorkingArrangement)
  @IsOptional()
  working_arrangement?: WorkingArrangement;

  @Type(() => Number)
  @IsInt()
  @IsOptional()
  branch_id?: number;

  @Type(() => Number)
  @IsInt()
  @IsOptional()
  department_id?: number;

  @Type(() => Number)
  @IsInt()
  @IsOptional()
  primary_position_id?: number;

  @Type(() => Number)
  @IsInt()
  @IsOptional()
  position_id?: number;
}
