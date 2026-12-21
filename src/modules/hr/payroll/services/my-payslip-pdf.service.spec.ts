import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { inflateSync } from 'zlib';
import {
  MyPayslipPdfService,
  PayslipPdfContext,
  payslipAmount,
  payslipPeriodLabel,
} from './my-payslip-pdf.service';
import type { FinancePayslip } from './published-payslip.service';
import {
  defaultPayslipPolicy,
  payslipAdjustments,
} from './payslip-issuance.types';

function extractPdfText(pdf: Buffer): { pages: number; text: string } {
  const raw = pdf.toString('latin1');
  const pages = (raw.match(/\/Type \/Page\b/g) ?? []).length;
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
    const tj = /\[([^\]]*)\]\s*TJ/g;
    let t: RegExpExecArray | null;
    while ((t = tj.exec(content))) {
      const hex = t[1].match(/<([0-9a-fA-F]*)>/g) ?? [];
      parts.push(
        hex
          .map((h) => Buffer.from(h.slice(1, -1), 'hex').toString('latin1'))
          .join(''),
      );
    }
  }
  return { pages, text: parts.join('\n') };
}

jest.setTimeout(60000);

const context: PayslipPdfContext = {
  branding: {
    companyName: 'Alliance Insurance Corporation Limited',
    address: 'Plot 12, Ohio Street, Dar es Salaam',
    phone: '+255 22 000 0000',
    email: 'hr@example.co.tz',
    website: 'www.example.co.tz',
  },
  logo: null,
  timezone: 'Africa/Dar_es_Salaam',
  employee: {
    name: 'Neema Joseph Mollel',
    employeeNo: 'AIC-0042',
    position: 'Senior Underwriter',
    department: 'Underwriting',
    branch: 'Head Office',
    hireDate: '2026-11-10',
    taxId: '123-456-789',
    pension: 'NSSF · 10293847',
    paymentMethod: 'Bank transfer',
    bankAccount: 'CRDB Bank · **** 4321',
  },
  generatedAt: new Date('2026-12-08T09:30:00Z'),
};

const payslip: FinancePayslip = {
  id: 7,
  reference: 'PAY-2026-11-0042',
  period: '2026-11',
  currency: 'TZS',
  basicSalary: '1400000.00',
  grossSalary: '1750000.00',
  netSalary: '1302450.00',
  totalDeductions: '447550.00',
  employerContributions: '297500.00',
  lines: [
    {
      category: 'BASIC',
      code: 'BASIC',
      label: 'Basic salary',
      amount: '1400000.00',
    },
    {
      category: 'ALLOWANCE',
      code: 'HOUSE',
      label: 'Housing allowance',
      amount: '250000.00',
    },
    {
      category: 'ALLOWANCE',
      code: 'TRANSPORT',
      label: 'Transport allowance',
      amount: '100000.00',
    },
    { category: 'PAYE', code: 'PAYE', label: 'PAYE', amount: '262550.00' },
    {
      category: 'PENSION',
      code: 'NSSF',
      label: 'NSSF employee (10%)',
      amount: '175000.00',
    },
    {
      category: 'LOAN',
      code: 'LOAN',
      label: 'Staff loan repayment',
      amount: '10000.00',
    },
    {
      category: 'EMPLOYER_CONTRIBUTION',
      code: 'NSSF_ER',
      label: 'NSSF employer (10%)',
      amount: '175000.00',
    },
    {
      category: 'EMPLOYER_CONTRIBUTION',
      code: 'SDL',
      label: 'Skills development levy',
      amount: '70000.00',
    },
    {
      category: 'EMPLOYER_CONTRIBUTION',
      code: 'WCF',
      label: 'Workers compensation fund',
      amount: '52500.00',
    },
    {
      category: 'NON_CASH_BENEFIT',
      code: 'CAR',
      label: 'Company car',
      amount: '80000.00',
    },
  ],
  paymentStatus: 'PAID',
  paymentDate: '2026-11-25',
  publishedAt: '2026-11-24T10:00:00.000Z',
};

describe('MyPayslipPdfService', () => {
  const service = new MyPayslipPdfService({} as never);

  it('formats amounts and periods without floating point', () => {
    expect(payslipAmount('1234567.5')).toBe('1,234,567.50');
    expect(payslipAmount('-1000')).toBe('-1,000.00');
    expect(payslipAmount('999.00')).toBe('999.00');
    expect(payslipPeriodLabel('2026-11')).toBe('November 2026');
  });

  it('keeps submonthly dates and YTD in a compact statement while omitting the bank details', async () => {
    for (const end of ['2026-11-07', '2026-11-14']) {
      const pdf = await service.render(
        {
          ...payslip,
          statementStart: '2026-11-01',
          statementEnd: end,
          issuanceRevision: 2,
          template: {
            ...defaultPayslipPolicy,
            title: 'Finance statement',
            layout: 'COMPACT',
            showPaymentDetails: false,
          },
          ytd: [
            {
              basis: 'CALENDAR',
              from: '2026-01-01',
              through: end,
              statements: 20,
              gross: '8500000.00',
              taxable: null,
              paye: '1200000.00',
              employeeContributions: '850000.00',
              net: '6450000.00',
            },
          ],
        },
        context,
      );
      const { text } = extractPdfText(pdf);
      expect(text).toMatch(/Finance statement/i);
      expect(text).toContain(`${Number(end.slice(-2))} Nov 2026`);
      expect(text).toMatch(/Calendar year to date/i);
      expect(text).toContain('6,450,000.00');
      expect(text).not.toContain('4321');
    }
  });

  it('aggregates hidden payroll adjustment amounts without exposing the original labels', () => {
    const entries = payslipAdjustments({
      lines: [
        {
          category: 'ARREARS',
          code: 'HOUSE',
          label: 'Private allowance',
          amount: '50.00',
          hiddenOnPayslip: true,
        },
      ],
      arrears: [20, 30].map((value, index) => ({
        arrearsId: index + 1,
        policyId: 1,
        sourcePeriodId: 2,
        sourcePeriod: '2026-10',
        sourceModule: 'PAYROLL',
        reference: 'Fixture',
        componentCode: 'HOUSE',
        componentName: 'Private allowance',
        amount: `${value}.00`,
        outstandingAfter: '5.00',
      })),
    });
    expect(entries).toEqual([
      {
        kind: 'Arrears',
        label: 'Other arrears adjustments',
        amount: '50.00',
        remaining: '10.00',
      },
    ]);
  });

  it('renders the standard A4 payslip on one page', async () => {
    const pdf = await service.render(payslip, context);
    const { pages, text } = extractPdfText(pdf);
    expect(pages).toBe(1);
    for (const expected of [
      'PAYSLIP',
      'PAY-2026-11-0042',
      'November 2026',
      'A. EMPLOYEE INFORMATION',
      'Neema Joseph Mollel',
      'CRDB Bank',
      'B. EARNINGS AND DEDUCTIONS (TZS)',
      'Gross earnings',
      '1,750,000.00',
      'Total deductions',
      '447,550.00',
      'NET PAY',
      'TZS 1,302,450.00',
      'One Million Three Hundred',
      'C. EMPLOYER CONTRIBUTIONS AND BENEFITS (TZS)',
      'Company car (non-cash benefit)',
      'Page 1 of 1',
    ])
      expect(text).toContain(expected);
  });

  it('prints each grade version and step with its applicable dates', async () => {
    const pdf = await service.render(
      {
        ...payslip,
        gradeVersions: [
          {
            code: 'G04',
            versionNumber: 2,
            step: 1,
            from: '2026-11-01',
            to: '2026-11-15',
          },
          {
            code: 'G05',
            versionNumber: 3,
            step: null,
            from: '2026-11-16',
            to: '2026-11-30',
          },
        ],
      },
      context,
    );
    const { text } = extractPdfText(pdf);
    for (const expected of [
      'SALARY GRADE AND STEP',
      'G04',
      'Version 2',
      'Step 1',
      '1 Nov 2026',
      '15 Nov 2026',
      'G05',
      'Version 3',
      'Salary band',
      '16 Nov 2026',
      '30 Nov 2026',
    ])
      expect(text).toContain(expected);
  });

  it('adds the proration section and flows long payslips across pages', async () => {
    const long: FinancePayslip = {
      ...payslip,
      basicSalary: '933333.33',
      proration: {
        method: 'CALENDAR_DAYS' as never,
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        hireDate: '2026-11-10',
        payableFrom: '2026-11-10',
        payableTo: '2026-11-30',
        monthlyBasicSalary: '1400000.00',
        periodDays: 30,
        eligibleDays: 21,
        divisor: 30,
        percentage: '70.00',
      },
      lines: [
        ...payslip.lines,
        ...Array.from({ length: 30 }, (_, i) => ({
          category: 'OTHER_DEDUCTION' as const,
          code: `D${i}`,
          label: `Welfare scheme contribution number ${i + 1} with a long description`,
          amount: '100.00',
        })),
      ],
    };
    const pdf = await service.render(long, context);
    const samplesDir = process.env.PAYSLIP_SAMPLES_DIR;
    if (samplesDir) {
      mkdirSync(samplesDir, { recursive: true });
      writeFileSync(
        join(samplesDir, 'payslip-standard.pdf'),
        await service.render(payslip, context),
      );
      writeFileSync(join(samplesDir, 'payslip-prorated-long.pdf'), pdf);
    }
    const { pages, text } = extractPdfText(pdf);
    // Deductions split with a repeated header; the short employer table
    // moves whole to page 3 instead of orphaning its total.
    expect(pages).toBe(3);
    expect(text).toContain('B. SALARY PRORATION');
    expect(text).toContain('21 of 30 days');
    expect(text).toContain('C. EARNINGS AND DEDUCTIONS (TZS)');
    expect(text).toContain('Page 3 of 3');
    // The column header repeats after the page break.
    expect(text.split('DEDUCTIONS').length - 1).toBeGreaterThanOrEqual(3);
  });
});
