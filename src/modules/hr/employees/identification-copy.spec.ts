import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { EmployeesService } from './employees.service';
import { EmployeeIdentification } from './entities/employee-identification.entity';
import { IdentificationTypeEnum } from './enums/identification-type.enum';

describe('Employee identification PDFs', () => {
  const companyId = 7;
  const employee = { id: 42, company_id: companyId, company_user_id: 12 };
  const actor = { companyId, companyMembershipId: 51 } as AuthenticatedUser;
  const directory =
    '/private-uploads/documents/employee-identifications/company-7/employee-42';
  const previousCopy = `${directory}/id-copy-4a8b0c2d-2c16-43d0-a6d4-6c744b725974.pdf`;
  const replacementCopy = `${directory}/id-copy-7e071f5b-26ff-4231-a76c-92598ec88ce2.pdf`;
  const buffer = Buffer.from('%PDF-1.4');
  const file = {
    fileName: 'id.pdf',
    fileSize: buffer.length,
    mimeType: 'application/pdf',
    fileString: buffer.toString('base64'),
  };
  const id = {
    id: 5,
    employee_id: employee.id,
    identification_type: IdentificationTypeEnum.TAX_ID,
    identification_number: '123456789',
    document_url: previousCopy,
    is_verified: true,
    verified_at: new Date(),
    verified_by_company_user_id: 51,
  };

  function fixture(canReadSensitiveData = true) {
    const repository = {
      create: jest.fn((identification: EmployeeIdentification) => ({
        id: 5,
        ...identification,
      })),
      save: jest.fn(
        async (identification: EmployeeIdentification) => identification,
      ),
      findOne: jest.fn().mockResolvedValue({ ...id }),
      findOneBy: jest.fn().mockResolvedValue({ ...id }),
    };
    const files = {
      savePrivateBase64File: jest
        .fn()
        .mockResolvedValue({ publicPath: replacementCopy }),
      removeManagedFile: jest.fn().mockResolvedValue(undefined),
      readManagedFile: jest.fn().mockResolvedValue(buffer),
    };
    const manager = {
      getRepository: () => ({
        findOneOrFail: jest.fn().mockResolvedValue(employee),
      }),
    };
    const service = Object.assign(
      Object.create(EmployeesService.prototype) as EmployeesService,
      {
        findEmployeeByIdOrFail: jest.fn().mockResolvedValue(employee),
        assertIdentifierAvailable: jest.fn().mockResolvedValue(undefined),
        getEmployeeIdentificationRepository: () => repository,
        hrAccessService: {
          assertCanAccessEmployee: jest.fn().mockResolvedValue(undefined),
          canAccessEmployeeWithPermission: jest
            .fn()
            .mockResolvedValue(canReadSensitiveData),
        },
        securityEventsService: {
          log: jest.fn().mockResolvedValue(undefined),
          logBestEffort: jest.fn().mockResolvedValue(undefined),
        },
        dataSource: {
          transaction: (work: (manager: object) => Promise<unknown>) =>
            work(manager),
        },
        filesService: files,
      },
    );
    return { service, repository, files };
  }

  it('adds an ID without a file and stores an attached PDF privately', async () => {
    const { service, files } = fixture();
    const payload = {
      identification_type: id.identification_type,
      identification_number: id.identification_number,
    };
    await expect(
      service.addIdentification(companyId, employee.id, payload, actor),
    ).resolves.toMatchObject({ has_pdf_copy: false, document_url: null });
    expect(files.savePrivateBase64File).not.toHaveBeenCalled();

    await expect(
      service.addIdentification(
        companyId,
        employee.id,
        { ...payload, file },
        actor,
      ),
    ).resolves.toMatchObject({ has_pdf_copy: true, document_url: null });
    expect(files.savePrivateBase64File).toHaveBeenCalledWith(file, {
      directorySegments: [
        'documents',
        'employee-identifications',
        'company-7',
        'employee-42',
      ],
      fileNamePrefix: 'id-copy',
      allowedMimeTypes: ['application/pdf'],
      maxFileSizeBytes: 10 * 1024 * 1024,
      validateFileSignature: true,
    });
  });

  it('keeps the attached copy and verification when editing without a replacement', async () => {
    const { service, repository, files } = fixture();
    await expect(
      service.updateIdentification(
        companyId,
        employee.id,
        id.id,
        { is_primary: true },
        actor,
      ),
    ).resolves.toMatchObject({ has_pdf_copy: true, is_verified: true });
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ document_url: previousCopy }),
    );
    expect(files.removeManagedFile).not.toHaveBeenCalled();
  });

  it('replaces the PDF and requires the TIN to be verified again', async () => {
    const { service, repository, files } = fixture();
    await expect(
      service.updateIdentification(
        companyId,
        employee.id,
        id.id,
        { file },
        actor,
      ),
    ).resolves.toMatchObject({ has_pdf_copy: true, is_verified: false });
    expect(repository.save).toHaveBeenCalledWith(
      expect.objectContaining({ document_url: replacementCopy }),
    );
    expect(files.removeManagedFile).toHaveBeenCalledWith(previousCopy);
  });

  it('cleans up a new copy when the record update fails', async () => {
    const { service, repository, files } = fixture();
    repository.save.mockRejectedValueOnce(new Error('Write failed'));
    await expect(
      service.updateIdentification(
        companyId,
        employee.id,
        id.id,
        { file },
        actor,
      ),
    ).rejects.toThrow('Write failed');
    expect(files.removeManagedFile).toHaveBeenCalledTimes(1);
    expect(files.removeManagedFile).toHaveBeenCalledWith(replacementCopy);
  });

  it('downloads the scoped copy and rejects a path belonging to another employee', async () => {
    const { service, repository, files } = fixture();
    await expect(
      service.downloadIdentificationCopy(
        companyId,
        employee.id,
        id.id,
        actor,
        {},
      ),
    ).resolves.toEqual({
      buffer,
      fileName: 'identification-5.pdf',
      mimeType: 'application/pdf',
    });
    expect(repository.findOneBy).toHaveBeenCalledWith({
      id: id.id,
      employee_id: employee.id,
    });

    repository.findOneBy.mockResolvedValueOnce({
      ...id,
      document_url: previousCopy.replace('employee-42', 'employee-43'),
    });
    await expect(
      service.downloadIdentificationCopy(
        companyId,
        employee.id,
        id.id,
        actor,
        {},
      ),
    ).rejects.toThrow('Identification PDF not found.');
    expect(files.readManagedFile).toHaveBeenCalledTimes(1);
  });

  it('keeps a copy private when the file permission does not reach the employee', async () => {
    const { service, files } = fixture(false);
    await expect(
      service.downloadIdentificationCopy(
        companyId,
        employee.id,
        id.id,
        actor,
        {},
      ),
    ).rejects.toThrow(
      'Permission to download identification copies is required for this employee.',
    );
    expect(files.readManagedFile).not.toHaveBeenCalled();
  });
});
