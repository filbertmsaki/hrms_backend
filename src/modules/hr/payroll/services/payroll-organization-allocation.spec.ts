import type { EmployeeCompensationVersion } from '../../employee-movements/entities/employee-compensation-version.entity';
import { PayrollProrationMethodEnum } from '../payroll.enums';
import { allocatePayrollOrganization } from './payroll-organization-allocation';
import { calculatePayrollProration } from './payroll-proration';

describe('Payroll organizational allocation', () => {
  it('splits the November example across the dated cost centres and reconciles exact cents', () => {
    const startDate = '2026-11-01';
    const endDate = '2026-11-30';
    const calculation = calculatePayrollProration(
      { startDate, endDate },
      { from: startDate, to: endDate },
      null,
      [
        {
          baseSalary: '2400000.00',
          effectiveFrom: startDate,
          effectiveTo: '2026-11-15',
        },
        {
          baseSalary: '1800000.00',
          effectiveFrom: '2026-11-16',
          effectiveTo: null,
        },
      ] as EmployeeCompensationVersion[],
      PayrollProrationMethodEnum.CALENDAR_DAYS,
    );
    expect(calculation.basicSalary).toBe('2100000.00');
    const result = allocatePayrollOrganization(
      [
        {
          employee_id: 1,
          kind: 'costCentre',
          dimension_id: 10,
          label: 'TZ-DAR',
          starts: startDate,
          ends: '2026-11-15',
        },
        {
          employee_id: 1,
          kind: 'costCentre',
          dimension_id: 12,
          label: 'TZ-MZA',
          starts: '2026-11-16',
          ends: null,
        },
      ],
      calculation,
      '2100000.00',
      '115000.01',
    );
    expect(result).toEqual([
      {
        from: '2026-11-01',
        to: '2026-11-15',
        costCentre: 'TZ-DAR',
        costCentreId: 10,
        branch: null,
        branchId: null,
        department: null,
        departmentId: null,
        gross: '1200000.00',
        employerContributions: '65714.29',
      },
      {
        from: '2026-11-16',
        to: '2026-11-30',
        costCentre: 'TZ-MZA',
        costCentreId: 12,
        branch: null,
        branchId: null,
        department: null,
        departmentId: null,
        gross: '900000.00',
        employerContributions: '49285.72',
      },
    ]);
  });
});
