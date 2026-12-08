import { EntityManager, In, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import { NotificationTypeEnum } from '../../../notifications/enums/notification-type.enum';
import { deriveValidity } from '../../contracts/contract-lifecycle';
import {
  EmploymentContract,
  EmploymentContractStatus as Status,
} from '../../contracts/entities/employment-contract.entity';
import type {
  EmployeePayrollEnrollment,
  EnrollmentValidationSummary,
} from '../entities/employee-payroll-enrollment.entities';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';

export const PAYROLL_CONTRACT_CHECK = 'EMPLOYMENT_CONTRACT';

const messages = {
  MISSING: [
    'Missing Contract',
    'This employee does not have an employment contract. Please create and assign a valid contract.',
  ],
  EXPIRED: [
    'Expired Contract',
    "This employee's employment contract has expired. Please review and renew the contract.",
  ],
  COVERAGE: [
    'Contract Coverage',
    "The employee's current contract does not cover the applicable payroll period.",
  ],
  PENDING: [
    'Pending Contract',
    "The employee's employment contract is awaiting approval or renewal.",
  ],
} as const;

type Contract = Pick<
  EmploymentContract,
  'id' | 'employeeId' | 'status' | 'startDate' | 'endDate' | 'amendmentReason'
>;
type DateRange = { startDate: string; endDate: string };

export function payrollContractWindow(
  row: Pick<EmployeePayrollEnrollment, 'effectiveFrom' | 'effectiveTo'>,
  date: string,
  period: DateRange | null | undefined,
): DateRange {
  if (!period) return { startDate: date, endDate: date };
  return {
    startDate:
      row.effectiveFrom > period.startDate
        ? row.effectiveFrom
        : period.startDate,
    endDate:
      row.effectiveTo && row.effectiveTo < period.endDate
        ? row.effectiveTo
        : period.endDate,
  };
}

export function payrollContractWarning(
  contracts: Contract[],
  window: DateRange,
  employeeNumber: string,
) {
  const signed = contracts.filter(
    (contract) => contract.status === Status.SIGNED,
  );
  // The notification visibility predicate uses these same inclusive bounds.
  if (
    signed.some(
      (contract) =>
        contract.startDate <= window.startDate &&
        (!contract.endDate || contract.endDate >= window.endDate),
    )
  )
    return null;

  const pending = contracts.find(
    (contract) =>
      contract.startDate <= window.endDate &&
      (!contract.endDate || contract.endDate >= window.startDate) &&
      ([
        Status.PENDING_HR_SIGNATURE,
        Status.PENDING_EMPLOYEE_SIGNATURE,
        Status.PENDING_VERIFICATION,
        Status.ISSUED,
      ].includes(contract.status) ||
        (contract.status === Status.DRAFT &&
          contract.amendmentReason?.startsWith('Renewal:'))),
  );
  const overlapping = signed.find(
    (contract) =>
      contract.startDate <= window.endDate &&
      (!contract.endDate || contract.endDate >= window.startDate),
  );
  const expired = signed.find(
    (contract) => deriveValidity(contract, window.startDate) === 'EXPIRED',
  );
  const contract = pending ?? overlapping ?? expired ?? contracts[0];
  const status = pending
    ? 'PENDING'
    : overlapping
      ? 'COVERAGE'
      : expired
        ? 'EXPIRED'
        : contract
          ? 'COVERAGE'
          : 'MISSING';
  const [title, message] = messages[status];
  return {
    status,
    title,
    message,
    contractId: contract?.id ?? null,
    contractStatus: contract?.status ?? null,
    periodStart: window.startDate,
    periodEnd: window.endDate,
    fixHref: `/dashboard/employees/profile/${encodeURIComponent(employeeNumber)}?missing=contracts`,
  };
}

export type PayrollContractWarning = NonNullable<
  ReturnType<typeof payrollContractWarning>
>;

export function contractCheck(warning: PayrollContractWarning | null) {
  return {
    code: PAYROLL_CONTRACT_CHECK,
    severity: 'WARNING' as const,
    passed: !warning,
    message:
      warning?.message ??
      'A signed contract covers the applicable payroll period.',
    ...(warning && { fixHref: warning.fixHref, contractWarning: warning }),
  };
}

export function refreshStoredContractCheck(
  summary: EnrollmentValidationSummary | null,
  warning: PayrollContractWarning | null,
) {
  if (!summary) return null;
  const checks = summary.checks.filter(
    (check) => check.code !== PAYROLL_CONTRACT_CHECK,
  );
  checks.push(contractCheck(warning));
  const errorCount = checks.filter(
    (check) => !check.passed && check.severity === 'ERROR',
  ).length;
  const warningCount = checks.filter(
    (check) => !check.passed && check.severity === 'WARNING',
  ).length;
  return {
    ...summary,
    checks,
    errorCount,
    warningCount,
    ready: errorCount === 0,
  };
}

export function loadPayrollContracts(
  manager: EntityManager,
  companyId: number,
  employeeIds: number[],
) {
  return manager.getRepository(EmploymentContract).find({
    where: { companyId, employeeId: In(employeeIds) },
    select: {
      id: true,
      employeeId: true,
      status: true,
      startDate: true,
      endDate: true,
      amendmentReason: true,
    },
    order: { startDate: 'DESC', id: 'DESC' },
  });
}

/** The enrollment overview describes the first applicable payroll period. */
export async function enrollmentContractWarnings(
  manager: EntityManager,
  companyId: number,
  rows: EmployeePayrollEnrollment[],
) {
  const dates = rows.map((row) => row.effectiveFrom).sort();
  const [contracts, periods] = await Promise.all([
    loadPayrollContracts(manager, companyId, [
      ...new Set(rows.map((row) => row.employeeId)),
    ]),
    manager.getRepository(PayrollPeriod).findBy({
      companyId,
      calendarId: In([...new Set(rows.map((row) => row.calendarId))]),
      endDate: MoreThanOrEqual(dates[0]),
      startDate: LessThanOrEqual(dates[dates.length - 1]),
    }),
  ]);
  const contractsByEmployee = new Map<number, Contract[]>();
  for (const contract of contracts) {
    const existing = contractsByEmployee.get(contract.employeeId);
    if (existing) existing.push(contract);
    else contractsByEmployee.set(contract.employeeId, [contract]);
  }
  return new Map(
    rows.map((row) => {
      const period = periods.find(
        (item) =>
          item.calendarId === row.calendarId &&
          item.startDate <= row.effectiveFrom &&
          row.effectiveFrom <= item.endDate,
      );
      return [
        row.id,
        payrollContractWarning(
          contractsByEmployee.get(row.employeeId) ?? [],
          payrollContractWindow(row, row.effectiveFrom, period),
          row.employee.employee_no,
        ),
      ];
    }),
  );
}

/** Hide an alert as soon as a signed contract covers the window it reported. */
export function payrollContractNotificationVisibilitySql(
  alias = 'notification',
) {
  return `(${alias}.type IS DISTINCT FROM '${NotificationTypeEnum.PAYROLL_CONTRACT_WARNING}' OR NOT EXISTS (
    SELECT 1 FROM employment_contracts payroll_contract
    WHERE payroll_contract.company_id = ${alias}.company_id
      AND payroll_contract.employee_id::text = (${alias}.metadata->>'employee_id')
      AND payroll_contract.status = '${Status.SIGNED}'
      AND to_char(payroll_contract.start_date, 'YYYY-MM-DD') <= (${alias}.metadata->>'period_start')
      AND (payroll_contract.end_date IS NULL OR to_char(payroll_contract.end_date, 'YYYY-MM-DD') >= (${alias}.metadata->>'period_end'))
  ))`;
}
