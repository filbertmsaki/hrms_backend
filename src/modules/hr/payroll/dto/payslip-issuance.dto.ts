import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { PayslipReleaseMode } from '../services/payslip-issuance.types';

export class PayslipPolicyDto {
  @IsInt()
  @Min(0)
  version: number;

  @Matches(/\S/)
  @MaxLength(80)
  title: string;

  @IsIn(['DETAILED', 'COMPACT'])
  layout: 'DETAILED' | 'COMPACT';

  @IsOptional()
  @MaxLength(300)
  footer?: string | null;

  @IsBoolean()
  show_payment_details: boolean;

  @IsBoolean()
  protect_pdf: boolean;

  @IsIn(['ON_LOCK', 'SCHEDULED', 'MANUAL'])
  release_mode: PayslipReleaseMode;

  @IsInt()
  @Min(0)
  @Max(90)
  release_delay_days: number;

  @IsBoolean()
  notify_email: boolean;

  @IsBoolean()
  notify_sms: boolean;
}

export class PayslipEvidenceDto {
  @Matches(/\S/)
  @MaxLength(300)
  evidence: string;
}

export class PayslipReleaseDto extends PayslipEvidenceDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  release_on?: string;
}

export class PayslipReissueDto extends PayslipEvidenceDto {
  @IsInt()
  @Min(1)
  expected_revision: number;

  @IsBoolean()
  use_current_template: boolean;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(150)
  employee_name?: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(150)
  department?: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(150)
  branch?: string;
}

export class PayslipReissueDecisionDto extends PayslipEvidenceDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision: 'APPROVED' | 'REJECTED';
}

export class PayslipWorkspaceQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  run_id?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  before_id?: number;
}

export class PayslipDownloadPasswordDto {
  @Matches(/^[A-Za-z0-9_-]{24}$/)
  password: string;
}
