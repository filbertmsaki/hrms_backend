import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateAttendanceScopeAssignmentDto {
  @IsIn(['COMPANY', 'BRANCH', 'DEPARTMENT', 'GROUP', 'EMPLOYEE'])
  scope_type: 'COMPANY' | 'BRANCH' | 'DEPARTMENT' | 'GROUP' | 'EMPLOYEE';

  @IsOptional()
  @IsInt()
  @Min(1)
  scope_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  shift_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  timetable_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  policy_id?: number;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  working_days?: number[];

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_to?: string;

  @IsString()
  @MaxLength(1000)
  reason: string;

  @IsOptional()
  @IsBoolean()
  supersede_open_assignment?: boolean;
}

export enum WorkforceAssignmentOrigin {
  SCOPED = 'SCOPED',
  SHIFT_ASSIGNMENT = 'SHIFT_ASSIGNMENT',
  EMPLOYEE_TIMETABLE = 'EMPLOYEE_TIMETABLE',
}

export class ReconcileWorkforceAssignmentDto {
  @IsIn(['END', 'DEACTIVATE'])
  action: 'END' | 'DEACTIVATE';

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_to?: string;

  @IsString()
  @MaxLength(1000)
  reason: string;
}
