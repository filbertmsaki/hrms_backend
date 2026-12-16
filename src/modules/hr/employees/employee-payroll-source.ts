import { EntityManager, In, LessThanOrEqual, Not } from 'typeorm';
import { CostCenter } from '../cost-centers/entities/cost-center.entity';
import { EmployeeStatutoryMembership } from '../payroll/entities/employee-payroll-enrollment.entities';
import { Position } from '../positions/entities/position.entity';
import { findVerifiedEmployeeTaxId } from './employee-tax-identification';
import { EmployeeBankAccount } from './entities/employee-bank-account.entity';
import { EmployeeCostCenterHistory } from './entities/employee-cost-center-history.entity';
import { EmployeePosition } from './entities/employee-position.entity';
import { EmployeeTaxDetails } from './entities/employee-tax-details.entity';
import { Employee } from './entities/employee.entity';
import { EmployeeAssignmentHistoryStatusEnum } from './enums/employee-assignment-history-status.enum';
import { EmployeePositionAssignmentTypeEnum } from './enums/employee-position-assignment-type.enum';
import { EmployeePositionStatusEnum } from './enums/employee-position-status.enum';

export function coversEmployeeDate(
  from: string | null,
  to: string | null,
  date: string,
) {
  return (!from || from <= date) && (!to || to >= date);
}

export function employeePayrollSourceHref(
  employeeNumber: string,
  section?: 'statutory-memberships' | 'tax-details',
) {
  const profile = `/dashboard/employees/profile/${encodeURIComponent(employeeNumber)}`;
  return section ? `${profile}?missing=${section}` : profile;
}

export function employeePayrollNumber(
  employee: Pick<Employee, 'employee_no' | 'payroll_external_number'>,
) {
  return employee.payroll_external_number ?? employee.employee_no;
}

export function isEmployeePayrollNumberTaken(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
  payrollNumber: string,
) {
  return manager
    .getRepository(Employee)
    .createQueryBuilder('employee')
    .where('employee.company_id = :companyId AND employee.id <> :employeeId', {
      companyId,
      employeeId,
    })
    .andWhere(
      'lower(coalesce(employee.payroll_external_number, employee.employee_no)) = lower(:payrollNumber)',
      { payrollNumber },
    )
    .getExists();
}

export async function resolveEmployeePayrollData(
  manager: EntityManager,
  employee: Employee,
  date: string,
) {
  const { company_id: companyId, id: employeeId } = employee;
  const [taxId, taxRecords, membershipRecords, accounts] = await Promise.all([
    findVerifiedEmployeeTaxId(manager, employeeId, date),
    manager.getRepository(EmployeeTaxDetails).find({
      where: { companyId, employeeId, effectiveFrom: LessThanOrEqual(date) },
      order: { effectiveFrom: 'DESC' },
    }),
    manager.getRepository(EmployeeStatutoryMembership).find({
      where: { companyId, employeeId, effectiveFrom: LessThanOrEqual(date) },
      order: { schemeCode: 'ASC', effectiveFrom: 'ASC' },
    }),
    manager.getRepository(EmployeeBankAccount).find({
      where: { employee_id: employeeId },
      select: [
        'id',
        'employee_id',
        'account_currency',
        'effective_from',
        'effective_to',
        'is_primary',
        'updated_at',
        'verification_status',
      ],
      order: { id: 'ASC' },
    }),
  ]);
  return {
    taxId,
    tax: taxRecords.find((row) =>
      coversEmployeeDate(row.effectiveFrom, row.effectiveTo, date),
    ),
    memberships: membershipRecords.filter((row) =>
      coversEmployeeDate(row.effectiveFrom, row.effectiveTo, date),
    ),
    accounts: accounts.filter(
      (row) =>
        row.verification_status !== 'ARCHIVED' &&
        coversEmployeeDate(row.effective_from, row.effective_to, date),
    ),
  };
}

export function selectEmployeePayrollBank(
  accounts: EmployeeBankAccount[],
  currency: string | null | undefined,
) {
  const eligible = accounts.filter(
    (account) => !currency || account.account_currency === currency,
  );
  const primary = eligible.filter((account) => account.is_primary);
  if (primary.length)
    return primary.length === 1 && primary[0].verification_status === 'VERIFIED'
      ? primary[0]
      : null;
  const verified = eligible.filter(
    (account) => account.verification_status === 'VERIFIED',
  );
  return verified.length === 1 ? verified[0] : null;
}

export function loadEmployeePayrollPositions(
  manager: EntityManager,
  employee: Employee,
) {
  const positionScope = {
    company_id: employee.company_id,
    employee_id: employee.id,
    status: In([
      EmployeePositionStatusEnum.ACTIVE,
      EmployeePositionStatusEnum.COMPLETED,
    ]),
  };
  return manager.getRepository(EmployeePosition).find({
    where: [
      { ...positionScope, is_primary: true },
      {
        ...positionScope,
        assignment_type: EmployeePositionAssignmentTypeEnum.PRIMARY,
      },
    ],
    order: { start_date: 'DESC', id: 'DESC' },
  });
}

export function employeePayrollPositionOn(
  employee: Employee,
  positions: EmployeePosition[],
  date: string,
) {
  const assignment = positions.find((item) =>
    coversEmployeeDate(item.start_date, item.end_date, date),
  );
  return (
    assignment?.position_id ??
    (!positions.length ? employee.primary_position_id : null)
  );
}

export async function resolveEmployeePayrollAssignment(
  manager: EntityManager,
  employee: Employee,
  date: string,
) {
  const scope = { company_id: employee.company_id, employee_id: employee.id };
  const [positions, history] = await Promise.all([
    loadEmployeePayrollPositions(manager, employee),
    manager.getRepository(EmployeeCostCenterHistory).find({
      where: {
        ...scope,
        status: Not(EmployeeAssignmentHistoryStatusEnum.CANCELLED),
      },
      order: { effective_from: 'DESC', id: 'DESC' },
    }),
  ]);
  const costCenterAssignment = history.find((item) =>
    coversEmployeeDate(item.effective_from, item.effective_to, date),
  );
  const positionId = employeePayrollPositionOn(employee, positions, date);
  const costCenterId =
    costCenterAssignment?.cost_center_id ??
    (!history.length ? employee.cost_center_id : null);
  const centers = manager.getRepository(CostCenter);
  const [position, assigned, departmental] = await Promise.all([
    positionId
      ? manager
          .getRepository(Position)
          .findOneBy({ company_id: employee.company_id, id: positionId })
      : null,
    costCenterId
      ? centers.findOneBy({ company_id: employee.company_id, id: costCenterId })
      : null,
    !costCenterId && !history.length && employee.primary_department_id
      ? centers.findBy({
          company_id: employee.company_id,
          department_id: employee.primary_department_id,
          status: 'active',
        })
      : Promise.resolve<CostCenter[]>([]),
  ]);
  const scoped = departmental.filter(
    (item) =>
      item.branch_id === employee.primary_branch_id || item.branch_id === null,
  );
  return {
    position,
    costCenter: assigned?.code ?? (scoped.length === 1 ? scoped[0].code : null),
  };
}
