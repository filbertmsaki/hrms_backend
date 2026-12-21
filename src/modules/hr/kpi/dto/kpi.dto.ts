import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { evidenceCode } from '../../shared/hr-evidence.dto';
import type {
  KpiDirection,
  KpiFrequency,
  KpiMeasurement,
  KpiActivityAggregation,
  KpiSubject,
} from '../kpi.entities';

const measurements = [
  'numeric',
  'percentage',
  'currency',
  'duration',
  'binary',
  'milestone',
  'qualitative',
] as const;
const directions = [
  'higher',
  'lower',
  'exact',
  'range',
  'not_applicable',
] as const;
const frequencies = ['monthly', 'quarterly', 'semiannual', 'annual'] as const;

export class DefinitionDto {
  @IsString() @IsNotEmpty() @MaxLength(80) code: string;
  @IsString() @IsNotEmpty() @MaxLength(160) name: string;
  @IsOptional() @IsString() description?: string;
  @IsString() @IsNotEmpty() @MaxLength(100) category: string;
  @IsOptional() @IsString() strategicObjective?: string;
  @IsIn(measurements) measurementType: KpiMeasurement;
  @IsOptional() @IsString() @MaxLength(60) measurementUnit?: string;
  @IsIn(directions) direction: KpiDirection;
  @IsIn(frequencies) frequency: KpiFrequency;
  @IsOptional()
  @IsIn(['manual', 'sum', 'ratio'])
  activityAggregation?: KpiActivityAggregation;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) preferredPeriodId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) ownerEmployeeId?: number;
}

export class TemplateDto extends DefinitionDto {
  @IsOptional() @IsString() @MaxLength(100) departmentClassification?: string;
}

export class CreateKpiFromTemplateDto {
  @IsString() @IsNotEmpty() @MaxLength(80) code: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) preferredPeriodId?: number;
}

export class PeriodDto {
  @IsIn(frequencies) frequency: KpiFrequency;
  @IsString() @IsNotEmpty() @MaxLength(100) label: string;
  @IsDateString() startDate: string;
  @IsDateString() endDate: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100) timezone?: string;
}

export class PeriodTimezoneDto {
  @IsString() @IsNotEmpty() @MaxLength(100) timezone: string;
}

export class AssignmentDto {
  @Type(() => Number) @IsInt() @Min(1) definitionId: number;
  @Type(() => Number) @IsInt() @Min(1) periodId: number;
  @IsIn([
    'employee',
    'department',
    'branch',
    'manager_group',
    'company',
    'project',
    'objective',
  ])
  subjectType: KpiSubject;
  @Type(() => Number) @IsInt() @Min(1) subjectId: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) managerEmployeeId?: number;
  @IsObject() target: Record<string, unknown>;
}

export class EmployeeKpiProposalDto extends DefinitionDto {
  @Type(() => Number) @IsInt() @Min(1) periodId: number;
  @IsObject() target: Record<string, unknown>;
}

export class ReviseKpiProposalDto extends EmployeeKpiProposalDto {
  @Type(() => Number) @IsInt() @Min(1) expectedRevision: number;
}

export class KpiProposalRevisionDto {
  @Type(() => Number) @IsInt() @Min(1) expectedRevision: number;
}

export class ApproveKpiProposalDto extends KpiProposalRevisionDto {
  @IsOptional() @IsObject() target?: Record<string, unknown>;
}

export class RejectKpiProposalDto extends KpiProposalRevisionDto {
  @IsString() @Matches(/\S/) @MaxLength(2000) reason: string;
}

export class TargetRevisionDto {
  @IsObject() target: Record<string, unknown>;
  @IsString() @IsNotEmpty() reason: string;
}

export class AssignmentUpdateDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) managerEmployeeId?: number;
  @IsOptional() @IsIn(['active', 'inactive']) status?: 'active' | 'inactive';
}

export class KpiOperationalSourceDto {
  @IsIn(['ATTENDANCE_HOURS', 'EXTERNAL_DAILY_METRIC']) type:
    | 'ATTENDANCE_HOURS'
    | 'EXTERNAL_DAILY_METRIC';
  @IsOptional() @Matches(evidenceCode) providerCode?: string;
  @IsOptional() @Matches(evidenceCode) metricCode?: string;
}

class PositionKpiResponsibilityDto {
  @IsInt() @Min(1) definitionId: number;
  @IsString() @Matches(/\S/) @MaxLength(500) responsibility: string;
  @IsString() @Matches(/\S/) @MaxLength(500) deliverable: string;
  @IsObject() target: Record<string, unknown>;
  @IsOptional()
  @Matches(/^[A-Z][A-Z0-9_-]{1,59}$/)
  trainingProgramCode?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => KpiOperationalSourceDto)
  operationalSource?: KpiOperationalSourceDto;
}

export class PositionKpiMappingDto {
  @IsInt() @Min(1) positionId: number;
  @IsInt() @Min(1) templateId: number;
  @IsDateString({ strict: true }) effectiveFrom: string;
  @IsString() @Matches(/\S/) @MaxLength(2000) jobPurpose: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => PositionKpiResponsibilityDto)
  responsibilities: PositionKpiResponsibilityDto[];
}

export class GeneratePositionKpisDto {
  @IsInt() @Min(1) periodId: number;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  employeeIds: number[];
  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(2000)
  replacementReason?: string;
}

export class KpiInitiativeDto {
  @IsIn(['project', 'objective']) type: 'project' | 'objective';
  @Matches(/^[A-Z][A-Z0-9_-]{1,49}$/) code: string;
  @IsString() @Matches(/\S/) @MaxLength(160) name: string;
  @IsString() @Matches(/\S/) @MaxLength(2500) description: string;
  @IsDateString({ strict: true }) startDate: string;
  @IsOptional() @IsDateString({ strict: true }) endDate?: string;
}
