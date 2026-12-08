import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { PDFDocument as PdfLibDocument } from 'pdf-lib';
import { HR_DOC_A4_MARGINS } from '../../../common/pdf/hr-document-kit';
import { inflateSync } from 'zlib';
import {
  ContractDocumentService,
  ContractPdfInput,
  pairParticulars,
} from './contract-document.service';

function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const parts: string[] = [];
  const streamRe = /stream\r?\n([\s\S]*?)\nendstream/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(raw))) {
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

const clause = (i: number) => ({
  id: `c${i}`,
  heading: `Clause heading ${i}`,
  body: [
    `The Employee shall perform the duties of the position under the Employment and Labour Relations Act, 2004 ("the Employer" may vary duties reasonably). Clause ${i} applies.`,
    'Further obligations apply as follows:',
    'a) the first obligation of a reasonable length for wrapping;',
    '(b) the second obligation.',
  ].join('\n'),
});

const input: ContractPdfInput = {
  title: 'Contract of Employment',
  referenceNo: 'EC-2026-0042',
  version: 2,
  contractTypeLabel: 'Fixed term',
  logo: null,
  tagline: 'Protecting what matters',
  startDate: '2026-12-01',
  endDate: '2027-11-30',
  particulars: [
    ['Position', 'Senior Underwriter'],
    ['Department', 'Underwriting'],
    ['Grade', 'G7'],
    ['Place of work', 'Head Office, Dar es Salaam'],
    ['Contract type', 'Fixed term'],
    ['Start date', '1 December 2026'],
    [
      'Remuneration',
      'TZS 1,400,000.00 (Tanzanian Shillings One Million Four Hundred Thousand Only), payable monthly',
    ],
    ['Hours of work', '40 hours per week'],
  ],
  sections: Array.from({ length: 12 }, (_, i) => clause(i + 1)),
  context: {
    values: { issue_date: '2026-11-28' },
    companyName: 'Alliance Insurance Corporation Limited',
    legal: {
      legal_name: null,
      address: 'Plot 12, Ohio Street, Dar es Salaam',
      registration_number: '12345',
      tin: '100-200-300',
      phone: '+255 22 000 0000',
      email: 'hr@example.co.tz',
    },
    employeeName: 'NEEMA JOSEPH MOLLEL',
    employeeNo: 'AIC-0042',
    signatoryName: 'Asha Mohamed',
    signatoryTitle: 'Head of Human Resources',
  } as never,
  draft: false,
};

describe('ContractDocumentService on the HR document kit', () => {
  const service = new ContractDocumentService();

  it('pairs short particulars and gives long values a full row', () => {
    const rows = pairParticulars(input.particulars);
    expect(rows[0].map((c) => c.label)).toEqual(['Position', 'Department']);
    expect(rows.find((r) => r[0].label === 'Remuneration')?.length).toBe(1);
  });

  it('renders, stamps both parties and appends the certificate', async () => {
    const { buffer, layout } = await service.renderContract(input);
    const text = pdfText(buffer);
    for (const expected of [
      'ALLIANCE INSURANCE CORPORATION LIMITED',
      'CONTRACT OF EMPLOYMENT',
      'EC-2026-0042',
      'Registration No. 12345',
      'PARTICULARS OF EMPLOYMENT',
      'EXECUTION',
      'Initials:',
      'Confidential',
    ])
      expect(text).toContain(expected);

    const pages = (await PdfLibDocument.load(buffer)).getPageCount();
    expect(layout.employer.page).toBe(pages - 1);
    expect(layout.employer.height).toBe(110);
    // Boxes stay inside the content area of their page.
    expect(layout.employer.y + layout.employer.height).toBeLessThan(
      841.89 - (HR_DOC_A4_MARGINS.bottom + 26),
    );

    const signedAt = new Date('2026-12-01T08:15:00Z');
    let signed = await service.stampSignature(buffer, layout, {
      party: 'COMPANY',
      kind: 'TYPED',
      text: 'Asha Mohamed',
      name: 'Asha Mohamed',
      title: 'Head of Human Resources',
      signedAt,
    });
    signed = await service.stampSignature(signed, layout, {
      party: 'EMPLOYEE',
      kind: 'TYPED',
      text: 'Neema J. Mollel',
      name: 'Neema Joseph Mollel',
      title: null,
      signedAt,
    });
    const final = await service.appendCertificate(signed, {
      referenceNo: input.referenceNo,
      version: input.version,
      title: input.title,
      companyName: 'Alliance Insurance Corporation Limited',
      employeeName: 'NEEMA JOSEPH MOLLEL',
      baseSha256: 'a'.repeat(64),
      entries: [
        {
          party: 'COMPANY',
          name: 'Asha Mohamed',
          title: 'Head of Human Resources',
          method: 'TYPED_SIGNATURE',
          verification: 'ACCOUNT_LOGIN',
          signedAt,
          ip: '192.168.1.10',
          documentSha256: 'b'.repeat(64),
        },
        {
          party: 'EMPLOYEE',
          name: 'Neema Joseph Mollel',
          title: null,
          method: 'TYPED_SIGNATURE',
          verification: 'EMAIL_OTP',
          signedAt,
          ip: null,
          documentSha256: 'c'.repeat(64),
        },
      ],
    });
    expect((await PdfLibDocument.load(final)).getPageCount()).toBe(pages + 1);
    const standalone = await service.renderCertificate({
      referenceNo: input.referenceNo,
      version: 1,
      title: input.title,
      companyName: 'Alliance Insurance Corporation Limited',
      employeeName: 'Neema Joseph Mollel',
      baseSha256: null,
      entries: [],
    });
    expect(pdfText(standalone)).toContain('SIGNATURE CERTIFICATE');

    const dir = process.env.CONTRACT_SAMPLES_DIR;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'contract-signed.pdf'), final);
      writeFileSync(
        join(dir, 'contract-draft.pdf'),
        (await service.renderContract({ ...input, draft: true })).buffer,
      );
    }
  });
});
