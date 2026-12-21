import {
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  EmployeeTaxCategory,
  EmployeeTaxResidency,
} from '../../employees/entities/employee-tax-details.entity';
import { ExpectedVersionDto } from './payroll-setup.dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

class EffectivePayrollRecordDto extends ExpectedVersionDto {
  @IsDateString({ strict: true })
  @Matches(DAY)
  effective_from: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DAY)
  effective_to?: string | null;
}

export class EmployeeTaxDetailsDto extends EffectivePayrollRecordDto {
  @IsEnum(EmployeeTaxResidency)
  tax_residency_code: EmployeeTaxResidency;

  @IsEnum(EmployeeTaxCategory)
  employment_tax_category: EmployeeTaxCategory;
}

export class EmployeeStatutoryMembershipDto extends EffectivePayrollRecordDto {
  @Matches(/^[A-Z0-9][A-Z0-9_.-]{0,29}$/)
  scheme_code: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  membership_number?: string | null;
}

export class VerifyEmployeeMembershipDto extends ExpectedVersionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  verification_reference: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  exception_reference?: string | null;

  @IsOptional()
  @Matches(/^\d{1,16}(\.\d{1,2})?$/)
  loan_outstanding?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(DAY)
  loan_balance_as_of?: string;
}

export class EmployeePayrollNumberDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  external_payroll_number?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  expected_external_payroll_number?: string | null;
}
