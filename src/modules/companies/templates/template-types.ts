/**
 * active: the configuration is ready to use (a curated company pack such as
 *         Alliance, whose values HR has already approved).
 * draft:  the configuration is created inactive / unverified for HR to review
 *         and activate (every company created in the application).
 */
export type TemplateMode = 'active' | 'draft';

export interface TemplateCompany {
  id: number;
  name: string;
}

export interface TemplateOptions {
  mode: TemplateMode;
  log: (scope: string, message: string) => void;
  /** Skip side effects outside the database (avatar files) during a dry run. */
  dryRun?: boolean;
  overrides?: CompanyTemplateOverrides;
}

/** Values a company pack may change; anything not listed keeps the template default. */
export interface CompanyTemplateOverrides {
  attendance?: {
    policyName?: string;
    timetableDescription?: string;
    officeScheduleOnly?: boolean;
  };
  payroll?: {
    /** Seeds the payroll settings' employer sector (active mode only). */
    employerSector?: 'PUBLIC' | 'PRIVATE';
  };
}

export const DRAFT_REVIEW_PREFIX = 'DRAFT - HR/legal review required. ';
