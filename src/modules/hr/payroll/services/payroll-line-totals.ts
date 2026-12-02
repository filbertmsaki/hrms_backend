import { PayrollComponentTypeEnum as Type } from '../payroll.enums';
import type { PayrollComponent } from '../entities/payroll-configuration.entities';
import type { EmployeePayrollLineItem } from '../entities/payroll-run.entities';
import { PayrollMoney } from './payroll-money.util';

type Line = Partial<EmployeePayrollLineItem>;

export function snapshotComponentInclusion(
  lines: Line[],
  components: Map<string, PayrollComponent>,
) {
  for (const line of lines) {
    const component = components.get(line.componentCode ?? '');
    line.calculationSnapshot = {
      ...line.calculationSnapshot,
      component_inclusion: {
        gross: component?.includedInGross !== false,
        net: component?.includedInNet !== false,
        cost: component?.includedInEmployerCost !== false,
      },
    };
  }
}

/** Reconciliation uses the inclusion choices frozen on each calculated line. */
export function payrollLineTotals(lines: Line[]) {
  let gross = 0n,
    earnings = 0n,
    deductions = 0n,
    taxable = 0n,
    employer = 0n,
    cost = 0n;
  for (const line of lines) {
    const flags = line.calculationSnapshot?.component_inclusion as
      | { gross?: boolean; net?: boolean; cost?: boolean }
      | undefined;
    const amount = PayrollMoney.toCents(line.amount ?? '0');
    switch (line.componentType) {
      case Type.EARNING:
      case Type.REIMBURSEMENT:
      case Type.TAXABLE_BENEFIT:
        if (flags?.gross !== false) gross += amount;
        if (flags?.net !== false) earnings += amount;
        if (flags?.cost !== false) cost += amount;
        taxable += PayrollMoney.toCents(line.taxableAmount ?? '0');
        break;
      case Type.DEDUCTION:
        if (flags?.net !== false) deductions += amount;
        break;
      case Type.EMPLOYER_CONTRIBUTION:
      case Type.EMPLOYER_LEVY: {
        const contribution = PayrollMoney.toCents(line.employerAmount ?? '0');
        employer += contribution;
        if (flags?.cost !== false) cost += contribution;
        break;
      }
    }
  }
  return {
    gross: PayrollMoney.fromCents(gross),
    cashEarnings: PayrollMoney.fromCents(earnings),
    deductions: PayrollMoney.fromCents(deductions),
    taxable: PayrollMoney.fromCents(taxable),
    netPay: PayrollMoney.fromCents(earnings - deductions),
    employerCost: PayrollMoney.fromCents(cost),
    employerContributions: PayrollMoney.fromCents(employer),
  };
}
