import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { DataSource, EntityManager, ILike, IsNull, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { EmploymentContractType } from '../../contracts/entities/employment-contract.entity';
import {
  EmployeeCategory,
  WorkingArrangement,
} from '../../shared/employment-classification';
import { LeaveType } from '../../leave/entities/leave-type.entity';
import { LeaveBalanceAdjustmentModeEnum } from '../../leave/enums/leave-balance-adjustment-mode.enum';
import { LeaveBalanceAdjustmentSourceEnum } from '../../leave/enums/leave-balance-adjustment-source.enum';
import { LeaveRecordStatusEnum } from '../../leave/enums/leave-record-status.enum';
import { LEAVE_BALANCE_BULK_IMPORT_PERMISSION } from '../../leave/services/leave-balance-import.service';
import { LeaveBalanceLedgerService } from '../../leave/services/leave-balance-ledger.service';
import { LeaveBalanceService } from '../../leave/services/leave-balance.service';
import { parseLeaveBalanceDecimal } from '../../leave/services/leave-balance-import-workbook';
import {
  calculateAvailableLeaveDays,
  isEmployeeEligibleForLeaveType,
} from '../../leave/utils/leave-balance-rules.util';
import { EmployeeConfirmationStatusEnum } from '../enums/employee-confirmation-status.enum';
import type { AuditRequestContext } from '../../../../common/interfaces/audit-request-context.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { companyPermissionDecision } from '../../../../common/authorization/company-action-authorization';
import { CompaniesService } from '../../../companies/companies.service';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { FilesService } from '../../../files/files.service';
import { Role } from '../../../roles/entities/role.entity';
import { UsersService } from '../../../users/users.service';
import { User } from '../../../users/entities/user.entity';
import { selectDefaultEmployeeTimetable } from '../../attendance/shared/attendance-domain.utils';
import { TimetableStatusEnum } from '../../attendance/timetable/timetables/enums/timetable-status.enum';
import { ShiftStatusEnum } from '../../attendance/shift/shifts/enums/shift-status.enum';
import { Shift } from '../../attendance/shift/shifts/entities/shift.entity';
import { Timetable } from '../../attendance/timetable/timetables/entities/timetable.entity';
import { Branch } from '../../branches/entities/branch.entity';
import { Department } from '../../departments/entities/department.entity';
import { DepartmentPosition } from '../../departments/entities/department-position.entity';
import { CreateEmployeeDto } from '../dtos/create-employee.dto';
import { ChangeEmployeeAssignmentDto } from '../dtos/change-employee-assignment.dto';
import { EmployeeContactInputDto } from '../dtos/employee-contact-input.dto';
import { EmployeeAssignmentService } from '../employee-assignment.service';
import { EmployeeImportBatch } from './entities/employee-import-batch.entity';
import { EmployeeImportOutboxEvent } from './entities/employee-import-outbox-event.entity';
import { EmployeeImportRow } from './entities/employee-import-row.entity';
import { EmployeeImportConfirmDto } from './dto/employee-import-confirm.dto';
import { EmployeeImportHistoryQueryDto } from './dto/employee-import-history-query.dto';
import { EmployeeImportPreviewRequestDto } from './dto/employee-import-preview-request.dto';
import { EmployeeImportResponseDto } from './dto/employee-import-response.dto';
import { EmployeeImportActivationModeEnum } from './enums/employee-import-activation-mode.enum';
import { EmployeeImportBatchStatusEnum } from './enums/employee-import-batch-status.enum';
import { EmployeeImportModeEnum } from './enums/employee-import-mode.enum';
import { EmployeeImportOutboxEventType } from './enums/employee-import-outbox-event-type.enum';
import { EmployeeImportRowStatusEnum } from './enums/employee-import-row-status.enum';
import { EmployeeImportExecutionModeEnum } from './dto/employee-import-confirm.dto';
import { Employee } from '../entities/employee.entity';
import { EmploymentStatusEnum } from '../enums/employment-status.enum';
import { EmployeesService } from '../employees.service';
import { HrAccessService } from '../../shared/hr-access.service';
import { Position } from '../../positions/entities/position.entity';
import { buildPaginationMeta } from '../../shared/hr.utils';
import { ContactTypeEnum } from '../enums/contact-type.enum';
import { BranchesService } from '../../branches/branches.service';
import { EmployeeImportJobData } from './employee-import-job.constants';
import {
  type ImportedNumberChange,
  reassignImportedEmployeeNumbers,
  recordImportedNumberChange,
} from './employee-import-numbering';

type UploadedExcelFile = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

type RoutedPreview = {
  manager: EntityManager;
  sourcePaths: string[];
  organizationId: number;
  intakeId: string;
  requestHash: string;
};

type PreviewRecordStatus =
  | 'READY_FOR_IMPORT'
  | 'EXISTING_RECORD'
  | 'DUPLICATE_IN_FILE'
  | 'INVALID_RECORD';

type FinalRecordStatus =
  | PreviewRecordStatus
  | 'EXCLUDED_BY_USER'
  | 'IMPORTED'
  | 'IMPORT_FAILED';

type RowIssue = {
  field: string;
  /** The template header of `field`, for display. */
  column?: string;
  value: unknown;
  message: string;
  suggestion?: string;
  type?: 'validation' | 'duplicate' | 'existing';
};

type ExistingEmployeeSummary = {
  id: number;
  companyUserId: number;
  userId: number | null;
  employeeNumber: string | null;
  userNumber?: string | null;
  fullName: string;
  email: string | null;
  phone: string | null;
  employmentStatus: EmploymentStatusEnum;
};

type ExistingEmployeeMatch = {
  employee: ExistingEmployeeSummary;
  matchedBy: string[];
};

type DuplicateInFileIssue = {
  field: string;
  value: string;
  rowNumbers: number[];
  identifiers: string[];
};

type PreviewResponseRowSource = Pick<
  EmployeeImportRow,
  'rawData' | 'normalizedData' | 'warnings' | 'errors' | 'resultData'
> & {
  id: number | null;
  rowNumber: number;
  employeeName: string | null;
  employeeNumber: string | null;
  importAction: string | null;
  matchedEmployeeId: number | null;
};

type UserAccountAction =
  | 'CREATE_NEW_USER'
  | 'REUSE_EXISTING_LINKED_USER'
  | 'USER_CONFLICT'
  | 'CANNOT_CREATE_USER';

type UserAccountPreview = {
  action: UserAccountAction;
  loginIdentifier: string | null;
  role: string | null;
  status: 'VALID' | 'INVALID';
  userStatus: string | null;
  existingUserId: number | null;
  message: string;
  passwordChangeRequiredOnFirstLogin: boolean;
  limitation: string | null;
};

type PreviewRow = {
  rowNumber: number;
  identifier: string;
  rawData: Record<string, unknown>;
  normalizedData: Record<string, unknown> | null;
  errors: string[];
  warnings: string[];
  issues: RowIssue[];
  importAction: string | null;
  matchedEmployeeId: number | null;
  matchedBy: string[];
  existingEmployee: ExistingEmployeeSummary | null;
  duplicateInFile: DuplicateInFileIssue[];
  previewStatus: PreviewRecordStatus;
  employeeNumber: string | null;
  numberChange?: {
    previousEmployeeNumber: string | null;
    previousUserNumber: string | null;
    employeeNumber: string;
  };
  employeeName: string | null;
  userAccount: UserAccountPreview | null;
};

type ReferenceData = {
  branches: Branch[];
  departments: Department[];
  positions: Position[];
  departmentPositionMappings: DepartmentPosition[];
  shifts: Shift[];
  timetables: Timetable[];
  roles: Role[];
  employees: Array<{
    id: number;
    employee_no: string;
    first_name: string;
    middle_name: string | null;
    last_name: string;
    employment_status: EmploymentStatusEnum;
    company_user_id: number;
    user_id: number | null;
    reports_to: number | null;
    email: string | null;
    phone: string | null;
  }>;
  companyUsers: CompanyUser[];
  users: User[];
  sharedUserIds?: number[];
  /** Active leave type with code ANNUAL; null when the company has none. */
  annualLeaveType: LeaveType | null;
  sickLeaveType: LeaveType | null;
};

const EMPLOYEE_SHEET = 'Employees';
const INSTRUCTIONS_SHEET = 'Instructions';
const IMPORT_COMPANY_SHEET = 'Import company';
const LISTS_SHEET = 'Lists';
const EMPLOYEE_IMPORT_SCHEMA_VERSION = '4.0';
const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SUPPORTED_MIME_TYPES = new Set([
  XLSX_MIME_TYPE,
  'application/octet-stream',
]);
const TEMPLATE_VALIDATION_ROW_COUNT = 500;
const TEMPLATE_DATA_START_ROW = 2;
const GENDER_VALUES = ['male', 'female'] as const;
const ANNUAL_LEAVE_TYPE_CODE = 'ANNUAL';
const SICK_LEAVE_TYPE_CODE = 'SICK';
const LEAVE_BALANCE_MAX_DAYS = 365;
type LeaveBalanceColumn = 'annual_leave_balance' | 'sick_leave_balance';
const IMPORT_TIME_ZONE = 'Africa/Dar_es_Salaam';
/** Day 0 of Excel's 1900 date system, adjusted for its fictitious 29 Feb 1900. */
const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);
const EXCEL_MAX_SERIAL = 2_958_465; // 31/12/9999
const DATE_FORMAT_HINT = 'Use DD/MM/YYYY, for example 25/03/2021.';
const IMPORT_RESULTS_SHEET = 'Import Results';
const EMPLOYEE_IMPORT_MAPPING_REVIEW_SHEET = 'Employee Import Mapping Review';
const IMPORT_REVIEW_COLUMNS = [
  { header: 'Excel Row', width: 11 },
  { header: 'Employee Number', width: 18 },
  { header: 'Employee Name', width: 28 },
  { header: 'Email', width: 31 },
  { header: 'Phone Number', width: 17 },
  { header: 'Branch', width: 14 },
  { header: 'Resolved Branch', width: 28 },
  { header: 'Department', width: 15 },
  { header: 'Resolved Department', width: 30 },
  { header: 'Position', width: 15 },
  { header: 'Resolved Position', width: 28 },
  { header: 'Default Timetable', width: 24 },
  { header: 'Default Shift', width: 22 },
  { header: 'Annual Leave Balance', width: 20 },
  { header: 'Sick Leave Balance', width: 20 },
  { header: 'Employee ID', width: 13 },
  { header: 'Import Status', width: 15 },
  { header: 'Message', width: 60 },
] as const;
const EMPTY_AUDIT_CONTEXT: AuditRequestContext = {
  ipAddress: null,
  userAgent: null,
  requestId: null,
};

const IMPORT_COLUMNS = [
  'first_name',
  'middle_name',
  'last_name',
  'gender',
  'date_of_birth',
  'nationality',
  'email',
  'phone',
  'employee_number',
  'employment_date',
  'probation_end_date',
  'branch_code',
  'department_code',
  'position_code',
  'employee_category',
  'working_arrangement',
  'contract_type',
  'manager_employee_number',
  'annual_leave_balance',
  'sick_leave_balance',
] as const;

type ImportColumn = (typeof IMPORT_COLUMNS)[number];

type TemplateList =
  | 'GenderValues'
  | 'BranchCodes'
  | 'DepartmentCodes'
  | 'PositionCodes'
  | 'EmployeeCategories'
  | 'WorkingArrangements'
  | 'ContractTypes';

type ImportColumnSpec = {
  key: ImportColumn;
  header: string;
  required: boolean;
  /** Shown in the header note and on the Instructions sheet. */
  format: string;
  example: string;
  width: number;
  section: 'Personal details' | 'Job details' | 'Leave details';
  /** date: real Excel dates; text: kept as typed (leading zeros); decimal: days. */
  kind?: 'date' | 'text' | 'decimal';
  list?: TemplateList;
  /** Other accepted headers, in normalized form; the key is always accepted. */
  aliases?: string[];
};

const EMPLOYEE_IMPORT_COLUMNS: readonly ImportColumnSpec[] = [
  {
    key: 'first_name',
    header: 'First Name',
    required: true,
    format: 'Text, up to 100 characters.',
    example: 'Amina',
    width: 16,
    section: 'Personal details',
  },
  {
    key: 'middle_name',
    header: 'Middle Name',
    required: false,
    format: 'Text, up to 100 characters.',
    example: 'Juma',
    width: 16,
    section: 'Personal details',
  },
  {
    key: 'last_name',
    header: 'Last Name',
    required: true,
    format: 'Text, up to 100 characters.',
    example: 'Mollel',
    width: 16,
    section: 'Personal details',
  },
  {
    key: 'gender',
    header: 'Gender',
    required: true,
    format: 'Male or Female.',
    example: 'Female',
    width: 11,
    section: 'Personal details',
    list: 'GenderValues',
    aliases: ['sex'],
  },
  {
    key: 'date_of_birth',
    header: 'Date of Birth',
    required: false,
    format: 'Date DD/MM/YYYY, not in the future.',
    example: '14/02/1990',
    width: 15,
    section: 'Personal details',
    kind: 'date',
    aliases: ['dob', 'birth_date'],
  },
  {
    key: 'nationality',
    header: 'Nationality',
    required: false,
    format: 'Country or citizenship, up to 100 characters.',
    example: 'Tanzanian',
    width: 15,
    section: 'Personal details',
  },
  {
    key: 'email',
    header: 'Email',
    required: false,
    format:
      'Email or Phone Number is required. The email is the sign-in and must be unique.',
    example: 'amina.mollel@example.co.tz',
    width: 30,
    section: 'Personal details',
    aliases: ['email_address', 'work_email'],
  },
  {
    key: 'phone',
    header: 'Phone Number',
    required: false,
    format: 'Email or Phone Number is required. Digits, may start with +.',
    example: '+255712345678',
    width: 17,
    section: 'Personal details',
    kind: 'text',
    aliases: ['phone_number', 'mobile', 'mobile_number'],
  },
  {
    key: 'employee_number',
    header: 'Employee Number',
    required: false,
    format:
      'Text, up to 50 characters. Required for new employees. HRMS saves this exact number on the employee and user account.',
    example: 'ALC-0142',
    width: 17,
    section: 'Job details',
    kind: 'text',
    aliases: ['employee_no', 'staff_number'],
  },
  {
    key: 'employment_date',
    header: 'Hire Date',
    required: true,
    format: 'Date DD/MM/YYYY, today or earlier.',
    example: '01/03/2021',
    width: 13,
    section: 'Job details',
    kind: 'date',
    aliases: ['hire_date', 'date_of_hire'],
  },
  {
    key: 'probation_end_date',
    header: 'Probation End Date',
    required: false,
    format:
      'Date DD/MM/YYYY, only for employees still on probation. Probation runs from the Hire Date to this date.',
    example: '31/08/2026',
    width: 19,
    section: 'Job details',
    kind: 'date',
  },
  {
    key: 'branch_code',
    header: 'Branch',
    required: true,
    format: 'Branch code from the Branches sheet.',
    example: 'HQ',
    width: 14,
    section: 'Job details',
    list: 'BranchCodes',
    aliases: ['branch'],
  },
  {
    key: 'department_code',
    header: 'Department',
    required: true,
    format:
      'Department code from the Departments sheet; it must belong to the Branch.',
    example: 'FIN',
    width: 15,
    section: 'Job details',
    list: 'DepartmentCodes',
    aliases: ['department'],
  },
  {
    key: 'position_code',
    header: 'Position',
    required: true,
    format:
      'Position code from the Positions sheet; it must belong to the Department.',
    example: 'ACC-OFF',
    width: 15,
    section: 'Job details',
    list: 'PositionCodes',
    aliases: ['position', 'positions'],
  },
  {
    key: 'employee_category',
    header: 'Employee Category',
    required: false,
    format: 'Choose from the list.',
    example: 'Regular',
    width: 20,
    section: 'Job details',
    list: 'EmployeeCategories',
  },
  {
    key: 'working_arrangement',
    header: 'Working Arrangement',
    required: false,
    format: 'Full Time or Part Time.',
    example: 'Full Time',
    width: 21,
    section: 'Job details',
    list: 'WorkingArrangements',
  },
  {
    key: 'contract_type',
    header: 'Contract Type',
    required: false,
    format:
      'Permanent, Fixed Term or Specific Task. Saved on the employee profile for future contract creation.',
    example: 'Fixed Term',
    width: 19,
    section: 'Job details',
    list: 'ContractTypes',
    aliases: ['proposed_contract_type'],
  },
  {
    key: 'manager_employee_number',
    header: 'Manager Employee Number',
    required: false,
    format:
      "The line manager's Employee Number: an existing employee, or another row in this file (any position).",
    example: 'ALC-0007',
    width: 25,
    section: 'Job details',
    kind: 'text',
    aliases: ['manager_number', 'line_manager_employee_number'],
  },
  {
    key: 'annual_leave_balance',
    header: 'Annual Leave Balance',
    required: false,
    format: `Annual leave days available today, -${LEAVE_BALANCE_MAX_DAYS} to ${LEAVE_BALANCE_MAX_DAYS}, up to 2 decimals. For active employees. Blank keeps the current or policy balance.`,
    example: '12.5',
    width: 22,
    section: 'Leave details',
    kind: 'decimal',
    aliases: ['annual_leave_days'],
  },
  {
    key: 'sick_leave_balance',
    header: 'Sick Leave Balance',
    required: false,
    format: `Sick leave days available today, -${LEAVE_BALANCE_MAX_DAYS} to ${LEAVE_BALANCE_MAX_DAYS}, up to 2 decimals. For active employees. Blank keeps the current or policy balance.`,
    example: '8',
    width: 22,
    section: 'Leave details',
    kind: 'decimal',
    aliases: ['sick_leave', 'sick_leave_days'],
  },
];

const COLUMN_BY_KEY = new Map<ImportColumn, ImportColumnSpec>(
  EMPLOYEE_IMPORT_COLUMNS.map((column) => [column.key, column]),
);

const REQUIRED_COLUMNS: ImportColumn[] = EMPLOYEE_IMPORT_COLUMNS.filter(
  (column) => column.required,
).map((column) => column.key);

/** Header text → key: case, spaces, punctuation, a trailing "*" or "(Required)" ignored. */
function normalizeHeaderText(value: string): string {
  return value
    .trim()
    .replace(/\s*\((required|optional)\)\s*$/i, '')
    .replace(/\s*\*+\s*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const HEADER_LOOKUP = new Map<string, ImportColumn>(
  EMPLOYEE_IMPORT_COLUMNS.flatMap((column) =>
    [
      normalizeHeaderText(column.header),
      column.key,
      ...(column.aliases ?? []),
    ].map((header) => [header, column.key] as const),
  ),
);

const CONTRACTS_LATER =
  'Create contracts in Employees › Contracts after the import.';
const PERMITS_LATER =
  'Add permits with their documents on the employee profile.';
const PROBATION_LATER =
  'Use Probation End Date, or record probation in Employees › Probation.';
const DEVICES_LATER =
  'Assign devices in Access Control › Access Groups after the import.';
const SCHEDULES_LATER =
  'New employees get the company default work schedule. Manage schedules in Attendance › Work Schedules.';
const PROFILE_LATER = 'Employees complete this on their profile.';
const PAYROLL_LATER = 'Payroll details come through the payroll import.';

/** Columns of earlier templates that are no longer imported: ignored with a warning. */
const RETIRED_COLUMNS: Record<string, string> = {
  nationality_classification: 'It is calculated from Nationality.',
  employment_status:
    'Status comes from the import option (Onboarding or Active).',
  employment_type: 'Use Employee Category and Working Arrangement.',
  contract_start_date: CONTRACTS_LATER,
  contract_end_date: CONTRACTS_LATER,
  fixed_term_contract_reason: CONTRACTS_LATER,
  fixed_term_reason: CONTRACTS_LATER,
  fixed_term_details: CONTRACTS_LATER,
  fixed_term_basis_end_date: CONTRACTS_LATER,
  task_description: CONTRACTS_LATER,
  task_completion_conditions: CONTRACTS_LATER,
  work_permit_number: PERMITS_LATER,
  work_permit_issue_date: PERMITS_LATER,
  work_permit_expiry_date: PERMITS_LATER,
  residence_permit_number: PERMITS_LATER,
  residence_permit_issue_date: PERMITS_LATER,
  residence_permit_expiry_date: PERMITS_LATER,
  probation_status: PROBATION_LATER,
  probation_start_date: PROBATION_LATER,
  confirmation_date: PROBATION_LATER,
  access_device_codes: DEVICES_LATER,
  device_employee_number: DEVICES_LATER,
  card_number: DEVICES_LATER,
  shift_code: SCHEDULES_LATER,
  shift_effective_from: SCHEDULES_LATER,
  timetable_code: SCHEDULES_LATER,
  timetable_effective_from: SCHEDULES_LATER,
  national_id: PAYROLL_LATER,
  national_id_number: PAYROLL_LATER,
  nida: PAYROLL_LATER,
  nida_number: PAYROLL_LATER,
  tax_id: PAYROLL_LATER,
  tin: PAYROLL_LATER,
  tin_number: PAYROLL_LATER,
  social_security_number: PAYROLL_LATER,
  nssf: PAYROLL_LATER,
  nssf_number: PAYROLL_LATER,
  bank_name: PAYROLL_LATER,
  bank_account_number: PAYROLL_LATER,
  account_number: PAYROLL_LATER,
  passport_number: PROFILE_LATER,
  address: PROFILE_LATER,
  emergency_contact_name: PROFILE_LATER,
  emergency_contact_phone: PROFILE_LATER,
  marital_status: PROFILE_LATER,
  notes: 'Add notes on the employee profile.',
  grade_code: 'This column was never imported.',
  cost_center_code: 'This column was never imported.',
};

type HeaderColumn = { key: ImportColumn; columnNumber: number; header: string };

function columnLabel(key: string): string {
  return COLUMN_BY_KEY.get(key as ImportColumn)?.header ?? key;
}

/** Readable form of an enum code: FULL_TIME → Full Time. */
function readableCode(code: string): string {
  return code
    .toLowerCase()
    .split('_')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ');
}

@Injectable()
export class EmployeeImportService {
  private readonly logger = new Logger(EmployeeImportService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(EmployeeImportBatch)
    private readonly batchRepository: Repository<EmployeeImportBatch>,
    @InjectRepository(EmployeeImportRow)
    private readonly rowRepository: Repository<EmployeeImportRow>,
    @InjectRepository(EmployeeImportOutboxEvent)
    private readonly outboxRepository: Repository<EmployeeImportOutboxEvent>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Branch)
    private readonly branchRepository: Repository<Branch>,
    @InjectRepository(Department)
    private readonly departmentRepository: Repository<Department>,
    @InjectRepository(DepartmentPosition)
    private readonly departmentPositionRepository: Repository<DepartmentPosition>,
    @InjectRepository(Position)
    private readonly positionRepository: Repository<Position>,
    @InjectRepository(Shift)
    private readonly shiftRepository: Repository<Shift>,
    @InjectRepository(Timetable)
    private readonly timetableRepository: Repository<Timetable>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    private readonly employeesService: EmployeesService,
    private readonly companiesService: CompaniesService,
    private readonly usersService: UsersService,
    private readonly filesService: FilesService,
    private readonly hrAccessService: HrAccessService,
    private readonly configService: ConfigService,
    private readonly branchesService: BranchesService,
    private readonly employeeAssignmentService: EmployeeAssignmentService,
    private readonly leaveBalanceService: LeaveBalanceService,
    private readonly leaveBalanceLedgerService: LeaveBalanceLedgerService,
  ) {}

  async downloadTemplate(
    companyId: number,
    actor: AuthenticatedUser,
    csv = false,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const workbook = new ExcelJS.Workbook();
    const employeeSheet = workbook.addWorksheet(EMPLOYEE_SHEET);
    const headers = EMPLOYEE_IMPORT_COLUMNS.map((column) => column.header);
    if (csv) {
      employeeSheet.addRow(headers);
      return {
        buffer: Buffer.from(
          await workbook.csv.writeBuffer({ sheetName: EMPLOYEE_SHEET }),
        ),
        fileName: `employee-import-template-${companyId}.csv`,
      };
    }
    const instructionsSheet = workbook.addWorksheet(INSTRUCTIONS_SHEET);
    const companySheet = workbook.addWorksheet(IMPORT_COMPANY_SHEET);
    companySheet.columns = [{ width: 23 }, { width: 48 }];
    companySheet.addRow(['Company ID', companyId]);
    if (actor.companyName) companySheet.addRow(['Company', actor.companyName]);
    const references = await this.loadReferenceData(companyId);
    const branchById = new Map(
      references.branches.map((branch) => [branch.id, branch]),
    );
    const departmentById = new Map(
      references.departments.map((department) => [department.id, department]),
    );
    const mappingsByPositionId = new Map<number, DepartmentPosition[]>();
    references.departmentPositionMappings.forEach((mapping) => {
      const existing = mappingsByPositionId.get(mapping.position_id) ?? [];
      existing.push(mapping);
      mappingsByPositionId.set(mapping.position_id, existing);
    });
    const branchReferenceRows = references.branches
      .filter((branch) => this.optionalString(branch.code))
      .map((branch) => ({
        Code: branch.code ?? '',
        Name: branch.name,
        Status: branch.status,
      }));
    const departmentReferenceRows = references.departments
      .filter((department) => this.optionalString(department.code))
      .map((department) => ({
        Code: department.code ?? '',
        Name: department.name,
        'Branch Code': branchById.get(department.branch_id ?? 0)?.code ?? '',
        Status: department.status,
      }));
    const positionReferenceRows = references.positions
      .filter((position) => this.optionalString(position.code))
      .flatMap((position) => {
        const mappings = mappingsByPositionId.get(position.id) ?? [];
        if (!mappings.length) {
          return [
            {
              Code: position.code ?? '',
              Name: position.name,
              'Department Code':
                departmentById.get(position.department_id ?? 0)?.code ?? '',
              'Branch Code':
                branchById.get(position.branch_id ?? 0)?.code ?? '',
              Status: position.status,
            },
          ];
        }

        return mappings.map((mapping) => {
          const department = departmentById.get(mapping.department_id);
          const branch = department
            ? branchById.get(department.branch_id ?? 0)
            : undefined;

          return {
            Code: position.code ?? '',
            Name: position.name,
            'Department Code': department?.code ?? '',
            'Branch Code': branch?.code ?? '',
            Status: position.status,
          };
        });
      });

    employeeSheet.addRow(headers);
    const headerRow = employeeSheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.height = 30;
    headerRow.alignment = { vertical: 'middle', wrapText: true };
    employeeSheet.views = [
      { state: 'frozen', xSplit: 1, ySplit: 1, topLeftCell: 'B2' },
    ];
    employeeSheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: EMPLOYEE_IMPORT_COLUMNS.length },
    };

    EMPLOYEE_IMPORT_COLUMNS.forEach((column, index) => {
      const worksheetColumn = employeeSheet.getColumn(index + 1);
      worksheetColumn.width = column.width;
      const cell = headerRow.getCell(index + 1);
      cell.border = {
        top: { style: 'thin' },
        bottom: { style: 'thin' },
        left: { style: 'thin' },
        right: { style: 'thin' },
      };
      // Required columns are yellow; Email and Phone Number (one of them is
      // required) are a lighter yellow.
      const fill = column.required
        ? 'FFFDE68A'
        : column.key === 'email' || column.key === 'phone'
          ? 'FFFEF3C7'
          : null;
      if (fill) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: fill },
        };
      }
      cell.note = {
        texts: [
          {
            font: { bold: true },
            text: `${column.required ? 'Required' : 'Optional'}\n`,
          },
          { text: `${column.format}\nExample: ${column.example}` },
        ],
      };
    });
    this.applyEmployeeTemplateGrid(employeeSheet);

    instructionsSheet.columns = [
      { header: 'Column', key: 'column', width: 26 },
      { header: 'Required', key: 'required', width: 20 },
      { header: 'Format and rules', key: 'format', width: 80 },
      { header: 'Example', key: 'example', width: 26 },
    ];
    instructionsSheet.getRow(1).font = { bold: true };
    let currentSection = '';
    for (const column of EMPLOYEE_IMPORT_COLUMNS) {
      if (column.section !== currentSection) {
        currentSection = column.section;
        const sectionRow = instructionsSheet.addRow({ column: currentSection });
        sectionRow.font = { bold: true, color: { argb: 'FF1F4E78' } };
      }
      const row = instructionsSheet.addRow({
        column: column.header,
        required: column.required
          ? 'Required'
          : column.key === 'email' || column.key === 'phone'
            ? 'Email or Phone Number'
            : 'Optional',
        format: column.format,
        example: column.example,
      });
      row.alignment = { vertical: 'top', wrapText: true };
    }
    instructionsSheet.addRow({});
    const generalRules: Array<[string, string]> = [
      [
        'How to fill',
        'One employee per row, starting at row 2. Keep the headers in row 1 as they are. Yellow headers are required.',
      ],
      [
        'Dates',
        `${DATE_FORMAT_HINT} Typing a date into a date column stores a real Excel date, which is the safest option. 2021-03-25 is also accepted.`,
      ],
      [
        'Email or Phone Number',
        'Each row needs at least one. The email is the sign-in. An employee imported without an email gets an account that cannot sign in until HR adds the email on their profile.',
      ],
      [
        'Codes',
        'Branch, Department and Position use the codes in the Branches, Departments and Positions sheets. The Department must belong to the Branch and the Position to the Department.',
      ],
      [
        'Manager Employee Number',
        "Use the manager's Employee Number. The manager can be an existing employee or another row in this file, above or below. Managers are linked after all rows are imported.",
      ],
      [
        'Annual and Sick Leave Balances',
        'Enter the days available in the current cycle for each leave type. Use a negative value, such as -2.5, for a deficit. Zero sets the balance to zero. A blank keeps the current or policy balance. Choose Existing staff (Active) for new rows. Updating active employees requires permission to import leave balances.',
      ],
      [
        'Existing employees',
        'In update mode, HRMS matches employees by Email first. A supplied Employee Number replaces the employee and account numbers together. A blank Employee Number keeps existing numbers and is invalid for new employees.',
      ],
      [
        'After the import',
        'Set up contracts (Contracts), permits (employee profile), access devices (Access Control › Access Groups) and work schedules (Attendance › Work Schedules). Payroll details come through the payroll import.',
      ],
    ];
    generalRules.forEach(([topic, details]) => {
      const row = instructionsSheet.addRow({ column: topic, format: details });
      row.getCell(1).font = { bold: true };
      row.alignment = { vertical: 'top', wrapText: true };
    });

    this.addReferenceSheet(
      workbook,
      'Branches',
      ['Code', 'Name', 'Status'],
      branchReferenceRows,
    );
    this.addReferenceSheet(
      workbook,
      'Departments',
      ['Code', 'Name', 'Branch Code', 'Status'],
      departmentReferenceRows,
    );
    this.addReferenceSheet(
      workbook,
      'Positions',
      ['Code', 'Name', 'Department Code', 'Branch Code', 'Status'],
      positionReferenceRows,
    );
    const lists = {
      Gender: GENDER_VALUES.map((value) => readableCode(value)),
      'Employee Category': Object.values(EmployeeCategory).map((value) =>
        readableCode(value),
      ),
      'Working Arrangement': Object.values(WorkingArrangement).map((value) =>
        readableCode(value),
      ),
      'Contract Type': Object.values(EmploymentContractType).map(readableCode),
    };
    const listsSheet = workbook.addWorksheet(LISTS_SHEET);
    listsSheet.addRow(Object.keys(lists));
    listsSheet.getRow(1).font = { bold: true };
    const listLength = Math.max(
      ...Object.values(lists).map((values) => values.length),
    );
    for (let index = 0; index < listLength; index += 1) {
      listsSheet.addRow(
        Object.values(lists).map((values) => values[index] ?? null),
      );
    }
    listsSheet.columns.forEach((column) => {
      column.width = 24;
    });

    const listSources: Array<{
      column: ImportColumn;
      sheet: string;
      sheetColumn: number;
      name: TemplateList;
      rows: number;
    }> = [
      {
        column: 'gender',
        sheet: LISTS_SHEET,
        sheetColumn: 1,
        name: 'GenderValues',
        rows: lists.Gender.length,
      },
      {
        column: 'employee_category',
        sheet: LISTS_SHEET,
        sheetColumn: 2,
        name: 'EmployeeCategories',
        rows: lists['Employee Category'].length,
      },
      {
        column: 'working_arrangement',
        sheet: LISTS_SHEET,
        sheetColumn: 3,
        name: 'WorkingArrangements',
        rows: lists['Working Arrangement'].length,
      },
      {
        column: 'contract_type',
        sheet: LISTS_SHEET,
        sheetColumn: 4,
        name: 'ContractTypes',
        rows: lists['Contract Type'].length,
      },
      {
        column: 'branch_code',
        sheet: 'Branches',
        sheetColumn: 1,
        name: 'BranchCodes',
        rows: branchReferenceRows.length,
      },
      {
        column: 'department_code',
        sheet: 'Departments',
        sheetColumn: 1,
        name: 'DepartmentCodes',
        rows: departmentReferenceRows.length,
      },
      {
        column: 'position_code',
        sheet: 'Positions',
        sheetColumn: 1,
        name: 'PositionCodes',
        rows: positionReferenceRows.length,
      },
    ];
    for (const source of listSources) {
      const spec = COLUMN_BY_KEY.get(source.column)!;
      this.addListValidationFromSheet(
        workbook,
        employeeSheet,
        source.column,
        source.sheet,
        source.sheetColumn,
        source.name,
        source.rows,
        {
          promptTitle: spec.header,
          prompt: spec.format.slice(0, 255),
          errorTitle: spec.header,
          error: `Choose a value from the list. ${spec.format}`.slice(0, 255),
        },
      );
    }

    await this.applyActorBranchValidation(
      companyId,
      actor,
      references.branches,
    );

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    return {
      buffer,
      fileName: `employee-import-template-${companyId}.xlsx`,
    };
  }

  async previewImport(
    companyId: number,
    file: UploadedExcelFile,
    dto: EmployeeImportPreviewRequestDto,
    actor: AuthenticatedUser,
    routed?: RoutedPreview,
  ) {
    this.assertPhaseThreeImportPermissions(actor, dto);
    this.assertSupportedFile(file);
    const workbook = await this.loadWorkbook(
      file.buffer,
      file.originalname.toLowerCase().endsWith('.csv'),
    );
    const issuer = workbook.getWorksheet(IMPORT_COMPANY_SHEET);
    if (
      issuer &&
      (issuer.getCell('A1').value !== 'Company ID' ||
        issuer.getCell('B1').value !== companyId)
    ) {
      throw new BadRequestException(
        'This employee workbook was issued for another company or has invalid company details. Download a template from the selected company.',
      );
    }
    const employeeSheet = this.resolveEmployeeWorksheet(workbook);
    const headers = employeeSheet.getRow(1).values as unknown[];
    if (
      headers.some(
        (value) =>
          typeof value === 'string' &&
          value.trim().toLowerCase().replace(/[ -]+/g, '_') === 'company_slug',
      )
    ) {
      throw new BadRequestException(
        'Upload files with a company_slug column through Group reporting and imports.',
      );
    }
    const {
      columns,
      errors: headerErrors,
      warnings: fileWarnings,
    } = this.readHeaders(employeeSheet);
    const rawRows = this.readEmployeeRows(employeeSheet, columns);
    if (rawRows.length === 0) {
      throw new BadRequestException(
        'The uploaded file has no employee rows. Enter employees from row 2 of the Employees sheet.',
      );
    }
    if (rawRows.length > this.getMaxImportRows()) {
      throw new BadRequestException(
        `The uploaded file has ${rawRows.length} employee rows; the limit is ${this.getMaxImportRows()}. Split it into smaller files.`,
      );
    }
    const references = await this.loadReferenceData(companyId);
    await this.applyActorBranchValidation(
      companyId,
      actor,
      references.branches,
    );

    const rows = rawRows.map((rawRow) =>
      this.validatePreviewRow(
        companyId,
        rawRow.rowNumber,
        rawRow.values,
        dto,
        references,
        actor,
      ),
    );

    this.applyBatchDuplicateValidation(rows);
    this.applyManagerValidation(companyId, rows, references);
    this.applyNumberValidation(rows, references);
    rows.forEach((row) => {
      row.previewStatus = this.determinePreviewStatus(row);
    });

    if (headerErrors.length > 0) {
      rows.forEach((row) => {
        headerErrors.forEach((error) =>
          this.addIssue(
            row,
            '__file__',
            null,
            error,
            'Fix the headers in row 1 to match the template, then upload the file again.',
          ),
        );
        row.importAction = null;
        row.normalizedData = null;
        row.previewStatus = 'INVALID_RECORD';
      });
    }

    const persistedPreview = await this.persistPreviewBatch(
      companyId,
      file,
      dto,
      actor,
      rows,
      fileWarnings,
      routed,
    );
    const persistedBatch =
      'batch' in persistedPreview
        ? persistedPreview.batch
        : (persistedPreview as unknown as EmployeeImportBatch);
    const previewToken =
      'previewToken' in persistedPreview ? persistedPreview.previewToken : null;
    const summary = this.buildPreviewSummary(rows);

    return {
      batchId: persistedBatch.batchId,
      previewToken,
      status: persistedBatch.status,
      importMode: persistedBatch.importMode,
      previewExpiresAt: persistedBatch.previewExpiresAt,
      process_valid_rows_only:
        (persistedBatch.metadata?.process_valid_rows_only as
          | boolean
          | undefined) ?? true,
      totalRows: persistedBatch.totalRows,
      validRows: summary.readyForImport,
      invalidRows: summary.invalidRecords,
      duplicateRows: summary.duplicateInFileRecords,
      rowsReadyForImport: summary.readyForImport,
      summary,
      fileWarnings,
      rows: persistedBatch.rows?.length
        ? persistedBatch.rows
            .sort((left, right) => left.rowNumber - right.rowNumber)
            .map((storedRow) => {
              const previewRow =
                rows.find((row) => row.rowNumber === storedRow.rowNumber) ??
                null;
              return this.buildPreviewResponseRow(storedRow, previewRow);
            })
        : rows.map((previewRow) =>
            this.buildPreviewResponseRow(
              {
                id: null,
                rowNumber: previewRow.rowNumber,
                employeeName: previewRow.employeeName,
                employeeNumber: previewRow.employeeNumber,
                importAction: previewRow.importAction,
                rawData: previewRow.rawData,
                normalizedData: previewRow.normalizedData,
                errors: previewRow.errors,
                warnings: previewRow.warnings,
                matchedEmployeeId: previewRow.matchedEmployeeId,
                resultData: {
                  preview_status: previewRow.previewStatus,
                  identifier: previewRow.identifier,
                  issues: previewRow.issues,
                  matched_by: previewRow.matchedBy,
                  existing_employee: previewRow.existingEmployee,
                  duplicate_in_file: previewRow.duplicateInFile,
                },
              },
              previewRow,
            ),
          ),
    };
  }

  async confirmImport(
    companyId: number,
    dto: EmployeeImportConfirmDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
    idempotencyKey?: string | null,
  ): Promise<EmployeeImportResponseDto & { rows: Record<string, unknown>[] }> {
    const batchId = this.optionalString(dto.batch_id);
    const previewToken = this.optionalString(dto.preview_token);
    const executionMode =
      dto.execution_mode ?? EmployeeImportExecutionModeEnum.NORMAL;
    if (!batchId && !previewToken) {
      throw new BadRequestException(
        'batch_id or preview_token is required to confirm an employee import',
      );
    }

    const normalizedIdempotencyKey = this.resolveImportIdempotencyKey(
      companyId,
      dto,
      idempotencyKey,
    );

    const idempotencyKeyHash = this.hashIdempotencyKey(
      normalizedIdempotencyKey,
    );
    const result = await this.dataSource.transaction(async (manager) => {
      const batchRepository = manager.getRepository(EmployeeImportBatch);
      const rowRepository = manager.getRepository(EmployeeImportRow);
      const outboxRepository = manager.getRepository(EmployeeImportOutboxEvent);

      const batch = await this.findBatchForProcessing(
        batchRepository,
        companyId,
        batchId,
        previewToken,
      );

      if (!batch) {
        throw new NotFoundException('Import preview batch not found');
      }

      if (
        batch.previewExpiresAt &&
        batch.previewExpiresAt.getTime() < Date.now()
      ) {
        batch.status = EmployeeImportBatchStatusEnum.EXPIRED;
        await batchRepository.save(batch);
        throw new BadRequestException('Import preview token has expired');
      }

      if (
        batch.idempotencyKeyHash === idempotencyKeyHash &&
        [
          EmployeeImportBatchStatusEnum.QUEUED,
          EmployeeImportBatchStatusEnum.IMPORTING,
          EmployeeImportBatchStatusEnum.COMPLETED,
          EmployeeImportBatchStatusEnum.COMPLETED_WITH_ERRORS,
        ].includes(batch.status)
      ) {
        return {
          batch,
          replayed: true,
        };
      }

      if (batch.status !== EmployeeImportBatchStatusEnum.PREVIEW_READY) {
        throw new ConflictException(
          'This import batch has already been confirmed or is no longer available for confirmation.',
        );
      }

      if (batch.schemaVersion !== EMPLOYEE_IMPORT_SCHEMA_VERSION) {
        throw new BadRequestException(
          'This preview was made before the employee import was updated. Upload the file again to preview it with the new template rules.',
        );
      }

      await this.assertRoutedCompany(manager, batch);
      if (batch.metadata?.organization_intake) {
        companyPermissionDecision(
          actor,
          [['employee_import:execute']],
          'company',
        );
      }

      this.assertPhaseThreeImportPermissions(
        actor,
        this.buildPreviewRequestDtoFromBatch(batch),
      );

      const references = await this.loadReferenceData(companyId);
      await this.applyActorBranchValidation(
        companyId,
        actor,
        references.branches,
      );

      const previewDto = this.buildPreviewRequestDtoFromBatch(batch, dto);
      const previewRows = batch.rows.map((row) =>
        this.validatePreviewRow(
          companyId,
          row.rowNumber,
          row.rawData,
          previewDto,
          references,
          actor,
        ),
      );
      this.applyBatchDuplicateValidation(previewRows);
      this.applyManagerValidation(companyId, previewRows, references);
      this.applyNumberValidation(previewRows, references);
      previewRows.forEach((row) => {
        row.previewStatus = this.determinePreviewStatus(row);
      });

      const previewRowsByStoredId = new Map<number, PreviewRow>();
      batch.rows.forEach((storedRow) => {
        const previewRow =
          previewRows.find((row) => row.rowNumber === storedRow.rowNumber) ??
          null;
        if (previewRow) {
          previewRowsByStoredId.set(
            this.getStoredRowKey(storedRow),
            previewRow,
          );
        }
      });

      const invalidRows = previewRows.filter(
        (row) => row.previewStatus !== 'READY_FOR_IMPORT',
      );
      const processValidRowsOnly = dto.process_valid_rows_only ?? true;
      const selectedRowIds = this.resolveSelectedRowIds(
        batch.rows,
        previewRowsByStoredId,
        dto,
      );
      const requestedInvalidSelections = Array.from(selectedRowIds).filter(
        (rowId) =>
          previewRowsByStoredId.get(rowId)?.previewStatus !==
          'READY_FOR_IMPORT',
      );
      if (requestedInvalidSelections.length > 0) {
        throw new BadRequestException(
          `Only rows that are ready for import can be confirmed. Invalid selection row IDs: ${requestedInvalidSelections.join(', ')}`,
        );
      }

      const existingRows = previewRows.filter(
        (row) => row.previewStatus === 'EXISTING_RECORD',
      );
      if (existingRows.length > 0 && dto.skip_existing_records !== true) {
        throw new BadRequestException(
          'Existing records were detected in the preview. Set skip_existing_records to true after review before confirming the import.',
        );
      }

      const invalidOrDuplicateRows = previewRows.filter((row) =>
        ['INVALID_RECORD', 'DUPLICATE_IN_FILE'].includes(row.previewStatus),
      );
      if (
        invalidOrDuplicateRows.length > 0 &&
        dto.exclude_invalid_records !== true
      ) {
        throw new BadRequestException(
          'Invalid or duplicate rows were detected in the preview. Set exclude_invalid_records to true after review before confirming the import.',
        );
      }

      if (!processValidRowsOnly && invalidRows.length > 0) {
        throw new BadRequestException(
          'The import contains invalid rows and cannot be processed in all-or-nothing mode.',
        );
      }

      const selectedPreviews = Array.from(
        selectedRowIds,
        (id) => previewRowsByStoredId.get(id)!,
      );
      for (const stored of batch.rows) {
        const rowId = this.getStoredRowKey(stored);
        const previewRow = previewRowsByStoredId.get(rowId);
        if (
          selectedRowIds.has(rowId) &&
          previewRow &&
          this.employeeMatchChanged(stored, previewRow)
        ) {
          throw new ConflictException(
            `Row ${stored.rowNumber} changed after preview. Upload the workbook again and review the match.`,
          );
        }
      }
      this.applyNumberValidation(selectedPreviews, references);
      const selectionError = selectedPreviews.find(
        (row) => row.errors.length > 0,
      );
      if (selectionError) {
        throw new BadRequestException(
          `Row ${selectionError.rowNumber}: ${selectionError.errors.join(' ')}`,
        );
      }

      let queuedRows = 0;
      let existingSkipped = 0;
      let invalidSkipped = 0;
      let duplicateInFileSkipped = 0;
      let excludedByUser = 0;
      for (const storedRow of batch.rows) {
        const previewRow =
          previewRows.find((row) => row.rowNumber === storedRow.rowNumber) ??
          null;
        if (!previewRow) {
          continue;
        }

        storedRow.rowKey = this.createRowKey(
          batch.batchId,
          storedRow.rowNumber,
          previewRow.normalizedData,
        );
        storedRow.errors = previewRow.errors;
        storedRow.warnings = previewRow.warnings;
        storedRow.normalizedData = previewRow.normalizedData;
        storedRow.importAction = previewRow.importAction;
        storedRow.employeeName = previewRow.employeeName;
        storedRow.employeeNumber = previewRow.employeeNumber;
        storedRow.matchedEmployeeId = previewRow.matchedEmployeeId;
        storedRow.resultData = {
          ...(storedRow.resultData ?? {}),
          preview_status: previewRow.previewStatus,
          identifier: previewRow.identifier,
          issues: previewRow.issues,
          matched_by: previewRow.matchedBy,
          existing_employee: previewRow.existingEmployee,
          number_change: previewRow.numberChange,
          duplicate_in_file: previewRow.duplicateInFile,
          user_account: previewRow.userAccount,
        };

        if (previewRow.previewStatus !== 'READY_FOR_IMPORT') {
          storedRow.status = EmployeeImportRowStatusEnum.SKIPPED;
          storedRow.resultData = {
            ...(storedRow.resultData ?? {}),
            final_status: previewRow.previewStatus,
            reason: this.describeNonReadyPreviewRow(previewRow),
          };
          if (previewRow.previewStatus === 'EXISTING_RECORD') {
            existingSkipped += 1;
          } else if (previewRow.previewStatus === 'DUPLICATE_IN_FILE') {
            duplicateInFileSkipped += 1;
          } else {
            invalidSkipped += 1;
          }
          continue;
        }

        if (!selectedRowIds.has(this.getStoredRowKey(storedRow))) {
          storedRow.status = EmployeeImportRowStatusEnum.SKIPPED;
          storedRow.resultData = {
            ...(storedRow.resultData ?? {}),
            final_status: 'EXCLUDED_BY_USER',
            reason: 'Excluded during import confirmation',
          };
          excludedByUser += 1;
          continue;
        }

        storedRow.status = EmployeeImportRowStatusEnum.QUEUED;
        storedRow.errorCode = null;
        storedRow.startedAt = null;
        storedRow.processedAt = null;
        storedRow.lastErrorAt = null;
        storedRow.resultData = {
          ...(storedRow.resultData ?? {}),
          final_status: 'QUEUED',
          status: EmployeeImportRowStatusEnum.QUEUED,
        };
        queuedRows += 1;
      }

      batch.status = EmployeeImportBatchStatusEnum.QUEUED;
      batch.idempotencyKeyHash = idempotencyKeyHash;
      batch.confirmedByCompanyUserId = actor.companyMembershipId ?? null;
      batch.confirmedAt = new Date();
      batch.queuedAt = new Date();
      batch.workerId = null;
      batch.lastHeartbeatAt = null;
      batch.failureReason = null;
      batch.metadata = {
        ...(batch.metadata ?? {}),
        process_valid_rows_only: processValidRowsOnly,
        execution_mode: executionMode,
        selected_row_ids: Array.from(selectedRowIds),
        requested_idempotency_key: normalizedIdempotencyKey,
        idempotency_key_source: this.normalizeIdempotencyKey(idempotencyKey)
          ? 'header'
          : 'generated',
        existing_skipped: existingSkipped,
        invalid_skipped: invalidSkipped,
        duplicate_in_file_skipped: duplicateInFileSkipped,
        excluded_by_user: excludedByUser,
        requested_by: this.buildActorSnapshot(actor),
        audit_context: context,
      };

      await rowRepository.save(batch.rows);
      const savedBatch = await batchRepository.save(batch);
      if (executionMode === EmployeeImportExecutionModeEnum.NORMAL) {
        await outboxRepository.save(
          outboxRepository.create({
            eventId: crypto.randomUUID(),
            companyId,
            batchId: savedBatch.id,
            eventType: EmployeeImportOutboxEventType.PROCESS_IMPORT_BATCH,
            payload: {
              companyId,
              databaseBatchId: savedBatch.id,
              batchId: savedBatch.batchId,
              requestedByUserId: actor.id ?? null,
              requestedByCompanyUserId: actor.companyMembershipId ?? null,
            },
          }),
        );
      }

      return {
        batch: savedBatch,
        replayed: false,
        queuedRows,
        executionMode,
      };
    });

    if (executionMode === EmployeeImportExecutionModeEnum.SYNC) {
      if (
        ![
          EmployeeImportBatchStatusEnum.COMPLETED,
          EmployeeImportBatchStatusEnum.COMPLETED_WITH_ERRORS,
          EmployeeImportBatchStatusEnum.FAILED,
          EmployeeImportBatchStatusEnum.CANCELLED,
          EmployeeImportBatchStatusEnum.EXPIRED,
        ].includes(result.batch.status)
      ) {
        await this.processQueuedBatch(
          {
            companyId,
            databaseBatchId: result.batch.id,
            batchId: result.batch.batchId,
            requestedByUserId: actor.id ?? null,
            requestedByCompanyUserId: actor.companyMembershipId ?? null,
          },
          `sync-${result.batch.batchId}`,
        );
      }

      return (await this.getResult(
        companyId,
        result.batch.batchId,
      )) as EmployeeImportResponseDto & { rows: Record<string, unknown>[] };
    }

    return this.buildQueuedImportResponse(
      result.batch,
      result.queuedRows ?? 0,
      result.replayed,
    );
  }

  async processQueuedBatch(
    jobData: EmployeeImportJobData,
    workerId: string,
  ): Promise<void> {
    const batch = await this.batchRepository.findOne({
      where: {
        id: jobData.databaseBatchId,
        companyId: jobData.companyId,
      },
      relations: {
        rows: true,
      },
    });

    if (!batch) {
      this.logger.warn(
        `Employee import batch ${jobData.databaseBatchId} was not found for processing.`,
      );
      return;
    }

    if (
      ![
        EmployeeImportBatchStatusEnum.QUEUED,
        EmployeeImportBatchStatusEnum.IMPORTING,
      ].includes(batch.status)
    ) {
      return;
    }

    if (batch.schemaVersion !== EMPLOYEE_IMPORT_SCHEMA_VERSION) {
      // Rows of older templates carry columns this version no longer applies.
      batch.status = EmployeeImportBatchStatusEnum.FAILED;
      batch.failureReason =
        'This import was previewed before the employee import was updated. Upload the file again.';
      batch.completedAt = new Date();
      await this.batchRepository.save(batch);
      return;
    }

    const context = this.buildAuditContextFromBatch(batch);
    const previewDto = this.buildPreviewRequestDtoFromBatch(batch);
    const processValidRowsOnly =
      (batch.metadata?.process_valid_rows_only as boolean | undefined) ?? true;

    const actor = await this.dataSource.transaction(async (manager) => {
      const lockedBatch = await manager
        .getRepository(EmployeeImportBatch)
        .createQueryBuilder('batch')
        .where('batch.id = :id', { id: batch.id })
        .setLock('pessimistic_write')
        .getOne();

      if (!lockedBatch) {
        throw new NotFoundException('Employee import batch not found');
      }
      if (
        ![
          EmployeeImportBatchStatusEnum.QUEUED,
          EmployeeImportBatchStatusEnum.IMPORTING,
        ].includes(lockedBatch.status)
      )
        return null;

      let current = this.buildImportActorFromBatch(lockedBatch, jobData);
      if (lockedBatch.metadata?.organization_intake) {
        try {
          await this.assertRoutedCompany(manager, lockedBatch);
          const active = await this.companiesService.getMembershipContext(
            current.id,
            lockedBatch.companyId,
            manager,
          );
          if (active.membershipId !== lockedBatch.confirmedByCompanyUserId) {
            throw new ForbiddenException('The confirming membership changed.');
          }
          current = {
            ...current,
            companyId: active.companyId,
            companyMembershipId: active.membershipId,
            employeeId: active.employeeId ?? undefined,
            roles: active.roles,
            permissions: active.permissions,
            grants: active.grants,
            companyModules: active.modules,
            scopeOverrides: undefined,
            permissionScopeGroups: undefined,
          };
          companyPermissionDecision(
            current,
            [['employee_import:execute']],
            'company',
          );
          current = narrowActorToPermissions(current, [
            'employee_import:execute',
          ]);
          this.assertPhaseThreeImportPermissions(current, previewDto);
        } catch (error) {
          if (
            !(
              error instanceof ForbiddenException ||
              error instanceof NotFoundException
            )
          )
            throw error;
          lockedBatch.status = EmployeeImportBatchStatusEnum.FAILED;
          lockedBatch.failureReason =
            'The routed company or confirming employee import permissions changed. Review a new preview.';
          lockedBatch.completedAt = new Date();
          await manager.getRepository(EmployeeImportBatch).save(lockedBatch);
          return null;
        }
      }

      lockedBatch.status = EmployeeImportBatchStatusEnum.IMPORTING;
      lockedBatch.startedAt = lockedBatch.startedAt ?? new Date();
      lockedBatch.lastHeartbeatAt = new Date();
      lockedBatch.workerId = workerId;
      lockedBatch.attemptCount += 1;
      await manager.getRepository(EmployeeImportBatch).save(lockedBatch);
      return current;
    });
    if (!actor) return;

    const references = await this.loadReferenceData(jobData.companyId);
    if (batch.metadata?.organization_intake)
      await this.applyActorBranchValidation(
        jobData.companyId,
        actor,
        references.branches,
      );
    const previewRows = batch.rows.map((row) =>
      this.validatePreviewRow(
        jobData.companyId,
        row.rowNumber,
        row.rawData,
        previewDto,
        references,
        actor,
      ),
    );
    this.applyBatchDuplicateValidation(previewRows);
    this.applyManagerValidation(jobData.companyId, previewRows, references);
    const selectedRows = new Map(
      batch.rows
        .filter((row) => row.status === EmployeeImportRowStatusEnum.QUEUED)
        .map((row) => [row.rowNumber, row]),
    );
    const selectedPreviews = previewRows.filter((row) =>
      selectedRows.has(row.rowNumber),
    );
    for (const row of selectedPreviews) {
      if (this.employeeMatchChanged(selectedRows.get(row.rowNumber)!, row)) {
        this.addIssue(
          row,
          'employee_number',
          row.employeeNumber,
          'The employee match changed after confirmation. Review a fresh import.',
        );
      }
    }
    this.applyNumberValidation(selectedPreviews, references);
    previewRows.forEach((row) => {
      row.previewStatus = this.determinePreviewStatus(row);
    });
    const previewRowMap = new Map(
      previewRows.map((row) => [row.rowNumber, row] as const),
    );

    await this.applyNumberReassignments(
      jobData.companyId,
      batch,
      selectedPreviews,
      actor,
    );

    /** Imported employees by lower-cased number: as in the file, and as saved. */
    const importedEmployeesByNumber = new Map<string, number>();
    let createdEmployees = 0;
    let updatedEmployees = 0;
    let createdUsers = 0;
    let existingUsersReused = 0;
    let employeeRoleAssignmentsCompleted = 0;
    let failedUserCreations = 0;

    for (const storedRow of [...batch.rows].sort(
      (left, right) => left.rowNumber - right.rowNumber,
    )) {
      const previewRow = previewRowMap.get(storedRow.rowNumber) ?? null;
      if (
        !previewRow ||
        storedRow.status !== EmployeeImportRowStatusEnum.QUEUED
      ) {
        continue;
      }

      storedRow.status = EmployeeImportRowStatusEnum.PROCESSING;
      storedRow.startedAt = new Date();
      storedRow.attemptCount += 1;
      storedRow.errorCode = null;
      await this.rowRepository.save(storedRow);

      try {
        if (previewRow.previewStatus !== 'READY_FOR_IMPORT') {
          throw new BadRequestException(
            previewRow.errors.join(' ') ||
              this.describeNonReadyPreviewRow(previewRow),
          );
        }
        if (previewRow.matchedEmployeeId !== storedRow.matchedEmployeeId) {
          throw new ConflictException(
            'The employee match changed after confirmation. Upload the file again and review the updated match.',
          );
        }

        const result = await this.dataSource.transaction(async (manager) => {
          const normalizedData = previewRow.normalizedData ?? {};
          const importAction = previewRow.importAction ?? 'CREATE';
          let employeeId: number;
          let createdUserId: number | null = null;
          let linkedUserId: number | null =
            previewRow.existingEmployee?.userId ?? null;
          let userAction: UserAccountAction =
            previewRow.userAccount?.action ?? 'CANNOT_CREATE_USER';
          const employeeRepository = manager.getRepository(Employee);

          if (importAction === 'UPDATE') {
            employeeId = previewRow.matchedEmployeeId!;
            const currentEmployee = await employeeRepository.findOneOrFail({
              where: { id: employeeId, company_id: jobData.companyId },
            });
            await this.hrAccessService.assertCanAccessEmployee(
              actor,
              currentEmployee,
            );
            const updateDto = this.buildEmployeeUpdateDto(
              normalizedData,
              currentEmployee,
            );
            if (Object.keys(updateDto).length > 0) {
              await this.employeesService.update(
                jobData.companyId,
                employeeId,
                updateDto,
                actor,
                context,
              );
            }

            const assignmentChange = this.buildAssignmentChangeDto(
              normalizedData,
              currentEmployee,
            );
            if (assignmentChange) {
              await this.employeeAssignmentService.changeAssignment(
                jobData.companyId,
                employeeId,
                assignmentChange,
                actor,
                context,
                'employee-import',
              );
            }
          } else {
            if (!previewRow.employeeNumber) {
              throw new BadRequestException(
                'Employee Number is required for a new employee.',
              );
            }
            const account = await this.ensureMembershipForImportRow(
              jobData.companyId,
              previewRow,
              manager,
            );

            createdUserId = account.createdUserId;
            linkedUserId = account.linkedUserId;
            userAction = account.userAction;

            const creation = await this.employeesService.createForCompanyUser(
              jobData.companyId,
              account.membership.id,
              this.buildEmployeeCreateDto(
                normalizedData,
                batch,
                account.userAction === 'CREATE_NEW_USER',
              ),
              actor,
              manager,
              previewRow.employeeNumber,
            );
            employeeId = creation.employeeId;
            await recordImportedNumberChange(
              manager,
              jobData.companyId,
              batch.id,
              actor.companyMembershipId ?? null,
              {
                rowNumber: storedRow.rowNumber,
                employeeId,
                userId: account.linkedUserId,
                previousEmployeeNumber: null,
                previousUserNumber: account.previousUserNumber ?? null,
                employeeNumber: previewRow.employeeNumber,
                email: null,
              },
            );
          }

          const employee = await employeeRepository.findOneOrFail({
            where: { id: employeeId, company_id: jobData.companyId },
          });

          const primaryBranchId = this.toNumber(normalizedData.branch_id);
          if (linkedUserId && primaryBranchId) {
            await this.branchesService.grantAccess(
              jobData.companyId,
              primaryBranchId,
              linkedUserId,
              manager,
            );
          }

          const annualLeaveDays = normalizedData.annual_leave_balance;
          const sickLeaveDays = normalizedData.sick_leave_balance;
          const proposedContractType = Object.values(
            EmploymentContractType,
          ).find((value) => value === normalizedData.contract_type);
          const annualLeaveBalance =
            typeof annualLeaveDays === 'number'
              ? await this.applyLeaveOpeningBalance(
                  jobData.companyId,
                  employee,
                  'annual_leave_balance',
                  annualLeaveDays,
                  batch,
                  storedRow,
                  actor,
                  manager,
                )
              : null;

          const sickLeaveBalance =
            typeof sickLeaveDays === 'number'
              ? await this.applyLeaveOpeningBalance(
                  jobData.companyId,
                  employee,
                  'sick_leave_balance',
                  sickLeaveDays,
                  batch,
                  storedRow,
                  actor,
                  manager,
                )
              : null;

          if (
            proposedContractType &&
            proposedContractType !== employee.proposed_contract_type
          ) {
            const update = await employeeRepository.update(
              { id: employeeId, company_id: jobData.companyId },
              { proposed_contract_type: proposedContractType },
            );
            if (update.affected !== 1) {
              throw new NotFoundException('Employee not found');
            }
          }

          return {
            employee,
            createdUserId,
            linkedUserId,
            action: importAction,
            userAction,
            annualLeaveBalance,
            sickLeaveBalance,
          };
        });

        const employeeNumber = result.employee.employee_no?.trim();
        if (employeeNumber) {
          importedEmployeesByNumber.set(
            employeeNumber.toLowerCase(),
            result.employee.id,
          );
          storedRow.employeeNumber = employeeNumber;
        }
        // Manager references can use the workbook number for new and existing staff.
        const sourceNumber = this.optionalString(
          previewRow.normalizedData?.employee_number,
        );
        if (sourceNumber) {
          importedEmployeesByNumber.set(
            sourceNumber.toLowerCase(),
            result.employee.id,
          );
        }

        storedRow.createdEmployeeId = result.employee.id;
        storedRow.createdUserId = result.createdUserId;
        storedRow.status =
          result.action === 'UPDATE'
            ? EmployeeImportRowStatusEnum.UPDATED
            : EmployeeImportRowStatusEnum.IMPORTED;
        storedRow.processedAt = new Date();
        storedRow.resultData = {
          ...(storedRow.resultData ?? {}),
          final_status: 'IMPORTED',
          status:
            result.action === 'UPDATE'
              ? EmployeeImportRowStatusEnum.UPDATED
              : EmployeeImportRowStatusEnum.IMPORTED,
          employee_id: result.employee.id,
          user_id: result.linkedUserId,
          user_account: {
            ...(previewRow.userAccount ?? {}),
            action:
              result.userAction ??
              previewRow.userAccount?.action ??
              'REUSE_EXISTING_LINKED_USER',
          },
          ...(result.annualLeaveBalance
            ? { annual_leave_balance: result.annualLeaveBalance }
            : {}),
          ...(result.sickLeaveBalance
            ? { sick_leave_balance: result.sickLeaveBalance }
            : {}),
        };
        await this.rowRepository.save(storedRow);

        if (result.action === 'UPDATE') {
          updatedEmployees += 1;
        } else {
          createdEmployees += 1;
        }

        if (result.createdUserId) {
          createdUsers += 1;
          employeeRoleAssignmentsCompleted += 1;
        } else if (result.userAction === 'REUSE_EXISTING_LINKED_USER') {
          existingUsersReused += 1;
        }
      } catch (error) {
        storedRow.status = EmployeeImportRowStatusEnum.FAILED;
        storedRow.errorCode = 'IMPORT_FAILED';
        storedRow.lastErrorAt = new Date();
        storedRow.processedAt = new Date();
        storedRow.errors = [
          ...(storedRow.errors ?? []),
          error instanceof Error ? error.message : 'Import failed',
        ];
        storedRow.resultData = {
          ...(storedRow.resultData ?? {}),
          final_status: 'IMPORT_FAILED',
          status: EmployeeImportRowStatusEnum.FAILED,
        };
        await this.rowRepository.save(storedRow);

        if (
          previewRow.userAccount?.action === 'CREATE_NEW_USER' ||
          previewRow.userAccount?.action === 'CANNOT_CREATE_USER'
        ) {
          failedUserCreations += 1;
        }

        if (!processValidRowsOnly) {
          batch.status = EmployeeImportBatchStatusEnum.FAILED;
          batch.failureReason =
            error instanceof Error ? error.message : 'Import failed';
          break;
        }
      } finally {
        await this.batchRepository.update(batch.id, {
          lastHeartbeatAt: new Date(),
        });
      }
    }

    await this.applyManagerAssignments(
      jobData.companyId,
      batch.rows,
      importedEmployeesByNumber,
      actor,
      context,
    );
    batch.rows = await this.rowRepository.find({
      where: { batchId: batch.id },
      order: { rowNumber: 'ASC' },
    });

    batch.totalRows = batch.rows.length;
    batch.successfulRows = batch.rows.filter((row) =>
      [
        EmployeeImportRowStatusEnum.IMPORTED,
        EmployeeImportRowStatusEnum.UPDATED,
      ].includes(row.status),
    ).length;
    const skippedRows = batch.rows.filter(
      (row) => row.status === EmployeeImportRowStatusEnum.SKIPPED,
    ).length;
    batch.failedRows = batch.rows.filter(
      (row) => row.status === EmployeeImportRowStatusEnum.FAILED,
    ).length;
    batch.warningRows = batch.rows.filter(
      (row) => (row.warnings?.length ?? 0) > 0,
    ).length;
    batch.createdEmployees = createdEmployees;
    batch.updatedEmployees = updatedEmployees;
    batch.createdUsers = createdUsers;
    batch.completedAt = new Date();
    batch.metadata = {
      ...(batch.metadata ?? {}),
      skipped_rows: skippedRows,
      existing_users_reused: existingUsersReused,
      employee_role_assignments_completed: employeeRoleAssignmentsCompleted,
      failed_user_creations: failedUserCreations,
    };
    const summary = {
      totalUploaded: batch.rows.length,
      selectedForImport: batch.rows.filter(
        (row) =>
          row.status !== EmployeeImportRowStatusEnum.SKIPPED &&
          row.status !== EmployeeImportRowStatusEnum.INVALID,
      ).length,
      successfullyImported: batch.successfulRows,
      usersCreated: createdUsers,
      existingUsersReused,
      employeeRoleAssignmentsCompleted,
      failedUserCreations,
      failedDuringImport: batch.failedRows,
      userProvisioningMessage:
        createdUsers > 0
          ? 'Imported employees with an email can sign in with the default employee import password and must change it on first login. Employees without an email can sign in once HR adds their email.'
          : undefined,
    };
    batch.validationSummary = {
      ...(batch.validationSummary ?? {}),
      preview: this.buildPreviewSummary(previewRows),
      result: summary,
    };

    if (batch.status !== EmployeeImportBatchStatusEnum.FAILED) {
      batch.status =
        batch.failedRows > 0 || skippedRows > 0
          ? EmployeeImportBatchStatusEnum.COMPLETED_WITH_ERRORS
          : EmployeeImportBatchStatusEnum.COMPLETED;
    }

    const resultWorkbook = await this.buildResultWorkbook(batch);
    const storedResultWorkbook = await this.filesService.savePrivateBufferFile({
      buffer: resultWorkbook.buffer,
      fileName: resultWorkbook.fileName,
      mimeType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      directorySegments: [
        'employee-imports',
        String(jobData.companyId),
        batch.batchId,
        'results',
      ],
      fileNamePrefix: 'result',
      allowedMimeTypes: [
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ],
      maxFileSizeBytes: this.getMaxImportFileSizeBytes(),
    });

    batch.resultFilePath = storedResultWorkbook.publicPath;
    batch.resultFileChecksum = crypto
      .createHash('sha256')
      .update(resultWorkbook.buffer)
      .digest('hex');

    await this.batchRepository.save(batch);
  }

  async listHistory(companyId: number, query: EmployeeImportHistoryQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [items, total] = await this.batchRepository.findAndCount({
      where: { companyId },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      data: items.map((item) => this.mapBatch(item)),
      meta: buildPaginationMeta(total, items.length, limit, page),
    };
  }

  async getPreview(
    companyId: number,
    batchId: string,
    actor?: AuthenticatedUser,
  ) {
    const batch = await this.batchRepository.findOne({
      where: { companyId, batchId },
      relations: { rows: true },
    });

    if (!batch) {
      throw new NotFoundException('Employee import batch not found');
    }
    if (batch.metadata?.organization_intake) {
      companyPermissionDecision(
        actor,
        [['employee_import:read-history']],
        'company',
      );
    }

    const rows = [...(batch.rows ?? [])]
      .sort((left, right) => left.rowNumber - right.rowNumber)
      .map((row) => this.buildPreviewResponseRow(row, null));
    const storedPreviewSummary =
      batch.validationSummary?.preview &&
      typeof batch.validationSummary.preview === 'object' &&
      !Array.isArray(batch.validationSummary.preview)
        ? (batch.validationSummary.preview as Record<string, unknown>)
        : null;
    const summary =
      storedPreviewSummary ?? this.buildStoredPreviewSummary(rows);
    const readyForImport =
      typeof summary.readyForImport === 'number'
        ? summary.readyForImport
        : rows.filter((row) => row.status === 'READY_FOR_IMPORT').length;
    const invalidRecords =
      typeof summary.invalidRecords === 'number'
        ? summary.invalidRecords
        : rows.filter((row) => row.status === 'INVALID_RECORD').length;
    const duplicateInFileRecords =
      typeof summary.duplicateInFileRecords === 'number'
        ? summary.duplicateInFileRecords
        : rows.filter((row) => row.status === 'DUPLICATE_IN_FILE').length;

    return {
      batchId: batch.batchId,
      previewToken: null,
      status: batch.status,
      importMode: batch.importMode,
      previewExpiresAt: batch.previewExpiresAt,
      process_valid_rows_only:
        (batch.metadata?.process_valid_rows_only as boolean | undefined) ??
        true,
      totalRows: batch.totalRows,
      validRows: readyForImport,
      invalidRows: invalidRecords,
      duplicateRows: duplicateInFileRecords,
      rowsReadyForImport: readyForImport,
      summary,
      fileWarnings: Array.isArray(batch.metadata?.file_warnings)
        ? (batch.metadata.file_warnings as unknown[]).filter(
            (value): value is string => typeof value === 'string',
          )
        : [],
      rows,
    };
  }

  async getResult(
    companyId: number,
    batchId: string,
    actor?: AuthenticatedUser,
  ) {
    const batch = await this.batchRepository.findOne({
      where: { companyId, batchId },
      relations: { rows: true },
    });

    if (!batch) {
      throw new NotFoundException('Employee import batch not found');
    }
    if (actor && batch.metadata?.organization_intake) {
      companyPermissionDecision(
        actor,
        [['employee_import:download-result']],
        'company',
      );
    }

    const rows = [...(batch.rows ?? [])]
      .sort((left, right) => left.rowNumber - right.rowNumber)
      .map((row) => this.buildRowResult(row));
    const previewSummary =
      batch.validationSummary?.preview &&
      typeof batch.validationSummary.preview === 'object' &&
      !Array.isArray(batch.validationSummary.preview)
        ? (batch.validationSummary.preview as Record<string, unknown>)
        : null;
    const resultSummary =
      batch.validationSummary?.result &&
      typeof batch.validationSummary.result === 'object' &&
      !Array.isArray(batch.validationSummary.result)
        ? (batch.validationSummary.result as Record<string, unknown>)
        : null;

    return {
      ...this.mapBatch(batch),
      previewToken: null,
      previewExpiresAt: batch.previewExpiresAt,
      summary: resultSummary ?? null,
      previewSummary: previewSummary ?? null,
      rows,
    };
  }

  async downloadResult(
    companyId: number,
    batchId: string,
    actor?: AuthenticatedUser,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const batch = await this.batchRepository.findOne({
      where: { companyId, batchId },
      relations: { rows: true },
    });

    if (!batch) {
      throw new NotFoundException('Employee import batch not found');
    }
    if (batch.metadata?.organization_intake) {
      companyPermissionDecision(
        actor,
        [['employee_import:download-result']],
        'company',
      );
    }

    return this.buildResultWorkbook(batch);
  }

  private async persistPreviewBatch(
    companyId: number,
    file: UploadedExcelFile,
    dto: EmployeeImportPreviewRequestDto,
    actor: AuthenticatedUser,
    rows: PreviewRow[],
    fileWarnings: string[] = [],
    routed?: RoutedPreview,
  ): Promise<{ batch: EmployeeImportBatch; previewToken: string }> {
    const batchId = this.generateBatchId();
    const previewToken = crypto.randomBytes(24).toString('hex');
    const checksum = crypto
      .createHash('sha256')
      .update(file.buffer)
      .digest('hex');
    const sourceMimeType = file.originalname.toLowerCase().endsWith('.csv')
      ? 'text/csv'
      : XLSX_MIME_TYPE;
    const storedSourceFile = await this.filesService.savePrivateBufferFile({
      buffer: file.buffer,
      fileName: file.originalname,
      fileSize: file.size,
      mimeType: sourceMimeType,
      directorySegments: [
        'employee-imports',
        String(companyId),
        batchId,
        'source',
      ],
      fileNamePrefix: 'source',
      allowedMimeTypes: [sourceMimeType],
      maxFileSizeBytes: this.getMaxImportFileSizeBytes(),
    });
    const duplicateRows = rows.filter((row) =>
      row.errors.some((error) => error.toLowerCase().includes('duplicate')),
    ).length;
    routed?.sourcePaths.push(storedSourceFile.publicPath);
    const batchRepository =
      routed?.manager.getRepository(EmployeeImportBatch) ??
      this.batchRepository;
    const rowRepository =
      routed?.manager.getRepository(EmployeeImportRow) ?? this.rowRepository;

    const batch = batchRepository.create({
      batchId,
      companyId,
      schemaVersion: EMPLOYEE_IMPORT_SCHEMA_VERSION,
      previewTokenHash: this.hashPreviewToken(previewToken),
      importMode: dto.import_mode ?? EmployeeImportModeEnum.CREATE_ONLY,
      status: EmployeeImportBatchStatusEnum.PREVIEW_READY,
      originalFileName: file.originalname,
      fileSize: String(file.size),
      fileChecksum: checksum,
      sourceFilePath: storedSourceFile.publicPath,
      sourceMimeType: storedSourceFile.mimeType,
      uploadedByCompanyUserId: actor.companyMembershipId ?? null,
      previewExpiresAt: new Date(Date.now() + this.getPreviewTtlMs()),
      totalRows: rows.length,
      validRows: rows.filter((row) => row.previewStatus === 'READY_FOR_IMPORT')
        .length,
      invalidRows: rows.filter(
        (row) => row.previewStatus !== 'READY_FOR_IMPORT',
      ).length,
      duplicateRows,
      validationSummary: this.buildValidationSummary(rows),
      metadata: {
        process_valid_rows_only: dto.process_valid_rows_only ?? true,
        activation_mode:
          dto.activation_mode ??
          EmployeeImportActivationModeEnum.CREATE_ONBOARDING,
        import_reason: this.optionalString(dto.import_reason) ?? null,
        file_warnings: fileWarnings,
        ...(routed && {
          organization_intake: {
            organization_id: routed.organizationId,
            intake_id: routed.intakeId,
            uploader_id: actor.id,
            request_hash: routed.requestHash,
          },
        }),
      },
    });

    const savedBatch = await batchRepository.save(batch);
    const rowEntities = rows.map((row) =>
      rowRepository.create({
        batchId: savedBatch.id,
        rowNumber: row.rowNumber,
        rowKey: this.createRowKey(batchId, row.rowNumber, row.normalizedData),
        status: row.errors.length
          ? EmployeeImportRowStatusEnum.INVALID
          : EmployeeImportRowStatusEnum.READY,
        employeeName: row.employeeName,
        employeeNumber: row.employeeNumber,
        importAction: row.importAction,
        rawData: row.rawData,
        normalizedData: row.normalizedData,
        warnings: row.warnings,
        errors: row.errors,
        matchedEmployeeId: row.matchedEmployeeId,
        resultData: {
          preview_status: row.previewStatus,
          identifier: row.identifier,
          issues: row.issues,
          matched_by: row.matchedBy,
          existing_employee: row.existingEmployee,
          number_change: row.numberChange,
          duplicate_in_file: row.duplicateInFile,
          user_account: row.userAccount,
        },
      }),
    );
    await rowRepository.save(rowEntities);
    savedBatch.rows = rowEntities;
    return {
      batch: savedBatch,
      previewToken,
    };
  }

  private async assertRoutedCompany(
    manager: EntityManager,
    batch: EmployeeImportBatch,
  ) {
    const routing = batch.metadata?.organization_intake as
      | { organization_id?: number }
      | undefined;
    if (!routing) return;
    const [company] = await manager.query<{ id: number }[]>(
      `SELECT c.id FROM companies c JOIN organizations o ON o.id=c.organization_id AND o.status='active'
       WHERE c.id=$1 AND c.organization_id=$2 AND c.status='active' FOR SHARE OF c, o`,
      [batch.companyId, routing.organization_id],
    );
    if (!company)
      throw new ForbiddenException(
        'The routed company is outside the original organization.',
      );
  }

  private validatePreviewRow(
    companyId: number,
    rowNumber: number,
    values: Record<string, unknown>,
    dto: EmployeeImportPreviewRequestDto,
    references: ReferenceData,
    actor?: AuthenticatedUser,
  ): PreviewRow {
    const identifier = this.buildPreviewIdentifier(values);
    const row: PreviewRow = {
      rowNumber,
      identifier,
      rawData: values,
      normalizedData: {},
      errors: [],
      warnings: [],
      issues: [],
      importAction: null,
      matchedEmployeeId: null,
      matchedBy: [],
      existingEmployee: null,
      duplicateInFile: [],
      previewStatus: 'READY_FOR_IMPORT',
      employeeNumber: null,
      employeeName: identifier,
      userAccount: null,
    };
    const normalizedData: Record<string, unknown> = {};
    const warnings: string[] = [];
    const raw = (key: ImportColumn) => values[key] ?? null;

    // Text columns are read as text: numbers typed into General cells are
    // turned back into strings (Excel has already dropped any leading zero).
    const firstName = this.optionalString(values.first_name);
    const middleName = this.optionalString(values.middle_name);
    const lastName = this.optionalString(values.last_name);
    const email = this.optionalString(values.email)?.toLowerCase() ?? null;
    const genderText = this.optionalString(values.gender);
    const gender = this.resolveGender(genderText);
    const rawEmployeeNumber = values.employee_number;
    const employeeNumber =
      this.optionalString(rawEmployeeNumber) === null
        ? null
        : String(rawEmployeeNumber);
    const phone = this.optionalString(values.phone);
    const nationality = this.optionalString(values.nationality);
    const managerEmployeeNumber = this.optionalString(
      values.manager_employee_number,
    );

    if (!firstName)
      this.addIssue(
        row,
        'first_name',
        raw('first_name'),
        'First Name is required.',
      );
    if (!lastName)
      this.addIssue(
        row,
        'last_name',
        raw('last_name'),
        'Last Name is required.',
      );
    this.checkLength(row, 'first_name', firstName, 100);
    this.checkLength(row, 'middle_name', middleName, 100);
    this.checkLength(row, 'last_name', lastName, 100);
    this.checkLength(row, 'employee_number', employeeNumber, 50);
    if (
      (rawEmployeeNumber != null &&
        rawEmployeeNumber !== '' &&
        typeof rawEmployeeNumber !== 'string' &&
        (typeof rawEmployeeNumber !== 'number' ||
          !Number.isSafeInteger(rawEmployeeNumber))) ||
      (employeeNumber &&
        (employeeNumber.trim() !== employeeNumber ||
          /\p{Cc}/u.test(employeeNumber)))
    ) {
      this.addIssue(
        row,
        'employee_number',
        employeeNumber,
        'Enter the exact Employee Number as Text, with no surrounding whitespace or control characters.',
      );
    }
    this.checkLength(row, 'nationality', nationality, 100);
    this.checkLength(row, 'manager_employee_number', managerEmployeeNumber, 50);

    if (!genderText) {
      this.addIssue(
        row,
        'gender',
        raw('gender'),
        'Gender is required. Use Male or Female.',
      );
    } else if (!gender) {
      this.addIssue(
        row,
        'gender',
        genderText,
        `Gender "${genderText}" is not valid. Use Male or Female.`,
      );
    }

    if (!email && !phone) {
      this.addIssue(
        row,
        'email',
        null,
        'Enter an Email or a Phone Number. The email is used to sign in.',
      );
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      this.addIssue(
        row,
        'email',
        raw('email'),
        `Email "${email}" is not a valid email address.`,
      );
    }
    if (phone && !/^\+?[0-9][0-9()\s-]{5,24}$/.test(phone)) {
      this.addIssue(
        row,
        'phone',
        raw('phone'),
        `Phone Number "${phone}" is not valid. Use digits, optionally starting with +, for example +255712345678.`,
      );
    } else if (typeof values.phone === 'number' && phone && phone.length < 10) {
      warnings.push(
        `Phone Number ${phone} was saved by Excel as a number, so a leading 0 was probably dropped. Format the Phone Number column as Text and type it again, or use the +255 format.`,
      );
    }

    for (const [field, options] of [
      ['employee_category', Object.values(EmployeeCategory)],
      ['working_arrangement', Object.values(WorkingArrangement)],
      ['contract_type', Object.values(EmploymentContractType)],
    ] as const) {
      const text = this.optionalString(values[field]);
      const code = text
        ?.toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .replace(/_EMPLOYEE$/, '');
      const resolved = options.find((option) => option === code);
      if (text && !resolved)
        this.addIssue(
          row,
          field,
          text,
          `${columnLabel(field)} "${text}" is not valid. Choose one of: ${options.map((option) => readableCode(String(option))).join(', ')}.`,
        );
      normalizedData[field] = resolved ?? null;
    }

    const branchCode = this.optionalString(values.branch_code);
    const departmentCode = this.optionalString(values.department_code);
    const positionCode = this.optionalString(values.position_code);
    const branch = this.resolveBranchReference(branchCode, references.branches);
    const department = this.resolveDepartmentReference(
      departmentCode,
      references.departments,
    );
    const position = this.resolvePositionReference(
      positionCode,
      references.positions,
    );

    if (branchCode && !branch) {
      this.addIssue(
        row,
        'branch_code',
        branchCode,
        `Branch "${branchCode}" was not found. Use a code from the Branches sheet.`,
      );
    }
    if (departmentCode && !department) {
      this.addIssue(
        row,
        'department_code',
        departmentCode,
        `Department "${departmentCode}" was not found. Use a code from the Departments sheet.`,
      );
    }
    if (positionCode && !position) {
      this.addIssue(
        row,
        'position_code',
        positionCode,
        `Position "${positionCode}" was not found. Use a code from the Positions sheet.`,
      );
    }
    if (branch && department?.branch_id && department.branch_id !== branch.id) {
      this.addIssue(
        row,
        'department_code',
        departmentCode,
        `Department "${departmentCode}" is not in Branch "${branchCode}". Choose a department listed for that branch on the Departments sheet.`,
      );
    }
    if (
      position &&
      department &&
      !this.isPositionAvailableForDepartment(
        position,
        department.id,
        references.departmentPositionMappings,
      )
    ) {
      this.addIssue(
        row,
        'position_code',
        positionCode,
        `Position "${positionCode}" is not in Department "${departmentCode}". Choose a position listed for that department on the Positions sheet.`,
      );
    }
    if (
      position &&
      branch &&
      !this.isPositionAvailableForBranch(
        position,
        branch.id,
        references.departments,
        references.departmentPositionMappings,
      )
    ) {
      this.addIssue(
        row,
        'position_code',
        positionCode,
        `Position "${positionCode}" is not available in Branch "${branchCode}".`,
      );
    }

    const matchedEmployee = this.matchExistingEmployee(
      employeeNumber,
      email,
      references,
    );
    const importMode = dto.import_mode ?? EmployeeImportModeEnum.CREATE_ONLY;
    let importAction: string | null = null;

    if (matchedEmployee) {
      importAction = 'UPDATE';
      row.matchedBy = matchedEmployee.matchedBy;
      row.existingEmployee = matchedEmployee.employee;
      if (importMode === EmployeeImportModeEnum.CREATE_ONLY) {
        this.addIssue(
          row,
          matchedEmployee.matchedBy[0] ?? 'employee',
          employeeNumber ?? email,
          `This employee already exists (${matchedEmployee.employee.fullName}). The import is set to add new employees only.`,
          'Exclude this row, or choose an import mode that updates existing employees.',
          'existing',
        );
      }
    } else {
      importAction = 'CREATE';
      if (importMode === EmployeeImportModeEnum.UPDATE_EXISTING) {
        this.addIssue(
          row,
          'employee',
          employeeNumber ?? email,
          'No existing employee matches this row. The import is set to update existing employees only.',
          'Use the Employee Number or Email of an existing employee.',
        );
      }
    }
    row.importAction = importAction;

    if (importAction === 'CREATE') {
      for (const field of [
        'employment_date',
        'branch_code',
        'department_code',
        'position_code',
      ] as const) {
        if (!this.optionalString(values[field])) {
          this.addIssue(
            row,
            field,
            raw(field),
            `${columnLabel(field)} is required for a new employee.`,
          );
        }
      }
    }

    const today = this.getTodayIsoDate();
    const employmentDate = this.parseDateColumn(row, values, 'employment_date');
    if (employmentDate && employmentDate > today) {
      this.addIssue(
        row,
        'employment_date',
        raw('employment_date'),
        `Hire Date ${this.formatDisplayDate(employmentDate)} is in the future. Import employees once they have started.`,
      );
    }
    const dateOfBirth = this.parseDateColumn(row, values, 'date_of_birth');
    if (dateOfBirth && dateOfBirth > today) {
      this.addIssue(
        row,
        'date_of_birth',
        raw('date_of_birth'),
        'Date of Birth cannot be in the future.',
      );
    } else if (dateOfBirth && employmentDate && dateOfBirth >= employmentDate) {
      this.addIssue(
        row,
        'date_of_birth',
        raw('date_of_birth'),
        'Date of Birth must be before the Hire Date.',
      );
    }

    this.validateProbationEndDate(
      row,
      values,
      normalizedData,
      employmentDate,
      warnings,
    );

    const resolvedTimetable =
      importAction === 'CREATE'
        ? selectDefaultEmployeeTimetable(
            references.timetables.filter(
              (timetable) =>
                timetable.isDefault &&
                timetable.status === TimetableStatusEnum.ACTIVE,
            ),
            branch?.id ?? null,
          )
        : null;
    const resolvedShift = this.resolveDefaultShiftForImport(
      resolvedTimetable,
      employmentDate,
      references.shifts,
    );

    normalizedData.first_name = firstName ?? null;
    normalizedData.middle_name = middleName;
    normalizedData.last_name = lastName ?? null;
    normalizedData.employee_number = employeeNumber;
    normalizedData.email = email;
    normalizedData.phone = phone;
    normalizedData.gender = gender;
    normalizedData.date_of_birth = dateOfBirth;
    normalizedData.nationality = nationality;
    normalizedData.employment_date = employmentDate;
    normalizedData.branch_code = branch?.code ?? null;
    normalizedData.branch_id = branch?.id ?? null;
    normalizedData.branch_name = branch?.name ?? null;
    normalizedData.department_code = department?.code ?? null;
    normalizedData.department_id = department?.id ?? null;
    normalizedData.department_name = department?.name ?? null;
    normalizedData.position_code = position?.code ?? null;
    normalizedData.position_id = position?.id ?? null;
    normalizedData.position_name = position?.name ?? null;
    normalizedData.manager_employee_number = managerEmployeeNumber;
    normalizedData.shift_code = resolvedShift?.code ?? null;
    normalizedData.shift_id = resolvedShift?.id ?? null;
    normalizedData.shift_name = resolvedShift?.name ?? null;
    normalizedData.timetable_code = resolvedTimetable?.code ?? null;
    normalizedData.timetable_id = resolvedTimetable?.id ?? null;
    normalizedData.timetable_name = resolvedTimetable?.name ?? null;

    this.validateLeaveOpeningBalance(
      'annual_leave_balance',
      row,
      values,
      normalizedData,
      dto,
      references.annualLeaveType,
      actor,
    );
    this.validateLeaveOpeningBalance(
      'sick_leave_balance',
      row,
      values,
      normalizedData,
      dto,
      references.sickLeaveType,
      actor,
    );

    row.normalizedData = normalizedData;
    row.warnings = [...row.warnings, ...warnings];
    row.matchedEmployeeId = matchedEmployee?.employee.id ?? null;
    row.employeeNumber = employeeNumber;
    row.employeeName = [firstName, middleName, lastName]
      .filter((value): value is string => Boolean(value))
      .join(' ')
      .trim();
    row.identifier = row.employeeName || identifier;
    row.userAccount = this.buildUserAccountPreview(
      companyId,
      row,
      references,
      email,
    );
    row.previewStatus = this.determinePreviewStatus(row);

    return row;
  }

  /** Male/Female in any case; M and F are accepted too. */
  private resolveGender(
    value: string | null,
  ): (typeof GENDER_VALUES)[number] | null {
    const text = value?.trim().toLowerCase();
    if (!text) return null;
    if (text === 'm') return 'male';
    if (text === 'f') return 'female';
    return GENDER_VALUES.find((gender) => gender === text) ?? null;
  }

  private checkLength(
    row: PreviewRow,
    field: ImportColumn,
    value: string | null,
    max: number,
  ): void {
    if (value && value.length > max) {
      this.addIssue(
        row,
        field,
        value,
        `${columnLabel(field)} must be ${max} characters or fewer (it has ${value.length}).`,
      );
    }
  }

  private parseDateColumn(
    row: PreviewRow,
    values: Record<string, unknown>,
    field: ImportColumn,
  ): string | null {
    const problems: string[] = [];
    const date = this.parseDate(values[field], columnLabel(field), problems);
    problems.forEach((problem) =>
      this.addIssue(row, field, values[field] ?? null, problem),
    );
    return date;
  }

  /**
   * One optional date for employees still on probation: probation runs from
   * the hire date to this date. Existing employees use the Probation module.
   */
  private validateProbationEndDate(
    row: PreviewRow,
    values: Record<string, unknown>,
    normalized: Record<string, unknown>,
    hireDate: string | null,
    warnings: string[],
  ): void {
    normalized.probation_end_date = null;
    const end = this.parseDateColumn(row, values, 'probation_end_date');
    if (!end) return;
    const label = columnLabel('probation_end_date');
    if (row.importAction === 'UPDATE') {
      this.addIssue(
        row,
        'probation_end_date',
        values.probation_end_date ?? null,
        `${label} is only imported for new employees. Record probation for an existing employee in Employees › Probation.`,
      );
      return;
    }
    if (!hireDate) return; // the Hire Date problem is already reported
    if (end <= hireDate) {
      this.addIssue(
        row,
        'probation_end_date',
        values.probation_end_date ?? null,
        `${label} must be after the Hire Date (${this.formatDisplayDate(hireDate)}).`,
      );
      return;
    }
    const maxDays = Number(
      this.configService.get('PROBATION_MAX_TOTAL_DAYS') ?? 365,
    );
    const days = (Date.parse(end) - Date.parse(hireDate)) / 86_400_000 + 1;
    if (days > maxDays) {
      this.addIssue(
        row,
        'probation_end_date',
        values.probation_end_date ?? null,
        `Probation can last at most ${maxDays} days from the Hire Date; this one lasts ${days} days.`,
      );
      return;
    }
    if (end < this.getTodayIsoDate()) {
      warnings.push(
        `${label} ${this.formatDisplayDate(end)} has passed, so the probation review will show as overdue.`,
      );
    }
    normalized.probation_end_date = end;
  }

  private validateLeaveOpeningBalance(
    field: LeaveBalanceColumn,
    row: PreviewRow,
    values: Record<string, unknown>,
    normalized: Record<string, unknown>,
    dto: EmployeeImportPreviewRequestDto,
    leaveType: LeaveType | null,
    actor?: AuthenticatedUser,
  ): void {
    normalized[field] = null;
    const value = values[field];
    const text =
      typeof value === 'number'
        ? String(Number(value.toFixed(6)))
        : (this.optionalString(value) ?? '');
    if (!text) return;
    const label = columnLabel(field);
    const add = (message: string) =>
      this.addIssue(row, field, value ?? null, message);
    const parsed = parseLeaveBalanceDecimal(text);
    if (parsed.kind === 'invalid' || parsed.kind === 'empty') {
      add(
        `${label} "${text}" is not a number. Enter days, for example 12 or -2.5.`,
      );
      return;
    }
    if (parsed.kind === 'precision') {
      add(
        `${label} can have at most 2 decimal places, for example 12.5 or 12.25.`,
      );
      return;
    }
    if (Math.abs(parsed.value) > LEAVE_BALANCE_MAX_DAYS) {
      add(
        `${label} must be between -${LEAVE_BALANCE_MAX_DAYS} and ${LEAVE_BALANCE_MAX_DAYS} days.`,
      );
      return;
    }
    const isAnnual = field === 'annual_leave_balance';
    if (row.importAction === 'UPDATE') {
      if (
        !hasPermission(actor?.permissions, LEAVE_BALANCE_BULK_IMPORT_PERMISSION)
      ) {
        add(
          'You need permission to import leave balances for existing employees.',
        );
        return;
      }
      if (
        row.existingEmployee?.employmentStatus !== EmploymentStatusEnum.ACTIVE
      ) {
        add(`${label} can only be set for active employees.`);
        return;
      }
    } else if (
      (dto.activation_mode ??
        EmployeeImportActivationModeEnum.CREATE_ONBOARDING) !==
      EmployeeImportActivationModeEnum.MIGRATE_AS_ACTIVE
    ) {
      add(
        `${label} is only imported when employees are migrated as Active. New hires get their balance from the leave policy, so leave this cell blank.`,
      );
      return;
    }
    if (!leaveType) {
      add(
        `No active ${isAnnual ? 'Annual' : 'Sick'} leave type (code ${isAnnual ? ANNUAL_LEAVE_TYPE_CODE : SICK_LEAVE_TYPE_CODE}) is set up for this company. Set it up in Leave Management, or leave ${label} blank.`,
      );
      return;
    }
    if (
      !isEmployeeEligibleForLeaveType(
        { gender: this.optionalString(normalized.gender) },
        leaveType,
      )
    ) {
      add(
        `The employee is not eligible for the company's ${leaveType.name} type.`,
      );
      return;
    }
    normalized[field] = parsed.value;
  }

  /** Write the available days through the leave ledger inside the import row transaction. */
  private async applyLeaveOpeningBalance(
    companyId: number,
    employee: Employee,
    field: LeaveBalanceColumn,
    days: number,
    batch: EmployeeImportBatch,
    row: EmployeeImportRow,
    actor: AuthenticatedUser,
    manager: EntityManager,
  ): Promise<{ days: number; leave_year: string; leave_balance_id: number }> {
    const isAnnual = field === 'annual_leave_balance';
    const leaveType = await manager.getRepository(LeaveType).findOne({
      where: {
        company_id: companyId,
        code: ILike(isAnnual ? ANNUAL_LEAVE_TYPE_CODE : SICK_LEAVE_TYPE_CODE),
        status: LeaveRecordStatusEnum.ACTIVE,
      },
    });
    if (!leaveType) {
      throw new BadRequestException(
        `The ${isAnnual ? 'Annual' : 'Sick'} leave type was removed or deactivated after the preview, so ${columnLabel(field)} could not be saved. Upload the file again.`,
      );
    }
    if (
      employee.employment_status !== EmploymentStatusEnum.ACTIVE ||
      !isEmployeeEligibleForLeaveType(employee, leaveType)
    ) {
      throw new BadRequestException(
        `${columnLabel(field)} can only be set for active employees eligible for the configured leave type.`,
      );
    }
    const today = this.getTodayIsoDate();
    const assignment = await this.leaveBalanceService.resolvePolicyAssignment(
      companyId,
      employee,
      leaveType.id,
      manager,
      undefined,
      today,
    );
    const leaveYear = this.leaveBalanceService.cycleForDate(
      this.leaveBalanceService.effectiveAccrual(assignment),
      today,
      employee,
    ).label;
    const balance = await this.leaveBalanceService.ensureBalanceForEmployee(
      companyId,
      employee,
      leaveType.id,
      leaveYear,
      manager,
      { leaveType, asOfDate: today, forceRecalculate: true },
    );
    if (
      row.importAction === 'UPDATE' &&
      calculateAvailableLeaveDays(balance) === days
    ) {
      return { days, leave_year: leaveYear, leave_balance_id: balance.id };
    }
    await this.leaveBalanceLedgerService.applyManualAdjustment(
      balance,
      {
        companyId,
        employeeId: employee.id,
        leaveTypeId: leaveType.id,
        leaveYear,
        effectiveDate: today,
        mode: LeaveBalanceAdjustmentModeEnum.SET,
        amount: days,
        reason: `Opening balance from employee import ${batch.batchId}`,
        createdByCompanyUserId: actor.companyMembershipId ?? null,
        idempotencyKey: `employee-import:${batch.id}:row:${row.id}:${isAnnual ? 'annual' : 'sick'}-opening`,
        source: LeaveBalanceAdjustmentSourceEnum.EMPLOYEE_IMPORT,
        ...(isAnnual && row.importAction !== 'UPDATE'
          ? {}
          : {
              accumulationCap: {
                maximumDays:
                  this.leaveBalanceService.maximumAccumulationDays(assignment),
              },
            }),
        reference: `${batch.batchId}#${row.rowNumber}`,
        metadata: {
          employee_import_batch_id: batch.batchId,
          employee_import_row_number: row.rowNumber,
        },
      },
      manager,
    );
    return { days, leave_year: leaveYear, leave_balance_id: balance.id };
  }

  private buildEmployeeCreateDto(
    normalizedData: Record<string, unknown>,
    batch: EmployeeImportBatch,
    accountCreated = true,
  ): CreateEmployeeDto {
    const contacts: EmployeeContactInputDto[] = [];
    if (this.optionalString(normalizedData.email)) {
      contacts.push({
        contact_type: ContactTypeEnum.WORK,
        email: String(normalizedData.email),
        is_primary: true,
        is_verified: false,
      });
    }
    if (this.optionalString(normalizedData.phone)) {
      contacts.push({
        contact_type: ContactTypeEnum.WORK,
        phone_number: String(normalizedData.phone),
        is_primary: contacts.length === 0,
        is_verified: false,
      });
    }

    const activationMode =
      (this.optionalString(
        batch.metadata?.activation_mode,
      ) as EmployeeImportActivationModeEnum | null) ??
      EmployeeImportActivationModeEnum.CREATE_ONBOARDING;
    const hireDate =
      this.optionalString(normalizedData.employment_date) ?? undefined;
    const probationEnd =
      this.optionalString(normalizedData.probation_end_date) ?? undefined;

    return {
      first_name: String(normalizedData.first_name),
      middle_name: this.optionalString(normalizedData.middle_name) ?? undefined,
      last_name: String(normalizedData.last_name),
      gender: String(normalizedData.gender),
      date_of_birth:
        this.optionalString(normalizedData.date_of_birth) ?? undefined,
      nationality: this.optionalString(normalizedData.nationality) ?? undefined,
      primary_branch_id: this.toNumber(normalizedData.branch_id) ?? undefined,
      primary_department_id:
        this.toNumber(normalizedData.department_id) ?? undefined,
      primary_position_id:
        this.toNumber(normalizedData.position_id) ?? undefined,
      employment_status:
        activationMode === EmployeeImportActivationModeEnum.MIGRATE_AS_ACTIVE
          ? EmploymentStatusEnum.ACTIVE
          : EmploymentStatusEnum.ONBOARDING,
      employee_category:
        (normalizedData.employee_category as EmployeeCategory | null) ??
        undefined,
      working_arrangement:
        (normalizedData.working_arrangement as WorkingArrangement | null) ??
        undefined,
      ...(probationEnd && hireDate
        ? {
            probation_required: true,
            probation_start_date: hireDate,
            probation_end_date: probationEnd,
            confirmation_due_date: probationEnd,
            confirmation_status: EmployeeConfirmationStatusEnum.PROBATION,
          }
        : {}),
      hire_date: hireDate,
      metadata: {
        employee_import_account: {
          // Only an account this import created has a temporary password.
          // An existing user linked to the new employee keeps theirs.
          provisioned: accountCreated,
          requires_password_change: accountCreated,
          activation_mode: activationMode,
          provisioned_at: new Date().toISOString(),
        },
      },
      onboarding: {
        auto_start:
          activationMode === EmployeeImportActivationModeEnum.CREATE_ONBOARDING,
      },
      contacts: contacts.length > 0 ? contacts : undefined,
    };
  }

  private resolveDefaultShiftForImport(
    timetable: Timetable | null,
    effectiveDate: string | null,
    shifts: Shift[],
  ): Shift | null {
    if (!timetable?.days?.length) {
      return null;
    }

    const activeShiftById = new Map(
      shifts
        .filter((shift) => shift.status === ShiftStatusEnum.ACTIVE)
        .map((shift) => [shift.id, shift] as const),
    );
    const workingDays = timetable.days
      .filter((day) => day.isWorkingDay && day.defaultShiftId)
      .sort((left, right) => left.dayOfWeek - right.dayOfWeek);

    if (workingDays.length === 0) {
      return null;
    }

    const targetDayOfWeek = this.getDayOfWeekFromIsoDate(effectiveDate);
    const orderedDays =
      targetDayOfWeek === null
        ? workingDays
        : [
            ...workingDays.filter((day) => day.dayOfWeek === targetDayOfWeek),
            ...workingDays.filter((day) => day.dayOfWeek !== targetDayOfWeek),
          ];

    for (const day of orderedDays) {
      const shiftId = day.defaultShiftId ?? day.defaultShift?.id ?? null;
      if (!shiftId) {
        continue;
      }

      const shift = activeShiftById.get(shiftId) ?? null;
      if (shift) {
        return shift;
      }
    }

    return null;
  }

  private getDayOfWeekFromIsoDate(dateText: string | null): number | null {
    if (!dateText) {
      return null;
    }

    const date = new Date(`${dateText}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime())) {
      return null;
    }

    return date.getUTCDay();
  }

  private buildEmployeeUpdateDto(
    normalizedData: Record<string, unknown>,
    employee?: Employee,
  ): Partial<CreateEmployeeDto> {
    // Blank cells never clear existing values.
    const dto: Partial<CreateEmployeeDto> = {};
    if (this.optionalString(normalizedData.first_name)) {
      dto.first_name = String(normalizedData.first_name);
    }
    if (this.optionalString(normalizedData.middle_name)) {
      dto.middle_name = String(normalizedData.middle_name);
    }
    if (this.optionalString(normalizedData.last_name)) {
      dto.last_name = String(normalizedData.last_name);
    }
    if (this.optionalString(normalizedData.gender)) {
      dto.gender = String(normalizedData.gender);
    }
    if (this.optionalString(normalizedData.date_of_birth)) {
      dto.date_of_birth = String(normalizedData.date_of_birth);
    }
    if (normalizedData.employee_category)
      dto.employee_category =
        normalizedData.employee_category as EmployeeCategory;
    if (normalizedData.working_arrangement)
      dto.working_arrangement =
        normalizedData.working_arrangement as WorkingArrangement;
    if (this.optionalString(normalizedData.nationality))
      dto.nationality = String(normalizedData.nationality);
    if (dto.employee_category || dto.working_arrangement)
      dto.classification_change_reason = 'Employee import';
    if (this.optionalString(normalizedData.employment_date)) {
      dto.hire_date = String(normalizedData.employment_date);
    }
    if (employee) {
      for (const field of [
        'first_name',
        'middle_name',
        'last_name',
        'gender',
        'date_of_birth',
        'nationality',
        'hire_date',
        'employee_category',
        'working_arrangement',
      ] as const) {
        if (dto[field] === employee[field]) delete dto[field];
      }
      if (!dto.employee_category && !dto.working_arrangement)
        delete dto.classification_change_reason;
    }
    return dto;
  }

  private buildUserAccountPreview(
    companyId: number,
    row: PreviewRow,
    references: ReferenceData,
    email: string | null,
  ): UserAccountPreview {
    const employeeRole = this.findDefaultEmployeeRole(
      references.roles,
      companyId,
    );
    const roleLabel = employeeRole?.display_name ?? 'Employee';
    const limitation = null;

    if (row.importAction === 'UPDATE') {
      if (!row.existingEmployee?.userId) {
        this.addIssueOnce(
          row,
          'user_account',
          row.employeeNumber ?? email,
          'Existing employee is missing a linked system user account.',
          'Fix the employee-company user relationship before retrying the import.',
          'existing',
        );

        return {
          action: 'CANNOT_CREATE_USER',
          loginIdentifier: email,
          role: roleLabel,
          status: 'INVALID',
          userStatus: null,
          existingUserId: null,
          message:
            'Existing employee does not have a linked system user account.',
          passwordChangeRequiredOnFirstLogin: false,
          limitation,
        };
      }

      return {
        action: 'REUSE_EXISTING_LINKED_USER',
        loginIdentifier: email ?? row.existingEmployee.email,
        role: roleLabel,
        status: row.errors.length > 0 ? 'INVALID' : 'VALID',
        userStatus: 'active',
        existingUserId: row.existingEmployee.userId,
        message:
          'Existing linked system user will be reused without resetting the password.',
        passwordChangeRequiredOnFirstLogin: false,
        limitation,
      };
    }

    if (!email) {
      if (
        !this.optionalString(row.normalizedData?.phone ?? row.rawData.phone)
      ) {
        return {
          action: 'CANNOT_CREATE_USER',
          loginIdentifier: null,
          role: roleLabel,
          status: 'INVALID',
          userStatus: null,
          existingUserId: null,
          message:
            'A user account needs an Email or a Phone Number on this row.',
          passwordChangeRequiredOnFirstLogin: false,
          limitation,
        };
      }
      row.warnings.push(
        'No Email: the employee is imported, but cannot sign in until HR adds their email on the employee profile.',
      );
      return {
        action: 'CREATE_NEW_USER',
        loginIdentifier: null,
        role: roleLabel,
        status: 'VALID',
        userStatus: 'active',
        existingUserId: null,
        message:
          'A user account is created without a sign-in email. The employee can sign in once HR adds their email on the profile.',
        passwordChangeRequiredOnFirstLogin: true,
        limitation: 'No sign-in until an email is added.',
      };
    }

    if (row.issues.some((issue) => issue.field === 'email')) {
      return {
        action: 'CANNOT_CREATE_USER',
        loginIdentifier: email,
        role: roleLabel,
        status: 'INVALID',
        userStatus: null,
        existingUserId: null,
        message:
          'A system user cannot be created until the email address issue is fixed.',
        passwordChangeRequiredOnFirstLogin: false,
        limitation,
      };
    }

    if (!employeeRole) {
      const message =
        'The default Employee role is not configured for this company. Employee user accounts cannot be created.';
      this.addIssueOnce(row, 'user_account', email, message);
      return {
        action: 'CANNOT_CREATE_USER',
        loginIdentifier: email,
        role: roleLabel,
        status: 'INVALID',
        userStatus: null,
        existingUserId: null,
        message,
        passwordChangeRequiredOnFirstLogin: true,
        limitation,
      };
    }

    const existingUser = references.users.find(
      (candidate) =>
        candidate.email?.trim().toLowerCase() === email.toLowerCase(),
    );
    if (existingUser) {
      if (existingUser.user_type === 'OWNER') {
        const message =
          'A platform owner account cannot be linked to an imported employee record.';
        this.addIssueOnce(row, 'email', email, message, undefined, 'existing');

        return {
          action: 'USER_CONFLICT',
          loginIdentifier: email,
          role: roleLabel,
          status: 'INVALID',
          userStatus: existingUser.status ?? null,
          existingUserId: existingUser.id,
          message,
          passwordChangeRequiredOnFirstLogin: false,
          limitation,
        };
      }

      const existingMembership =
        references.companyUsers.find(
          (companyUser) => companyUser.user_id === existingUser.id,
        ) ?? null;
      const linkedEmployee =
        existingMembership === null
          ? null
          : (references.employees.find(
              (employee) => employee.company_user_id === existingMembership.id,
            ) ?? null);
      if (linkedEmployee) {
        const message = `A user already exists with email ${email}, but the account is linked to a different employee.`;
        this.addIssueOnce(row, 'email', email, message, undefined, 'existing');

        return {
          action: 'USER_CONFLICT',
          loginIdentifier: email,
          role: roleLabel,
          status: 'INVALID',
          userStatus: existingUser.status ?? null,
          existingUserId: existingUser.id,
          message,
          passwordChangeRequiredOnFirstLogin: false,
          limitation,
        };
      }

      return {
        action: 'REUSE_EXISTING_LINKED_USER',
        loginIdentifier: email,
        role: roleLabel,
        status: row.errors.length > 0 ? 'INVALID' : 'VALID',
        userStatus: existingUser.status ?? null,
        existingUserId: existingUser.id,
        message: existingMembership
          ? 'Existing system user will be linked to the imported employee and assigned the Employee role if it is missing.'
          : 'Existing system user will be added to the company, linked to the imported employee, and assigned the Employee role if it is missing.',
        passwordChangeRequiredOnFirstLogin:
          existingUser.must_set_password ?? false,
        limitation,
      };
    }

    return {
      action: 'CREATE_NEW_USER',
      loginIdentifier: email,
      role: roleLabel,
      status: 'VALID',
      userStatus: 'active',
      existingUserId: null,
      message:
        'A new active system user will be created. After the import, download the sign-in sheet to give the employee a temporary password; they must change it on first login.',
      passwordChangeRequiredOnFirstLogin: true,
      limitation,
    };
  }

  private async ensureMembershipForImportRow(
    companyId: number,
    previewRow: PreviewRow,
    manager?: EntityManager,
  ): Promise<{
    membership: CompanyUser;
    createdUserId: number | null;
    linkedUserId: number;
    userAction: UserAccountAction;
    previousUserNumber?: string | null;
  }> {
    const normalizedData = previewRow.normalizedData ?? {};
    const companyUserRepository =
      manager?.getRepository(CompanyUser) ?? this.companyUserRepository;
    const role = await this.getRequiredDefaultEmployeeRole(
      companyId,
      manager?.getRepository(Role) ?? this.roleRepository,
    );

    if (previewRow.importAction === 'UPDATE') {
      const companyUserId = previewRow.existingEmployee?.companyUserId;
      const linkedUserId = previewRow.existingEmployee?.userId;
      if (!companyUserId || !linkedUserId) {
        throw new BadRequestException(
          'Existing employee is missing a linked system user account.',
        );
      }

      const membership = await companyUserRepository.findOne({
        where: {
          id: companyUserId,
          company_id: companyId,
          status: 'active',
        },
      });

      if (!membership) {
        throw new NotFoundException('Company membership not found');
      }

      await this.companiesService.addUserToCompany(
        linkedUserId,
        companyId,
        {
          roleNames: [role.name],
        },
        manager,
      );

      const refreshedMembership = await companyUserRepository.findOne({
        where: {
          id: companyUserId,
          company_id: companyId,
          status: 'active',
        },
      });

      if (!refreshedMembership) {
        throw new NotFoundException('Company membership not found');
      }

      return {
        membership: refreshedMembership,
        createdUserId: null,
        linkedUserId,
        userAction: 'REUSE_EXISTING_LINKED_USER',
      };
    }

    const email =
      this.optionalString(normalizedData.email)?.toLowerCase() ?? null;
    const firstName = this.optionalString(normalizedData.first_name);
    const lastName = this.optionalString(normalizedData.last_name);
    if (!firstName || !lastName) {
      throw new BadRequestException(
        'First Name and Last Name are required to create the employee account.',
      );
    }

    const account = await this.usersService.ensureEmployeeImportAccount(
      companyId,
      {
        email,
        firstName,
        lastName,
        roleNames: [role.name],
        ...(previewRow.employeeNumber
          ? { employeeNumber: previewRow.employeeNumber }
          : {}),
      },
      manager,
    );

    return {
      membership: account.membership,
      createdUserId: account.action === 'CREATED' ? account.user.id : null,
      linkedUserId: account.user.id,
      previousUserNumber: account.previousUserNumber,
      userAction:
        account.action === 'CREATED'
          ? 'CREATE_NEW_USER'
          : 'REUSE_EXISTING_LINKED_USER',
    };
  }

  /**
   * Runs after every row is processed, so a manager can be anywhere in the
   * file. Managers are matched (case-insensitively) by the Employee Number
   * in the file, or by an existing employee's number. The outcome is
   * recorded on each row; a manager that could not be set is a warning, not
   * a failed row.
   */
  private async applyManagerAssignments(
    companyId: number,
    rows: EmployeeImportRow[],
    importedEmployeesByNumber: Map<string, number>,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ): Promise<void> {
    const pending = rows.filter(
      (row) =>
        [
          EmployeeImportRowStatusEnum.IMPORTED,
          EmployeeImportRowStatusEnum.UPDATED,
        ].includes(row.status) &&
        this.optionalString(row.normalizedData?.manager_employee_number),
    );
    if (!pending.length) {
      return;
    }

    const managerNumbers = Array.from(
      new Set(
        pending.map((row) =>
          String(row.normalizedData?.manager_employee_number)
            .trim()
            .toLowerCase(),
        ),
      ),
    );
    const existingManagers = await this.employeeRepository
      .createQueryBuilder('employee')
      .where('employee.company_id = :companyId', { companyId })
      .andWhere('LOWER(TRIM(employee.employee_no)) IN (:...managerNumbers)', {
        managerNumbers,
      })
      .select(['employee.id', 'employee.employee_no'])
      .getMany();
    const managerIds = new Map(
      existingManagers.map((employee) => [
        employee.employee_no.trim().toLowerCase(),
        employee.id,
      ]),
    );
    // Rows of this file win over older employees with the same number.
    for (const [employeeNo, id] of importedEmployeesByNumber.entries()) {
      managerIds.set(employeeNo, id);
    }
    const rowByNumber = new Map(
      rows
        .filter((row) =>
          this.optionalString(row.normalizedData?.employee_number),
        )
        .map((row) => [
          String(row.normalizedData?.employee_number).trim().toLowerCase(),
          row,
        ]),
    );

    for (const row of pending) {
      const managerNumber = String(
        row.normalizedData?.manager_employee_number,
      ).trim();
      const employeeId = row.createdEmployeeId ?? row.matchedEmployeeId;
      const managerId = managerIds.get(managerNumber.toLowerCase());
      let outcome: { status: string; message: string };

      if (!employeeId) {
        continue;
      } else if (!managerId) {
        const managerRow = rowByNumber.get(managerNumber.toLowerCase());
        outcome = {
          status: 'NOT_SET',
          message: managerRow
            ? `Manager ${managerNumber} (row ${managerRow.rowNumber}) was not imported, so no manager was set. Set it on the employee profile.`
            : `Manager ${managerNumber} was not found, so no manager was set. Set it on the employee profile.`,
        };
      } else if (managerId === employeeId) {
        outcome = {
          status: 'NOT_SET',
          message:
            'An employee cannot be their own manager, so no manager was set.',
        };
      } else {
        try {
          await this.employeeAssignmentService.changeAssignment(
            companyId,
            employeeId,
            {
              effective_date:
                this.optionalString(row.normalizedData?.employment_date) ??
                this.getTodayIsoDate(),
              reports_to: managerId,
              reason: 'Employee import manager assignment',
            },
            actor,
            context,
          );
          outcome = {
            status: 'SET',
            message: `Manager ${managerNumber} was set.`,
          };
        } catch (error) {
          outcome = {
            status: 'NOT_SET',
            message: `Manager ${managerNumber} could not be set: ${
              error instanceof Error ? error.message : 'unknown error'
            }. Set it on the employee profile.`,
          };
        }
      }

      row.resultData = {
        ...(row.resultData ?? {}),
        manager_assignment: outcome,
      };
      if (outcome.status !== 'SET') {
        row.warnings = [...(row.warnings ?? []), outcome.message];
      }
      await this.rowRepository.save(row);
    }
  }

  private applyNumberValidation(
    rows: PreviewRow[],
    references: ReferenceData,
  ): void {
    const usersByEmail = new Map<string, User[]>();
    const usersByNumber = new Map<string, number[]>();
    for (const user of references.users) {
      const email = user.email?.trim().toLowerCase();
      if (email)
        usersByEmail.set(email, [...(usersByEmail.get(email) ?? []), user]);
      const number = user.user_no?.trim().toUpperCase();
      if (number)
        usersByNumber.set(number, [
          ...(usersByNumber.get(number) ?? []),
          user.id,
        ]);
    }
    const employeesByNumber = new Map<string, number[]>();
    for (const employee of references.employees) {
      const number = employee.employee_no.trim().toUpperCase();
      employeesByNumber.set(number, [
        ...(employeesByNumber.get(number) ?? []),
        employee.id,
      ]);
    }
    const sharedUsers = new Set(references.sharedUserIds ?? []);
    const candidates = rows.flatMap((row) => {
      if (row.errors.length) return [];
      if (!row.employeeNumber) {
        if (row.importAction === 'CREATE') {
          this.addIssue(
            row,
            'employee_number',
            null,
            'Employee Number is required for a new employee.',
          );
        }
        return [];
      }
      const employee = row.existingEmployee;
      const email = this.optionalString(
        row.normalizedData?.email,
      )?.toLowerCase();
      const matchedUsers = email ? (usersByEmail.get(email) ?? []) : [];
      if (matchedUsers.length > 1) {
        this.addIssue(
          row,
          'email',
          email,
          'The workbook email matches more than one user account.',
        );
        return [];
      }
      const [user] = matchedUsers;
      const userId = employee?.userId ?? user?.id ?? null;
      const previousUserNumber = employee?.userNumber ?? user?.user_no ?? null;
      if (
        userId &&
        sharedUsers.has(userId) &&
        previousUserNumber !== row.employeeNumber
      ) {
        this.addIssue(
          row,
          'employee_number',
          row.employeeNumber,
          'This account belongs to another company. Its shared user number cannot be changed by this import.',
        );
        return [];
      }
      row.numberChange = {
        previousEmployeeNumber: employee?.employeeNumber ?? null,
        previousUserNumber,
        employeeNumber: row.employeeNumber,
      };
      return [
        {
          row,
          employeeId: employee?.id ?? null,
          userId,
          number: row.employeeNumber.trim().toUpperCase(),
        },
      ];
    });

    // A holder can release its number only when its own change can be applied in this selection.
    let remaining = candidates;
    while (remaining.length) {
      const movingEmployees = new Map(
        remaining.map(({ employeeId, number }) => [employeeId, number]),
      );
      const movingUsers = new Map(
        remaining
          .filter(({ employeeId }) => employeeId !== null)
          .map(({ userId, number }) => [userId, number]),
      );
      const valid = remaining.filter(({ row, employeeId, userId, number }) => {
        const employeeOwners = employeesByNumber.get(number) ?? [];
        const accountOwners = usersByNumber.get(number) ?? [];
        if (
          employeeOwners.some(
            (owner) =>
              owner !== employeeId &&
              (!movingEmployees.has(owner) ||
                movingEmployees.get(owner) === number),
          ) ||
          accountOwners.some(
            (owner) =>
              owner !== userId &&
              (!movingUsers.has(owner) || movingUsers.get(owner) === number),
          )
        ) {
          this.addIssue(
            row,
            'employee_number',
            row.employeeNumber,
            `Number ${row.employeeNumber} belongs to another employee or user. Include that employee's reassignment or correct the workbook.`,
          );
          return false;
        }
        return true;
      });
      if (valid.length === remaining.length) break;
      remaining = valid;
    }
  }

  private employeeMatchChanged(
    stored: EmployeeImportRow,
    row: PreviewRow,
  ): boolean {
    if (stored.matchedEmployeeId !== row.matchedEmployeeId) return true;
    const previous = stored.resultData
      ?.number_change as PreviewRow['numberChange'];
    const employee = row.existingEmployee;
    return Boolean(
      previous &&
      employee &&
      stored.resultData?.number_change_applied !== true &&
      (previous.previousEmployeeNumber !== employee.employeeNumber ||
        previous.previousUserNumber !== employee.userNumber),
    );
  }

  private async applyNumberReassignments(
    companyId: number,
    batch: EmployeeImportBatch,
    previewRows: PreviewRow[],
    actor: AuthenticatedUser,
  ): Promise<void> {
    const changes = previewRows.flatMap((row): ImportedNumberChange[] => {
      const change = row.numberChange;
      const employee = row.existingEmployee;
      if (
        row.previewStatus !== 'READY_FOR_IMPORT' ||
        !change ||
        !employee?.userId ||
        (change.employeeNumber === change.previousEmployeeNumber &&
          change.employeeNumber === change.previousUserNumber)
      )
        return [];
      return [
        {
          ...change,
          rowNumber: row.rowNumber,
          employeeId: employee.id,
          userId: employee.userId,
          email: employee.email?.toLowerCase() ?? null,
        },
      ];
    });
    if (!changes.length) return;

    try {
      await this.dataSource.transaction(async (manager) => {
        for (const change of changes) {
          const employee = await manager.getRepository(Employee).findOneOrFail({
            where: { id: change.employeeId, company_id: companyId },
          });
          await this.hrAccessService.assertCanAccessEmployee(actor, employee);
        }
        await reassignImportedEmployeeNumbers(
          manager,
          companyId,
          batch.id,
          actor.companyMembershipId ?? null,
          changes,
        );
        for (const change of changes) {
          const stored = batch.rows.find(
            (row) => row.rowNumber === change.rowNumber,
          )!;
          const resultData = {
            ...stored.resultData,
            number_change: change,
            number_change_applied: true,
          };
          await manager
            .getRepository(EmployeeImportRow)
            .update(stored.id, { resultData });
        }
      });
      for (const change of changes) {
        const stored = batch.rows.find(
          (row) => row.rowNumber === change.rowNumber,
        )!;
        stored.resultData = {
          ...stored.resultData,
          number_change: change,
          number_change_applied: true,
        };
      }
    } catch (error) {
      const message =
        error instanceof ConflictException ||
        error instanceof ForbiddenException
          ? error.message
          : 'Employee and user number changes were rolled back. Review the workbook and current assignments.';
      for (const row of previewRows) {
        if (row.numberChange && row.previewStatus === 'READY_FOR_IMPORT') {
          this.addIssue(row, 'employee_number', row.employeeNumber, message);
          row.previewStatus = 'INVALID_RECORD';
        }
      }
    }
  }

  private applyBatchDuplicateValidation(rows: PreviewRow[]): void {
    this.addDuplicateErrors(rows, 'employeeNumber', 'employee_number');
    this.addDuplicateErrors(
      rows,
      (row) => row.existingEmployee?.employeeNumber ?? null,
      'existing employee',
    );
    this.addDuplicateErrors(
      rows,
      (row) => this.optionalString(row.normalizedData?.email),
      'email',
    );
    // Rows without an email are identified by their phone number only.
    this.addDuplicateErrors(
      rows,
      (row) =>
        this.optionalString(row.normalizedData?.email)
          ? null
          : (this.optionalString(row.normalizedData?.phone)
              ?.replace(/\D/g, '')
              .slice(-9) ?? null),
      'phone',
    );
  }

  /**
   * Manager Employee Number must name an existing employee or another row of
   * this file (anywhere in it); numbers are compared case-insensitively.
   */
  private applyManagerValidation(
    companyId: number,
    rows: PreviewRow[],
    references: ReferenceData,
  ): void {
    const key = (value: string) => value.trim().toLowerCase();
    const rowEmployeeNumbers = new Map<string, PreviewRow>();
    rows.forEach((row) => {
      if (row.employeeNumber) {
        rowEmployeeNumbers.set(key(row.employeeNumber), row);
      }
    });

    const existingEmployeeNumbers = new Set(
      references.employees
        .filter((employee) => employee.employee_no)
        .map((employee) => key(employee.employee_no)),
    );
    const managerOf = (row: PreviewRow) =>
      this.optionalString(row.normalizedData?.manager_employee_number);

    for (const row of rows) {
      const managerEmployeeNumber = managerOf(row);
      if (!managerEmployeeNumber) {
        continue;
      }

      if (
        row.employeeNumber &&
        key(row.employeeNumber) === key(managerEmployeeNumber)
      ) {
        this.addIssue(
          row,
          'manager_employee_number',
          managerEmployeeNumber,
          "Manager Employee Number is this employee's own number. Use the line manager's Employee Number.",
        );
        continue;
      }

      const managerRow = rowEmployeeNumbers.get(key(managerEmployeeNumber));
      if (
        !managerRow &&
        !existingEmployeeNumbers.has(key(managerEmployeeNumber))
      ) {
        this.addIssue(
          row,
          'manager_employee_number',
          managerEmployeeNumber,
          `Manager ${managerEmployeeNumber} was not found. Use the Employee Number of an existing employee or of another row in this file.`,
        );
      } else if (managerRow && managerRow.errors.length > 0) {
        row.warnings.push(
          `Manager ${managerEmployeeNumber} is on row ${managerRow.rowNumber}, which has errors. If that row is not imported, no manager will be set for this employee.`,
        );
      }
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const detectCycle = (employeeNumber: string): boolean => {
      if (visited.has(employeeNumber)) {
        return false;
      }
      if (visiting.has(employeeNumber)) {
        return true;
      }

      const row = rowEmployeeNumbers.get(employeeNumber);
      if (!row) {
        visited.add(employeeNumber);
        return false;
      }

      visiting.add(employeeNumber);
      const managerEmployeeNumber = managerOf(row);
      const hasCycle =
        managerEmployeeNumber &&
        rowEmployeeNumbers.has(key(managerEmployeeNumber))
          ? detectCycle(key(managerEmployeeNumber))
          : false;
      visiting.delete(employeeNumber);
      visited.add(employeeNumber);
      return Boolean(hasCycle);
    };

    for (const employeeNumber of rowEmployeeNumbers.keys()) {
      if (detectCycle(employeeNumber)) {
        const row = rowEmployeeNumbers.get(employeeNumber);
        if (row) {
          this.addIssueOnce(
            row,
            'manager_employee_number',
            managerOf(row),
            'Manager Employee Number creates a circular reporting line (A reports to B and B reports to A). Fix one of the managers.',
          );
        }
      }
    }

    void companyId;
  }

  private buildPreviewSummary(rows: PreviewRow[]) {
    const readyRows = rows.filter(
      (row) => row.previewStatus === 'READY_FOR_IMPORT',
    );
    const matchedReadyRows = readyRows.filter(
      (row) => row.importAction === 'UPDATE',
    );
    const newReadyRows = readyRows.filter(
      (row) => row.importAction !== 'UPDATE',
    );
    return {
      totalRows: rows.length,
      validNewRecords: newReadyRows.length,
      readyForImport: readyRows.length,
      existingRecords: rows.filter(
        (row) => row.previewStatus === 'EXISTING_RECORD',
      ).length,
      duplicateInFileRecords: rows.filter(
        (row) => row.previewStatus === 'DUPLICATE_IN_FILE',
      ).length,
      invalidRecords: rows.filter(
        (row) => row.previewStatus === 'INVALID_RECORD',
      ).length,
      updateReadyRecords: matchedReadyRows.length,
      selectedByDefault: readyRows.length,
      usersPlannedToCreate: rows.filter(
        (row) => row.userAccount?.action === 'CREATE_NEW_USER',
      ).length,
      existingUsersReused: rows.filter(
        (row) => row.userAccount?.action === 'REUSE_EXISTING_LINKED_USER',
      ).length,
      userConflicts: rows.filter(
        (row) => row.userAccount?.action === 'USER_CONFLICT',
      ).length,
      userCreationBlocked: rows.filter(
        (row) => row.userAccount?.action === 'CANNOT_CREATE_USER',
      ).length,
    };
  }

  private buildStoredPreviewSummary(rows: Record<string, unknown>[]) {
    const readyRows = rows.filter((row) => row.status === 'READY_FOR_IMPORT');
    const matchedReadyRows = readyRows.filter(
      (row) => row.importAction === 'UPDATE',
    );
    const newReadyRows = readyRows.filter(
      (row) => row.importAction !== 'UPDATE',
    );
    return {
      totalRows: rows.length,
      validNewRecords: newReadyRows.length,
      readyForImport: readyRows.length,
      existingRecords: rows.filter((row) => row.status === 'EXISTING_RECORD')
        .length,
      duplicateInFileRecords: rows.filter(
        (row) => row.status === 'DUPLICATE_IN_FILE',
      ).length,
      invalidRecords: rows.filter((row) => row.status === 'INVALID_RECORD')
        .length,
      updateReadyRecords: matchedReadyRows.length,
      selectedByDefault: readyRows.length,
      usersPlannedToCreate: rows.filter(
        (row) => row.userAction === 'CREATE_NEW_USER',
      ).length,
      existingUsersReused: rows.filter(
        (row) => row.userAction === 'REUSE_EXISTING_LINKED_USER',
      ).length,
      userConflicts: rows.filter((row) => row.userAction === 'USER_CONFLICT')
        .length,
      userCreationBlocked: rows.filter(
        (row) => row.userAction === 'CANNOT_CREATE_USER',
      ).length,
    };
  }

  private buildValidationSummary(rows: PreviewRow[]): Record<string, unknown> {
    const previewSummary = this.buildPreviewSummary(rows);
    const rowsWithIssue = (predicate: (field: string) => boolean) =>
      rows.filter((row) => row.issues.some((issue) => predicate(issue.field)))
        .length;
    return {
      ...previewSummary,
      invalidBranches: rowsWithIssue((field) => field === 'branch_code'),
      invalidDepartments: rowsWithIssue((field) => field === 'department_code'),
      invalidPositions: rowsWithIssue((field) => field === 'position_code'),
      invalidDates: rowsWithIssue(
        (field) => field.includes('date') || field === 'date_of_birth',
      ),
      invalidEmails: rowsWithIssue((field) => field === 'email'),
      invalidGenders: rowsWithIssue((field) => field === 'gender'),
      invalidAnnualLeaveBalances: rowsWithIssue(
        (field) => field === 'annual_leave_balance',
      ),
      invalidSickLeaveBalances: rowsWithIssue(
        (field) => field === 'sick_leave_balance',
      ),
      userConflicts: rows.filter(
        (row) => row.userAccount?.action === 'USER_CONFLICT',
      ).length,
      userCreationBlocked: rows.filter(
        (row) => row.userAccount?.action === 'CANNOT_CREATE_USER',
      ).length,
      duplicateRows: previewSummary.duplicateInFileRecords,
      existingEmployees: rows.filter((row) => row.matchedEmployeeId !== null)
        .length,
    };
  }

  private buildPreviewResponseRow(
    storedRow: PreviewResponseRowSource,
    previewRow: PreviewRow | null,
  ): Record<string, unknown> {
    const previewStatus =
      (storedRow.resultData?.preview_status as
        | PreviewRecordStatus
        | undefined) ??
      previewRow?.previewStatus ??
      'INVALID_RECORD';
    const identifier =
      (storedRow.resultData?.identifier as string | undefined) ??
      previewRow?.identifier ??
      storedRow.employeeName ??
      `Row ${storedRow.rowNumber}`;
    const issues =
      (storedRow.resultData?.issues as RowIssue[] | undefined) ??
      previewRow?.issues ??
      [];
    const existingEmployee =
      (storedRow.resultData?.existing_employee as
        | ExistingEmployeeSummary
        | undefined) ??
      previewRow?.existingEmployee ??
      null;
    const duplicateInFile =
      (storedRow.resultData?.duplicate_in_file as
        | DuplicateInFileIssue[]
        | undefined) ??
      previewRow?.duplicateInFile ??
      [];
    const matchedBy =
      (storedRow.resultData?.matched_by as string[] | undefined) ??
      previewRow?.matchedBy ??
      [];
    const userAccount =
      (storedRow.resultData?.user_account as UserAccountPreview | undefined) ??
      previewRow?.userAccount ??
      null;

    return {
      rowId: storedRow.id,
      rowNumber: storedRow.rowNumber,
      identifier,
      employeeName: storedRow.employeeName,
      employeeNumber: storedRow.employeeNumber,
      importAction: storedRow.importAction,
      status: previewStatus,
      selectable: previewStatus === 'READY_FOR_IMPORT',
      selectedByDefault: previewStatus === 'READY_FOR_IMPORT',
      existingEmployee,
      numberChange:
        storedRow.resultData?.number_change ?? previewRow?.numberChange ?? null,
      matchedBy,
      duplicateInFile,
      issues,
      errors: storedRow.errors ?? [],
      warnings: storedRow.warnings ?? [],
      userAction: userAccount?.action ?? null,
      loginIdentifier: userAccount?.loginIdentifier ?? null,
      userStatus: userAccount?.userStatus ?? null,
      defaultRole: userAccount?.role ?? null,
      userMessage: userAccount?.message ?? null,
      existingUserId: userAccount?.existingUserId ?? null,
      passwordChangeRequiredOnFirstLogin:
        userAccount?.passwordChangeRequiredOnFirstLogin ?? false,
      authLimitation: userAccount?.limitation ?? null,
      annualLeaveBalance:
        storedRow.normalizedData?.annual_leave_balance ??
        previewRow?.normalizedData?.annual_leave_balance ??
        null,
      sickLeaveBalance:
        storedRow.normalizedData?.sick_leave_balance ??
        previewRow?.normalizedData?.sick_leave_balance ??
        null,
    };
  }

  private buildRowResult(row: EmployeeImportRow): Record<string, unknown> {
    const previewStatus =
      (row.resultData?.preview_status as PreviewRecordStatus | undefined) ??
      'INVALID_RECORD';
    const finalStatus =
      (row.resultData?.final_status as FinalRecordStatus | undefined) ??
      (row.status === EmployeeImportRowStatusEnum.FAILED
        ? 'IMPORT_FAILED'
        : row.status === EmployeeImportRowStatusEnum.IMPORTED ||
            row.status === EmployeeImportRowStatusEnum.UPDATED
          ? 'IMPORTED'
          : previewStatus);
    const userAccount =
      (row.resultData?.user_account as UserAccountPreview | undefined) ?? null;
    return {
      rowId: row.id,
      rowNumber: row.rowNumber,
      identifier:
        row.resultData?.identifier ??
        row.employeeName ??
        `Row ${row.rowNumber}`,
      employeeName: row.employeeName,
      employeeNumber: row.employeeNumber,
      numberChange: row.resultData?.number_change ?? null,
      numberChangeApplied:
        row.resultData?.number_change_applied === true ||
        (row.importAction === 'CREATE' &&
          row.status === EmployeeImportRowStatusEnum.IMPORTED),
      importAction: row.importAction,
      employeeId: row.createdEmployeeId ?? row.matchedEmployeeId,
      userId: row.resultData?.user_id ?? row.createdUserId,
      status: finalStatus,
      previewStatus,
      matchedBy: row.resultData?.matched_by ?? [],
      existingEmployee: row.resultData?.existing_employee ?? null,
      duplicateInFile: row.resultData?.duplicate_in_file ?? [],
      issues: row.resultData?.issues ?? [],
      errors: row.errors ?? [],
      warnings: row.warnings ?? [],
      userAction: userAccount?.action ?? null,
      loginIdentifier: userAccount?.loginIdentifier ?? null,
      userStatus: userAccount?.userStatus ?? null,
      defaultRole: userAccount?.role ?? null,
      userMessage: userAccount?.message ?? null,
      existingUserId: userAccount?.existingUserId ?? null,
      passwordChangeRequiredOnFirstLogin:
        userAccount?.passwordChangeRequiredOnFirstLogin ?? false,
      authLimitation: userAccount?.limitation ?? null,
      annualLeaveBalance: row.resultData?.annual_leave_balance ?? null,
      sickLeaveBalance: row.resultData?.sick_leave_balance ?? null,
      managerAssignment: row.resultData?.manager_assignment ?? null,
    };
  }

  private resolveSelectedRowIds(
    storedRows: EmployeeImportRow[],
    previewRowsByStoredId: Map<number, PreviewRow>,
    dto: EmployeeImportConfirmDto,
  ): Set<number> {
    const explicitlySelected = new Set(dto.row_ids ?? []);
    const explicitlyExcluded = new Set(dto.excluded_row_ids ?? []);
    const defaultSelected = storedRows
      .filter(
        (row) =>
          previewRowsByStoredId.get(this.getStoredRowKey(row))
            ?.previewStatus === 'READY_FOR_IMPORT',
      )
      .map((row) => this.getStoredRowKey(row));

    const seed =
      explicitlySelected.size > 0
        ? Array.from(explicitlySelected)
        : defaultSelected;
    return new Set(seed.filter((rowId) => !explicitlyExcluded.has(rowId)));
  }

  private getStoredRowKey(
    row: Pick<EmployeeImportRow, 'id' | 'rowNumber'>,
  ): number {
    return typeof row.id === 'number' && Number.isFinite(row.id)
      ? row.id
      : row.rowNumber * -1;
  }

  private describeNonReadyPreviewRow(row: PreviewRow): string {
    switch (row.previewStatus) {
      case 'EXISTING_RECORD':
        return 'Existing employee record was reviewed and skipped';
      case 'DUPLICATE_IN_FILE':
        return 'Duplicate row in the uploaded file was skipped';
      case 'INVALID_RECORD':
      default:
        return 'Row failed validation and was skipped';
    }
  }

  private mapBatch(item: EmployeeImportBatch) {
    return {
      batchId: item.batchId,
      status: item.status,
      importMode: item.importMode,
      originalFileName: item.originalFileName,
      fileSize: Number(item.fileSize),
      totalRows: item.totalRows,
      validRows: item.validRows,
      invalidRows: item.invalidRows,
      duplicateRows: item.duplicateRows,
      successfulRows: item.successfulRows,
      failedRows: item.failedRows,
      skippedRows:
        Number(item.metadata?.skipped_rows) > 0
          ? Number(item.metadata?.skipped_rows)
          : 0,
      warningRows: item.warningRows,
      createdEmployees: item.createdEmployees,
      updatedEmployees: item.updatedEmployees,
      createdUsers: item.createdUsers,
      deviceAssignmentsCreated: item.deviceAssignmentsCreated,
      deviceSyncPending: item.deviceSyncPending,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
      createdAt: item.createdAt,
    };
  }

  private buildQueuedImportResponse(
    batch: EmployeeImportBatch,
    queuedRows: number,
    replayed = false,
  ): EmployeeImportResponseDto & { rows: Record<string, unknown>[] } {
    const rows = [...(batch.rows ?? [])]
      .sort((left, right) => left.rowNumber - right.rowNumber)
      .map((row) => this.buildRowResult(row));
    const skippedRows =
      batch.rows?.filter(
        (row) => row.status === EmployeeImportRowStatusEnum.SKIPPED,
      ).length ?? 0;

    return {
      batchId: batch.batchId,
      status: batch.status,
      totalRows: batch.totalRows,
      successfulRows: batch.successfulRows,
      failedRows: batch.failedRows,
      skippedRows,
      warningRows: batch.warningRows,
      createdEmployees: batch.createdEmployees,
      updatedEmployees: batch.updatedEmployees,
      createdUsers: batch.createdUsers,
      deviceAssignmentsCreated: batch.deviceAssignmentsCreated,
      deviceSyncPending: batch.deviceSyncPending,
      summary: {
        queuedRows,
        replayed,
        message: replayed
          ? 'This import confirmation was already accepted for the supplied idempotency key.'
          : 'The import batch was queued successfully and will be processed in the background.',
      },
      rows,
    };
  }

  private async findBatchForProcessing(
    repository: Repository<EmployeeImportBatch>,
    companyId: number,
    batchId?: string | null,
    previewToken?: string | null,
  ): Promise<EmployeeImportBatch | null> {
    const rowRepository = repository.manager.getRepository(EmployeeImportRow);
    const query = repository
      .createQueryBuilder('batch')
      .where('batch.companyId = :companyId', { companyId })
      .setLock('pessimistic_write');

    if (batchId) {
      query.andWhere('batch.batchId = :batchId', { batchId });
    } else if (previewToken) {
      query.andWhere('batch.previewTokenHash = :previewTokenHash', {
        previewTokenHash: this.hashPreviewToken(previewToken),
      });
    }

    const batch = await query.getOne();
    if (!batch) {
      return null;
    }

    batch.rows = await rowRepository.find({
      where: { batchId: batch.id },
      order: { rowNumber: 'ASC' },
    });

    return batch;
  }

  private buildPreviewRequestDtoFromBatch(
    batch: EmployeeImportBatch,
    override?: EmployeeImportConfirmDto,
  ): EmployeeImportPreviewRequestDto {
    return {
      import_mode: batch.importMode,
      activation_mode:
        (this.optionalString(
          batch.metadata?.activation_mode,
        ) as EmployeeImportActivationModeEnum | null) ??
        EmployeeImportActivationModeEnum.CREATE_ONBOARDING,
      process_valid_rows_only:
        override?.process_valid_rows_only ??
        (batch.metadata?.process_valid_rows_only as boolean | undefined) ??
        true,
      import_reason:
        this.optionalString(batch.metadata?.import_reason) ?? undefined,
    };
  }

  private buildActorSnapshot(
    actor: AuthenticatedUser,
  ): Record<string, unknown> {
    return {
      id: actor.id ?? null,
      email: actor.email ?? null,
      scope: actor.scope ?? null,
      userType: actor.userType ?? null,
      companyId: actor.companyId ?? null,
      companyMembershipId: actor.companyMembershipId ?? null,
      permissions: actor.permissions ?? [],
      roles: actor.roles ?? [],
    };
  }

  private buildImportActorFromBatch(
    batch: EmployeeImportBatch,
    jobData: EmployeeImportJobData,
  ): AuthenticatedUser {
    const snapshot =
      batch.metadata?.requested_by &&
      typeof batch.metadata.requested_by === 'object' &&
      !Array.isArray(batch.metadata.requested_by)
        ? (batch.metadata.requested_by as Record<string, unknown>)
        : {};

    return {
      id: this.toNumber(snapshot.id) ?? jobData.requestedByUserId ?? 0,
      email:
        this.optionalString(snapshot.email) ?? 'employee-import@system.local',
      scope:
        (this.optionalString(snapshot.scope) as AuthenticatedUser['scope']) ??
        'company',
      userType:
        (this.optionalString(
          snapshot.userType,
        ) as AuthenticatedUser['userType']) ?? 'COMPANY_USER',
      companyId: this.toNumber(snapshot.companyId) ?? jobData.companyId,
      companyMembershipId:
        this.toNumber(snapshot.companyMembershipId) ??
        jobData.requestedByCompanyUserId ??
        undefined,
      permissions: Array.isArray(snapshot.permissions)
        ? snapshot.permissions.filter(
            (value): value is string => typeof value === 'string',
          )
        : [],
      roles: Array.isArray(snapshot.roles)
        ? snapshot.roles.filter(
            (value): value is string => typeof value === 'string',
          )
        : [],
    };
  }

  private buildAuditContextFromBatch(
    batch: EmployeeImportBatch,
  ): AuditRequestContext {
    const stored =
      batch.metadata?.audit_context &&
      typeof batch.metadata.audit_context === 'object' &&
      !Array.isArray(batch.metadata.audit_context)
        ? (batch.metadata.audit_context as Record<string, unknown>)
        : {};

    return {
      ipAddress: this.optionalString(stored.ipAddress) ?? null,
      userAgent: this.optionalString(stored.userAgent) ?? null,
      requestId: this.optionalString(stored.requestId) ?? null,
    };
  }

  private normalizeIdempotencyKey(value?: string | null): string | null {
    const normalized = this.optionalString(value);
    return normalized ? normalized.slice(0, 255) : null;
  }

  private resolveImportIdempotencyKey(
    companyId: number,
    dto: EmployeeImportConfirmDto,
    value?: string | null,
  ): string {
    const normalized = this.normalizeIdempotencyKey(value);
    if (normalized) {
      return normalized;
    }

    const stablePayload = {
      companyId,
      batch_id: this.optionalString(dto.batch_id) ?? null,
      preview_token: this.optionalString(dto.preview_token) ?? null,
      row_ids: [...new Set(dto.row_ids ?? [])].sort(
        (left, right) => left - right,
      ),
      excluded_row_ids: [...new Set(dto.excluded_row_ids ?? [])].sort(
        (left, right) => left - right,
      ),
      skip_existing_records: dto.skip_existing_records ?? null,
      exclude_invalid_records: dto.exclude_invalid_records ?? null,
      process_valid_rows_only: dto.process_valid_rows_only ?? null,
    };

    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify(stablePayload))
      .digest('hex');

    return `auto-employee-import-${hash}`;
  }

  private hashIdempotencyKey(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  private hashPreviewToken(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  private createRowKey(
    batchId: string,
    rowNumber: number,
    normalizedData: Record<string, unknown> | null,
  ): string {
    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          batchId,
          rowNumber,
          normalizedData,
        }),
      )
      .digest('hex');
  }

  private buildAssignmentChangeDto(
    normalizedData: Record<string, unknown>,
    employee?: Employee,
  ): ChangeEmployeeAssignmentDto | null {
    const branchId = this.toNumber(normalizedData.branch_id);
    const departmentId = this.toNumber(normalizedData.department_id);
    const positionId = this.toNumber(normalizedData.position_id);

    if (
      (!branchId || branchId === employee?.primary_branch_id) &&
      (!departmentId || departmentId === employee?.primary_department_id) &&
      (!positionId || positionId === employee?.primary_position_id)
    ) {
      return null;
    }

    return {
      effective_date:
        this.optionalString(normalizedData.employment_date) ??
        this.getTodayIsoDate(),
      branch_id: branchId ?? undefined,
      departments: departmentId
        ? [{ department_id: departmentId, is_primary: true }]
        : undefined,
      primary_position_id: positionId ?? undefined,
      reason: 'Employee import assignment update',
    };
  }

  private assertPhaseThreeImportPermissions(
    actor: AuthenticatedUser,
    dto: EmployeeImportPreviewRequestDto,
  ): void {
    if (
      dto.activation_mode ===
        EmployeeImportActivationModeEnum.MIGRATE_AS_ACTIVE &&
      !hasPermission(actor.permissions, 'employees:change-status')
    ) {
      throw new ForbiddenException(
        'You are not allowed to import existing staff as Active. Choose "New hires (onboarding)", or ask an administrator for the employees:change-status permission.',
      );
    }
  }

  private getMaxImportFileSizeBytes(): number {
    return this.configService.get<number>(
      'EMPLOYEE_IMPORT_MAX_FILE_SIZE_BYTES',
      10 * 1024 * 1024,
    );
  }

  private getMaxImportRows(): number {
    return this.configService.get<number>('EMPLOYEE_IMPORT_MAX_ROWS', 1000);
  }

  private getPreviewTtlMs(): number {
    const minutes = this.configService.get<number>(
      'EMPLOYEE_IMPORT_PREVIEW_TTL_MINUTES',
      30,
    );
    return Math.max(1, minutes) * 60 * 1000;
  }

  private async buildResultWorkbook(
    batch: EmployeeImportBatch,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const workbook = new ExcelJS.Workbook();
    const importReviewSheet = workbook.addWorksheet(
      EMPLOYEE_IMPORT_MAPPING_REVIEW_SHEET,
    );
    this.populateImportReviewSheet(importReviewSheet, batch);

    const resultSheet = workbook.addWorksheet(IMPORT_RESULTS_SHEET);
    const columns = [
      'row_number',
      ...IMPORT_COLUMNS,
      'status',
      'preview_status',
      'import_action',
      'employee_id',
      'user_id',
      'matched_by',
      'existing_employee',
      'previous_employee_number',
      'previous_user_number',
      'requested_employee_number',
      'number_change_applied',
      'errors',
      'warnings',
    ];
    const resultHeaders: Record<string, string> = {
      row_number: 'Excel Row',
      status: 'Status',
      preview_status: 'Preview Status',
      import_action: 'Import Action',
      employee_id: 'Employee ID',
      user_id: 'User ID',
      matched_by: 'Matched By',
      existing_employee: 'Existing Employee',
      previous_employee_number: 'Previous Employee Number',
      previous_user_number: 'Previous User Number',
      requested_employee_number: 'Requested Employee and User Number',
      number_change_applied: 'Number Change Applied',
      errors: 'Errors',
      warnings: 'Warnings',
    };

    resultSheet.addRow(
      columns.map((column) => resultHeaders[column] ?? columnLabel(column)),
    );
    resultSheet.getRow(1).font = { bold: true };
    resultSheet.views = [{ state: 'frozen', ySplit: 1 }];
    resultSheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length },
    };

    for (const row of [...(batch.rows ?? [])].sort(
      (left, right) => left.rowNumber - right.rowNumber,
    )) {
      const output: Record<string, unknown> = {
        row_number: row.rowNumber,
      };

      for (const column of IMPORT_COLUMNS) {
        output[column] = this.exportSafeCellValue(
          this.formatExportValue(row.rawData[column]),
        );
      }

      output.status = row.status;
      output.preview_status = row.resultData?.preview_status ?? '';
      output.import_action = row.importAction ?? '';
      output.employee_id = row.createdEmployeeId ?? '';
      output.user_id = row.createdUserId ?? '';
      output.matched_by = Array.isArray(row.resultData?.matched_by)
        ? (row.resultData?.matched_by as string[]).join(', ')
        : '';
      output.existing_employee =
        row.resultData?.existing_employee &&
        typeof row.resultData.existing_employee === 'object' &&
        !Array.isArray(row.resultData.existing_employee)
          ? ((row.resultData.existing_employee as { fullName?: string })
              .fullName ?? '')
          : '';
      const numberChange = row.resultData
        ?.number_change as PreviewRow['numberChange'];
      output.previous_employee_number =
        numberChange?.previousEmployeeNumber ?? '';
      output.previous_user_number = numberChange?.previousUserNumber ?? '';
      output.requested_employee_number = numberChange?.employeeNumber ?? '';
      output.number_change_applied = numberChange
        ? row.resultData?.number_change_applied === true ||
          (row.importAction === 'CREATE' &&
            row.status === EmployeeImportRowStatusEnum.IMPORTED)
          ? 'Yes'
          : 'No'
        : '';
      output.errors = (row.errors ?? []).join(' | ');
      output.warnings = (row.warnings ?? []).join(' | ');
      resultSheet.addRow(columns.map((column) => output[column] ?? ''));
    }

    resultSheet.columns.forEach((column) => {
      column.width = 22;
    });

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    return {
      buffer,
      fileName: this.buildResultWorkbookFileName(batch),
    };
  }

  /**
   * Maps each header in row 1 to its column number, so a blank or ignored
   * header never shifts the columns after it. Unknown and retired columns
   * are ignored with a warning; missing required or repeated columns are
   * errors.
   */
  private readHeaders(worksheet: ExcelJS.Worksheet): {
    columns: HeaderColumn[];
    errors: string[];
    warnings: string[];
  } {
    const columns: HeaderColumn[] = [];
    const errors: string[] = [];
    const warnings: string[] = [];
    const retired = new Map<string, string[]>();
    const unknown: string[] = [];
    const seen = new Map<ImportColumn, string>();

    worksheet
      .getRow(1)
      .eachCell({ includeEmpty: false }, (cell, columnNumber) => {
        const header =
          this.optionalString(this.readCellValue(cell.value)) ?? '';
        const normalized = normalizeHeaderText(header);
        if (!normalized) {
          return;
        }
        const where = `column ${this.getExcelColumnLetter(columnNumber)}`;
        const key = HEADER_LOOKUP.get(normalized);
        if (!key) {
          const reason = RETIRED_COLUMNS[normalized];
          if (reason) {
            retired.set(reason, [
              ...(retired.get(reason) ?? []),
              `"${header}"`,
            ]);
          } else {
            unknown.push(`"${header}" (${where})`);
          }
          return;
        }
        const previous = seen.get(key);
        if (previous) {
          errors.push(
            `Columns ${previous} and "${header}" (${where}) both hold ${columnLabel(key)}. Keep only one of them.`,
          );
          return;
        }
        seen.set(key, `"${header}" (${where})`);
        columns.push({ key, columnNumber, header });
      });

    const missing = REQUIRED_COLUMNS.filter((key) => !seen.has(key)).map(
      (key) => columnLabel(key),
    );
    if (missing.length > 0) {
      errors.push(
        `The file is missing the required column${missing.length > 1 ? 's' : ''} ${missing.join(', ')}. Add ${missing.length > 1 ? 'them' : 'it'} to row 1 as in the template.`,
      );
    }
    if (!seen.has('email') && !seen.has('phone')) {
      errors.push(
        'The file needs an Email or a Phone Number column. Add them to row 1 as in the template.',
      );
    }
    if (unknown.length > 0) {
      warnings.push(
        `${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not a column of the employee import, so ${unknown.length > 1 ? 'they were' : 'it was'} ignored. Check the spelling if ${unknown.length > 1 ? 'they' : 'it'} should have been imported.`,
      );
    }
    for (const [reason, headers] of retired) {
      warnings.push(
        `${headers.join(', ')} ${headers.length > 1 ? 'are' : 'is'} no longer imported and ${headers.length > 1 ? 'were' : 'was'} ignored. ${reason}`,
      );
    }

    return { columns, errors, warnings };
  }

  private readEmployeeRows(
    worksheet: ExcelJS.Worksheet,
    columns: HeaderColumn[],
  ): Array<{ rowNumber: number; values: Record<string, unknown> }> {
    const rows: Array<{ rowNumber: number; values: Record<string, unknown> }> =
      [];

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) {
        return;
      }

      const values: Record<string, unknown> = {};
      let hasValue = false;

      for (const { key, columnNumber } of columns) {
        const cell = row.getCell(columnNumber);
        let cellValue: unknown = this.readCellValue(cell.value);
        if (
          key === 'employee_number' &&
          typeof cellValue === 'number' &&
          cell.numFmt &&
          cell.numFmt !== 'General'
        ) {
          cellValue =
            /^0+$/.test(cell.numFmt) &&
            Number.isSafeInteger(cellValue) &&
            cellValue >= 0
              ? String(cellValue).padStart(cell.numFmt.length, '0')
              : { formattedNumber: cellValue };
        }
        if (cellValue !== null && cellValue !== '') {
          hasValue = true;
        }
        values[key] = cellValue;
      }

      if (!hasValue) {
        return;
      }

      rows.push({ rowNumber, values });
    });

    return rows;
  }

  private resolveEmployeeWorksheet(
    workbook: ExcelJS.Workbook,
  ): ExcelJS.Worksheet {
    const worksheet =
      workbook.getWorksheet(EMPLOYEE_SHEET) ?? workbook.worksheets[0];
    if (!worksheet) {
      throw new BadRequestException('Employee worksheet was not found');
    }
    return worksheet;
  }

  private async loadWorkbook(
    buffer: Buffer,
    csv = false,
  ): Promise<ExcelJS.Workbook> {
    const workbook = new ExcelJS.Workbook();
    try {
      const arrayBuffer = buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength,
      ) as ArrayBuffer;
      if (csv) {
        await workbook.csv.read(Readable.from([buffer]), {
          sheetName: EMPLOYEE_SHEET,
          map: (value: string) => value,
        });
      } else {
        await workbook.xlsx.load(arrayBuffer);
      }
    } catch {
      throw new BadRequestException(
        'The uploaded employee import file could not be read',
      );
    }
    return workbook;
  }

  private assertSupportedFile(file: UploadedExcelFile): void {
    if (!file) {
      throw new BadRequestException('Excel file is required');
    }
    const csv = file.originalname.toLowerCase().endsWith('.csv');
    if (!csv && !file.originalname.toLowerCase().endsWith('.xlsx')) {
      throw new BadRequestException(
        'Only .xlsx and .csv employee import files are supported',
      );
    }
    const csvMimeTypes = ['text/csv', 'text/plain', 'application/csv'];
    if (
      !SUPPORTED_MIME_TYPES.has(file.mimetype) &&
      !(csv && csvMimeTypes.includes(file.mimetype))
    ) {
      throw new BadRequestException('Unsupported Excel MIME type');
    }
    if (!file.buffer?.length) {
      throw new BadRequestException('Uploaded Excel file is empty');
    }
    if (file.size > this.getMaxImportFileSizeBytes()) {
      throw new BadRequestException(
        'Uploaded Excel file exceeds the size limit',
      );
    }
  }

  private async loadReferenceData(companyId: number): Promise<ReferenceData> {
    const [
      branches,
      departments,
      positions,
      departmentPositionMappings,
      shifts,
      timetables,
      roles,
      employees,
      companyUsers,
      users,
      sharedUsers,
      annualLeaveType,
      sickLeaveType,
    ] = await Promise.all([
      this.branchRepository.find({
        where: { company_id: companyId },
        order: { name: 'ASC' },
      }),
      this.departmentRepository.find({
        where: { company_id: companyId },
        order: { name: 'ASC' },
      }),
      this.positionRepository.find({
        where: { company_id: companyId },
        order: { name: 'ASC' },
      }),
      this.departmentPositionRepository.find({
        where: { company_id: companyId },
        order: { id: 'ASC' },
      }),
      this.shiftRepository.find({
        where: { companyId },
        order: { name: 'ASC' },
      }),
      this.timetableRepository.find({
        where: { companyId },
        relations: {
          days: {
            defaultShift: true,
          },
        },
        order: { name: 'ASC' },
      }),
      this.roleRepository.find({
        where: [{ company_id: companyId }, { company_id: IsNull() }],
        order: { company_id: 'DESC', name: 'ASC' },
      }),
      this.employeeRepository
        .createQueryBuilder('employee')
        .leftJoin(
          'employee.company_user',
          'membership',
          'membership.company_id = employee.company_id',
        )
        .leftJoin('membership.user', 'user')
        .where('employee.company_id = :companyId', { companyId })
        .select([
          'employee.id AS id',
          'employee.employee_no AS employee_no',
          'employee.first_name AS first_name',
          'employee.middle_name AS middle_name',
          'employee.last_name AS last_name',
          'employee.employment_status AS employment_status',
          'employee.company_user_id AS company_user_id',
          'user.id AS user_id',
          'employee.reports_to AS reports_to',
          'user.email AS email',
          'user.phone AS phone',
        ])
        .getRawMany<ReferenceData['employees'][number]>(),
      this.companyUserRepository.find({
        where: { company_id: companyId, status: 'active' },
      }),
      this.userRepository.find(),
      this.dataSource.query<{ user_id: number }[]>(
        'SELECT DISTINCT user_id FROM company_users WHERE company_id <> $1',
        [companyId],
      ),
      this.dataSource.getRepository(LeaveType).findOne({
        where: {
          company_id: companyId,
          code: ILike(ANNUAL_LEAVE_TYPE_CODE),
          status: LeaveRecordStatusEnum.ACTIVE,
        },
      }),
      this.dataSource.getRepository(LeaveType).findOne({
        where: {
          company_id: companyId,
          code: ILike(SICK_LEAVE_TYPE_CODE),
          status: LeaveRecordStatusEnum.ACTIVE,
        },
      }),
    ]);

    return {
      branches,
      departments,
      positions,
      departmentPositionMappings,
      shifts,
      timetables,
      roles,
      employees,
      companyUsers,
      users,
      sharedUserIds: sharedUsers.map(({ user_id }) => user_id),
      annualLeaveType,
      sickLeaveType,
    };
  }

  private async applyActorBranchValidation(
    companyId: number,
    actor: AuthenticatedUser,
    branches: Branch[],
  ): Promise<void> {
    const accessibleBranchIds =
      await this.hrAccessService.getAccessibleBranchIds(actor);
    if (accessibleBranchIds === null) {
      return;
    }

    const inaccessible = branches.filter(
      (branch) => !accessibleBranchIds.includes(branch.id),
    );
    if (inaccessible.length === branches.length && branches.length > 0) {
      throw new BadRequestException(
        'You do not have access to import employees into any available branch in this company',
      );
    }

    void companyId;
  }

  private isPositionAvailableForDepartment(
    position: Position,
    departmentId: number,
    mappings: DepartmentPosition[],
  ): boolean {
    if (position.department_id === departmentId) {
      return true;
    }

    const hasMappings = mappings.some(
      (mapping) => mapping.position_id === position.id,
    );

    if (!hasMappings) {
      return position.department_id === null;
    }

    return mappings.some(
      (mapping) =>
        mapping.position_id === position.id &&
        mapping.department_id === departmentId,
    );
  }

  private isPositionAvailableForBranch(
    position: Position,
    branchId: number,
    departments: Department[],
    mappings: DepartmentPosition[],
  ): boolean {
    if (position.branch_id === branchId) {
      return true;
    }

    const hasMappings = mappings.some(
      (mapping) => mapping.position_id === position.id,
    );

    if (!hasMappings) {
      return position.branch_id === null;
    }

    const branchDepartmentIds = new Set(
      departments
        .filter((department) => department.branch_id === branchId)
        .map((department) => department.id),
    );

    return mappings.some(
      (mapping) =>
        mapping.position_id === position.id &&
        branchDepartmentIds.has(mapping.department_id),
    );
  }

  private addReferenceSheet(
    workbook: ExcelJS.Workbook,
    name: string,
    columns: string[],
    rows: Array<Record<string, unknown>>,
  ) {
    const sheet = workbook.addWorksheet(name);
    sheet.addRow(columns);
    sheet.getRow(1).font = { bold: true };
    for (const row of rows) {
      sheet.addRow(columns.map((column) => row[column] ?? ''));
    }
    sheet.columns.forEach((column) => {
      column.width = 22;
    });
  }

  private applyEmployeeTemplateGrid(employeeSheet: ExcelJS.Worksheet): void {
    for (
      let rowNumber = TEMPLATE_DATA_START_ROW;
      rowNumber <= TEMPLATE_VALIDATION_ROW_COUNT;
      rowNumber += 1
    ) {
      const row = employeeSheet.getRow(rowNumber);

      EMPLOYEE_IMPORT_COLUMNS.forEach((column, index) => {
        const cell = row.getCell(index + 1);
        cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF1F1F1F' } };
        cell.alignment = { vertical: 'middle' };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
          bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
          left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
          right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
        };

        if (column.kind === 'text') {
          // Keeps leading zeros (0712..., 00123) instead of Excel numbers.
          cell.numFmt = '@';
        } else if (column.kind === 'date') {
          cell.numFmt = 'dd/mm/yyyy';
          cell.dataValidation = {
            type: 'date',
            operator: 'between',
            allowBlank: true,
            formulae: [
              new Date(Date.UTC(1900, 0, 1)),
              new Date(Date.UTC(2100, 11, 31)),
            ],
            showInputMessage: true,
            promptTitle: column.header,
            prompt: 'DD/MM/YYYY',
            showErrorMessage: true,
            errorStyle: 'stop',
            errorTitle: column.header,
            error: `Enter a date. ${DATE_FORMAT_HINT}`,
          };
        } else if (column.kind === 'decimal') {
          cell.numFmt = '0.00';
          cell.dataValidation = {
            type: 'decimal',
            operator: 'between',
            allowBlank: true,
            formulae: [-LEAVE_BALANCE_MAX_DAYS, LEAVE_BALANCE_MAX_DAYS],
            showInputMessage: true,
            promptTitle: column.header,
            prompt:
              'Enter available days. Use a negative value for a deficit. Blank keeps the current or policy balance.',
            showErrorMessage: true,
            errorStyle: 'stop',
            errorTitle: column.header,
            error: `Enter days from -${LEAVE_BALANCE_MAX_DAYS} to ${LEAVE_BALANCE_MAX_DAYS}, for example 12 or -2.5.`,
          };
        }
      });
    }
  }

  private populateImportReviewSheet(
    importReviewSheet: ExcelJS.Worksheet,
    batch: EmployeeImportBatch,
  ): void {
    const sortedRows = [...(batch.rows ?? [])].sort(
      (left, right) => left.rowNumber - right.rowNumber,
    );
    const summaryRows = this.buildImportResultSummaryRows(batch, sortedRows);
    const detailRows = sortedRows.map((row) =>
      this.buildImportReviewDetailRow(row),
    );
    const detailHeaderRowNumber = summaryRows.length + 5;
    const lastColumnLetter = this.getExcelColumnLetter(
      IMPORT_REVIEW_COLUMNS.length,
    );

    importReviewSheet.mergeCells(`A1:${lastColumnLetter}1`);
    importReviewSheet.getCell('A1').value = 'Employee Import Mapping Review';
    importReviewSheet.getCell('A1').fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1F4E78' },
    };
    importReviewSheet.getCell('A1').font = {
      name: 'Calibri',
      size: 15,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    importReviewSheet.getCell('A1').alignment = {
      horizontal: 'center',
      vertical: 'middle',
    };
    importReviewSheet.getRow(1).height = 22;
    importReviewSheet.views = [
      { state: 'frozen', ySplit: detailHeaderRowNumber },
    ];

    IMPORT_REVIEW_COLUMNS.forEach((column, index) => {
      importReviewSheet.getColumn(index + 1).width = column.width;
    });

    const summaryHeaderRow = importReviewSheet.getRow(3);
    summaryHeaderRow.getCell(1).value = 'Metric';
    summaryHeaderRow.getCell(2).value = 'Value';
    ['A3', 'B3'].forEach((address) => {
      const cell = importReviewSheet.getCell(address);
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD9EAF7' },
      };
      cell.font = {
        name: 'Calibri',
        size: 11,
        bold: true,
        color: { argb: 'FF17365D' },
      };
      cell.alignment = {
        horizontal: 'center',
        vertical: 'middle',
      };
    });

    summaryRows.forEach(([metric, value], index) => {
      const row = importReviewSheet.getRow(4 + index);
      row.getCell(1).value = metric;
      row.getCell(2).value = value;
      row.eachCell({ includeEmpty: false }, (cell) => {
        cell.font = {
          name: 'Calibri',
          size: 11,
          color: { theme: 1 },
        };
        cell.alignment = {
          vertical: 'top',
          wrapText: true,
        };
      });
    });

    const detailHeaderRow = importReviewSheet.getRow(detailHeaderRowNumber);
    IMPORT_REVIEW_COLUMNS.forEach((item, index) => {
      detailHeaderRow.getCell(index + 1).value = item.header;
    });
    for (let index = 1; index <= IMPORT_REVIEW_COLUMNS.length; index += 1) {
      const cell = detailHeaderRow.getCell(index);
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1F4E78' },
      };
      cell.font = {
        name: 'Calibri',
        size: 11,
        bold: true,
        color: { argb: 'FFFFFFFF' },
      };
      cell.alignment = {
        horizontal: 'center',
        vertical: 'middle',
        wrapText: true,
      };
    }

    detailRows.forEach((detailRow, index) => {
      const row = importReviewSheet.getRow(detailHeaderRowNumber + 1 + index);
      IMPORT_REVIEW_COLUMNS.forEach((column, columnIndex) => {
        const cell = row.getCell(columnIndex + 1);
        cell.value = detailRow[column.header] ?? '';
        cell.alignment = {
          vertical: 'top',
          wrapText: true,
        };
        cell.font = {
          name: 'Calibri',
          size: 11,
        };
      });
    });

    importReviewSheet.autoFilter = {
      from: { row: detailHeaderRowNumber, column: 1 },
      to: {
        row: detailHeaderRowNumber,
        column: IMPORT_REVIEW_COLUMNS.length,
      },
    };
  }

  private buildImportResultSummaryRows(
    batch: EmployeeImportBatch,
    rows: EmployeeImportRow[],
  ): Array<[string, string | number]> {
    const totalRows = rows.length;
    const successfulImports = rows.filter(
      (row) => this.mapImportReviewStatus(row) === 'SUCCESS',
    ).length;
    const failedImports = rows.filter(
      (row) => this.mapImportReviewStatus(row) === 'FAILED',
    ).length;
    const skippedRecords = rows.filter(
      (row) => this.mapImportReviewStatus(row) === 'SKIPPED',
    ).length;
    const duplicateRecords = rows.filter(
      (row) => this.mapImportReviewStatus(row) === 'DUPLICATE',
    ).length;

    return [
      ['Total rows processed', totalRows],
      ['Successful imports', successfulImports],
      ['Failed imports', failedImports],
      ['Skipped records', skippedRecords],
      ['Duplicate records', duplicateRecords],
      [
        'Import date/time',
        this.formatImportResultTimestamp(
          batch.completedAt ?? batch.createdAt ?? new Date(),
        ),
      ],
    ];
  }

  private buildImportReviewDetailRow(
    row: EmployeeImportRow,
  ): Record<(typeof IMPORT_REVIEW_COLUMNS)[number]['header'], string | number> {
    const normalizedData = row.normalizedData ?? {};
    const rawData = row.rawData ?? {};
    const value = (key: string) =>
      this.exportSafeCellValue(
        this.optionalString(normalizedData[key]) ??
          this.optionalString(rawData[key]) ??
          '',
      ) ?? '';
    const annual = row.resultData?.annual_leave_balance as
      | { days?: number }
      | undefined;
    const sick = row.resultData?.sick_leave_balance as
      | { days?: number }
      | undefined;

    return {
      'Excel Row': row.rowNumber,
      'Employee Number':
        this.exportSafeCellValue(
          row.employeeNumber ??
            this.optionalString(normalizedData.employee_number) ??
            this.optionalString(rawData.employee_number) ??
            '',
        ) ?? '',
      'Employee Name':
        this.optionalString(row.employeeName) ??
        this.buildEmployeeNameFromRowData(rawData, normalizedData),
      Email: value('email'),
      'Phone Number': value('phone'),
      Branch: value('branch_code'),
      'Resolved Branch': this.optionalString(normalizedData.branch_name) ?? '',
      Department: value('department_code'),
      'Resolved Department':
        this.optionalString(normalizedData.department_name) ?? '',
      Position: value('position_code'),
      'Resolved Position':
        this.optionalString(normalizedData.position_name) ?? '',
      'Default Timetable':
        this.optionalString(normalizedData.timetable_name) ??
        this.optionalString(normalizedData.timetable_code) ??
        '',
      'Default Shift':
        this.optionalString(normalizedData.shift_name) ??
        this.optionalString(normalizedData.shift_code) ??
        '',
      'Annual Leave Balance':
        typeof annual?.days === 'number'
          ? annual.days
          : typeof normalizedData.annual_leave_balance === 'number'
            ? normalizedData.annual_leave_balance
            : '',
      'Sick Leave Balance':
        typeof sick?.days === 'number'
          ? sick.days
          : typeof normalizedData.sick_leave_balance === 'number'
            ? normalizedData.sick_leave_balance
            : '',
      'Employee ID': row.createdEmployeeId ?? row.matchedEmployeeId ?? '',
      'Import Status': this.mapImportReviewStatus(row),
      Message: this.buildImportReviewMessage(row),
    };
  }

  /** Stored raw values: dates as DD/MM/YYYY, everything else as text. */
  private formatExportValue(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) {
      return this.formatDisplayDate(value.toISOString().slice(0, 10));
    }
    if (
      typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)
    ) {
      return this.formatDisplayDate(value.slice(0, 10));
    }
    return this.optionalString(value) ?? '';
  }

  private mapImportReviewStatus(
    row: EmployeeImportRow,
  ): 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'DUPLICATE' {
    const previewStatus =
      (row.resultData?.preview_status as PreviewRecordStatus | undefined) ??
      null;
    const finalStatus =
      (row.resultData?.final_status as FinalRecordStatus | undefined) ?? null;

    if (
      previewStatus === 'DUPLICATE_IN_FILE' ||
      finalStatus === 'DUPLICATE_IN_FILE'
    ) {
      return 'DUPLICATE';
    }
    if (
      row.status === EmployeeImportRowStatusEnum.IMPORTED ||
      row.status === EmployeeImportRowStatusEnum.UPDATED ||
      finalStatus === 'IMPORTED'
    ) {
      return 'SUCCESS';
    }
    if (
      row.status === EmployeeImportRowStatusEnum.FAILED ||
      finalStatus === 'IMPORT_FAILED' ||
      previewStatus === 'INVALID_RECORD'
    ) {
      return 'FAILED';
    }
    return 'SKIPPED';
  }

  private buildImportReviewMessage(row: EmployeeImportRow): string {
    const errors = row.errors ?? [];
    if (errors.length > 0) {
      return errors.join(' | ');
    }
    const warnings = row.warnings ?? [];
    if (warnings.length > 0) {
      return warnings.join(' | ');
    }

    const previewStatus =
      (row.resultData?.preview_status as PreviewRecordStatus | undefined) ??
      null;
    const finalStatus =
      (row.resultData?.final_status as FinalRecordStatus | undefined) ?? null;

    if (previewStatus === 'DUPLICATE_IN_FILE') {
      return 'Duplicate employee row found in the uploaded file.';
    }
    if (previewStatus === 'EXISTING_RECORD') {
      return 'Employee already exists and was skipped.';
    }
    if (finalStatus === 'EXCLUDED_BY_USER') {
      return 'Row was excluded from the confirmed import.';
    }
    if (
      row.status === EmployeeImportRowStatusEnum.UPDATED ||
      row.importAction === 'UPDATE'
    ) {
      return 'Employee record updated successfully.';
    }
    if (
      row.status === EmployeeImportRowStatusEnum.IMPORTED ||
      finalStatus === 'IMPORTED'
    ) {
      return 'Employee imported successfully.';
    }
    if (row.status === EmployeeImportRowStatusEnum.FAILED) {
      return 'Employee import failed.';
    }
    if (row.status === EmployeeImportRowStatusEnum.SKIPPED) {
      return 'Row was skipped during import.';
    }
    return 'Import result recorded.';
  }

  private buildEmployeeNameFromRowData(
    rawData: Record<string, unknown>,
    normalizedData: Record<string, unknown>,
  ): string {
    const parts = [
      this.optionalString(normalizedData.first_name) ??
        this.optionalString(rawData.first_name),
      this.optionalString(normalizedData.middle_name) ??
        this.optionalString(rawData.middle_name),
      this.optionalString(normalizedData.last_name) ??
        this.optionalString(rawData.last_name),
    ].filter((value): value is string => Boolean(value && value.trim()));

    return parts.join(' ');
  }

  private buildResultWorkbookFileName(batch: EmployeeImportBatch): string {
    const timestamp = batch.completedAt ?? batch.createdAt ?? new Date();
    return `employee-import-result-${this.formatFileTimestamp(timestamp)}.xlsx`;
  }

  private formatFileTimestamp(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    return `${year}${month}${day}-${hours}${minutes}${seconds}`;
  }

  private formatImportResultTimestamp(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  }

  private addListValidationFromSheet(
    workbook: ExcelJS.Workbook,
    employeeSheet: ExcelJS.Worksheet,
    column: ImportColumn,
    sourceSheetName: string,
    sourceColumnNumber: number,
    definedName: string,
    valueCount: number,
    overrides?: Partial<ExcelJS.DataValidation>,
  ): void {
    const sourceSheet = workbook.getWorksheet(sourceSheetName);
    if (!sourceSheet) {
      return;
    }

    const lastRow = Math.max(valueCount + 1, 2);
    const columnLetter = this.getExcelColumnLetter(sourceColumnNumber);
    workbook.definedNames.add(
      `'${sourceSheetName}'!$${columnLetter}$2:$${columnLetter}$${lastRow}`,
      definedName,
    );

    const employeeColumnIndex =
      EMPLOYEE_IMPORT_COLUMNS.findIndex((item) => item.key === column) + 1;
    if (employeeColumnIndex <= 0) {
      return;
    }

    for (
      let rowNumber = TEMPLATE_DATA_START_ROW;
      rowNumber <= TEMPLATE_VALIDATION_ROW_COUNT;
      rowNumber += 1
    ) {
      employeeSheet
        .getRow(rowNumber)
        .getCell(employeeColumnIndex).dataValidation = {
        type: 'list',
        allowBlank: true,
        showInputMessage: true,
        showErrorMessage: true,
        formulae: [`=${definedName}`],
        ...overrides,
      };
    }
  }

  private getExcelColumnLetter(columnNumber: number): string {
    let current = columnNumber;
    let letters = '';
    while (current > 0) {
      const remainder = (current - 1) % 26;
      letters = String.fromCharCode(65 + remainder) + letters;
      current = Math.floor((current - 1) / 26);
    }
    return letters;
  }

  private generateBatchId(): string {
    const date = new Date();
    const yyyymmdd = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
    return `IMPORT-${yyyymmdd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  private resolveBranchReference(
    value: unknown,
    branches: Branch[],
  ): Branch | null {
    const text = this.optionalString(value);
    if (!text) return null;
    return (
      branches.find(
        (branch) => branch.code?.trim().toLowerCase() === text.toLowerCase(),
      ) ?? null
    );
  }

  private resolveDepartmentReference(
    value: unknown,
    departments: Department[],
  ): Department | null {
    const text = this.optionalString(value);
    if (!text) return null;
    return (
      departments.find(
        (department) =>
          department.code?.trim().toLowerCase() === text.toLowerCase(),
      ) ?? null
    );
  }

  private resolvePositionReference(
    value: unknown,
    positions: Position[],
  ): Position | null {
    const text = this.optionalString(value);
    if (!text) return null;
    return (
      positions.find(
        (position) =>
          position.code?.trim().toLowerCase() === text.toLowerCase(),
      ) ?? null
    );
  }

  private matchExistingEmployee(
    employeeNumber: string | null,
    email: string | null,
    references: ReferenceData,
  ): ExistingEmployeeMatch | null {
    const employee = email
      ? references.employees.find(
          (item) => item.email?.trim().toLowerCase() === email.toLowerCase(),
        )
      : references.employees.find(
          (item) =>
            item.employee_no.trim().toLowerCase() ===
            employeeNumber?.toLowerCase(),
        );
    if (!employee) return null;

    return {
      employee: {
        id: employee.id,
        companyUserId: employee.company_user_id,
        userId: employee.user_id,
        employeeNumber: employee.employee_no,
        userNumber:
          references.users.find((user) => user.id === employee.user_id)
            ?.user_no ?? null,
        fullName: [
          employee.first_name,
          employee.middle_name,
          employee.last_name,
        ]
          .filter((value): value is string =>
            Boolean(this.optionalString(value)),
          )
          .join(' ')
          .trim(),
        email: this.optionalString(employee.email),
        phone: this.optionalString(employee.phone),
        employmentStatus: employee.employment_status,
      },
      matchedBy: [email ? 'email' : 'employee_number'],
    };
  }

  private parseDate(
    rawValue: unknown,
    label: string,
    errors: string[],
  ): string | null {
    if (rawValue === null || rawValue === undefined || rawValue === '') {
      return null;
    }

    if (rawValue instanceof Date) {
      if (Number.isNaN(rawValue.getTime())) {
        errors.push(`${label} is not a valid date. ${DATE_FORMAT_HINT}`);
        return null;
      }
      // ExcelJS returns date cells at UTC midnight.
      return rawValue.toISOString().slice(0, 10);
    }

    if (typeof rawValue === 'number') {
      // Excel serials below 61 fall on its non-existent 29 Feb 1900.
      if (
        Number.isInteger(rawValue) &&
        rawValue >= 61 &&
        rawValue <= EXCEL_MAX_SERIAL
      ) {
        return new Date(EXCEL_EPOCH_UTC + rawValue * 86_400_000)
          .toISOString()
          .slice(0, 10);
      }
      errors.push(
        `${label} "${rawValue}" is not a valid date. ${DATE_FORMAT_HINT}`,
      );
      return null;
    }

    const text = this.optionalString(rawValue);
    if (!text) {
      return null;
    }

    let year: number;
    let month: number;
    let day: number;
    let match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
    if (match) {
      [day, month, year] = [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
      ];
    } else if (
      (match =
        /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?)?$/.exec(
          text,
        ))
    ) {
      [year, month, day] = [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
      ];
    } else if (/^\d+$/.test(text)) {
      // A serial number that arrived as text (CSV).
      return this.parseDate(Number(text), label, errors);
    } else {
      errors.push(
        `${label} "${text}" is not a valid date. ${DATE_FORMAT_HINT}`,
      );
      return null;
    }

    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      year < 1900 ||
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      errors.push(
        `${label} "${text}" is not a real calendar date. ${DATE_FORMAT_HINT}`,
      );
      return null;
    }
    return date.toISOString().slice(0, 10);
  }

  /** Today in Tanzania, so early-morning imports do not see yesterday. */
  private getTodayIsoDate(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: IMPORT_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  private formatDisplayDate(isoDate: string): string {
    const [year, month, day] = isoDate.split('-');
    return `${day}/${month}/${year}`;
  }

  private addDuplicateErrors(
    rows: PreviewRow[],
    key: keyof PreviewRow | ((row: PreviewRow) => string | null),
    label: string,
  ): void {
    const groups = new Map<string, PreviewRow[]>();
    rows.forEach((row) => {
      const value =
        typeof key === 'function' ? key(row) : this.optionalString(row[key]);
      if (!value) {
        return;
      }
      const items = groups.get(value.toLowerCase()) ?? [];
      items.push(row);
      groups.set(value.toLowerCase(), items);
    });

    groups.forEach((items, value) => {
      if (items.length <= 1) {
        return;
      }
      const duplicateIssue: DuplicateInFileIssue = {
        field: label,
        value,
        rowNumbers: items
          .map((row) => row.rowNumber)
          .sort((left, right) => left - right),
        identifiers: items.map((row) => row.identifier),
      };
      items.forEach((row) => {
        row.duplicateInFile.push(duplicateIssue);
        this.addIssue(
          row,
          label,
          value,
          `Duplicate ${label} "${value}" was found more than once in this import file`,
          'Keep only one row for each duplicate value, or exclude the extra rows.',
          'duplicate',
        );
      });
    });
  }

  private addIssue(
    row: PreviewRow,
    field: string,
    value: unknown,
    message: string,
    suggestion?: string,
    type: RowIssue['type'] = 'validation',
  ): void {
    row.errors = row.errors ?? [];
    row.issues = row.issues ?? [];
    row.errors.push(message);
    row.issues.push({
      field,
      column: COLUMN_BY_KEY.get(field as ImportColumn)?.header,
      value,
      message,
      suggestion,
      type,
    });
  }

  private addIssueOnce(
    row: PreviewRow,
    field: string,
    value: unknown,
    message: string,
    suggestion?: string,
    type: RowIssue['type'] = 'validation',
  ): void {
    const exists = (row.issues ?? []).some(
      (issue) => issue.field === field && issue.message === message,
    );
    if (exists) {
      return;
    }

    this.addIssue(row, field, value, message, suggestion, type);
  }

  private buildPreviewIdentifier(values: Record<string, unknown>): string {
    const firstName = this.optionalString(values.first_name);
    const middleName = this.optionalString(values.middle_name);
    const lastName = this.optionalString(values.last_name);
    const fullName = [firstName, middleName, lastName]
      .filter((value): value is string => Boolean(value))
      .join(' ')
      .trim();
    return (
      fullName ||
      this.optionalString(values.employee_number) ||
      this.optionalString(values.email) ||
      'Employee row'
    );
  }

  private determinePreviewStatus(row: PreviewRow): PreviewRecordStatus {
    if ((row.issues ?? []).some((issue) => issue.type === 'duplicate')) {
      return 'DUPLICATE_IN_FILE';
    }
    if (row.matchedEmployeeId !== null && row.importAction !== 'UPDATE') {
      return 'EXISTING_RECORD';
    }
    if (row.errors.length > 0) {
      return 'INVALID_RECORD';
    }
    return 'READY_FOR_IMPORT';
  }

  private findDefaultEmployeeRole(
    roles: Role[],
    companyId: number,
  ): Role | null {
    return (
      roles.find(
        (role) =>
          role.company_id === companyId &&
          role.name.trim().toUpperCase() === 'EMPLOYEE',
      ) ??
      roles.find(
        (role) =>
          role.company_id === null &&
          role.name.trim().toUpperCase() === 'EMPLOYEE',
      ) ??
      null
    );
  }

  private async getRequiredDefaultEmployeeRole(
    companyId: number,
    repository: Repository<Role>,
  ): Promise<Role> {
    const role =
      (await repository.findOne({
        where: [
          { company_id: companyId, name: 'EMPLOYEE' },
          { company_id: IsNull(), name: 'EMPLOYEE' },
        ],
        order: {
          company_id: 'DESC',
        },
      })) ?? null;

    if (!role) {
      throw new BadRequestException(
        'The default Employee role is not configured for this company. Employee user accounts cannot be created.',
      );
    }

    return role;
  }

  private readCellValue(
    value: ExcelJS.CellValue | null | undefined,
  ): string | number | Date | null {
    if (value === null || value === undefined) {
      return null;
    }

    if (typeof value === 'string' || typeof value === 'number') {
      return value;
    }
    if (value instanceof Date) {
      return value;
    }
    if (typeof value === 'object') {
      if ('result' in value && value.result !== undefined) {
        return this.readCellValue(value.result);
      }
      if ('text' in value && typeof value.text === 'string') {
        return value.text;
      }
      if ('richText' in value && Array.isArray(value.richText)) {
        return value.richText.map((item) => item.text).join('');
      }
      if ('hyperlink' in value && typeof value.text === 'string') {
        return value.text;
      }
    }

    return null;
  }

  private optionalString(value: unknown): string | null {
    if (value === null || value === undefined) {
      return null;
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return value.toISOString().slice(0, 10);
    }
    const normalized =
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
        ? String(value).trim()
        : '';
    return normalized.length > 0 ? normalized : null;
  }

  private toNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  private exportSafeCellValue(value: unknown): string | number {
    const text = this.optionalString(value);
    if (!text) {
      return '';
    }
    if (/^[=+\-@]/.test(text)) {
      return `'${text}`;
    }
    return text;
  }
}
