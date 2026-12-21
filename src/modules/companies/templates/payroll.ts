import { EntityManager, In } from 'typeorm';
import { Role } from '../../roles/entities/role.entity';
import {
  PayrollAccountingMapping,
  PayrollGlAccount,
} from '../../hr/payroll/entities/payroll-accounting.entities';
import {
  PayrollApprovalLevel,
  PayrollApprovalWorkflow,
} from '../../hr/payroll/entities/payroll-approval.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../../hr/payroll/entities/payroll-calendar.entities';
import { PayrollPolicy } from '../../hr/payroll/entities/payroll-policy.entity';
import { PayrollSettings } from '../../hr/payroll/entities/payroll-settings.entity';
import { SalaryComponent } from '../../hr/payroll/entities/salary-component.entity';
import { SalaryGrade } from '../../hr/payroll/entities/salary-grade.entity';
import {
  SalaryStructure,
  SalaryStructureLine,
} from '../../hr/payroll/entities/salary-structure.entities';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
  StatutoryTaxBand,
} from '../../hr/payroll/entities/statutory.entities';
import {
  defaultPolicyParameters,
  PAYROLL_POLICY_CATALOG,
} from '../../hr/payroll/payroll-policy-catalog';
import {
  ContributionFrequencyEnum,
  PayrollApprovalWorkflowTypeEnum,
  PayrollApproverTypeEnum,
  PayrollCalendarStatusEnum,
  PayrollFrequencyEnum,
  PayrollPeriodStatusEnum,
  PayrollPostingEventEnum,
  PayrollRecordStatusEnum,
  PayrollSettingsStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryComponentFrequencyEnum,
  SalaryStructureStatusEnum,
  StatutoryVersionStatusEnum,
  StructureLineApplicabilityEnum,
} from '../../hr/payroll/payroll.enums';
import { DEFAULT_PAYROLL_SETTINGS } from '../../hr/payroll/services/payroll-settings.service';
import { loadPayrollHolidayLookup } from '../../hr/payroll/services/payroll-non-working-days';
import { generateMonthlyPeriods } from '../../hr/payroll/services/payroll-period-generator';
import {
  ACCOUNTING_MAPPING_SEEDS,
  COMPONENT_SEEDS,
  ENROLLMENT_APPROVAL_SEEDS,
  GL_ACCOUNT_SEEDS,
  GRADE_SEEDS,
  STATUTORY_EFFECTIVE_FROM,
  STATUTORY_SEEDS,
  STRUCTURE_SEEDS,
} from './payroll-seed-data';
import { TemplateCompany, TemplateOptions } from './template-types';

/** The calendar year a newly set-up company starts payroll in. */
export function seedCalendarYear(today = new Date()) {
  return today.getFullYear();
}

/**
 * Company payroll configuration (Payroll → Setup), created once per company
 * and never updated by later seed runs:
 * - active mode (curated packs): settings, calendar, grades, policies and
 *   the enrollment workflow are active;
 * - draft mode (companies created in the app): they start inactive for HR.
 * In both modes statutory versions are DRAFT and flagged for verification,
 * and salary structures are DRAFT, so each goes through approval.
 */
export async function provisionPayroll(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const active = options.mode === 'active';
  const companyId = company.id;
  const employerSector = active
    ? (options.overrides?.payroll?.employerSector ?? null)
    : null;
  const year = seedCalendarYear();
  const calendarStart = `${year}-01-01`;
  const created: Record<string, number> = {};
  const count = (key: string) => (created[key] = (created[key] ?? 0) + 1);

  // Step 1: General settings
  const settingsRepository = manager.getRepository(PayrollSettings);
  if (!(await settingsRepository.existsBy({ companyId }))) {
    await settingsRepository.save(
      settingsRepository.create({
        ...DEFAULT_PAYROLL_SETTINGS,
        companyId,
        // The pack knows its sector (Alliance: PRIVATE); draft companies
        // leave it unset for HR.
        employerSector,
        status: active
          ? PayrollSettingsStatusEnum.ACTIVE
          : PayrollSettingsStatusEnum.DRAFT,
        activatedAt: active ? new Date() : null,
      }),
    );
    count('settings');
  }

  // Step 2: Calendar and its periods
  const calendarRepository = manager.getRepository(PayrollCalendar);
  if (!(await calendarRepository.existsBy({ companyId, code: 'MONTHLY' }))) {
    const calendar = await calendarRepository.save(
      calendarRepository.create({
        companyId,
        code: 'MONTHLY',
        name: 'Standard Monthly Payroll',
        frequency: PayrollFrequencyEnum.MONTHLY,
        startDate: calendarStart,
        endDate: `${year}-12-31`,
        paymentDay: DEFAULT_PAYROLL_SETTINGS.paymentDay,
        cutoffDay: DEFAULT_PAYROLL_SETTINGS.cutoffDay,
        inheritCompanyDays: true,
        nonWorkingDayRule: 'PREVIOUS_WORKING_DAY',
        monthRules: [],
        status: active
          ? PayrollCalendarStatusEnum.ACTIVE
          : PayrollCalendarStatusEnum.DRAFT,
        isDefault: active,
      }),
    );
    const periodRepository = manager.getRepository(PayrollPeriod);
    await periodRepository.save(
      generateMonthlyPeriods({
        startDate: calendar.startDate,
        endDate: calendar.endDate,
        paymentDay: calendar.paymentDay,
        cutoffDay: calendar.cutoffDay,
        nonWorkingDayRule: calendar.nonWorkingDayRule,
        monthRules: calendar.monthRules,
        // Holidays are provisioned before payroll (company-initialization).
        isNonWorkingDay: await loadPayrollHolidayLookup(manager, companyId),
      }).map((period) =>
        periodRepository.create({
          ...period,
          companyId,
          calendarId: calendar.id,
          nominalPaymentDay: calendar.paymentDay,
          nominalCutoffDay: calendar.cutoffDay,
          status: PayrollPeriodStatusEnum.SCHEDULED,
        }),
      ),
    );
    count('calendars');
  }

  // Step 3: Statutory schemes (always DRAFT versions awaiting verification)
  const schemeRepository = manager.getRepository(StatutoryScheme);
  const versionRepository = manager.getRepository(StatutorySchemeVersion);
  const bandRepository = manager.getRepository(StatutoryTaxBand);
  for (const seed of STATUTORY_SEEDS) {
    if (await schemeRepository.existsBy({ companyId, code: seed.code }))
      continue;
    const scheme = await schemeRepository.save(
      schemeRepository.create({
        companyId,
        code: seed.code,
        name: seed.name,
        schemeType: seed.schemeType,
        jurisdictionCode: 'TZ_MAINLAND',
        employeeComponentCode: seed.employeeComponentCode,
        employerComponentCode: seed.employerComponentCode,
        isActive: false,
        description: null,
      }),
    );
    const version = await versionRepository.save(
      versionRepository.create({
        companyId,
        schemeId: scheme.id,
        versionNumber: 1,
        effectiveFrom: STATUTORY_EFFECTIVE_FROM,
        effectiveTo: null,
        status: StatutoryVersionStatusEnum.DRAFT,
        calculationMethod: seed.calculationMethod,
        calculationBase: seed.calculationBase,
        employeeRate: seed.employeeRate,
        employerRate: seed.employerRate,
        baseCeiling: null,
        contributionFrequency: ContributionFrequencyEnum.MONTHLY,
        applicability: seed.applicability,
        eligibilityRules: seed.eligibilityRules,
        deductBeforePaye: seed.deductBeforePaye,
        membershipNumberRequired: seed.membershipNumberRequired,
        generatesLiability: true,
        legalReference: seed.legalReference,
        changeReason:
          'Seeded working example. Verify the rates, calculation base and applicability with the relevant authority before approval.',
        requiresVerification: true,
      }),
    );
    if (seed.bands?.length)
      await bandRepository.save(
        seed.bands.map(([lowerBound, upperBound, fixedAmount, rate], index) =>
          bandRepository.create({
            companyId,
            schemeVersionId: version.id,
            sequence: index + 1,
            lowerBound,
            upperBound,
            fixedAmount,
            rate,
          }),
        ),
      );
    count('statutory schemes');
  }

  // Step 4: Salary components
  const componentRepository = manager.getRepository(SalaryComponent);
  for (const [index, seed] of COMPONENT_SEEDS.entries()) {
    if (await componentRepository.existsBy({ companyId, code: seed.code }))
      continue;
    const earning = seed.category === SalaryComponentCategoryEnum.EARNING;
    const attendanceRefund = seed.code === 'ATTENDANCE_REFUND';
    await componentRepository.save(
      componentRepository.create({
        companyId,
        code: seed.code,
        name: seed.name,
        category: seed.category,
        reportGroup: seed.reportGroup ?? null,
        calculationMethod: seed.calculationMethod,
        calculationBase: seed.calculationBase ?? null,
        defaultAmount: null,
        defaultPercentage: seed.defaultPercentage ?? null,
        calculationConfig: seed.calculationConfig ?? null,
        frequency: seed.frequency ?? SalaryComponentFrequencyEnum.MONTHLY,
        statutorySchemeCode: seed.statutorySchemeCode ?? null,
        includeInGross: earning,
        includeInPaye: earning && !attendanceRefund,
        includeInPension: earning && !attendanceRefund,
        includeInSdl: earning && !attendanceRefund,
        includeInWcf: earning && !attendanceRefund,
        includeInConsolidatedSalary: seed.code === 'BASIC',
        allowEmployeeOverride: seed.allowEmployeeOverride ?? false,
        prorate: seed.prorate ?? false,
        showOnPayslip: true,
        statutoryTreatmentNote: attendanceRefund
          ? 'Restores a payroll deduction previously taken after statutory calculation.'
          : null,
        isSystem: seed.isSystem ?? false,
        status: PayrollRecordStatusEnum.ACTIVE,
        displayOrder: (index + 1) * 10,
        description: null,
      }),
    );
    count('components');
  }

  // Step 5: Salary grades (illustrative bands)
  const gradeRepository = manager.getRepository(SalaryGrade);
  for (const [index, [code, name, min, mid, max]] of GRADE_SEEDS.entries()) {
    if (await gradeRepository.existsBy({ companyId, code })) continue;
    await gradeRepository.save(
      gradeRepository.create({
        companyId,
        code,
        name,
        currency: DEFAULT_PAYROLL_SETTINGS.currency,
        minimumAmount: min,
        midpointAmount: mid,
        maximumAmount: max,
        sortOrder: (index + 1) * 10,
        status: active
          ? PayrollRecordStatusEnum.ACTIVE
          : PayrollRecordStatusEnum.INACTIVE,
        description:
          'Illustrative band: replace with the approved company salary band (it must meet the applicable minimum wage).',
      }),
    );
    count('grades');
  }

  // Step 6: Salary structures (DRAFT, submitted for approval by HR)
  const structureRepository = manager.getRepository(SalaryStructure);
  const lineRepository = manager.getRepository(SalaryStructureLine);
  const components = new Map(
    (await componentRepository.find({ where: { companyId } })).map((item) => [
      item.code,
      item,
    ]),
  );
  const grades = new Map(
    (await gradeRepository.find({ where: { companyId } })).map((item) => [
      item.code,
      item,
    ]),
  );
  for (const seed of STRUCTURE_SEEDS) {
    if (await structureRepository.existsBy({ companyId, code: seed.code }))
      continue;
    const grade = seed.gradeCode ? grades.get(seed.gradeCode) : undefined;
    const structure = await structureRepository.save(
      structureRepository.create({
        companyId,
        code: seed.code,
        name: seed.name,
        versionNumber: 1,
        status: SalaryStructureStatusEnum.DRAFT,
        salaryGradeId: grade?.id ?? null,
        targetEmployees: seed.targetEmployees,
        frequency: PayrollFrequencyEnum.MONTHLY,
        currency: DEFAULT_PAYROLL_SETTINGS.currency,
        minimumBasic: grade?.minimumAmount ?? null,
        maximumBasic: grade?.maximumAmount ?? null,
        effectiveFrom: calendarStart,
        effectiveTo: null,
        description: null,
        changeReason: 'Initial structure from the company template.',
      }),
    );
    await lineRepository.save(
      seed.lines.flatMap((line, index) => {
        const component = components.get(line.code);
        if (!component) return [];
        if (
          (employerSector === 'PUBLIC' &&
            component.statutorySchemeCode === 'NSSF') ||
          (employerSector === 'PRIVATE' &&
            component.statutorySchemeCode === 'PSSSF')
        )
          return [];
        const method = line.method ?? component.calculationMethod;
        return [
          lineRepository.create({
            companyId,
            structureId: structure.id,
            componentId: component.id,
            calculationMethod: method,
            calculationBase:
              method === SalaryComponentCalculationEnum.PERCENTAGE
                ? component.calculationBase
                : null,
            amount: line.amount ?? null,
            percentage: line.percentage ?? null,
            applicability: line.ifApplicable
              ? StructureLineApplicabilityEnum.IF_APPLICABLE
              : StructureLineApplicabilityEnum.ALWAYS,
            displayOrder: (index + 1) * 10,
          }),
        ];
      }),
    );
    count('structures');
  }

  // Step 7: Payroll policies (catalog defaults)
  const policyRepository = manager.getRepository(PayrollPolicy);
  for (const definition of PAYROLL_POLICY_CATALOG) {
    if (
      await policyRepository.existsBy({ companyId, policyKey: definition.key })
    )
      continue;
    await policyRepository.save(
      policyRepository.create({
        companyId,
        policyKey: definition.key,
        treatment: definition.defaultTreatment,
        parameters: defaultPolicyParameters(definition),
        notes: null,
        effectiveFrom: calendarStart,
        isActive: active,
      }),
    );
    count('policies');
  }

  // Step 8: GL accounts, mappings and the enrollment approval workflow
  const accountRepository = manager.getRepository(PayrollGlAccount);
  for (const [code, name, accountType] of GL_ACCOUNT_SEEDS) {
    if (await accountRepository.existsBy({ companyId, code })) continue;
    await accountRepository.save(
      accountRepository.create({ companyId, code, name, accountType }),
    );
    count('GL accounts');
  }
  const accounts = new Map(
    (await accountRepository.find({ where: { companyId } })).map((item) => [
      item.code,
      item,
    ]),
  );
  const mappingRepository = manager.getRepository(PayrollAccountingMapping);
  for (const [key, [debitCode, creditCode]] of Object.entries(
    ACCOUNTING_MAPPING_SEEDS,
  )) {
    const debit = accounts.get(debitCode);
    const credit = accounts.get(creditCode);
    if (!debit || !credit) continue;
    const isNet = key === String(PayrollPostingEventEnum.NET_SALARY_PAYMENT);
    const component = isNet ? null : components.get(key);
    if (!isNet && !component) continue;
    const exists = await mappingRepository.existsBy(
      component
        ? { companyId, componentId: component.id }
        : {
            companyId,
            postingEvent: PayrollPostingEventEnum.NET_SALARY_PAYMENT,
          },
    );
    if (exists) continue;
    await mappingRepository.save(
      mappingRepository.create({
        companyId,
        postingEvent: isNet
          ? PayrollPostingEventEnum.NET_SALARY_PAYMENT
          : PayrollPostingEventEnum.COMPONENT,
        componentId: component?.id ?? null,
        debitAccountId: debit.id,
        creditAccountId: credit.id,
      }),
    );
    count('accounting mappings');
  }

  const workflowRepository = manager.getRepository(PayrollApprovalWorkflow);
  if (
    !(await workflowRepository.existsBy({
      companyId,
      workflowType: PayrollApprovalWorkflowTypeEnum.EMPLOYEE_ENROLLMENT,
    }))
  ) {
    const roles = await manager.getRepository(Role).find({
      where: {
        company_id: companyId,
        name: In(ENROLLMENT_APPROVAL_SEEDS.map((item) => item.roleName)),
      },
    });
    const roleByName = new Map(roles.map((role) => [role.name, role]));
    const levels = ENROLLMENT_APPROVAL_SEEDS.filter((item) =>
      roleByName.has(item.roleName),
    );
    const workflow = await workflowRepository.save(
      workflowRepository.create({
        companyId,
        workflowType: PayrollApprovalWorkflowTypeEnum.EMPLOYEE_ENROLLMENT,
        name: 'Salary enrollment approval',
        isActive: active && levels.length === ENROLLMENT_APPROVAL_SEEDS.length,
      }),
    );
    const levelRepository = manager.getRepository(PayrollApprovalLevel);
    await levelRepository.save(
      levels.map((item, index) =>
        levelRepository.create({
          companyId,
          workflowId: workflow.id,
          levelOrder: index + 1,
          name: item.name,
          responsibility: item.responsibility,
          approverType: PayrollApproverTypeEnum.ROLE,
          roleId: roleByName.get(item.roleName)!.id,
          companyUserId: null,
        }),
      ),
    );
    count('approval workflows');
  }

  const summary = Object.entries(created)
    .map(([key, value]) => `${value} ${key}`)
    .join(', ');
  options.log(
    'Payroll',
    `${summary || 'Nothing new'} for company "${company.name}" (existing payroll configuration left unchanged; statutory versions and salary structures await approval)`,
  );
}
