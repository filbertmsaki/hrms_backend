import { EntityManager } from 'typeorm';
import { provisionDefaultAvatarsForCompany } from '../hr/default-avatars/default-avatar-library';
import { initializeCompanyBankDirectory } from '../hr/employees/company-bank-directory';
import {
  claimEmployeeNumberPrefix,
  EMPLOYEE_NUMBER_PREFIX,
} from '../hr/employees/employee-number.service';
import { provisionStandardActivityCategories } from '../hr/work-activities/constants/activity-category-catalog';
import { Permission } from '../permissions/entities/permission.entity';
import { COMPANY_ROLE_SEEDS } from '../roles/company-role-catalog';
import { Role } from '../roles/entities/role.entity';
import { provisionRoleCatalog } from '../roles/provision-role-catalog';
import {
  provisionDefaultAttendanceReportsForCompany,
  resolveDefaultAttendanceReportsConfigFromEnv,
} from '../scheduled-reporting/utils/provision-default-attendance-reports.util';
import { provisionDefaultWorkforceReportPacksForCompany } from '../scheduled-reporting/utils/provision-default-workforce-report-packs.util';
import {
  provisionAttendancePolicy,
  provisionShifts,
  provisionTimetable,
} from './templates/attendance';
import {
  provisionLeavePolicy,
  provisionLeaveTypes,
  provisionLeaveWorkflow,
} from './templates/leave';
import { provisionFinanceProducts } from './templates/finance-products';
import { provisionPayroll } from './templates/payroll';
import {
  CompanyTemplateOverrides,
  TemplateCompany,
  TemplateMode,
  TemplateOptions,
} from './templates/template-types';
import {
  provisionTzHolidays,
  provisionTzStatutoryLeaveDrafts,
} from './templates/tz';
import {
  provisionOffboardingWorkflow,
  provisionOnboardingWorkflow,
  provisionProbationPolicy,
} from './templates/workflows';

export type { CompanyTemplateOverrides, TemplateMode };

export interface CompanyInitializationOptions {
  /** active for a curated company pack, draft for companies created in the app. */
  mode: TemplateMode;
  /** Only TZ-MAINLAND is available today. */
  jurisdiction?: 'TZ-MAINLAND';
  overrides?: CompanyTemplateOverrides;
  /** Created only when given; otherwise HR configures numbering in the app. */
  employeeNumberPrefix?: string;
  dryRun?: boolean;
  log?: (scope: string, message: string) => void;
}

/**
 * Gives one company its copy of the default configuration. Every step only
 * inserts what is missing, matched on the company's own natural keys
 * (company_id + code or name), so it is safe to repeat and never overwrites
 * configuration the company has changed. Run it inside the caller's
 * transaction.
 */
export async function initializeCompany(
  manager: EntityManager,
  company: TemplateCompany,
  options: CompanyInitializationOptions,
): Promise<void> {
  const template: TemplateOptions = {
    mode: options.mode,
    overrides: options.overrides,
    dryRun: options.dryRun,
    log: options.log ?? (() => undefined),
  };
  const log = template.log;

  // Company basics, always active.
  await initializeCompanyBankDirectory(manager, company.id);
  await provisionRoleCatalog(
    manager.getRepository(Role),
    manager.getRepository(Permission),
    COMPANY_ROLE_SEEDS,
    company.id,
  );
  log(
    'CompanyRoles',
    `Ensured ${COMPANY_ROLE_SEEDS.length} company roles for "${company.name}" (existing roles left unchanged)`,
  );
  if (options.employeeNumberPrefix) {
    await provisionEmployeeNumbering(
      manager,
      company,
      options.employeeNumberPrefix,
      log,
    );
  }
  await provisionStandardActivityCategories(manager, company.id);

  // Configuration templates (inactive drafts in draft mode).
  await provisionLeaveTypes(manager, company, template);
  await provisionLeavePolicy(manager, company, template);
  await provisionLeaveWorkflow(manager, company, template);
  await provisionShifts(manager, company, template);
  await provisionTimetable(manager, company, template);
  await provisionAttendancePolicy(manager, company, template);
  await provisionOnboardingWorkflow(manager, company, template);
  await provisionOffboardingWorkflow(manager, company, template);
  await provisionProbationPolicy(manager, company, template);
  // Holidays before payroll: the payroll calendar moves pay dates off them.
  await provisionTzHolidays(manager, company, template);
  await provisionPayroll(manager, company, template);
  await provisionFinanceProducts(manager, company, template);

  // Tanzania jurisdiction pack.
  await provisionTzStatutoryLeaveDrafts(manager, company, template);

  // Assets and reports.
  const avatars = await provisionDefaultAvatarsForCompany(manager, company.id, {
    writeFiles: !options.dryRun,
  });
  log(
    'DefaultAvatars',
    `Created ${avatars.created} new default avatars (${avatars.existing} already existed, left unchanged)`,
  );
  await provisionDefaultAttendanceReportsForCompany(
    manager,
    company.id,
    resolveDefaultAttendanceReportsConfigFromEnv(),
  );
  await provisionDefaultWorkforceReportPacksForCompany(manager, company.id);
  log(
    'Reports',
    `Ensured default attendance and workforce report templates for "${company.name}"`,
  );
}

async function provisionEmployeeNumbering(
  manager: EntityManager,
  company: TemplateCompany,
  configuredPrefix: string,
  log: (scope: string, message: string) => void,
): Promise<void> {
  const prefix = configuredPrefix.toUpperCase();
  if (!EMPLOYEE_NUMBER_PREFIX.test(prefix)) {
    throw new Error(`Invalid employee number prefix for ${company.name}`);
  }
  const [existing] = await manager.query<{ prefix: string | null }[]>(
    'SELECT prefix FROM employee_number_sequences WHERE company_id=$1 FOR UPDATE',
    [company.id],
  );
  if (existing?.prefix) return;
  await claimEmployeeNumberPrefix(manager, company.id, prefix);
  await manager.query(
    `INSERT INTO employee_number_sequences (company_id,prefix) VALUES ($1,$2)
     ON CONFLICT (company_id) DO UPDATE SET prefix=excluded.prefix,updated_at=now()
     WHERE employee_number_sequences.prefix IS NULL`,
    [company.id, prefix],
  );
  log(
    'EmployeeNumberSequence',
    `Configured employee numbering for "${company.name}"`,
  );
}
