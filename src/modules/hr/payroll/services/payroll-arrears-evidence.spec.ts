import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { Document } from '../../documents/entities/document.entity';
import { DocumentModuleEnum } from '../../documents/enums/document-module.enum';
import { EmployeeDeductionsService } from './employee-deductions.service';
import { PayrollArrearsService } from './payroll-arrears.service';

jest.mock('./payroll-change-window', () => ({
  ...jest.requireActual<object>('./payroll-change-window'),
  lockPayrollLifecycle: jest.fn(),
}));

const actor = (member: number, ...permissions: string[]) =>
  ({
    companyId: 1,
    companyMembershipId: member,
    permissions,
  }) as unknown as AuthenticatedUser;

const preparer = actor(10, 'payroll:arrears-prepare', 'payroll:arrears-read');
const reviewer = actor(20, 'payroll:arrears-approve', 'payroll:arrears-read');

function setup({ status = 'SUBMITTED', uploader = 10, evidenceId = 5 } = {}) {
  const document = {
    id: 5,
    title: 'Timesheet',
    original_file_name: 'timesheet.pdf',
    mime_type: 'application/pdf',
    is_verified: false,
    uploaded_by_company_user_id: uploader,
  } as Document;
  const row = {
    employee_id: 7,
    evidence_id: evidenceId || null,
    prepared_by: 10,
    status,
  };
  const documentRepository = {
    findOneBy: jest.fn().mockResolvedValue(document),
    save: jest.fn((value: Document) => Promise.resolve(value)),
  };
  const manager = {
    query: jest.fn().mockResolvedValue([row]),
    getRepository: (entity: unknown) =>
      entity === Document
        ? documentRepository
        : {
            findOneBy: jest
              .fn()
              .mockResolvedValue({ id: 7, company_id: 1, company_user_id: 70 }),
          },
  };
  const db = {
    manager,
    getRepository: manager.getRepository,
    transaction: (run: (value: typeof manager) => unknown) => run(manager),
  };
  const access = {
    ensureActorCompanyId: () => 1,
    ensureActorMembershipId: (user: AuthenticatedUser) =>
      user.companyMembershipId,
    assertCanAccessEmployee: jest.fn(),
  };
  const audit = { log: jest.fn() };
  const documents = {
    upload: jest.fn().mockResolvedValue(document),
    readFile: jest.fn().mockResolvedValue(Buffer.from('file')),
  };
  const deductions = new EmployeeDeductionsService(
    db as never,
    access as never,
    audit as never,
    {} as never,
    documents as never,
  );
  const service = new PayrollArrearsService(
    db as never,
    access as never,
    audit as never,
    {} as never,
    deductions,
    documents as never,
    { resolve: jest.fn() } as never,
  );
  return {
    service,
    deductions,
    document,
    documentRepository,
    documents,
    audit,
  };
}

describe('Payroll arrears evidence', () => {
  it('uploads evidence as an unverified payroll document on the employee', async () => {
    const { service, documents } = setup();
    const saved = await service.uploadEvidence(preparer, {
      employee_id: 7,
      title: ' Timesheet ',
      file: {} as never,
    });
    expect(saved).toMatchObject({ id: 5, is_verified: false });
    expect(documents.upload).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: 7,
        module: DocumentModuleEnum.PAYROLL,
        title: 'Timesheet',
        uploadedByCompanyUserId: 10,
      }),
    );
  });

  it('does not let an employee upload evidence for their own arrears', async () => {
    const { service, documents } = setup();
    await expect(
      service.uploadEvidence(actor(70, 'payroll:arrears-prepare'), {
        employee_id: 7,
        title: 'Timesheet',
        file: {} as never,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(documents.upload).not.toHaveBeenCalled();
  });

  it('lets an independent reviewer verify submitted evidence and records it', async () => {
    const { service, documentRepository, audit } = setup();
    await expect(service.verifyEvidence(reviewer, 3)).resolves.toMatchObject({
      is_verified: true,
    });
    expect(documentRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ verified_by_company_user_id: 20 }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'payroll.arrears.evidence_verified' }),
      expect.anything(),
    );
  });

  it.each([
    ['the preparer', { uploader: 99 }, 10, 403],
    ['the uploader', { uploader: 20 }, 20, 403],
    ['a reviewer before submission', { status: 'DRAFT' }, 20, 409],
    ['a reviewer when no evidence is attached', { evidenceId: 0 }, 20, 404],
  ])('blocks verification by %s', async (_label, state, member, code) => {
    const { service, documentRepository } = setup(state);
    await expect(
      service.verifyEvidence(actor(member, 'payroll:arrears-approve'), 3),
    ).rejects.toMatchObject({ status: code });
    expect(documentRepository.save).not.toHaveBeenCalled();
  });

  it('offers only payroll files and verified files for selection', () => {
    const { deductions } = setup();
    const filter = deductions.usableDocument(1, 7);
    expect(filter).toHaveLength(2);
    expect(filter[0]).toMatchObject({ module: DocumentModuleEnum.PAYROLL });
    expect(filter[1]).toMatchObject({ is_verified: true });
  });

  it('downloads the evidence under its original name', async () => {
    const { service } = setup();
    await expect(service.downloadEvidence(reviewer, 3)).resolves.toMatchObject({
      fileName: 'timesheet.pdf',
      mimeType: 'application/pdf',
    });
  });
});
