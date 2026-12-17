import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  finalEarnings,
  settlementRoutes,
  type FinalEarning,
  type FinalSettlementRoute,
} from '../services/final-settlement-source';

export const separationReasons = [
  'RESIGNATION',
  'REDUNDANCY',
  'EMPLOYER_OTHER',
  'FAIR_MISCONDUCT',
  'CONTRACT_EXPIRY',
  'MUTUAL_AGREEMENT',
  'RETIREMENT_NORMAL',
  'RETIREMENT_EARLY',
  'RETIREMENT_VOLUNTARY',
  'RETIREMENT_MEDICAL',
  'RETIREMENT_OTHER',
  'OTHER',
] as const;
export type SeparationReason = (typeof separationReasons)[number];

const money = /^\d{1,16}(\.\d{1,2})?$/;

export class FinalSettlementPolicyDto {
  @IsOptional()
  @IsIn(['TZ_MAINLAND', 'TZ_ZANZIBAR'])
  jurisdiction_code?: 'TZ_MAINLAND' | 'TZ_ZANZIBAR';

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_to?: string;

  @Matches(/\S/)
  @MaxLength(300)
  authority_reference: string;

  @IsInt()
  @Min(1)
  @Max(6)
  ordinary_days_per_week: number;

  @IsInt()
  @Min(7)
  @Max(365)
  severance_days_per_year: number;

  @IsInt()
  @Min(10)
  @Max(100)
  severance_max_years: number;

  @Matches(money)
  protected_net: string;

  @Matches(/^\d{1,3}(\.\d{1,4})?$/)
  recovery_max_percent: string;

  @IsObject()
  components: Partial<
    Record<FinalEarning | 'LOAN' | 'ADVANCE' | 'NOTICE_RECOVERY', string>
  >;

  @IsBoolean()
  allow_independent: boolean;

  @IsOptional()
  @IsBoolean()
  require_entitlement_review?: boolean;

  @IsOptional()
  @IsBoolean()
  calculate_zanzibar_redundancy_severance?: boolean;

  @IsOptional()
  @IsBoolean()
  require_service_certificate_delivery?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(30)
  payment_reminder_days?: number;
}

export class ZanzibarSettlementReviewDto {
  @IsOptional()
  @Matches(money)
  severance_amount?: string;

  @IsOptional()
  @Matches(money)
  daily_basic_wage?: string;

  @IsOptional()
  @Matches(money)
  annual_leave_due?: string;

  @IsOptional()
  @Matches(/^\d{1,3}(\.\d{1,2})?$/)
  annual_leave_days_due?: string;

  @IsOptional()
  @Matches(money)
  annual_leave_daily_pay?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(730)
  notice_shortfall_days?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(730)
  verified_notice_days?: number;

  @Matches(/\S/)
  @MaxLength(160)
  evidence_reference: string;
}

export class FinalSettlementEarningDto {
  @IsIn(
    finalEarnings.filter(
      (kind) => !['LEAVE', 'NOTICE', 'SEVERANCE'].includes(kind),
    ),
  )
  kind: FinalEarning;

  @Matches(money)
  amount: string;

  @Matches(/\S/)
  @MaxLength(160)
  title: string;

  @Matches(/\S/)
  @MaxLength(160)
  reference: string;
}

export class StatutoryExitLeaveReviewDto {
  @IsInt()
  @Min(1)
  leave_type_id: number;

  @IsInt()
  @Min(0)
  @Max(366)
  entitled_work_days: number;

  @Matches(/^\d{1,3}(\.\d{1,2})?$/)
  used_or_prepaid_days: string;

  @Matches(/\S/)
  @MaxLength(160)
  evidence_reference: string;
}

export class ExitEntitlementReviewDto {
  @IsIn(['DUE', 'NOT_DUE'])
  transport: 'DUE' | 'NOT_DUE';

  @IsIn(['DUE', 'NOT_DUE'])
  employer_gratuity: 'DUE' | 'NOT_DUE';

  @Matches(/\S/)
  @MaxLength(320)
  evidence_reference: string;
}

export class ExitPayeeDto {
  @Matches(/\S/)
  @MaxLength(160)
  name: string;

  @Matches(/\S/)
  @MaxLength(160)
  authority_reference: string;
}

export class PrepareFinalSettlementDto {
  @IsInt()
  @Min(1)
  period_id: number;

  @IsIn(settlementRoutes)
  route: FinalSettlementRoute;

  @IsIn(separationReasons)
  reason: SeparationReason;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  due_date: string;

  @Matches(/\S/)
  @MaxLength(320)
  employment_evidence: string;

  @IsOptional()
  @IsIn(['DAILY', 'WEEKLY', 'MONTHLY'])
  notice_wage_basis?: 'DAILY' | 'WEEKLY' | 'MONTHLY';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(730)
  agreed_notice_days?: number;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(320)
  retirement_evidence?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => ExitEntitlementReviewDto)
  entitlement_review?: ExitEntitlementReviewDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => ExitPayeeDto)
  authorized_payee?: ExitPayeeDto;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(80)
  prior_payroll_reference?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => StatutoryExitLeaveReviewDto)
  statutory_annual_leave?: StatutoryExitLeaveReviewDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => ZanzibarSettlementReviewDto)
  zanzibar_review?: ZanzibarSettlementReviewDto;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(160)
  external_pension_reference?: string;

  @IsOptional()
  @IsBoolean()
  refused_reasonable_alternative?: boolean;

  @IsOptional()
  @IsIn(['EMPLOYER_PAY', 'EMPLOYEE_RECOVERY', 'REVIEWED_EXEMPTION'])
  notice_treatment?:
    | 'EMPLOYER_PAY'
    | 'EMPLOYEE_RECOVERY'
    | 'REVIEWED_EXEMPTION';

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(320)
  notice_evidence?: string;

  @IsOptional()
  @Matches(money)
  notice_amount?: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(320)
  recovery_authority?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => FinalSettlementEarningDto)
  earnings?: FinalSettlementEarningDto[];
}

export class FinalSettlementDecisionDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @Matches(/\S/)
  @MaxLength(300)
  reason: string;
}

export class PensionReferralDto {
  @IsInt()
  @Min(0)
  expected_version: number;

  @IsIn(['NSSF', 'PSSSF', 'ZSSF', 'OTHER'])
  scheme: 'NSSF' | 'PSSSF' | 'ZSSF' | 'OTHER';

  @IsIn(['REFERRED', 'ACKNOWLEDGED', 'CLOSED'])
  status: 'REFERRED' | 'ACKNOWLEDGED' | 'CLOSED';

  @Matches(/\S/)
  @MaxLength(160)
  reference: string;

  @Matches(/\S/)
  @MaxLength(300)
  note: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  event_on?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  follow_up_on?: string;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(160)
  fund_reference?: string;

  @IsOptional()
  @IsIn(['ACCEPTED', 'RETURNED', 'DECLINED', 'WITHDRAWN'])
  outcome?: 'ACCEPTED' | 'RETURNED' | 'DECLINED' | 'WITHDRAWN';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  document_ids?: number[];
}

export class FinalSettlementPaymentDto {
  @IsIn(['PAYMENT', 'FAILURE', 'REVERSAL'])
  kind: 'PAYMENT' | 'FAILURE' | 'REVERSAL';

  @Matches(money)
  amount: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  paid_on: string;

  @Matches(/\S/)
  @MaxLength(150)
  reference: string;

  @Matches(/\S/)
  @MaxLength(500)
  evidence: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  reverses_id?: number;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(160)
  payee_authority_reference?: string;
}

export class ExitServiceCertificateDeliveryDto {
  @IsInt()
  @Min(1)
  document_id: number;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  signed_on: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  delivered_on: string;

  @Matches(/\S/)
  @MaxLength(300)
  delivery_reference: string;
}
