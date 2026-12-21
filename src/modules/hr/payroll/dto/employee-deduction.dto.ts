import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Base64FileDto } from '../../../files/dtos/base64-file.dto';

export class DraftDeductionCategoryDto {
  @IsOptional()
  @Matches(/\S/)
  @MaxLength(300)
  pre_tax_authority?: string;
  @IsOptional()
  @IsIn(['WRITTEN_AUTHORITY', 'WRITTEN_DEBT', 'LOSS_DAMAGE'])
  legal_basis?: 'WRITTEN_AUTHORITY' | 'WRITTEN_DEBT' | 'LOSS_DAMAGE';

  @IsOptional()
  @IsBoolean()
  requires_acknowledgment?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(90)
  challenge_days?: number;

  @Matches(/^[A-Z][A-Z0-9_.-]{1,39}$/)
  code: string;

  @Matches(/\S/)
  @MaxLength(150)
  name: string;

  @Matches(/\S/)
  @MaxLength(2000)
  description: string;

  @Matches(/^[A-Z0-9][A-Z0-9_.-]{0,39}$/)
  component_code: string;

  @Matches(/\S/)
  @MaxLength(300)
  authority_reference: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_from: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  effective_to?: string;

  @IsIn(['FIXED', 'PERCENTAGE'])
  calculation: 'FIXED' | 'PERCENTAGE';

  @IsOptional()
  @Matches(/^\d{1,3}(\.\d{1,4})?$/)
  percentage?: string;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  period_maximum: string;

  @Matches(/^\d{1,3}(\.\d{1,4})?$/)
  aggregate_percent: string;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  protected_net: string;

  @IsInt()
  @Min(1)
  @Max(10000)
  priority: number;

  @IsBoolean()
  requires_document: boolean;

  @IsBoolean()
  requires_consent: boolean;

  @IsBoolean()
  carry_forward: boolean;
}

export class DeductionLossReviewDto {
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  actual_loss: string;

  @Matches(/\S/)
  @MaxLength(1000)
  findings: string;

  @Matches(/\S/)
  @MaxLength(1000)
  calculation: string;
}

export class SaveDeductionLossReviewDto extends DeductionLossReviewDto {
  @IsInt()
  @Min(1)
  expected_version: number;
}

export class DraftEmployeeDeductionDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @IsInt()
  @Min(1)
  category_id: number;

  @IsInt()
  @Min(1)
  initial_period_id: number;

  @Matches(/\S/)
  @MaxLength(100)
  reference: string;

  @Matches(/\S/)
  @MaxLength(2000)
  reason: string;

  @Matches(/^[A-Z]{3}$/)
  currency: string;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount: string;

  @IsOptional()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  installment_amount?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  evidence_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  consent_id?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => DeductionLossReviewDto)
  loss_review?: DeductionLossReviewDto;
}

export class UploadDeductionDocumentDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @IsIn(['EVIDENCE', 'CONSENT'])
  kind: 'EVIDENCE' | 'CONSENT';

  @Matches(/\S/)
  @MaxLength(255)
  title: string;

  @ValidateNested()
  @Type(() => Base64FileDto)
  file: Base64FileDto;
}

export class DecideEmployeeDeductionDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @Matches(/\S/)
  @MaxLength(2000)
  reason: string;
}

export class SubmitDeductionRefundDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  run_id?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  settlement_id?: number;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount: string;

  @Matches(/\S/)
  @MaxLength(300)
  reason: string;
}

export class PayDeductionRefundDto {
  @IsOptional()
  @Matches(/\S/)
  @MaxLength(300)
  tax_correction_reference?: string;

  @IsInt()
  @Min(1)
  expected_version: number;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  paid_on: string;

  @Matches(/\S/)
  @MaxLength(150)
  reference: string;

  @Matches(/\S/)
  @MaxLength(500)
  evidence: string;
}

export class EmployeeDeductionResponseDto {
  @IsIn(['ACKNOWLEDGE', 'DISPUTE'])
  decision: 'ACKNOWLEDGE' | 'DISPUTE';

  @IsInt()
  @Min(1)
  expected_version: number;

  @IsOptional()
  @Matches(/\S/)
  @MaxLength(2000)
  reason?: string;
}

export class UploadRecoveryConsentDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @IsDefined()
  @ValidateNested()
  @Type(() => Base64FileDto)
  file: Base64FileDto;
}

export class RecordRecoveryRepaymentDto {
  @IsOptional()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  reverses_id?: number;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  paid_on: string;

  @Matches(/\S/)
  @MaxLength(100)
  reference: string;

  @Matches(/\S/)
  @MaxLength(500)
  evidence: string;
}

export class AuthorizeProposedRecoveryDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount: string;

  @IsInt()
  @Min(1)
  evidence_id: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  consent_id?: number;

  @IsOptional()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  installment_amount?: string;
}

export class RecoveryInstallmentDto {
  @IsInt()
  @Min(1)
  period_id: number;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount: string;
}

export class ReviseRecoveryScheduleDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(120)
  @Type(() => RecoveryInstallmentDto)
  @ValidateNested({ each: true })
  installments: RecoveryInstallmentDto[];
}

export class TransferDeductionDto {
  @IsInt()
  @Min(1)
  expected_version: number;

  @IsInt()
  @Min(1)
  category_id: number;

  @IsInt()
  @Min(1)
  period_id: number;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  installment_amount: string;

  @Matches(/\S/)
  @MaxLength(1000)
  reason: string;
}

export class DeductionControlsDto {
  @Matches(/^\d{1,3}(\.\d{1,4})?$/)
  aggregate_percent: string;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  protected_net: string;
}

export class DeductionObligationSourceDto {
  @IsIn(['CASE', 'ASSIGNMENT', 'INPUT', 'ENROLLMENT', 'STAFF_FINANCE'])
  source_type: 'CASE' | 'ASSIGNMENT' | 'INPUT' | 'ENROLLMENT' | 'STAFF_FINANCE';

  @Matches(/^[A-Za-z0-9._:-]{1,120}$/)
  source_key: string;
}

export class LinkDeductionObligationsDto {
  @IsInt()
  @Min(1)
  employee_id: number;

  @Matches(/\S/)
  @MaxLength(150)
  obligation_reference: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => DeductionObligationSourceDto)
  owner: DeductionObligationSourceDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => DeductionObligationSourceDto)
  sources: DeductionObligationSourceDto[];
}

export class DeductionPayeeDto {
  @Matches(/^[A-Z0-9][A-Z0-9_.-]{0,39}$/)
  component_code: string;

  @Matches(/\S/)
  @MaxLength(150)
  payee_name: string;

  @Matches(/\S/)
  @MaxLength(150)
  payee_reference: string;

  @IsInt()
  @Min(1)
  @Max(31)
  due_day: number;
}

export class DeductionPaymentEvidenceDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  paid_on: string;

  @Matches(/\S/)
  @MaxLength(150)
  reference: string;

  @Matches(/\S/)
  @MaxLength(500)
  evidence: string;
}

export class DeductionRemittanceItemDto {
  @IsInt()
  @Min(1)
  payable_id: number;

  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  amount: string;
}

export class RecordDeductionRemittanceDto extends DeductionPaymentEvidenceDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => DeductionRemittanceItemDto)
  items: DeductionRemittanceItemDto[];
}
