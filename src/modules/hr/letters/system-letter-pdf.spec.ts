import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { inflateSync } from 'zlib';
import { EmployeeMovementLetterService } from '../employee-movements/services/employee-movement-letter.service';
import { EmployeeMovementFieldEnum } from '../employee-movements/enums/employee-movement-field.enum';
import { EmployeeMovementLetterTypeEnum } from '../employee-movements/enums/employee-movement-letter-type.enum';
import { OffboardingLetterService } from '../offboarding/services/offboarding-letter.service';
import { OffboardingLetterTypeEnum } from '../offboarding/enums/offboarding-letter-type.enum';
import { renderSystemLetterPdf } from './system-letter-pdf';

function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const parts: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    for (const t of content.matchAll(/\[([^\]]*)\]\s*TJ/g))
      parts.push(
        (t[1].match(/<([0-9a-fA-F]*)>/g) ?? [])
          .map((h) => Buffer.from(h.slice(1, -1), 'hex').toString('latin1'))
          .join(''),
      );
  }
  return parts.join('\n');
}

jest.setTimeout(60000);

const company = {
  name: 'Alliance Insurance Corporation Limited',
  metadata: {
    address: 'Plot 12, Ohio Street, Dar es Salaam',
    phone: '+255 22 000 0000',
    email: 'hr@example.co.tz',
  },
};
const samples: Record<string, Buffer> = {};

describe('System letters on the shared letter layout', () => {
  it('prints the issuing company’s legal name, registered address and registration number', async () => {
    const pdf = await renderSystemLetterPdf({
      company: {
        name: 'East office',
        metadata: {
          legal: {
            legal_name: 'East Services Limited',
            address: '14 East Road',
            registration_number: 'E-110',
          },
        },
      },
      referenceNo: 'EAST-1',
      letterTypeLabel: 'Test',
      recipient: { name: 'Amina' },
      subject: 'Issuer check',
      body: 'Body text.',
    });
    const text = pdfText(pdf);
    expect(text).toContain('EAST SERVICES LIMITED');
    expect(text).toContain('14 East Road');
    expect(text).toContain('Registration No. E-110');
  });
  it('prints as final: no draft marks, standard footer', async () => {
    const pdf = await renderSystemLetterPdf({
      company,
      referenceNo: 'REF-1',
      letterTypeLabel: 'Test',
      recipient: { name: 'Neema Mollel', employeeNo: 'AIC-0042' },
      subject: 'Test letter',
      body: 'Body text.',
    });
    const text = pdfText(pdf);
    expect(text).toContain('REF-1');
    expect(text).not.toContain('Draft');
    expect(text).toContain('Authorised Signatory');
    expect(text).toContain('Letter reference: REF-1');
  });

  it('builds a movement letter with named changes and no salary', async () => {
    const names: Record<string, Array<{ id: number; name: string }>> = {
      Department: [
        { id: 1, name: 'Finance' },
        { id: 2, name: 'Underwriting' },
      ],
      Position: [{ id: 9, name: 'Senior Underwriter' }],
    };
    const manager = {
      getRepository: (entity: { name: string }) => ({
        find: () => Promise.resolve(names[entity.name] ?? []),
        findOne: () => Promise.resolve(movement),
        create: (v: unknown) => v,
        save: (v: unknown) => Promise.resolve(v),
      }),
    };
    const movement = {
      id: 5,
      companyId: 1,
      movementNo: 'MOV-2026-0005',
      movementType: 'TRANSFER',
      title: 'Head office restructuring',
      reason: 'Business need in the underwriting team.',
      effectiveDate: '2026-12-15',
      employeeAcknowledgementRequired: true,
      employee: {
        first_name: 'Neema',
        last_name: 'Mollel',
        employee_no: 'AIC-0042',
        company,
      },
      changes: [
        {
          field: EmployeeMovementFieldEnum.DEPARTMENT,
          oldReferenceId: 1,
          newReferenceId: 2,
        },
        {
          field: EmployeeMovementFieldEnum.POSITION,
          oldReferenceId: null,
          newReferenceId: 9,
        },
        {
          field: EmployeeMovementFieldEnum.EMPLOYMENT_TYPE,
          oldValue: { value: 'CONTRACT' },
          newValue: { value: 'PERMANENT' },
        },
        {
          field: EmployeeMovementFieldEnum.BASE_SALARY,
          oldValue: { amount: '1000000' },
          newValue: { amount: '1400000' },
        },
      ],
    };
    let saved: Buffer | null = null;
    const service = new EmployeeMovementLetterService(
      {
        findOne: () => Promise.resolve(movement),
        manager,
      } as never,
      {
        create: (v: unknown) => v,
        save: (v: unknown) => Promise.resolve(v),
      } as never,
      {
        savePrivateBufferFile: ({ buffer }: { buffer: Buffer }) => {
          saved = buffer;
          return Promise.resolve({ fileSize: buffer.length });
        },
        readManagedFile: () => Promise.resolve(null),
      } as never,
    );
    await service.generateAndStore(
      1,
      5,
      EmployeeMovementLetterTypeEnum.TRANSFER,
      manager as never,
    );
    const text = pdfText(saved!);
    for (const expected of [
      'MOV-2026-0005',
      'RE: NOTICE OF TRANSFER',
      'Dear Neema,',
      'from Finance to Underwriting',
      'Senior Underwriter',
      'from Contract to Permanent',
      '15 December 2026',
      'Employee acknowledgement',
    ])
      expect(text).toContain(expected);
    expect(text).not.toContain('1400000');
    expect(text).not.toContain('Basic salary');
    samples['movement-transfer.pdf'] = saved!;
  });

  it('builds relieving and service letters', async () => {
    const service = new OffboardingLetterService(
      {} as never,
      {} as never,
      { readManagedFile: () => Promise.resolve(null) } as never,
    );
    const render = (letterType: OffboardingLetterTypeEnum) =>
      (
        service as unknown as {
          renderPdf: (input: unknown) => Promise<Buffer>;
        }
      ).renderPdf({
        company,
        companyName: company.name,
        letterType,
        referenceNo: 'OFB-2026-0012',
        firstName: 'Neema',
        employeeName: 'Neema Mollel',
        employeeNumber: 'AIC-0042',
        position: 'Senior Underwriter',
        department: 'Underwriting',
        hireDate: '2021-03-01',
        lastWorkingDate: '2026-12-31',
      });
    const relieving = await render(OffboardingLetterTypeEnum.RELIEVING);
    const certificate = await render(OffboardingLetterTypeEnum.SERVICE);
    expect(pdfText(relieving)).toContain('RE: RELIEVING LETTER');
    const certText = pdfText(certificate);
    expect(certText).toContain('To whom it may concern,');
    expect(certText).toContain('1 March 2021');
    expect(certText).toContain('Yours faithfully,');
    samples['offboarding-relieving.pdf'] = relieving;
    samples['offboarding-service.pdf'] = certificate;
  });

  afterAll(() => {
    const dir = process.env.LETTER_SAMPLES_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    for (const [name, pdf] of Object.entries(samples))
      writeFileSync(join(dir, name), pdf);
  });
});
