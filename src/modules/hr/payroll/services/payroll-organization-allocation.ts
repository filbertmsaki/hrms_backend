import type { EntityManager } from 'typeorm';
import { addDaysToDateOnly, buildDateOnlyRange } from '../../shared/hr.utils';
import { PayrollMoney } from './payroll-money.util';
import type { PayrollPeriodCalculation } from './payroll-proration';

type Dimension = 'branch' | 'department' | 'costCentre';
type Assignment = {
  employee_id: number;
  kind: Dimension;
  label: string;
  starts: string;
  ends: string | null;
};

export interface PayrollOrganizationAllocation {
  from: string;
  to: string;
  branch: string | null;
  department: string | null;
  costCentre: string | null;
  gross: string;
  employerContributions: string;
}

export async function loadPayrollOrganizationHistory(
  manager: EntityManager,
  company: number,
  employees: number[],
  from: string,
  to: string,
) {
  return manager.query<Assignment[]>(
    `SELECT employee_id, kind, label, starts::text, ends::text FROM (
    SELECT a.employee_id, 'branch' AS kind, b.name AS label, a.effective_from AS starts, a.effective_to AS ends
      FROM employee_branch_assignments a JOIN branches b ON b.company_id=a.company_id AND b.id=a.branch_id
      WHERE a.company_id=$1 AND a.employee_id=ANY($2::int[]) AND a.status <> 'CANCELLED'
    UNION ALL SELECT a.employee_id, 'department', d.name, a.effective_from, a.effective_to
      FROM employee_department_assignment_history a JOIN departments d ON d.company_id=a.company_id AND d.id=a.department_id
      WHERE a.company_id=$1 AND a.employee_id=ANY($2::int[]) AND a.is_primary AND a.status <> 'CANCELLED'
    UNION ALL SELECT a.employee_id, 'costCentre', c.code, a.effective_from, a.effective_to
      FROM employee_cost_center_histories a JOIN cost_centers c ON c.company_id=a.company_id AND c.id=a.cost_center_id
      WHERE a.company_id=$1 AND a.employee_id=ANY($2::int[]) AND a.status <> 'CANCELLED'
    ) h WHERE starts<=$4::date AND COALESCE(ends,'infinity'::date)>=$3::date
    ORDER BY starts DESC, label`,
    [company, employees, from, to],
  );
}

export function allocatePayrollOrganization(
  history: Assignment[],
  calculation: PayrollPeriodCalculation,
  gross: string,
  employerContributions: string,
): PayrollOrganizationAllocation[] | undefined {
  const { payableFrom, payableTo } = calculation.snapshot;
  if (
    !history.some(
      ({ starts, ends }) => starts > payableFrom || (ends && ends < payableTo),
    )
  )
    return undefined;
  type Segment = Omit<
    PayrollOrganizationAllocation,
    'gross' | 'employerContributions'
  >;
  const segments: Segment[] = [];
  for (const date of buildDateOnlyRange(payableFrom, payableTo)) {
    const name = (kind: Dimension) =>
      history.find(
        (row) =>
          row.kind === kind &&
          row.starts <= date &&
          (!row.ends || row.ends >= date),
      )?.label ?? null;
    const branch = name('branch');
    const department = name('department');
    const costCentre = name('costCentre');
    const previous = segments.at(-1);
    if (
      previous &&
      previous.branch === branch &&
      previous.department === department &&
      previous.costCentre === costCentre &&
      addDaysToDateOnly(previous.to, 1) === date
    ) {
      previous.to = date;
    } else
      segments.push({ from: date, to: date, branch, department, costCentre });
  }
  let remainingGross = PayrollMoney.toCents(gross);
  let remainingEmployer = PayrollMoney.toCents(employerContributions);
  const weightedSegments = segments.flatMap((segment) => {
    const weight = PayrollMoney.toCents(
      calculation.basicForDates(segment.from, segment.to),
    );
    return weight > 0n ? [{ ...segment, weight }] : [];
  });
  if (weightedSegments.length < 2) return undefined;
  let remainingWeight = weightedSegments.reduce(
    (sum, row) => sum + row.weight,
    0n,
  );
  return weightedSegments.map(({ weight, ...segment }) => {
    const allocatedGross = (remainingGross * weight) / remainingWeight;
    const allocatedEmployer = (remainingEmployer * weight) / remainingWeight;
    remainingGross -= allocatedGross;
    remainingEmployer -= allocatedEmployer;
    remainingWeight -= weight;
    return {
      ...segment,
      gross: PayrollMoney.fromCents(allocatedGross),
      employerContributions: PayrollMoney.fromCents(allocatedEmployer),
    };
  });
}
