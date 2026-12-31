import { Injectable, Optional } from '@nestjs/common';
import { DataSource, type EntityManager, In, LessThanOrEqual } from 'typeorm';
import { createHash, randomBytes } from 'node:crypto';
import {
  HR_DOC_GRID,
  HR_DOC_NOT_RECORDED,
  HR_DOC_TOKENS,
  HrDocBranding,
  HrGridRow,
  brandingFromCompanyMetadata,
  createHrA4Document,
  drawHrFooters,
  drawHrGridSection,
  drawHrLetterhead,
  drawHrNote,
  drawHrSectionHeading,
  formatHrGeneratedAt,
  hrDocBox,
  hrDocEnsureSpace,
  hrDocFrame,
  hrDocUsableHeight,
  hrDocVline,
  loadHrDocLogo,
} from '../../../../common/pdf/hr-document-kit';
import { Company } from '../../../companies/entities/company.entity';
import { FilesService } from '../../../files/files.service';
import { amountWordsWithCurrency } from '../../contracts/contract-format';
import { readLogo as readContractLogo } from '../../contracts/contract-settings.service';
import { Employee } from '../../employees/entities/employee.entity';
import { IdentificationTypeEnum } from '../../employees/enums/identification-type.enum';
import {
  EmployeePayrollEnrollment,
  EmployeeStatutoryMembership,
} from '../entities/employee-payroll-enrollment.entities';
import {
  PublishedPayslipLineCategory as LineCategory,
  PublishedPayslipPaymentStatus,
} from '../entities/published-payslip.entity';
import { PayrollRun } from '../entities/payroll-run.entity';
import { StatutoryScheme } from '../entities/statutory.entities';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollFrequencyEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import type { FinancePayslip } from './published-payslip.service';
import { PayrollMoney } from './payroll-money.util';
import {
  defaultPayslipPolicy,
  payslipAdjustments,
  type PayslipAdjustment,
  type PayslipPolicy,
  type PayslipPresentation,
  type PayslipRunFacts,
} from './payslip-issuance.types';

const DEFAULT_TIMEZONE = 'Africa/Dar_es_Salaam';

/** Everything printed on a payslip besides the published amounts. */
export type PayslipPdfContext = {
  branding: Omit<HrDocBranding, 'logo'>;
  /** Logo bytes, already loaded (null when the company has none). */
  logo: Buffer | null;
  timezone: string;
  employee: {
    name: string;
    employeeNo: string | null;
    position: string | null;
    department: string | null;
    branch: string | null;
    hireDate: string | null;
    taxId: string | null;
    /** "NSSF · 1234567" */
    pension: string | null;
    paymentMethod: string | null;
    /** "CRDB Bank · **** 4321" */
    bankAccount: string | null;
  };
  generatedAt: Date;
};

type AmountRow = { label: string; amount: string | null; muted?: boolean };
type AmountColumn = { title: string; rows: AmountRow[]; total: AmountRow };

const EARNING_CATEGORIES = new Set<string>([
  LineCategory.BASIC,
  LineCategory.ALLOWANCE,
  LineCategory.BONUS,
  LineCategory.OVERTIME,
  LineCategory.ARREARS,
  LineCategory.ADJUSTMENT,
  LineCategory.OTHER_EARNING,
]);
const DEDUCTION_CATEGORIES = new Set<string>([
  LineCategory.PAYE,
  LineCategory.PENSION,
  LineCategory.HEALTH_INSURANCE,
  LineCategory.OTHER_STATUTORY,
  LineCategory.LOAN,
  LineCategory.SALARY_ADVANCE,
  LineCategory.OTHER_DEDUCTION,
]);

const ROW_H = 16;
const AMOUNT_W = 84;

/** "1234567.5" → "1,234,567.50" (exact string arithmetic, no float). */
export function payslipAmount(amount: string): string {
  const negative = amount.trim().startsWith('-');
  const [whole, decimal = '00'] = amount.trim().replace(/^-/, '').split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}.${decimal.padEnd(2, '0').slice(0, 2)}`;
}

/** "2026-11" → "November 2026". */
export function payslipPeriodLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  if (!y || !m) return period;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function shortDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const [y, m, d] = value.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return value;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function humanize(value: string): string {
  const text = value.replace(/[_-]+/g, ' ').toLowerCase().trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function paymentStatusLabel(status: PublishedPayslipPaymentStatus): string {
  if (status === 'PAID') return 'Paid';
  if (status === 'FAILED') return 'Payment failed';
  return 'Payment pending';
}

function orNot(value: string | null | undefined): string {
  return value && value.trim() ? value.trim() : HR_DOC_NOT_RECORDED;
}

function maskAccount(number: string | null | undefined): string | null {
  const digits = (number ?? '').replace(/\s+/g, '');
  if (!digits) return null;
  return digits.length <= 4 ? '****' : `**** ${digits.slice(-4)}`;
}

function monthBounds(period: string) {
  const [y, m] = period.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { start: `${y}-${mm}-01`, end: `${y}-${mm}-${last}` };
}

/**
 * Employee payslip PDF on the shared HR document kit (the same letterhead,
 * section bands, grids and footer as letters, contracts and the leave form).
 * Built on request from the published amounts; no copy is stored.
 */
@Injectable()
export class MyPayslipPdfService {
  constructor(
    private readonly dataSource: DataSource,
    @Optional() private readonly filesService?: FilesService,
  ) {}

  /** Letterhead, employee and payment facts for one payslip. */
  async context(
    companyId: number,
    employeeId: number,
    period: string,
    now = new Date(),
    manager = this.dataSource.manager,
    dates?: { start: string; end: string },
  ): Promise<PayslipPdfContext> {
    const { start, end } = dates ?? monthBounds(period);
    const loadCompany = () =>
      manager.getRepository(Company).findOneBy({ id: companyId });
    const loadEmployee = () =>
      manager.getRepository(Employee).findOne({
        where: { id: employeeId, company_id: companyId },
        relations: {
          primary_position: true,
          primary_department: true,
          primary_branch: true,
          identifications: true,
        },
      });
    const loadEnrollments = () =>
      manager.getRepository(EmployeePayrollEnrollment).find({
        where: {
          companyId,
          employeeId,
          status: In([
            EmployeePayrollEnrollmentStatusEnum.ACTIVE,
            EmployeePayrollEnrollmentStatusEnum.ENDED,
          ]),
          effectiveFrom: LessThanOrEqual(end),
        },
        relations: { bankAccount: true },
        order: { effectiveFrom: 'DESC' },
      });
    const loadMemberships = () =>
      manager.getRepository(EmployeeStatutoryMembership).find({
        where: { companyId, employeeId, effectiveFrom: LessThanOrEqual(end) },
        order: { effectiveFrom: 'DESC' },
      });
    const [company, employee, enrollments, memberships] = manager.queryRunner
      ?.isTransactionActive
      ? ([
          await loadCompany(),
          await loadEmployee(),
          await loadEnrollments(),
          await loadMemberships(),
        ] as const)
      : await Promise.all([
          loadCompany(),
          loadEmployee(),
          loadEnrollments(),
          loadMemberships(),
        ]);

    const brand = brandingFromCompanyMetadata(
      company?.name ?? 'Employer',
      company?.metadata,
    );
    const logo =
      (await loadHrDocLogo(brand.logoUrl, (url) =>
        this.filesService
          ? this.filesService.readManagedFile(url)
          : Promise.resolve(null),
      )) ?? (company ? readContractLogo(company.metadata) : null);

    const enrollment =
      enrollments.find((e) => !e.effectiveTo || e.effectiveTo >= start) ?? null;
    const bank = enrollment?.bankAccount ?? null;
    const bankAccount = bank
      ? [
          bank.bank_name ?? bank.mobile_money_provider,
          maskAccount(bank.account_number),
        ]
          .filter(Boolean)
          .join(' · ') || null
      : null;

    const current = memberships.filter(
      (m) => !m.effectiveTo || m.effectiveTo >= start,
    );
    let pension: string | null = null;
    if (current.length) {
      const schemes = await manager.getRepository(StatutoryScheme).find({
        where: {
          companyId,
          code: In(current.map((m) => m.schemeCode)),
          schemeType: StatutorySchemeTypeEnum.PENSION,
        },
      });
      const pensionCodes = new Set(schemes.map((s) => s.code));
      const member = current.find(
        (m) => pensionCodes.has(m.schemeCode) && m.membershipNumber,
      );
      if (member)
        pension = `${member.schemeCode} · ${maskAccount(member.membershipNumber) ?? 'On record'}`;
    }

    const tin = employee?.identifications?.find(
      (i) => i.identification_type === IdentificationTypeEnum.TAX_ID,
    );

    return {
      branding: {
        companyName: brand.companyName,
        address: brand.address,
        phone: brand.phone,
        email: brand.email,
        website: brand.website,
        identifiers: brand.identifiers,
      },
      logo,
      timezone: brand.timezone || DEFAULT_TIMEZONE,
      employee: {
        name: employee
          ? [employee.first_name, employee.middle_name, employee.last_name]
              .filter((part) => part && part.trim())
              .join(' ')
          : 'Employee',
        employeeNo: employee?.employee_no ?? null,
        position: employee?.primary_position?.name ?? null,
        department: employee?.primary_department?.name ?? null,
        branch: employee?.primary_branch?.name ?? null,
        hireDate: employee?.hire_date ?? null,
        taxId: maskAccount(tin?.identification_number),
        pension,
        paymentMethod: enrollment ? humanize(enrollment.paymentMethod) : null,
        bankAccount,
      },
      generatedAt: now,
    };
  }

  async capture(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    period: string,
    template: PayslipPolicy,
    facts?: PayslipRunFacts,
  ): Promise<PayslipPresentation> {
    const context = await this.context(
      companyId,
      employeeId,
      period,
      new Date(),
      manager,
      facts,
    );
    const { logo, generatedAt, ...metadata } = context;
    const logoDigest = logo
      ? createHash('sha256').update(logo).digest('hex')
      : null;
    if (logoDigest) {
      await manager.query(
        `INSERT INTO payroll_payslip_logos(company_id,digest,bytes)
        VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
        [companyId, logoDigest, logo],
      );
    }
    const result = facts?.result;
    const identity = result?.report?.identity;
    const dimensions = result?.accountingDimensions;
    return {
      ...metadata,
      logoDigest,
      capturedAt: generatedAt.toISOString(),
      template,
      employee: {
        ...metadata.employee,
        ...(identity && {
          name: identity.name,
          employeeNo: identity.number,
          hireDate: identity.hireDate,
        }),
        ...(dimensions && {
          branch: dimensions.branch,
          department: dimensions.department,
        }),
      },
      adjustments: payslipAdjustments(result),
      gradeVersions: result?.gradeVersions,
    };
  }

  async frozenContext(
    companyId: number,
    presentation: PayslipPresentation,
  ): Promise<PayslipPdfContext> {
    const [logo] = presentation.logoDigest
      ? await this.dataSource.query<{ bytes: Buffer }[]>(
          'SELECT bytes FROM payroll_payslip_logos WHERE (company_id,digest)=($1,$2)',
          [companyId, presentation.logoDigest],
        )
      : [];
    return {
      branding: presentation.branding,
      employee: presentation.employee,
      timezone: presentation.timezone,
      generatedAt: new Date(presentation.capturedAt),
      logo: logo?.bytes ?? null,
    };
  }

  async render(
    payslip: FinancePayslip,
    context: PayslipPdfContext,
    adjustments: PayslipAdjustment[] = [],
    password?: string,
  ): Promise<Buffer> {
    const template = payslip.template ?? defaultPayslipPolicy;
    const proration = payslip.proration;
    const submonthly =
      proration?.frequency === PayrollFrequencyEnum.WEEKLY ||
      proration?.frequency === PayrollFrequencyEnum.FORTNIGHTLY;
    const periodLabel =
      payslip.statementStart && payslip.statementEnd
        ? `${shortDate(payslip.statementStart)} – ${shortDate(payslip.statementEnd)}`
        : submonthly
          ? `${shortDate(proration.periodStart)} – ${shortDate(proration.periodEnd)}`
          : payslipPeriodLabel(payslip.period);
    const { doc, finished } = createHrA4Document({
      title: `${template.title} ${periodLabel} – ${payslip.reference}`,
      author: context.branding.companyName,
      subject: template.title,
      ...(password && {
        protection: {
          userPassword: password,
          ownerPassword: randomBytes(32).toString('hex'),
        },
      }),
    });

    const meta: Array<[string, string]> = [
      ['Reference', payslip.reference],
      ['Pay period', periodLabel],
      ['Status', paymentStatusLabel(payslip.paymentStatus)],
      ...(payslip.issuanceRevision && payslip.issuanceRevision > 1
        ? [['Issue', String(payslip.issuanceRevision)] as [string, string]]
        : []),
    ];
    if (payslip.paymentDate)
      meta.push(['Pay date', shortDate(payslip.paymentDate) ?? '']);
    drawHrLetterhead(
      doc,
      { ...context.branding, logo: context.logo },
      meta,
      template.title,
    );

    let section = 0;
    const next = (title: string) =>
      `${String.fromCharCode(65 + section++)}. ${title}`;

    const e = context.employee;
    const employeeRows: HrGridRow[] = [
      [
        { label: 'Employee name', value: e.name, strong: true },
        { label: 'Employee number', value: orNot(e.employeeNo), strong: true },
      ],
      ...(template.layout === 'COMPACT'
        ? []
        : ([
            [
              { label: 'Position', value: orNot(e.position) },
              { label: 'Department', value: orNot(e.department) },
            ],
            [
              { label: 'Branch / office', value: orNot(e.branch) },
              { label: 'Date of joining', value: orNot(shortDate(e.hireDate)) },
            ],
            [
              { label: 'TIN', value: orNot(e.taxId) },
              { label: 'Pension no.', value: orNot(e.pension) },
            ],
          ] as HrGridRow[])),
      ...(template.showPaymentDetails
        ? ([
            [
              { label: 'Payment method', value: orNot(e.paymentMethod) },
              { label: 'Bank account', value: orNot(e.bankAccount) },
            ],
          ] as HrGridRow[])
        : []),
    ];
    drawHrGridSection(doc, next('Employee Information'), employeeRows);

    if (payslip.gradeVersions?.length) {
      drawHrGridSection(
        doc,
        next('Salary Grade and Step'),
        payslip.gradeVersions.map(({ code, versionNumber, step, from, to }) => [
          {
            label: 'Applicable dates',
            value: `${shortDate(from)} – ${shortDate(to)}`,
          },
          {
            label: 'Grade and version',
            value: `${code} · Version ${versionNumber} · ${step === null ? 'Salary band' : `Step ${step}`}`,
          },
        ]),
      );
    }

    const p = payslip.proration;
    if (p) {
      const money = (v: string) => `${payslip.currency} ${payslipAmount(v)}`;
      drawHrGridSection(doc, next('Salary Proration'), [
        [
          {
            label: 'Payroll period',
            value: `${shortDate(p.periodStart)} – ${shortDate(p.periodEnd)}`,
          },
          {
            label: 'Payable dates',
            value: `${shortDate(p.payableFrom)} – ${shortDate(p.payableTo)}`,
          },
        ],
        [
          {
            label: 'Days payable',
            value: `${p.eligibleDays} of ${p.periodDays} days`,
          },
          {
            label: 'Proration',
            value: submonthly
              ? 'Calendar days in each wage month'
              : `${p.percentage}% (${humanize(p.method)}, divisor ${p.divisor})`,
          },
        ],
        [
          { label: 'Full monthly basic', value: money(p.monthlyBasicSalary) },
          {
            label: 'Prorated basic',
            value: money(payslip.basicSalary),
            strong: true,
          },
        ],
      ]);
    }

    const earnings = payslip.lines
      .filter((l) => EARNING_CATEGORIES.has(l.category))
      .map((l) => ({ label: l.label, amount: l.amount }));
    const deductions = payslip.lines
      .filter((l) => DEDUCTION_CATEGORIES.has(l.category))
      .map((l) => ({ label: l.label, amount: l.amount }));
    this.amountTable(
      doc,
      next(`Earnings and Deductions (${payslip.currency})`),
      [
        {
          title: 'Earnings',
          rows: earnings.length
            ? earnings
            : [{ label: 'No earnings', amount: null, muted: true }],
          total: { label: 'Gross earnings', amount: payslip.grossSalary },
        },
        {
          title: 'Deductions',
          rows: deductions.length
            ? deductions
            : [{ label: 'No deductions', amount: null, muted: true }],
          total: { label: 'Total deductions', amount: payslip.totalDeductions },
        },
      ],
    );

    this.netPay(doc, payslip.netSalary, payslip.currency);
    if (payslip.wageAdjustment) {
      const { hold, releases, payable } = payslip.wageAdjustment;
      this.amountTable(doc, next(`Payment Adjustments (${payslip.currency})`), [
        {
          title: 'Held and released wages',
          rows: [
            ...(hold
              ? [
                  {
                    label: [
                      `Salary held (${hold.reference})`,
                      hold.releaseDueOn && `Release due ${hold.releaseDueOn}`,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                    amount: hold.amount,
                  },
                ]
              : []),
            ...releases.map((release) => ({
              label: [
                'Held salary approved for release',
                release.reference,
                release.originalPeriod,
                release.holdReference,
              ]
                .filter(Boolean)
                .join(' · '),
              amount: release.amount,
            })),
          ],
          total: { label: 'Amount payable', amount: payable },
        },
      ]);
    }
    if (payslip.wagePayment) {
      const { confirmedPayroll, heldBalance, confirmedReleases } =
        payslip.wagePayment;
      this.amountTable(
        doc,
        next(`Wage Payment Reconciliation (${payslip.currency})`),
        [
          {
            title: 'Confirmed payments and remaining holds',
            rows: [
              ...(heldBalance === null
                ? []
                : [{ label: 'Current held balance', amount: heldBalance }]),
              ...(payslip.wageAdjustment?.releases.flatMap(
                ({ id, reference }) =>
                  confirmedReleases[id] === undefined
                    ? []
                    : [
                        {
                          label: `Confirmed release (${reference})`,
                          amount: confirmedReleases[id],
                        },
                      ],
              ) ?? []),
            ],
            total: {
              label: 'Confirmed payroll payments',
              amount: confirmedPayroll,
            },
          },
        ],
      );
    }

    for (const kind of ['Arrears', 'Recovery'] as const) {
      const cases = adjustments.filter(
        (adjustment) => adjustment.kind === kind,
      );
      if (!cases.length) continue;
      this.amountTable(doc, next(`${kind} Balances (${payslip.currency})`), [
        {
          title: 'This payroll allocation',
          rows: cases.map(({ label, amount }) => ({ label, amount })),
          total: {
            label: 'Total allocated across cases',
            amount: PayrollMoney.add(...cases.map(({ amount }) => amount)),
          },
        },
        {
          title: 'Remaining after allocation',
          rows: cases.map(({ label, remaining }) => ({
            label,
            amount: remaining,
          })),
          total: {
            label: 'Total remaining across cases',
            amount: PayrollMoney.add(
              ...cases.map(({ remaining }) => remaining),
            ),
          },
        },
      ]);
    }
    if (adjustments.length)
      drawHrNote(
        doc,
        'Balances are shown as at payroll posting. See My Finance for current balances and confirmed payments.',
      );

    const employer = payslip.lines.filter(
      (l) =>
        l.category === LineCategory.EMPLOYER_CONTRIBUTION ||
        l.category === LineCategory.NON_CASH_BENEFIT,
    );
    const employerTotal = Number(payslip.employerContributions) || 0;
    if (employer.length || employerTotal > 0) {
      this.amountTable(
        doc,
        next(`Employer Contributions and Benefits (${payslip.currency})`),
        [
          {
            title: 'Description',
            rows: employer.length
              ? employer.map((l) => ({
                  label:
                    l.category === LineCategory.NON_CASH_BENEFIT
                      ? `${l.label} (non-cash benefit)`
                      : l.label,
                  amount: l.amount,
                }))
              : [
                  {
                    label: 'Employer statutory contributions',
                    amount: payslip.employerContributions,
                  },
                ],
            total: {
              label: 'Total employer contributions',
              amount: payslip.employerContributions,
            },
          },
        ],
      );
      drawHrNote(
        doc,
        'Paid by the employer on your behalf and not deducted from your salary. Non-cash benefits are taxable values, not cash paid to you.',
      );
    }

    for (const total of payslip.ytd ?? []) {
      this.amountTable(
        doc,
        next(
          `${total.basis === 'FINANCIAL' ? 'Financial' : 'Calendar'} year to date (${payslip.currency})`,
        ),
        [
          {
            title: `${shortDate(total.from)} to ${shortDate(total.through)}${total.openingEntries ? ' • Includes opening balances' : ''}`,
            rows: [
              { label: 'Gross pay', amount: total.gross },
              { label: 'Taxable pay', amount: total.taxable },
              { label: 'PAYE', amount: total.paye },
              {
                label: 'Employee contributions',
                amount: total.employeeContributions,
              },
            ],
            total: { label: 'Net pay', amount: total.net },
          },
        ],
      );
    }
    if (template.footer) drawHrNote(doc, template.footer);
    drawHrNote(
      doc,
      'This payslip is computer-generated from the approved payroll and is valid without a signature. It is confidential to the employee named above; report any discrepancy to Human Resources.',
    );

    drawHrFooters(doc, {
      companyName: context.branding.companyName,
      referenceLabel: `Payslip reference: ${payslip.reference}`,
      generatedLabel: payslip.releasedAt
        ? `Released ${formatHrGeneratedAt(new Date(payslip.releasedAt), context.timezone)}`
        : `Generated ${formatHrGeneratedAt(context.generatedAt, context.timezone)}`,
    });
    doc.end();
    return finished;
  }

  async adjustments(
    companyId: number,
    employeeId: number,
    payslip: Pick<FinancePayslip, 'id' | 'reference' | 'payrollRunId'>,
    manager = this.dataSource.manager,
  ): Promise<PayslipAdjustment[]> {
    const reference = /^RUN-(\d+)-(\d+)$/.exec(payslip.reference);
    const runId =
      payslip.payrollRunId ??
      (reference && Number(reference[2]) === employeeId
        ? Number(reference[1])
        : null);
    if (runId === null) return [];
    const run = await manager.getRepository(PayrollRun).findOne({
      where: { companyId, id: runId, status: 'LOCKED' },
      select: { id: true, results: true },
    });
    const result = run?.results.find(
      (row) =>
        row.employeeId === employeeId && row.publishedPayslipId === payslip.id,
    );
    return payslipAdjustments(result);
  }

  /**
   * One or two side-by-side "Description | Amount" columns with a navy-soft
   * header row and a shaded total row at the bottom of each column. Rows
   * never split; the header row repeats after a page break.
   */
  private amountTable(
    doc: PDFKit.PDFDocument,
    title: string,
    columns: AmountColumn[],
  ): void {
    const C = HR_DOC_TOKENS;
    const G = HR_DOC_GRID;
    const { left, width } = hrDocFrame(doc);
    const colW = width / columns.length;
    const labelW = colW - AMOUNT_W - 2 * G.cellPad;
    const count = Math.max(...columns.map((c) => c.rows.length));

    const rowHeight = (cells: Array<AmountRow | undefined>, bold = false) =>
      Math.max(
        ROW_H,
        ...cells.map((cell) => {
          if (!cell) return 0;
          doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.3);
          return doc.heightOfString(cell.label, { width: labelW }) + 9;
        }),
      );
    const header = () => {
      const y = doc.y;
      columns.forEach((column, i) => {
        const x = left + i * colW;
        doc.rect(x, y, colW, ROW_H).fill(C.navySoft);
        doc
          .font('Helvetica-Bold')
          .fontSize(7)
          .fillColor(C.navy)
          .text(column.title.toUpperCase(), x + G.cellPad, y + 5.5, {
            width: labelW,
            lineBreak: false,
            characterSpacing: 0.4,
          })
          .text('AMOUNT', x + colW - AMOUNT_W, y + 5.5, {
            width: AMOUNT_W - G.cellPad,
            align: 'right',
            lineBreak: false,
            characterSpacing: 0.4,
          });
        hrDocBox(doc, x, y, colW, ROW_H);
        hrDocVline(doc, x + colW - AMOUNT_W, y, ROW_H);
      });
      doc.y = y + ROW_H;
    };
    const row = (cells: Array<AmountRow | undefined>, total = false) => {
      const h = rowHeight(cells, total);
      if (doc.y + h > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        header();
      }
      const y = doc.y;
      cells.forEach((cell, i) => {
        const x = left + i * colW;
        if (total) doc.rect(x, y, colW, h).fill(C.labelBg);
        if (cell) {
          doc
            .font(
              total
                ? 'Helvetica-Bold'
                : cell.muted
                  ? 'Helvetica-Oblique'
                  : 'Helvetica',
            )
            .fontSize(8.3)
            .fillColor(cell.muted ? C.muted : C.ink)
            .text(cell.label, x + G.cellPad, y + 4.6, { width: labelW });
          if (cell.amount !== null)
            doc
              .font(total ? 'Helvetica-Bold' : 'Helvetica')
              .fontSize(8.3)
              .fillColor(C.ink)
              .text(payslipAmount(cell.amount), x + colW - AMOUNT_W, y + 4.6, {
                width: AMOUNT_W - G.cellPad,
                align: 'right',
                lineBreak: false,
              });
        }
        hrDocBox(doc, x, y, colW, h);
        hrDocVline(doc, x + colW - AMOUNT_W, y, h);
      });
      doc.x = left;
      doc.y = y + h;
    };

    // A table that fits on one page is kept together with its heading;
    // longer ones keep the column header and first two rows with it.
    const bodyRows = Array.from({ length: count }, (_, i) =>
      rowHeight(columns.map((c) => c.rows[i])),
    );
    const whole =
      ROW_H +
      bodyRows.reduce((s, h) => s + h, 0) +
      rowHeight(
        columns.map((c) => c.total),
        true,
      );
    const keepWith =
      whole + HR_DOC_GRID.headingHeight <= hrDocUsableHeight(doc)
        ? whole
        : ROW_H + bodyRows.slice(0, 2).reduce((s, h) => s + h, 0);
    drawHrSectionHeading(doc, title, keepWith);
    header();
    for (let i = 0; i < count; i++) row(columns.map((c) => c.rows[i]));
    row(
      columns.map((c) => c.total),
      true,
    );
    doc.y += G.sectionGap;
  }

  /** Net pay band: label and amount in words left, figure right. */
  private netPay(doc: PDFKit.PDFDocument, net: string, currency: string): void {
    const C = HR_DOC_TOKENS;
    const { left, width } = hrDocFrame(doc);
    const figure = `${currency} ${payslipAmount(net)}`;
    const words = amountWordsWithCurrency(Number(net), currency);
    const figureW = 190;
    const wordsW = width - figureW - 24;
    doc.font('Helvetica-Oblique').fontSize(7.5);
    const wordsH = doc.heightOfString(words, { width: wordsW });
    const h = Math.max(44, 24 + wordsH + 10);
    if (h <= hrDocUsableHeight(doc)) hrDocEnsureSpace(doc, h);
    const y = doc.y;
    doc.rect(left, y, width, h).fill(C.navySoft);
    doc.rect(left, y, 4, h).fill(C.navy);
    doc.rect(left, y, width, h).lineWidth(0.8).strokeColor(C.navy).stroke();
    doc
      .font('Helvetica-Bold')
      .fontSize(9.5)
      .fillColor(C.navy)
      .text('NET PAY', left + 14, y + 10, {
        width: wordsW,
        characterSpacing: 1,
        lineBreak: false,
      });
    doc
      .font('Helvetica-Oblique')
      .fontSize(7.5)
      .fillColor(C.text)
      .text(words, left + 14, y + 24, { width: wordsW });
    doc
      .font('Helvetica-Bold')
      .fontSize(15)
      .fillColor(C.ink)
      .text(figure, left + width - figureW - 12, y + h / 2 - 8, {
        width: figureW,
        align: 'right',
        lineBreak: false,
      });
    doc.x = left;
    doc.y = y + h + HR_DOC_GRID.sectionGap + 2;
  }
}
