import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Min } from 'class-validator';

export const developmentAreas = [
  'all',
  'kpi',
  'performance',
  'recognition',
  'rewards',
  'training',
] as const;
export type DevelopmentArea = (typeof developmentAreas)[number];

export const developmentPermissions = [
  'kpi:administer',
  'kpi:manage',
  'kpi:read',
  'engagement:read',
  'engagement:finance',
  'training:manage',
  'training:approve',
  'training:verify',
  'training:certify',
  'training:budget',
  'training:export',
];

export class DevelopmentOverviewDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) from: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) to: string;
  @IsOptional() @IsIn(developmentAreas) area?: DevelopmentArea;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) companyId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) branchId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) departmentId?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) employeeId?: number;
  @IsOptional() @Matches(/^[a-zA-Z_]{1,30}$/) status?: string;
}
