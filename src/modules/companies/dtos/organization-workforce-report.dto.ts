import { IsDateString, IsOptional, Matches } from 'class-validator';

export enum OrganizationWorkforceExportFormat {
  CSV = 'csv',
  XLSX = 'xlsx',
  PDF = 'pdf',
}

export class OrganizationWorkforceReportDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date_from: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date_to: string;

  @IsOptional()
  @Matches(/^[1-9]\d{0,9}(,[1-9]\d{0,9})*$/)
  company_ids?: string;
}
