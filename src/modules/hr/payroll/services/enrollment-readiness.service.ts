import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import {
  EntityManager,
  In,
  LessThanOrEqual,
  MoreThanOrEqual,
  IsNull,
} from 'typeorm';
import Decimal from 'decimal.js';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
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
import { Employee } from '../../employees/entities/employee.entity';
import { EmployeeTaxDetails } from '../../employees/entities/employee-tax-details.entity';
import {
  employeePayrollSourceHref,
  employeePayrollNumber,
  isEmployeePayrollNumberTaken,
  resolveEmployeePayrollAssignment,
  resolveEmployeePayrollData,
  selectEmployeePayrollBank,
} from '../../employees/employee-payroll-source';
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
import { PayrollEnrollmentInputs } from '../entities/payroll-enrollment-inputs.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { Branch } from '../../branches/entities/branch.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import { SalaryGrade } from '../entities/salary-grade.entity';
import { employeeStatutoryReadiness } from './employee-statutory-readiness';
import {
  EmployeePayrollEnrollmentStatusEnum,
  NegativeNetSalaryPolicyEnum,
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryStructureStatusEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  enrollmentStatutoryContext,
  EnrollmentValidationInput,
  setupHref,
  validateEnrollment,
  ValidationCheck,
} from './enrollment-validation';
import { PayrollMoney } from './payroll-money.util';
import type {
  PayrollPeriodCalculation,
  PayrollProration,
} from './payroll-proration';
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
import { earningsRounding } from './payroll-period-settings';
import {
  SalaryStructureResolver,
  type ResolvedSalaryStructure,
} from './salary-structures.service';
import { statutorySkipReason } from './statutory-calculator';
import { StatutoryConfigurationService } from './statutory-configuration.service';

const Status = EmployeePayrollEnrollmentStatusEnum;
const attendancePremiumMetrics = {
  NIGHT_SHIFT_PREMIUM: 'night_work_minutes',
  SHIFT_ALLOWANCE: 'qualifying_shift_work',
  HOLIDAY_WORK_PREMIUM: 'holiday_work_minutes',
  REST_DAY_WORK_PREMIUM: 'rest_day_work_minutes',
} as const;
type AttendancePremiumCode = keyof typeof attendancePremiumMetrics;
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

function missingEffectiveRecord(
  label: string,
  date: string,
  records: { effectiveFrom: string; effectiveTo: string | null }[],
) {
  const message = `No ${label} is effective on ${date}.`;
  const next = records.find((record) => record.effectiveFrom > date);
  if (next)
    return `${message} The next record starts on ${next.effectiveFrom}.`;
  const lastEnd = records
    .flatMap(({ effectiveTo }) =>
      effectiveTo && effectiveTo < date ? [effectiveTo] : [],
    )
    .sort()
    .pop();
  return lastEnd ? `${message} The last record ended on ${lastEnd}.` : message;
}

const listCodes = (codes: string[]) => [...new Set(codes)].join(', ');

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
      periodCalculation?: PayrollPeriodCalculation;
      earnedPayrollWindow?: boolean;
      periodSalary?: EmployeeCompensationVersion[];
      settlementInputs?: { componentCode: string; amount: string }[];
      arrearsInputs?: { componentCode: string; amount: string }[];
      lockedFinanceDeductions?: {
        code: string;
        label: string;
        amount: string;
      }[];
    },
  ) {
    const { companyId, employeeId } = row;
    const compensationRepo = manager.getRepository(EmployeeCompensationVersion);
    const linkedSalary =
      !options?.periodCalculation &&
      row.compensationVersionId &&
      targetDate.slice(0, 7) === row.effectiveFrom.slice(0, 7)
        ? (row.compensationVersion ??
          (await compensationRepo.findOneBy({
            companyId,
            employeeId,
            id: row.compensationVersionId,
          })))
        : null;
    const date =
      linkedSalary &&
      linkedSalary.effectiveFrom > targetDate &&
      linkedSalary.effectiveFrom.slice(0, 7) === targetDate.slice(0, 7)
        ? linkedSalary.effectiveFrom
        : targetDate;
    const historical =
      targetDate !== row.effectiveFrom ||
      row.status === Status.ENDED ||
      row.status === Status.ACTIVE;
    const period = manager.getRepository(PayrollPeriod);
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
      contracts,
      resolved,
      schemes,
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
      loadPayrollContracts(manager, companyId, [employeeId]),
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
    const [source, assignment, branch] = await Promise.all([
      resolveEmployeePayrollData(manager, employee, date),
      resolveEmployeePayrollAssignment(manager, employee, date),
      employee.primary_branch_id
        ? manager.getRepository(Branch).findOne({
            where: { id: employee.primary_branch_id, company_id: companyId },
            select: { id: true, statutory_jurisdiction_code: true },
          })
        : null,
    ]);
    const { taxId, tax } = source;
    const onDate = source.memberships.map((item) => ({
      ...item,
      verificationReference: item.verifiedAt
        ? item.verificationReference
        : null,
      exceptionReference: item.verifiedAt ? item.exceptionReference : null,
    }));
    const payrollNumber = employeePayrollNumber(employee);
    const duplicatePayrollNumber = await isEmployeePayrollNumberTaken(
      manager,
      companyId,
      employeeId,
      payrollNumber,
    );
    const compensation = historical
      ? salary[0]
      : salary.find(
          (item) =>
            item.id === row.compensationVersionId &&
            item.status !== EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        );
    const positionGradeId = assignment.position?.payroll_salary_grade_id;
    const gradeCode =
      gradeList.find((item) => item.id === positionGradeId)?.code ??
      gradeList.find((item) => item.id === resolved?.structure.salaryGradeId)
        ?.code ??
      row.gradeCode;
    const salaryCurrency = compensation?.currency ?? settings?.currency;
    const bank =
      row.paymentMethod === 'BANK_TRANSFER'
        ? selectEmployeePayrollBank(source.accounts, salaryCurrency)
        : null;
    const costCenter = row.costCenterOverride
      ? row.costCenter
      : assignment.costCenter;
    const grade = gradeList.find((item) => item.code === gradeCode) ?? null;
    const adjustments = await this.adjustments(
      manager,
      row,
      date,
      firstPeriod,
      inputs?.deductions ?? [],
      !compensation || !settings || compensation.currency === settings.currency,
      options?.lockedFinanceDeductions,
    );
    const approvedPeriodInputs = firstPeriod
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
    const ordinaryCodes = new Set(
      approvedPeriodInputs.map((item) => item.componentCode),
    );
    const settlementInputs = options?.settlementInputs ?? [];
    const arrearsInputs = options?.arrearsInputs ?? [];
    if (
      settlementInputs.some((item) => ordinaryCodes.has(item.componentCode))
    ) {
      throw new ConflictException(
        'A final settlement component is already present in ordinary payroll inputs.',
      );
    }
    if (
      arrearsInputs.some(
        ({ componentCode }) =>
          ordinaryCodes.has(componentCode) ||
          settlementInputs.some((item) => item.componentCode === componentCode),
      )
    )
      throw new ConflictException(
        'An arrears component is already present in another payroll input.',
      );
    const periodInputs = [
      ...approvedPeriodInputs,
      ...settlementInputs,
      ...arrearsInputs,
    ];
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
    const unpaidAttendance =
      firstPeriod && options?.periodCalculation
        ? await this.unpaidAttendanceInput(
            manager,
            firstPeriod,
            row,
            options.periodCalculation,
          )
        : null;
    const overtime = firstPeriod
      ? await this.approvedOvertime(
          manager,
          firstPeriod,
          row,
          baseLines,
          options?.periodSalary ?? (compensation ? [compensation] : []),
          options?.periodCalculation?.snapshot ??
            (date > targetDate
              ? { payableFrom: date, payableTo: firstPeriod.endDate }
              : undefined),
        )
      : null;
    const premiums =
      firstPeriod &&
      baseLines.some(
        ({ component }) => component.code in attendancePremiumMetrics,
      )
        ? await this.attendancePremiums(
            manager,
            firstPeriod,
            row,
            options?.periodSalary ?? (compensation ? [compensation] : []),
            baseLines,
            resolved,
            options?.periodCalculation?.snapshot,
          )
        : { inputs: [], problems: [], evidence: [] };
    const individual = await resolveEmployeePayrollComponents(
      manager,
      companyId,
      employeeId,
      date,
      options?.periodCalculation,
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
    const duplicatePeriodInputs = periodComponents.filter(
      ({ component }) =>
        adjustments.lines.some((line) => line.code === component.code) ||
        baseLines.some(
          (line) =>
            line.component.code === component.code &&
            ![
              SalaryComponentCalculationEnum.VARIABLE,
              SalaryComponentCalculationEnum.CALCULATED,
              SalaryComponentCalculationEnum.DAILY_RATE,
              SalaryComponentCalculationEnum.POLICY_BASED,
            ].includes(line.calculationMethod),
        ),
    );
    for (const { component } of premiums.inputs) {
      if (
        periodComponents.some(
          (item) => item.component.code === component.code,
        ) ||
        assignedLines.some((item) => item.component.code === component.code) ||
        adjustments.lines.some((item) => item.code === component.code)
      ) {
        premiums.problems.push(
          `${component.code} already has a payroll input for this period.`,
        );
      }
    }
    const unpaidComponent = unpaidAttendance?.input?.component;
    const duplicateUnpaid =
      unpaidComponent &&
      (periodComponents.some(
        ({ component }) => component.code === unpaidComponent.code,
      ) ||
        assignedLines.some(
          ({ component }) => component.code === unpaidComponent.code,
        ) ||
        adjustments.lines.some((line) => line.code === unpaidComponent.code));
    const input: EnrollmentValidationInput = {
      enrollmentId: row.id,
      effectiveFrom: date,
      enrollmentStartDate: historical ? undefined : row.effectiveFrom,
      setup: {
        complete: setup.complete,
        incompleteSteps: setup.steps.filter((item) => !item.complete),
      },
      employee: {
        id: employeeId,
        employeeNumber: employee.employee_no,
        employmentStatus: employee.employment_status,
        hireDate: employee.hire_date,
        exitDate: employee.exit_date,
        employmentType: employee.employment_type,
      },
      hasVerifiedTaxId: Boolean(taxId),
      calendar: calendar
        ? {
            id: calendar.id,
            name: calendar.name,
            status: calendar.status,
            periods: firstPeriod ? [firstPeriod] : [],
          }
        : null,
      profile: {
        payrollNumber,
        payrollNumberDuplicated: duplicatePayrollNumber,
        taxResidencyCode: tax?.taxResidencyCode ?? null,
        payrollHold: profile?.payrollHold ?? false,
        payrollHoldReason: profile?.payrollHoldReason ?? null,
      },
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
      bankAccountId: bank?.id ?? null,
      bankAccount: bank ? { id: bank.id, employeeId: bank.employee_id } : null,
      statutorySchemes: schemes.map((item) => ({
        ...item,
        membershipNumberRequired: !!item.membershipNumberRequired,
      })),
      memberships: onDate,
      employerSector: settings?.employerSector ?? null,
      employerHeadcount: headcount,
      periodComponents: [
        ...periodComponents,
        ...(overtime?.input ? [overtime.input] : []),
        ...premiums.inputs,
        ...(unpaidAttendance?.input && !duplicateUnpaid
          ? [unpaidAttendance.input]
          : []),
      ],
      periodCalculation: options?.periodCalculation,
      earnedPayrollWindow: options?.earnedPayrollWindow,
      negativeNetSalaryPolicy: settings?.negativeNetSalaryPolicy ?? null,
      earningRounding: earningsRounding(settings),
      additionalLines: adjustments.lines.map(
        ({ code, name, amount, category }) => ({
          code,
          name,
          amount,
          category,
        }),
      ),
    };
    let validation = validateEnrollment(input);
    if (
      settings?.negativeNetSalaryPolicy ===
        NegativeNetSalaryPolicyEnum.CARRY_FORWARD &&
      !options?.lockedFinanceDeductions &&
      validation.preview &&
      PayrollMoney.toCents(validation.preview.netPay) < 0n
    ) {
      // Leave unpaid installments in Staff Finance. Only the amounts applied by
      // payroll are posted when payment is confirmed, so the next period sees the remainder.
      let shortfall = -PayrollMoney.toCents(validation.preview.netPay);
      for (const item of [...adjustments.lines].reverse()) {
        if (
          shortfall === 0n ||
          item.source !== 'EMPLOYEE_FINANCE' ||
          item.accountId == null
        )
          continue;
        const requested = PayrollMoney.toCents(item.amount);
        const deferred = requested < shortfall ? requested : shortfall;
        item.amount = PayrollMoney.fromCents(requested - deferred);
        shortfall -= deferred;
      }
      adjustments.lines = adjustments.lines.filter(
        (item) => PayrollMoney.toCents(item.amount) !== 0n,
      );
      input.additionalLines = adjustments.lines.map(
        ({ code, name, amount, category }) => ({
          code,
          name,
          amount,
          category,
        }),
      );
      validation = validateEnrollment(input);
    }
    const checks: ValidationCheck[] = validation.checks;
    const add = (
      code: string,
      passed: boolean,
      message: string,
      fixHref = `/dashboard/payroll/enrollment/${row.id}`,
      fixHint?: string,
    ) =>
      checks.push({
        code,
        severity: 'ERROR',
        passed,
        message,
        ...(!passed && { fixHref }),
        ...(!passed && fixHint && { fixHint }),
      });
    const requireExistingCheck = (code: string) => {
      const check = checks.find((item) => item.code === code);
      if (check) check.severity = 'ERROR';
    };
    if (
      settings &&
      branch?.statutory_jurisdiction_code &&
      branch.statutory_jurisdiction_code.replace('-', '_') !==
        settings.jurisdictionCode
    )
      add(
        'PAYROLL_JURISDICTION',
        false,
        'This employee’s branch jurisdiction differs from Payroll General Settings. Resolve the jurisdiction before calculating wages.',
        setupHref('general'),
      );
    requireExistingCheck('EMPLOYEE_STATUS');
    requireExistingCheck('GRADE_BAND');
    if (!options?.allowHold) requireExistingCheck('PAYROLL_HOLD');
    if (!gradeCode)
      add(
        'GRADE_ASSIGNED',
        false,
        `No active salary grade is assigned on ${date}. Assign a grade to the employee’s position or choose a salary structure with a grade.`,
      );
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
    if (resolved && maximumBasic && compensation) {
      const withinMaximum =
        PayrollMoney.toCents(compensation.baseSalary) <=
        PayrollMoney.toCents(maximumBasic);
      add(
        'MAXIMUM_BASIC',
        withinMaximum,
        withinMaximum
          ? 'Basic salary is within the structure maximum.'
          : `Basic salary ${compensation.baseSalary} ${compensation.currency} exceeds the maximum of ${maximumBasic} for structure ${resolved.structure.code} on ${date}.`,
      );
    }
    const contractWarning = payrollContractWarning(
      contracts,
      payrollContractWindow(row, date, firstPeriod),
      employee.employee_no,
    );
    checks.push(contractCheck(contractWarning));
    if (employee.exit_date && row.effectiveFrom > employee.exit_date) {
      add(
        'EMPLOYMENT_END',
        false,
        `The payroll enrollment starts on ${row.effectiveFrom}, after the employee’s employment ended on ${employee.exit_date}.`,
        employeeHref,
      );
    }
    add(
      'SALARY_OVERLAP',
      salary.length <= 1,
      salary.length > 1
        ? `${salary.length} approved salary versions overlap on ${date}. Adjust their effective dates so exactly one salary applies.`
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
      overlap && overlap.id !== row.id
        ? `The active enrollment starts on ${overlap.effectiveFrom}. Choose a replacement start date after it.`
        : 'The start date does not conflict with an active enrollment.',
    );
    if (row.paymentMethod === 'BANK_TRANSFER')
      add(
        'BANK_VERIFIED',
        !!bank,
        bank
          ? 'Bank account is verified and effective for this currency.'
          : `Payroll could not select a verified bank account${salaryCurrency ? ` in ${salaryCurrency}` : ''} effective on ${date}. Check the preferred account, currency, dates, and verification status in Employee Profile → Bank Accounts.`,
        `${employeeHref}?missing=bank-accounts`,
      );
    const statutoryContext = enrollmentStatutoryContext(input);
    const paye = schemes.some(
      (scheme) =>
        scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
        !statutorySkipReason(scheme, statutoryContext),
    );
    add(
      'INCOME_TAX_RULE',
      paye,
      paye
        ? 'An approved income tax rule applies.'
        : `No approved income tax rule applies to this employee on ${date}. Check the tax residency and the rule’s effective dates and eligibility.`,
      setupHref('statutory'),
    );
    const membershipChecks = employeeStatutoryReadiness(
      schemes,
      source.memberships,
      statutoryContext,
    );
    const missingPensionCodes = membershipChecks.conflictingPension
      ? []
      : membershipChecks.pensionIssues
          .filter((issue) => issue.reason === 'missing')
          .map((issue) => issue.schemeCode);
    const [taxDates, pensionDates]: [
      Pick<EmployeeTaxDetails, 'effectiveFrom' | 'effectiveTo'>[],
      Pick<
        EmployeeStatutoryMembership,
        'schemeCode' | 'effectiveFrom' | 'effectiveTo'
      >[],
    ] = await Promise.all([
      tax
        ? []
        : manager.getRepository(EmployeeTaxDetails).find({
            where: { companyId, employeeId },
            select: { effectiveFrom: true, effectiveTo: true },
            order: { effectiveFrom: 'ASC' },
          }),
      missingPensionCodes.length
        ? manager.getRepository(EmployeeStatutoryMembership).find({
            where: {
              companyId,
              employeeId,
              schemeCode: In(missingPensionCodes),
            },
            select: {
              schemeCode: true,
              effectiveFrom: true,
              effectiveTo: true,
            },
            order: { effectiveFrom: 'ASC' },
          })
        : [],
    ]);
    const missingTaxFields = [
      !tax?.taxResidencyCode?.trim() && 'tax residency',
      !tax?.employmentTaxCategory?.trim() && 'employment tax category',
    ].filter(Boolean);
    add(
      'TAX_PROFILE',
      !missingTaxFields.length,
      !tax
        ? missingEffectiveRecord('tax details record', date, taxDates)
        : missingTaxFields.length
          ? `The tax details effective on ${date} are missing ${missingTaxFields.join(' and ')}.`
          : `Tax residency and employment tax category are recorded for ${date}.`,
      employeePayrollSourceHref(employee.employee_no, 'tax-details'),
      taxDates.length
        ? `Open Employee Profile → Salary & Payroll → Tax Details. Review the effective dates or add the tax details that applied on ${date}.`
        : 'Enter the tax residency and employment tax category in Employee Profile → Salary & Payroll → Tax Details.',
    );
    const membershipHref = employeePayrollSourceHref(
      employee.employee_no,
      'statutory-memberships',
    );
    const pensionMessages = membershipChecks.pensionIssues.map(
      ({ schemeCode, reason }) => {
        switch (reason) {
          case 'missing':
            return missingEffectiveRecord(
              `${schemeCode} membership`,
              date,
              pensionDates.filter((record) => record.schemeCode === schemeCode),
            );
          case 'number_missing':
            return `The ${schemeCode} membership effective on ${date} has no membership number.`;
          case 'unverified':
            return `The ${schemeCode} membership effective on ${date} still needs verification.`;
        }
      },
    );
    add(
      'PENSION_ELIGIBILITY',
      membershipChecks.pensionReady,
      membershipChecks.conflictingPension
        ? `Pension memberships for ${listCodes(membershipChecks.pensionConflictCodes)} overlap on ${date}. Review their dates and record an approved exception where applicable.`
        : pensionMessages.join(' ') || 'Pension eligibility verified.',
      membershipHref,
      'Open Employee Profile → Salary & Payroll → Statutory Memberships. To verify a record, select Verify membership and enter the verification reference.',
    );
    add(
      'SCHEME_VERSIONS',
      membershipChecks.schemesReady,
      membershipChecks.schemesReady
        ? 'All memberships have an approved scheme effective on the validation date.'
        : `Payroll found no active, approved scheme version for ${listCodes(membershipChecks.unavailableSchemes)} on ${date}.`,
      setupHref('statutory'),
    );
    add(
      'HEALTH_ELIGIBILITY',
      membershipChecks.healthReady,
      membershipChecks.healthReady
        ? 'Health membership checks passed.'
        : `The health membership check failed for ${listCodes(membershipChecks.healthIssues)} on ${date}. Check the effective dates, membership number, and verification in Employee Profile.`,
      membershipHref,
    );
    add(
      'STUDENT_LOAN_ELIGIBILITY',
      membershipChecks.studentLoanReady,
      membershipChecks.studentLoanReady
        ? 'Student loan membership checks passed.'
        : `The student loan membership for ${listCodes(membershipChecks.studentLoanIssues)} on ${date} needs a membership number and recorded verification.`,
      membershipHref,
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
      [
        ...adjustments.problems,
        ...(duplicates.length
          ? [
              `Authorized deductions duplicate salary structure components ${listCodes(duplicates.map(({ code }) => code))}. Review the enrollment’s authorized deductions.`,
            ]
          : []),
      ].join(' ') || 'Applicable individual deductions are authorized.',
    );
    const allocations = inputs?.expenseAllocations ?? [];
    const costCenters = [
      ...new Set(
        [costCenter, ...allocations.map((item) => item.costCenter)].filter(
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
    const unavailableCenters = costCenters.filter(
      (code) => !accountingCenters.some((center) => center.code === code),
    );
    const unmappedCodes = postedCodes.filter(
      (code) => !mapped.some((mapping) => mapping.component?.code === code),
    );
    add(
      'ACCOUNTING_DIMENSIONS',
      !unavailableCenters.length && !unmappedCodes.length,
      [
        ...(unavailableCenters.length
          ? [
              `Cost centres ${unavailableCenters.join(', ')} are missing or inactive. Review the cost centres assigned to the enrollment.`,
            ]
          : []),
        ...(unmappedCodes.length
          ? [
              `Add a GL mapping in Payroll Setup → Accounting for ${listCodes(unmappedCodes)}.`,
            ]
          : []),
      ].join(' ') || 'Cost centres and GL mappings are ready.',
      unavailableCenters.length ? undefined : setupHref('accounting'),
    );
    const ineligibleInputCodes =
      periodComponents.length === periodInputs.length
        ? []
        : periodInputs
            .filter(
              (item) =>
                !periodComponents.some(
                  ({ component }) => component.code === item.componentCode,
                ),
            )
            .map((item) => item.componentCode);
    add(
      'APPROVED_PERIOD_INPUTS',
      !ineligibleInputCodes.length && !duplicatePeriodInputs.length,
      [
        ...(ineligibleInputCodes.length
          ? [
              `Approved period inputs use missing, inactive, or ineligible components ${listCodes(ineligibleInputCodes)}. Review those inputs and components before calculating payroll.`,
            ]
          : []),
        ...(duplicatePeriodInputs.length
          ? [
              `Approved period inputs for ${listCodes(duplicatePeriodInputs.map(({ component }) => component.code))} duplicate a salary structure component or an authorized deduction.`,
            ]
          : []),
      ].join(' ') || 'Approved period inputs are ready.',
    );
    if (unpaidAttendance) {
      add(
        'ATTENDANCE_UNPAID_LEAVE',
        !unpaidAttendance.problem && !duplicateUnpaid,
        unpaidAttendance.problem ??
          (duplicateUnpaid
            ? 'Remove the duplicate UNPAID_LEAVE input or employee component.'
            : 'Approved unpaid attendance is included in payroll.'),
      );
    }
    add(
      'EMPLOYEE_COMPONENTS',
      !individual.problems.length,
      [...new Set(individual.problems)].join(' ') ||
        'Employee component assignments are eligible for this period.',
    );
    if (overtime?.problem)
      add('OVERTIME_CONFIGURATION', false, overtime.problem);
    if (premiums.problems.length)
      add(
        'ATTENDANCE_PREMIUM_CONFIGURATION',
        false,
        [...new Set(premiums.problems)].join(' '),
      );
    const positiveBasic = PayrollMoney.toCents(compensation?.baseSalary) > 0n;
    add(
      'SALARY_SIMULATION',
      !!validation.preview && positiveBasic,
      !validation.preview
        ? `A salary simulation for ${date} needs an approved salary and an active salary structure effective on that date.`
        : positiveBasic
          ? 'Salary simulation completed for this period.'
          : `The approved basic salary effective on ${date} must be greater than zero to calculate payroll.`,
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
      taxId: taxId && [taxId.id, taxId.verified_at],
      taxRecord: tax && [
        tax.id,
        tax.taxResidencyCode,
        tax.employmentTaxCategory,
      ],
      payrollNumber,
      memberships: onDate.map((item) => [
        item.id,
        item.schemeCode,
        item.verifiedAt,
        item.exceptionReference,
      ]),
      taxResidency: tax?.taxResidencyCode,
      taxCategory: tax?.employmentTaxCategory,
      grade: grade
        ? [grade.id, grade.minimumAmount, grade.maximumAmount]
        : null,
      positionGradeId,
      employerSector: settings?.employerSector,
      accounting: [
        allocations,
        costCenter,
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
      ...(premiums.evidence.length
        ? { attendancePremiums: premiums.evidence }
        : {}),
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
      fingerprint,
      legacyFingerprint: legacyFingerprint(legacyContract?.id),
      matchesApproval: (stored: string | null) =>
        fingerprint === stored ||
        contracts.some((contract) => legacyFingerprint(contract.id) === stored),
    };
  }

  private async unpaidAttendanceInput(
    manager: EntityManager,
    period: PayrollPeriod,
    enrollment: EmployeePayrollEnrollment,
    calculation: PayrollPeriodCalculation,
  ) {
    const rows = await manager.query<
      { date: string; status: string; unpaid: number; scheduled: number }[]
    >(
      `SELECT attendance_date::text AS date, reference_data->>'attendance_status' AS status,
         COALESCE((reference_data #>> '{flags,unpaidTimeOffMinutes}')::integer, 0) AS unpaid,
         COALESCE(
           (reference_data #>> '{schedule_snapshot,scheduled,workingMinutes}')::integer,
           COALESCE((reference_data #>> '{flags,expectedWorkMinutes}')::integer, 0)
             + COALESCE((reference_data #>> '{flags,unpaidTimeOffMinutes}')::integer, 0)
         ) AS scheduled
       FROM attendance_payroll_inputs WHERE payroll_period_id = $1 AND employee_id = $2
         AND attendance_date BETWEEN $3 AND $4
         AND (reference_data->>'attendance_status' = 'UNPAID_LEAVE'
           OR COALESCE((reference_data #>> '{flags,unpaidTimeOffMinutes}')::integer, 0) > 0)
         AND COALESCE((reference_data #>> '{flags,isHoliday}')::boolean, false) = false
         AND COALESCE((reference_data #>> '{flags,isOffDay}')::boolean, false) = false`,
      [
        period.id,
        enrollment.employeeId,
        calculation.snapshot.payableFrom,
        calculation.snapshot.payableTo,
      ],
    );
    if (!rows.length) return null;
    const policy = await manager.getRepository(PayrollPolicy).findOneBy({
      companyId: enrollment.companyId,
      policyKey: 'UNPAID_LEAVE',
      isActive: true,
    });
    if (policy?.treatment !== 'DEDUCT_APPROVED_UNPAID_DAYS') return null;
    const days = rows.filter((row) => row.date >= policy.effectiveFrom);
    const amount = days.reduce((total, row) => {
      const share =
        row.status === 'UNPAID_LEAVE'
          ? 1
          : row.scheduled > 0
            ? Math.min(1, row.unpaid / row.scheduled)
            : 0;
      return total.plus(
        new Decimal(calculation.basicForDates(row.date, row.date)).times(share),
      );
    }, new Decimal(0));
    if (amount.isZero()) return null;
    const component = await manager.getRepository(SalaryComponent).findOneBy({
      companyId: enrollment.companyId,
      code: 'UNPAID_LEAVE',
      status: PayrollRecordStatusEnum.ACTIVE,
    });
    if (
      !component ||
      component.category !== SalaryComponentCategoryEnum.DEDUCTION ||
      ![
        SalaryComponentCalculationEnum.POLICY_BASED,
        SalaryComponentCalculationEnum.VARIABLE,
      ].includes(component.calculationMethod)
    ) {
      return {
        input: null,
        problem:
          'Configure an active policy-based or variable UNPAID_LEAVE deduction component for approved attendance.',
      };
    }
    return {
      input: { component, amount: amount.toFixed(2, Decimal.ROUND_HALF_UP) },
      problem: null,
    };
  }

  private async approvedOvertime(
    manager: EntityManager,
    period: PayrollPeriod,
    enrollment: EmployeePayrollEnrollment,
    lines: StructureLineWithComponent[],
    salary: EmployeeCompensationVersion[],
    proration?: Pick<PayrollProration, 'payableFrom' | 'payableTo'>,
  ) {
    const { companyId, employeeId } = enrollment;
    const start = proration?.payableFrom ?? period.startDate;
    const end = proration?.payableTo ?? period.endDate;
    const rows = await manager.query<
      (Pick<PayrollOvertimeRequest, 'id' | 'workDate' | 'requestedMinutes'> & {
        awaitingHandoff: boolean;
      })[]
    >(
      `WITH snapshot AS (
         SELECT attendance_date, (reference_data->>'approved_overtime_minutes')::integer AS minutes,
           (reference_data->>'overtime_request_id')::integer AS request_id
         FROM attendance_payroll_inputs
         WHERE payroll_period_id = $3 AND employee_id = $2 AND attendance_date BETWEEN $4 AND $5
       )
       SELECT o.id, o.work_date::text AS "workDate", o.requested_minutes AS "requestedMinutes", true AS "awaitingHandoff"
       FROM payroll_overtime_requests o
       WHERE o.company_id = $1 AND o.employee_id = $2 AND o.work_date BETWEEN $4 AND $5
         AND o.status = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM snapshot s WHERE s.attendance_date = o.work_date)
       UNION ALL
       SELECT COALESCE(request_id, 0), attendance_date::text, minutes, false FROM snapshot WHERE minutes > 0
       ORDER BY "workDate", id`,
      [companyId, employeeId, period.id, start, end],
    );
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
    if (payable.some((row) => row.awaitingHandoff)) {
      return {
        problem:
          'Lock and transfer attendance for the approved overtime dates before preparing payroll.',
        input: null,
      };
    }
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

  private async attendancePremiums(
    manager: EntityManager,
    period: PayrollPeriod,
    enrollment: EmployeePayrollEnrollment,
    salary: EmployeeCompensationVersion[],
    configured: StructureLineWithComponent[],
    currentStructure: ResolvedSalaryStructure | null,
    proration?: Pick<PayrollProration, 'payableFrom' | 'payableTo'>,
  ) {
    const from = proration?.payableFrom ?? period.startDate;
    const through = proration?.payableTo ?? period.endDate;
    const rows = await manager.query<
      {
        date: string;
        period_id: number;
        version: number;
        metrics: Partial<
          Record<
            (typeof attendancePremiumMetrics)[AttendancePremiumCode],
            number | boolean
          >
        > | null;
      }[]
    >(
      `SELECT i.attendance_date::text AS date,i.attendance_period_id AS period_id,i.snapshot_version AS version,
         i.reference_data->'payroll_metrics' AS metrics
       FROM attendance_payroll_inputs i JOIN attendance_periods p ON p.id=i.attendance_period_id
       WHERE p.company_id=$1 AND p.status='LOCKED' AND i.employee_id=$2 AND i.payroll_period_id=$3
         AND i.attendance_date BETWEEN $4 AND $5 ORDER BY i.attendance_date`,
      [enrollment.companyId, enrollment.employeeId, period.id, from, through],
    );
    const amounts = new Map<
      string,
      { component: SalaryComponent; amount: Decimal }
    >();
    const evidence: (string | number)[][] = [];
    const problems: string[] = [];
    if (proration) {
      const codes = configured.map(({ component }) => component.code);
      const [missing] = await manager.query<{ present: boolean }[]>(
        `SELECT EXISTS (
           SELECT 1 FROM attendance_daily_summaries s WHERE s.company_id=$1 AND s.employee_id=$2
             AND s.attendance_date BETWEEN $3 AND $4 AND NOT EXISTS (
               SELECT 1 FROM attendance_payroll_inputs i JOIN attendance_periods p ON p.id=i.attendance_period_id
               WHERE p.company_id=s.company_id AND p.status='LOCKED' AND i.payroll_period_id=$5
                 AND i.employee_id=s.employee_id AND i.attendance_date=s.attendance_date
             ) AND (
               ('NIGHT_SHIFT_PREMIUM'=ANY($6) AND COALESCE((s.flags->>'nightWorkMinutes')::int,0)>0)
               OR ('SHIFT_ALLOWANCE'=ANY($6) AND COALESCE((s.flags->>'qualifyingShiftWork')::boolean,false))
               OR (COALESCE((s.flags->>'actualWorkedMinutes')::int,s.work_minutes)>0 AND (
                 ('HOLIDAY_WORK_PREMIUM'=ANY($6) AND COALESCE((s.flags->>'isHoliday')::boolean,false))
                 OR ('REST_DAY_WORK_PREMIUM'=ANY($6) AND (COALESCE((s.flags->>'isOffDay')::boolean,false)
                   OR COALESCE((s.flags->>'worksOnRestDay')::boolean,false)))
               ))
             )
         ) AS present`,
        [
          enrollment.companyId,
          enrollment.employeeId,
          from,
          through,
          period.id,
          codes,
        ],
      );
      if (missing?.present)
        problems.push(
          'Lock and transfer attendance for the dates that qualify for a payroll premium.',
        );
    }
    const structures = currentStructure ? [currentStructure] : [];
    for (const row of rows) {
      const entries = (
        Object.entries(attendancePremiumMetrics) as [
          AttendancePremiumCode,
          (typeof attendancePremiumMetrics)[AttendancePremiumCode],
        ][]
      )
        .map(([code, metric]) => ({
          code,
          quantity: Number(row.metrics?.[metric] ?? 0),
        }))
        .filter(({ quantity }) => quantity > 0);
      if (
        !entries.length ||
        !coversDate(enrollment.effectiveFrom, enrollment.effectiveTo, row.date)
      )
        continue;
      const compensation =
        salary.find((version) =>
          coversDate(version.effectiveFrom, version.effectiveTo, row.date),
        ) ??
        (await manager
          .getRepository(EmployeeCompensationVersion)
          .createQueryBuilder('salary')
          .where({
            companyId: enrollment.companyId,
            employeeId: enrollment.employeeId,
            status: In(approved),
          })
          .andWhere(
            'salary.effectiveFrom <= :date AND (salary.effectiveTo IS NULL OR salary.effectiveTo >= :date)',
            { date: row.date },
          )
          .orderBy('salary.effectiveFrom', 'DESC')
          .addOrderBy('salary.id', 'DESC')
          .getOne());
      if (!compensation) {
        problems.push(
          'Attendance premiums require an approved salary effective on each work date.',
        );
        continue;
      }
      const structureCode =
        compensation.salaryStructureCode ?? enrollment.salaryStructureCode;
      let structure = structures.find(
        ({ structure: item }) =>
          item.code === structureCode &&
          coversDate(item.effectiveFrom, item.effectiveTo, row.date),
      );
      if (!structure) {
        structure =
          (await this.resolver.resolve(
            enrollment.companyId,
            structureCode,
            row.date,
            manager,
          )) ?? undefined;
        if (structure) structures.push(structure);
      }
      for (const { code, quantity } of entries) {
        const line = structure?.lines.find(
          (entry) => entry.component.code === code,
        );
        if (!line || compensation.componentOverrides?.[code]?.excluded)
          continue;
        const { component, calculationMethod } = line;
        const config = component.calculationConfig;
        const dailyRate = Number(line.amount ?? component.defaultAmount);
        const multiplier = Number(config?.hourly_multiplier);
        const divisor = Number(config?.monthly_hours_divisor);
        const daily = code === 'SHIFT_ALLOWANCE';
        const validRate = daily
          ? calculationMethod === SalaryComponentCalculationEnum.DAILY_RATE &&
            Number.isFinite(dailyRate) &&
            dailyRate > 0
          : calculationMethod ===
              SalaryComponentCalculationEnum.HOURLY_FORMULA &&
            Number.isFinite(multiplier) &&
            multiplier > 0 &&
            Number.isFinite(divisor) &&
            divisor > 0;
        if (
          !validRate ||
          component.status !== PayrollRecordStatusEnum.ACTIVE ||
          component.category !== SalaryComponentCategoryEnum.EARNING ||
          !component.includeInGross
        ) {
          problems.push(
            `${code} requires an active earning and a configured ${daily ? 'daily amount' : 'hourly multiplier and divisor'}.`,
          );
          continue;
        }
        const amount = daily
          ? new Decimal(dailyRate)
          : new Decimal(compensation.baseSalary)
              .times(multiplier)
              .times(quantity)
              .div(divisor)
              .div(60);
        const prior = amounts.get(code);
        amounts.set(code, {
          component,
          amount: prior ? prior.amount.plus(amount) : amount,
        });
        evidence.push([
          code,
          row.date,
          row.period_id,
          row.version,
          quantity,
          compensation.id,
          component.id,
        ]);
      }
    }
    return {
      inputs: [...amounts.values()].map(({ component, amount }) => ({
        component,
        amount: amount.toFixed(2, Decimal.ROUND_HALF_UP),
      })),
      problems,
      evidence,
    };
  }

  /** Calculate due amounts using existing schedules. The preview never posts recoveries. */
  private async adjustments(
    manager: EntityManager,
    row: EmployeePayrollEnrollment,
    date: string,
    period: PayrollPeriod | null,
    authorized: NonNullable<PayrollEnrollmentInputs['payload']['deductions']>,
    currencyMatchesCompany: boolean,
    lockedFinanceDeductions?: { code: string; label: string; amount: string }[],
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
    if (lockedFinanceDeductions) {
      for (const item of lockedFinanceDeductions) {
        if (!components.some(({ code }) => code === item.code)) {
          problems.push(
            `The locked payroll deduction component ${item.code} is unavailable.`,
          );
          continue;
        }
        lines.push({
          code: item.code,
          name: item.label,
          amount: item.amount,
          outstandingBalance: null,
          source: 'EMPLOYEE_FINANCE',
          category: 'DEDUCTION',
        });
      }
      return { lines, problems };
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
