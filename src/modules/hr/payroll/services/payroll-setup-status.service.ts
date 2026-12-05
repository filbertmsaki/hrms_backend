import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { activeRoleAssignmentSql } from '../../../../common/utils/access-grants.util';
import { CompanyUserRole } from '../../../companies/entities/company-user-role.entity';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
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
import { PayrollPolicy } from '../entities/payroll-policy.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import { SalaryGrade } from '../entities/salary-grade.entity';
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
import type { ApprovalLevelInput } from './enrollment-approval';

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
  ) {
    return this.statusForCompany(
      this.hrAccessService.ensureActorCompanyId(actor),
      targetDate,
      calendarId,
      manager,
    );
  }

  async statusForCompany(
    companyId: number,
    targetDate = payrollDate.format(new Date()),
    calendarId?: number,
    manager = this.dataSource.manager,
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
      grades,
      structures,
      policies,
      mappings,
      accounts,
      workflow,
      activeEnrollments,
    ] = await Promise.all([
      repo(PayrollSettings).findOneBy({ companyId }),
      repo(PayrollCalendar).find({ where: { companyId } }),
      repo(PayrollPeriod).find({ where: { companyId } }),
      repo(StatutoryScheme).find({ where: { companyId } }),
      repo(StatutorySchemeVersion).find({ where: { companyId } }),
      repo(SalaryComponent).find({ where: { companyId } }),
      repo(SalaryGrade).find({ where: { companyId } }),
      repo(SalaryStructure).find({ where: { companyId } }),
      repo(PayrollPolicy).find({ where: { companyId } }),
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
    ]);
    const levels = workflow
      ? await repo(PayrollApprovalLevel).find({
          where: { companyId, workflowId: workflow.id },
          order: { levelOrder: 'ASC' },
        })
      : [];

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
    const jurisdictionSchemes = schemes.filter(
      (scheme) => scheme.jurisdictionCode === settings?.jurisdictionCode,
    );
    const jurisdictionSchemeIds = new Set(
      jurisdictionSchemes.map(({ id }) => id),
    );
    const pending = versions.filter(
      (version) =>
        jurisdictionSchemeIds.has(version.schemeId) &&
        version.status === StatutoryVersionStatusEnum.PENDING_APPROVAL,
    );
    const statutory = statutoryReadiness(
      settings,
      jurisdictionSchemes,
      versions,
      targetDate,
    );
    steps.push(
      step('statutory', 'Statutory configuration', {
        issues: statutory.issues,
        warnings: [
          ...statutory.warnings,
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
            component.statutorySchemeCode === scheme.code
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
    const activeGrades = grades.filter(
      (item) => item.status === PayrollRecordStatusEnum.ACTIVE,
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
        ...(settings &&
        (structure.currency !== settings.currency ||
          structure.frequency !== settings.payrollFrequency)
          ? [
              `${structure.code} has a different currency or frequency from General settings.`,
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
    const configured = new Set(
      policies
        .filter((item) => item.isActive && item.effectiveFrom <= targetDate)
        .map((item) => item.policyKey),
    );
    const missing = PAYROLL_POLICY_KEYS.filter((key) => !configured.has(key));
    steps.push(
      step('policies', 'Payroll policies', {
        issues: missing.length
          ? [
              `Activate policies effective on ${targetDate}: ${missing.join(', ')}.`,
            ]
          : [],
        summary: {
          configured: configured.size,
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
    const workflowIssues = [
      ...(!workflow || !levels.length
        ? ['The enrollment approval workflow has no levels.']
        : []),
      ...(workflow && !workflow.isActive
        ? ['The enrollment approval workflow is not active.']
        : []),
      ...(workflow?.isActive && levels.length
        ? await approvalProblems(manager, companyId, levels, {
            allowSelfApproval: settings?.allowSelfApproval === true,
          })
        : []),
    ];
    const requiresApproval = settings?.payrollApprovalRequired !== false;
    steps.push(
      step('accounting', 'Accounting & approvals', {
        issues: [
          ...(unmapped.length
            ? [
                `${unmapped.length} active components have no GL mapping (${unmapped
                  .slice(0, 5)
                  .map((item) => item.code)
                  .join(', ')}${unmapped.length > 5 ? '…' : ''}).`,
              ]
            : []),
          ...(!netMapped ? ['The net salary payment is not mapped.'] : []),
          ...(requiresApproval || workflow?.isActive ? workflowIssues : []),
        ],
        warnings:
          !requiresApproval && !workflow?.isActive ? workflowIssues : [],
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

function statutoryReadiness(
  settings: PayrollSettings | null,
  schemes: StatutoryScheme[],
  versions: StatutorySchemeVersion[],
  targetDate: string,
) {
  const issues: string[] = [];
  const warnings: string[] = [];
  const readyVersions: Array<{
    scheme: StatutoryScheme;
    version: StatutorySchemeVersion;
  }> = [];
  const requiredCodes = new Set<string>();
  if (settings?.jurisdictionCode === 'TZ_MAINLAND') {
    if (settings.employerSector === 'PRIVATE') requiredCodes.add('NSSF');
    if (settings.employerSector === 'PUBLIC') requiredCodes.add('PSSSF');
    requiredCodes.add('SDL');
    requiredCodes.add('WCF');
  }

  if (
    !schemes.some(
      (scheme) => scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX,
    )
  )
    issues.push('Configure an income tax scheme for the payroll jurisdiction.');
  for (const code of requiredCodes) {
    if (!schemes.some((scheme) => scheme.code === code))
      issues.push(`Configure the ${code} scheme for the payroll jurisdiction.`);
  }

  const sector = settings?.employerSector;
  for (const scheme of schemes) {
    if (
      (scheme.code === 'PSSSF' && sector === 'PRIVATE') ||
      (scheme.code === 'NSSF' && sector === 'PUBLIC')
    )
      continue;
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
    const required =
      requiredCodes.has(scheme.code) ||
      scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX;
    if (!required && approved.length && !applicable.length) continue;

    if (!scheme.isActive) {
      (required ? issues : warnings).push(`${scheme.code} is inactive.`);
    } else if (applicable.length !== 1) {
      issues.push(
        applicable.length
          ? `${scheme.code} has overlapping approved rates on ${targetDate}.`
          : `${scheme.code} needs verified, approved rates effective on ${targetDate}.`,
      );
    } else {
      readyVersions.push({ scheme, version: applicable[0] });
    }
  }
  return { issues, warnings, readyVersions };
}

export async function approvalProblems(
  manager: EntityManager,
  companyId: number,
  levels: ApprovalLevelInput[],
  options: {
    excluded?: ReadonlySet<number | null>;
    allowSelfApproval?: boolean;
  } = {},
) {
  const { excluded = new Set(), allowSelfApproval = false } = options;
  const namedIds = levels.flatMap((level) =>
    level.companyUserId === null ? [] : [level.companyUserId],
  );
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
          })
        : [],
      roleIds.length
        ? manager
            .getRepository(CompanyUserRole)
            .createQueryBuilder('assignment')
            .innerJoin('assignment.company_user', 'member')
            .where('member.company_id = :companyId', { companyId })
            .andWhere('member.status = :status', { status: 'active' })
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
  const activeMemberIds = new Set(
    members.map(({ id }) => id).filter((id) => !excluded.has(id)),
  );
  const candidates = levels.map((level) => {
    if (level.approverType === PayrollApproverTypeEnum.ROLE) {
      return roleAssignments
        .filter(
          ({ role_id, company_user_id }) =>
            role_id === level.roleId && !excluded.has(company_user_id),
        )
        .map(({ company_user_id }) => company_user_id);
    }
    return level.companyUserId !== null &&
      activeMemberIds.has(level.companyUserId)
      ? [level.companyUserId]
      : [];
  });
  const emptyLevels = levels.filter((_, index) => !candidates[index].length);
  if (emptyLevels.length)
    return emptyLevels.map(
      (level) => `Assign an active approver for ${level.name}.`,
    );

  if (allowSelfApproval) return [];

  // Match each stage to a distinct person, including chains whose roles overlap.
  const assignmentByMember = new Map<number, number>();
  function assign(level: number, tried: Set<number>): boolean {
    for (const memberId of candidates[level]) {
      if (tried.has(memberId)) continue;
      tried.add(memberId);
      const previous = assignmentByMember.get(memberId);
      if (previous === undefined || assign(previous, tried)) {
        assignmentByMember.set(memberId, level);
        return true;
      }
    }
    return false;
  }
  return levels.every((_, index) => assign(index, new Set()))
    ? []
    : [
        'The enrollment approval chain needs a different person for each level.',
      ];
}
