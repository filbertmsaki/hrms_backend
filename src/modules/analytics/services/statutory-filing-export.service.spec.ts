import { ConflictException, ForbiddenException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { Company } from '../../companies/entities/company.entity';
import { EmployeeIdentification } from '../../hr/employees/entities/employee-identification.entity';
import { EmployeeTaxDetails } from '../../hr/employees/entities/employee-tax-details.entity';
import { EmployeeStatutoryMembership } from '../../hr/payroll/entities/employee-payroll-enrollment.entities';
import { StatutoryScheme } from '../../hr/payroll/entities/statutory.entities';
import { StatutorySchemeTypeEnum as Scheme } from '../../hr/payroll/payroll.enums';
import { StatutoryReportRun } from '../entities/analytics.entities';
import {
  createFilingWorkbook,
  groupFilingRows,
  StatutoryFilingExportService,
} from './statutory-filing-export.service';
import type { FilingLine } from './statutory-filing-report';

const paye: FilingLine = {
  run_id: 6,
  period_id: 4,
  employee_id: 2,
  employee_number: 'E002',
  employee_name: 'Example Employee',
  payment_date: '2027-01-05',
  contribution_date: '2027-01-05',
  contribution_month: null,
  scheme_type: Scheme.INCOME_TAX,
  scheme_code: 'PAYE',
  scheme_name: 'PAYE',
  pension_scheme_codes: ['NSSF'],
  currency: 'TZS',
  basic_pay: '100.00',
  gross_pay: '150.05',
  eligible_pay: '135.05',
  employee_amount: '15.10',
  employer_amount: '0',
  non_cash_benefits: '0.00',
  pretax_deductions: '15.00',
  settlement_ids: [1],
  review_id: null,
  correction_id: null,
};
const identity = {
  tin: '012345678',
  employment: 'PRIMARY_EMPLOYMENT',
  residency: 'RESIDENT',
  jurisdiction: 'TZ_MAINLAND',
  membership: '00123456',
};
const employer = {
  name: 'Example Employer',
  address: 'Example Address',
  tin: '001123456',
  phone: null,
  email: null,
  registrations: {},
};

describe('statutory filing supporting schedules', () => {
  it('keeps each jurisdiction on its own row for the same employee and withholding month', () => {
    const rows = groupFilingRows(
      [paye, { ...paye, scheme_code: 'PAYE_ZNZ', employee_amount: '5.00' }],
      'PAYE',
      (line) => ({
        ...identity,
        jurisdiction:
          line.scheme_code === 'PAYE' ? 'TZ_MAINLAND' : 'TZ_ZANZIBAR',
      }),
    );
    expect(rows).toHaveLength(2);
    expect(
      rows.map((row) => [row.identity.jurisdiction, row.employee]),
    ).toEqual([
      ['TZ_MAINLAND', 1510n],
      ['TZ_ZANZIBAR', 500n],
    ]);
  });
  it('adds each employee’s verified run amounts once and keeps identifiers as strings', () => {
    const rows = groupFilingRows(
      [paye, { ...paye, run_id: 7, employee_amount: '0.00' }],
      'PAYE',
      () => identity,
    );
    expect(rows).toHaveLength(1);
    const workbook = createFilingWorkbook({
      rows,
      employer,
      kind: 'PAYE',
      month: '2027-01',
      runNo: 'STAT-1',
    });
    expect(workbook.getWorksheet('Filing details')?.getCell('B5').value).toBe(
      '001123456',
    );
    const sheet = workbook.getWorksheet('PAYE employees')!;
    expect(
      Array.from(
        { length: sheet.columnCount },
        (_, i) => sheet.getCell(2, i + 1).value,
      ),
    ).toEqual([
      'Example Employee',
      'E002',
      '012345678',
      'PRIMARY_EMPLOYMENT',
      'RESIDENT',
      'TZ_MAINLAND',
      '00123456',
      200,
      100.1,
      300.1,
      0,
      30,
      270.1,
      15.1,
    ]);
  });

  it('keeps pension contribution periods and employee/employer shares in the selected fund workbook', () => {
    const pension = {
      ...paye,
      scheme_code: 'NSSF',
      scheme_type: Scheme.PENSION,
      contribution_month: '2026-12',
      employer_amount: '4.90',
    };
    const rows = groupFilingRows([pension], 'PENSION', () => identity);
    const workbook = createFilingWorkbook({
      rows,
      employer,
      kind: 'PENSION',
      month: '2027-01',
      runNo: 'STAT-1',
      registration: { fund: 'NSSF', registration_number: '000011' },
    });
    const sheet = workbook.getWorksheet('Fund members')!;
    expect(
      Array.from(
        { length: sheet.columnCount },
        (_, i) => sheet.getCell(2, i + 1).value,
      ),
    ).toEqual([
      '2026-12',
      'Example Employee',
      'E002',
      '00123456',
      135.05,
      15.1,
      4.9,
      20,
    ]);
  });

  it('blocks missing verified identifiers and gross allocations without disclosing filing identifiers', () => {
    expect(() =>
      groupFilingRows([{ ...paye, gross_pay: null }], 'PAYE', () => ({
        ...identity,
        tin: null,
      })),
    ).toThrow(/E002: verified TIN, approved basic and gross pay allocation/);
    expect(() =>
      groupFilingRows(
        [paye, { ...paye, employee_id: 3, employee_number: 'E003' }],
        'PAYE',
        () => identity,
      ),
    ).toThrow(/E003: filing identifier also belongs to another employee/);
  });

  it('requires company export grants before reading a filing snapshot, and rejects reports needing review', async () => {
    const repo = {
      findOneBy: jest.fn().mockResolvedValue({ status: 'REVIEW_REQUIRED' }),
    };
    const dataSource = { getRepository: jest.fn().mockReturnValue(repo) };
    const service = new StatutoryFilingExportService(
      dataSource as never,
      {} as never,
    );
    const permissions = [
      'analytics:statutory-reports',
      'analytics:exports',
      'payroll:runs-read',
      'payroll:runs-export',
    ];
    const createActor = (scope: string) =>
      ({
        companyId: 9,
        companyMembershipId: 19,
        scope: 'company',
        permissions,
        grants: [{ permissions, scopes: [scope] }],
      }) as AuthenticatedUser;
    await expect(
      service.download(createActor('team'), '1', {
        kind: 'PAYE',
        month: '2027-01',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(dataSource.getRepository).not.toHaveBeenCalled();
    await expect(
      service.download(createActor('company'), '1', {
        kind: 'PAYE',
        month: '2027-01',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(repo.findOneBy).toHaveBeenCalledWith({ id: '1', companyId: 9 });
  });

  it('archives the generated PAYE workbook and verifies its checksum on download', async () => {
    let archived:
      | { id: string; filename: string; file_bytes: Buffer; file_hash: string }
      | undefined;
    const query = jest
      .fn()
      .mockImplementation(async (sql: string, args: unknown[]) => {
        if (sql.includes('INSERT INTO analytics.payroll_filing_files')) {
          archived = {
            id: '1',
            filename: args[5] as string,
            file_hash: args[6] as string,
            file_bytes: args[7] as Buffer,
          };
          return [{ id: archived.id }];
        }
        return sql.includes('SELECT id,filename,file_bytes,file_hash') &&
          archived
          ? [archived]
          : [];
      });
    const log = jest.fn();
    const permissions = [
      'analytics:statutory-reports',
      'analytics:exports',
      'payroll:runs-read',
      'payroll:runs-export',
    ];
    const actor = {
      companyId: 9,
      companyMembershipId: 19,
      scope: 'company',
      permissions,
      grants: [{ permissions, scopes: ['company'] }],
    } as AuthenticatedUser;
    const repositories = new Map<unknown, unknown>([
      [
        StatutoryReportRun,
        {
          findOneBy: jest.fn().mockResolvedValue({
            id: '1',
            companyId: 9,
            reportCode: 'PAYE',
            status: 'GENERATED',
            runNo: 'STAT-1',
            periodFrom: '2027-01-01',
            periodTo: '2027-01-31',
            sourceHash: createHash('sha256').update('[]').digest('hex'),
            snapshot: {
              export_details_version: 1,
              lines: [paye],
              monthly_totals: [{ ...paye, payment_month: '2027-01' }],
            },
          }),
        },
      ],
      [
        Company,
        {
          findOneByOrFail: jest
            .fn()
            .mockResolvedValue({
              name: employer.name,
              metadata: { legal: employer },
            }),
        },
      ],
      [
        EmployeeIdentification,
        {
          find: jest
            .fn()
            .mockResolvedValue([
              { employee_id: 2, identification_number: identity.tin },
            ]),
        },
      ],
      [
        EmployeeTaxDetails,
        {
          findBy: jest.fn().mockResolvedValue([
            {
              employeeId: 2,
              effectiveFrom: '2027-01-01',
              taxResidencyCode: identity.residency,
              employmentTaxCategory: identity.employment,
            },
          ]),
        },
      ],
      [
        EmployeeStatutoryMembership,
        { findBy: jest.fn().mockResolvedValue([]) },
      ],
      [
        StatutoryScheme,
        {
          findBy: jest
            .fn()
            .mockResolvedValue([
              { code: 'PAYE', jurisdictionCode: identity.jurisdiction },
            ]),
        },
      ],
    ]);
    const service = new StatutoryFilingExportService(
      {
        query,
        getRepository: (entity: unknown) => repositories.get(entity),
      } as never,
      { log } as never,
    );
    const selection = {
      kind: 'PAYE',
      month: '2027-01',
      layout: 'TEMPLATE',
    } as const;
    const original = await service.download(actor, '1', selection);
    expect(archived?.file_hash).toBe(
      createHash('sha256').update(original.buffer).digest('hex'),
    );
    query.mockClear();
    await expect(
      service.download(actor, '1', { ...selection, archive: 'yes' }),
    ).resolves.toEqual(original);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('analytics.payroll_filing_files'),
      [9, '1', '2027-01', '', 'TEMPLATE'],
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'analytics.statutory_report.paye_archive_downloaded',
      }),
    );
    query.mockResolvedValue([{ ...archived, file_hash: 'incorrect' }]);
    await expect(
      service.download(actor, '1', { ...selection, archive: 'yes' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('downloads a filled fund template from the verified report and rejects stale evidence', async () => {
    const source = [{ run_id: 6 }];
    const line = {
      ...paye,
      scheme_code: 'PUBLIC_PENSION',
      scheme_type: Scheme.PENSION,
      contribution_date: '2026-12-31',
      contribution_month: '2026-12',
      employer_amount: '4.90',
    };
    const repositories = new Map<unknown, unknown>([
      [
        StatutoryReportRun,
        {
          findOneBy: jest.fn().mockResolvedValue({
            runNo: 'STAT-1',
            status: 'GENERATED',
            reportCode: 'PENSION',
            periodFrom: '2027-01-01',
            periodTo: '2027-01-31',
            sourceHash: createHash('sha256')
              .update(JSON.stringify(source))
              .digest('hex'),
            snapshot: {
              export_details_version: 1,
              lines: [line],
              monthly_totals: [{ ...line, payment_month: '2027-01' }],
            },
          }),
        },
      ],
      [
        Company,
        {
          findOneByOrFail: jest.fn().mockResolvedValue({
            name: employer.name,
            metadata: {
              legal: { address: employer.address, tin: employer.tin },
              payroll_filing_registrations: {
                PUBLIC_PENSION: {
                  fund: 'PSSSF',
                  registration_number: '00011',
                  employer_vote_number: '008',
                },
              },
            },
          }),
        },
      ],
      [
        EmployeeStatutoryMembership,
        {
          findBy: jest.fn().mockResolvedValue([
            {
              employeeId: line.employee_id,
              schemeCode: line.scheme_code,
              effectiveFrom: '2026-01-01',
              effectiveTo: '2026-12-31',
              membershipNumber: '00032',
            },
          ]),
        },
      ],
    ]);
    const dataSource = {
      getRepository: jest.fn((entity: unknown) => repositories.get(entity)),
      query: jest.fn().mockImplementation(async (sql: string) => {
        if (sql.includes('INSERT INTO analytics.payroll_filing_files'))
          return [{ id: '1' }];
        if (sql.includes('FROM analytics.payroll_filing_files')) return [];
        return source;
      }),
    };
    const audit = { log: jest.fn() };
    const service = new StatutoryFilingExportService(
      dataSource as never,
      audit as never,
    );
    const permissions = [
      'analytics:statutory-reports',
      'analytics:exports',
      'payroll:runs-read',
      'payroll:runs-export',
    ];
    const actor = {
      companyId: 9,
      companyMembershipId: 19,
      scope: 'company',
      permissions,
      grants: [{ permissions, scopes: ['company'] }],
    } as AuthenticatedUser;
    const request = {
      kind: 'PENSION',
      month: '2027-01',
      scheme_code: line.scheme_code,
      layout: 'TEMPLATE',
    } as const;
    const file = await service.download(actor, '1', request);
    expect(file.filename).toBe('PSSSF-2027-01-filing-template.xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.buffer as ExcelJS.Buffer);
    const cover = workbook.getWorksheet('Filing details')!;
    const details = workbook.getWorksheet('Fund members')!;
    expect(cover.getCell('C7').value).toBe(employer.name);
    expect(cover.getCell('C18').value).toBe('008');
    expect(cover.getCell('H9').value).toBe(20);
    expect(details.getCell('B7').value).toBe('2026-12');
    expect(details.getCell('E7').value).toBe('00032');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          layout: 'TEMPLATE_XLSX',
          records: 1,
        }),
      }),
    );

    dataSource.query.mockResolvedValue([]);
    await expect(service.download(actor, '1', request)).rejects.toThrow(
      /Generate the statutory report again/,
    );
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it('combines the verified WCF monthly totals in a closed-year schedule without employee membership numbers', async () => {
    const lines = ['2024-01', '2024-02'].map((month) => ({
      ...paye,
      scheme_type: Scheme.WORKERS_COMPENSATION,
      scheme_code: 'WCF',
      scheme_name: 'Workers Compensation Fund',
      contribution_date: `${month}-28`,
      contribution_month: month,
      payment_date: `${month}-28`,
      payment_month: month,
      eligible_pay: '1000.00',
      employee_amount: '0.00',
      employer_amount: '5.00',
      ...(month === '2024-02' && {
        run_id: null,
        final_settlement_id: 82,
        settlement_ids: [83, 84],
      }),
    }));
    const repositories = new Map<unknown, unknown>([
      [
        StatutoryReportRun,
        {
          findOneBy: jest.fn().mockResolvedValue({
            companyId: 9,
            runNo: 'STAT-WCF',
            status: 'GENERATED',
            reportCode: 'CONTRIBUTIONS',
            periodFrom: '2024-01-01',
            periodTo: '2024-12-31',
            sourceHash: createHash('sha256').update('[]').digest('hex'),
            snapshot: {
              export_details_version: 1,
              lines,
              monthly_totals: lines,
            },
          }),
        },
      ],
      [
        Company,
        {
          findOneByOrFail: jest.fn().mockResolvedValue({
            name: employer.name,
            metadata: {
              legal: { address: employer.address },
              payroll_filing_registrations: {
                WCF: { fund: 'WCF', registration_number: '000011' },
              },
            },
          }),
        },
      ],
      [
        EmployeeStatutoryMembership,
        { findBy: jest.fn().mockResolvedValue([]) },
      ],
    ]);
    const permissions = [
      'analytics:statutory-reports',
      'analytics:exports',
      'payroll:runs-read',
      'payroll:runs-export',
    ];
    const actor = {
      companyId: 9,
      companyMembershipId: 19,
      scope: 'company',
      permissions,
      grants: [{ permissions, scopes: ['company'] }],
    } as AuthenticatedUser;
    const service = new StatutoryFilingExportService(
      {
        getRepository: (entity: unknown) => repositories.get(entity),
        query: jest
          .fn()
          .mockImplementation(async (sql: string) =>
            sql.includes('INSERT INTO analytics.payroll_filing_files')
              ? [{ id: '1' }]
              : [],
          ),
      } as never,
      { log: jest.fn() } as never,
    );
    const file = await service.download(actor, '1', {
      kind: 'CONTRIBUTION',
      year: 2024,
      scheme_code: 'WCF',
    });
    expect(file.filename).toBe('WCF-2024-supporting-schedule.xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.buffer as ExcelJS.Buffer);
    expect(
      workbook.getWorksheet('Contribution schedule')?.getColumn(1).values,
    ).toEqual([undefined, 'Payroll month', '2024-01', '2024-02']);
    expect(
      workbook.getWorksheet('Filing details')?.getColumn(2).values,
    ).toEqual(expect.arrayContaining([2000, 10, '000011']));
    const settlement = workbook.getWorksheet('Independent Final Settlements');
    expect(settlement?.getRow(2).values).toEqual([
      undefined,
      82,
      paye.employee_number,
      '2024-02-28',
      'WCF',
      1000,
      0,
      5,
      '83, 84',
    ]);
  });
});
