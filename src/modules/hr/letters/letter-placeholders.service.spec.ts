import { LetterPlaceholdersService } from './letter-placeholders.service';
import { Employee } from '../employees/entities/employee.entity';
import { EmployeeCompensationVersion } from '../employee-movements/entities/employee-compensation-version.entity';
import { EmploymentContract } from '../contracts/entities/employment-contract.entity';
import { renderPlaceholders } from './letter-catalogue';

describe('LetterPlaceholdersService employee resolution', () => {
  it('resolves employee data using the snake_case keys used in templates', async () => {
    const employee = {
      id: 7,
      company_id: 1,
      employee_no: 'EMP-007',
      first_name: 'Asha',
      middle_name: null,
      last_name: 'Mwinyi',
      gender: 'female',
      primary_position: { name: 'Accountant' },
      primary_department: { name: 'Finance' },
      contacts: [],
      addresses: [],
      identifications: [],
    };
    const manager = {
      getRepository: (entity: unknown) => ({
        findOne: jest
          .fn()
          .mockResolvedValue(
            entity === Employee
              ? employee
              : entity === EmployeeCompensationVersion ||
                  entity === EmploymentContract
                ? null
                : undefined,
          ),
      }),
    };
    const service = new LetterPlaceholdersService({} as never);
    const recipient = await service.resolveRecipient(
      1,
      { kind: 'employee', id: 7 },
      {
        companyId: 1,
        companyName: 'Example',
        timezone: 'Africa/Dar_es_Salaam',
        logoUrl: null,
        address: null,
        phone: null,
        email: null,
        website: null,
      },
      manager as never,
    );
    expect(recipient.values).toMatchObject({
      employee_name: 'Asha Mwinyi',
      employee_first_name: 'Asha',
      employee_number: 'EMP-007',
      position: 'Accountant',
      department: 'Finance',
    });
    expect(
      renderPlaceholders(
        '{{employee_name}} ({{employee_number}})',
        recipient.values,
      ),
    ).toBe('Asha Mwinyi (EMP-007)');
  });
});
