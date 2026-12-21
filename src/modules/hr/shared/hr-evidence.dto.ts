import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export const evidenceCode = /^[A-Z0-9][A-Z0-9_.-]{1,59}$/;

export class HrEvidenceProviderDto {
  @Matches(evidenceCode) code: string;
  @IsIn(['KPI', 'CREDENTIAL']) purpose: 'KPI' | 'CREDENTIAL';
  @IsString() @MaxLength(1000) publicKey: string;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(150) issuerName?: string;
  @IsOptional() @Matches(evidenceCode) connectionCode?: string | null;
}

export class SignedHrEvidenceDto {
  @Matches(evidenceCode) providerCode: string;
  @IsString() @MaxLength(12000) evidence: string;
}
