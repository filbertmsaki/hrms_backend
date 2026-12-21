import type { EntityManager } from 'typeorm';
import type { Employee } from '../../employees/entities/employee.entity';
import { EmploymentTypeEnum } from '../../employees/enums/employment-type.enum';
import {
  EmployeeCategory,
  WorkingArrangement,
} from '../../shared/employment-classification';
import { loadSalaryStructureEmploymentTypes } from './salary-structures.service';

describe('effective employment classification for payroll eligibility', () => {
  it('evaluates arrangements and categories independently on the policy date', async () => {
    const query = jest.fn().mockResolvedValue([
      {
        date: '2026-10-01',
        source: 'classification',
        employee_category: EmployeeCategory.INTERN,
        working_arrangement: WorkingArrangement.FULL_TIME,
      },
      {
        date: '2026-11-20',
        source: 'classification',
        employee_category: EmployeeCategory.INTERN,
        working_arrangement: WorkingArrangement.PART_TIME,
      },
    ]);
    const employee = {
      id: 17,
      company_id: 6,
      employment_type: EmploymentTypeEnum.FULL_TIME,
      working_arrangement: WorkingArrangement.PART_TIME,
      employee_category: EmployeeCategory.INTERN,
    } as Employee;
    const eligibility = await loadSalaryStructureEmploymentTypes(
      { query } as unknown as EntityManager,
      employee,
    );

    expect(query).toHaveBeenCalledWith(expect.any(String), [6, 17]);
    expect(eligibility.matches('2026-11-19', 'part_time')).toBe(false);
    expect(eligibility.matches('2026-11-20', 'part_time')).toBe(true);
    expect(eligibility.matches('2026-11-20', 'full_time')).toBe(false);
    expect(eligibility.matches('2026-11-20', 'intern')).toBe(true);
    expect(eligibility.during('2026-11-01', '2026-11-30')).toEqual([
      '2026-11-20',
    ]);
    expect(eligibility.on('2026-11-20')).toBe(EmploymentTypeEnum.FULL_TIME);
  });
});
