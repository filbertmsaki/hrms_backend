import type { DataSource } from 'typeorm';
import type { CompaniesService } from '../../../companies/companies.service';
import type { EmployeeMovementsService } from '../employee-movements.service';
import * as dates from '../../payroll/services/payroll-setup.helpers';
import { SalaryProgressionScheduleService } from './salary-progression-schedule.service';

describe('SalaryProgressionScheduleService', () => {
  it('prepares due drafts once for eligible employees using their own upcoming payroll period', async () => {
    const clock = jest
      .spyOn(dates, 'payrollBusinessDate')
      .mockReturnValue('2026-06-01');
    const query = jest
      .fn()
      .mockResolvedValueOnce([
        {
          company_id: 1,
          member_id: 2,
          user_id: 3,
          email: 'preparer@example.test',
          effective_from: '2026-07-01',
        },
      ])
      .mockResolvedValueOnce([
        { employee_id: 11, effective_from: '2026-06-08' },
        { employee_id: 12, effective_from: null },
      ]);
    const companies = {
      getMembershipContext: jest.fn().mockResolvedValue({
        membershipId: 2,
        permissions: ['employee_movements:create', 'employee_salary:read'],
        roles: [],
        systemRoles: [],
        grants: [],
        modules: [],
      }),
    };
    const movements = {
      salaryProgressions: jest.fn().mockResolvedValue([
        { employeeId: 11, problem: null, movementId: null },
        { employeeId: 12, problem: null, movementId: null },
        { employeeId: 13, problem: null, movementId: 100 },
        { employeeId: 14, problem: 'Check grade mapping.', movementId: null },
        { employeeId: 15, problem: null, movementId: null },
      ]),
      prepareSalaryProgression: jest
        .fn()
        .mockResolvedValue({ id: 200, status: 'DRAFT' }),
    };
    try {
      const job = new SalaryProgressionScheduleService(
        { query } as unknown as DataSource,
        companies as unknown as CompaniesService,
        movements as unknown as EmployeeMovementsService,
      );
      await job.prepareDueRevisions();
      expect(movements.salaryProgressions).toHaveBeenCalledWith(
        expect.objectContaining({ companyMembershipId: 2 }),
        '2026-06-01',
      );
      expect(
        movements.prepareSalaryProgression.mock.calls.map(
          ([, employeeId, date]) => [employeeId, date],
        ),
      ).toEqual([
        [11, '2026-06-08'],
        [15, '2026-07-01'],
      ]);
    } finally {
      clock.mockRestore();
    }
  });
});
