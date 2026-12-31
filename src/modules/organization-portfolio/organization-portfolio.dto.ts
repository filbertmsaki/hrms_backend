import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const portfolioKinds = ['WORKFORCE', 'PAYROLL'] as const;
export type PortfolioKind = (typeof portfolioKinds)[number];

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class FinanceReportApprovalDto {
  @IsBoolean()
  active: boolean;

  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(250)
  approval_reference: string;
}

export class OrganizationReportScheduleDto {
  @IsIn(portfolioKinds)
  report_kind: PortfolioKind;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(2_147_483_647, { each: true })
  company_ids: number[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(24)
  @ArrayUnique()
  @IsEmail({}, { each: true })
  @MaxLength(254, { each: true })
  recipient_emails?: string[];

  @IsIn(['DAILY', 'WEEKLY', 'MONTHLY'])
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';

  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
  execution_time: string;

  @IsString()
  @MaxLength(80)
  timezone: string;

  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(250)
  approval_reference: string;
}
