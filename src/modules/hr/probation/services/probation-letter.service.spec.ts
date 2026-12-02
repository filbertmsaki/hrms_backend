import { ProbationLetterService } from './probation-letter.service';
import { ProbationLetterTypeEnum } from '../enums/probation-letter-type.enum';
import { LetterTypeEnum } from '../../letters/letter-catalogue';

describe('ProbationLetterService delegation', () => {
  it('preserves the legacy letterhead when templates are saved and listed', async () => {
    const template = {
      id: 4,
      company_id: 1,
      letter_type: LetterTypeEnum.CONFIRMATION,
      name: 'Confirmation',
      body: 'Confirmed',
      signatory_name: 'Asha',
      signatory_title: 'HR',
      updated_by_company_user_id: 2,
      updated_at: new Date(),
    };
    const templates = {
      ensureDefaults: jest.fn(),
      defaultFor: jest.fn().mockResolvedValue(template),
      update: jest.fn(),
      find: jest.fn().mockResolvedValue(template),
    };
    const legacy = {
      upsert: jest.fn(),
      find: jest.fn().mockResolvedValue([
        {
          letterType: ProbationLetterTypeEnum.CONFIRMATION,
          letterhead: 'People team',
        },
      ]),
    };
    const service = new ProbationLetterService(
      {} as never,
      {} as never,
      {} as never,
      templates as never,
      legacy as never,
    );
    const actor = { companyId: 1, companyMembershipId: 2 } as never;
    await service.upsertTemplate(actor, {
      letter_type: ProbationLetterTypeEnum.CONFIRMATION,
      letterhead: 'People team',
      body: 'Confirmed',
      signatory_name: 'Asha',
      signatory_title: 'HR',
    });
    expect(legacy.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ letterhead: 'People team' }),
      ['companyId', 'letterType'],
    );
    expect(
      (await service.listTemplates(actor)).find(
        (row) => row.letterType === ProbationLetterTypeEnum.CONFIRMATION,
      ),
    ).toMatchObject({ letterhead: 'People team' });
  });
  it('issues a confirmation through the letters module and returns its document', async () => {
    const document = { id: 42 };
    const letters = {
      issueSystemLetter: jest.fn().mockResolvedValue(document),
    };
    const cases = {
      findOne: jest.fn().mockResolvedValue({
        employeeId: 7,
        originalStartDate: '2026-01-01',
        currentDueDate: '2026-06-30',
        confirmationDate: '2026-07-01',
        employee: {
          employee_no: 'EMP-7',
          first_name: 'Asha',
          last_name: 'Mwinyi',
        },
      }),
    };
    const service = new ProbationLetterService(
      cases as never,
      {} as never,
      letters as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.generateAndStore(1, 3, ProbationLetterTypeEnum.CONFIRMATION),
    ).resolves.toBe(document);
    expect(letters.issueSystemLetter).toHaveBeenCalledWith(
      1,
      7,
      LetterTypeEnum.CONFIRMATION,
      { effective_date: '2026-07-01' },
      null,
      expect.objectContaining({
        document: expect.objectContaining({ entityId: 3 }),
        valueOverrides: expect.objectContaining({
          confirmation_date: '1 July 2026',
        }),
      }),
    );
  });
});
