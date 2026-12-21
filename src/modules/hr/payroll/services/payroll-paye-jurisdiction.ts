import { type EntityManager, Not } from 'typeorm';
import { Branch } from '../../branches/entities/branch.entity';
import { coversEmployeeDate } from '../../employees/employee-payroll-source';
import { EmployeeBranchAssignment } from '../../employees/entities/employee-branch-assignment.entity';
import type { Employee } from '../../employees/entities/employee.entity';
import { EmployeeAssignmentHistoryStatusEnum } from '../../employees/enums/employee-assignment-history-status.enum';
import type { StatutoryScheme } from '../entities/statutory.entities';
import {
  PAYROLL_JURISDICTIONS,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';

export function normalizePayrollJurisdiction(code: string | null | undefined) {
  const normalized = code?.trim().toUpperCase().replace(/-/g, '_');
  return normalized && PAYROLL_JURISDICTIONS.includes(normalized)
    ? normalized
    : undefined;
}

export async function employeeBranchPayrollJurisdiction(
  manager: EntityManager,
  employee: Pick<Employee, 'company_id' | 'id' | 'primary_branch_id'>,
  date: string,
): Promise<{ jurisdiction?: string; problem?: string }> {
  const history = await manager.getRepository(EmployeeBranchAssignment).find({
    where: {
      company_id: employee.company_id,
      employee_id: employee.id,
      status: Not(EmployeeAssignmentHistoryStatusEnum.CANCELLED),
    },
    select: {
      id: true,
      branch_id: true,
      effective_from: true,
      effective_to: true,
    },
    order: { effective_from: 'DESC', id: 'DESC' },
  });
  const assignment = history.find(({ effective_from, effective_to }) =>
    coversEmployeeDate(effective_from, effective_to, date),
  );
  // The current primary branch is a legacy fallback when there is no branch history.
  const branchId =
    assignment?.branch_id ??
    (!history.length ? employee.primary_branch_id : null);
  if (!branchId) return {};
  const branch = await manager.getRepository(Branch).findOne({
    where: { company_id: employee.company_id, id: branchId },
    select: { id: true, name: true, statutory_jurisdiction_code: true },
  });
  if (!branch)
    return {
      problem: `The employee’s branch on ${date} is unavailable. Review their branch assignment before calculating PAYE and pension.`,
    };
  if (!branch.statutory_jurisdiction_code?.trim()) return {};
  const jurisdiction = normalizePayrollJurisdiction(
    branch.statutory_jurisdiction_code,
  );
  return jurisdiction
    ? { jurisdiction }
    : {
        problem: `Branch ${branch.name} has an unsupported payroll jurisdiction. Set its jurisdiction to Tanzania Mainland or Zanzibar.`,
      };
}

export function usesBranchPayrollJurisdiction(
  schemeType: StatutorySchemeTypeEnum,
) {
  return (
    schemeType === StatutorySchemeTypeEnum.INCOME_TAX ||
    schemeType === StatutorySchemeTypeEnum.PENSION
  );
}

export function schemeMatchesPayrollJurisdiction(
  scheme: Pick<StatutoryScheme, 'schemeType' | 'jurisdictionCode'>,
  companyJurisdiction: string | undefined,
  branchJurisdictions: ReadonlySet<string>,
) {
  return usesBranchPayrollJurisdiction(scheme.schemeType)
    ? branchJurisdictions.has(scheme.jurisdictionCode)
    : scheme.jurisdictionCode === companyJurisdiction;
}
