import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  engagementActions,
  type EngagementAction,
  type EngagementKind,
  engagementKinds,
} from './engagement.entity';

const money = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/;
const shortCode = /^[A-Z][A-Z0-9_]{1,59}$/;
const currency = /^[A-Z]{3}$/;

export class EngagementRegisterDto {
  @IsOptional() @IsIn(['register', 'trend', 'department']) report?:
    | 'register'
    | 'trend'
    | 'department';
  @IsOptional() @IsIn(engagementKinds) kind?: EngagementKind;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000) page?: number;
  @IsOptional() @IsDateString({ strict: true }) from?: string;
  @IsOptional() @IsDateString({ strict: true }) to?: string;
  @IsOptional()
  @IsIn([
    'DRAFT',
    'SUBMITTED',
    'REVIEWED',
    'APPROVED',
    'PUBLISHED',
    'REJECTED',
    'SCHEDULED',
    'DELIVERED',
    'CANCELLED',
  ])
  status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) employeeId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) departmentId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) branchId?: number;
}

export class EngagementCategoryDto {
  @IsIn(engagementKinds) kind: EngagementKind;
  @Matches(shortCode) code: string;
  @IsString() @MaxLength(160) name: string;
  @IsString() @MaxLength(2000) description: string;
  @IsDateString({ strict: true }) effective_from: string;
  @IsOptional() @IsInt() @Min(0) @Max(70) minimum_service_years?: number;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  minimum_award_score?: number;
  @IsOptional() @Matches(currency) currency?: string;
  @IsOptional() @IsIn(['CASH', 'NON_CASH']) reward_mode?: 'CASH' | 'NON_CASH';
  @IsOptional() @Matches(shortCode) component_code?: string;
  @IsOptional() @Matches(money) minimum_value?: string;
  @IsOptional() @Matches(money) maximum_value?: string;
  @IsOptional() @IsString() @MaxLength(1000) certificate_text?: string;
  @IsOptional() @IsString() @MaxLength(600) non_payroll_authority?: string;
  @IsOptional() @IsInt() @Min(0) @Max(365) carry_forward_days?: number;
  @IsOptional() @IsInt() @Min(1) automatic_payroll_calendar_id?: number;
}

class AwardCriterionDto {
  @IsString() @MaxLength(120) label: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100) weight: number;
}

export class AwardCampaignDto {
  @IsInt() @Min(1) category_id: number;
  @IsString() @MaxLength(160) title: string;
  @IsDateString({ strict: true }) opens_on: string;
  @IsDateString({ strict: true }) closes_on: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AwardCriterionDto)
  criteria: AwardCriterionDto[];
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  panel_ids: number[];
}

export class RewardBudgetDto {
  @IsString() @MaxLength(160) title: string;
  @IsDateString({ strict: true }) starts_on: string;
  @IsDateString({ strict: true }) ends_on: string;
  @Matches(currency) currency: string;
  @Matches(money) limit: string;
}

class EngagementRecipientDto {
  @IsInt() @Min(1) employee_id: number;
  @IsOptional() @Matches(money) amount?: string;
}

export class EngagementCaseDto {
  @IsIn(engagementKinds) kind: EngagementKind;
  @IsInt() @Min(1) category_id: number;
  @IsOptional() @IsInt() @Min(1) campaign_id?: number;
  @IsOptional() @IsInt() @Min(1) budget_id?: number;
  @IsOptional() @IsInt() @Min(1) related_case_id?: number;
  @IsOptional() @IsInt() @Min(1) evaluation_id?: number;
  @IsString() @MaxLength(160) title: string;
  @IsString() @MaxLength(3000) reason: string;
  @IsOptional() @IsString() @MaxLength(300) evidence_reference?: string;
  @IsDateString({ strict: true }) effective_date: string;
  @IsIn(['PRIVATE', 'DEPARTMENT', 'COMPANY']) visibility:
    | 'PRIVATE'
    | 'DEPARTMENT'
    | 'COMPANY';
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => EngagementRecipientDto)
  recipients: EngagementRecipientDto[];
}

export class EngagementDecisionDto {
  @IsIn(engagementActions) action: EngagementAction;
  @IsInt() @Min(1) version: number;
  @IsOptional() @IsString() @MaxLength(2000) comment?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsNumber({ maxDecimalPlaces: 2 }, { each: true })
  @Min(0, { each: true })
  @Max(100, { each: true })
  scores?: number[];
  @IsOptional() @IsString() @MaxLength(120) delivery_reference?: string;
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  announce_on?: string;
}

export class ScheduleRewardsDto {
  @IsInt() @Min(1) period_id: number;
  @IsOptional() @IsBoolean() carry_forward?: boolean;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  case_ids: number[];
}

export class RewardRecoveryDto {
  @IsInt() @Min(1) recipient_id: number;
  @IsInt() @Min(1) deduction_id: number;
  @IsString() @Matches(/\S/) @MaxLength(1200) reason: string;
  @IsString()
  @Matches(/\S/)
  @MaxLength(300)
  calculation_error_reference: string;
}

export class RewardPaymentExceptionDto {
  @IsInt() @Min(1) recipient_id: number;
  @IsIn(['OPEN', 'RESOLVE']) action: 'OPEN' | 'RESOLVE';
  @IsString() @Matches(/\S/) @MaxLength(300) evidence_reference: string;
  @IsString() @Matches(/\S/) @MaxLength(1000) reason: string;
}
