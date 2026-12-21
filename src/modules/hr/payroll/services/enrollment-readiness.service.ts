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
import { addDaysToDateOnly } from '../../shared/hr.utils';
import { EmployeeTaxDetails } from '../../employees/entities/employee-tax-details.entity';
import {
  employeePayrollSourceHref,
  employeePayrollNumber,
  employeePayrollPositionOn,
  isEmployeePayrollNumberTaken,
  loadEmployeePayrollPositions,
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
import type {
  PayrollAttendancePayDay,
  PayrollOvertimeSource,
} from '../entities/payroll-run.entity';
import { loadPayrollOvertimeSources } from './payroll-overtime-sources';
import {
  loadPayrollPolicyTimeline,
  payrollPolicyOn,
} from './payroll-policy-timeline';
import { PayrollAccountingMapping } from '../entities/payroll-accounting.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import { PayrollEnrollmentInputs } from '../entities/payroll-enrollment-inputs.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import {
  employeeBranchPayrollJurisdiction,
  usesBranchPayrollJurisdiction,
} from './payroll-paye-jurisdiction';
import { SalaryComponent } from '../entities/salary-component.entity';
import { nightOvertimeMinutes } from '../night-overtime';
import {
  earningRuleTimeline,
  findSalaryComponentOn,
  splitRecurringEarnings,
} from './payroll-earning-rules';
import { dayBefore } from './payroll-setup.helpers';
import {
  earningAttendanceMetric,
  type EarningAttendanceMetric,
} from '../earning-attendance-source';
import {
  gradeSalaryProblem,
  loadEmployeeGradeContext,
  loadGradeCatalog,
  type GradeCatalog,
  type PayrollGradeVersionSnapshot,
} from './payroll-grade-timeline';
import { employeeStatutoryReadiness } from './employee-statutory-readiness';
import {
  DEFAULT_PAYROLL_CARRY_FORWARD_RULES,
  EmployeePayrollEnrollmentStatusEnum,
  NegativeNetSalaryPolicyEnum,
  PayrollProrationMethodEnum,
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryStructureStatusEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  loadStudentLoanLimits,
  studentLoanMembershipIds,
} from './payroll-student-loan-statements';
import type { StatutoryLine } from './statutory-calculator';
import {
  enrollmentStatutoryContext,
  EnrollmentValidationInput,
  setupHref,
  validateEnrollment,
  ValidationCheck,
} from './enrollment-validation';
import { PayrollMoney } from './payroll-money.util';
import {
  loadApprovedPayeReliefs,
  loadApprovedPayeTransfer,
} from './paye-approved-inputs';
import { EmployeePayrollComponentChange } from '../entities/employee-payroll-component.entity';
import {
  deductionObligationLinks,
  deductionObligationOwners,
  overlappingDeductionObligations,
  type DeductionSource,
} from './payroll-deduction-obligations';
import {
  capStaffFinance,
  financeCollectionLimit,
  type PayrollDeferredDeduction,
} from './payroll-carry-forward';
import {
  EmployeeDeductionsService,
  type PayrollDeductionApplication,
  type PayrollRecoveryPlan,
} from './employee-deductions.service';
import {
  calculatePayrollProration,
  periodPayableDates,
  type PayrollPeriodCalculation,
  type PayrollProration,
} from './payroll-proration';
import {
  isSubmonthly,
  loadStatutoryPayCycle,
} from './payroll-statutory-pay-cycle';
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
  structureLineApplies,
  type StructureLineWithComponent,
} from './salary-breakdown';
import { earningsRounding } from './payroll-period-settings';
import {
  loadPayrollHolidayLookup,
  loadPayrollScheduledWorkDates,
} from './payroll-non-working-days';
import {
  SalaryStructureResolver,
  loadSalaryStructureEmploymentTypes,
  structureEligibilityProblem,
  type ResolvedSalaryStructure,
} from './salary-structures.service';
import { statutorySkipReason } from './statutory-calculator';
import { StatutoryConfigurationService } from './statutory-configuration.service';

const Status = EmployeePayrollEnrollmentStatusEnum;
function premiumMetric(component: SalaryComponent) {
  const metric = earningAttendanceMetric(component);
  return metric === 'approved_overtime_minutes' ||
    metric === 'approved_call_out_minutes'
    ? undefined
    : metric;
}

type FrozenPremiumMetrics = Partial<
  Record<EarningAttendanceMetric, number | boolean>
> & {
  actual_worked_minutes?: number;
  approved_night_overtime_minutes?: number | null;
};

type NightOvertimePay = {
  minutes: number;
  factor: Decimal;
  approved?: number | null;
};

function hourlyFactor(component: SalaryComponent) {
  const multiplier = Number(component.calculationConfig?.hourly_multiplier);
  const divisor = Number(component.calculationConfig?.monthly_hours_divisor);
  return multiplier > 0 &&
    divisor > 0 &&
    Number.isFinite(multiplier) &&
    Number.isFinite(divisor)
    ? new Decimal(multiplier).div(divisor)
    : null;
}

function specialDayPremium(
  lines: StructureLineWithComponent[],
  metrics: FrozenPremiumMetrics | null,
  excluded: EmployeeCompensationVersion['componentOverrides'],
) {
  return lines
    .flatMap(({ component, calculationMethod }) => {
      const metric = premiumMetric(component);
      if (
        (metric !== 'holiday_work_minutes' &&
          metric !== 'rest_day_work_minutes') ||
        calculationMethod !== SalaryComponentCalculationEnum.HOURLY_FORMULA ||
        !component.includeInGross ||
        component.status !== PayrollRecordStatusEnum.ACTIVE ||
        excluded?.[component.code]?.excluded
      )
        return [];
      const minutes = Number(metrics?.[metric] ?? 0);
      const factor = hourlyFactor(component);
      return minutes > 0 && factor
        ? [{ code: component.code, minutes, factor }]
        : [];
    })
    .sort(
      (left, right) =>
        right.factor.comparedTo(left.factor) ||
        left.code.localeCompare(right.code),
    )[0];
}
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
  authorizationReference?: string;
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
    private readonly employeeDeductions: EmployeeDeductionsService,
  ) {}

  async evaluate(
    actor: AuthenticatedUser | undefined,
    manager: EntityManager,
    row: EmployeePayrollEnrollment,
    targetDate = row.effectiveFrom,
    options?: {
      allowHold?: boolean;
      setupCache?: SetupReadinessCache;
      gradeCatalog?: GradeCatalog;
      periodCalculation?: PayrollPeriodCalculation;
      previewPeriod?: boolean;
      earnedPayrollWindow?: boolean;
      periodSalary?: EmployeeCompensationVersion[];
      settlementInputs?: { componentCode: string; amount: string }[];
      settlementFinance?: { accountId: number; componentCode: string }[];
      arrearsInputs?: { componentCode: string; amount: string }[];
      arrearsSources?: {
        arrearsId: number;
        sourcePeriodId: number;
        componentCode: string;
      }[];
      assessedStatutory?: Pick<
        StatutoryLine,
        'scheme_code' | 'employee_amount'
      >[];
      lockedFinanceDeductions?: {
        code: string;
        label: string;
        amount: string;
      }[];
      payrollRecoveries?: {
        priorCashPaid?: string;
        lockedApplications?: PayrollDeductionApplication[];
      };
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
    const firstPeriodRequest = period.findOneBy({
      companyId,
      calendarId: row.calendarId,
      ...window,
    });
    const assignedStructureCode =
      options?.periodSalary?.at(-1)?.salaryStructureCode ??
      row.salaryStructureCode;
    const [
      employee,
      settings,
      calendar,
      firstPeriod,
      salary,
      profile,
      staged,
      contracts,
      assignedStructure,
      gradeCatalog,
      headcount,
    ] = await Promise.all([
      row.employee
        ? Promise.resolve(row.employee)
        : manager
            .getRepository(Employee)
            .findOneBy({ company_id: companyId, id: employeeId }),
      manager.getRepository(PayrollSettings).findOneBy({ companyId }),
      manager
        .getRepository(PayrollCalendar)
        .findOneBy({ companyId, id: row.calendarId }),
      firstPeriodRequest,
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
      assignedStructureCode
        ? firstPeriodRequest.then((payPeriod) =>
            this.resolver.resolve(
              companyId,
              assignedStructureCode,
              date,
              manager,
              payPeriod?.startDate ?? date,
            ),
          )
        : Promise.resolve(null),
      options?.gradeCatalog ?? loadGradeCatalog(manager, companyId),
      countPayrollEmployerHeadcount(manager, companyId, date),
    ]);
    if (!employee || employee.company_id !== companyId)
      throw new NotFoundException('Employee not found.');
    const frequency = calendar?.frequency;
    const payCycle =
      firstPeriod && frequency && isSubmonthly(frequency)
        ? { period: firstPeriod, frequency }
        : null;
    let statutoryPayCycle: EnrollmentValidationInput['statutoryPayCycle'];
    let payCycleIssue: string | undefined;
    let payCycleFixHref = setupHref('statutory');
    if (
      firstPeriod &&
      frequency &&
      (payCycle || options?.periodCalculation || options?.previewPeriod)
    ) {
      try {
        statutoryPayCycle = await loadStatutoryPayCycle(
          manager,
          firstPeriod,
          employeeId,
          frequency,
        );
        if (
          (payCycle || options?.previewPeriod) &&
          !options?.periodCalculation
        ) {
          const payable = periodPayableDates(
            firstPeriod,
            employee.hire_date,
            row.effectiveFrom,
            row.effectiveTo,
            employee.exit_date,
          );
          const versions = await compensationRepo
            .createQueryBuilder('salary')
            .where({ companyId, employeeId, status: In(approved) })
            .andWhere(
              'salary.effectiveFrom <= :end AND (salary.effectiveTo IS NULL OR salary.effectiveTo >= :start)',
              { start: payable.from, end: payable.to },
            )
            .orderBy('salary.effectiveFrom', 'ASC')
            .addOrderBy('salary.id', 'ASC')
            .getMany();
          if (
            versions.some(
              (version) => version.currency !== versions.at(-1)?.currency,
            )
          )
            throw new ConflictException(
              'A mid-period currency change requires a reviewed payroll correction.',
            );
          const method =
            settings?.prorationMethod ??
            PayrollProrationMethodEnum.CALENDAR_DAYS;
          const workingDays =
            method === PayrollProrationMethodEnum.WORKING_DAYS;
          const [holidays, schedules] = workingDays
            ? await Promise.all([
                loadPayrollHolidayLookup(manager, companyId),
                loadPayrollScheduledWorkDates(
                  manager,
                  companyId,
                  firstPeriod.id,
                  [employeeId],
                ),
              ])
            : [undefined, undefined];
          options = {
            ...options,
            periodSalary: versions,
            periodCalculation: calculatePayrollProration(
              firstPeriod,
              payable,
              employee.hire_date,
              versions,
              method,
              holidays,
              (date) => schedules?.get(employeeId)?.get(date),
              frequency,
              earningsRounding(settings),
            ),
          };
        }
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        payCycleIssue = error.message;
        const response = error.getResponse();
        if (
          typeof response === 'object' &&
          'paymentMonthReviewPeriodId' in response &&
          typeof response.paymentMonthReviewPeriodId === 'number'
        )
          payCycleFixHref = `/dashboard/payroll/activation?tab=periods&period=${response.paymentMonthReviewPeriodId}`;
      }
    }
    const employeeHref = `/dashboard/employees/profile/${encodeURIComponent(employee.employee_no)}`;
    const inputs = staged?.payload;
    const companyJurisdiction = settings?.jurisdictionCode ?? 'TZ_MAINLAND';
    const branchPayroll = await employeeBranchPayrollJurisdiction(
      manager,
      employee,
      options?.periodCalculation?.snapshot.payableTo ?? date,
    );
    const payeJurisdiction = branchPayroll.jurisdiction ?? companyJurisdiction;
    const setupKey = `${companyId}:${row.calendarId}:${date}:${payeJurisdiction}`;
    const setupRequest =
      options?.setupCache?.get(setupKey) ??
      (actor
        ? this.setup.status(
            actor,
            date,
            row.calendarId,
            manager,
            payeJurisdiction,
          )
        : this.setup.statusForCompany(
            companyId,
            date,
            row.calendarId,
            manager,
            payeJurisdiction,
          ));
    options?.setupCache?.set(setupKey, setupRequest);
    const [source, assignment, setup, effectiveSchemes] = await Promise.all([
      resolveEmployeePayrollData(manager, employee, date),
      resolveEmployeePayrollAssignment(manager, employee, date),
      setupRequest,
      this.statutory.effectiveSchemeInputs(
        companyId,
        payCycle?.period.paymentDate ?? date,
        manager,
        {
          companyJurisdiction,
          branchJurisdiction: payeJurisdiction,
        },
      ),
    ]);
    const schemes = branchPayroll.problem
      ? effectiveSchemes.filter(
          ({ schemeType }) => !usesBranchPayrollJurisdiction(schemeType),
        )
      : effectiveSchemes;
    const { taxId, tax } = source;
    const onDate = source.memberships.map((item) => ({
      ...item,
      verificationReference: item.verifiedAt
        ? item.verificationReference
        : null,
      exceptionReference: item.verifiedAt ? item.exceptionReference : null,
    }));
    const studentLoanLimits = await loadStudentLoanLimits(
      manager,
      companyId,
      employeeId,
      studentLoanMembershipIds(onDate, schemes),
      firstPeriod?.paymentDate ?? date,
    );
    // A cumulative exit calculation deducts the original payroll afterward.
    for (const line of options?.assessedStatutory ?? []) {
      const limit = studentLoanLimits[line.scheme_code];
      if (limit)
        limit.remaining = PayrollMoney.add(
          limit.remaining,
          line.employee_amount,
        );
    }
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
    const structureCode = historical
      ? (compensation?.salaryStructureCode ?? assignedStructureCode)
      : assignedStructureCode;
    const resolved =
      structureCode === assignedStructureCode
        ? assignedStructure
        : await this.resolver.resolve(
            companyId,
            structureCode,
            date,
            manager,
            firstPeriod?.startDate ?? date,
          );
    const gradeContext = await loadEmployeeGradeContext(
      manager,
      employee,
      gradeCatalog,
    );
    const gradeAssignment = gradeContext.on(
      date,
      resolved?.structure.salaryGradeId,
      row.gradeCode,
    );
    const { grade, positionGradeId } = gradeAssignment;
    const gradeCode = grade?.code ?? row.gradeCode;
    const salaryCurrency = compensation?.currency ?? settings?.currency;
    const bank =
      row.paymentMethod === 'BANK_TRANSFER'
        ? selectEmployeePayrollBank(source.accounts, salaryCurrency)
        : null;
    const costCenter = row.costCenterOverride
      ? row.costCenter
      : assignment.costCenter;
    const currencyMatchesCompany =
      !compensation || !settings || compensation.currency === settings.currency;
    const adjustments = await this.adjustments(
      manager,
      row,
      date,
      firstPeriod,
      inputs?.deductions ?? [],
      currencyMatchesCompany,
      options?.lockedFinanceDeductions,
      options?.periodCalculation,
      options?.settlementFinance?.map((item) => item.accountId),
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
      ...approvedPeriodInputs.map((input) => ({
        input,
        earnedOn: input.earnedOn,
        payeSource: undefined,
      })),
      ...settlementInputs.map((input) => ({
        input,
        earnedOn: null,
        payeSource: 'FINAL_SETTLEMENT' as const,
      })),
      ...arrearsInputs.map((input) => ({
        input,
        earnedOn: null,
        payeSource: 'ARREARS' as const,
      })),
    ];
    const inputCatalog = periodInputs.length
      ? await manager.getRepository(SalaryComponent).findBy({
          companyId,
          code: In([
            ...new Set(periodInputs.map(({ input }) => input.componentCode)),
          ]),
        })
      : [];
    const inputRules = await earningRuleTimeline(
      manager,
      inputCatalog,
      firstPeriod?.startDate ?? date,
      firstPeriod?.endDate ?? date,
    );
    const resolvedInputs = periodInputs.map(
      ({ input, earnedOn, payeSource }) => {
        const row = inputCatalog.find(
          (entry) => entry.code === input.componentCode,
        );
        const component =
          row && inputRules.on(row, earnedOn ?? firstPeriod?.startDate ?? date);
        return {
          input,
          component,
          payeSource,
          eligible: Boolean(component && acceptsPeriodInput(component)),
        };
      },
    );
    const inputComponents = resolvedInputs.flatMap(({ component }) =>
      component ? [component] : [],
    );
    const periodComponents = resolvedInputs.flatMap(
      ({ input, component, eligible, payeSource }) => {
        return component && eligible
          ? [{ component, amount: input.amount, payeSource }]
          : [];
      },
    );
    const calculation = options?.periodCalculation;
    const salaryWindows =
      calculation && options?.periodSalary?.length
        ? await this.resolver.payrollWindows(
            manager,
            companyId,
            row.salaryStructureCode,
            options.periodSalary,
            calculation.snapshot.payableFrom,
            calculation.snapshot.payableTo,
            calculation.snapshot.periodStart,
            resolved,
          )
        : [];
    const usesEmploymentType = [
      resolved,
      ...salaryWindows.map(({ resolved }) => resolved),
    ].some(
      (item) =>
        item?.structure.eligibleEmploymentType ||
        item?.lines.some((line) => line.applicableEmploymentType),
    );
    const employmentTypes = usesEmploymentType
      ? await loadSalaryStructureEmploymentTypes(manager, employee)
      : null;
    const employmentType =
      employmentTypes?.on(date) ?? employee.employment_type;
    const structureWindows = salaryWindows.flatMap((window) => {
      const boundaries = [
        window.from,
        ...(employmentTypes?.during(window.from, window.to) ?? []),
      ];
      return boundaries.map((from, index) => ({
        ...window,
        from,
        to:
          index + 1 < boundaries.length
            ? dayBefore(boundaries[index + 1])
            : window.to,
        employmentType: employmentTypes?.on(from) ?? employmentType,
      }));
    });
    const eligibilityProblems = new Set<string>();
    const gradeProblems = new Set<string>();
    const gradeVersions: PayrollGradeVersionSnapshot[] = [];
    const gradeWindows = structureWindows.length
      ? structureWindows
      : resolved && compensation
        ? [{ resolved, salary: compensation, from: date, to: date }]
        : [];
    for (const window of gradeWindows) {
      const boundaries = [
        window.from,
        ...gradeContext.dates(window.from, window.to),
      ];
      for (const [index, from] of boundaries.entries()) {
        const assignment = gradeContext.on(
          from,
          window.resolved.structure.salaryGradeId,
          row.gradeCode,
        );
        const grade = assignment.grade;
        if (!grade || assignment.conflict) {
          gradeProblems.add(
            `${from}: Job, employment grade and salary structure must resolve to a compatible payroll grade.`,
          );
          continue;
        }
        const salary = window.salary;
        const problem = gradeSalaryProblem(grade, {
          amount: salary.baseSalary,
          currency: salary.currency,
        });
        if (problem) gradeProblems.add(`${from}: ${problem}`);
        const step = salary.salaryStepNumber ?? null;
        const stepRate =
          step && salary.salaryStepGradeId === grade.id
            ? (grade.steps[step - 1] ?? null)
            : null;
        if (step && !stepRate)
          gradeProblems.add(
            `${from}: The employee's approved step is unavailable in salary grade ${grade.code}.`,
          );
        const to = boundaries[index + 1]
          ? dayBefore(boundaries[index + 1])
          : window.to;
        const prior = gradeVersions.at(-1);
        if (
          prior &&
          prior.gradeId === grade.id &&
          prior.revisionId === grade.revisionId &&
          prior.step === step &&
          addDaysToDateOnly(prior.to, 1) === from
        ) {
          prior.to = to;
        } else {
          gradeVersions.push({
            gradeId: grade.id,
            revisionId: grade.revisionId,
            code: grade.code,
            versionNumber: grade.versionNumber,
            currency: grade.currency,
            from,
            to,
            step,
            stepRate,
          });
        }
      }
    }
    const datedPositions = structureWindows.some(
      ({ resolved }) => resolved.structure.eligiblePositionId,
    )
      ? await loadEmployeePayrollPositions(manager, employee)
      : [];
    if (resolved) {
      const problem = structureEligibilityProblem(
        resolved.structure,
        employmentType,
        assignment.position?.id ?? null,
        employmentTypes?.matches(
          date,
          resolved.structure.eligibleEmploymentType,
        ),
      );
      if (problem) eligibilityProblems.add(problem);
    }
    for (const {
      resolved: { structure },
      salary,
      from,
      to,
      employmentType,
    } of structureWindows) {
      const dates = structure.eligiblePositionId
        ? new Set([
            from,
            to,
            ...datedPositions
              .flatMap(({ start_date, end_date }) => [
                start_date,
                ...(end_date ? [addDaysToDateOnly(end_date, 1)] : []),
              ])
              .filter((date) => date > from && date < to),
          ])
        : [from];
      for (const date of dates) {
        const positionId = structure.eligiblePositionId
          ? employeePayrollPositionOn(employee, datedPositions, date)
          : null;
        const problem = structureEligibilityProblem(
          structure,
          employmentType,
          positionId,
          employmentTypes?.matches(date, structure.eligibleEmploymentType),
        );
        if (problem) eligibilityProblems.add(`${date}: ${problem}`);
      }
      if (
        salary.currency !== structure.currency ||
        (structure.minimumBasic &&
          PayrollMoney.toCents(salary.baseSalary) <
            PayrollMoney.toCents(structure.minimumBasic)) ||
        (structure.maximumBasic &&
          PayrollMoney.toCents(salary.baseSalary) >
            PayrollMoney.toCents(structure.maximumBasic))
      )
        eligibilityProblems.add(
          `${from}: The approved salary must meet the currency and basic salary range of structure ${structure.code}.`,
        );
    }
    const firstWindow = structureWindows[0];
    const splitStructure = structureWindows.some(
      ({ resolved, salary, employmentType }) =>
        resolved.structure.id !== firstWindow.resolved.structure.id ||
        employmentType !== firstWindow.employmentType ||
        enrollmentFingerprint(salary.componentOverrides) !==
          enrollmentFingerprint(firstWindow.salary.componentOverrides),
    );
    const baseLines: StructureLineWithComponent[] =
      splitStructure && calculation
        ? structureWindows.flatMap(
            ({ resolved, salary, from, to, employmentType }) =>
              resolved.lines.map((line) => ({
                ...line,
                structureWindow: true as const,
                employmentType,
                periodOverride:
                  salary.componentOverrides?.[line.component.code] ?? null,
                payableDates: {
                  from,
                  to,
                  days: calculation.count(from, to),
                  totalDays: calculation.componentDivisor(
                    calculation.snapshot.eligibleDays,
                  ),
                },
              })),
          )
        : (resolved?.lines ?? []);
    const applicableLines = baseLines.filter((line) =>
      structureLineApplies(line, employmentType),
    );
    const leaveAllowances = firstPeriod
      ? await this.leaveAllowances(
          manager,
          firstPeriod,
          row,
          applicableLines,
          options?.periodCalculation?.snapshot,
        )
      : [];
    const encashments = firstPeriod
      ? await manager.query<{ id: number; amount: string; currency: string }[]>(
          `
      SELECT id,payable_amount::text AS amount,currency FROM leave_encashment_requests
      WHERE company_id=$1 AND employee_id=$2 AND internal_payroll_period_id=$3 AND status='approved'
        AND payment_status='IN_PAYROLL' AND payroll_run_id IS NULL ORDER BY id
    `,
          [companyId, employeeId, firstPeriod.id],
        )
      : [];
    const encashmentComponent =
      encashments.length && firstPeriod
        ? await findSalaryComponentOn(
            manager,
            { companyId, code: 'LEAVE_ENCASHMENT' },
            firstPeriod.endDate,
          )
        : null;
    const encashmentReady =
      !!encashmentComponent &&
      encashmentComponent.status === PayrollRecordStatusEnum.ACTIVE &&
      encashmentComponent.category === SalaryComponentCategoryEnum.EARNING &&
      encashmentComponent.includeInGross &&
      encashmentComponent.calculationMethod ===
        SalaryComponentCalculationEnum.VARIABLE &&
      encashments.every(
        ({ currency, amount }) =>
          currency === compensation?.currency &&
          PayrollMoney.toCents(amount) > 0n,
      );
    const unpaidAttendance =
      firstPeriod && options?.periodCalculation
        ? await this.unpaidAttendanceInput(
            manager,
            firstPeriod,
            row,
            options.periodCalculation,
            earningsRounding(settings),
          )
        : null;
    const overtime = firstPeriod
      ? await this.approvedOvertime(
          manager,
          firstPeriod,
          row,
          applicableLines,
          options?.periodSalary ?? (compensation ? [compensation] : []),
          options?.periodCalculation?.snapshot ??
            (date > targetDate
              ? { payableFrom: date, payableTo: firstPeriod.endDate }
              : undefined),
          earningsRounding(settings),
        )
      : null;
    const premiums = firstPeriod
      ? await this.attendancePremiums(
          manager,
          firstPeriod,
          row,
          options?.periodSalary ?? (compensation ? [compensation] : []),
          applicableLines,
          resolved,
          options?.periodCalculation?.snapshot,
          overtime?.nightRates,
          employmentTypes?.on ?? (() => employmentType),
          earningsRounding(settings),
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
        applicableLines.some(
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
        applicableLines.some(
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
    const earningLines = [
      ...baseLines.filter(
        (line) =>
          (!line.structureWindow ||
            !line.payableDates ||
            line.payableDates.days > 0 ||
            line.calculationMethod ===
              SalaryComponentCalculationEnum.STATUTORY) &&
          (!assignmentCodes.has(line.component.code) ||
            !replacesPlaceholder(line)),
      ),
      ...assignedLines,
    ];
    const payableLines = options?.periodCalculation
      ? await splitRecurringEarnings(
          manager,
          earningLines,
          options.periodCalculation,
        )
      : earningLines;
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
        employmentType,
      },
      hasVerifiedTaxId: Boolean(taxId),
      requirePayeCoverage: true,
      payeJurisdiction: branchPayroll.problem ? undefined : payeJurisdiction,
      pensionJurisdiction: branchPayroll.problem ? undefined : payeJurisdiction,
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
        employmentTaxCategory: tax?.employmentTaxCategory ?? null,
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
      structureCode,
      structure: resolved
        ? {
            ...resolved.structure,
            // The resolver only returns approved versions within their dated window.
            status: SalaryStructureStatusEnum.ACTIVE,
            lines: payableLines,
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
      statutoryPayCycle,
      studentLoanLimits,
      employerHeadcount: headcount,
      periodComponents: [
        ...periodComponents,
        ...(overtime?.inputs ?? []),
        ...(encashmentReady && encashmentComponent
          ? encashments.map(({ amount }) => ({
              component: encashmentComponent,
              amount,
            }))
          : []),
        ...premiums.inputs,
        ...leaveAllowances.map(({ component, amount }) => ({
          component,
          amount,
        })),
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
    const payeContext = enrollmentStatutoryContext(input);
    const applicablePaye = schemes.filter(
      (scheme) =>
        scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
        !statutorySkipReason(scheme, payeContext),
    );
    if (applicablePaye.length === 1) {
      const cycle = input.statutoryPayCycle;
      const paye = applicablePaye[0];
      const [reliefs, transfer] = await Promise.all([
        loadApprovedPayeReliefs(manager, {
          companyId,
          employeeId,
          jurisdiction: input.payeJurisdiction,
          date: payCycle?.period.paymentDate ?? date,
          currency: compensation?.currency,
          residency: tax?.taxResidencyCode,
          employmentCategory: tax?.employmentTaxCategory,
        }),
        cycle && firstPeriod && paye.versionId
          ? loadApprovedPayeTransfer(
              manager,
              companyId,
              employeeId,
              firstPeriod.id,
              paye.schemeCode,
              paye.versionId,
              cycle,
            )
          : undefined,
      ]);
      if (reliefs.length) input.payeReliefs = reliefs;
      if (cycle && transfer)
        input.statutoryPayCycle = { ...cycle, payeTransfer: transfer };
    }
    const arrearsTreatments =
      applicablePaye.length === 1
        ? (applicablePaye[0].payeEarningTreatments?.filter(
            ({ source }) => source === 'ARREARS',
          ) ?? [])
        : [];
    const historicalSources =
      options?.arrearsSources?.flatMap((source) => {
        const treatment =
          arrearsTreatments.find(
            ({ componentCode }) => componentCode === source.componentCode,
          ) ??
          arrearsTreatments.find(({ componentCode }) => componentCode === null);
        return treatment?.method === 'ORIGINAL_PERIOD'
          ? [{ ...source, taxablePercent: treatment.taxablePercent }]
          : [];
      }) ?? [];
    if (historicalSources.length) {
      const corrections = await manager.query<
        {
          id: number;
          source_period_id: number;
          amount: string;
          assessed: string;
        }[]
      >(
        `
        SELECT a.id,a.source_period_id,a.amount::text,COALESCE((
          SELECT sum((entry ->> 'amount')::numeric) FROM jsonb_array_elements(c.paye_calculation -> 'adjustments') entry
          WHERE entry ->> 'kind'='ARREARS' AND entry ->> 'arrears_id'=a.id::text
        ),0)::text AS assessed
        FROM payroll_arrears a
        LEFT JOIN LATERAL (
          SELECT correction.paye_calculation FROM payroll_statutory_corrections correction
          JOIN payroll_runs run ON (run.company_id,run.id)=(correction.company_id,correction.source_run_id)
          JOIN statutory_schemes scheme ON (scheme.company_id,scheme.code)=(correction.company_id,correction.scheme_code)
          WHERE correction.company_id=a.company_id AND correction.employee_id=a.employee_id
            AND run.period_id=a.source_period_id AND scheme.scheme_type='INCOME_TAX' AND correction.status='RECONCILED'
          ORDER BY correction.id DESC LIMIT 1
        ) c ON true
        WHERE a.company_id=$1 AND a.employee_id=$2 AND a.id=ANY($3::int[]) AND a.status='APPROVED'
      `,
        [
          companyId,
          employeeId,
          historicalSources.map(({ arrearsId }) => arrearsId),
        ],
      );
      input.historicalArrearsComponents = [
        ...new Set(historicalSources.map(({ componentCode }) => componentCode)),
      ].filter((code) =>
        historicalSources
          .filter(({ componentCode }) => componentCode === code)
          .every((source) =>
            corrections.some(
              (item) =>
                item.id === source.arrearsId &&
                item.source_period_id === source.sourcePeriodId &&
                PayrollMoney.multiplyPercent(
                  item.amount,
                  source.taxablePercent,
                ) === PayrollMoney.add(item.assessed),
            ),
          ),
      );
    }
    let validation = validateEnrollment(input);
    let officePlan: PayrollRecoveryPlan | undefined;
    let deferredFinance: PayrollDeferredDeduction[] = [];
    const [deductionControls] = validation.preview
      ? await manager.query<
          {
            aggregate_percent: string;
            protected_net: string;
            currency: string;
          }[]
        >(
          'SELECT aggregate_percent::text,protected_net::text,currency FROM payroll_deduction_controls WHERE company_id=$1',
          [companyId],
        )
      : [];
    const rules =
      settings?.negativeNetSalaryPolicy ===
      NegativeNetSalaryPolicyEnum.CARRY_FORWARD
        ? (settings.carryForwardRules ?? DEFAULT_PAYROLL_CARRY_FORWARD_RULES)
        : null;
    const configuredFloor = PayrollMoney.toCents(
      deductionControls?.protected_net,
    );
    const carryFloor = PayrollMoney.toCents(rules?.protected_net);
    const protectedNet =
      configuredFloor > carryFloor ? configuredFloor : carryFloor;
    const allowOffice =
      rules?.priority.includes('APPROVED_RECOVERIES') ?? false;
    const lockedOffice = options?.payrollRecoveries?.lockedApplications ?? [];
    const lockedOfficeTotal = lockedOffice.reduce(
      (sum, item) => sum + PayrollMoney.toCents(item.amount),
      0n,
    );
    const currencyConflict =
      !!deductionControls &&
      !!compensation &&
      deductionControls.currency !== compensation.currency;
    const flexFinance =
      currencyMatchesCompany &&
      rules?.priority.includes('STAFF_FINANCE') &&
      !options?.lockedFinanceDeductions;
    const priorCash = PayrollMoney.toCents(
      options?.payrollRecoveries?.priorCashPaid,
    );
    const financeDue = () =>
      adjustments.lines.reduce(
        (total, item) =>
          total +
          (item.source === 'EMPLOYEE_FINANCE'
            ? PayrollMoney.toCents(item.amount)
            : 0n),
        0n,
      );
    const ordinaryDeductionTotal = () => {
      const preview = validation.preview;
      if (!preview) return 0n;
      const statutory = preview.statutory.reduce(
        (total, item) => total + PayrollMoney.toCents(item.employeeAmount),
        0n,
      );
      const unpaid = unpaidComponent
        ? preview.lines
            .filter(
              (item) =>
                item.code === unpaidComponent.code &&
                item.category === 'DEDUCTION',
            )
            .reduce(
              (total, item) => total + PayrollMoney.toCents(item.amount),
              0n,
            )
        : 0n;
      return PayrollMoney.toCents(preview.totalDeductions) - statutory - unpaid;
    };
    const aggregateBudget = () => {
      if (!deductionControls || currencyConflict || !validation.preview)
        return undefined;
      const cap = BigInt(
        new Decimal(
          PayrollMoney.toCents(validation.preview.grossPay).toString(),
        )
          .times(deductionControls.aggregate_percent)
          .div(100)
          .floor()
          .toFixed(),
      );
      return cap - ordinaryDeductionTotal();
    };
    const clampBudget = (limit: bigint, budget: bigint | undefined) =>
      budget === undefined || budget >= limit
        ? limit
        : budget > 0n
          ? budget
          : 0n;
    const planOffice = async (net: bigint, financeAfterPriority?: bigint) => {
      const preview = validation.preview;
      if (!firstPeriod || !preview || !compensation || currencyConflict) return;
      const budget = aggregateBudget();
      return this.employeeDeductions.applications(
        manager,
        firstPeriod,
        employeeId,
        {
          currency: compensation.currency,
          gross: preview.grossPay,
          net: PayrollMoney.fromCents(net),
          componentCodes: preview.lines.map(({ code }) => code),
          payableThrough:
            options?.periodCalculation?.snapshot.payableTo ?? date,
          lockedApplications: lockedOffice,
          ...((allowOffice || deductionControls) && {
            protectedNet,
            protectedNetCurrency: settings?.currency,
          }),
          aggregateRemaining:
            budget == null ? undefined : budget + (financeAfterPriority ?? 0n),
          financeAfterPriority,
        },
      );
    };
    if (flexFinance && validation.preview) {
      const due = financeDue();
      if (due > 0n) {
        const available =
          PayrollMoney.toCents(validation.preview.netPay) + due - priorCash;
        if (rules?.priority[0] === 'APPROVED_RECOVERIES' && validation.ready)
          officePlan = await planOffice(available, due);
        const availableBudget = aggregateBudget();
        const limit = clampBudget(
          officePlan?.financeLimit ??
            financeCollectionLimit(
              available,
              due,
              protectedNet,
              lockedOfficeTotal,
            ),
          availableBudget == null
            ? undefined
            : availableBudget + due - lockedOfficeTotal,
        );
        if (limit < due) {
          const { collected, deferred } = capStaffFinance(
            adjustments.lines,
            limit,
          );
          adjustments.lines = collected;
          deferredFinance = deferred;
          input.additionalLines = collected.map(
            ({ code, name, amount, category }) => ({
              code,
              name,
              amount,
              category,
            }),
          );
          validation = validateEnrollment(input);
        }
      }
    }
    if (!officePlan && validation.preview && validation.ready)
      officePlan = await planOffice(
        PayrollMoney.toCents(validation.preview.netPay) - priorCash,
      );
    const ordinaryBudget = aggregateBudget();
    const officeApplications = [
      ...lockedOffice,
      ...(officePlan?.applications ?? []),
    ];
    const officeTotal = officeApplications.reduce(
      (sum, item) => sum + PayrollMoney.toCents(item.amount),
      0n,
    );
    const beforeOffice = validation.preview;
    const meetsCompanyFloor =
      protectedNet <= 0n ||
      !beforeOffice ||
      ordinaryDeductionTotal() + officeTotal <= 0n ||
      PayrollMoney.toCents(beforeOffice.netPay) - officeTotal - priorCash >=
        protectedNet;
    const confirmedControls =
      !currencyConflict &&
      (ordinaryBudget == null || ordinaryBudget >= officeTotal) &&
      meetsCompanyFloor;
    const deductionSources: DeductionSource[] = [
      ...approvedPeriodInputs
        .filter((item) =>
          beforeOffice?.lines.some(
            (line) =>
              line.code === item.componentCode && line.category === 'DEDUCTION',
          ),
        )
        .map((item) => ({
          source_type: 'INPUT' as const,
          source_key: String(item.id),
          reference: item.reference,
          component_code: item.componentCode,
        })),
      ...adjustments.lines.flatMap<DeductionSource>((item) =>
        item.category !== 'DEDUCTION'
          ? []
          : item.accountId != null
            ? [
                {
                  source_type: 'STAFF_FINANCE' as const,
                  source_key: String(item.accountId),
                  reference: item.authorizationReference ?? null,
                  component_code: item.code,
                },
              ]
            : item.source === 'AUTHORIZED'
              ? [
                  {
                    source_type: 'ENROLLMENT' as const,
                    source_key: `${row.id}:${item.code}`,
                    reference: item.authorizationReference ?? null,
                    component_code: item.code,
                  },
                ]
              : [],
      ),
      ...officeApplications.map((item) => ({
        source_type: 'CASE' as const,
        source_key: String(item.deductionId),
        reference: item.obligationReference ?? null,
        component_code: item.componentCode,
      })),
    ];
    const activeAssignmentCodes = assignedLines
      .filter(
        ({ component }) =>
          component.category === SalaryComponentCategoryEnum.DEDUCTION,
      )
      .map(({ component }) => component.code);
    if (activeAssignmentCodes.length && individual.revisions.length) {
      const records = await manager
        .getRepository(EmployeePayrollComponentChange)
        .findBy({ companyId, employeeId, id: In(individual.revisions) });
      deductionSources.push(
        ...records
          .filter((item) => activeAssignmentCodes.includes(item.componentCode))
          .map((item) => ({
            source_type: 'ASSIGNMENT' as const,
            source_key: item.componentCode,
            reference: item.reference,
            component_code: item.componentCode,
          })),
      );
    }
    if (options?.settlementFinance?.length) {
      const settlementAccounts = await manager
        .getRepository(EmployeeFinanceAccount)
        .findBy({
          companyId,
          employeeId,
          id: In(options.settlementFinance.map(({ accountId }) => accountId)),
        });
      deductionSources.push(
        ...options.settlementFinance.map((item) => ({
          source_type: 'STAFF_FINANCE' as const,
          source_key: String(item.accountId),
          component_code: item.componentCode,
          reference:
            settlementAccounts.find((account) => account.id === item.accountId)
              ?.accountNo ?? null,
        })),
      );
    }
    const competingObligations = deductionSources.length
      ? overlappingDeductionObligations(
          deductionSources,
          await deductionObligationLinks(manager, companyId, employeeId),
          await deductionObligationOwners(manager, companyId, employeeId),
        )
      : [];
    const preTaxAmount = PayrollMoney.add(
      ...officeApplications
        .filter((item) => item.preTaxAuthority)
        .map((item) => item.amount),
    );
    if (officeApplications.length) {
      const byComponent = new Map<
        string,
        { code: string; name: string; amount: string; category: 'DEDUCTION' }
      >();
      for (const item of officeApplications) {
        const current = byComponent.get(item.componentCode);
        byComponent.set(item.componentCode, {
          code: item.componentCode,
          name: item.name,
          category: 'DEDUCTION',
          amount: PayrollMoney.add(current?.amount, item.amount),
        });
      }
      input.additionalLines = [
        ...(input.additionalLines ?? []),
        ...byComponent.values(),
      ];
      if (PayrollMoney.toCents(preTaxAmount) > 0n)
        input.authorizedPreTaxDeductions = preTaxAmount;
      validation = validateEnrollment(input);
    }
    const checks: ValidationCheck[] = validation.checks;
    const netPayCheck = checks.find(({ code }) => code === 'NET_PAY');
    if (
      rules &&
      netPayCheck &&
      validation.preview &&
      PayrollMoney.toCents(validation.preview.netPay) < 0n
    ) {
      netPayCheck.severity = 'ERROR';
      netPayCheck.message = `Net pay remains ${validation.preview.netPay} after carrying forward eligible deductions. Review the remaining deductions.`;
    }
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
    if (eligibilityProblems.size)
      add(
        'STRUCTURE_ELIGIBILITY',
        false,
        [...eligibilityProblems].join(' '),
        setupHref('structures'),
      );
    if (deductionControls || protectedNet > 0n)
      add(
        'NON_STATUTORY_LIMITS',
        confirmedControls,
        currencyConflict
          ? 'The company deduction controls use a different payroll currency.'
          : confirmedControls
            ? 'Combined non-statutory deductions are within the approved controls.'
            : 'The mandatory deductions exceed the approved aggregate cap or minimum take-home pay. Review their authorizations.',
        '/dashboard/payroll/deductions',
      );
    if (competingObligations.length)
      add(
        'DEDUCTION_OBLIGATIONS',
        false,
        `Multiple payroll sources collect the same obligation: ${competingObligations.join(', ')}. Retain one collecting source.`,
        '/dashboard/payroll/deductions',
      );
    if (officePlan?.unscheduled?.length)
      add(
        'DEDUCTION_TRANSFER',
        false,
        `Review or transfer these outstanding deductions before payroll: ${officePlan.unscheduled.join(', ')}. Their calendar, currency, or policy has changed.`,
        '/dashboard/payroll/deductions',
      );
    const requireExistingCheck = (code: string) => {
      const check = checks.find((item) => item.code === code);
      if (check) check.severity = 'ERROR';
    };
    if (payCycleIssue)
      add('PAY_CYCLE_HISTORY', false, payCycleIssue, payCycleFixHref);
    if (branchPayroll.problem)
      add('PAYROLL_JURISDICTION', false, branchPayroll.problem, employeeHref);
    requireExistingCheck('EMPLOYEE_STATUS');
    requireExistingCheck('GRADE_BAND');
    if (!options?.allowHold) requireExistingCheck('PAYROLL_HOLD');
    if (!gradeCode)
      add(
        'GRADE_ASSIGNED',
        false,
        `No active salary grade is assigned on ${date}. Assign a grade to the employee’s position or choose a salary structure with a grade.`,
      );
    if (
      positionGradeId ||
      gradeAssignment.employmentGradeId ||
      resolved?.structure.salaryGradeId
    ) {
      const fits =
        !gradeAssignment.conflict &&
        !!grade &&
        grade.status === PayrollRecordStatusEnum.ACTIVE;
      add(
        'GRADE_ASSIGNMENT',
        fits,
        fits
          ? 'The payroll grade matches the job and structure.'
          : 'Select the payroll grade assigned to the employee’s job and a structure for that grade.',
      );
    }
    if (gradeProblems.size)
      add(
        'GRADE_SCALE',
        false,
        [...gradeProblems].join(' '),
        setupHref('grades'),
      );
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
    const paye = schemes.filter(
      (scheme) =>
        scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
        !statutorySkipReason(scheme, statutoryContext),
    );
    add(
      'INCOME_TAX_RULE',
      paye.length === 1,
      paye.length > 1
        ? 'More than one PAYE rule applies to this employee and pay cycle. Make the approved rules mutually exclusive.'
        : paye.length
          ? 'An approved income tax rule applies.'
          : `No approved income tax rule applies to this employee on ${date}. Check the tax residency and the rule’s effective dates and eligibility.`,
      setupHref('statutory'),
    );
    const membershipChecks = employeeStatutoryReadiness(
      schemes,
      source.memberships,
      statutoryContext,
    );
    const missingPensionCode =
      membershipChecks.missingPensionCodes.length === 1
        ? membershipChecks.missingPensionCodes[0]
        : undefined;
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
      missingPensionCode
        ? manager.getRepository(EmployeeStatutoryMembership).find({
            where: {
              companyId,
              employeeId,
              schemeCode: missingPensionCode,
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
    add(
      'PENSION_ELIGIBILITY',
      membershipChecks.pensionReady,
      missingPensionCode
        ? missingEffectiveRecord(
            `${missingPensionCode} membership`,
            date,
            pensionDates,
          )
        : (membershipChecks.pensionProblem ?? 'Pension eligibility verified.'),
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
    const ineligibleInputCodes = resolvedInputs.flatMap(
      ({ input, eligible }) => (eligible ? [] : [input.componentCode]),
    );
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
    if (unpaidAttendance?.input || unpaidAttendance?.problem) {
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
    if (encashments.length)
      add(
        'LEAVE_ENCASHMENT',
        encashmentReady && !ordinaryCodes.has('LEAVE_ENCASHMENT'),
        encashmentReady && !ordinaryCodes.has('LEAVE_ENCASHMENT')
          ? 'Approved leave encashments are included in payroll.'
          : 'Configure one approved variable LEAVE_ENCASHMENT earning and remove duplicate payroll inputs. Verify the encashment amounts and currency.',
      );
    if (premiums.problems.length)
      add(
        'ATTENDANCE_PREMIUM_CONFIGURATION',
        false,
        [...new Set(premiums.problems)].join(' '),
      );
    const sourceGroups: StructureLineWithComponent[][] = splitStructure
      ? structureWindows.map(({ resolved }) => resolved.lines)
      : [applicableLines];
    const hasDuplicateAttendance = sourceGroups.some((lines) => {
      const sources = lines.flatMap(
        ({ component }) => earningAttendanceMetric(component) ?? [],
      );
      return new Set(sources).size !== sources.length;
    });
    if (hasDuplicateAttendance) {
      add(
        'DUPLICATE_ATTENDANCE_EARNINGS',
        false,
        'Use one salary structure component for each attendance earning source.',
      );
    }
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
      ...(Object.keys(studentLoanLimits).length ? { studentLoanLimits } : {}),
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
              ...(line.component.earningRuleId == null
                ? []
                : [line.component.earningRuleId]),
              ...(line.applicableEmploymentType
                ? [line.applicableEmploymentType]
                : []),
            ]),
          }
        : null,
      ...(splitStructure
        ? {
            structureWindows: structureWindows.map(
              ({ resolved, salary, from, to, employmentType }) => [
                resolved.structure.id,
                salary.id,
                from,
                to,
                employmentType,
              ],
            ),
          }
        : {}),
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
      ...(gradeVersions.some(
        (item) => item.versionNumber > 1 || item.step !== null,
      )
        ? { gradeVersions }
        : {}),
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
      ...([
        ...inputComponents,
        ...individual.lines.map(({ component }) => component),
      ].some(({ earningRuleId }) => earningRuleId != null)
        ? {
            earningRules: [
              ...new Set(
                [
                  ...inputComponents,
                  ...individual.lines.map(({ component }) => component),
                ].flatMap(({ earningRuleId }) =>
                  earningRuleId == null ? [] : [earningRuleId],
                ),
              ),
            ].sort((a, b) => a - b),
          }
        : {}),
      ...(overtime?.ids.length ? { overtime: overtime.ids } : {}),
      ...(premiums.evidence.length
        ? { attendancePremiums: premiums.evidence }
        : {}),
      ...(leaveAllowances.length
        ? {
            leaveAllowances: leaveAllowances.map(({ requestId, component }) => [
              requestId,
              component.code,
              component.earningRuleId,
            ]),
          }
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
        gradeVersions,
        structureVersions: structureWindows.map(
          ({ resolved: { structure }, salary, from, to }) => ({
            structureId: structure.id,
            code: structure.code,
            versionNumber: structure.versionNumber,
            compensationVersionId: salary.id,
            from,
            to,
          }),
        ),
      },
      contractWarning,
      fingerprint,
      employeeDeductions: officePlan?.applications ?? [],
      nonStatutoryPreTax: input.authorizedPreTaxDeductions,
      deferredDeductions: [...deferredFinance, ...(officePlan?.deferred ?? [])],
      overtimeSources: overtime?.sources ?? [],
      attendancePremiumSources: premiums.evidence.map(([code, workDate]) => ({
        code: String(code),
        workDate: String(workDate),
      })),
      attendancePayDays:
        unpaidAttendance && 'sources' in unpaidAttendance
          ? (unpaidAttendance.sources ?? [])
          : [],
      leaveEncashmentIds: encashmentReady
        ? encashments.map(({ id }) => id)
        : [],
      leaveAllowanceSources: leaveAllowances.map(
        ({ component, requestId, amount }) => ({
          earningCode: component.code,
          requestId,
          amount,
        }),
      ),
      legacyFingerprint: legacyFingerprint(legacyContract?.id),
      matchesApproval: (stored: string | null) =>
        fingerprint === stored ||
        contracts.some((contract) => legacyFingerprint(contract.id) === stored),
    };
  }

  private async leaveAllowances(
    manager: EntityManager,
    period: PayrollPeriod,
    enrollment: EmployeePayrollEnrollment,
    lines: StructureLineWithComponent[],
    proration?: Pick<PayrollProration, 'payableFrom' | 'payableTo'>,
  ) {
    const from = proration?.payableFrom ?? period.startDate;
    const through = proration?.payableTo ?? period.endDate;
    const policies = lines.filter(
      ({ calculationMethod }) =>
        calculationMethod === SalaryComponentCalculationEnum.POLICY_BASED,
    );
    if (!policies.length) return [];
    const timeline = await earningRuleTimeline(
      manager,
      policies.map(({ component }) => component),
      from,
      through,
    );
    const configured = policies.flatMap(({ component, payableDates }) => {
      const versions = timeline.windows(component);
      return versions.flatMap(({ component, from }, index) => {
        const type = component.calculationConfig?.leave_type_code;
        const amount = component.calculationConfig?.annual_amount;
        const next = versions[index + 1];
        const starts =
          payableDates && payableDates.from > from ? payableDates.from : from;
        const end = next ? dayBefore(next.from) : through;
        const ends =
          payableDates && payableDates.to < end ? payableDates.to : end;
        return type &&
          amount &&
          starts <= ends &&
          component.status === PayrollRecordStatusEnum.ACTIVE
          ? [{ component, type, amount, from: starts, to: ends }]
          : [];
      });
    });
    if (!configured.length) return [];
    const rows = await manager.query<
      { code: string; requestId: number; date: string }[]
    >(
      `SELECT DISTINCT ON (c.code) c.code, l.id AS "requestId", l.start_date::text AS date
         FROM jsonb_to_recordset($7::jsonb) AS c(code text, leave_type text, effective_from date, effective_to date)
         JOIN leave_types t ON t.company_id=$1 AND t.code=c.leave_type
         JOIN leave_requests l ON l.company_id=$1 AND l.employee_id=$2 AND l.leave_type_id=t.id
           AND l.status='approved' AND l.start_date BETWEEN $3 AND $4
           AND l.start_date BETWEEN c.effective_from AND c.effective_to
         WHERE NOT EXISTS (
           SELECT 1 FROM payroll_runs r JOIN payroll_periods p ON p.id=r.period_id AND p.company_id=$1
           WHERE r.company_id=$1 AND r.status='LOCKED' AND r.period_id<>$5
             AND p.start_date >= $6::date AND p.start_date < $6::date + interval '1 year'
             AND r.results @> jsonb_build_array(jsonb_build_object('employeeId',$2::int,'lines',jsonb_build_array(jsonb_build_object('code',c.code))))
         )
         ORDER BY c.code,l.start_date,l.id`,
      [
        enrollment.companyId,
        enrollment.employeeId,
        from,
        through,
        period.id,
        `${period.startDate.slice(0, 4)}-01-01`,
        JSON.stringify(
          configured.map(({ component, type, from, to }) => ({
            code: component.code,
            leave_type: type,
            effective_from: from,
            effective_to: to,
          })),
        ),
      ],
    );
    return rows.flatMap(({ code, requestId, date }) => {
      const match = configured.find(
        ({ component, from, to }) =>
          component.code === code && date >= from && date <= to,
      );
      return match
        ? [{ component: match.component, amount: match.amount, requestId }]
        : [];
    });
  }

  private async unpaidAttendanceInput(
    manager: EntityManager,
    period: PayrollPeriod,
    enrollment: EmployeePayrollEnrollment,
    calculation: PayrollPeriodCalculation,
    rounding?: import('./payroll-period-settings').PayrollEarningsRounding,
  ) {
    const { companyId, employeeId } = enrollment;
    const { payableFrom, payableTo } = calculation.snapshot;
    const policies = await loadPayrollPolicyTimeline(
      manager,
      companyId,
      ['UNPAID_LEAVE', 'CONFIRMED_ABSENCE', 'LATENESS', 'SICK_LEAVE'],
      payableTo,
    );
    const policyOn = (key: string, date: string) =>
      payrollPolicyOn(policies, key, date)?.treatment;
    const uncovered = await manager.query<
      { date: string; approvedUnpaid: boolean }[]
    >(
      `
      SELECT day::date::text AS date, EXISTS (
        SELECT 1 FROM leave_requests leave JOIN leave_types type ON type.company_id=leave.company_id AND type.id=leave.leave_type_id
        WHERE leave.company_id=e.company_id AND leave.employee_id=e.id AND leave.status='approved' AND type.is_paid=false
          AND day::date BETWEEN leave.start_date AND leave.end_date
          AND (jsonb_typeof(leave.calculation_snapshot->'included_dates') IS DISTINCT FROM 'array'
            OR leave.calculation_snapshot->'included_dates' ? day::date::text)
      ) AS "approvedUnpaid"
      FROM employees e CROSS JOIN generate_series($3::date,$4::date,interval '1 day') day
      WHERE e.company_id=$1 AND e.id=$2
        AND (e.attendance_exempt_from IS NULL OR e.attendance_exempt_from>day::date)
        AND NOT EXISTS (SELECT 1 FROM attendance_payroll_inputs i JOIN attendance_periods a ON a.id=i.attendance_period_id
          WHERE a.company_id=$1 AND a.status='LOCKED' AND i.payroll_period_id=$5 AND i.employee_id=e.id AND i.attendance_date=day::date)
      ORDER BY day`,
      [companyId, employeeId, payableFrom, payableTo, period.id],
    );
    const uncoveredDay = uncovered.find(
      ({ date, approvedUnpaid }) =>
        (approvedUnpaid &&
          policyOn('UNPAID_LEAVE', date) === 'DEDUCT_APPROVED_UNPAID_DAYS') ||
        policyOn('CONFIRMED_ABSENCE', date) === 'APPROVED_POLICY' ||
        policyOn('LATENESS', date) === 'APPROVED_POLICY',
    );
    if (uncoveredDay)
      return {
        input: null,
        problem: `Finalize and transfer attendance for ${uncoveredDay.date}, including days with missing summaries or scheduled time off.`,
      };
    const missing = await manager.query<
      {
        date: string;
        status: string;
        unpaid: number;
        late: number;
        early: number;
      }[]
    >(
      `
      SELECT s.attendance_date::text AS date,s.attendance_status AS status,
        COALESCE((s.flags->>'unpaidTimeOffMinutes')::int,0) AS unpaid,s.late_minutes AS late,s.early_departure_minutes AS early
      FROM attendance_daily_summaries s
      WHERE s.company_id=$1 AND s.employee_id=$2 AND s.attendance_date BETWEEN $3 AND $4
        AND NOT EXISTS (SELECT 1 FROM attendance_payroll_inputs i WHERE i.payroll_period_id=$5
          AND i.employee_id=s.employee_id AND i.attendance_date=s.attendance_date)
    `,
      [companyId, employeeId, payableFrom, payableTo, period.id],
    );
    if (
      missing.some(
        ({ date, status, unpaid, late, early }) =>
          ((status === 'UNPAID_LEAVE' || unpaid > 0) &&
            policyOn('UNPAID_LEAVE', date) === 'DEDUCT_APPROVED_UNPAID_DAYS') ||
          (status === 'ABSENT' &&
            policyOn('CONFIRMED_ABSENCE', date) === 'APPROVED_POLICY') ||
          ((late > 0 || early > 0) &&
            policyOn('LATENESS', date) === 'APPROVED_POLICY'),
      )
    ) {
      return {
        input: null,
        problem:
          'Lock and transfer the attendance dates that affect basic pay.',
      };
    }
    const rows = await manager.query<
      {
        date: string;
        status: string;
        unpaid: number;
        scheduled: number;
        absence: boolean;
        late: number;
        early: number;
        covered: boolean;
        startsAt: string | null;
        endsAt: string | null;
      }[]
    >(
      `SELECT attendance_date::text AS date, reference_data->>'attendance_status' AS status,
         reference_data#>>'{schedule_snapshot,scheduled,startsAt}' AS "startsAt",
         reference_data#>>'{schedule_snapshot,scheduled,endsAt}' AS "endsAt",
         COALESCE((reference_data #>> '{flags,unpaidTimeOffMinutes}')::integer, 0) AS unpaid,
         COALESCE((reference_data->>'confirmed_absence')::boolean,false) AS absence,
         COALESCE((reference_data #>> '{payroll_metrics,late_minutes}')::int,0) AS late,
         COALESCE((reference_data #>> '{payroll_metrics,early_departure_minutes}')::int,0) AS early,
         (COALESCE((reference_data #>> '{payroll_metrics,official_duty_minutes}')::int,0) > 0
           OR COALESCE((reference_data #>> '{payroll_metrics,paid_leave_minutes}')::int,0) > 0) AS covered,
         COALESCE(
           (reference_data #>> '{schedule_snapshot,scheduled,workingMinutes}')::integer,
           COALESCE((reference_data #>> '{flags,expectedWorkMinutes}')::integer, 0)
             + COALESCE((reference_data #>> '{flags,unpaidTimeOffMinutes}')::integer, 0)
         ) AS scheduled
       FROM attendance_payroll_inputs WHERE payroll_period_id = $1 AND employee_id = $2
         AND attendance_date BETWEEN $3 AND $4
         AND COALESCE((reference_data #>> '{flags,isHoliday}')::boolean, false) = false
         AND COALESCE((reference_data #>> '{flags,isOffDay}')::boolean, false) = false`,
      [
        period.id,
        enrollment.employeeId,
        calculation.snapshot.payableFrom,
        calculation.snapshot.payableTo,
      ],
    );
    const shares = new Map<string, number>();
    const attributedLeave = new Map<
      string,
      { leaveRequestId: number; sick?: boolean }
    >();
    const unpaidRequests = await manager.query<
      { id: number; dates: string[] | null }[]
    >(
      `
      SELECT request.id,request.calculation_snapshot->'included_dates' AS dates
      FROM leave_requests request JOIN leave_types type ON type.company_id=request.company_id AND type.id=request.leave_type_id
      WHERE request.company_id=$1 AND request.employee_id=$2 AND request.status='approved' AND NOT type.is_paid
        AND request.start_date<=$4 AND request.end_date>=$3`,
      [companyId, employeeId, payableFrom, payableTo],
    );
    for (const row of rows) {
      const unpaid =
        policyOn('UNPAID_LEAVE', row.date) === 'DEDUCT_APPROVED_UNPAID_DAYS';
      const confirmed =
        row.absence &&
        policyOn('CONFIRMED_ABSENCE', row.date) === 'APPROVED_POLICY';
      const timekeeping =
        !row.covered && policyOn('LATENESS', row.date) === 'APPROVED_POLICY';
      const minutes =
        (unpaid ? row.unpaid : 0) + (timekeeping ? row.late + row.early : 0);
      const share =
        confirmed || (unpaid && row.status === 'UNPAID_LEAVE')
          ? 1
          : row.scheduled > 0
            ? Math.min(1, minutes / row.scheduled)
            : 0;
      if (share > 0) shares.set(row.date, share);
      if (
        share > 0 &&
        unpaid &&
        !confirmed &&
        (!timekeeping || row.late + row.early === 0)
      ) {
        const requests = unpaidRequests.filter((request) =>
          request.dates?.includes(row.date),
        );
        if (requests.length === 1)
          attributedLeave.set(row.date, { leaveRequestId: requests[0].id });
      }
    }
    const sick = await manager.query<
      {
        id: number;
        dates: string[] | null;
        total: string;
        start: string;
        end: string;
        bands: { days: number; pay_percent: number }[] | null;
      }[]
    >(
      `
      SELECT request.id,calculation_snapshot->'included_dates' AS dates,total_days::text AS total,pay_breakdown->'bands' AS bands,
        start_date::text AS start,end_date::text AS "end"
      FROM leave_requests request JOIN leave_types type ON type.company_id=request.company_id AND type.id=request.leave_type_id
      WHERE request.company_id=$1 AND employee_id=$2 AND request.status='approved'
        AND start_date <= $4 AND end_date >= $3 AND (pay_breakdown IS NOT NULL OR upper(type.code) ~ '(SICK|MEDICAL)')
    `,
      [companyId, employeeId, payableFrom, payableTo],
    );
    for (const request of sick) {
      const latest = request.end < payableTo ? request.end : payableTo;
      if (
        !request.bands?.length &&
        policyOn('SICK_LEAVE', latest) === 'STATUTORY_AND_COMPANY_POLICY'
      ) {
        return {
          input: null,
          problem: `Verify the pay bands on approved sick leave ${request.id} before payroll.`,
        };
      }
      if (!request.bands?.some((band) => band.pay_percent < 100)) continue;
      if (!request.dates?.length)
        return {
          input: null,
          problem: `Approved leave ${request.id} needs a verified daily breakdown.`,
        };
      let bandIndex = 0;
      let remaining = Number(request.bands[0].days);
      let remainingDays = Number(request.total);
      for (const date of [...request.dates].sort()) {
        const units = Math.min(1, remainingDays);
        remainingDays -= units;
        let unitsLeft = units;
        let share = 0;
        while (unitsLeft > 0 && bandIndex < request.bands.length) {
          const part = Math.min(unitsLeft, remaining);
          share += (part * (100 - request.bands[bandIndex].pay_percent)) / 100;
          unitsLeft -= part;
          remaining -= part;
          if (remaining <= 0)
            remaining = Number(request.bands[++bandIndex]?.days ?? 0);
        }
        if (
          date >= payableFrom &&
          date <= payableTo &&
          policyOn('SICK_LEAVE', date) !== 'FULLY_PAID'
        ) {
          const before = shares.get(date) ?? 0;
          if (share > before) {
            if (!before)
              attributedLeave.set(date, {
                leaveRequestId: request.id,
                sick: true,
              });
            else attributedLeave.delete(date);
            shares.set(date, share);
          }
        }
      }
    }
    const days = [
      ...new Set([...rows.map(({ date }) => date), ...shares.keys()]),
    ].sort();
    const rowByDate = new Map(rows.map((row) => [row.date, row]));
    let amount = new Decimal(0);
    const sources: PayrollAttendancePayDay[] = days.map((date) => {
      const row = rowByDate.get(date);
      const basic = calculation.basicForDates(date, date);
      const before = PayrollMoney.toCents(
        PayrollMoney.format(amount, rounding),
      );
      amount = amount.plus(new Decimal(basic).times(shares.get(date) ?? 0));
      return {
        date,
        basic,
        deducted: PayrollMoney.fromCents(
          PayrollMoney.toCents(PayrollMoney.format(amount, rounding)) - before,
        ),
        ...attributedLeave.get(date),
        absenceAllowed:
          policyOn('CONFIRMED_ABSENCE', date) === 'APPROVED_POLICY',
        covered: row?.covered ?? Boolean(attributedLeave.get(date)),
        startsAt: row?.startsAt ?? null,
        endsAt: row?.endsAt ?? null,
      };
    });
    if (amount.isZero()) return { input: null, problem: null, sources };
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
      input: { component, amount: PayrollMoney.format(amount, rounding) },
      problem: null,
      sources,
    };
  }

  private async approvedOvertime(
    manager: EntityManager,
    period: PayrollPeriod,
    enrollment: EmployeePayrollEnrollment,
    lines: StructureLineWithComponent[],
    salary: EmployeeCompensationVersion[],
    proration?: Pick<PayrollProration, 'payableFrom' | 'payableTo'>,
    rounding?: import('./payroll-period-settings').PayrollEarningsRounding,
  ) {
    const { companyId, employeeId } = enrollment;
    const start = proration?.payableFrom ?? period.startDate;
    const end = proration?.payableTo ?? period.endDate;
    const rows = await loadPayrollOvertimeSources<FrozenPremiumMetrics>(
      manager,
      companyId,
      employeeId,
      period.id,
      start,
      end,
    );
    if (!rows.length) return null;
    const policies = await loadPayrollPolicyTimeline(
      manager,
      companyId,
      ['OVERTIME'],
      end,
    );
    const payable = rows.filter(
      (row) =>
        !(
          payrollPolicyOn(policies, 'OVERTIME', row.workDate)?.treatment ===
          'NOT_PAID'
        ) &&
        (row.sourcePeriodId !== period.id ||
          coversDate(
            enrollment.effectiveFrom,
            enrollment.effectiveTo,
            row.workDate,
          )),
    );
    if (!payable.length) return null;
    if (payable.some((row) => row.awaitingHandoff)) {
      return {
        problem:
          'Lock and transfer attendance for the approved overtime dates before preparing payroll.',
        inputs: [],
        ids: [],
        sources: [],
      };
    }
    const fallback = await findSalaryComponentOn(
      manager,
      { companyId, code: 'OVERTIME' },
      period.startDate,
    );
    const timeline = await earningRuleTimeline(
      manager,
      [
        ...lines.map(({ component }) => component),
        ...(fallback ? [fallback] : []),
      ],
      period.startDate,
      period.endDate,
    );
    const totals = new Map<
      string,
      { component: SalaryComponent; amount: Decimal }
    >();
    const addAmount = (component: SalaryComponent, amount: Decimal) => {
      const key = `${component.id}:${component.earningRuleId ?? 'baseline'}`;
      const prior = totals.get(key)?.amount ?? new Decimal(0);
      const total = prior.plus(amount);
      totals.set(key, { component, amount: total });
      return PayrollMoney.fromCents(
        PayrollMoney.toCents(PayrollMoney.format(total, rounding)) -
          PayrollMoney.toCents(PayrollMoney.format(prior, rounding)),
      );
    };
    const ids: number[] = [];
    const sources: PayrollOvertimeSource[] = [];
    const nightRates = new Map<string, NightOvertimePay[]>();
    const specialMinutesUsed = new Map<string, number>();
    for (const row of payable) {
      const currentLines = lines
        .filter(
          ({ payableDates }) =>
            !payableDates ||
            coversDate(payableDates.from, payableDates.to, row.workDate),
        )
        .map((line) => ({
          ...line,
          component: timeline.on(line.component, row.workDate),
        }));
      const carried = row.sourcePeriodId !== period.id;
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
          inputs: [],
          ids: [],
          sources: [],
        };
      if (
        carried &&
        salary.length &&
        salary.at(-1)?.currency !== version.currency
      )
        return {
          problem: `The overtime currency on ${row.workDate} differs from this run. Review it through Payroll Arrears.`,
          inputs: [],
          ids: [],
          sources: [],
        };
      const datedLines =
        carried && version.salaryStructureCode
          ? ((
              await this.resolver.resolve(
                companyId,
                version.salaryStructureCode,
                row.workDate,
                manager,
              )
            )?.lines ?? [])
          : currentLines;
      const metric =
        row.payKind === 'CALL_OUT'
          ? 'approved_call_out_minutes'
          : 'approved_overtime_minutes';
      const line = datedLines.find(
        ({ component }) => earningAttendanceMetric(component) === metric,
      );
      const component =
        line?.component ??
        (row.payKind === 'CALL_OUT'
          ? undefined
          : carried
            ? await findSalaryComponentOn(
                manager,
                { companyId, code: 'OVERTIME' },
                row.workDate,
              )
            : fallback && timeline.on(fallback, row.workDate));
      const overtimeFactor = component && hourlyFactor(component);
      if (
        !component ||
        !overtimeFactor ||
        component.status !== PayrollRecordStatusEnum.ACTIVE ||
        !component.includeInGross ||
        (line?.calculationMethod ?? component.calculationMethod) !==
          SalaryComponentCalculationEnum.HOURLY_FORMULA
      ) {
        return {
          problem: `Approved ${row.payKind === 'CALL_OUT' ? 'call-out' : 'overtime'} on ${row.workDate} requires an active hourly earning with a multiplier and monthly hours.`,
          inputs: [],
          ids: [],
          sources: [],
        };
      }
      if (version.componentOverrides?.[component.code]?.excluded) continue;
      ids.push(row.id);
      const special = specialDayPremium(
        datedLines,
        row.metrics,
        version.componentOverrides,
      );
      if (
        carried &&
        special &&
        row.originalCodes.includes(special.code) &&
        !row.originalPremiumsAreDated
      )
        return {
          problem: `Verify the historical premium for ${row.workDate} before carrying overtime into this period.`,
          inputs: [],
          ids: [],
          sources: [],
        };
      // Special-day metrics cover the whole day. Credit the premium already paid for those hours.
      const alreadyCovered = specialMinutesUsed.get(row.workDate) ?? 0;
      const covered = Math.min(
        row.requestedMinutes,
        Math.max(0, (special?.minutes ?? 0) - alreadyCovered),
      );
      specialMinutesUsed.set(row.workDate, alreadyCovered + covered);
      const credited =
        special && (!carried || row.originalCodes.includes(special.code));
      const coveredRate = special
        ? Decimal.max(overtimeFactor, special.factor)
        : overtimeFactor;
      const topUp = credited ? coveredRate.minus(special.factor) : coveredRate;
      const amount = new Decimal(version.baseSalary)
        .times(
          overtimeFactor
            .times(row.requestedMinutes - covered)
            .plus(topUp.times(covered)),
        )
        .div(60);
      const source: PayrollOvertimeSource = {
        sourcePeriodId: row.sourcePeriodId,
        requestId: row.id || null,
        workDate: row.workDate,
        minutes: row.requestedMinutes,
        compensationVersionId: version.id,
        earningCode: component.code,
        earningRuleId: component.earningRuleId ?? null,
        amount: addAmount(component, amount),
      };
      if (carried && Number(row.metrics?.night_work_minutes ?? 0) > 0) {
        const night = datedLines.find(
          (line) => premiumMetric(line.component) === 'night_work_minutes',
        )?.component;
        if (night && !version.componentOverrides?.[night.code]?.excluded) {
          const wasPaid = row.originalCodes.includes(night.code);
          const overlap = nightOvertimeMinutes(
            Number(row.metrics?.actual_worked_minutes ?? 0),
            Number(row.metrics?.night_work_minutes),
            row.requestedMinutes,
            row.metrics?.approved_night_overtime_minutes,
          );
          if (
            overlap == null ||
            (wasPaid && !row.originalPremiumsAreDated) ||
            !hourlyFactor(night) ||
            night.status !== PayrollRecordStatusEnum.ACTIVE ||
            !night.includeInGross
          ) {
            return {
              problem: `Verify the historical night overtime premium for ${row.workDate}.`,
              inputs: [],
              ids: [],
              sources: [],
            };
          }
          if (overlap > 0) {
            const multiplier = new Decimal(
              night.calculationConfig!.hourly_multiplier!,
            );
            const monthlyHours = new Decimal(
              night.calculationConfig!.monthly_hours_divisor!,
            );
            const nightValue = new Decimal(version.baseSalary)
              .times(multiplier)
              .times(overlap)
              .div(60)
              .times(
                Decimal.max(
                  0,
                  coveredRate.minus(
                    wasPaid ? new Decimal(1).div(monthlyHours) : 0,
                  ),
                ),
              );
            source.nightSupplement = {
              earningCode: night.code,
              amount: addAmount(night, nightValue),
            };
          }
        }
      } else {
        const rates = nightRates.get(row.workDate) ?? [];
        rates.push({
          minutes: row.requestedMinutes,
          factor: coveredRate,
          approved: row.metrics?.approved_night_overtime_minutes,
        });
        nightRates.set(row.workDate, rates);
      }
      sources.push(source);
    }
    return ids.length
      ? {
          inputs: [...totals.values()].map(({ component, amount }) => ({
            component,
            amount: PayrollMoney.format(amount, rounding),
          })),
          ids,
          nightRates,
          sources,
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
    nightRates?: Map<string, NightOvertimePay[]>,
    employmentTypeOn: (date: string) => string = () => '',
    rounding?: import('./payroll-period-settings').PayrollEarningsRounding,
  ) {
    const from = proration?.payableFrom ?? period.startDate;
    const through = proration?.payableTo ?? period.endDate;
    const rows = await manager.query<
      {
        date: string;
        period_id: number;
        version: number;
        metrics: FrozenPremiumMetrics | null;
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
    const initialTimeline = await earningRuleTimeline(
      manager,
      configured.map(({ component }) => component),
      period.startDate,
      period.endDate,
    );
    const requiredMetrics = [
      'night_work_minutes',
      'holiday_work_minutes',
      'rest_day_work_minutes',
    ] as const;
    const metrics = [
      ...new Set([
        ...requiredMetrics,
        ...configured.flatMap(({ component }) =>
          initialTimeline
            .windows(component)
            .flatMap(({ component }) => premiumMetric(component) ?? []),
        ),
      ]),
    ];
    if (proration) {
      const [missing] = await manager.query<{ present: boolean }[]>(
        `SELECT EXISTS (
           SELECT 1 FROM attendance_daily_summaries s WHERE s.company_id=$1 AND s.employee_id=$2
             AND s.attendance_date BETWEEN $3 AND $4 AND NOT EXISTS (
               SELECT 1 FROM attendance_payroll_inputs i JOIN attendance_periods p ON p.id=i.attendance_period_id
               WHERE p.company_id=s.company_id AND p.status='LOCKED' AND i.payroll_period_id=$5
                 AND i.employee_id=s.employee_id AND i.attendance_date=s.attendance_date
             ) AND (
               ('night_work_minutes'=ANY($6) AND COALESCE((s.flags->>'nightWorkMinutes')::int,0)>0)
               OR ('qualifying_shift_work'=ANY($6) AND COALESCE((s.flags->>'qualifyingShiftWork')::boolean,false))
               OR (COALESCE((s.flags->>'actualWorkedMinutes')::int,s.work_minutes)>0 AND (
                 ('holiday_work_minutes'=ANY($6) AND COALESCE((s.flags->>'isHoliday')::boolean,false))
                 OR ('rest_day_work_minutes'=ANY($6) AND (COALESCE((s.flags->>'isOffDay')::boolean,false)
                   OR COALESCE((s.flags->>'worksOnRestDay')::boolean,false)))
               ))
             )
           UNION ALL
           SELECT 1 FROM workforce_day_assignments a
           WHERE (CASE a.kind WHEN 'ON_CALL' THEN 'on_call_minutes' ELSE 'standby_minutes' END)=ANY($6)
             AND a.company_id=$1 AND a.employee_id=$2 AND a.attendance_date BETWEEN $3 AND $4
             AND a.kind IN ('ON_CALL','STANDBY') AND a.cancelled_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM attendance_payroll_inputs i JOIN attendance_periods p ON p.id=i.attendance_period_id
               WHERE p.company_id=a.company_id AND p.status='LOCKED' AND i.payroll_period_id=$5
                 AND i.employee_id=a.employee_id AND i.attendance_date=a.attendance_date
                 AND i.reference_data->'payroll_metrics' ? (CASE a.kind WHEN 'ON_CALL' THEN 'on_call_minutes' ELSE 'standby_minutes' END)
             )
         ) AS present`,
        [
          enrollment.companyId,
          enrollment.employeeId,
          from,
          through,
          period.id,
          metrics,
        ],
      );
      if (missing?.present)
        problems.push(
          'Lock and transfer attendance for the dates that qualify for a payroll premium.',
        );
    }
    const structures = currentStructure ? [currentStructure] : [];
    const timelines = new Map(
      currentStructure
        ? [[currentStructure.structure.id, initialTimeline]]
        : [],
    );
    for (const row of rows) {
      if (
        !metrics.some((metric) => Number(row.metrics?.[metric] ?? 0) > 0) ||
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
            period.startDate,
          )) ?? undefined;
        if (structure) structures.push(structure);
      }
      let timeline = structure && timelines.get(structure.structure.id);
      if (structure && !timeline) {
        timeline = await earningRuleTimeline(
          manager,
          structure.lines.map(({ component }) => component),
          period.startDate,
          period.endDate,
        );
        timelines.set(structure.structure.id, timeline);
      }
      const activeLines = (structure?.lines ?? [])
        .filter((line) =>
          structureLineApplies(line, employmentTypeOn(row.date)),
        )
        .map((line) => ({
          ...line,
          component: timeline?.on(line.component, row.date) ?? line.component,
        }));
      for (const metric of requiredMetrics) {
        if (
          Number(row.metrics?.[metric] ?? 0) > 0 &&
          !activeLines.some(
            ({ component }) =>
              premiumMetric(component) === metric &&
              !compensation.componentOverrides?.[component.code]?.excluded,
          )
        ) {
          problems.push(
            `Configure the approved ${metric.replace(/_minutes$/, '').replaceAll('_', ' ')} earning for ${row.date}.`,
          );
        }
      }
      const special = specialDayPremium(
        activeLines,
        row.metrics,
        compensation.componentOverrides,
      );
      for (const line of activeLines) {
        const { component, calculationMethod } = line;
        const { code } = component;
        const metric = premiumMetric(component);
        if (
          (metric === 'holiday_work_minutes' ||
            metric === 'rest_day_work_minutes') &&
          special &&
          special.code !== code
        )
          continue;
        const quantity = metric ? Number(row.metrics?.[metric] ?? 0) : 0;
        if (
          !(quantity > 0) ||
          compensation.componentOverrides?.[code]?.excluded ||
          component.approvedEarningIsFuture
        )
          continue;
        const config = component.calculationConfig;
        const dailyRate = Number(
          line.amount ?? config?.daily_rate ?? component.defaultAmount,
        );
        const multiplier = Number(config?.hourly_multiplier);
        const divisor = Number(config?.monthly_hours_divisor);
        const daily = metric === 'qualifying_shift_work';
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
        let amount = daily
          ? new Decimal(dailyRate)
          : new Decimal(compensation.baseSalary)
              .times(multiplier)
              .times(quantity)
              .div(divisor)
              .div(60);
        const nightOvertime =
          metric === 'night_work_minutes'
            ? nightRates?.get(row.date)
            : undefined;
        if (nightOvertime?.length) {
          const worked = Number(row.metrics?.actual_worked_minutes ?? 0);
          const overlaps = nightOvertime.map((entry) =>
            nightOvertimeMinutes(
              worked,
              quantity,
              entry.minutes,
              entry.approved,
            ),
          );
          const covered = overlaps.reduce<number>(
            (sum, overlap) => sum + (overlap ?? 0),
            0,
          );
          const overtime = nightOvertime.reduce(
            (sum, entry) => sum + entry.minutes,
            0,
          );
          if (
            overlaps.includes(null) ||
            nightOvertimeMinutes(worked, quantity, overtime, covered) == null
          ) {
            problems.push(
              `Verify the approved night overtime minutes for ${row.date} before locking payroll.`,
            );
            continue;
          }
          // Night premiums apply to the applicable wage for the night hours, including overtime.
          const timeAtRate = nightOvertime.reduce(
            (sum, { factor }, index) =>
              sum.plus(factor.times(overlaps[index]!)),
            new Decimal(quantity - covered).div(divisor),
          );
          amount = new Decimal(compensation.baseSalary)
            .times(multiplier)
            .times(timeAtRate)
            .div(60);
        }
        const key = `${code}:${component.earningRuleId ?? 'baseline'}`;
        const prior = amounts.get(key);
        amounts.set(key, {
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
          ...(component.earningRuleId == null ? [] : [component.earningRuleId]),
        ]);
      }
    }
    return {
      inputs: [...amounts.values()].map(({ component, amount }) => ({
        component,
        amount: PayrollMoney.format(amount, rounding),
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
    calculation?: PayrollPeriodCalculation,
    settlementAccounts?: number[],
  ) {
    const { companyId, employeeId } = row;
    const { snapshot, monthlyAmountForDates } = calculation ?? {};
    const active = authorized.filter((item) =>
      monthlyAmountForDates && snapshot
        ? item.effectiveFrom <= snapshot.payableTo &&
          (!item.effectiveTo || item.effectiveTo >= snapshot.payableFrom)
        : coversDate(item.effectiveFrom, item.effectiveTo, date),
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
      const monthlyAmount = item.maximumAmount
        ? PayrollMoney.min(item.amount, item.maximumAmount)
        : item.amount;
      const from =
        snapshot && item.effectiveFrom > snapshot.payableFrom
          ? item.effectiveFrom
          : snapshot?.payableFrom;
      const to =
        snapshot && item.effectiveTo && item.effectiveTo < snapshot.payableTo
          ? item.effectiveTo
          : snapshot?.payableTo;
      const amount =
        monthlyAmountForDates && from && to
          ? monthlyAmountForDates(monthlyAmount, from, to)
          : monthlyAmount;
      lines.push({
        code: component.code,
        name: component.name,
        amount,
        outstandingBalance: null,
        source: 'AUTHORIZED',
        authorizationReference: item.authorizationReference,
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
      if (settlementAccounts?.includes(account.id)) continue;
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
        authorizationReference: account.accountNo,
        category: 'DEDUCTION',
      });
    }
    return { lines, problems };
  }
}
