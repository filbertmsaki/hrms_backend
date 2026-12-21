import { EntityManager } from 'typeorm';
import { taxIdentificationDigits } from '../../../common/utils/tax-identification.util';
import { EmployeeIdentification } from './entities/employee-identification.entity';
import { IdentificationTypeEnum } from './enums/identification-type.enum';

export async function findVerifiedEmployeeTaxId(
  manager: EntityManager,
  employeeId: number,
  date: string,
) {
  const taxIds = await manager.getRepository(EmployeeIdentification).find({
    where: {
      employee_id: employeeId,
      identification_type: IdentificationTypeEnum.TAX_ID,
      is_verified: true,
    },
    order: { is_primary: 'DESC', id: 'DESC' },
  });
  return taxIds.find(
    (item) =>
      (!item.issue_date || item.issue_date <= date) &&
      (!item.expiry_date || item.expiry_date >= date) &&
      taxIdentificationDigits(item.identification_number),
  );
}
