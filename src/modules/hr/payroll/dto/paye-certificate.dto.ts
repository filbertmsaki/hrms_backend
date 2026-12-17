import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class PayeCertificatePeriodDto {
  @IsInt()
  @Min(1900)
  @Max(2199)
  year: number;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  through?: string;
}

export class PreparePayeCertificateDto extends PayeCertificatePeriodDto {
  @Matches(/\S/)
  @MaxLength(100)
  reference: string;

  @Matches(/\S/)
  @MaxLength(300)
  authority_reference: string;

  @Matches(/^[A-Za-z0-9+/]+={0,2}$/)
  @MaxLength(1_400_000)
  pdf_base64: string;

  @Matches(/^[a-f0-9]{64}$/)
  evidence_hash: string;
}

export class DecidePayeCertificateDto {
  @IsIn(['ISSUE', 'REJECT'])
  action: 'ISSUE' | 'REJECT';
}

export class ServePayeCertificateDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  served_on: string;

  @Matches(/\S/)
  @MaxLength(300)
  reference: string;
}
