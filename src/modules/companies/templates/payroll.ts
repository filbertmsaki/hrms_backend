import { EntityManager } from 'typeorm';
import { EmployeeFinanceProduct } from '../../hr/employee-finance/entities/employee-finance-product.entities';
import {
  EmployeeFinanceInterestMethodEnum,
  EmployeeFinanceProductTypeEnum,
} from '../../hr/employee-finance/employee-finance.enums';
import {
  PayrollAccountingMapping,
  PayrollCalendar,
  PayrollComponent,
  SalaryStructure,
  SalaryStructureComponent,
  StatutoryRuleVersion,
  StatutoryScheme,
  StatutoryTaxBand,
} from '../../hr/payroll/entities/payroll-configuration.entities';
import {
  PayrollCalculationMethodEnum,
  PayrollComponentFrequencyEnum,
  PayrollComponentTypeEnum,
  PayrollTaxTreatmentEnum,
  SalaryStructureStatusEnum,
} from '../../hr/payroll/payroll.enums';
import { TemplateCompany, TemplateOptions } from './template-types';
import { TZ_STATUTORY_SCHEME_SEEDS } from './tz';

/* Payroll calendar, components and salary structure. */
type PayrollComponentSeed = {
  code: string;
  name: string;
  componentType: PayrollComponentTypeEnum;
  frequency: PayrollComponentFrequencyEnum;
  calculationMethod: PayrollCalculationMethodEnum;
  taxTreatment: PayrollTaxTreatmentEnum;
  taxablePercentage: string;
  pensionable: boolean;
  healthInsuranceApplicable: boolean;
  includedInGross: boolean;
  includedInNet: boolean;
  includedInEmployerCost: boolean;
  subjectToProration: boolean;
  allowManualInput: boolean;
  allowNegativeAmount: boolean;
  calculationOrder: number;
  calculationConfiguration?: Record<string, unknown> | null;
  generalLedgerAccountCode?: string | null;
  liabilityAccountCode?: string | null;
  expenseAccountCode?: string | null;
  isSystemComponent: boolean;
};

type SalaryStructureComponentSeed = {
  componentCode: string;
  defaultAmount: string;
  defaultRate: string | null;
  calculationOrder: number;
  configuration?: Record<string, unknown> | null;
};

const PAYROLL_CALENDAR_CODE = 'MAIN';

const PAYROLL_CALENDAR_NAME = 'Main Monthly Payroll';

const SALARY_STRUCTURE_CODE = 'STD-MONTHLY';

const SALARY_STRUCTURE_NAME = 'Standard Monthly Salary Structure';

// Tanzania Mainland FY 2026/27 baseline. Statutory rules are drafts and must
// be reviewed and approved by an authorized Finance user before live payroll.
const PAYROLL_EFFECTIVE_FROM = '2026-07-01';

export const COMPONENT_SEEDS: PayrollComponentSeed[] = [
  {
    code: 'BASIC',
    name: 'Basic salary',
    componentType: PayrollComponentTypeEnum.EARNING,
    frequency: PayrollComponentFrequencyEnum.RECURRING,
    calculationMethod: PayrollCalculationMethodEnum.FIXED_AMOUNT,
    taxTreatment: PayrollTaxTreatmentEnum.TAXABLE,
    taxablePercentage: '100',
    pensionable: true,
    healthInsuranceApplicable: true,
    includedInGross: true,
    includedInNet: true,
    includedInEmployerCost: true,
    subjectToProration: true,
    allowManualInput: false,
    allowNegativeAmount: false,
    calculationOrder: 10,
    generalLedgerAccountCode: '5000-BASIC-SALARY',
    liabilityAccountCode: '2100-PAYROLL-CLEARING',
    expenseAccountCode: '5000-BASIC-SALARY',
    isSystemComponent: true,
  },
  {
    code: 'HOUSING',
    name: 'Housing allowance',
    componentType: PayrollComponentTypeEnum.EARNING,
    frequency: PayrollComponentFrequencyEnum.RECURRING,
    calculationMethod: PayrollCalculationMethodEnum.FIXED_AMOUNT,
    taxTreatment: PayrollTaxTreatmentEnum.TAXABLE,
    taxablePercentage: '100',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: true,
    includedInNet: true,
    includedInEmployerCost: true,
    subjectToProration: true,
    allowManualInput: false,
    allowNegativeAmount: false,
    calculationOrder: 20,
    generalLedgerAccountCode: '5010-HOUSING-ALLOWANCE',
    liabilityAccountCode: '2100-PAYROLL-CLEARING',
    expenseAccountCode: '5010-HOUSING-ALLOWANCE',
    isSystemComponent: false,
  },
  {
    code: 'TRANSPORT',
    name: 'Transport allowance',
    componentType: PayrollComponentTypeEnum.EARNING,
    frequency: PayrollComponentFrequencyEnum.RECURRING,
    calculationMethod: PayrollCalculationMethodEnum.FIXED_AMOUNT,
    taxTreatment: PayrollTaxTreatmentEnum.TAXABLE,
    taxablePercentage: '100',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: true,
    includedInNet: true,
    includedInEmployerCost: true,
    subjectToProration: true,
    allowManualInput: false,
    allowNegativeAmount: false,
    calculationOrder: 30,
    generalLedgerAccountCode: '5020-TRANSPORT-ALLOWANCE',
    liabilityAccountCode: '2100-PAYROLL-CLEARING',
    expenseAccountCode: '5020-TRANSPORT-ALLOWANCE',
    isSystemComponent: false,
  },
  {
    code: 'OVERTIME',
    name: 'Overtime payment',
    componentType: PayrollComponentTypeEnum.EARNING,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.QUANTITY_TIMES_RATE,
    taxTreatment: PayrollTaxTreatmentEnum.TAXABLE,
    taxablePercentage: '100',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: true,
    includedInNet: true,
    includedInEmployerCost: true,
    subjectToProration: false,
    allowManualInput: true,
    allowNegativeAmount: false,
    calculationOrder: 40,
    calculationConfiguration: { unit: 'HOUR' },
    generalLedgerAccountCode: '5030-OVERTIME',
    liabilityAccountCode: '2100-PAYROLL-CLEARING',
    expenseAccountCode: '5030-OVERTIME',
    isSystemComponent: false,
  },
  {
    code: 'BONUS',
    name: 'Bonus / commission',
    componentType: PayrollComponentTypeEnum.EARNING,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.EXTERNAL_INPUT,
    taxTreatment: PayrollTaxTreatmentEnum.TAXABLE,
    taxablePercentage: '100',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: true,
    includedInNet: true,
    includedInEmployerCost: true,
    subjectToProration: false,
    allowManualInput: true,
    allowNegativeAmount: false,
    calculationOrder: 50,
    generalLedgerAccountCode: '5040-BONUS',
    liabilityAccountCode: '2100-PAYROLL-CLEARING',
    expenseAccountCode: '5040-BONUS',
    isSystemComponent: false,
  },
  {
    // Approved leave encashment, handed to payroll as a DRAFT input by
    // Leave Management. Cash in lieu of leave is taxable employment income.
    code: 'LEAVE_ENCASHMENT',
    name: 'Leave encashment',
    componentType: PayrollComponentTypeEnum.EARNING,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.EXTERNAL_INPUT,
    taxTreatment: PayrollTaxTreatmentEnum.TAXABLE,
    taxablePercentage: '100',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: true,
    includedInNet: true,
    includedInEmployerCost: true,
    subjectToProration: false,
    allowManualInput: true,
    allowNegativeAmount: false,
    calculationOrder: 55,
    // Placeholder GL and default tax treatment: held back from payroll
    // handoffs until Finance confirms them (leave/payroll-components/confirm).
    calculationConfiguration: { finance_verified: false, placeholder_gl: true },
    generalLedgerAccountCode: '5045-LEAVE-ENCASHMENT',
    liabilityAccountCode: '2100-PAYROLL-CLEARING',
    expenseAccountCode: '5045-LEAVE-ENCASHMENT',
    isSystemComponent: false,
  },
  {
    // Statutory public-holiday work pay from the leave statutory rules.
    // Held back until Finance confirms its treatment.
    code: 'PUBLIC_HOLIDAY_WORK',
    name: 'Public holiday work pay',
    componentType: PayrollComponentTypeEnum.EARNING,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.EXTERNAL_INPUT,
    taxTreatment: PayrollTaxTreatmentEnum.TAXABLE,
    taxablePercentage: '100',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: true,
    includedInNet: true,
    includedInEmployerCost: true,
    subjectToProration: false,
    allowManualInput: true,
    allowNegativeAmount: false,
    calculationOrder: 45,
    calculationConfiguration: { finance_verified: false },
    isSystemComponent: false,
  },
  {
    code: 'REIMBURSEMENT',
    name: 'Expense reimbursement',
    componentType: PayrollComponentTypeEnum.REIMBURSEMENT,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.EXTERNAL_INPUT,
    taxTreatment: PayrollTaxTreatmentEnum.NON_TAXABLE,
    taxablePercentage: '0',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: false,
    includedInNet: true,
    includedInEmployerCost: false,
    subjectToProration: false,
    allowManualInput: true,
    allowNegativeAmount: false,
    calculationOrder: 60,
    generalLedgerAccountCode: '1300-EMPLOYEE-REIMBURSEMENTS',
    liabilityAccountCode: '1300-EMPLOYEE-REIMBURSEMENTS',
    expenseAccountCode: '5050-REIMBURSEMENTS',
    isSystemComponent: false,
  },
  {
    code: 'OTHER_DEDUCTION',
    name: 'Other authorized deduction',
    componentType: PayrollComponentTypeEnum.DEDUCTION,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.EXTERNAL_INPUT,
    taxTreatment: PayrollTaxTreatmentEnum.NON_TAXABLE,
    taxablePercentage: '0',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: false,
    includedInNet: true,
    includedInEmployerCost: false,
    subjectToProration: false,
    allowManualInput: true,
    allowNegativeAmount: false,
    calculationOrder: 70,
    liabilityAccountCode: '2110-OTHER-DEDUCTIONS',
    isSystemComponent: false,
  },
  {
    code: 'LWP',
    name: 'Leave without pay',
    componentType: PayrollComponentTypeEnum.DEDUCTION,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.FORMULA_TEMPLATE,
    taxTreatment: PayrollTaxTreatmentEnum.NON_TAXABLE,
    taxablePercentage: '0',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: false,
    includedInNet: true,
    includedInEmployerCost: false,
    subjectToProration: false,
    allowManualInput: false,
    allowNegativeAmount: false,
    calculationOrder: 80,
    calculationConfiguration: { source: 'SYSTEM_GENERATED' },
    liabilityAccountCode: '2120-LWP-DEDUCTION',
    isSystemComponent: true,
  },
  {
    code: 'SALARY_ADVANCE',
    name: 'Salary advance recovery',
    componentType: PayrollComponentTypeEnum.DEDUCTION,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.EXTERNAL_INPUT,
    taxTreatment: PayrollTaxTreatmentEnum.NON_TAXABLE,
    taxablePercentage: '0',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: false,
    includedInNet: true,
    includedInEmployerCost: false,
    subjectToProration: false,
    allowManualInput: false,
    allowNegativeAmount: false,
    calculationOrder: 90,
    liabilityAccountCode: '2130-SALARY-ADVANCES',
    isSystemComponent: true,
  },
  {
    code: 'STAFF_LOAN',
    name: 'Staff loan recovery',
    componentType: PayrollComponentTypeEnum.DEDUCTION,
    frequency: PayrollComponentFrequencyEnum.ONE_TIME,
    calculationMethod: PayrollCalculationMethodEnum.EXTERNAL_INPUT,
    taxTreatment: PayrollTaxTreatmentEnum.NON_TAXABLE,
    taxablePercentage: '0',
    pensionable: false,
    healthInsuranceApplicable: false,
    includedInGross: false,
    includedInNet: true,
    includedInEmployerCost: false,
    subjectToProration: false,
    allowManualInput: false,
    allowNegativeAmount: false,
    calculationOrder: 100,
    liabilityAccountCode: '2140-STAFF-LOANS',
    isSystemComponent: true,
  },
];

const SALARY_STRUCTURE_COMPONENT_SEEDS: SalaryStructureComponentSeed[] = [
  {
    componentCode: 'BASIC',
    defaultAmount: '1000000.00',
    defaultRate: null,
    calculationOrder: 10,
  },
  {
    componentCode: 'HOUSING',
    defaultAmount: '250000.00',
    defaultRate: null,
    calculationOrder: 20,
  },
  {
    componentCode: 'TRANSPORT',
    defaultAmount: '120000.00',
    defaultRate: null,
    calculationOrder: 30,
  },
];

/* Employee finance products (staff loan, salary advance). */
type EmployeeFinanceProductSeed = {
  productType: EmployeeFinanceProductTypeEnum;
  code: string;
  name: string;
  description: string;
  interestMethod: EmployeeFinanceInterestMethodEnum;
  annualInterestRate: string;
  minimumAmount: string;
  maximumAmount: string | null;
  maximumSalaryMultiple: string | null;
  minimumTermMonths: number;
  maximumTermMonths: number;
  minimumServiceMonths: number;
  maximumInstallmentPercentage: string;
  maximumActiveAccounts: number;
  requiresConfirmation: boolean;
  allowDuringProbation: boolean;
  allowRescheduling: boolean;
  allowDeferment: boolean;
  allowEarlySettlement: boolean;
  allowAdditionalRepayment: boolean;
  requiredDocumentTypes: string[] | null;
  eligibilityConfiguration: Record<string, unknown>;
  approvalConfiguration: Record<string, unknown>;
};

const FINANCE_PRODUCT_EFFECTIVE_FROM = '2020-01-01';

const FINANCE_PRODUCT_SEEDS: EmployeeFinanceProductSeed[] = [
  {
    productType: EmployeeFinanceProductTypeEnum.SALARY_ADVANCE,
    code: 'SALARY_ADVANCE_STD',
    name: 'Standard Salary Advance',
    description:
      'Short-term salary advance intended for urgent employee needs with automatic payroll recovery over the next payroll cycles.',
    interestMethod: EmployeeFinanceInterestMethodEnum.ZERO_INTEREST,
    annualInterestRate: '0.000000',
    minimumAmount: '100000.00',
    maximumAmount: '1000000.00',
    maximumSalaryMultiple: '1.0000',
    minimumTermMonths: 1,
    maximumTermMonths: 3,
    minimumServiceMonths: 0,
    maximumInstallmentPercentage: '35.0000',
    maximumActiveAccounts: 1,
    requiresConfirmation: false,
    allowDuringProbation: false,
    allowRescheduling: false,
    allowDeferment: false,
    allowEarlySettlement: true,
    allowAdditionalRepayment: true,
    requiredDocumentTypes: ['REQUEST_LETTER'],
    eligibilityConfiguration: {
      allowed_grade_ids: [],
      notes:
        'Starter baseline product available to active confirmed employees unless company rules are later narrowed.',
    },
    approvalConfiguration: {
      manager_recommendation_required: true,
      hr_approval_required: true,
      finance_approval_required: true,
      employee_acceptance_required: true,
    },
  },
  {
    productType: EmployeeFinanceProductTypeEnum.STAFF_LOAN,
    code: 'STAFF_LOAN_STD',
    name: 'Standard Staff Loan',
    description:
      'General-purpose employee loan with reducing-balance interest and payroll deduction recovery for longer-term support needs.',
    interestMethod: EmployeeFinanceInterestMethodEnum.REDUCING_BALANCE,
    annualInterestRate: '12.000000',
    minimumAmount: '500000.00',
    maximumAmount: '10000000.00',
    maximumSalaryMultiple: '3.0000',
    minimumTermMonths: 3,
    maximumTermMonths: 24,
    minimumServiceMonths: 6,
    maximumInstallmentPercentage: '35.0000',
    maximumActiveAccounts: 1,
    requiresConfirmation: true,
    allowDuringProbation: false,
    allowRescheduling: true,
    allowDeferment: true,
    allowEarlySettlement: true,
    allowAdditionalRepayment: true,
    requiredDocumentTypes: ['REQUEST_LETTER', 'GUARANTOR_FORM'],
    eligibilityConfiguration: {
      allowed_grade_ids: [],
      requires_active_compensation: true,
      requires_positive_payroll_capacity: true,
    },
    approvalConfiguration: {
      manager_recommendation_required: true,
      hr_approval_required: true,
      finance_approval_required: true,
      employee_acceptance_required: true,
    },
  },
];

/**
 * Payroll calendar, components, salary structure and the Tanzania statutory
 * schemes. Statutory rule versions are always created as DRAFT for a company
 * user to approve. Also retires earlier unapproved seed samples, which
 * existing databases still contain.
 */
export async function provisionPayroll(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const calendarRepo = manager.getRepository(PayrollCalendar);
  const componentRepo = manager.getRepository(PayrollComponent);
  const structureRepo = manager.getRepository(SalaryStructure);
  const structureComponentRepo = manager.getRepository(
    SalaryStructureComponent,
  );
  const schemeRepo = manager.getRepository(StatutoryScheme);
  const ruleRepo = manager.getRepository(StatutoryRuleVersion);
  const bandRepo = manager.getRepository(StatutoryTaxBand);
  const accountingRepo = manager.getRepository(PayrollAccountingMapping);
  const active = options.mode === 'active';
  const recordStatus = active ? 'ACTIVE' : 'INACTIVE';

  let calendar = await calendarRepo.findOne({
    where: { companyId: company.id, code: PAYROLL_CALENDAR_CODE },
  });
  if (!calendar) {
    calendar = await calendarRepo.save(
      calendarRepo.create({
        companyId: company.id,
        code: PAYROLL_CALENDAR_CODE,
        name: PAYROLL_CALENDAR_NAME,
        frequency: 'MONTHLY',
        cutoffDay: 20,
        paymentDay: 28,
        timezone: 'Africa/Dar_es_Salaam',
        currency: 'TZS',
        isDefault: active,
        status: recordStatus,
      }),
    );
  }

  const componentByCode = new Map<string, PayrollComponent>();
  let createdComponentCount = 0;
  for (const seed of COMPONENT_SEEDS) {
    let component = await componentRepo.findOne({
      where: { companyId: company.id, code: seed.code },
    });
    if (!component) {
      component = await componentRepo.save(
        componentRepo.create({
          companyId: company.id,
          code: seed.code,
          name: seed.name,
          componentType: seed.componentType,
          frequency: seed.frequency,
          calculationMethod: seed.calculationMethod,
          taxTreatment: seed.taxTreatment,
          taxablePercentage: seed.taxablePercentage,
          pensionable: seed.pensionable,
          healthInsuranceApplicable: seed.healthInsuranceApplicable,
          includedInGross: seed.includedInGross,
          includedInNet: seed.includedInNet,
          includedInEmployerCost: seed.includedInEmployerCost,
          subjectToProration: seed.subjectToProration,
          allowManualInput: seed.allowManualInput,
          allowNegativeAmount: seed.allowNegativeAmount,
          calculationOrder: seed.calculationOrder,
          calculationConfiguration: active
            ? (seed.calculationConfiguration ?? null)
            : {
                ...(seed.calculationConfiguration ?? {}),
                finance_verified: false,
                seed_review_required: true,
              },
          generalLedgerAccountCode: seed.generalLedgerAccountCode ?? null,
          liabilityAccountCode: seed.liabilityAccountCode ?? null,
          expenseAccountCode: seed.expenseAccountCode ?? null,
          isSystemComponent: seed.isSystemComponent,
          status: recordStatus,
        }),
      );
      createdComponentCount += 1;
    }
    componentByCode.set(component.code, component);
    if (component.generalLedgerAccountCode && component.liabilityAccountCode) {
      const mapping = await accountingRepo.findOne({
        where: { companyId: company.id, componentCode: component.code },
      });
      if (!mapping) {
        await accountingRepo.save(
          accountingRepo.create({
            companyId: company.id,
            componentCode: component.code,
            debitAccountCode:
              component.expenseAccountCode ??
              component.generalLedgerAccountCode,
            creditAccountCode: component.liabilityAccountCode,
            dimensions: { seeded: true, source: '038-payroll-baseline' },
          }),
        );
      }
    }
  }

  let structure = await structureRepo.findOne({
    where: {
      companyId: company.id,
      code: SALARY_STRUCTURE_CODE,
      versionNumber: 1,
    },
  });
  const structureAlreadyExisted = !!structure;
  if (!structure) {
    structure = await structureRepo.save(
      structureRepo.create({
        companyId: company.id,
        code: SALARY_STRUCTURE_CODE,
        versionNumber: 1,
        name: SALARY_STRUCTURE_NAME,
        currency: 'TZS',
        effectiveFrom: PAYROLL_EFFECTIVE_FROM,
        effectiveTo: null,
        isLocked: false,
        status: active
          ? SalaryStructureStatusEnum.ACTIVE
          : SalaryStructureStatusEnum.DRAFT,
        metadata: { seeded: true, source: '038-payroll-baseline' },
        createdByCompanyUserId: null,
      }),
    );
    // Components only for a newly created structure; existing structures
    // (and any user-modified components on them) are left unchanged.
    for (const seed of SALARY_STRUCTURE_COMPONENT_SEEDS) {
      const component = componentByCode.get(seed.componentCode);
      if (!component) {
        throw new Error(
          `Payroll component "${seed.componentCode}" must exist before salary structure seeding.`,
        );
      }
      await structureComponentRepo.save(
        structureComponentRepo.create({
          companyId: company.id,
          salaryStructureId: structure.id,
          componentId: component.id,
          defaultAmount: seed.defaultAmount,
          defaultRate: seed.defaultRate,
          calculationOrder: seed.calculationOrder,
          configuration: seed.configuration ?? null,
        }),
      );
    }
  }

  let createdSchemeCount = 0;
  let createdRuleCount = 0;
  for (const seed of TZ_STATUTORY_SCHEME_SEEDS) {
    let scheme = await schemeRepo.findOne({
      where: { companyId: company.id, code: seed.code },
    });
    if (!scheme) {
      scheme = await schemeRepo.save(
        schemeRepo.create({
          companyId: company.id,
          code: seed.code,
          name: seed.name,
          schemeType: seed.schemeType,
          jurisdiction: seed.jurisdiction,
          status: recordStatus,
        }),
      );
      createdSchemeCount += 1;
    }
    const existingRules = await ruleRepo.find({
      where: { companyId: company.id, schemeId: scheme.id },
    });
    const baselineRule = existingRules.find(
      (candidate) =>
        candidate.effectiveFrom === PAYROLL_EFFECTIVE_FROM &&
        candidate.configuration?.source === '038-payroll-baseline',
    );
    if (baselineRule) continue;
    // Retire only the old, unapproved seed sample. Keep all rules a company
    // user approved and preserve historical seed versions.
    for (const prior of existingRules) {
      if (
        prior.configuration?.source === '038-payroll-baseline' &&
        prior.approvedByCompanyUserId === null &&
        prior.effectiveFrom < PAYROLL_EFFECTIVE_FROM &&
        prior.effectiveTo === null
      ) {
        prior.status = 'DRAFT';
        prior.approvedAt = null;
        prior.effectiveTo = '2026-06-30';
        await ruleRepo.save(prior);
      }
    }
    const versionNumber =
      Math.max(
        0,
        ...existingRules.map((candidate) => candidate.versionNumber),
      ) + 1;
    const rule = await ruleRepo.save(
      ruleRepo.create({
        companyId: company.id,
        schemeId: scheme.id,
        versionNumber,
        calculationMethod: seed.rule.calculationMethod,
        employeeRate: seed.rule.employeeRate,
        employerRate: seed.rule.employerRate,
        maximumBasis: seed.rule.maximumBasis,
        minimumBasis: seed.rule.minimumBasis,
        deductEmployeeBeforeTax: seed.rule.deductEmployeeBeforeTax,
        effectiveFrom: PAYROLL_EFFECTIVE_FROM,
        effectiveTo: null,
        status: 'DRAFT',
        approvedByCompanyUserId: null,
        approvedAt: null,
        configuration: seed.rule.configuration ?? null,
      }),
    );
    createdRuleCount += 1;
    for (const bandSeed of seed.bands ?? []) {
      await bandRepo.save(
        bandRepo.create({
          ruleVersionId: rule.id,
          lowerLimit: bandSeed.lowerLimit,
          upperLimit: bandSeed.upperLimit,
          baseTax: bandSeed.baseTax,
          ratePercent: bandSeed.ratePercent,
          sortOrder: bandSeed.sortOrder,
        }),
      );
    }
  }

  // The earlier 3% + 3% NHIF sample had no verified source. Retire only a
  // seed-only scheme that a company user never approved.
  const legacyHealthScheme = await schemeRepo.findOne({
    where: { companyId: company.id, code: 'NHIF' },
  });
  if (legacyHealthScheme) {
    const healthRules = await ruleRepo.find({
      where: { companyId: company.id, schemeId: legacyHealthScheme.id },
    });
    const seedOnly =
      healthRules.length > 0 &&
      healthRules.every(
        (rule) =>
          rule.configuration?.source === '038-payroll-baseline' &&
          rule.approvedByCompanyUserId === null,
      );
    if (seedOnly) {
      legacyHealthScheme.status = 'INACTIVE';
      await schemeRepo.save(legacyHealthScheme);
    }
  }

  options.log(
    'PayrollBaseline',
    `Created ${createdComponentCount} new payroll components, ` +
      `${structureAlreadyExisted ? 'salary structure already existed (left unchanged)' : 'created salary structure'}, ` +
      `and ${createdSchemeCount} statutory schemes plus ${createdRuleCount} draft rule versions for company "${company.name}"`,
  );
}

export async function provisionFinanceProducts(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const productRepo = manager.getRepository(EmployeeFinanceProduct);
  let createdCount = 0;
  for (const seed of FINANCE_PRODUCT_SEEDS) {
    const product = await productRepo.findOne({
      where: { companyId: company.id, code: seed.code },
    });
    if (product) continue;
    await productRepo.save(
      productRepo.create({
        companyId: company.id,
        code: seed.code,
        productType: seed.productType,
        name: seed.name,
        description: seed.description,
        interestMethod: seed.interestMethod,
        annualInterestRate: seed.annualInterestRate,
        processingFeeMethod: 'NONE',
        processingFeeValue: '0.0000',
        minimumAmount: seed.minimumAmount,
        maximumAmount: seed.maximumAmount,
        maximumSalaryMultiple: seed.maximumSalaryMultiple,
        minimumTermMonths: seed.minimumTermMonths,
        maximumTermMonths: seed.maximumTermMonths,
        minimumServiceMonths: seed.minimumServiceMonths,
        maximumInstallmentPercentage: seed.maximumInstallmentPercentage,
        maximumActiveAccounts: seed.maximumActiveAccounts,
        requiresConfirmation: seed.requiresConfirmation,
        allowDuringProbation: seed.allowDuringProbation,
        allowRescheduling: seed.allowRescheduling,
        allowDeferment: seed.allowDeferment,
        allowEarlySettlement: seed.allowEarlySettlement,
        allowAdditionalRepayment: seed.allowAdditionalRepayment,
        requiredDocumentTypes: seed.requiredDocumentTypes,
        eligibilityConfiguration: {
          ...seed.eligibilityConfiguration,
          seeded: true,
          source: '039-employee-finance-products',
        },
        approvalConfiguration: {
          ...seed.approvalConfiguration,
          seeded: true,
          source: '039-employee-finance-products',
        },
        effectiveFrom: FINANCE_PRODUCT_EFFECTIVE_FROM,
        effectiveTo: null,
        isLocked: false,
        status: options.mode === 'active' ? 'ACTIVE' : 'INACTIVE',
      }),
    );
    createdCount += 1;
  }
  options.log(
    'EmployeeFinanceProducts',
    `Created ${createdCount} new products (${FINANCE_PRODUCT_SEEDS.length - createdCount} already existed, left unchanged) for company "${company.name}"`,
  );
}
