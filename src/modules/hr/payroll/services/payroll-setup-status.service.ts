import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { activeRoleAssignmentSql } from '../../../../common/utils/access-grants.util';
import { CompanyUserRole } from '../../../companies/entities/company-user-role.entity';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Branch } from '../../branches/entities/branch.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import {
  PayrollAccountingMapping,
  PayrollGlAccount,
} from '../entities/payroll-accounting.entities';
import {
  PayrollApprovalLevel,
  PayrollApprovalWorkflow,
} from '../entities/payroll-approval.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  EmployeeTaxCategory,
  EmployeeTaxResidency,
} from '../../employees/entities/employee-tax-details.entity';
import {
  payeCoverageOverlaps,
  pensionFundJurisdiction,
  statutorySkipReason,
} from './statutory-calculator';
import { resolveEarningRules } from './payroll-earning-rules';
import { gradeOn, loadGradeCatalog } from './payroll-grade-timeline';
import {
  loadPayrollPolicyTimeline,
  payrollPolicyOn,
} from './payroll-policy-timeline';
import {
  SalaryStructure,
  SalaryStructureLine,
} from '../entities/salary-structure.entities';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
} from '../entities/statutory.entities';
import { PAYROLL_POLICY_KEYS } from '../payroll-policy-catalog';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollApprovalWorkflowTypeEnum,
  PayrollApproverTypeEnum,
  PayrollCalendarStatusEnum,
  PayrollPostingEventEnum,
  PayrollRecordStatusEnum,
  PayrollSettingsStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryStructureStatusEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';
import { isoDay } from './payroll-setup.helpers';
import { isSubmonthly } from './payroll-statutory-pay-cycle';
import {
  normalizePayrollJurisdiction,
  schemeMatchesPayrollJurisdiction,
} from './payroll-paye-jurisdiction';
import type { SubmonthlyFrequency } from './statutory-calculator';
import {
  approvalProblems,
  type ApprovalLevelInput,
  type ApprovalMembersByLevel,
} from './enrollment-approval';

const payrollDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Dar_es_Salaam',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function containsDate(from: string, to: string | null, targetDate: string) {
  return from <= targetDate && (!to || to >= targetDate);
}

export type PayrollSetupStep = {
  key: string;
  title: string;
  complete: boolean;
  issues: string[];
  warnings: string[];
  summary: Record<string, number | string | boolean | null>;
};

/** Payroll → Setup overview: what is done and what blocks each step. */
@Injectable()
export class PayrollSetupStatusService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
  ) {}

  status(
    actor: AuthenticatedUser,
    targetDate?: string,
    calendarId?: number,
    manager?: EntityManager,
    branchJurisdiction?: string,
  ) {
    return this.statusForCompany(
      this.hrAccessService.ensureActorCompanyId(actor),
      targetDate,
      calendarId,
      manager,
      branchJurisdiction,
    );
  }

  async statusForCompany(
    companyId: number,
    targetDate = payrollDate.format(new Date()),
    calendarId?: number,
    manager = this.dataSource.manager,
    branchJurisdiction?: string,
  ) {
    const parsed = new Date(`${targetDate}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(targetDate) ||
      Number.isNaN(parsed.getTime()) ||
      isoDay(parsed) !== targetDate
    ) {
      throw new BadRequestException('Enter a valid payroll date (YYYY-MM-DD).');
    }
    const repo = <T extends object>(entity: new () => T) =>
      manager.getRepository(entity);

    const [
      settings,
      calendars,
      periods,
      schemes,
      versions,
      components,
      gradeCatalog,
      structures,
      policies,
      mappings,
      accounts,
      workflow,
      activeEnrollments,
      branches,
    ] = await Promise.all([
      repo(PayrollSettings).findOneBy({ companyId }),
      repo(PayrollCalendar).find({ where: { companyId } }),
      repo(PayrollPeriod).find({ where: { companyId } }),
      repo(StatutoryScheme).find({ where: { companyId } }),
      repo(StatutorySchemeVersion).find({ where: { companyId } }),
      repo(SalaryComponent)
        .find({ where: { companyId } })
        .then((rows) => resolveEarningRules(manager, rows, targetDate)),
      loadGradeCatalog(manager, companyId),
      repo(SalaryStructure).find({ where: { companyId } }),
      loadPayrollPolicyTimeline(
        manager,
        companyId,
        PAYROLL_POLICY_KEYS,
        targetDate,
      ),
      repo(PayrollAccountingMapping).find({ where: { companyId } }),
      repo(PayrollGlAccount).find({ where: { companyId } }),
      repo(PayrollApprovalWorkflow).findOneBy({
        companyId,
        workflowType: PayrollApprovalWorkflowTypeEnum.EMPLOYEE_ENROLLMENT,
      }),
      repo(EmployeePayrollEnrollment).count({
        where: {
          companyId,
          status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
        },
      }),
      branchJurisdiction
        ? Promise.resolve<Branch[]>([])
        : repo(Branch).find({
            where: { company_id: companyId, status: 'active' },
            select: { id: true, statutory_jurisdiction_code: true },
          }),
    ]);
    const levels = workflow
      ? await repo(PayrollApprovalLevel).find({
          where: { companyId, workflowId: workflow.id },
          order: { levelOrder: 'ASC' },
        })
      : [];
    const runWorkflow = settings?.payrollApprovalRequired
      ? await repo(PayrollApprovalWorkflow).findOne({
          where: {
            companyId,
            workflowType: PayrollApprovalWorkflowTypeEnum.PAYROLL_RUN,
            isActive: true,
          },
          relations: { levels: true },
        })
      : null;

    const steps: PayrollSetupStep[] = [];

    // 1. General settings
    steps.push(
      step('general', 'General settings', {
        issues: [
          ...(!settings ? ['General settings have not been saved.'] : []),
          ...(settings && settings.status !== PayrollSettingsStatusEnum.ACTIVE
            ? ['General settings are saved but not activated.']
            : []),
          ...(settings && !settings.employerSector
            ? [
                'Select the employer sector to apply the correct pension scheme.',
              ]
            : []),
        ],
        summary: {
          status: settings?.status ?? null,
          currency: settings?.currency ?? null,
          employer_sector: settings?.employerSector ?? null,
          payment_day: settings?.paymentDay ?? null,
          cutoff_day: settings?.cutoffDay ?? null,
          allow_self_approval: settings?.allowSelfApproval ?? false,
        },
      }),
    );

    // 2. Calendars
    const activeCalendars = calendars.filter(
      (item) => item.status === PayrollCalendarStatusEnum.ACTIVE,
    );
    const defaultCalendar = activeCalendars.find((item) => item.isDefault);
    const selectedCalendar =
      calendarId === undefined
        ? defaultCalendar
        : activeCalendars.find((item) => item.id === calendarId);
    const targetPeriod = periods.find(
      (item) =>
        item.calendarId === selectedCalendar?.id &&
        containsDate(item.startDate, item.endDate, targetDate),
    );
    steps.push(
      step('calendars', 'Payroll calendars', {
        issues: [
          ...(!activeCalendars.length
            ? ['No active payroll calendar to assign employees to.']
            : []),
          ...(!defaultCalendar &&
          calendarId === undefined &&
          activeCalendars.length
            ? ['Set an active default payroll calendar.']
            : []),
          ...(!selectedCalendar && calendarId !== undefined
            ? ['The selected payroll calendar is missing or inactive.']
            : []),
          ...(selectedCalendar &&
          (!containsDate(
            selectedCalendar.startDate,
            selectedCalendar.endDate,
            targetDate,
          ) ||
            !targetPeriod)
            ? [
                `Calendar ${selectedCalendar.code} has no payroll period covering ${targetDate}.`,
              ]
            : []),
        ],
        summary: {
          calendars: calendars.length,
          active: activeCalendars.length,
          periods: periods.length,
          selected_calendar: selectedCalendar?.code ?? null,
          target_period: targetPeriod?.name ?? null,
        },
      }),
    );

    // 3. Statutory
    const branchJurisdictions = new Set(
      (branchJurisdiction
        ? [branchJurisdiction]
        : [
            settings?.jurisdictionCode,
            ...branches.map((branch) =>
              normalizePayrollJurisdiction(branch.statutory_jurisdiction_code),
            ),
          ]
      ).filter((jurisdiction): jurisdiction is string => !!jurisdiction),
    );
    const jurisdictionSchemes = schemes.filter((scheme) =>
      schemeMatchesPayrollJurisdiction(
        scheme,
        settings?.jurisdictionCode,
        branchJurisdictions,
      ),
    );
    const jurisdictionSchemeIds = new Set(
      jurisdictionSchemes.map(({ id }) => id),
    );
    const pending = versions.filter(
      (version) =>
        jurisdictionSchemeIds.has(version.schemeId) &&
        version.status === StatutoryVersionStatusEnum.PENDING_APPROVAL,
    );
    const frequency = selectedCalendar?.frequency;
    const submonthlyFrequency =
      frequency && isSubmonthly(frequency) ? frequency : undefined;
    const statutory = statutoryReadiness(
      settings,
      jurisdictionSchemes,
      versions,
      submonthlyFrequency && targetPeriod
        ? targetPeriod.paymentDate
        : targetDate,
      submonthlyFrequency,
      branchJurisdictions,
      branchJurisdiction ?? settings?.jurisdictionCode,
    );
    const incomeRules = statutory.readyVersions.filter(
      ({ scheme }) => scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX,
    );
    const payeGaps = [...branchJurisdictions].flatMap((jurisdiction) =>
      Object.values(EmployeeTaxResidency).flatMap((taxResidencyCode) =>
        Object.values(EmployeeTaxCategory).flatMap((employmentTaxCategory) => {
          const matching = incomeRules.filter(
            ({ scheme, version }) =>
              scheme.jurisdictionCode === jurisdiction &&
              !statutorySkipReason(
                {
                  schemeCode: scheme.code,
                  schemeType: scheme.schemeType,
                  applicability: version.applicability,
                  eligibilityRules: version.eligibilityRules,
                },
                {
                  memberships: [],
                  loanBeneficiary: false,
                  taxResidencyCode,
                  employmentTaxCategory,
                  employerSector: settings?.employerSector,
                },
              ),
          );
          const ambiguous = matching.some(({ version }, index) =>
            matching
              .slice(index + 1)
              .some(({ version: other }) =>
                payeCoverageOverlaps(
                  version.eligibilityRules,
                  other.eligibilityRules,
                ),
              ),
          );
          return matching.length && !ambiguous
            ? []
            : [
                `${jurisdiction} · ${taxResidencyCode} / ${employmentTaxCategory}: ${ambiguous ? 'multiple PAYE rules apply' : 'no approved PAYE rule'}.`,
              ];
        }),
      ),
    );
    steps.push(
      step('statutory', 'Statutory configuration', {
        issues: statutory.issues,
        warnings: [
          ...statutory.warnings,
          ...payeGaps,
          ...(pending.length
            ? [`${pending.length} statutory version(s) await approval.`]
            : []),
        ],
        summary: {
          schemes: jurisdictionSchemes.length,
          approved_effective: statutory.readyVersions.length,
          pending_approval: pending.length,
        },
      }),
    );

    // 4. Components
    const activeComponents = components.filter(
      (item) => item.status === PayrollRecordStatusEnum.ACTIVE,
    );
    const componentByCode = new Map(
      activeComponents.map((component) => [component.code, component]),
    );
    const incomeTaxSchemeCodes = new Set(
      schemes
        .filter(
          (scheme) => scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX,
        )
        .map((scheme) => scheme.code),
    );
    const hasBasic = activeComponents.some(
      (item) =>
        item.code === 'BASIC' &&
        item.category === SalaryComponentCategoryEnum.EARNING &&
        item.calculationMethod ===
          SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC,
    );
    const statutoryLinks = statutory.readyVersions.flatMap(
      ({ scheme, version }) => {
        const usableLink = (
          code: string | null,
          category: SalaryComponentCategoryEnum,
        ) => {
          const component = code ? componentByCode.get(code) : undefined;
          return (
            component?.category === category &&
            (component.statutorySchemeCode === scheme.code ||
              (category === SalaryComponentCategoryEnum.DEDUCTION &&
                scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
                incomeTaxSchemeCodes.has(component.statutorySchemeCode ?? '')))
          );
        };
        const employeeShare =
          version.calculationMethod ===
            StatutoryCalculationMethodEnum.PROGRESSIVE ||
          Number(version.employeeRate) > 0;
        return [
          ...(employeeShare &&
          !usableLink(
            scheme.employeeComponentCode,
            SalaryComponentCategoryEnum.DEDUCTION,
          )
            ? [`Link ${scheme.code} to an active employee deduction component.`]
            : []),
          ...(Number(version.employerRate) > 0 &&
          !usableLink(
            scheme.employerComponentCode,
            SalaryComponentCategoryEnum.EMPLOYER_CONTRIBUTION,
          )
            ? [
                `Link ${scheme.code} to an active employer contribution component.`,
              ]
            : []),
        ];
      },
    );
    steps.push(
      step('components', 'Salary components', {
        issues: [
          ...(!hasBasic
            ? ['No employee-specific earning (Basic Salary) exists.']
            : []),
          ...statutoryLinks,
        ],
        summary: {
          active: activeComponents.length,
          earnings: activeComponents.filter(
            (item) => item.category === SalaryComponentCategoryEnum.EARNING,
          ).length,
          deductions: activeComponents.filter(
            (item) => item.category === SalaryComponentCategoryEnum.DEDUCTION,
          ).length,
          employer_contributions: activeComponents.filter(
            (item) =>
              item.category ===
              SalaryComponentCategoryEnum.EMPLOYER_CONTRIBUTION,
          ).length,
        },
      }),
    );

    // 5. Grades
    const activeGrades = gradeCatalog.grades.filter(
      (item) =>
        gradeOn(gradeCatalog, item.id, targetDate)?.status ===
        PayrollRecordStatusEnum.ACTIVE,
    );
    steps.push(
      step('grades', 'Salary grades', {
        issues: activeGrades.length ? [] : ['No active salary grade.'],
        summary: { active: activeGrades.length },
      }),
    );

    // 6. Structures
    const activeStructures = structures.filter(
      (item) =>
        (item.status === SalaryStructureStatusEnum.ACTIVE ||
          item.status === SalaryStructureStatusEnum.RETIRED) &&
        containsDate(item.effectiveFrom, item.effectiveTo, targetDate),
    );
    const lines = activeStructures.length
      ? await repo(SalaryStructureLine).find({
          where: {
            companyId,
            structureId: In(activeStructures.map(({ id }) => id)),
          },
        })
      : [];
    const activeGradeIds = new Set(activeGrades.map(({ id }) => id));
    const activeComponentIds = new Set(activeComponents.map(({ id }) => id));
    const structureProblems = activeStructures.flatMap((structure) => {
      const structureLines = lines.filter(
        (line) => line.structureId === structure.id,
      );
      return [
        ...(structure.salaryGradeId &&
        !activeGradeIds.has(structure.salaryGradeId)
          ? [`${structure.code} is assigned to an inactive salary grade.`]
          : []),
        ...(settings && structure.currency !== settings.currency
          ? [
              `${structure.code} has a different currency from General settings.`,
            ]
          : []),
        ...(structureLines.filter(
          (line) =>
            line.calculationMethod ===
            SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC,
        ).length !== 1 ||
        structureLines.some((line) => !activeComponentIds.has(line.componentId))
          ? [
              `${structure.code} needs one basic salary line and active components.`,
            ]
          : []),
      ];
    });
    steps.push(
      step('structures', 'Salary structures', {
        issues: activeStructures.length
          ? structureProblems
          : [`No approved salary structure is effective on ${targetDate}.`],
        warnings: structures.some(
          (item) => item.status === SalaryStructureStatusEnum.PENDING_APPROVAL,
        )
          ? ['Some salary structures await approval.']
          : [],
        summary: {
          structures: new Set(structures.map((item) => item.code)).size,
          active: activeStructures.length,
          pending_approval: structures.filter(
            (item) =>
              item.status === SalaryStructureStatusEnum.PENDING_APPROVAL,
          ).length,
        },
      }),
    );

    // 7. Policies
    const missing = PAYROLL_POLICY_KEYS.filter(
      (key) => !payrollPolicyOn(policies, key, targetDate),
    );
    steps.push(
      step('policies', 'Payroll policies', {
        issues: missing.length
          ? [
              `Activate policies effective on ${targetDate}: ${missing.join(', ')}.`,
            ]
          : [],
        summary: {
          configured: PAYROLL_POLICY_KEYS.length - missing.length,
          total: PAYROLL_POLICY_KEYS.length,
        },
      }),
    );

    // 8. Accounting & approvals
    const activeAccounts = new Set(
      accounts
        .filter((account) => account.status === PayrollRecordStatusEnum.ACTIVE)
        .map(({ id }) => id),
    );
    const validMappings = mappings.filter(
      (mapping) =>
        mapping.debitAccountId !== mapping.creditAccountId &&
        activeAccounts.has(mapping.debitAccountId) &&
        activeAccounts.has(mapping.creditAccountId),
    );
    const mappedComponentIds = new Set(
      validMappings
        .filter(
          (item) => item.postingEvent === PayrollPostingEventEnum.COMPONENT,
        )
        .map((item) => item.componentId),
    );
    const unmapped = activeComponents.filter(
      (item) => !mappedComponentIds.has(item.id),
    );
    const netMapped = validMappings.some(
      (item) =>
        item.postingEvent === PayrollPostingEventEnum.NET_SALARY_PAYMENT,
    );
    const workflowIssues =
      workflow?.isActive && levels.length
        ? approvalProblems(
            await loadActiveApprovalMembers(manager, companyId, levels),
            settings?.allowSelfApproval === true,
          )
        : [];
    steps.push(
      step('accounting', 'Accounting & approvals', {
        issues: [
          ...(unmapped.length
            ? [
                `${unmapped.length} active components have no GL mapping (${unmapped
                  .map((item) => item.code)
                  .join(', ')}).`,
              ]
            : []),
          ...(!netMapped ? ['The net salary payment is not mapped.'] : []),
          ...(settings?.payrollApprovalRequired &&
          !runWorkflow?.levels.some(({ name }) => name === 'Approval')
            ? ['Assign a payroll approver, as required by General Settings.']
            : []),
        ],
        warnings: workflowIssues,
        summary: {
          mapped_components: mappedComponentIds.size,
          unmapped_components: unmapped.length,
          approval_levels: levels.length,
        },
      }),
    );

    return {
      complete: steps.every((item) => item.complete),
      target_date: targetDate,
      completed_steps: steps.filter((item) => item.complete).length,
      steps,
      summary: { active_enrollments: activeEnrollments },
    };
  }
}

function step(
  key: string,
  title: string,
  args: {
    issues: string[];
    warnings?: string[];
    summary: PayrollSetupStep['summary'];
  },
) {
  return {
    key,
    title,
    complete: args.issues.length === 0,
    issues: args.issues,
    warnings: args.warnings ?? [],
    summary: args.summary,
  };
}

export function statutoryReadiness(
  settings: PayrollSettings | null,
  schemes: StatutoryScheme[],
  versions: StatutorySchemeVersion[],
  targetDate: string,
  frequency?: SubmonthlyFrequency,
  branchJurisdictions: ReadonlySet<string> = new Set(
    settings?.jurisdictionCode ? [settings.jurisdictionCode] : [],
  ),
  requiredPensionJurisdiction = settings?.jurisdictionCode,
) {
  const issues: string[] = [];
  const warnings: string[] = [];
  const readyVersions: Array<{
    scheme: StatutoryScheme;
    version: StatutorySchemeVersion;
  }> = [];
  const requiredCodes = new Set<string>();
  if (settings?.jurisdictionCode === 'TZ_MAINLAND') {
    requiredCodes.add('SDL');
    requiredCodes.add('WCF');
  } else if (settings?.jurisdictionCode === 'TZ_ZANZIBAR') {
    requiredCodes.add('ZHSF');
    requiredCodes.add('SDL_ZNZ');
  }

  for (const code of requiredCodes) {
    if (!schemes.some((scheme) => scheme.code === code))
      issues.push(`Configure the ${code} scheme for the payroll jurisdiction.`);
  }

  const sector = settings?.employerSector;
  for (const scheme of schemes) {
    const isPension = scheme.schemeType === StatutorySchemeTypeEnum.PENSION;
    const fundJurisdiction = isPension && pensionFundJurisdiction(scheme.code);
    if (fundJurisdiction && fundJurisdiction !== scheme.jurisdictionCode) {
      warnings.push(
        `${scheme.code} must be configured in ${fundJurisdiction}.`,
      );
      continue;
    }
    const approved = versions.filter(
      (version) =>
        version.schemeId === scheme.id &&
        version.status === StatutoryVersionStatusEnum.APPROVED &&
        !version.requiresVerification &&
        containsDate(version.effectiveFrom, version.effectiveTo, targetDate),
    );
    const applicable = approved.filter(
      (version) =>
        !sector ||
        !version.eligibilityRules?.sector ||
        version.eligibilityRules.sector === sector,
    );
    const isPaye = scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX;
    const required = requiredCodes.has(scheme.code);
    if (!required && approved.length && !applicable.length) continue;

    if (!scheme.isActive) {
      (required ? issues : warnings).push(`${scheme.code} is inactive.`);
    } else if (applicable.length !== 1) {
      (isPension || (isPaye && !applicable.length) ? warnings : issues).push(
        applicable.length
          ? `${scheme.code} has overlapping approved rates on ${targetDate}.`
          : `${scheme.code} needs verified, approved rates effective on ${targetDate}.`,
      );
    } else if (
      frequency &&
      !applicable[0].eligibilityRules?.employer_exemption_reference &&
      !applicable[0].payCycleRules?.some((rule) => rule.frequency === frequency)
    ) {
      (isPaye || isPension ? warnings : issues).push(
        `${scheme.code} needs an approved ${frequency.toLowerCase()} calculation rule effective on ${targetDate}.`,
      );
    } else {
      readyVersions.push({ scheme, version: applicable[0] });
    }
  }
  for (const jurisdiction of branchJurisdictions) {
    if (
      readyVersions.some(
        ({ scheme }) =>
          scheme.schemeType === StatutorySchemeTypeEnum.PENSION &&
          scheme.jurisdictionCode === jurisdiction,
      )
    )
      continue;
    (jurisdiction === requiredPensionJurisdiction ? issues : warnings).push(
      `Approve an active pension rule for ${jurisdiction} on ${targetDate}${frequency ? ` with a ${frequency.toLowerCase()} calculation rule` : ''}.`,
    );
  }
  if (
    !readyVersions.some(
      ({ scheme }) => scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX,
    )
  ) {
    issues.push(
      `Approve an active PAYE rule for ${frequency ? `${frequency.toLowerCase()} payroll in ` : ''}the payroll jurisdiction on ${targetDate}.`,
    );
  }
  return { issues, warnings, readyVersions };
}

export async function loadActiveApprovalMembers(
  manager: EntityManager,
  companyId: number,
  levels: ApprovalLevelInput[],
): Promise<ApprovalMembersByLevel> {
  const namedIds = [
    ...new Set(
      levels.flatMap((level) =>
        level.companyUserId === null ? [] : [level.companyUserId],
      ),
    ),
  ];
  const roleIds = [
    ...new Set(
      levels.flatMap((level) => (level.roleId === null ? [] : [level.roleId])),
    ),
  ];
  const [members, roleAssignments]: [CompanyUser[], CompanyUserRole[]] =
    await Promise.all([
      namedIds.length
        ? manager.getRepository(CompanyUser).findBy({
            id: In(namedIds),
            company_id: companyId,
            status: 'active',
            user: { status: 'active' },
          })
        : [],
      roleIds.length
        ? manager
            .getRepository(CompanyUserRole)
            .createQueryBuilder('assignment')
            .innerJoin('assignment.company_user', 'member')
            .innerJoin('member.user', 'user')
            .where('member.company_id = :companyId', { companyId })
            .andWhere('member.status = :status', { status: 'active' })
            .andWhere('user.status = :status')
            .andWhere('assignment.role_id IN (:...roleIds)', { roleIds })
            .andWhere(activeRoleAssignmentSql('assignment'))
            .select([
              'assignment.id',
              'assignment.company_user_id',
              'assignment.role_id',
            ])
            .getMany()
        : [],
    ]);
  const activeMemberIds = new Set(members.map(({ id }) => id));
  const membersByRole = new Map<number, Set<number>>();
  for (const { role_id, company_user_id } of roleAssignments) {
    const roleMembers = membersByRole.get(role_id) ?? new Set<number>();
    roleMembers.add(company_user_id);
    membersByRole.set(role_id, roleMembers);
  }
  return new Map(
    levels.map((level) => {
      if (level.approverType === PayrollApproverTypeEnum.ROLE)
        return [
          level,
          (level.roleId !== null
            ? membersByRole.get(level.roleId)
            : undefined) ?? new Set<number>(),
        ];
      const id = level.companyUserId;
      return [
        level,
        new Set(id !== null && activeMemberIds.has(id) ? [id] : []),
      ];
    }),
  );
}
