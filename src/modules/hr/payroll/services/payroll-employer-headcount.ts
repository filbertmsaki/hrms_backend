import {
  EntityManager,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
} from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';

export function countPayrollEmployerHeadcount(
  manager: EntityManager,
  companyId: number,
  date: string,
) {
  const employed = {
    company_id: companyId,
    employment_status: EmploymentStatusEnum.ACTIVE,
    hire_date: LessThanOrEqual(date),
  };
  return manager.getRepository(Employee).countBy([
    { ...employed, exit_date: IsNull() },
    { ...employed, exit_date: MoreThanOrEqual(date) },
  ]);
}
