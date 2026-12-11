import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { evidenceCode } from '../shared/hr-evidence.dto';
import { deliveryMethods, type DeliveryMethod } from './training.entity';

export class TrainingCalendarDto {
  @IsOptional()
  @IsIn(['register', 'compliance', 'hours', 'effectiveness'])
  report?: 'register' | 'compliance' | 'hours' | 'effectiveness';
  @IsDateString({ strict: true }) from: string;
  @IsDateString({ strict: true }) to: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) providerId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) employeeId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) branchId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) departmentId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) participantId?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
  @IsOptional() @IsString() @MaxLength(120) category?: string;
  @IsOptional() @IsString() @MaxLength(150) trainer?: string;
  @IsOptional() @IsString() @MaxLength(200) venue?: string;
  @IsOptional() @IsIn(deliveryMethods) delivery?: DeliveryMethod;
  @IsOptional()
  @IsIn(['DRAFT', 'PENDING_APPROVAL', 'SCHEDULED', 'COMPLETED', 'CANCELLED'])
  status?: string;
  @IsOptional() @IsIn(['true', 'false']) mandatory?: string;
  @IsOptional() @IsIn(['true', 'false']) assigned?: string;
}

export class TrainingProviderDto {
  @IsString() @MinLength(1) @MaxLength(150) name: string;
  @IsOptional() @IsEmail() @MaxLength(180) email?: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

export class TrainingGapRuleDto {
  @IsIn(['KPI', 'COMPETENCY']) type: 'KPI' | 'COMPETENCY';
  @Matches(/^[A-Za-z0-9][A-Za-z0-9_. -]{0,79}$/) code: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) minimumPercent: number;
}

export class TrainingGapDecisionDto {
  @IsInt() @Min(1) employeeId: number;
  @IsInt() @Min(1) programId: number;
  @IsString() @MaxLength(250) sourceKey: string;
  @IsIn(['APPROVED', 'DISMISSED']) decision: 'APPROVED' | 'DISMISSED';
  @IsString() @Matches(/\S/) @MaxLength(1000) reason: string;
}

export class TrainingProgramDto {
  @Matches(/^[A-Z0-9][A-Z0-9_-]{1,59}$/) code: string;
  @IsString() @MinLength(1) @MaxLength(150) title: string;
  @IsString() @MinLength(1) @MaxLength(120) category: string;
  @IsString() @MinLength(1) @MaxLength(5000) objectives: string;
  @IsInt() @Min(1) providerId: number;
  @IsDateString({ strict: true }) effectiveFrom: string;
  @IsInt() @Min(1) @Max(100) minimumAttendance: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) passMark?: number;
  @IsOptional() @IsBoolean() requiresCompletionApproval?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(120) certificateMonths?: number;
  @IsOptional() @IsString() @MaxLength(150) qualificationRequired?: string;
  @IsOptional() @IsInt() @Min(1) targetPositionId?: number;
  @IsOptional() @IsBoolean() mandatory?: boolean;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @Type(() => TrainingGapRuleDto)
  @ValidateNested({ each: true })
  gapRules?: TrainingGapRuleDto[];
}

export class TrainingBudgetDto {
  @IsString() @MinLength(1) @MaxLength(160) title: string;
  @IsDateString({ strict: true }) startsOn: string;
  @IsDateString({ strict: true }) endsOn: string;
  @Matches(/^[A-Z]{3}$/) currency: string;
  @Matches(/^\d{1,15}(\.\d{1,2})?$/) limit: string;
}

export class TrainingScheduleDto {
  @IsDateString({ strict: true }) startsAt: string;
  @IsDateString({ strict: true }) endsAt: string;
  @IsOptional() @IsDateString({ strict: true }) registrationDeadline?: string;
}

export class TrainingSessionDto extends TrainingScheduleDto {
  @IsInt() @Min(1) programId: number;
  @IsIn(deliveryMethods) delivery: DeliveryMethod;
  @IsString() @MinLength(1) @MaxLength(200) venue: string;
  @IsString() @MinLength(1) @MaxLength(150) trainer: string;
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(500)
  meetingUrl?: string;
  @IsOptional() @IsString() @MaxLength(300) materialReference?: string;
  @IsInt() @Min(1) @Max(1000) capacity: number;
  @IsOptional() @IsInt() @Min(1) budgetId?: number;
  @IsOptional() @Matches(/^\d{1,15}(\.\d{1,2})?$/) estimatedCost?: string;
  @IsOptional() @IsInt() @Min(1) @Max(24) occurrenceCount?: number;
  @IsOptional() @IsInt() @Min(1) @Max(12) repeatEveryWeeks?: number;
}

export const sessionActions = [
  'SUBMIT',
  'APPROVE',
  'RETURN',
  'CANCEL',
  'RESCHEDULE',
  'FINISH',
] as const;
export class TrainingSessionDecisionDto {
  @IsIn(sessionActions) action: (typeof sessionActions)[number];
  @IsInt() @Min(1) version: number;
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
  @IsOptional() @IsDateString({ strict: true }) startsAt?: string;
  @IsOptional() @IsDateString({ strict: true }) endsAt?: string;
  @IsOptional() @IsDateString({ strict: true }) registrationDeadline?: string;
  @IsOptional() @Matches(/^\d{1,15}(\.\d{1,2})?$/) actualCost?: string;
}

export class TrainingAssignmentDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  employeeIds: number[];
}

export const participantActions = [
  'CONFIRM',
  'WITHDRAW',
  'ATTENDANCE',
  'ASSESS',
  'APPROVE_COMPLETION',
  'CORRECT',
  'LEARNER_FEEDBACK',
  'MANAGER_FEEDBACK',
] as const;
export class TrainingParticipantDecisionDto {
  @IsIn(participantActions) action: (typeof participantActions)[number];
  @IsInt() @Min(1) version: number;
  @IsOptional() @IsString() @MaxLength(2000) reason?: string;
  @IsOptional() @IsDateString({ strict: true }) verifiedFrom?: string;
  @IsOptional() @IsDateString({ strict: true }) verifiedTo?: string;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  score?: number;
  @IsOptional() @IsInt() @Min(1) @Max(5) learnerSatisfaction?: number;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  baselineScore?: number;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  followupScore?: number;
}

export class TrainingCertificateDto {
  @IsOptional() @IsInt() @Min(1) qualificationId?: number;
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
}

export class TrainingCredentialReviewDto {
  @IsIn(['VERIFY', 'REJECT', 'REVOKE']) action: 'VERIFY' | 'REJECT' | 'REVOKE';
  @IsIn(['LICENSE', 'CERTIFICATE', 'CPD']) credentialType:
    | 'LICENSE'
    | 'CERTIFICATE'
    | 'CPD';
  @IsString() @Matches(/\S/) @MaxLength(300) issuerReference: string;
  @IsOptional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(300)
  evidenceReference?: string;
  @IsOptional() @Matches(evidenceCode) providerCode?: string;
  @IsOptional() @IsString() @MaxLength(12000) signedEvidence?: string;
  @IsOptional() @IsBoolean() lookupIssuer?: boolean;
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
  @IsOptional() @IsInt() @Min(1) @Max(365) renewalLeadDays?: number;
}
