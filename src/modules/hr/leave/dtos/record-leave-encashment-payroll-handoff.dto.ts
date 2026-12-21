import { Transform, TransformFnParams } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from 'class-validator';

function trimReference(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

export class RecordLeaveEncashmentPayrollHandoffDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  payroll_period_id?: number;
  /** Optional; defaults to LEAVE-ENCASHMENT-<encashment id>. */
  @Transform(({ value }: TransformFnParams) => trimReference(value))
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  /** Free text naming the payroll period HR hands the amount to. */
  @Transform(({ value }: TransformFnParams) => trimReference(value))
  @IsOptional()
  @IsString()
  @MaxLength(30)
  payroll_period_code?: string;

  /** Defaults to the currency of the calculated amount. */
  @Transform(({ value }: TransformFnParams) => trimReference(value))
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  /**
   * Leave empty to use the policy-calculated amount. A different amount is an
   * override: it needs leave_encashment:override_amount and override_reason.
   */
  @Transform(({ value }: TransformFnParams) =>
    value === undefined || value === null || value === ''
      ? undefined
      : Number(value),
  )
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  payable_amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  override_reason?: string;
}

export class ReverseLeaveEncashmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

export class RecordLeaveEncashmentPaymentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  payment_reference: string;

  @IsDateString()
  paid_at: string;

  @IsString()
  @Length(3, 3)
  currency: string;

  @Transform(({ value }: TransformFnParams) => Number(value))
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount: number;
}
