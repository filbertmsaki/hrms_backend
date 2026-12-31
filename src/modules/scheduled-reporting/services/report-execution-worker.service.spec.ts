import { ReportExecutionWorkerService } from './report-execution-worker.service';

const mockSendMail = jest.fn().mockResolvedValue({
  accepted: ['hr@example.test'],
  messageId: 'message-1',
});
jest.mock('nodemailer', () => ({
  __esModule: true,
  default: { createTransport: () => ({ sendMail: mockSendMail }) },
}));

describe('ReportExecutionWorkerService email delivery', () => {
  const smtp = {
    id: 8,
    host: 'smtp.example.test',
    port: 587,
    username: null,
    encryptedPassword: null,
    senderEmail: 'reports@example.test',
  };

  const run = async (
    smtpConfigurationId: number | null,
    found: unknown,
    requireMember = jest.fn().mockResolvedValue(undefined),
  ) => {
    const execution = { id: 5, companyId: 4, status: 'PENDING', retryCount: 0 };
    const store = () => ({
      create: jest.fn((value: unknown) => value),
      save: jest.fn((value: unknown) => Promise.resolve(value)),
    });
    const smtpRepository = { findOne: jest.fn().mockResolvedValue(found) };
    const savePrivateBufferFile = jest
      .fn()
      .mockResolvedValue({ publicPath: 'report' });
    const service = new ReportExecutionWorkerService(
      {
        ...store(),
        find: jest.fn().mockResolvedValue([execution]),
        findOne: jest.fn().mockResolvedValue(execution),
      } as never,
      {
        findOne: jest
          .fn()
          .mockResolvedValue({ id: 10, smtpConfigurationId, isActive: true }),
      } as never,
      smtpRepository as never,
      {
        find: jest
          .fn()
          .mockResolvedValue([{ emailAddress: 'hr@example.test' }]),
      } as never,
      store() as never,
      store() as never,
      {
        runWithLock: (_key: string, work: () => Promise<void>) => work(),
      } as never,
      {
        requireRunner: () => ({
          generate: () =>
            Promise.resolve({
              buffer: Buffer.from('report'),
              filename: 'report.csv',
              mimeType: 'text/csv',
              recordCount: 1,
            }),
        }),
      } as never,
      {
        savePrivateBufferFile,
      } as never,
      {
        requireDefinition: () =>
          Promise.resolve({ reportCode: 'MORNING_ATTENDANCE' }),
        requireMember,
        eligibleRecipientAddresses: () =>
          Promise.resolve(new Set(['hr@example.test'])),
      } as never,
    );
    await service.dispatch();
    return { execution, smtpRepository, savePrivateBufferFile };
  };

  beforeEach(() => {
    process.env.MAIL_OVERRIDE_ENABLED = 'false';
    mockSendMail.mockClear();
  });

  it("uses the company's default configuration when the template has none", async () => {
    const { execution, smtpRepository } = await run(null, smtp);

    expect(smtpRepository.findOne).toHaveBeenCalledWith({
      where: { companyId: 4, isActive: true },
      order: { isDefault: 'DESC', id: 'ASC' },
    });
    expect(mockSendMail).toHaveBeenCalledTimes(1);
    expect(execution).toMatchObject({ status: 'SENT', smtpConfigurationId: 8 });
  });

  it('keeps the configuration chosen on the template', async () => {
    const { smtpRepository } = await run(8, smtp);

    expect(smtpRepository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 8, companyId: 4, isActive: true },
      }),
    );
  });

  it('fails clearly when the company has no email configuration', async () => {
    const { execution } = await run(null, null);

    expect(mockSendMail).not.toHaveBeenCalled();
    expect(execution).toMatchObject({
      status: 'FAILED',
      errorMessage: expect.stringContaining(
        'require an active SMTP configuration',
      ) as string,
    });
  });

  it('discards generated content when the report owner loses access during generation', async () => {
    const requireMember = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('The report owner is no longer active'));
    const { execution, savePrivateBufferFile } = await run(
      null,
      smtp,
      requireMember,
    );
    expect(requireMember).toHaveBeenCalledTimes(2);
    expect(savePrivateBufferFile).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(execution).toMatchObject({ status: 'FAILED' });
  });
});
