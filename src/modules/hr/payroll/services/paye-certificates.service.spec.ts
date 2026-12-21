import { ConflictException, ForbiddenException } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import type { FilingSource } from '../../../analytics/services/statutory-filing-report';
import {
  StatutoryCalculationBaseEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import { PayeCertificatesService } from './paye-certificates.service';

const year = 2024;
const employee = {
  id: 3,
  company_id: 7,
  employee_no: 'E003',
  company_user_id: 30,
};
const actor = (companyMembershipId: number) =>
  ({
    companyId: employee.company_id,
    companyMembershipId,
    permissions: ['payroll:arrears-prepare', 'payroll:arrears-approve'],
    grants: [
      {
        permissions: ['payroll:arrears-prepare', 'payroll:arrears-approve'],
        scopes: ['company'],
      },
    ],
  }) as AuthenticatedUser;

const payments: FilingSource = {
  run_id: 4,
  period_id: 1,
  employee_id: employee.id,
  employee_number: employee.employee_no,
  scheduled_payment_date: '2024-01-31',
  currency: 'TZS',
  payable: '750.00',
  basic_pay: '800.00',
  gross_pay: '1000.00',
  non_cash_benefits: '20.00',
  statutory: [
    {
      scheme_type: StatutorySchemeTypeEnum.INCOME_TAX,
      scheme_code: 'PAYE',
      scheme_name: 'PAYE',
      version_id: 2,
      version_number: 1,
      calculation_base: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
      base_amount: '950.00',
      employee_amount: '250.00',
      employer_amount: '0.00',
      employee_component_code: null,
      employer_component_code: null,
      deduct_before_paye: false,
      generates_liability: true,
    },
  ],
  payments: [{ id: 14, date: '2024-01-31', amount: '750.00' }],
  review_id: null,
  allocations: null,
  settlement_ids: null,
  corrections: { PAYE: { id: 12, employee: '251.00', employer: '0.00' } },
};

function fixture() {
  const query = jest
    .fn()
    .mockImplementation(async (sql: string) =>
      sql.includes('candidate_runs') ? [payments] : [],
    );
  const manager = {
    query,
    getRepository: () => ({ findOneBy: jest.fn().mockResolvedValue(employee) }),
  };
  const audit = { log: jest.fn() };
  const service = new PayeCertificatesService(
    {
      manager,
      transaction: (operation: (arg: typeof manager) => unknown) =>
        operation(manager),
    } as never,
    {
      ensureActorCompanyId: ({ companyId }: AuthenticatedUser) => companyId,
      ensureActorMembershipId: ({ companyMembershipId }: AuthenticatedUser) =>
        companyMembershipId,
      assertCanAccessEmployee: jest.fn(),
    } as never,
    audit as never,
  );
  return { service, query, audit };
}

describe('PAYE certificate evidence', () => {
  it('adds eligible opening amounts to verified withholding evidence', async () => {
    const { service, query } = fixture();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('candidate_runs')) return [payments];
      if (sql.includes('WITH flags'))
        return [
          {
            openingEntries: 1,
            partialOpening: false,
            gross: '500.00',
            paye: '49.00',
            non_cash_benefits: '10.00',
          },
        ];
      return [{ enabled: true }];
    });
    const preview = await service.preview(actor(21), employee.id, { year });
    expect(preview).toMatchObject({
      gross_payments: '1500.00',
      non_cash_benefits: '30.00',
      paye_withheld: '300.00',
    });
  });

  it('uses the reconciled withholding and rejects changed payment evidence on upload', async () => {
    const { service, query, audit } = fixture();
    const preview = await service.preview(actor(21), employee.id, { year });
    expect(preview).toMatchObject({
      through: '2024-12-31',
      currency: 'TZS',
      gross_payments: '1000.00',
      non_cash_benefits: '20.00',
      paye_withheld: '251.00',
    });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('candidate_runs'),
      expect.arrayContaining([employee.id]),
    );
    const pdf = await PDFDocument.create();
    pdf.addPage();
    await expect(
      service.prepare(actor(21), employee.id, {
        year,
        reference: 'CERT-001',
        authority_reference: 'Test form',
        pdf_base64: await pdf.saveAsBase64(),
        evidence_hash: '0'.repeat(64),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('requires an independent reviewer and a current source hash for issuance', async () => {
    const { service, query } = fixture();
    const preview = await service.preview(actor(21), employee.id, { year });
    const draft = {
      id: 1,
      tax_year: year,
      through: preview.through,
      source_hash: preview.evidence_hash,
      prepared_by: 21,
    };
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE')) return [draft];
      if (sql.includes('candidate_runs')) return [payments];
      if (sql.includes('WITH changed'))
        return [{ id: draft.id, issued_by: 22 }];
      return [];
    });
    await expect(
      service.decide(actor(21), employee.id, draft.id, { action: 'ISSUE' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.decide(actor(22), employee.id, draft.id, { action: 'ISSUE' }),
    ).resolves.toEqual({
      id: draft.id,
      issued_by: 22,
    });
    draft.source_hash = '0'.repeat(64);
    await expect(
      service.decide(actor(22), employee.id, draft.id, { action: 'ISSUE' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
