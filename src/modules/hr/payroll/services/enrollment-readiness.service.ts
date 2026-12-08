import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import {
  Between,
  EntityManager,
  In,
  LessThanOrEqual,
  MoreThanOrEqual,
  IsNull,
} from 'typeorm';
import Decimal from 'decimal.js';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { taxIdentificationDigits } from '../../../../common/utils/tax-identification.util';
import { EmploymentContractStatus } from '../../contracts/entities/employment-contract.entity';
import { CostCenter } from '../../cost-centers/entities/cost-center.entity';
import {
  EmployeeFinanceAccount,
  EmployeeFinanceInstallment,
} from '../../employee-finance/entities/employee-finance-account.entities';
import {
  EmployeeFinanceAccountStatusEnum,
  EmployeeFinanceInstallmentStatusEnum,
  EmployeeFinanceProductTypeEnum,
} from '../../employee-finance/employee-finance.enums';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeBankAccount } from '../../employees/entities/employee-bank-account.entity';
import { EmployeeIdentification } from '../../employees/entities/employee-identification.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { IdentificationTypeEnum } from '../../employees/enums/identification-type.enum';
import { Position } from '../../positions/entities/position.entity';
import {
  EmployeePayrollEnrollment,
  EmployeeStatutoryMembership,
} from '../entities/employee-payroll-enrollment.entities';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import { PayrollPeriodInput } from '../entities/payroll-run.entity';
import { PayrollOvertimeRequest } from '../entities/payroll-overtime-request.entity';
import { PayrollPolicy } from '../entities/payroll-policy.entity';
import { PayrollAccountingMapping } from '../entities/payroll-accounting.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import {
  EnrollmentInputMembership,
  PayrollEnrollmentInputs,
} from '../entities/payroll-enrollment-inputs.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import { SalaryGrade } from '../entities/salary-grade.entity';
import { StatutorySchemeVersion } from '../entities/statutory.entities';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryStructureStatusEnum,
  StatutoryApplicabilityEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  enrollmentHref,
  enrollmentStatutoryContext,
  EnrollmentValidationInput,
  setupHref,
  validateEnrollment,
  ValidationCheck,
} from './enrollment-validation';
import { PayrollMoney } from './payroll-money.util';
import {
  contractCheck,
  loadPayrollContracts,
  payrollContractWarning,
  payrollContractWindow,
} from './payroll-contract-warning';
import {
  acceptsPeriodInput,
  replacesPlaceholder,
  resolveEmployeePayrollComponents,
} from './employee-payroll-components.service';
import { countPayrollEmployerHeadcount } from './payroll-employer-headcount';
import { PayrollSetupStatusService } from './payroll-setup-status.service';
import {
  fitSalaryOverridesToStructure,
  type StructureLineWithComponent,
} from './salary-breakdown';
import { SalaryStructureResolver } from './salary-structures.service';
import { statutorySkipReason } from './statutory-calculator';
import { StatutoryConfigurationService } from './statutory-configuration.service';

const Status = EmployeePayrollEnrollmentStatusEnum;
const approved = [
  EmployeeCompensationVersionStatusEnum.ACTIVE,
  EmployeeCompensationVersionStatusEnum.SCHEDULED,
  EmployeeCompensationVersionStatusEnum.SUPERSEDED,
];

type PreviewAdjustment = {
  code: string;
  name: string;
  amount: string;
  outstandingBalance: string | null;
  source: 'EMPLOYEE_FINANCE' | 'AUTHORIZED';
  accountId?: number;
  category: 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';
};

export function coversDate(
  from: string | null,
  to: string | null,
  date: string,
) {
  return (!from || from <= date) && (!to || to >= date);
}

// jsonb does not preserve property order. Normalize before comparing revisions.
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value === null || typeof value !== 'object' || value instanceof Date)
    return value;
  const entries = Object.entries(value as Record<string, unknown>);
  return Object.fromEntries(
    entries
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonicalize(item)]),
  );
}

export const enrollmentFingerprint = (value: unknown) =>
  createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex');

export type SetupReadinessCache = Map<
  string,
  ReturnType<PayrollSetupStatusService['statusForCompany']>
>;

@Injectable()
export class EnrollmentReadinessService {
  constructor(
    private readonly setup: PayrollSetupStatusService,
    private readonly statutory: StatutoryConfigurationService,
    private readonly resolver: SalaryStructureResolver,
  ) {}

  async evaluate(
    actor: AuthenticatedUser | undefined,
    manager: EntityManager,
    row: EmployeePayrollEnrollment,
    targetDate = row.effectiveFrom,
    options?: {
      allowHold?: boolean;
      setupCache?: SetupReadinessCache;
      periodBasicSalary?: string;
      splitBasic?: boolean;
      periodSalary?: EmployeeCompensationVersion[];
    },
  ) {
    const { companyId, employeeId } = row;
    const date = targetDate;
    const historical =
      date !== row.effectiveFrom ||
      row.status === Status.ENDED ||
      row.status === Status.ACTIVE;
    const period = manager.getRepository(PayrollPeriod);
    const compensationRepo = manager.getRepository(EmployeeCompensationVersion);
    const window = {
      startDate: LessThanOrEqual(date),
      endDate: MoreThanOrEqual(date),
    };
    const setupKey = `${companyId}:${row.calendarId}:${date}`;
    const setupRequest =
      options?.setupCache?.get(setupKey) ??
      (actor
        ? this.setup.status(actor, date, row.calendarId, manager)
        : this.setup.statusForCompany(
            companyId,
            date,
            row.calendarId,
            manager,
          ));
    options?.setupCache?.set(setupKey, setupRequest);
    const [
      setup,
      employee,
      settings,
      calendar,
      firstPeriod,
      salary,
      profile,
      staged,
      bank,
      contracts,
      taxIds,
      resolved,
      rawSchemes,
      gradeList,
      headcount,
    ] = await Promise.all([
      setupRequest,
      row.employee
        ? Promise.resolve(row.employee)
        : manager
            .getRepository(Employee)
            .findOneBy({ company_id: companyId, id: employeeId }),
      manager.getRepository(PayrollSettings).findOneBy({ companyId }),
      manager
        .getRepository(PayrollCalendar)
        .findOneBy({ companyId, id: row.calendarId }),
      period.findOneBy({ companyId, calendarId: row.calendarId, ...window }),
      compensationRepo.find({
        where: [
          {
            companyId,
            employeeId,
            effectiveFrom: LessThanOrEqual(date),
            effectiveTo: IsNull(),
            status: In(approved),
          },
          {
            companyId,
            employeeId,
            effectiveFrom: LessThanOrEqual(date),
            effectiveTo: MoreThanOrEqual(date),
            status: In(approved),
          },
        ],
        order: { effectiveFrom: 'DESC', id: 'DESC' },
      }),
      manager
        .getRepository(EmployeePayrollProfile)
        .findOneBy({ companyId, employeeId }),
      manager
        .getRepository(PayrollEnrollmentInputs)
        .findOneBy({ enrollmentId: row.id }),
      row.bankAccountId
        ? manager
            .getRepository(EmployeeBankAccount)
            .findOneBy({ employee_id: employeeId, id: row.bankAccountId })
        : Promise.resolve(null),
      loadPayrollContracts(manager, companyId, [employeeId]),
      manager.getRepository(EmployeeIdentification).findBy({
        employee_id: employeeId,
        identification_type: IdentificationTypeEnum.TAX_ID,
        is_verified: true,
      }),
      row.salaryStructureCode
        ? this.resolver.resolve(
            companyId,
            row.salaryStructureCode,
            date,
            manager,
          )
        : Promise.resolve(null),
      this.statutory.effectiveSchemeInputs(companyId, date, manager),
      manager
        .getRepository(SalaryGrade)
        .findBy({ companyId, status: PayrollRecordStatusEnum.ACTIVE }),
      countPayrollEmployerHeadcount(manager, companyId, date),
    ]);
    if (!employee || employee.company_id !== companyId)
      throw new NotFoundException('Employee not found.');
    const employeeHref = `/dashboard/employees/profile/${encodeURIComponent(employee.employee_no)}`;
    const inputs = staged?.payload;
    const memberships: EnrollmentInputMembership[] =
      inputs?.memberships ??
      (
        await manager
          .getRepository(EmployeeStatutoryMembership)
          .findBy({ companyId, employeeId })
      ).map((membership) => ({
        schemeCode: membership.schemeCode,
        membershipNumber: membership.membershipNumber,
        effectiveFrom: membership.effectiveFrom,
        effectiveTo: membership.effectiveTo,
        verificationReference: null,
        exceptionReference: null,
      }));
    const onDate = memberships.filter((item) =>
      coversDate(item.effectiveFrom, item.effectiveTo, date),
    );
    const verifiedTins = taxIds.filter(
      (item) =>
        taxIdentificationDigits(item.identification_number) &&
        coversDate(item.issue_date, item.expiry_date, date),
    );
    const inferredTin =
      inputs &&
      !inputs.profile.taxpayerIdentificationNumber?.trim() &&
      [Status.DRAFT, Status.RETURNED, Status.REJECTED].includes(row.status)
        ? [...verifiedTins].sort(
            (a, b) =>
              Number(b.is_primary) - Number(a.is_primary) || b.id - a.id,
          )[0]?.identification_number
        : undefined;
    const inputsWithVerifiedTin =
      inferredTin && inputs
        ? {
            ...inputs,
            profile: {
              ...inputs.profile,
              taxpayerIdentificationNumber: inferredTin,
            },
          }
        : null;
    const tax = (inputsWithVerifiedTin ?? inputs)?.profile ?? profile;
    const normalizedTin = taxIdentificationDigits(
      tax?.taxpayerIdentificationNumber,
    );
    const taxId = verifiedTins.find(
      (item) =>
        taxIdentificationDigits(item.identification_number) === normalizedTin,
    );
    const duplicatePayrollNumber = tax?.payrollNumber
      ? await manager
          .getRepository(EmployeePayrollProfile)
          .createQueryBuilder('profile')
          .where(
            'profile.companyId = :companyId AND profile.employeeId <> :employeeId',
            { companyId, employeeId },
          )
          .andWhere(
            'lower(trim(profile.payrollNumber)) = lower(:payrollNumber)',
            { payrollNumber: tax.payrollNumber },
          )
          .getExists()
      : false;
    const versionIds = rawSchemes.flatMap((item) =>
      item.versionId === null ? [] : [item.versionId],
    );
    const versions = versionIds.length
      ? await manager
          .getRepository(StatutorySchemeVersion)
          .findBy({ companyId, id: In(versionIds) })
      : [];
    const schemes = rawSchemes.map((item) => ({
      ...item,
      membershipNumberRequired: versions.some(
        (version) =>
          version.id === item.versionId && version.membershipNumberRequired,
      ),
    }));
    const compensation = historical
      ? salary[0]
      : salary.find(
          (item) =>
            item.id === row.compensationVersionId &&
            item.status !== EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        );
    const position = employee.primary_position_id
      ? await manager.getRepository(Position).findOneBy({
          company_id: companyId,
          id: employee.primary_position_id,
        })
      : null;
    const positionGradeId = position?.payroll_salary_grade_id;
    const gradeCode =
      row.gradeCode ??
      gradeList.find((item) => item.id === positionGradeId)?.code ??
      gradeList.find((item) => item.id === resolved?.structure.salaryGradeId)
        ?.code ??
      null;
    const grade = gradeList.find((item) => item.code === gradeCode) ?? null;
    const adjustments = await this.adjustments(
      manager,
      row,
      date,
      firstPeriod,
      inputs?.deductions ?? [],
      !compensation || !settings || compensation.currency === settings.currency,
    );
    const periodInputs = firstPeriod
      ? await manager.getRepository(PayrollPeriodInput).find({
          where: {
            companyId,
            employeeId,
            periodId: firstPeriod.id,
            status: 'APPROVED',
          },
          order: { id: 'ASC' },
        })
      : [];
    const inputComponents = periodInputs.length
      ? await manager.getRepository(SalaryComponent).findBy({
          companyId,
          code: In([
            ...new Set(periodInputs.map((item) => item.componentCode)),
          ]),
        })
      : [];
    const periodComponents = periodInputs.flatMap((item) => {
      const component = inputComponents.find(
        (entry) => entry.code === item.componentCode,
      );
      return component && acceptsPeriodInput(component)
        ? [{ component, amount: item.amount }]
        : [];
    });
    const baseLines = resolved?.lines ?? [];
    const overtime = firstPeriod
      ? await this.approvedOvertime(
          manager,
          firstPeriod,
          row,
          baseLines,
          options?.periodSalary ?? (compensation ? [compensation] : []),
        )
      : null;
    const individual = await resolveEmployeePayrollComponents(
      manager,
      companyId,
      employeeId,
      date,
      options?.periodBasicSalary && firstPeriod
        ? {
            startDate: firstPeriod.startDate,
            endDate: firstPeriod.endDate,
            prorationMethod: settings?.prorationMethod,
            splitBasic: options.splitBasic,
          }
        : undefined,
    );
    const assignmentCodes = new Set(
      individual.lines.map((line) => line.component.code),
    );
    const assignedLines = individual.lines.filter(({ component }) => {
      if (
        baseLines.some(
          (line) =>
            line.component.code === component.code &&
            !replacesPlaceholder(line),
        ) ||
        adjustments.lines.some((line) => line.code === component.code) ||
        periodComponents.some((item) => item.component.code === component.code)
      ) {
        individual.problems.push(
          `${component.code} duplicates a salary component, period input, or authorized deduction.`,
        );
        return false;
      }
      return true;
    });
    const duplicatePeriodInput = periodComponents.some(
      ({ component }) =>
        adjustments.lines.some((line) => line.code === component.code) ||
        baseLines.some(
          (line) =>
            line.component.code === component.code &&
            ![
              SalaryComponentCalculationEnum.VARIABLE,
              SalaryComponentCalculationEnum.CALCULATED,
              SalaryComponentCalculationEnum.POLICY_BASED,
            ].includes(line.calculationMethod),
        ),
    );
    const input: EnrollmentValidationInput = {
      enrollmentId: row.id,
      effectiveFrom: date,
      setup: {
        complete: setup.complete,
        incompleteSteps: setup.steps.filter((item) => !item.complete),
      },
      employee: {
        id: employeeId,
        employmentStatus: employee.employment_status,
        hireDate: employee.hire_date,
        employmentType: employee.employment_type,
      },
      calendar: calendar
        ? {
            id: calendar.id,
            name: calendar.name,
            status: calendar.status,
            periods: firstPeriod ? [firstPeriod] : [],
          }
        : null,
      profile: tax
        ? {
            ...tax,
            payrollNumberDuplicated: duplicatePayrollNumber,
            payrollHold: profile?.payrollHold ?? false,
            payrollHoldReason: profile?.payrollHoldReason ?? null,
          }
        : null,
      compensation: compensation
        ? {
            id: compensation.id,
            status:
              compensation.status ===
              EmployeeCompensationVersionStatusEnum.SUPERSEDED
                ? EmployeeCompensationVersionStatusEnum.ACTIVE
                : compensation.status,
            effectiveFrom: compensation.effectiveFrom,
            effectiveTo: compensation.effectiveTo,
            baseSalary: compensation.baseSalary,
            currency: compensation.currency,
            overrides: fitSalaryOverridesToStructure(
              compensation.componentOverrides,
              new Set(resolved?.lines.map((line) => line.component.code) ?? []),
            ),
          }
        : null,
      structureCode: row.salaryStructureCode,
      structure: resolved
        ? {
            ...resolved.structure,
            // The resolver only returns approved versions within their dated window.
            status: SalaryStructureStatusEnum.ACTIVE,
            lines: [
              ...baseLines.filter(
                (line) =>
                  !assignmentCodes.has(line.component.code) ||
                  !replacesPlaceholder(line),
              ),
              ...assignedLines,
            ],
          }
        : null,
      gradeCode,
      grade,
      paymentMethod: row.paymentMethod,
      bankAccountId: row.bankAccountId,
      bankAccount: bank ? { id: bank.id, employeeId: bank.employee_id } : null,
      statutorySchemes: schemes,
      memberships: onDate,
      employerSector: settings?.employerSector ?? null,
      employerHeadcount: headcount,
      periodComponents: [
        ...periodComponents,
        ...(overtime?.input ? [overtime.input] : []),
      ],
      periodBasicSalary: options?.periodBasicSalary,
      negativeNetSalaryPolicy: settings?.negativeNetSalaryPolicy ?? null,
      additionalLines: adjustments.lines.map(
        ({ code, name, amount, category }) => ({
          code,
          name,
          amount,
          category,
        }),
      ),
    };
    const validation = validateEnrollment(input);
    const checks: ValidationCheck[] = validation.checks;
    const add = (
      code: string,
      passed: boolean,
      message: string,
      fixHref = `/dashboard/payroll/enrollment/${row.id}`,
    ) =>
      checks.push({
        code,
        severity: 'ERROR',
        passed,
        message,
        ...(!passed && { fixHref }),
      });
    const requireExistingCheck = (code: string) => {
      const check = checks.find((item) => item.code === code);
      if (check) check.severity = 'ERROR';
    };
    requireExistingCheck('EMPLOYEE_STATUS');
    requireExistingCheck('GRADE_BAND');
    if (!options?.allowHold) requireExistingCheck('PAYROLL_HOLD');
    if (!gradeCode)
      add('GRADE_ASSIGNED', false, 'Assign an active salary grade.');
    if (positionGradeId || resolved?.structure.salaryGradeId) {
      const fits =
        (!positionGradeId || grade?.id === positionGradeId) &&
        (!resolved?.structure.salaryGradeId ||
          grade?.id === resolved.structure.salaryGradeId);
      add(
        'GRADE_ASSIGNMENT',
        fits,
        fits
          ? 'The payroll grade matches the job and structure.'
          : 'Select the payroll grade assigned to the employee’s job and a structure for that grade.',
      );
    }
    const maximumBasic = resolved?.structure.maximumBasic;
    if (maximumBasic && compensation)
      add(
        'MAXIMUM_BASIC',
        PayrollMoney.toCents(compensation.baseSalary) <=
          PayrollMoney.toCents(maximumBasic),
        'Basic salary must be within the structure maximum.',
      );
    const contractWarning = payrollContractWarning(
      contracts,
      payrollContractWindow(row, date, firstPeriod),
      employee.employee_no,
    );
    checks.push(contractCheck(contractWarning));
    add(
      'SALARY_OVERLAP',
      salary.length <= 1,
      salary.length > 1
        ? 'Two approved salary versions overlap on this date.'
        : 'No overlapping approved salary versions.',
    );
    if (
      historical &&
      compensation &&
      compensation.salaryStructureCode?.trim().toUpperCase() !==
        row.salaryStructureCode
    )
      add(
        'SALARY_REVISION_APPROVAL',
        false,
        'A different salary structure is effective in this period. Approve and activate a replacement enrollment.',
      );
    const overlap = await manager
      .getRepository(EmployeePayrollEnrollment)
      .findOneBy({
        companyId,
        employeeId,
        status: Status.ACTIVE,
        effectiveFrom: MoreThanOrEqual(row.effectiveFrom),
      });
    add(
      'ENROLLMENT_OVERLAP',
      !overlap || overlap.id === row.id,
      'A replacement must start after the current active enrollment.',
    );
    const verifiedBank =
      !!bank &&
      bank.verification_status === 'VERIFIED' &&
      coversDate(bank.effective_from, bank.effective_to, date) &&
      bank.account_currency === (compensation?.currency ?? settings?.currency);
    if (row.paymentMethod === 'BANK_TRANSFER')
      add(
        'BANK_VERIFIED',
        verifiedBank,
        verifiedBank
          ? 'Bank account is verified and effective for this currency.'
          : 'Select a verified bank account effective on this date for the salary currency.',
        employeeHref,
      );
    const statutoryContext = enrollmentStatutoryContext(input);
    const paye = schemes.some(
      (scheme) =>
        scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
        !statutorySkipReason(scheme, statutoryContext),
    );
    const tinCheck = checks.find((item) => item.code === 'TIN');
    if (paye && tinCheck) {
      tinCheck.passed = Boolean(taxId);
      if (taxId) {
        tinCheck.message = 'The TIN matches a verified employee tax ID.';
      } else if (verifiedTins.length) {
        tinCheck.message = `Enter the TIN from a verified employee tax ID that is valid on ${date}.`;
        tinCheck.fixHint = 'Open the enrollment to edit the payroll profile.';
        tinCheck.fixHref = enrollmentHref(row.id);
      } else {
        tinCheck.message = `Add or verify an employee tax ID in Employee Management that is valid on ${date}.`;
        tinCheck.fixHint = 'Open the employee’s Identifications section.';
        tinCheck.fixHref = `${employeeHref}?missing=identifications`;
      }
    }
    add(
      'INCOME_TAX_RULE',
      paye,
      paye
        ? 'An approved income tax rule applies.'
        : `No approved income tax rule applies to this employee on ${date}. Check the tax residency and the rule’s effective dates and eligibility.`,
      setupHref('statutory'),
    );
    const taxProfileComplete = Boolean(
      tax?.employmentTaxCategory?.trim() && tax?.taxResidencyCode?.trim(),
    );
    add(
      'TAX_PROFILE',
      taxProfileComplete,
      taxProfileComplete
        ? 'Tax residency and employment tax category are recorded.'
        : 'Set the tax residency and employment tax category in the payroll profile.',
    );
    const pension = schemes.filter(
      (scheme) => scheme.schemeType === StatutorySchemeTypeEnum.PENSION,
    );
    const pensionMemberships = onDate.filter((item) =>
      pension.some((scheme) => scheme.schemeCode === item.schemeCode),
    );
    const requiredPensions = pension.filter(
      (scheme) =>
        scheme.membershipNumberRequired &&
        !statutorySkipReason(scheme, {
          ...statutoryContext,
          memberships: [...statutoryContext.memberships, scheme.schemeCode],
        }),
    );
    const pensionCovered = requiredPensions.every((scheme) =>
      pensionMemberships.some(
        (item) =>
          item.schemeCode === scheme.schemeCode &&
          item.membershipNumber &&
          item.verificationReference,
      ),
    );
    const conflictingPension =
      pensionMemberships.length > 1 &&
      pensionMemberships.filter((item) => !item.exceptionReference).length > 1;
    add(
      'PENSION_ELIGIBILITY',
      pensionCovered && !conflictingPension,
      conflictingPension
        ? 'Conflicting pension memberships need an approved exception reference.'
        : !pensionCovered
          ? 'Add a verified membership for the applicable pension scheme.'
          : 'Pension eligibility verified.',
    );
    add(
      'SCHEME_VERSIONS',
      onDate.every((item) =>
        schemes.some((scheme) => scheme.schemeCode === item.schemeCode),
      ),
      'Every statutory membership needs an enabled, approved scheme effective on this date.',
    );
    const health = onDate.filter((item) =>
      schemes.some(
        (scheme) =>
          scheme.schemeCode === item.schemeCode &&
          scheme.schemeType === StatutorySchemeTypeEnum.HEALTH_INSURANCE,
      ),
    );
    add(
      'HEALTH_ELIGIBILITY',
      health.every((item) => item.verificationReference),
      health.length
        ? 'Applicable health scheme memberships require a verification reference.'
        : 'No employee health scheme selected.',
    );
    const loan = onDate.filter(
      (item) =>
        item.schemeCode === 'HESLB' ||
        schemes.some(
          (scheme) =>
            scheme.schemeCode === item.schemeCode &&
            scheme.applicability ===
              StatutoryApplicabilityEnum.LOAN_BENEFICIARIES,
        ),
    );
    add(
      'STUDENT_LOAN_ELIGIBILITY',
      loan.every((item) => item.membershipNumber && item.verificationReference),
      loan.length
        ? 'Student loan deductions require a verified repayment reference and membership number.'
        : 'No applicable student loan selected.',
    );
    const duplicates = adjustments.lines.filter(({ code }) =>
      resolved?.lines.some(
        ({ component }) =>
          component.code === code &&
          component.calculationMethod !==
            SalaryComponentCalculationEnum.INSTALMENT &&
          component.calculationMethod !==
            SalaryComponentCalculationEnum.POLICY_BASED,
      ),
    );
    add(
      'AUTHORIZED_DEDUCTIONS',
      !adjustments.problems.length && !duplicates.length,
      duplicates.length
        ? 'An authorized adjustment duplicates a salary structure component.'
        : adjustments.problems.join(' ') ||
            'Applicable individual deductions are authorized.',
    );
    const allocations = inputs?.expenseAllocations ?? [];
    const costCenters = [
      ...new Set(
        [row.costCenter, ...allocations.map((item) => item.costCenter)].filter(
          (item): item is string => !!item,
        ),
      ),
    ];
    const accountingCenters = costCenters.length
      ? await manager.getRepository(CostCenter).findBy({
          company_id: companyId,
          code: In(costCenters),
          status: 'active',
        })
      : [];
    const mapped = validation.preview?.lines.length
      ? await manager.getRepository(PayrollAccountingMapping).find({
          where: {
            companyId,
            component: {
              code: In([
                ...new Set(validation.preview.lines.map((item) => item.code)),
              ]),
            },
          },
          relations: { component: true },
          order: { id: 'ASC' },
        })
      : [];
    const postedCodes =
      validation.preview?.lines.map((item) => item.code) ?? [];
    add(
      'ACCOUNTING_DIMENSIONS',
      accountingCenters.length === costCenters.length &&
        postedCodes.every((code) =>
          mapped.some((mapping) => mapping.component?.code === code),
        ),
      'Use active cost centres and ensure that every payable component has a GL mapping.',
    );
    add(
      'APPROVED_PERIOD_INPUTS',
      periodComponents.length === periodInputs.length && !duplicatePeriodInput,
      duplicatePeriodInput
        ? 'A payroll period input duplicates a structure component or an authorized deduction.'
        : 'Approved period inputs require eligible components to stay active.',
    );
    add(
      'EMPLOYEE_COMPONENTS',
      !individual.problems.length,
      [...new Set(individual.problems)].join(' ') ||
        'Employee component assignments are eligible for this period.',
    );
    if (overtime?.problem)
      add('OVERTIME_CONFIGURATION', false, overtime.problem);
    add(
      'SALARY_SIMULATION',
      !!validation.preview &&
        PayrollMoney.toCents(compensation?.baseSalary) > 0n,
      validation.preview
        ? 'Salary simulation completed for this period.'
        : 'Complete the salary inputs to run a simulation.',
    );
    validation.errorCount = checks.filter(
      (item) => item.severity === 'ERROR' && !item.passed,
    ).length;
    validation.warningCount = checks.filter(
      (item) => item.severity === 'WARNING' && !item.passed,
    ).length;
    validation.ready = validation.errorCount === 0;

    const fingerprintInputs = {
      date,
      calendar: row.calendarId,
      period: firstPeriod?.id,
      compensation: compensation
        ? {
            id: compensation.id,
            base: compensation.baseSalary,
            currency: compensation.currency,
            overrides: input.compensation?.overrides,
          }
        : null,
      structure: resolved
        ? {
            id: resolved.structure.id,
            lines: resolved.lines.map((line) => [
              line.component.id,
              line.component.version,
              line.calculationMethod,
              line.calculationBase,
              line.amount,
              line.percentage,
              line.applicability,
            ]),
          }
        : null,
      schemes: validation.preview?.statutory.map((line) => [
        line.schemeCode,
        schemes.find((scheme) => scheme.schemeCode === line.schemeCode)
          ?.versionId,
      ]),
      bank: bank && { id: bank.id, changedAt: bank.updated_at },
      taxId: taxId?.id,
      taxResidency: tax?.taxResidencyCode,
      taxCategory: tax?.employmentTaxCategory,
      grade: grade
        ? [grade.id, grade.minimumAmount, grade.maximumAmount]
        : null,
      positionGradeId,
      employerSector: settings?.employerSector,
      accounting: [
        allocations,
        row.costCenter,
        ...mapped.map((item) => [
          item.id,
          item.debitAccountId,
          item.creditAccountId,
        ]),
      ],
      ...(individual.revisions.length
        ? { employeeComponents: individual.revisions }
        : {}),
      ...(overtime?.input ? { overtime: overtime.ids } : {}),
      preview: validation.preview,
    };
    const fingerprint = enrollmentFingerprint(fingerprintInputs);
    // Older approvals and runs included the signed contract ID in their hash.
    const legacyFingerprint = (id: number | undefined) =>
      enrollmentFingerprint({ ...fingerprintInputs, contract: id });
    const legacyContract = contracts.find(
      (contract) =>
        contract.status === EmploymentContractStatus.SIGNED &&
        coversDate(contract.startDate, contract.endDate, date),
    );
    return {
      validation: {
        ...validation,
        firstPeriod: firstPeriod
          ? {
              id: firstPeriod.id,
              name: firstPeriod.name,
              startDate: firstPeriod.startDate,
              endDate: firstPeriod.endDate,
            }
          : null,
        deductions: adjustments.lines,
        compensationVersionId: compensation?.id ?? null,
      },
      contractWarning,
      inputsWithVerifiedTin,
      fingerprint,
      legacyFingerprint: legacyFingerprint(legacyContract?.id),
      matchesApproval: (stored: string | null) =>
        fingerprint === stored ||
        contracts.some((contract) => legacyFingerprint(contract.id) === stored),
    };
  }

  private async approvedOvertime(
    manager: EntityManager,
    period: PayrollPeriod,
    enrollment: EmployeePayrollEnrollment,
    lines: StructureLineWithComponent[],
    salary: EmployeeCompensationVersion[],
  ) {
    const { companyId, employeeId } = enrollment;
    const rows = await manager.getRepository(PayrollOvertimeRequest).find({
      where: {
        companyId,
        employeeId,
        workDate: Between(period.startDate, period.endDate),
        status: 'APPROVED',
      },
      order: { id: 'ASC' },
    });
    if (!rows.length) return null;
    const policy = await manager
      .getRepository(PayrollPolicy)
      .findOneBy({ companyId, policyKey: 'OVERTIME', isActive: true });
    const payable = rows.filter(
      (row) =>
        !(
          policy?.treatment === 'NOT_PAID' &&
          policy.effectiveFrom <= row.workDate
        ) &&
        coversDate(
          enrollment.effectiveFrom,
          enrollment.effectiveTo,
          row.workDate,
        ),
    );
    if (!payable.length) return null;
    const line = lines.find((item) => item.component.code === 'OVERTIME');
    const component =
      line?.component ??
      (await manager
        .getRepository(SalaryComponent)
        .findOneBy({ companyId, code: 'OVERTIME' }));
    const multiplier = Number(component?.calculationConfig?.hourly_multiplier);
    const divisor = Number(component?.calculationConfig?.monthly_hours_divisor);
    if (
      !component ||
      (line?.calculationMethod ?? component.calculationMethod) !==
        SalaryComponentCalculationEnum.HOURLY_FORMULA ||
      component.status !== PayrollRecordStatusEnum.ACTIVE ||
      !component.includeInGross ||
      !(multiplier > 0 && divisor > 0)
    ) {
      return {
        problem:
          'Approved overtime requires an hourly OVERTIME component and its configured multiplier and monthly hours.',
        input: null,
      };
    }
    let amount = new Decimal(0);
    const ids: number[] = [];
    for (const row of payable) {
      const version =
        salary.find((item) =>
          coversDate(item.effectiveFrom, item.effectiveTo, row.workDate),
        ) ??
        (await manager
          .getRepository(EmployeeCompensationVersion)
          .createQueryBuilder('salary')
          .where({ companyId, employeeId, status: In(approved) })
          .andWhere(
            'salary.effectiveFrom <= :date AND (salary.effectiveTo IS NULL OR salary.effectiveTo >= :date)',
            { date: row.workDate },
          )
          .orderBy('salary.effectiveFrom', 'DESC')
          .addOrderBy('salary.id', 'DESC')
          .getOne());
      if (!version)
        return {
          problem:
            'Approved overtime requires a salary effective on each work date.',
          input: null,
        };
      if (version.componentOverrides?.OVERTIME?.excluded) continue;
      ids.push(row.id);
      amount = amount.plus(
        new Decimal(version.baseSalary)
          .times(multiplier)
          .times(row.requestedMinutes)
          .div(divisor)
          .div(60),
      );
    }
    return ids.length
      ? {
          input: {
            component,
            amount: amount.toFixed(2, Decimal.ROUND_HALF_UP),
          },
          ids,
        }
      : null;
  }

  /** Calculate due amounts using existing schedules. The preview never posts recoveries. */
  private async adjustments(
    manager: EntityManager,
    row: EmployeePayrollEnrollment,
    date: string,
    period: PayrollPeriod | null,
    authorized: NonNullable<PayrollEnrollmentInputs['payload']['deductions']>,
    currencyMatchesCompany: boolean,
  ) {
    const { companyId, employeeId } = row;
    const active = authorized.filter((item) =>
      coversDate(item.effectiveFrom, item.effectiveTo, date),
    );
    const codes = [
      ...new Set([
        'STAFF_LOAN',
        'ADVANCE',
        ...active.map((item) => item.componentCode),
      ]),
    ];
    const components = await manager.getRepository(SalaryComponent).findBy({
      companyId,
      code: In(codes),
      status: PayrollRecordStatusEnum.ACTIVE,
    });
    const lines: PreviewAdjustment[] = [];
    const problems: string[] = [];
    for (const item of active) {
      const component = components.find(
        (entry) => entry.code === item.componentCode,
      );
      if (
        !component ||
        ![
          SalaryComponentCategoryEnum.DEDUCTION,
          SalaryComponentCategoryEnum.EMPLOYER_CONTRIBUTION,
        ].includes(component.category) ||
        component.calculationMethod ===
          SalaryComponentCalculationEnum.STATUTORY ||
        ['STAFF_LOAN', 'ADVANCE'].includes(item.componentCode) ||
        !item.authorizationReference
      ) {
        problems.push(
          `${item.componentCode} requires an eligible component and authorization.`,
        );
        continue;
      }
      lines.push({
        code: component.code,
        name: component.name,
        amount: item.maximumAmount
          ? PayrollMoney.min(item.amount, item.maximumAmount)
          : item.amount,
        outstandingBalance: null,
        source: 'AUTHORIZED',
        category:
          component.category === SalaryComponentCategoryEnum.DEDUCTION
            ? 'DEDUCTION'
            : 'EMPLOYER_CONTRIBUTION',
      });
    }
    if (!period) return { lines, problems };
    const accounts = await manager.getRepository(EmployeeFinanceAccount).find({
      where: {
        companyId,
        employeeId,
        status: In([
          EmployeeFinanceAccountStatusEnum.ACTIVE,
          EmployeeFinanceAccountStatusEnum.IN_ARREARS,
          EmployeeFinanceAccountStatusEnum.RESTRUCTURED,
        ]),
      },
      order: { id: 'ASC' },
    });
    const due = accounts.length
      ? await manager.getRepository(EmployeeFinanceInstallment).findBy({
          companyId,
          employeeId,
          accountId: In(accounts.map((item) => item.id)),
          dueDate: LessThanOrEqual(period.paymentDate),
          status: In([
            EmployeeFinanceInstallmentStatusEnum.SCHEDULED,
            EmployeeFinanceInstallmentStatusEnum.PARTIALLY_PAID,
            EmployeeFinanceInstallmentStatusEnum.OVERDUE,
          ]),
        })
      : [];
    for (const account of accounts) {
      if (!currencyMatchesCompany) {
        problems.push(
          'Staff Finance recoveries require salary in the company payroll currency.',
        );
        continue;
      }
      const installments = due.filter(
        (item) =>
          item.accountId === account.id &&
          item.scheduleVersion === account.scheduleVersion,
      );
      const remaining = installments.reduce((sum, item) => {
        const amount =
          PayrollMoney.toCents(item.totalDue) -
          PayrollMoney.toCents(item.paidAmount);
        return amount > 0n ? sum + amount : sum;
      }, 0n);
      const amount = PayrollMoney.min(
        PayrollMoney.fromCents(remaining),
        account.outstandingTotal,
      );
      if (PayrollMoney.toCents(amount) <= 0n) continue;
      const code =
        account.productType === EmployeeFinanceProductTypeEnum.STAFF_LOAN
          ? 'STAFF_LOAN'
          : 'ADVANCE';
      const component = components.find((entry) => entry.code === code);
      if (!component) {
        problems.push(
          `An active ${code} salary component is required for scheduled recoveries.`,
        );
        continue;
      }
      lines.push({
        code,
        name: component.name,
        amount,
        outstandingBalance: account.outstandingTotal,
        source: 'EMPLOYEE_FINANCE',
        accountId: account.id,
        category: 'DEDUCTION',
      });
    }
    return { lines, problems };
  }
}
