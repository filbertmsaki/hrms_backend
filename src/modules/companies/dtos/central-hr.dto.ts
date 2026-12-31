import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { OrganizationWorkforceExportFormat } from './organization-workforce-report.dto';

export const centralHrAreas = [
  'kpi',
  'recruitment',
  'training',
  'recognition',
] as const;
export type CentralHrArea = (typeof centralHrAreas)[number];

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CentralHrCompanyQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  company_id?: number;
}

export class CentralHrPageQuery extends CentralHrCompanyQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page?: number;
}

export class CentralHrEmployeeQuery extends CentralHrPageQuery {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class CentralHrReportQuery extends CentralHrPageQuery {
  @IsIn(centralHrAreas)
  area: CentralHrArea;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  date_from: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  date_to: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  status?: string;

  @IsOptional()
  @IsEnum(OrganizationWorkforceExportFormat)
  format?: OrganizationWorkforceExportFormat;
}

export class CentralHrTemplateContent {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  title: string;

  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content: string;

  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(250)
  approval_reference: string;
}

export class PublishCentralHrTemplateDto extends CentralHrTemplateContent {
  @IsIn(centralHrAreas)
  area: CentralHrArea;

  @Matches(/^[A-Z0-9][A-Z0-9_-]{1,39}$/)
  code: string;
}

export class AdoptCentralHrTemplateDto {
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  version_id: number;

  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  revision: number;

  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(250)
  approval_reference: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  title_override?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content_override?: string;
}
