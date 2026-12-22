import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  EmploymentLettersService,
  renderEmploymentLetterBody,
} from './employment-letters.service';
import { EmploymentLetterType } from './entities/employment-letter-template.entity';
import { DocumentEntityTypeEnum } from '../documents/enums/document-entity-type.enum';

describe('renderEmploymentLetterBody', () => {
  it('renders supported values and permits templates without placeholders', () => {
    expect(
      renderEmploymentLetterBody('Hello {{ employee_name }}', {
        employee_name: 'Ada Employee',
      }),
    ).toBe('Hello Ada Employee');
    expect(renderEmploymentLetterBody('Please report on Monday.', {})).toBe(
      'Please report on Monday.',
    );
  });

  it('rejects unknown placeholders', () => {
    expect(() => renderEmploymentLetterBody('Hi {{password}}', {})).toThrow(
      BadRequestException,
    );
  });

  it('rejects known placeholders whose source value is unavailable', () => {
    expect(() =>
      renderEmploymentLetterBody('Salary {{salary}}', { salary: '' }),
    ).toThrow('Template value salary is not available for this record');
  });
});

describe('legacy letter access', () => {
  const actor = {
    id: 1,
    companyId: 2,
    companyMembershipId: 3,
    scope: 'company' as const,
    email: 'editor@example.test',
    roles: [],
    permissions: ['employees:read'],
    userType: 'COMPANY_USER' as const,
  };

  function setup() {
    const employee = {
      id: 4,
      company_id: 2,
      first_name: 'Test',
      last_name: 'Employee',
    };
    const mocks = {
      employeeRepository: {
        findOne: jest.fn().mockResolvedValue(employee),
        findOneBy: jest.fn().mockResolvedValue(employee),
      },
      templateRepository: {
        findOneBy: jest.fn().mockResolvedValue({ body: 'Salary {{ salary }}' }),
      },
      compensationRepository: {
        findOne: jest.fn().mockResolvedValue({ baseSalary: '1200' }),
      },
      companyRepository: {
        findOneBy: jest.fn().mockResolvedValue({ name: 'Example' }),
      },
      documentRepository: {
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn().mockResolvedValue({
          entity_type: DocumentEntityTypeEnum.EMPLOYEE,
          entity_id: 4,
          metadata: { contains_salary: true },
        }),
      },
      hrAccess: {
        assertCanAccessEmployee: jest.fn().mockResolvedValue(undefined),
        canAccessEmployeeWithPermission: jest.fn().mockResolvedValue(false),
      },
      filesService: {
        readManagedFile: jest.fn().mockResolvedValue(Buffer.from('pdf')),
      },
      renderPdf: jest.fn().mockResolvedValue(Buffer.from('pdf')),
    };
    const service = Object.assign(
      Object.create(EmploymentLettersService.prototype) as object,
      mocks,
    ) as EmploymentLettersService;
    return { service, ...mocks };
  }

  it('denies same-company employees outside the grant and performs no salary or file read', async () => {
    const { service, hrAccess, compensationRepository, filesService } = setup();
    hrAccess.assertCanAccessEmployee.mockRejectedValue(
      new ForbiddenException('Outside reach'),
    );
    await expect(
      service.previewForEmployee(actor, 4, EmploymentLetterType.APPOINTMENT),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.generateForEmployee(actor, 4)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.employeeHistory(actor, 4)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.download(actor, 10)).rejects.toThrow(
      ForbiddenException,
    );
    expect(compensationRepository.findOne).not.toHaveBeenCalled();
    expect(filesService.readManagedFile).not.toHaveBeenCalled();
  });

  it('uses the active company for employee lookup', async () => {
    const { service, employeeRepository } = setup();
    employeeRepository.findOne.mockResolvedValue(null);
    await expect(
      service.previewForEmployee(actor, 4, EmploymentLetterType.APPOINTMENT),
    ).rejects.toThrow(NotFoundException);
    expect(employeeRepository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 4, company_id: 2 } }),
    );
  });

  it('requires the salary permission before previewing or streaming a salary letter', async () => {
    const { service, compensationRepository, filesService } = setup();
    await expect(
      service.previewForEmployee(actor, 4, EmploymentLetterType.APPOINTMENT),
    ).rejects.toThrow(/salary permission/i);
    await expect(service.download(actor, 10)).rejects.toThrow(
      /salary permission/i,
    );
    expect(compensationRepository.findOne).not.toHaveBeenCalled();
    expect(filesService.readManagedFile).not.toHaveBeenCalled();
  });
});
