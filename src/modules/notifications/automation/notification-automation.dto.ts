import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { NotificationChannelEnum } from '../enums/notification-channel.enum';
import { NotificationPriorityEnum } from '../enums/notification-priority.enum';

export const AUDIENCES = [
  'EMPLOYEE',
  'OWNER',
  'MANAGER',
  'HR',
  'EMPLOYEE_AND_HR',
  'EMPLOYEE_HR_AND_MANAGER',
  'DEPARTMENT',
  'BRANCH',
  'COMPANY',
  'GROUP',
  'CUSTOM',
] as const;
export type NotificationAudience = (typeof AUDIENCES)[number];

export class NotificationScheduleSlotDto {
  @IsInt()
  @Min(-525600)
  @Max(525600)
  offsetMinutes: number;

  @IsOptional()
  @IsIn(AUDIENCES)
  audience?: NotificationAudience;
}

export class NotificationAutomationPolicyDto {
  @IsInt()
  @Min(0)
  version: number;

  @IsBoolean()
  enabled: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => NotificationScheduleSlotDto)
  slots: NotificationScheduleSlotDto[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @IsEnum(NotificationChannelEnum, { each: true })
  channels: NotificationChannelEnum[];

  @IsOptional()
  @IsIn([NotificationChannelEnum.EMAIL, NotificationChannelEnum.SMS])
  fallbackChannel?: NotificationChannelEnum.EMAIL | NotificationChannelEnum.SMS;

  @IsOptional()
  @IsBoolean()
  useCompanySmtp?: boolean;

  @IsIn(AUDIENCES)
  audience: NotificationAudience;

  @IsOptional()
  @IsEnum(NotificationPriorityEnum)
  priority?: NotificationPriorityEnum;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsInt({ each: true })
  @Min(1, { each: true })
  companyMemberIds?: number[];

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  deliveryTime?: string;

  @IsOptional()
  @IsIn(['CALENDAR', 'WORKING'])
  calendar?: 'CALENDAR' | 'WORKING';

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  workingDays?: number[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(525600)
  repeatEveryMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  maximumOccurrences?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(525600)
  slaMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10080)
  catchUpMinutes?: number;

  @IsOptional()
  @IsDateString({ strict: true })
  effectiveFrom?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  effectiveUntil?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  templateCode?: string;

  @IsOptional()
  @IsBoolean()
  birthdayVisibilityEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  allowPeerBirthdayGreetings?: boolean;

  @IsOptional()
  @IsIn(AUDIENCES)
  birthdayVisibility?: NotificationAudience;

  @IsOptional()
  @IsBoolean()
  acceptGroupBirthdays?: boolean;

  @IsOptional()
  @IsBoolean()
  acceptGroupBirthdayVisibility?: boolean;

  @IsOptional()
  @IsIn(['FEB_28', 'MAR_01', 'LEAP_YEARS_ONLY'])
  leapDay?: 'FEB_28' | 'MAR_01' | 'LEAP_YEARS_ONLY';
}

export class UpdateNotificationAutomationPreferencesDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsEnum(NotificationChannelEnum, { each: true })
  allowedChannels?: NotificationChannelEnum[];

  @IsOptional()
  @IsBoolean()
  birthdayGreetings?: boolean;

  @IsOptional()
  @IsBoolean()
  birthdayPublication?: boolean;

  @IsOptional()
  @IsBoolean()
  birthdayAnnouncements?: boolean;

  @IsOptional()
  @IsIn(['en', 'sw'])
  language?: 'en' | 'sw';

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  quietFrom?: string | null;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  quietTo?: string | null;
}
