import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';

export const payrollReportViews = [
  'REGISTER',
  'COST',
  'UNPAID',
  'VARIANCE',
  'MOVEMENTS',
] as const;

export class PayrollReportWorkspaceDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  company_ids: number[];

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date_from: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date_to: string;

  @IsIn(payrollReportViews)
  view: (typeof payrollReportViews)[number];

  @IsOptional()
  @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;

  @IsOptional()
  @IsIn(['CSV', 'XLSX'])
  format?: 'CSV' | 'XLSX';
}
