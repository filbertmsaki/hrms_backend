import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { DataSource, In } from 'typeorm';
import { companyPermissionDecision } from '../../../common/authorization/company-action-authorization';
import { PAYROLL_RUN_EXPORT } from '../../../common/authorization/company-action-policy';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { taxIdentificationDigits } from '../../../common/utils/tax-identification.util';
import { Company } from '../../companies/entities/company.entity';
import { readLegal } from '../../hr/contracts/contract-settings.service';
import { coversEmployeeDate } from '../../hr/employees/employee-payroll-source';
import { EmployeeIdentification } from '../../hr/employees/entities/employee-identification.entity';
import { EmployeeTaxDetails } from '../../hr/employees/entities/employee-tax-details.entity';
import { IdentificationTypeEnum } from '../../hr/employees/enums/identification-type.enum';
import { EmployeeStatutoryMembership } from '../../hr/payroll/entities/employee-payroll-enrollment.entities';
import { StatutoryScheme } from '../../hr/payroll/entities/statutory.entities';
import { StatutorySchemeTypeEnum as Scheme } from '../../hr/payroll/payroll.enums';
import { PayrollMoney as Money } from '../../hr/payroll/services/payroll-money.util';
import { payrollBusinessDate } from '../../hr/payroll/services/payroll-setup.helpers';
import { AnalyticsSensitivityEnum } from '../analytics.enums';
import type {
  StatutoryFilingExportDto,
  StatutoryFilingReceiptDto,
  StatutoryFundRegistrationDto,
} from '../dto/analytics.dto';
import { StatutoryReportRun } from '../entities/analytics.entities';
import { AnalyticsAuditService } from './analytics-core.services';
import {
  isStatutoryReportId,
  CONTRIBUTION_FILING_SOURCE_POLICY,
  STATUTORY_FILING_SOURCE_POLICY,
  loadStatutoryFilingSource,
  statutoryFilingPeriod,
  type FilingLine,
} from './statutory-filing-report';
import {
  createFilingTemplateWorkbook,
  type FilingRegistration,
} from './statutory-filing-template';
import { APP_NAME } from '../../../config/app-brand';

type Employer = NonNullable<
  Awaited<ReturnType<StatutoryFilingExportService['getEmployer']>>
>;

const dateLimits = (month: string) => {
  const [year, number] = month.split('-').map(Number);
  return {
    from: `${month}-01`,
    to: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10),
  };
};

function filingSelection(
  run: StatutoryReportRun,
  dto: StatutoryFilingExportDto,
) {
  if (
    Boolean(dto.month) === Boolean(dto.year) ||
    (dto.year && dto.kind !== 'CONTRIBUTION')
  )
    throw new BadRequestException(
      'Choose a filing month or a WCF reporting year.',
    );
  const selection = dto.month ?? String(dto.year);
  const { from, to } = dto.month
    ? dateLimits(dto.month)
    : { from: `${selection}-01-01`, to: `${selection}-12-31` };
  if (run.periodFrom > from || run.periodTo < to)
    throw new BadRequestException(
      'Select a full filing period covered by this statutory report.',
    );
  if (dto.year && to >= payrollBusinessDate())
    throw new BadRequestException(
      'Generate the WCF annual earnings schedule after the reporting year ends.',
    );
  return { selection, from, to };
}

function filingLines(
  run: StatutoryReportRun,
  dto: StatutoryFilingExportDto,
  from: string,
  to: string,
) {
  return (run.snapshot.lines as FilingLine[]).filter((line) => {
    if (line.payment_date < from || line.payment_date > to) return false;
    if (dto.kind === 'PAYE') return line.scheme_type === Scheme.INCOME_TAX;
    if (line.scheme_code !== dto.scheme_code) return false;
    if (dto.kind === 'PENSION') return line.scheme_type === Scheme.PENSION;
    return (
      line.scheme_type !== Scheme.PENSION &&
      line.scheme_type !== Scheme.INCOME_TAX
    );
  });
}

const fundCodes = new Set(['NSSF', 'PSSSF', 'ZSSF']);
const contributionAuthorities = {
  NHIF: Scheme.HEALTH_INSURANCE,
  ZHSF: Scheme.HEALTH_INSURANCE,
  HESLB: Scheme.STUDENT_LOAN,
  SDL: Scheme.EMPLOYER_LEVY,
  SDL_ZNZ: Scheme.EMPLOYER_LEVY,
  WCF: Scheme.WORKERS_COMPENSATION,
} as const;

function registrationSchemeType(fund: FilingRegistration['fund']) {
  return fund in contributionAuthorities
    ? contributionAuthorities[fund as keyof typeof contributionAuthorities]
    : Scheme.PENSION;
}
const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

function registrations(
  company: Company,
): Partial<Record<string, FilingRegistration>> {
  const values = company.metadata?.payroll_filing_registrations;
  return values && typeof values === 'object' && !Array.isArray(values)
    ? values
    : {};
}

function sheet(workbook: ExcelJS.Workbook, name: string, headers: string[]) {
  const result = workbook.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  result.addRow(headers);
  result.getRow(1).font = { bold: true };
  headers.forEach((header, index) => {
    result.getColumn(index + 1).width = Math.max(17, header.length + 3);
  });
  return result;
}

function excelAmount(cents: bigint) {
  if (cents > 999999999999999n || cents < -999999999999999n) {
    throw new ConflictException(
      'A filing amount exceeds Excel’s numeric precision.',
    );
  }
  return Number(cents) / 100;
}

function recordsByEmployee<T>(records: T[], employeeId: (record: T) => number) {
  const groups = new Map<number, T[]>();
  for (const record of records) {
    const id = employeeId(record);
    const group = groups.get(id);
    if (group) group.push(record);
    else groups.set(id, [record]);
  }
  return groups;
}

type FilingIdentity = {
  tin: string | null;
  residency: string | null;
  employment: string | null;
  membership: string | null;
  jurisdiction: string | null;
};

type FilingRow = {
  identity: FilingIdentity;
  line: FilingLine;
  period: string;
  basic: bigint;
  gross: bigint;
  eligible: bigint;
  benefits: bigint | null;
  deductions: bigint | null;
  employee: bigint;
  employer: bigint;
};

function verifyMonthlyAmounts(
  snapshot: Record<string, unknown>,
  lines: FilingLine[],
  month: string,
) {
  const summary = snapshot.monthly_totals as {
    payment_month: string;
    scheme_code: string;
    currency: string;
    employee_amount: string;
    employer_amount: string;
  }[];
  const amounts = new Map<string, { employee: bigint; employer: bigint }>();
  for (const line of lines) {
    const key = `${line.scheme_code}:${line.currency}`;
    const total = amounts.get(key) ?? { employee: 0n, employer: 0n };
    total.employee += Money.toCents(line.employee_amount);
    total.employer += Money.toCents(line.employer_amount);
    amounts.set(key, total);
  }
  const verified = { employee: 0n, employer: 0n };
  for (const [key, total] of amounts) {
    const booked = summary.find(
      (row) =>
        row.payment_month === month &&
        `${row.scheme_code}:${row.currency}` === key,
    );
    const employee = Money.toCents(booked?.employee_amount);
    const employer = Money.toCents(booked?.employer_amount);
    if (!booked || total.employee !== employee || total.employer !== employer) {
      throw new ConflictException(
        'Employee filing amounts do not match the verified monthly totals. Generate the statutory report again.',
      );
    }
    verified.employee += employee;
    verified.employer += employer;
  }
  return verified;
}

export function groupFilingRows(
  lines: FilingLine[],
  kind: StatutoryFilingExportDto['kind'],
  identify: (line: FilingLine) => FilingIdentity,
) {
  const result = new Map<string, FilingRow>();
  const ownerByIdentifier = new Map<string, number>();
  const problems = new Map<string, string>();
  for (const line of lines) {
    const identity = identify(line);
    const person = line.employee_number ?? `#${line.employee_id}`;
    const paye = kind === 'PAYE';
    const requiresMember =
      !paye &&
      [Scheme.PENSION, Scheme.HEALTH_INSURANCE, Scheme.STUDENT_LOAN].includes(
        line.scheme_type,
      );
    const period = !paye
      ? (line.contribution_month ?? line.payment_date.slice(0, 7))
      : line.payment_date.slice(0, 7);
    const identifier = paye
      ? identity.tin
      : requiresMember
        ? identity.membership
        : line.employee_number;
    const missing = [
      !line.employee_name?.trim() && 'locked employee name',
      !line.employee_number?.trim() && 'locked payroll number',
      !identifier &&
        (paye
          ? 'verified TIN'
          : requiresMember
            ? 'effective fund or loan number'
            : 'locked payroll number'),
      paye && !identity.residency && 'effective tax residency',
      paye && !identity.employment && 'effective employment tax category',
      paye && !identity.jurisdiction && 'scheme jurisdiction',
      paye &&
        (line.basic_pay == null || line.gross_pay == null) &&
        'approved basic and gross pay allocation',
      line.eligible_pay == null && 'locked eligible pay',
    ].filter(Boolean);
    if (missing.length) {
      problems.set(person, `${person}: ${missing.join(', ')}`);
      continue;
    }

    const otherEmployee = ownerByIdentifier.get(identifier!);
    if (otherEmployee != null && otherEmployee !== line.employee_id) {
      problems.set(
        person,
        `${person}: filing identifier also belongs to another employee`,
      );
      continue;
    }
    ownerByIdentifier.set(identifier!, line.employee_id);
    const key = JSON.stringify([
      line.employee_id,
      period,
      paye ? identity.jurisdiction : null,
    ]);
    const existing = result.get(key);
    if (
      existing &&
      (existing.identity.tin !== identity.tin ||
        existing.identity.membership !== identity.membership ||
        existing.identity.residency !== identity.residency ||
        existing.identity.employment !== identity.employment ||
        existing.identity.jurisdiction !== identity.jurisdiction)
    ) {
      problems.set(
        person,
        `${person}: filing identifiers or classifications vary during the filing period`,
      );
      continue;
    }
    const row = existing ?? {
      identity,
      line,
      period,
      basic: 0n,
      gross: 0n,
      eligible: 0n,
      benefits: 0n,
      deductions: 0n,
      employee: 0n,
      employer: 0n,
    };
    row.basic += Money.toCents(line.basic_pay ?? undefined);
    row.gross += Money.toCents(line.gross_pay ?? undefined);
    row.eligible += Money.toCents(line.eligible_pay);
    row.benefits =
      row.benefits == null || line.non_cash_benefits == null
        ? null
        : row.benefits + Money.toCents(line.non_cash_benefits);
    row.deductions =
      row.deductions == null || line.pretax_deductions == null
        ? null
        : row.deductions + Money.toCents(line.pretax_deductions);
    row.employee += Money.toCents(line.employee_amount);
    row.employer += Money.toCents(line.employer_amount);
    result.set(key, row);
  }
  if (problems.size) {
    throw new ConflictException(
      `Complete filing details for ${problems.size} employee(s). ${[...problems.values()].slice(0, 8).join('; ')}.`,
    );
  }
  return [...result.values()].sort(
    (a, b) =>
      a.period.localeCompare(b.period) ||
      a.line.employee_number!.localeCompare(b.line.employee_number!),
  );
}

function payeValues({
  identity,
  line,
  basic,
  gross,
  eligible,
  benefits,
  deductions,
  employee,
}: FilingRow) {
  return [
    line.employee_name,
    line.employee_number,
    identity.tin,
    identity.employment,
    identity.residency,
    identity.jurisdiction,
    identity.membership,
    excelAmount(basic),
    excelAmount(gross - basic),
    excelAmount(gross),
    benefits == null ? null : excelAmount(benefits),
    deductions == null ? null : excelAmount(deductions),
    excelAmount(eligible),
    excelAmount(employee),
  ];
}

function pensionValues({
  identity,
  line,
  period,
  eligible,
  employee,
  employer,
}: FilingRow) {
  return [
    period,
    line.employee_name,
    line.employee_number,
    identity.membership,
    excelAmount(eligible),
    excelAmount(employee),
    excelAmount(employer),
  ];
}

export function createFilingWorkbook(input: {
  rows: FilingRow[];
  employer: Omit<Employer, 'companyRegistrationNumber'>;
  kind: StatutoryFilingExportDto['kind'];
  month: string;
  runNo: string;
  registration?: FilingRegistration;
}) {
  const { rows, employer, kind, month, runNo, registration } = input;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = APP_NAME;
  const cover = sheet(workbook, 'Filing details', ['Field', 'Value']);
  cover.getColumn(2).width = 66;
  cover.addRows([
    [
      'Schedule',
      kind === 'PAYE'
        ? 'TRA PAYE supporting schedule'
        : `${registration!.fund} contribution supporting schedule`,
    ],
    ['Employer legal name', employer.name],
    ['Employer address', employer.address],
    ['Employer TIN', employer.tin],
    ['Employer phone', employer.phone],
    ['Employer email', employer.email],
    ...(registration
      ? [
          ['Fund employer registration', registration.registration_number],
          ['Fund region code', registration.region_code ?? ''],
        ]
      : []),
    [
      kind === 'CONTRIBUTION'
        ? 'Booked payroll period'
        : 'Salary payment month',
      month,
    ],
    ['Currency', 'TZS'],
    ['Verified statutory report', runNo],
    ...(kind === 'CONTRIBUTION'
      ? [
          [
            'Total contribution base',
            excelAmount(rows.reduce((sum, row) => sum + row.eligible, 0n)),
          ],
        ]
      : []),
    [
      'Employee amount',
      excelAmount(rows.reduce((sum, row) => sum + row.employee, 0n)),
    ],
    [
      'Employer amount',
      excelAmount(rows.reduce((sum, row) => sum + row.employer, 0n)),
    ],
    ['File purpose', 'Supporting schedule for the authority’s filing process.'],
    ...(kind === 'PAYE' &&
    rows.some((row) => row.benefits == null || row.deductions == null)
      ? [
          [
            'Split-payment figures',
            'Blank benefits or deduction cells require an approved allocation before transfer to the portal.',
          ],
        ]
      : []),
  ]);
  if (kind === 'PAYE') {
    const detail = sheet(workbook, 'PAYE employees', [
      'Employee name',
      'Payroll number',
      'Employee TIN',
      'Tax employment category',
      'Tax residency',
      'Payroll jurisdiction',
      'Social security membership number',
      'Basic pay',
      'Other cash earnings',
      'Gross cash pay',
      'Non-cash benefits',
      'Pre-tax statutory deductions',
      'Taxable pay',
      'PAYE withheld',
    ]);
    detail.addRows(rows.map(payeValues));
  } else if (kind === 'PENSION') {
    const detail = sheet(workbook, 'Fund members', [
      'Contribution month',
      'Member name',
      'Payroll number',
      'Fund membership number',
      'Pensionable pay',
      'Employee contribution',
      'Employer contribution',
      'Total contribution',
    ]);
    detail.addRows(
      rows.map((row) => [
        ...pensionValues(row),
        excelAmount(row.employee + row.employer),
      ]),
    );
  } else {
    const detail = sheet(workbook, 'Contribution schedule', [
      'Payroll month',
      'Employee name',
      'Payroll number',
      'Member or loan number',
      'Contribution base',
      'Employee amount',
      'Employer amount',
      'Total',
    ]);
    detail.addRows(
      rows.map((row) => [
        row.period,
        row.line.employee_name,
        row.line.employee_number,
        row.identity.membership,
        excelAmount(row.eligible),
        excelAmount(row.employee),
        excelAmount(row.employer),
        excelAmount(row.employee + row.employer),
      ]),
    );
  }
  return workbook;
}

@Injectable()
export class StatutoryFilingExportService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AnalyticsAuditService,
  ) {}

  async getEmployer(companyId: number) {
    const company = await this.dataSource
      .getRepository(Company)
      .findOneByOrFail({ id: companyId });
    const legal = readLegal(company.metadata);
    return {
      name: legal.legal_name ?? company.name,
      address: legal.address,
      tin: taxIdentificationDigits(legal.tin),
      phone: legal.phone,
      email: legal.email,
      companyRegistrationNumber: legal.registration_number,
      registrations: registrations(company),
    };
  }

  async setup(actor: AuthenticatedUser) {
    const { companyId } = companyPermissionDecision(
      actor,
      [['payroll:config', PAYROLL_RUN_EXPORT]],
      'company',
    );
    const employer = await this.getEmployer(companyId);
    return {
      legal_name: employer.name,
      has_address: Boolean(employer.address),
      has_tin: Boolean(employer.tin),
      registrations: employer.registrations,
    };
  }

  async saveRegistration(
    actor: AuthenticatedUser,
    dto: StatutoryFundRegistrationDto,
  ) {
    const { companyId } = companyPermissionDecision(
      actor,
      [['payroll:config']],
      'company',
    );
    const { scheme_code, fund } = dto;
    if ((scheme_code === 'SDL_ZNZ') !== (fund === 'SDL_ZNZ'))
      throw new BadRequestException(
        'Select Zanzibar SDL for the Zanzibar levy scheme.',
      );
    const registration_number = dto.registration_number.trim();
    if (!registration_number)
      throw new BadRequestException(
        'Enter the employer’s authority registration or account number.',
      );
    const saved = await this.dataSource.transaction(async (manager) => {
      const scheme = await manager.getRepository(StatutoryScheme).findOneBy({
        companyId,
        code: scheme_code,
        schemeType: registrationSchemeType(fund),
      });
      if (!scheme)
        throw new NotFoundException(
          'No payroll scheme matches this authority and scheme code.',
        );
      const companies = manager.getRepository(Company);
      const company = await companies.findOneOrFail({
        where: { id: companyId },
        lock: { mode: 'pessimistic_write' },
      });
      const current = registrations(company);
      const updated = {
        fund,
        registration_number,
        region_code: dto.region_code?.trim() || undefined,
        employer_vote_number:
          fund === 'PSSSF'
            ? dto.employer_vote_number === undefined
              ? current[scheme_code]?.employer_vote_number
              : dto.employer_vote_number?.trim() || undefined
            : undefined,
      };
      company.metadata = {
        ...company.metadata,
        payroll_filing_registrations: {
          ...current,
          [scheme_code]: updated,
        },
      };
      await companies.save(company);
      return updated;
    });
    await this.audit.log({
      actor,
      action: 'analytics.statutory_report.fund_registration_saved',
      resourceType: 'STATUTORY_REPORT',
      resourceCode: scheme_code,
      metadata: { fund },
      sensitivity: AnalyticsSensitivityEnum.HIGHLY_RESTRICTED,
    });
    return saved;
  }

  private async filingRun(actor: AuthenticatedUser, id: string) {
    const { companyId } = companyPermissionDecision(
      actor,
      [
        ['analytics:statutory-reports'],
        ['analytics:exports'],
        ['payroll:runs-read'],
        [PAYROLL_RUN_EXPORT],
      ],
      'company',
    );
    if (!isStatutoryReportId(id))
      throw new NotFoundException('Statutory report not found.');
    const run = await this.dataSource
      .getRepository(StatutoryReportRun)
      .findOneBy({ id, companyId });
    if (!run) throw new NotFoundException('Statutory report not found.');
    if (
      run.status !== 'GENERATED' ||
      run.snapshot.export_details_version !== 1
    ) {
      throw new ConflictException(
        'Generate a complete statutory report with the current filing details.',
      );
    }
    return run;
  }

  private async archivedPaye(run: StatutoryReportRun, month: string) {
    const [file] = await this.dataSource.query<
      { filename: string; file_bytes: Buffer; file_hash: string }[]
    >(
      `SELECT filename,file_bytes,file_hash FROM analytics.paye_filing_workbooks
       WHERE (company_id,report_id,filing_month)=($1,$2,$3)`,
      [run.companyId, run.id, month],
    );
    if (!file) return null;
    if (digest(file.file_bytes) !== file.file_hash)
      throw new ConflictException(
        'The archived PAYE workbook failed its integrity check.',
      );
    return { filename: file.filename, buffer: file.file_bytes };
  }

  private filingFileKey(
    run: StatutoryReportRun,
    selection: string,
    dto: StatutoryFilingExportDto,
  ) {
    return [
      run.companyId,
      run.id,
      selection,
      dto.kind === 'PAYE' ? '' : (dto.scheme_code ?? ''),
      dto.layout ?? 'SUPPORTING',
    ];
  }

  private async archivedFile(key: (string | number)[]) {
    const [file] = await this.dataSource.query<
      { id: string; filename: string; file_bytes: Buffer; file_hash: string }[]
    >(
      `
      SELECT id,filename,file_bytes,file_hash FROM analytics.payroll_filing_files
      WHERE (company_id,report_id,filing_period,scheme_code,layout)=($1,$2,$3,$4,$5)
    `,
      key,
    );
    if (!file) return null;
    if (digest(file.file_bytes) !== file.file_hash)
      throw new ConflictException(
        'The archived filing workbook failed its integrity check.',
      );
    return { id: file.id, filename: file.filename, buffer: file.file_bytes };
  }

  private async archiveFile(
    key: (string | number)[],
    file: { filename: string; buffer: Buffer },
  ) {
    const [saved] = await this.dataSource.query<{ id: string }[]>(
      `
      INSERT INTO analytics.payroll_filing_files(company_id,report_id,filing_period,scheme_code,layout,filename,file_hash,file_bytes)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id
    `,
      [...key, file.filename, digest(file.buffer), file.buffer],
    );
    const result = saved
      ? { ...file, id: saved.id }
      : await this.archivedFile(key);
    if (!result)
      throw new ConflictException(
        'The filing workbook could not be archived. Retry the export.',
      );
    return result;
  }

  async receipts(actor: AuthenticatedUser, id: string) {
    const run = await this.filingRun(actor, id);
    return this.dataSource.query<
      {
        filing_period: string;
        scheme_code: string;
        authority: string;
        authority_reference: string;
        submitted_on: string;
        outcome: string;
        outcome_evidence: string | null;
        file_hash: string | null;
      }[]
    >(
      `SELECT r.filing_period,r.scheme_code,r.authority,r.authority_reference,r.submitted_on::text,
        r.outcome,r.outcome_evidence,f.file_hash
      FROM analytics.statutory_filing_receipts r LEFT JOIN analytics.payroll_filing_files f ON f.id=r.filing_file_id
      WHERE (r.report_id,r.company_id)=($1,$2) ORDER BY r.submitted_on DESC,r.recorded_at DESC`,
      [id, run.companyId],
    );
  }

  async recordReceipt(
    actor: AuthenticatedUser,
    id: string,
    dto: StatutoryFilingReceiptDto,
  ) {
    const { membershipId } = companyPermissionDecision(
      actor,
      [['payroll:payments-confirm']],
      'company',
    );
    const run = await this.filingRun(actor, id);
    const { selection, from, to } = filingSelection(run, dto);
    const schemeCode = dto.kind === 'PAYE' ? '' : dto.scheme_code;
    const expectedPolicy =
      dto.kind === 'CONTRIBUTION'
        ? CONTRIBUTION_FILING_SOURCE_POLICY
        : STATUTORY_FILING_SOURCE_POLICY;
    if (
      run.snapshot.source_policy !== expectedPolicy ||
      schemeCode === undefined ||
      !filingLines(run, dto, from, to).length
    ) {
      throw new BadRequestException(
        'Choose a filing schedule included in this report.',
      );
    }
    const employer = schemeCode ? await this.getEmployer(run.companyId) : null;
    const authority = schemeCode
      ? employer?.registrations[schemeCode]?.fund
      : 'TRA-PAYE';
    const reference = dto.authority_reference.trim();
    if (
      !authority ||
      (schemeCode === 'SDL_ZNZ' && authority !== 'SDL_ZNZ') ||
      (dto.year && authority !== 'WCF') ||
      !reference ||
      dto.submitted_on > payrollBusinessDate()
    ) {
      throw new BadRequestException(
        'Enter an authority registration, a receipt reference and a submission date through today.',
      );
    }
    const outcome = dto.outcome ?? 'SUBMITTED';
    const outcomeEvidence = dto.outcome_evidence?.trim() || null;
    if (outcome !== 'SUBMITTED' && !outcomeEvidence)
      throw new BadRequestException(
        'Enter the authority evidence for the filing outcome.',
      );
    const key = this.filingFileKey(run, selection, dto);
    let file = dto.outcome ? await this.archivedFile(key) : null;
    if (
      !file &&
      dto.outcome &&
      dto.kind === 'PAYE' &&
      dto.layout === 'TEMPLATE'
    ) {
      const legacy = await this.archivedPaye(run, selection);
      if (legacy) file = await this.archiveFile(key, legacy);
    }
    if (dto.outcome && !file)
      throw new ConflictException(
        'Download the selected filing workbook before recording its outcome.',
      );
    const receiptValues = [
      id,
      run.companyId,
      selection,
      schemeCode,
      authority,
      reference,
      dto.submitted_on,
      membershipId,
      file?.id ?? null,
      outcome,
      outcomeEvidence,
    ];
    let [saved] = await this.dataSource.query<{ submitted_on: string }[]>(
      `INSERT INTO analytics.statutory_filing_receipts
      (report_id,company_id,filing_period,scheme_code,authority,authority_reference,submitted_on,recorded_by,filing_file_id,outcome,outcome_evidence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING submitted_on::text`,
      receiptValues,
    );
    if (!saved && outcome !== 'SUBMITTED') {
      [saved] = await this.dataSource.query<{ submitted_on: string }[]>(
        `
        UPDATE analytics.statutory_filing_receipts SET
          outcome=$10,outcome_evidence=$11,filing_file_id=$9,recorded_by=$8,recorded_at=now()
        WHERE (report_id,company_id,filing_period,scheme_code,authority,authority_reference,submitted_on)=($1,$2,$3,$4,$5,$6,$7)
          AND outcome='SUBMITTED' AND (filing_file_id IS NULL OR filing_file_id=$9)
        RETURNING submitted_on::text
      `,
        receiptValues,
      );
    }
    if (!saved) {
      const [existing] = await this.dataSource.query<
        {
          submitted_on: string;
          outcome: string;
          outcome_evidence: string | null;
          filing_file_id: string | null;
        }[]
      >(
        `SELECT submitted_on::text,outcome,outcome_evidence,filing_file_id
        FROM analytics.statutory_filing_receipts WHERE report_id=$1 AND company_id=$2 AND filing_period=$3
          AND scheme_code=$4 AND authority=$5 AND authority_reference=$6`,
        [id, run.companyId, selection, schemeCode, authority, reference],
      );
      if (
        existing?.submitted_on !== dto.submitted_on ||
        (dto.outcome &&
          (existing.outcome !== outcome ||
            existing.outcome_evidence !== outcomeEvidence ||
            existing.filing_file_id !== file?.id))
      )
        throw new ConflictException(
          'This authority receipt is already recorded with other filing details.',
        );
    }
    await this.audit.log({
      actor,
      action: 'analytics.statutory_report.filing_receipt_recorded',
      resourceType: 'STATUTORY_REPORT',
      resourceCode: authority,
      sensitivity: AnalyticsSensitivityEnum.HIGHLY_RESTRICTED,
      metadata: {
        runId: id,
        filingPeriod: selection,
        outcome,
        filingFileId: file?.id,
      },
    });
    return {
      filing_period: selection,
      scheme_code: schemeCode,
      authority,
      authority_reference: reference,
      submitted_on: dto.submitted_on,
      outcome,
      outcome_evidence: outcomeEvidence,
      file_hash: file ? digest(file.buffer) : null,
    };
  }

  async download(
    actor: AuthenticatedUser,
    id: string,
    dto: StatutoryFilingExportDto,
  ) {
    const run = await this.filingRun(actor, id);
    const { companyId } = run;
    const { selection, from, to } = filingSelection(run, dto);
    const archivePayeTemplate =
      dto.kind === 'PAYE' &&
      dto.layout === 'TEMPLATE' &&
      ['PAYE', 'PAYE_PENSION'].includes(run.reportCode);
    const key = this.filingFileKey(run, selection, dto);
    if (dto.archive) {
      const archived =
        (await this.archivedFile(key)) ??
        (archivePayeTemplate ? await this.archivedPaye(run, selection) : null);
      if (!archived)
        throw new NotFoundException(
          'No workbook has been archived for this filing selection.',
        );
      await this.audit.log({
        actor,
        action: archivePayeTemplate
          ? 'analytics.statutory_report.paye_archive_downloaded'
          : 'analytics.statutory_report.filing_archive_downloaded',
        resourceType: 'STATUTORY_REPORT',
        resourceCode: run.reportCode,
        sensitivity: AnalyticsSensitivityEnum.HIGHLY_RESTRICTED,
        metadata: { runId: id, filingPeriod: selection },
      });
      return { filename: archived.filename, buffer: archived.buffer };
    }
    const period = statutoryFilingPeriod({
      report_code: run.reportCode,
      date_from: run.periodFrom,
      date_to: run.periodTo,
    });
    const byContribution = dto.kind === 'CONTRIBUTION';
    if (period.bookedContributions !== byContribution) {
      throw new BadRequestException(
        'Select a report matching the filing schedule.',
      );
    }
    if (byContribution && dto.layout) {
      throw new BadRequestException(
        'This authority export is available as a supporting schedule.',
      );
    }
    const source = await loadStatutoryFilingSource(
      this.dataSource,
      companyId,
      period,
    );
    if (digest(JSON.stringify(source)) !== run.sourceHash)
      throw new ConflictException(
        'Payroll payment evidence or statutory corrections changed. Generate the statutory report again.',
      );
    const priorArchive = await this.archivedFile(key);
    if (priorArchive)
      return { filename: priorArchive.filename, buffer: priorArchive.buffer };
    if (archivePayeTemplate) {
      const archived = await this.archivedPaye(run, selection);
      if (archived) {
        const saved = await this.archiveFile(key, archived);
        return { filename: saved.filename, buffer: saved.buffer };
      }
    }
    const pension = dto.kind === 'PENSION';
    const lines = filingLines(run, dto, from, to);
    if (!lines.length)
      throw new BadRequestException(
        'The verified report has no matching employee records in this filing period.',
      );
    if (lines.some(({ currency }) => currency !== 'TZS'))
      throw new ConflictException(
        'The filing schedule requires verified TZS amounts. Reconcile any foreign-currency entries before export.',
      );
    const verified = [
      ...new Set(lines.map((line) => line.payment_date.slice(0, 7))),
    ].reduce(
      (total, month) => {
        const amounts = verifyMonthlyAmounts(
          run.snapshot,
          lines.filter((line) => line.payment_date.startsWith(month)),
          month,
        );
        return {
          employee: total.employee + amounts.employee,
          employer: total.employer + amounts.employer,
        };
      },
      { employee: 0n, employer: 0n },
    );
    const employer = await this.getEmployer(companyId);
    if (!employer.address || (dto.kind === 'PAYE' && !employer.tin))
      throw new ConflictException(
        'Complete the company legal address and, for PAYE, the employer TIN in Company Legal Details.',
      );
    const registration =
      dto.kind !== 'PAYE'
        ? employer.registrations[dto.scheme_code ?? '']
        : undefined;
    if (dto.scheme_code === 'SDL_ZNZ' && registration?.fund !== 'SDL_ZNZ')
      throw new ConflictException(
        'Verify and save the employer registration for Zanzibar SDL.',
      );
    if (
      dto.kind !== 'PAYE' &&
      (!registration ||
        (pension
          ? !fundCodes.has(registration.fund)
          : !(registration.fund in contributionAuthorities)) ||
        lines.some(
          (line) =>
            line.scheme_type !== registrationSchemeType(registration.fund),
        ) ||
        !registration.registration_number)
    ) {
      throw new ConflictException(
        'Save the employer registration for this scheme before exporting.',
      );
    }
    if (dto.year && registration?.fund !== 'WCF') {
      throw new BadRequestException(
        'The annual earnings supporting schedule is available for WCF.',
      );
    }

    const employeeIds = [...new Set(lines.map((line) => line.employee_id))];
    const schemeCodes = [...new Set(lines.map((line) => line.scheme_code))];
    const [identifications, taxDetails, memberships, schemes] =
      await Promise.all([
        dto.kind !== 'PAYE'
          ? Promise.resolve<EmployeeIdentification[]>([])
          : this.dataSource.getRepository(EmployeeIdentification).find({
              where: {
                employee_id: In(employeeIds),
                employee: { company_id: companyId },
                identification_type: IdentificationTypeEnum.TAX_ID,
                is_verified: true,
              },
              order: { is_primary: 'DESC', id: 'DESC' },
            }),
        dto.kind !== 'PAYE'
          ? Promise.resolve<EmployeeTaxDetails[]>([])
          : this.dataSource
              .getRepository(EmployeeTaxDetails)
              .findBy({ companyId, employeeId: In(employeeIds) }),
        this.dataSource
          .getRepository(EmployeeStatutoryMembership)
          .findBy({ companyId, employeeId: In(employeeIds) }),
        dto.kind !== 'PAYE'
          ? Promise.resolve<StatutoryScheme[]>([])
          : this.dataSource
              .getRepository(StatutoryScheme)
              .findBy({ companyId, code: In(schemeCodes) }),
      ]);
    const idsByEmployee = recordsByEmployee(
      identifications,
      (record) => record.employee_id,
    );
    const taxesByEmployee = recordsByEmployee(
      taxDetails,
      (record) => record.employeeId,
    );
    const membershipsByEmployee = recordsByEmployee(
      memberships,
      (record) => record.employeeId,
    );
    const jurisdictionByScheme = new Map(
      schemes.map((scheme) => [scheme.code, scheme.jurisdictionCode]),
    );
    const rows = groupFilingRows(lines, dto.kind, (line) => {
      const identityDate =
        dto.kind === 'PAYE' ? line.payment_date : line.contribution_date;
      const tin = idsByEmployee
        .get(line.employee_id)
        ?.find(
          (record) =>
            coversEmployeeDate(
              record.issue_date,
              record.expiry_date,
              identityDate,
            ) && taxIdentificationDigits(record.identification_number),
        );
      const tax = (taxesByEmployee.get(line.employee_id) ?? []).filter(
        (record) =>
          coversEmployeeDate(
            record.effectiveFrom,
            record.effectiveTo,
            identityDate,
          ),
      );
      const allowedSchemes =
        dto.kind !== 'PAYE' ? [line.scheme_code] : line.pension_scheme_codes;
      const memberNumbers = new Set(
        (membershipsByEmployee.get(line.employee_id) ?? [])
          .filter(
            (record) =>
              allowedSchemes.includes(record.schemeCode) &&
              (!byContribution ||
                Boolean(record.verifiedAt && record.verificationReference)) &&
              coversEmployeeDate(
                record.effectiveFrom,
                record.effectiveTo,
                identityDate,
              ),
          )
          .map((record) => record.membershipNumber?.trim())
          .filter(Boolean),
      );
      const jurisdiction = jurisdictionByScheme.get(line.scheme_code);
      return {
        tin: taxIdentificationDigits(tin?.identification_number),
        employment: tax.length === 1 ? tax[0].employmentTaxCategory : null,
        residency: tax.length === 1 ? tax[0].taxResidencyCode : null,
        membership: memberNumbers.size === 1 ? [...memberNumbers][0]! : null,
        jurisdiction: jurisdiction ?? null,
      };
    });
    const details = {
      employer,
      registration,
      month: selection,
      runNo: run.runNo,
    };
    const useTemplate = dto.layout === 'TEMPLATE';
    const workbook = useTemplate
      ? await createFilingTemplateWorkbook({
          ...details,
          rows: rows.map(pension ? pensionValues : payeValues),
          verifiedAmounts: pension
            ? [
                excelAmount(verified.employee),
                excelAmount(verified.employer),
                excelAmount(verified.employee + verified.employer),
              ]
            : [
                excelAmount(
                  lines.reduce(
                    (sum, line) =>
                      sum + Money.toCents(line.gross_pay ?? undefined),
                    0n,
                  ),
                ),
                excelAmount(
                  lines.reduce(
                    (sum, line) =>
                      sum + Money.toCents(line.eligible_pay ?? undefined),
                    0n,
                  ),
                ),
                excelAmount(verified.employee),
              ],
        })
      : createFilingWorkbook({ ...details, rows, kind: dto.kind });
    const offCycle =
      dto.kind === 'CONTRIBUTION'
        ? lines.filter((line) => line.final_settlement_id != null)
        : [];
    if (offCycle.length) {
      const worksheet = workbook.addWorksheet('Independent Final Settlements');
      worksheet.columns = [
        { header: 'Settlement ID', width: 18 },
        { header: 'Employee number', width: 20 },
        { header: 'Contribution date', width: 20 },
        { header: 'Scheme', width: 18 },
        { header: 'Eligible pay', width: 18, style: { numFmt: '#,##0.00' } },
        {
          header: 'Employee contribution',
          width: 25,
          style: { numFmt: '#,##0.00' },
        },
        {
          header: 'Employer contribution',
          width: 25,
          style: { numFmt: '#,##0.00' },
        },
        { header: 'Verified payment IDs', width: 26 },
      ];
      worksheet.getRow(1).font = { bold: true };
      for (const line of offCycle) {
        worksheet.addRow([
          line.final_settlement_id,
          line.employee_number,
          line.contribution_date,
          line.scheme_code,
          excelAmount(Money.toCents(line.eligible_pay)),
          excelAmount(Money.toCents(line.employee_amount)),
          excelAmount(Money.toCents(line.employer_amount)),
          line.settlement_ids.join(', '),
        ]);
      }
    }
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const authority = registration?.fund ?? 'TRA-PAYE';
    const filename = `${authority}-${selection}-${useTemplate ? 'filing-template' : 'supporting-schedule'}.xlsx`;
    const file = await this.archiveFile(key, { filename, buffer });
    await this.audit.log({
      actor,
      action: 'analytics.statutory_report.filing_exported',
      resourceType: 'STATUTORY_REPORT',
      resourceCode: authority,
      sensitivity: AnalyticsSensitivityEnum.HIGHLY_RESTRICTED,
      metadata: {
        runId: id,
        filingPeriod: selection,
        schemeCode: dto.scheme_code,
        records: rows.length,
        fileHash: digest(file.buffer),
        layout: useTemplate ? 'TEMPLATE_XLSX' : 'SUPPORTING_XLSX',
      },
    });
    return { filename: file.filename, buffer: file.buffer };
  }
}
