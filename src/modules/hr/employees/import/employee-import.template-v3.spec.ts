import ExcelJS from 'exceljs';
jest.mock('digest-fetch', () => ({
  __esModule: true,
  default: jest.fn(),
}));
import { EmployeeImportService } from './employee-import.service';
import { EmployeeImportBatch } from './entities/employee-import-batch.entity';
import { EmployeeImportRow } from './entities/employee-import-row.entity';
import { EmployeeImportBatchStatusEnum } from './enums/employee-import-batch-status.enum';
import { EmployeeImportModeEnum } from './enums/employee-import-mode.enum';
import { EmployeeImportRowStatusEnum } from './enums/employee-import-row-status.enum';
import { EmployeeImportActivationModeEnum } from './enums/employee-import-activation-mode.enum';
import { Employee } from '../entities/employee.entity';
import { EmploymentStatusEnum } from '../enums/employment-status.enum';
import { LeaveType } from '../../leave/entities/leave-type.entity';
import { LeaveBalanceAdjustmentModeEnum } from '../../leave/enums/leave-balance-adjustment-mode.enum';
import { LeaveBalanceAdjustmentSourceEnum } from '../../leave/enums/leave-balance-adjustment-source.enum';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';

/**
 * Regression tests for the v3 employee import template (December 2026):
 * one test per bug found in the audit, plus the decisions taken with it.
 */

type MockRepo = Record<string, jest.Mock>;

const createRepositoryMock = (): MockRepo => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
  findAndCount: jest.fn(),
  create: jest.fn((value: unknown) => value),
  save: jest.fn((value: unknown) => value),
  update: jest.fn().mockResolvedValue(undefined),
  createQueryBuilder: jest.fn(),
});

const TEMPLATE_HEADERS = [
  'First Name',
  'Middle Name',
  'Last Name',
  'Gender',
  'Date of Birth',
  'Nationality',
  'Email',
  'Phone Number',
  'Employee Number',
  'Hire Date',
  'Probation End Date',
  'Branch',
  'Department',
  'Position',
  'Employee Category',
  'Working Arrangement',
  'Contract Type',
  'Manager Employee Number',
  'Annual Leave Balance',
  'Sick Leave Balance',
];

const actor: AuthenticatedUser = {
  id: 9,
  email: 'hr@example.com',
  scope: 'company',
  userType: 'COMPANY_USER',
  companyId: 10,
  companyMembershipId: 33,
  roles: [],
  permissions: ['employees:change-status'],
};

function buildReferences(overrides: Record<string, unknown> = {}) {
  return {
    branches: [{ id: 1, code: 'HQ', name: 'Head Office', status: 'active' }],
    departments: [
      {
        id: 2,
        code: 'HR',
        name: 'Human Resources',
        branch_id: 1,
        status: 'active',
      },
    ],
    positions: [
      {
        id: 3,
        code: 'HRO',
        name: 'HR Officer',
        branch_id: 1,
        department_id: 2,
        status: 'active',
      },
    ],
    departmentPositionMappings: [],
    shifts: [],
    timetables: [],
    roles: [{ id: 7, name: 'EMPLOYEE', display_name: 'Employee' }],
    employees: [],
    companyUsers: [],
    users: [],
    annualLeaveType: { id: 70, code: 'ANNUAL', name: 'Annual Leave' },
    sickLeaveType: { id: 71, code: 'SICK', name: 'Sick Leave' },
    ...overrides,
  };
}

/** A complete, valid row in template order; override cells by header. */
function templateRow(overrides: Record<string, unknown> = {}): unknown[] {
  const base: Record<string, unknown> = {
    'First Name': 'Jane',
    'Middle Name': '',
    'Last Name': 'Doe',
    Gender: 'Female',
    'Date of Birth': '14/02/1990',
    Nationality: 'Tanzanian',
    Email: 'jane.doe@example.com',
    'Phone Number': '+255712345678',
    'Employee Number': 'EMP-0017',
    'Hire Date': '01/03/2021',
    'Probation End Date': '',
    Branch: 'HQ',
    Department: 'HR',
    Position: 'HRO',
    'Employee Category': '',
    'Working Arrangement': '',
    'Contract Type': '',
    'Manager Employee Number': '',
    'Annual Leave Balance': '',
    'Sick Leave Balance': '',
    ...overrides,
  };
  return TEMPLATE_HEADERS.map((header) => base[header] ?? null);
}

async function buildWorkbook(
  headers: unknown[],
  rows: unknown[][],
  configure?: (sheet: ExcelJS.Worksheet) => void,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Employees');
  sheet.addRow(headers);
  rows.forEach((row) => sheet.addRow(row));
  configure?.(sheet);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function xlsxFile(buffer: Buffer, name = 'employees.xlsx') {
  return {
    originalname: name,
    mimetype: name.endsWith('.csv')
      ? 'text/csv'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    size: buffer.length,
    buffer,
  };
}

describe('EmployeeImportService (v3 template regressions)', () => {
  let service: EmployeeImportService;
  let usersService: { ensureEmployeeImportAccount: jest.Mock };
  let leaveBalanceService: {
    ensureBalanceForEmployee: jest.Mock;
    resolvePolicyAssignment: jest.Mock;
    effectiveAccrual: jest.Mock;
    cycleForDate: jest.Mock;
    maximumAccumulationDays: jest.Mock;
  };
  let leaveBalanceLedgerService: { applyManualAdjustment: jest.Mock };
  let employeeAssignmentService: { changeAssignment: jest.Mock };
  let employeeRepository: MockRepo;
  let rowRepository: MockRepo;
  let batchRepository: MockRepo;
  /** The validated rows handed to persistPreviewBatch by the last preview. */
  let previewRows: Array<{
    normalizedData: Record<string, unknown>;
    errors: string[];
    warnings: string[];
  }>;

  const internals = () => service as any;

  beforeEach(() => {
    usersService = {
      ensureEmployeeImportAccount: jest.fn().mockResolvedValue({
        action: 'CREATED',
        user: { id: 41 },
        membership: { id: 18 },
      }),
    };
    leaveBalanceService = {
      ensureBalanceForEmployee: jest.fn().mockResolvedValue({ id: 501 }),
      resolvePolicyAssignment: jest
        .fn()
        .mockResolvedValue({ policy: { id: 5 } }),
      effectiveAccrual: jest
        .fn()
        .mockReturnValue({ leave_year_type: 'custom' }),
      cycleForDate: jest.fn().mockReturnValue({ label: '2025' }),
      maximumAccumulationDays: jest.fn().mockReturnValue(40),
    };
    leaveBalanceLedgerService = {
      applyManualAdjustment: jest.fn().mockResolvedValue(undefined),
    };
    employeeAssignmentService = {
      changeAssignment: jest.fn().mockResolvedValue(undefined),
    };
    employeeRepository = createRepositoryMock();
    rowRepository = createRepositoryMock();
    batchRepository = createRepositoryMock();

    service = new EmployeeImportService(
      {} as never,
      batchRepository as never,
      rowRepository as never,
      createRepositoryMock() as never,
      employeeRepository as never,
      createRepositoryMock() as never,
      createRepositoryMock() as never,
      createRepositoryMock() as never,
      createRepositoryMock() as never,
      createRepositoryMock() as never,
      createRepositoryMock() as never,
      createRepositoryMock() as never,
      createRepositoryMock() as never,
      createRepositoryMock() as never,
      {} as never,
      {} as never,
      usersService as never,
      {} as never,
      {} as never,
      {
        get: jest.fn((_key: string, defaultValue?: unknown) => defaultValue),
      } as never,
      { grantAccess: jest.fn().mockResolvedValue(undefined) } as never,
      employeeAssignmentService as never,
      leaveBalanceService as never,
      leaveBalanceLedgerService as never,
    );

    jest.spyOn(internals(), 'findDefaultEmployeeRole').mockReturnValue({
      id: 7,
      name: 'EMPLOYEE',
      display_name: 'Employee',
      company_id: 10,
    });
    jest
      .spyOn(internals(), 'getRequiredDefaultEmployeeRole')
      .mockResolvedValue({ id: 7, name: 'EMPLOYEE' });
    jest.spyOn(internals(), 'getTodayIsoDate').mockReturnValue('2026-12-18');
    jest
      .spyOn(internals(), 'applyActorBranchValidation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(internals(), 'persistPreviewBatch')
      .mockImplementation((...args: unknown[]) => {
        const rows = args[4] as typeof previewRows;
        previewRows = rows;
        return Promise.resolve({
          batch: {
            batchId: 'IMPORT-TEST',
            status: EmployeeImportBatchStatusEnum.PREVIEW_READY,
            importMode: EmployeeImportModeEnum.CREATE_ONLY,
            totalRows: rows.length,
            metadata: {},
            rows: [],
          },
          previewToken: 'token',
        });
      });
  });

  async function preview(
    buffer: Buffer,
    options: {
      references?: Record<string, unknown>;
      dto?: Record<string, unknown>;
      fileName?: string;
    } = {},
  ) {
    jest
      .spyOn(internals(), 'loadReferenceData')
      .mockResolvedValue(buildReferences(options.references));
    return service.previewImport(
      10,
      xlsxFile(buffer, options.fileName),
      options.dto ?? {},
      actor,
    );
  }

  function validateRow(
    values: Record<string, unknown>,
    dto: Record<string, unknown> = {},
    references: Record<string, unknown> = {},
    importingActor = actor,
  ) {
    return internals().validatePreviewRow(
      10,
      2,
      values,
      dto,
      buildReferences(references),
      importingActor,
    ) as {
      errors: string[];
      warnings: string[];
      issues: Array<{ field: string; column?: string; message: string }>;
      previewStatus: string;
      normalizedData: Record<string, unknown>;
      userAccount: { action: string; loginIdentifier: string | null };
    };
  }

  const validRow = (overrides: Record<string, unknown> = {}) => ({
    first_name: 'Jane',
    last_name: 'Doe',
    gender: 'Female',
    email: 'jane.doe@example.com',
    employment_date: '01/03/2021',
    branch_code: 'HQ',
    department_code: 'HR',
    position_code: 'HRO',
    ...overrides,
  });

  describe('template', () => {
    async function loadTemplate() {
      jest
        .spyOn(internals(), 'loadReferenceData')
        .mockResolvedValue(buildReferences());
      const result = await service.downloadTemplate(10, actor);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(result.buffer as never);
      return workbook;
    }

    it('accepts its company workbook and rejects a foreign workbook before saving a preview', async () => {
      const workbook = await loadTemplate();
      const issuer = workbook.getWorksheet('Import company')!;
      expect(issuer.getCell('B1').value).toBe(10);
      workbook.getWorksheet('Employees')!.getRow(2).values = templateRow();
      await expect(
        preview(Buffer.from(await workbook.xlsx.writeBuffer())),
      ).resolves.toBeDefined();
      issuer.getCell('B1').value = 11;
      await expect(
        preview(Buffer.from(await workbook.xlsx.writeBuffer())),
      ).rejects.toThrow(
        'This employee workbook was issued for another company',
      );
    });

    it('uses Title Case headers in personal → job → leave order', async () => {
      const workbook = await loadTemplate();
      const sheet = workbook.getWorksheet('Employees')!;
      const headers = TEMPLATE_HEADERS.map(
        (_, index) => sheet.getRow(1).getCell(index + 1).text,
      );

      expect(headers).toEqual(TEMPLATE_HEADERS);
      expect(sheet.getRow(1).getCell(TEMPLATE_HEADERS.length + 1).text).toBe(
        '',
      );
      expect(workbook.getWorksheet('Access Devices')).toBeUndefined();
      expect(workbook.getWorksheet('Instructions')).toBeDefined();
      const contractTypeColumn = TEMPLATE_HEADERS.indexOf('Contract Type') + 1;
      expect(
        sheet.getRow(2).getCell(contractTypeColumn).dataValidation,
      ).toEqual(
        expect.objectContaining({ type: 'list', formulae: ['=ContractTypes'] }),
      );
      for (const header of ['Annual Leave Balance', 'Sick Leave Balance']) {
        const column = TEMPLATE_HEADERS.indexOf(header) + 1;
        expect(sheet.getRow(2).getCell(column).dataValidation).toEqual(
          expect.objectContaining({
            type: 'decimal',
            operator: 'between',
            formulae: [-365, 365],
            allowBlank: true,
          }),
        );
      }
      const lists = workbook.getWorksheet('Lists')!;
      expect([2, 3, 4].map((row) => lists.getCell(row, 4).text)).toEqual([
        'Permanent',
        'Fixed Term',
        'Specific Task',
      ]);
    }, 30000);

    it('formats code and number columns as Text so leading zeros survive', async () => {
      const workbook = await loadTemplate();
      const sheet = workbook.getWorksheet('Employees')!;
      const column = (header: string) => TEMPLATE_HEADERS.indexOf(header) + 1;

      for (const header of [
        'Phone Number',
        'Employee Number',
        'Manager Employee Number',
      ]) {
        expect(sheet.getRow(5).getCell(column(header)).numFmt).toBe('@');
      }
      for (const header of [
        'Date of Birth',
        'Hire Date',
        'Probation End Date',
      ]) {
        expect(sheet.getRow(5).getCell(column(header)).numFmt).toBe(
          'dd/mm/yyyy',
        );
      }
    }, 30000);

    it('writes the same headers in the CSV template', async () => {
      const result = await service.downloadTemplate(10, actor, true);
      const firstLine = result.buffer.toString('utf8').split(/\r?\n/)[0];
      expect(firstLine.replace(/^\uFEFF/, '').split(',')).toEqual(
        TEMPLATE_HEADERS,
      );
    });
  });

  describe('headers', () => {
    it('reads values by column position when a header cell is blank (no column shift)', async () => {
      const headers = [
        'First Name',
        null,
        'Last Name',
        ...TEMPLATE_HEADERS.slice(3),
      ];
      const row = templateRow({ 'Middle Name': 'IGNORED' });
      const buffer = await buildWorkbook(headers, [row]);

      const result = await preview(buffer);
      const stored = previewRows[0];

      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]).toEqual(
        expect.objectContaining({ status: 'READY_FOR_IMPORT' }),
      );
      expect(stored.normalizedData).toEqual(
        expect.objectContaining({
          first_name: 'Jane',
          last_name: 'Doe',
          gender: 'female',
          branch_code: 'HQ',
          department_code: 'HR',
          position_code: 'HRO',
          employment_date: '2021-03-01',
        }),
      );
      expect(stored.normalizedData.middle_name).toBeNull();
    });

    it('matches headers case-insensitively, in any order, with old names and required markers', async () => {
      const buffer = await buildWorkbook(
        [
          'LAST NAME',
          'first_name',
          'Sex',
          'email',
          'Hire Date *',
          'branch_code',
          'Department (Required)',
          'positions',
          'staff_number',
        ],
        [
          [
            'Doe',
            'Jane',
            'F',
            'jane.doe@example.com',
            '01/03/2021',
            'HQ',
            'HR',
            'HRO',
            'EMP-0017',
          ],
        ],
      );

      const result = await preview(buffer);

      expect(result.fileWarnings).toEqual([]);
      expect(result.rows[0]).toEqual(
        expect.objectContaining({ status: 'READY_FOR_IMPORT' }),
      );
    });

    it('ignores unknown and retired columns with a warning instead of rejecting the file', async () => {
      const buffer = await buildWorkbook(
        [...TEMPLATE_HEADERS, 'Favourite Colour', 'TIN', 'Contract End Date'],
        [[...templateRow(), 'Blue', '123-456-789', '30/06/2027']],
      );

      const result = await preview(buffer);

      expect(result.rows[0]).toEqual(
        expect.objectContaining({ status: 'READY_FOR_IMPORT' }),
      );
      expect(result.fileWarnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining('"Favourite Colour" (column U)'),
          expect.stringMatching(/"TIN".*payroll import/i),
          expect.stringMatching(/"Contract End Date".*Contracts/),
        ]),
      );
    });

    it('explains a missing required column and a repeated column in plain words', async () => {
      const buffer = await buildWorkbook(
        [
          'First Name',
          'Last Name',
          'Gender',
          'Email',
          'Email Address',
          'Hire Date',
          'Branch',
          'Department',
        ],
        [
          [
            'Jane',
            'Doe',
            'Female',
            'a@example.com',
            'b@example.com',
            '01/03/2021',
            'HQ',
            'HR',
          ],
        ],
      );

      const result = await preview(buffer);
      const errors = (result.rows[0] as any).errors as string[];

      expect(result.rows[0]).toEqual(
        expect.objectContaining({ status: 'INVALID_RECORD' }),
      );
      expect(errors).toEqual(
        expect.arrayContaining([
          'The file is missing the required column Position. Add it to row 1 as in the template.',
          expect.stringContaining(
            'Columns "Email" (column D) and "Email Address" (column E) both hold Email.',
          ),
        ]),
      );
    });
  });

  describe('leading zeros', () => {
    it('keeps leading zeros in Text cells and warns when a phone was stored as a number', async () => {
      const buffer = await buildWorkbook(TEMPLATE_HEADERS, [
        templateRow({
          'Phone Number': '0712345678',
          'Employee Number': '00042',
        }),
        templateRow({
          Email: 'john@example.com',
          'First Name': 'John',
          'Phone Number': 712345678,
          'Employee Number': '00043',
        }),
      ]);

      await preview(buffer);
      const [first, second] = previewRows;

      expect(first.normalizedData.phone).toBe('0712345678');
      expect(first.normalizedData.employee_number).toBe('00042');
      expect(second.warnings).toEqual(
        expect.arrayContaining([
          expect.stringContaining('a leading 0 was probably dropped'),
        ]),
      );
    });

    it('keeps leading zeros in CSV files', async () => {
      const csv = [
        TEMPLATE_HEADERS.join(','),
        templateRow({
          'Phone Number': '0712345678',
          'Employee Number': '00007',
        })
          .map((value) => (typeof value === 'string' ? value : ''))
          .join(','),
      ].join('\r\n');

      await preview(Buffer.from(csv), {
        fileName: 'employees.csv',
      });
      const row = previewRows[0];

      expect(row.normalizedData.phone).toBe('0712345678');
      expect(row.normalizedData.employee_number).toBe('00007');
    });
  });

  describe('dates', () => {
    const parse = (value: unknown) => {
      const errors: string[] = [];
      const date = internals().parseDate(value, 'Hire Date', errors) as
        | string
        | null;
      return { date, errors };
    };

    it('reads DD/MM/YYYY day first', () => {
      expect(parse('03/04/2025').date).toBe('2025-04-03');
      expect(parse('3.4.2025').date).toBe('2025-04-03');
      expect(parse('03-04-2025').date).toBe('2025-04-03');
      expect(parse('2025-04-03').date).toBe('2025-04-03');
    });

    it('converts Excel date serials (number or text) to dates', () => {
      expect(parse(45000).date).toBe('2023-03-15');
      expect(parse('45000').date).toBe('2023-03-15');
      expect(parse(45000.5).errors).toHaveLength(1);
    });

    it('rejects impossible calendar dates instead of rolling them over', () => {
      for (const value of [
        '30/02/2025',
        '2025-02-30',
        '31/04/2025',
        '29/02/2023',
      ]) {
        const { date, errors } = parse(value);
        expect(date).toBeNull();
        expect(errors).toEqual([
          `Hire Date "${value}" is not a real calendar date. Use DD/MM/YYYY, for example 25/03/2021.`,
        ]);
      }
      expect(parse('29/02/2024').date).toBe('2024-02-29');
    });

    it('rejects text that is not a date with the expected format', () => {
      expect(parse('March 2021').errors).toEqual([
        'Hire Date "March 2021" is not a valid date. Use DD/MM/YYYY, for example 25/03/2021.',
      ]);
    });

    it('reads Excel date cells and the ISO timestamps stored with a preview', () => {
      expect(parse(new Date(Date.UTC(2021, 2, 1))).date).toBe('2021-03-01');
      expect(parse('2021-03-01T00:00:00.000Z').date).toBe('2021-03-01');
    });

    it('reads real date cells from an uploaded workbook', async () => {
      const buffer = await buildWorkbook(TEMPLATE_HEADERS, [
        templateRow({
          'Hire Date': new Date(Date.UTC(2021, 2, 1)),
          'Date of Birth': 32918,
        }),
      ]);

      await preview(buffer);
      const row = previewRows[0];

      expect(row.normalizedData.employment_date).toBe('2021-03-01');
      expect(row.normalizedData.date_of_birth).toBe('1990-02-14');
    });
  });

  describe('row validation messages', () => {
    it('normalizes contract types and reports invalid selections', () => {
      const valid = validateRow(validRow({ contract_type: 'Fixed-term' }));
      expect(valid.normalizedData.contract_type).toBe('FIXED_TERM');
      expect(valid.errors).toEqual([]);

      const invalid = validateRow(validRow({ contract_type: 'Full Time' }));
      expect(invalid.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'contract_type',
            column: 'Contract Type',
            message: expect.stringContaining(
              'Permanent, Fixed Term, Specific Task',
            ),
          }),
        ]),
      );
    });

    it('uses the template header and plain wording in each issue', () => {
      const row = validateRow(
        validRow({
          gender: 'X',
          branch_code: 'NOPE',
          employee_category: 'Boss',
          employment_date: '2027-01-05',
        }),
      );

      expect(row.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'gender',
            column: 'Gender',
            message: 'Gender "X" is not valid. Use Male or Female.',
          }),
          expect.objectContaining({
            column: 'Branch',
            message:
              'Branch "NOPE" was not found. Use a code from the Branches sheet.',
          }),
          expect.objectContaining({
            column: 'Employee Category',
            message: expect.stringMatching(
              /^Employee Category "Boss" is not valid\. Choose one of: Regular, /,
            ),
          }),
          expect.objectContaining({
            column: 'Hire Date',
            message:
              'Hire Date 05/01/2027 is in the future. Import employees once they have started.',
          }),
        ]),
      );
    });

    it('requires Hire Date, Branch, Department and Position for a new employee', () => {
      const row = validateRow(
        validRow({
          employment_date: '',
          branch_code: '',
          department_code: '',
          position_code: '',
        }),
      );

      expect(row.errors).toEqual(
        expect.arrayContaining([
          'Hire Date is required for a new employee.',
          'Branch is required for a new employee.',
          'Department is required for a new employee.',
          'Position is required for a new employee.',
        ]),
      );
    });
  });

  describe('email or phone', () => {
    it('rejects a row with neither an email nor a phone number', () => {
      const row = validateRow(validRow({ email: '', phone: '' }));
      expect(row.errors).toContain(
        'Enter an Email or a Phone Number. The email is used to sign in.',
      );
    });

    it('accepts a phone-only employee and warns that they cannot sign in yet', () => {
      const row = validateRow(validRow({ email: '', phone: '+255712345678' }));

      expect(row.previewStatus).toBe('READY_FOR_IMPORT');
      expect(row.userAccount).toEqual(
        expect.objectContaining({
          action: 'CREATE_NEW_USER',
          loginIdentifier: null,
        }),
      );
      expect(row.warnings).toContain(
        'No Email: the employee is imported, but cannot sign in until HR adds their email on the employee profile.',
      );
    });

    it('creates the account of a phone-only employee without an email', async () => {
      const previewRow = validateRow(
        validRow({ email: '', phone: '+255712345678' }),
      );
      const result = await internals().ensureMembershipForImportRow(
        10,
        previewRow,
        { getRepository: () => createRepositoryMock() },
      );

      expect(usersService.ensureEmployeeImportAccount).toHaveBeenCalledWith(
        10,
        expect.objectContaining({
          email: null,
          firstName: 'Jane',
          lastName: 'Doe',
        }),
        expect.anything(),
      );
      expect(result.userAction).toBe('CREATE_NEW_USER');
    });

    it('flags two phone-only rows with the same phone number', () => {
      const rows = [
        validateRow(validRow({ email: '', phone: '0712 345 678' })),
        validateRow(validRow({ email: '', phone: '+255712345678' })),
      ];
      internals().applyBatchDuplicateValidation(rows);

      expect(rows[1].errors.join(' ')).toMatch(/phone/i);
    });
  });

  describe('annual leave balance', () => {
    const migrate = {
      activation_mode: EmployeeImportActivationModeEnum.MIGRATE_AS_ACTIVE,
    };

    it.each(['xlsx', 'csv'])(
      'previews both signed balances from %s',
      async (extension) => {
        const row = templateRow({
          'Annual Leave Balance': -2.5,
          'Sick Leave Balance': -3.25,
        });
        const buffer =
          extension === 'xlsx'
            ? await buildWorkbook(TEMPLATE_HEADERS, [row])
            : Buffer.from(`${TEMPLATE_HEADERS.join(',')}\n${row.join(',')}\n`);

        const result = await preview(buffer, {
          fileName: `employees.${extension}`,
          dto: migrate,
        });

        expect(result.rows[0]).toMatchObject({
          status: 'READY_FOR_IMPORT',
          annualLeaveBalance: -2.5,
          sickLeaveBalance: -3.25,
        });
      },
    );

    it.each([12.5, -2.5])('accepts %s days for an Active migration', (days) => {
      const row = validateRow(
        validRow({ annual_leave_balance: String(days) }),
        migrate,
      );
      expect(row.errors).toEqual([]);
      expect(row.normalizedData.annual_leave_balance).toBe(days);
    });

    it.each([
      [
        'abc',
        'Annual Leave Balance "abc" is not a number. Enter days, for example 12 or -2.5.',
      ],
      [
        '1.255',
        'Annual Leave Balance can have at most 2 decimal places, for example 12.5 or 12.25.',
      ],
      ['366', 'Annual Leave Balance must be between -365 and 365 days.'],
      ['-366', 'Annual Leave Balance must be between -365 and 365 days.'],
    ])('rejects %s', (value, message) => {
      const row = validateRow(
        validRow({ annual_leave_balance: value }),
        migrate,
      );
      expect(row.errors).toEqual([message]);
    });

    it('is only accepted when employees are migrated as Active', () => {
      const row = validateRow(validRow({ annual_leave_balance: 10 }));
      expect(row.errors).toEqual([
        expect.stringContaining(
          'Annual Leave Balance is only imported when employees are migrated as Active.',
        ),
      ]);
    });

    it('needs an active Annual leave type', () => {
      const row = validateRow(validRow({ annual_leave_balance: 10 }), migrate, {
        annualLeaveType: null,
      });
      expect(row.errors).toEqual([
        expect.stringContaining('No active Annual leave type (code ANNUAL)'),
      ]);
    });

    it('sets the balance through the leave ledger with an idempotency key', async () => {
      const manager = {
        getRepository: jest.fn((entity: unknown) =>
          entity === LeaveType
            ? {
                findOne: jest
                  .fn()
                  .mockResolvedValue({ id: 70, code: 'ANNUAL' }),
              }
            : createRepositoryMock(),
        ),
      };

      const employee = {
        id: 38,
        employment_status: EmploymentStatusEnum.ACTIVE,
      };
      const result = await internals().applyLeaveOpeningBalance(
        10,
        employee,
        'annual_leave_balance',
        -2.5,
        { id: 502, batchId: 'IMPORT-1' },
        { id: 900, rowNumber: 4 },
        actor,
        manager,
      );

      expect(leaveBalanceService.ensureBalanceForEmployee).toHaveBeenCalledWith(
        10,
        employee,
        70,
        '2025',
        manager,
        {
          leaveType: { id: 70, code: 'ANNUAL' },
          asOfDate: expect.any(String),
          forceRecalculate: true,
        },
      );
      expect(
        leaveBalanceLedgerService.applyManualAdjustment,
      ).toHaveBeenCalledWith(
        { id: 501 },
        expect.objectContaining({
          mode: LeaveBalanceAdjustmentModeEnum.SET,
          amount: -2.5,
          source: LeaveBalanceAdjustmentSourceEnum.EMPLOYEE_IMPORT,
          idempotencyKey: 'employee-import:502:row:900:annual-opening',
          reference: 'IMPORT-1#4',
        }),
        manager,
      );
      expect(result).toEqual({
        days: -2.5,
        leave_year: '2025',
        leave_balance_id: 501,
      });
    });
  });

  describe('existing employee numbers', () => {
    const existingEmployee = {
      id: 38,
      employee_no: 'AICL-0001',
      company_user_id: 18,
      user_id: 41,
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'jane.doe@example.com',
      employment_status: EmploymentStatusEnum.ACTIVE,
    };

    it.each([
      EmployeeImportModeEnum.UPDATE_EXISTING,
      EmployeeImportModeEnum.CREATE_OR_UPDATE,
    ])(
      'plans the exact workbook number for an email match in %s',
      async (mode) => {
        const workbook = await buildWorkbook(TEMPLATE_HEADERS, [
          templateRow({
            'Employee Number': 297,
            Email: 'Jane.Doe@example.com',
          }),
        ]);

        await preview(workbook, {
          references: {
            employees: [existingEmployee],
            users: [
              {
                id: 41,
                email: existingEmployee.email,
                user_no: 'USER-2026-00100',
              },
            ],
          },
          dto: { import_mode: mode },
        });

        expect(previewRows[0]).toMatchObject({
          previewStatus: 'READY_FOR_IMPORT',
          importAction: 'UPDATE',
          matchedEmployeeId: 38,
          normalizedData: { employee_number: '297' },
          errors: [],
          numberChange: {
            previousEmployeeNumber: 'AICL-0001',
            previousUserNumber: 'USER-2026-00100',
            employeeNumber: '297',
          },
        });
      },
    );

    it('rejects a workbook number retained by a different employee', async () => {
      const workbook = await buildWorkbook(TEMPLATE_HEADERS, [
        templateRow({ 'Employee Number': '297' }),
      ]);
      const result = await preview(workbook, {
        dto: { import_mode: EmployeeImportModeEnum.CREATE_OR_UPDATE },
        references: {
          employees: [
            existingEmployee,
            {
              ...existingEmployee,
              id: 39,
              employee_no: '297',
              email: 'other@example.com',
            },
          ],
        },
      });

      expect(result.rows[0]).toMatchObject({
        status: 'INVALID_RECORD',
        errors: [
          expect.stringContaining('belongs to another employee or user'),
        ],
      });
    });

    it('reports missing or duplicate numbers for new employees', async () => {
      const workbook = await buildWorkbook(TEMPLATE_HEADERS, [
        templateRow({ 'Employee Number': '' }),
        templateRow({
          'Employee Number': 'miX/0002',
          Email: 'two@example.com',
        }),
        templateRow({
          'Employee Number': 'MIX/0002',
          Email: 'three@example.com',
        }),
      ]);
      const result = await preview(workbook);
      expect(result.rows.map((row) => row.status)).toEqual([
        'INVALID_RECORD',
        'DUPLICATE_IN_FILE',
        'DUPLICATE_IN_FILE',
      ]);
      expect(result.rows[0].errors).toContain(
        'Employee Number is required for a new employee.',
      );
    });

    it('blocks a legacy email shared by two user accounts', async () => {
      const workbook = await buildWorkbook(TEMPLATE_HEADERS, [templateRow()]);
      const account = {
        email: 'jane.doe@example.com',
        status: 'active',
        user_type: 'COMPANY_USER',
      };
      const result = await preview(workbook, {
        references: {
          users: [
            { ...account, id: 41, user_no: 'USER-0001' },
            {
              ...account,
              email: 'Jane.Doe@example.com',
              id: 42,
              user_no: 'USER-0002',
            },
          ],
        },
      });
      expect(result.rows[0]).toMatchObject({
        status: 'INVALID_RECORD',
        errors: ['The workbook email matches more than one user account.'],
      });
    });

    it('retains leading zero formatting and rejects a shared-account change', async () => {
      const workbook = await buildWorkbook(
        TEMPLATE_HEADERS,
        [templateRow({ 'Employee Number': 297 })],
        (sheet) => {
          sheet.getCell('I2').numFmt = '000000';
        },
      );
      const result = await preview(workbook, {
        dto: { import_mode: EmployeeImportModeEnum.UPDATE_EXISTING },
        references: {
          employees: [existingEmployee],
          sharedUserIds: [41],
          users: [
            {
              id: 41,
              email: existingEmployee.email,
              user_no: 'USER-2026-00100',
            },
          ],
        },
      });
      expect(result.rows[0]).toMatchObject({
        employeeNumber: '000297',
        status: 'INVALID_RECORD',
        errors: [expect.stringContaining('belongs to another company')],
      });
    });

    it('flags two rows that match one employee through different identifiers', async () => {
      const workbook = await buildWorkbook(TEMPLATE_HEADERS, [
        templateRow({ 'Employee Number': '297' }),
        templateRow({ 'Employee Number': 'AICL-0001', Email: '' }),
      ]);

      await preview(workbook, {
        references: { employees: [existingEmployee] },
        dto: { import_mode: EmployeeImportModeEnum.UPDATE_EXISTING },
      });

      expect(previewRows).toHaveLength(2);
      for (const row of previewRows) {
        expect(row).toMatchObject({
          matchedEmployeeId: 38,
          previewStatus: 'DUPLICATE_IN_FILE',
        });
      }
    });
  });

  describe('sick leave balance', () => {
    const migrate = {
      activation_mode: EmployeeImportActivationModeEnum.MIGRATE_AS_ACTIVE,
    };
    const update = { import_mode: EmployeeImportModeEnum.UPDATE_EXISTING };
    const authorizedActor = {
      ...actor,
      permissions: [...actor.permissions, 'leave_balances:import'],
    };
    const existingEmployee = {
      id: 38,
      employee_no: 'ALC-00038',
      company_user_id: 18,
      user_id: 41,
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'jane.doe@example.com',
      employment_status: EmploymentStatusEnum.ACTIVE,
    };

    it.each([
      [0, 0],
      ['8.25', 8.25],
      [-3.25, -3.25],
      ['', null],
    ])('parses an active import balance of %s as %s', (value, expected) => {
      const row = validateRow(validRow({ sick_leave_balance: value }), migrate);
      expect(row.errors).toEqual([]);
      expect(row.normalizedData.sick_leave_balance).toBe(expected);
    });

    it('validates nonblank entries and the active SICK leave type', () => {
      expect(
        validateRow(validRow({ sick_leave_balance: '1.123' }), migrate).errors,
      ).toEqual([
        expect.stringContaining(
          'Sick Leave Balance can have at most 2 decimal places',
        ),
      ]);
      expect(
        validateRow(validRow({ sick_leave_balance: 8 }), migrate, {
          sickLeaveType: null,
        }).errors,
      ).toEqual([
        expect.stringContaining('No active Sick leave type (code SICK)'),
      ]);
      expect(validateRow(validRow({ sick_leave_balance: 8 })).errors).toEqual([
        expect.stringContaining(
          'only imported when employees are migrated as Active',
        ),
      ]);
    });

    it.each(['annual_leave_balance', 'sick_leave_balance'])(
      'requires an active employee and leave import permission to update %s',
      (field) => {
        const row = validRow({ [field]: -2.5 });
        const references = { employees: [existingEmployee] };
        expect(validateRow(row, update, references).errors).toEqual([
          expect.stringContaining('permission to import leave balances'),
        ]);
        const updated = validateRow(row, update, references, authorizedActor);
        expect(updated.errors).toEqual([]);
        expect(updated.normalizedData[field]).toBe(-2.5);
        expect(
          validateRow(
            row,
            update,
            {
              employees: [
                {
                  ...existingEmployee,
                  employment_status: EmploymentStatusEnum.INACTIVE,
                },
              ],
            },
            authorizedActor,
          ).errors,
        ).toEqual([
          expect.stringContaining('can only be set for active employees'),
        ]);
      },
    );

    it('sets available sick days in the policy cycle with a separate ledger key', async () => {
      const sickType = { id: 71, code: 'SICK', name: 'Sick Leave' };
      const manager = {
        getRepository: jest
          .fn()
          .mockReturnValue({ findOne: jest.fn().mockResolvedValue(sickType) }),
      };
      const employee = {
        id: 38,
        employment_status: EmploymentStatusEnum.ACTIVE,
      };
      const result = await internals().applyLeaveOpeningBalance(
        10,
        employee,
        'sick_leave_balance',
        -3.25,
        { id: 502, batchId: 'IMPORT-1' },
        { id: 900, rowNumber: 4 },
        authorizedActor,
        manager,
      );

      expect(leaveBalanceService.ensureBalanceForEmployee).toHaveBeenCalledWith(
        10,
        employee,
        71,
        '2025',
        manager,
        {
          leaveType: sickType,
          asOfDate: expect.any(String),
          forceRecalculate: true,
        },
      );
      expect(
        leaveBalanceLedgerService.applyManualAdjustment,
      ).toHaveBeenCalledWith(
        { id: 501 },
        expect.objectContaining({
          mode: LeaveBalanceAdjustmentModeEnum.SET,
          amount: -3.25,
          leaveTypeId: 71,
          source: LeaveBalanceAdjustmentSourceEnum.EMPLOYEE_IMPORT,
          accumulationCap: { maximumDays: 40 },
          idempotencyKey: 'employee-import:502:row:900:sick-opening',
        }),
        manager,
      );
      expect(result).toEqual({
        days: -3.25,
        leave_year: '2025',
        leave_balance_id: 501,
      });
    });
  });

  describe('probation end date', () => {
    it('sets probation from the hire date to the given end date', () => {
      const row = validateRow(
        validRow({
          employment_date: '01/12/2026',
          probation_end_date: '31/05/2027',
        }),
      );
      expect(row.errors).toEqual([]);
      expect(row.normalizedData.probation_end_date).toBe('2027-05-31');

      const dto = internals().buildEmployeeCreateDto(row.normalizedData, {
        metadata: {},
      });
      expect(dto).toEqual(
        expect.objectContaining({
          probation_required: true,
          probation_start_date: '2026-12-01',
          probation_end_date: '2027-05-31',
        }),
      );
    });

    it('rejects an end date on or before the hire date', () => {
      const row = validateRow(
        validRow({
          employment_date: '01/03/2021',
          probation_end_date: '01/03/2021',
        }),
      );
      expect(row.errors).toEqual([
        'Probation End Date must be after the Hire Date (01/03/2021).',
      ]);
    });
  });

  describe('manager employee number', () => {
    it('accepts a manager further down the file and rejects a missing one', () => {
      const rows = [
        validateRow(
          validRow({ employee_number: 'E-1', manager_employee_number: 'e-2' }),
        ),
        validateRow(
          validRow({
            email: 'boss@example.com',
            employee_number: 'E-2',
          }),
        ),
        validateRow(
          validRow({
            email: 'third@example.com',
            employee_number: 'E-3',
            manager_employee_number: 'E-99',
          }),
        ),
      ];
      rows.forEach((row: any, index) => (row.rowNumber = index + 2));

      internals().applyManagerValidation(10, rows, buildReferences());

      expect(rows[0].errors).toEqual([]);
      expect(rows[2].errors.join(' ')).toMatch(/E-99/);
    });

    it('links managers by the number in the file after all rows are imported, even when numbers are generated', async () => {
      const queryBuilder: Record<string, jest.Mock> = {
        where: jest.fn(() => queryBuilder),
        andWhere: jest.fn(() => queryBuilder),
        select: jest.fn(() => queryBuilder),
        getMany: jest.fn().mockResolvedValue([{ id: 7, employee_no: 'OLD-1' }]),
      };
      employeeRepository.createQueryBuilder.mockReturnValue(queryBuilder);

      const row = (
        rowNumber: number,
        employeeNumber: string,
        managerNumber: string | null,
        createdEmployeeId: number,
      ) =>
        ({
          rowNumber,
          status: EmployeeImportRowStatusEnum.IMPORTED,
          createdEmployeeId,
          matchedEmployeeId: null,
          warnings: [],
          resultData: {},
          normalizedData: {
            employee_number: employeeNumber,
            manager_employee_number: managerNumber,
            employment_date: '2021-03-01',
          },
        }) as unknown as EmployeeImportRow;
      // Row 2 reports to row 3 (further down); row 4 reports to an older employee.
      const rows = [
        row(2, 'F-1', 'f-2', 101),
        row(3, 'F-2', null, 102),
        row(4, 'F-3', 'OLD-1', 103),
        row(5, 'F-4', 'F-404', 104),
      ];
      // Numbers were generated on save (AICL-…), so the file numbers are kept too.
      const importedByNumber = new Map([
        ['aicl-00101', 101],
        ['f-1', 101],
        ['aicl-00102', 102],
        ['f-2', 102],
        ['aicl-00103', 103],
        ['f-3', 103],
        ['aicl-00104', 104],
        ['f-4', 104],
      ]);

      await internals().applyManagerAssignments(
        10,
        rows,
        importedByNumber,
        actor,
        {},
      );

      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        'LOWER(TRIM(employee.employee_no)) IN (:...managerNumbers)',
        { managerNumbers: ['f-2', 'old-1', 'f-404'] },
      );
      expect(employeeAssignmentService.changeAssignment).toHaveBeenCalledWith(
        10,
        101,
        expect.objectContaining({ reports_to: 102 }),
        actor,
        {},
      );
      expect(employeeAssignmentService.changeAssignment).toHaveBeenCalledWith(
        10,
        103,
        expect.objectContaining({ reports_to: 7 }),
        actor,
        {},
      );
      expect((rows[0].resultData as any).manager_assignment.status).toBe('SET');
      expect((rows[3].resultData as any).manager_assignment.status).toBe(
        'NOT_SET',
      );
      expect(rows[3].warnings).toEqual([
        'Manager F-404 was not found, so no manager was set. Set it on the employee profile.',
      ]);
    });
  });

  describe('schema version', () => {
    it('fails a batch previewed with the old template instead of importing it', async () => {
      const batch = {
        id: 1,
        companyId: 10,
        status: EmployeeImportBatchStatusEnum.QUEUED,
        schemaVersion: '2.0',
        rows: [],
      } as unknown as EmployeeImportBatch;
      batchRepository.findOne.mockResolvedValue(batch);

      await service.processQueuedBatch(
        {
          companyId: 10,
          databaseBatchId: 1,
          batchId: 'IMPORT-OLD',
          requestedByUserId: 9,
          requestedByCompanyUserId: 33,
        },
        'worker',
      );

      expect(batch.status).toBe(EmployeeImportBatchStatusEnum.FAILED);
      expect(batch.failureReason).toContain('Upload the file again');
      expect(Employee).toBeDefined();
    });
  });
});
