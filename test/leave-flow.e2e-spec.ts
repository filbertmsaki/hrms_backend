process.env.DB_NAME = process.env.DB_NAME ?? 'hrms_test_db';

const e2eUser = {
  id: 9,
  email: 'tester@example.com',
  scope: 'company',
  userType: 'COMPANY_USER',
  companyId: 10,
  companyMembershipId: 33,
  permissions: [
    'leave_requests:read',
    'leave_requests:create',
    'leave_requests:update',
    'leave_requests:approve',
    'leave_requests:cancel',
  ],
  roles: [],
};

jest.mock('@nestjs/passport', () => ({
  AuthGuard: () =>
    class MockJwtAuthGuard {
      canActivate(context: {
        switchToHttp: () => { getRequest: () => Record<string, unknown> };
      }) {
        const request = context.switchToHttp().getRequest();
        request.user = e2eUser;
        return true;
      }
    },
}));

import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { getRepositoryToken } from '@nestjs/typeorm';
import { HolidayAutoLoadService } from '../src/modules/hr/leave/holiday-catalog/holiday-auto-load.service';
import { HolidayCatalogService } from '../src/modules/hr/leave/holiday-catalog/holiday-catalog.service';
import { LeaveController } from '../src/modules/hr/leave/leave.controller';
import { LeaveService } from '../src/modules/hr/leave/leave.service';
import { LeaveImportService } from '../src/modules/hr/leave/services/leave-import.service';
import { LeaveBalanceImportService } from '../src/modules/hr/leave/services/leave-balance-import.service';
import { LeaveType } from '../src/modules/hr/leave/entities/leave-type.entity';
import { LeaveRequest } from '../src/modules/hr/leave/entities/leave-request.entity';
import { LeaveRequestApproval } from '../src/modules/hr/leave/entities/leave-request-approval.entity';
import { LeavePolicy } from '../src/modules/hr/leave/entities/leave-policy.entity';
import { LeaveBalance } from '../src/modules/hr/leave/entities/leave-balance.entity';
import { LeaveEncashmentRequest } from '../src/modules/hr/leave/entities/leave-encashment-request.entity';
import { LeaveApprovalWorkflow } from '../src/modules/hr/leave/entities/leave-approval-workflow.entity';
import { LeaveApprovalWorkflowStep } from '../src/modules/hr/leave/entities/leave-approval-workflow-step.entity';
import { LeaveMedicalDetail } from '../src/modules/hr/leave/entities/leave-medical-detail.entity';
import { LeaveDocument } from '../src/modules/hr/leave/entities/leave-document.entity';
import { LeaveNumberSequence } from '../src/modules/hr/leave/entities/leave-number-sequence.entity';
import { Holiday } from '../src/modules/hr/leave/entities/holiday.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { Branch } from '../src/modules/hr/branches/entities/branch.entity';
import { Department } from '../src/modules/hr/departments/entities/department.entity';
import { EmployeeGrade } from '../src/modules/hr/grades/entities/employee-grade.entity';
import { Position } from '../src/modules/hr/positions/entities/position.entity';
import { LeaveDurationCalculatorService } from '../src/modules/hr/leave/services/leave-duration-calculator.service';
import { SecurityEventsService } from '../src/modules/security/security-events.service';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { LeaveAuditService } from '../src/modules/hr/leave/services/leave-audit.service';
import { LeaveBalanceService } from '../src/modules/hr/leave/services/leave-balance.service';
import { LeaveWorkflowService } from '../src/modules/hr/leave/services/leave-workflow.service';
import { LeavePdfService } from '../src/modules/hr/leave/services/leave-pdf.service';
import { HrAccessService } from '../src/modules/hr/shared/hr-access.service';
import { AttendanceRecalculationJob } from '../src/modules/hr/attendance/processing/entities/attendance-recalculation-job.entity';
import { AttendanceHoliday } from '../src/modules/hr/attendance/holidays/entities/holiday.entity';
import { HolidayGroup } from '../src/modules/hr/attendance/holidays/entities/holiday-group.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { LeaveApprovalActionEnum } from '../src/modules/hr/leave/enums/leave-approval-action.enum';
import { LeaveStatusEnum } from '../src/modules/hr/leave/enums/leave-status.enum';
import { LeaveRecordStatusEnum } from '../src/modules/hr/leave/enums/leave-record-status.enum';
import { LeaveGenderRestrictionEnum } from '../src/modules/hr/leave/enums/leave-gender-restriction.enum';
import { LeaveBalanceLedgerService } from '../src/modules/hr/leave/services/leave-balance-ledger.service';
import { FilesService } from '../src/modules/files/files.service';
import { PositionAvailabilityService } from '../src/modules/hr/shared/position-availability.service';
import { LeaveVerificationService } from '../src/modules/hr/leave/services/leave-verification.service';
import { LeaveSignatureService } from '../src/modules/hr/leave/services/leave-signature.service';

type MockRepo = Record<string, jest.Mock>;

const createRepositoryMock = (): MockRepo => ({
  findOne: jest.fn(),
  find: jest.fn(),
  findOneOrFail: jest.fn(),
  save: jest.fn((value: unknown) => value),
  create: jest.fn((value: unknown) => value),
  createQueryBuilder: jest.fn(),
});

const createQueryBuilderMock = () => ({
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  leftJoinAndSelect: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  addOrderBy: jest.fn().mockReturnThis(),
  skip: jest.fn().mockReturnThis(),
  take: jest.fn().mockReturnThis(),
  getOne: jest.fn(),
  getManyAndCount: jest.fn(),
});

describe('Leave Flow (e2e)', () => {
  let app: INestApplication;
  let dataSource: { transaction: jest.Mock; getRepository: jest.Mock };
  let leaveTypeRepository: MockRepo;
  let leaveNumberSequenceRepository: MockRepo;
  let leavePolicyRepository: MockRepo;
  let leaveBalanceRepository: MockRepo;
  let leaveRequestRepository: MockRepo;
  let leaveApprovalWorkflowRepository: MockRepo;
  let leaveApprovalWorkflowStepRepository: MockRepo;
  let leaveMedicalDetailRepository: MockRepo;
  let leaveDocumentRepository: MockRepo;
  let holidayRepository: MockRepo;
  let attendanceHolidayRepository: MockRepo;
  let holidayGroupRepository: MockRepo;
  let employeeRepository: MockRepo;
  let branchRepository: MockRepo;
  let departmentRepository: MockRepo;
  let positionRepository: MockRepo;
  let companyUserRepository: MockRepo;
  let roleRepository: MockRepo;
  let attendanceRecalculationJobRepository: MockRepo;
  let hrAccessService: {
    assertCanAccessEmployee: jest.Mock;
    assertCompanyScopedActor: jest.Mock;
    hasCompanyWideBranchAccess: jest.Mock;
    hasCompanyScope: jest.Mock;
  };
  let leaveAuditService: { log: jest.Mock };
  let positionAvailabilityService: {
    isPositionAvailableForBranch: jest.Mock;
    isPositionAvailableForDepartment: jest.Mock;
  };
  let leaveBalanceService: {
    toDecimal: jest.Mock;
    toNumber: jest.Mock;
    getFiscalYearFromDate: jest.Mock;
    ensureBalanceForEmployee: jest.Mock;
    ensureBalancesForEmployeeYear: jest.Mock;
    resolvePolicyAssignment: jest.Mock;
    reserveDays: jest.Mock;
    consumeReservedDays: jest.Mock;
    releaseReservedDays: jest.Mock;
    calculateAvailableDays: jest.Mock;
    effectiveAccrual: jest.Mock;
    isAccruingPolicy: jest.Mock;
    accruedDaysAsOf: jest.Mock;
  };
  let leaveWorkflowService: {
    initializeWorkflowForRequest: jest.Mock;
    applyApprovalAction: jest.Mock;
    notifyCommittedOutcome: jest.Mock;
    closeAllPendingApprovals: jest.Mock;
  };
  let leaveBalanceLedgerService: {
    reserveLeave: jest.Mock;
    reserveLeaveByYear: jest.Mock;
    consumeReservedLeave: jest.Mock;
    consumeReservedLeaveByYear: jest.Mock;
    releaseReservedLeave: jest.Mock;
    releaseReservedLeaveByYear: jest.Mock;
    reverseApprovedLeave: jest.Mock;
    reverseApprovedLeaveByYear: jest.Mock;
  };
  let eventEmitter: {
    emit: jest.Mock;
  };
  let configService: {
    get: jest.Mock;
  };
  let filesService: {
    saveBase64File: jest.Mock;
  };
  let leaveImportService: {
    downloadTemplate: jest.Mock;
    import: jest.Mock;
  };

  beforeEach(async () => {
    dataSource = {
      transaction: jest.fn(),
      getRepository: jest.fn(),
    };
    leaveTypeRepository = createRepositoryMock();
    leaveNumberSequenceRepository = createRepositoryMock();
    leavePolicyRepository = createRepositoryMock();
    leaveBalanceRepository = createRepositoryMock();
    leaveRequestRepository = createRepositoryMock();
    leaveApprovalWorkflowRepository = createRepositoryMock();
    leaveApprovalWorkflowStepRepository = createRepositoryMock();
    leaveMedicalDetailRepository = createRepositoryMock();
    leaveDocumentRepository = createRepositoryMock();
    holidayRepository = createRepositoryMock();
    attendanceHolidayRepository = createRepositoryMock();
    holidayGroupRepository = createRepositoryMock();
    employeeRepository = createRepositoryMock();
    branchRepository = createRepositoryMock();
    departmentRepository = createRepositoryMock();
    positionRepository = createRepositoryMock();
    companyUserRepository = createRepositoryMock();
    roleRepository = createRepositoryMock();
    attendanceRecalculationJobRepository = createRepositoryMock();
    attendanceRecalculationJobRepository.create.mockImplementation(
      (value: unknown) => value,
    );
    hrAccessService = {
      assertCanAccessEmployee: jest.fn(),
      assertCompanyScopedActor: jest.fn(),
      hasCompanyWideBranchAccess: jest.fn().mockReturnValue(true),
      hasCompanyScope: jest.fn(HrAccessService.prototype.hasCompanyScope),
    };
    leaveAuditService = {
      log: jest.fn(),
    };
    positionAvailabilityService = {
      isPositionAvailableForBranch: jest.fn().mockResolvedValue(true),
      isPositionAvailableForDepartment: jest.fn().mockResolvedValue(true),
    };
    leaveBalanceService = {
      toDecimal: jest.fn((value: number) => value.toFixed(2)),
      toNumber: jest.fn((value: string | number | null | undefined) =>
        value === null || value === undefined ? 0 : Number(value),
      ),
      getFiscalYearFromDate: jest.fn(() => '2026'),
      ensureBalanceForEmployee: jest.fn(),
      ensureBalancesForEmployeeYear: jest.fn(),
      resolvePolicyAssignment: jest.fn(),
      reserveDays: jest.fn(),
      consumeReservedDays: jest.fn(),
      releaseReservedDays: jest.fn(),
      calculateAvailableDays: jest.fn(() => 10),
      effectiveAccrual: jest.fn(() => null),
      isAccruingPolicy: jest.fn(() => false),
      accruedDaysAsOf: jest.fn(),
    };
    leaveWorkflowService = {
      initializeWorkflowForRequest: jest.fn(),
      applyApprovalAction: jest.fn(),
      notifyCommittedOutcome: jest.fn(),
      closeAllPendingApprovals: jest.fn(),
    };
    leaveBalanceLedgerService = {
      reserveLeave: jest.fn(),
      reserveLeaveByYear: jest.fn().mockResolvedValue([]),
      consumeReservedLeave: jest.fn(),
      consumeReservedLeaveByYear: jest.fn().mockResolvedValue([]),
      releaseReservedLeave: jest.fn(),
      releaseReservedLeaveByYear: jest.fn().mockResolvedValue([]),
      reverseApprovedLeave: jest.fn(),
      reverseApprovedLeaveByYear: jest.fn().mockResolvedValue([]),
    };
    eventEmitter = {
      emit: jest.fn(),
    };
    configService = {
      get: jest.fn(),
    };
    filesService = {
      saveBase64File: jest.fn(),
    };
    leaveImportService = {
      downloadTemplate: jest.fn(),
      import: jest.fn(),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [LeaveController],
      providers: [
        LeaveService,
        { provide: DataSource, useValue: dataSource },
        {
          provide: getRepositoryToken(LeaveType),
          useValue: leaveTypeRepository,
        },
        {
          provide: getRepositoryToken(LeavePolicy),
          useValue: leavePolicyRepository,
        },
        {
          provide: getRepositoryToken(LeaveNumberSequence),
          useValue: leaveNumberSequenceRepository,
        },
        {
          provide: getRepositoryToken(LeaveBalance),
          useValue: leaveBalanceRepository,
        },
        {
          provide: getRepositoryToken(LeaveEncashmentRequest),
          useValue: createRepositoryMock(),
        },
        {
          provide: getRepositoryToken(LeaveRequest),
          useValue: leaveRequestRepository,
        },
        {
          provide: getRepositoryToken(LeaveApprovalWorkflow),
          useValue: leaveApprovalWorkflowRepository,
        },
        {
          provide: getRepositoryToken(LeaveApprovalWorkflowStep),
          useValue: leaveApprovalWorkflowStepRepository,
        },
        {
          provide: getRepositoryToken(LeaveMedicalDetail),
          useValue: leaveMedicalDetailRepository,
        },
        {
          provide: getRepositoryToken(LeaveDocument),
          useValue: leaveDocumentRepository,
        },
        { provide: getRepositoryToken(Holiday), useValue: holidayRepository },
        {
          provide: getRepositoryToken(AttendanceHoliday),
          useValue: attendanceHolidayRepository,
        },
        {
          provide: getRepositoryToken(HolidayGroup),
          useValue: holidayGroupRepository,
        },
        { provide: getRepositoryToken(Employee), useValue: employeeRepository },
        { provide: getRepositoryToken(Branch), useValue: branchRepository },
        {
          provide: getRepositoryToken(Department),
          useValue: departmentRepository,
        },
        {
          provide: getRepositoryToken(EmployeeGrade),
          useValue: createRepositoryMock(),
        },
        { provide: getRepositoryToken(Position), useValue: positionRepository },
        {
          provide: getRepositoryToken(CompanyUser),
          useValue: companyUserRepository,
        },
        { provide: getRepositoryToken(Role), useValue: roleRepository },
        {
          provide: getRepositoryToken(AttendanceRecalculationJob),
          useValue: attendanceRecalculationJobRepository,
        },
        { provide: HrAccessService, useValue: hrAccessService },
        {
          provide: PositionAvailabilityService,
          useValue: positionAvailabilityService,
        },
        { provide: LeaveAuditService, useValue: leaveAuditService },
        { provide: LeaveBalanceService, useValue: leaveBalanceService },
        {
          provide: LeaveBalanceLedgerService,
          useValue: leaveBalanceLedgerService,
        },
        {
          provide: LeaveDurationCalculatorService,
          useValue: {
            nextScheduledDay: jest.fn().mockResolvedValue('2026-06-15'),
            calculate: jest.fn().mockResolvedValue({
              totalDays: 1,
              requestedMinutes: null,
              snapshot: {
                duration_type: 'FULL_DAY',
                start_date: '2026-06-10',
                end_date: '2026-06-10',
                start_time: null,
                end_time: null,
                included_dates: ['2026-06-10'],
                excluded_dates: [],
                working_day_minutes: 480,
                policy_id: null,
                calculated_at: '2026-06-09T00:00:00.000Z',
              },
              hash: 'test-hash',
            }),
          },
        },
        { provide: LeaveWorkflowService, useValue: leaveWorkflowService },
        { provide: LeavePdfService, useValue: {} },
        {
          provide: LeaveVerificationService,
          useValue: {
            ensureToken: jest.fn().mockResolvedValue('verification-token'),
            buildVerificationUrl: jest
              .fn()
              .mockReturnValue(
                'http://localhost/verify/leave/verification-token',
              ),
          },
        },
        {
          provide: LeaveImportService,
          useValue: leaveImportService,
        },
        { provide: HolidayCatalogService, useValue: {} },
        { provide: HolidayAutoLoadService, useValue: {} },
        {
          provide: LeaveBalanceImportService,
          useValue: {
            downloadTemplate: jest.fn(),
            import: jest.fn(),
          },
        },
        { provide: EventEmitter2, useValue: eventEmitter },
        { provide: ConfigService, useValue: configService },
        { provide: FilesService, useValue: filesService },
        {
          provide: SecurityEventsService,
          useValue: { logBestEffort: jest.fn() },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  it('submits a draft leave request through HTTP', async () => {
    const draftRequest = {
      id: 77,
      company_id: 10,
      employee_id: 501,
      leave_type_id: 7,
      leave_no: 'LV-2026-000001',
      start_date: '2026-06-10',
      end_date: '2026-06-10',
      total_days: '1.00',
      reason: ' Family event ',
      current_approval_level: 0,
      status: LeaveStatusEnum.DRAFT,
      rejection_reason: null,
      applied_at: null,
      approved_at: null,
      cancelled_at: null,
      created_at: new Date('2026-06-09T00:00:00Z'),
      updated_at: new Date('2026-06-09T00:00:00Z'),
      employee: {
        id: 501,
        company_user_id: 44,
        employee_no: 'EMP-501',
        first_name: 'Alice',
        last_name: 'Jones',
        middle_name: null,
        gender: 'female',
        employment_status: EmploymentStatusEnum.ACTIVE,
        hire_date: '2025-01-01',
        primary_branch_id: 1,
        primary_department_id: 2,
        primary_position_id: 3,
        primary_department: { id: 2, name: 'Operations' },
        primary_position: { id: 3, name: 'Analyst' },
        company_user: { id: 44 },
      },
    };
    const finalRequest = {
      ...draftRequest,
      reason: 'Family event',
      status: LeaveStatusEnum.APPROVED,
      applied_at: new Date('2026-06-09T01:00:00Z'),
      approved_at: new Date('2026-06-09T01:00:00Z'),
      leave_type: {
        id: 7,
        name: 'Emergency Leave',
        code: 'EL',
      },
      approvals: [],
      documents: [],
      medical_detail: null,
    };
    const attendanceHolidayBuilder = createQueryBuilderMock() as ReturnType<
      typeof createQueryBuilderMock
    > & { getMany: jest.Mock };
    attendanceHolidayBuilder.getMany = jest.fn().mockResolvedValue([]);
    attendanceHolidayRepository.createQueryBuilder.mockReturnValue(
      attendanceHolidayBuilder,
    );
    const overlapBuilder = createQueryBuilderMock();
    overlapBuilder.getOne.mockResolvedValue(null);
    const managerLeaveRequestRepository = {
      // Overlap re-check inside the submission transaction finds no conflict.
      createQueryBuilder: jest.fn(() => {
        const builder = createQueryBuilderMock();
        builder.getOne.mockResolvedValue(null);
        return builder;
      }),
      findOne: jest.fn().mockResolvedValue({ ...draftRequest }),
      save: jest.fn((value: unknown) => value),
      findOneOrFail: jest.fn().mockResolvedValue(finalRequest),
    };
    const managerRecalculationRepository = {
      create: jest.fn((value: unknown) => value),
      save: jest.fn((value: unknown) => value),
    };
    const managerLeaveTypeRepository = {
      findOne: jest.fn().mockResolvedValue({ requires_attachment: true }),
    };
    const managerLeaveDocumentRepository = {
      findOne: jest.fn().mockResolvedValue(null),
    };
    const manager = {
      query: jest.fn(),
      getRepository: jest.fn((entity: unknown) => {
        if (entity === LeaveRequest) {
          return managerLeaveRequestRepository;
        }
        if (entity === LeaveType) return managerLeaveTypeRepository;
        if (entity === LeaveDocument) return managerLeaveDocumentRepository;
        if (entity === AttendanceRecalculationJob) {
          return managerRecalculationRepository;
        }
        throw new Error('Unexpected repository request');
      }),
    };

    leaveRequestRepository.findOne.mockResolvedValue(draftRequest);
    leaveRequestRepository.createQueryBuilder.mockReturnValue(overlapBuilder);
    leaveTypeRepository.findOne.mockResolvedValue({
      id: 7,
      company_id: 10,
      name: 'Emergency Leave',
      code: 'EL',
      status: LeaveRecordStatusEnum.ACTIVE,
      gender_restriction: LeaveGenderRestrictionEnum.ANY,
      max_days_per_year: '10.00',
      is_carry_forward_allowed: false,
      max_carry_forward_days: '0.00',
      is_paid: true,
      requires_attachment: false,
      description: null,
    });
    holidayRepository.find.mockResolvedValue([]);
    leavePolicyRepository.find.mockResolvedValue([
      {
        company_id: 10,
        status: LeaveRecordStatusEnum.ACTIVE,
        applicable_department_id: null,
        applicable_position_id: null,
        allow_negative_balance: false,
        max_consecutive_days: null,
        min_service_months: 0,
        leave_types: [
          {
            leave_type_id: 7,
            max_per_request_days: null,
            requires_approval: false,
          },
        ],
      },
    ]);
    leaveBalanceService.resolvePolicyAssignment.mockResolvedValue({
      policy: {
        allow_negative_balance: false,
        max_consecutive_days: null,
        min_service_months: 0,
      },
      policyType: {
        requires_approval: false,
        max_per_request_days: null,
      },
    });
    leaveBalanceService.ensureBalanceForEmployee.mockResolvedValue({
      id: 1,
      used_days: '0.00',
      pending_days: '0.00',
      allocated_days: '10.00',
      carried_forward_days: '0.00',
      expired_days: '0.00',
    });
    leaveBalanceService.ensureBalancesForEmployeeYear.mockResolvedValue([
      {
        id: 1,
        fiscal_year: '2026',
        used_days: '0.00',
        pending_days: '0.00',
        allocated_days: '10.00',
        carried_forward_days: '0.00',
        expired_days: '0.00',
      },
    ]);
    leaveBalanceLedgerService.reserveLeaveByYear.mockResolvedValue([]);
    dataSource.transaction.mockImplementation(
      (callback: (manager: unknown) => unknown) => callback(manager),
    );

    // Rule 2026-11-18: the attachment is optional on submission and due
    // after the leave ends, so a missing document no longer blocks it.
    const response = await request(app.getHttpServer() as App)
      .post('/leave/requests/77/submit')
      .expect(201);
    expect(managerLeaveDocumentRepository.findOne).toHaveBeenCalled();

    const body = response.body as { status: string; leave_no: string };
    expect(body.status).toBe(LeaveStatusEnum.APPROVED);
    expect(body.leave_no).toBe('LV-2026-000001');
    expect(managerRecalculationRepository.save).toHaveBeenCalledTimes(1);
  });

  it('previews a leave request import over HTTP without creating requests', async () => {
    const preview = {
      total: 1,
      ready: 1,
      created: 0,
      failed: 0,
      preview: true,
      results: [
        {
          row: 2,
          employee_no: 'EMP-501',
          leave_type_code: 'EL',
          status: 'ready',
        },
      ],
    };
    leaveImportService.import.mockResolvedValue(preview);

    const response = await request(app.getHttpServer() as App)
      .post('/leave/requests/import/preview')
      .attach('file', Buffer.from('workbook'), 'leave-requests.xlsx')
      .expect(201);

    expect(response.body).toEqual(preview);
    expect(leaveImportService.import).toHaveBeenCalledWith(
      10,
      expect.objectContaining({ originalname: 'leave-requests.xlsx' }),
      e2eUser,
      true,
    );
  });

  it('confirms a leave request import over HTTP in write mode', async () => {
    const imported = {
      total: 1,
      ready: 0,
      created: 1,
      failed: 0,
      preview: false,
      results: [
        {
          row: 2,
          employee_no: 'EMP-501',
          leave_type_code: 'EL',
          status: 'created',
        },
      ],
    };
    leaveImportService.import.mockResolvedValue(imported);

    const response = await request(app.getHttpServer() as App)
      .post('/leave/requests/import/confirm')
      .attach('file', Buffer.from('workbook'), 'leave-requests.xlsx')
      .expect(201);

    expect(response.body).toEqual(imported);
    expect(leaveImportService.import).toHaveBeenCalledWith(
      10,
      expect.objectContaining({ originalname: 'leave-requests.xlsx' }),
      e2eUser,
    );
    expect(leaveImportService.import.mock.calls[0]).toHaveLength(3);
  });

  it('queues attendance recalculation after approval through HTTP', async () => {
    leaveRequestRepository.findOne.mockResolvedValue({
      id: 88,
      company_id: 10,
      employee_id: 501,
      leave_type_id: 7,
      total_days: '2.00',
      start_date: '2026-06-11',
      end_date: '2026-06-12',
      status: LeaveStatusEnum.PENDING_HR,
      current_approval_level: 2,
      approval_cycle: 1,
      calculation_version: 1,
      calculation_snapshot: {
        duration_type: 'FULL_DAY',
        included_dates: ['2026-06-11', '2026-06-12'],
      },
    });
    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      company_user: { company_id: 10 },
      primary_department_id: 2,
      primary_position_id: 3,
      hire_date: '2025-01-01',
    });
    leaveWorkflowService.applyApprovalAction.mockImplementation(async () => ({
      id: 88,
      employee_id: 501,
      leave_type_id: 7,
      leave_no: 'LV-2026-000002',
      start_date: '2026-06-11',
      end_date: '2026-06-12',
      total_days: '2.00',
      approval_cycle: 1,
      current_approval_level: 0,
      calculation_snapshot: {
        duration_type: 'FULL_DAY',
        included_dates: ['2026-06-11', '2026-06-12'],
      },
      status: LeaveStatusEnum.APPROVED,
    }));
    leaveBalanceService.ensureBalancesForEmployeeYear.mockResolvedValue([
      {
        id: 1,
        fiscal_year: '2026',
        used_days: '0.00',
        pending_days: '2.00',
      },
    ]);
    dataSource.transaction.mockImplementation(
      (callback: (manager: unknown) => unknown) =>
        callback({
          query: jest.fn(),
          getRepository: jest.fn((entity: unknown) => {
            if (entity === AttendanceRecalculationJob) {
              return {
                create: jest.fn((value: unknown) => value),
                save: attendanceRecalculationJobRepository.save,
              };
            }
            if (entity === LeaveRequestApproval) {
              // The stage this approver just decided (approve = sign).
              return {
                find: jest.fn().mockResolvedValue([
                  {
                    id: 9,
                    approver_company_user_id: 33,
                    acted_at: new Date(),
                  },
                ]),
              };
            }
            return {
              save: leaveRequestRepository.save,
              findOneOrFail: jest.fn().mockResolvedValue({
                id: 88,
                company_id: 10,
                employee_id: 501,
                leave_type_id: 7,
                leave_no: 'LV-2026-000002',
                start_date: '2026-06-11',
                end_date: '2026-06-12',
                total_days: '2.00',
                calculation_snapshot: {
                  duration_type: 'FULL_DAY',
                  included_dates: ['2026-06-11', '2026-06-12'],
                },
                reason: 'Travel',
                current_approval_level: 0,
                status: LeaveStatusEnum.APPROVED,
                rejection_reason: null,
                applied_at: new Date('2026-06-09T01:00:00Z'),
                approved_at: new Date('2026-06-09T02:00:00Z'),
                cancelled_at: null,
                created_at: new Date('2026-06-09T00:00:00Z'),
                updated_at: new Date('2026-06-09T02:00:00Z'),
                employee: {
                  id: 501,
                  employee_no: 'EMP-501',
                  first_name: 'Alice',
                  last_name: 'Jones',
                  primary_department: { id: 2, name: 'Operations' },
                  primary_position: { id: 3, name: 'Analyst' },
                },
                leave_type: { id: 7, name: 'Emergency Leave', code: 'EL' },
                approvals: [],
                documents: [],
                medical_detail: null,
              }),
            };
          }),
        }),
    );

    // Approve = sign. The signature write is stubbed in this mock-based
    // test; real signing is covered by the Postgres e2e specs.
    const signApproval = jest
      .spyOn(LeaveSignatureService.prototype, 'signApproval')
      .mockResolvedValue({} as never);
    const response = await request(app.getHttpServer() as App)
      .post('/leave/requests/88/approval-action')
      .send({
        action: LeaveApprovalActionEnum.APPROVE,
        comments: 'Approved',
        signature: { kind: 'TYPED', text: 'Mary Manager' },
      })
      .expect(201);

    const body = response.body as { status: string };
    expect(body.status).toBe(LeaveStatusEnum.APPROVED);
    expect(leaveRequestRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 88, expected_return_date: '2026-06-15' }),
    );
    expect(signApproval).toHaveBeenCalledWith(
      10,
      88,
      9,
      expect.anything(),
      true,
      {},
      { kind: 'TYPED', text: 'Mary Manager' },
      expect.anything(),
    );
    signApproval.mockRestore();
    expect(attendanceRecalculationJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 10,
        employeeId: 501,
        dateFrom: '2026-06-11',
        dateTo: '2026-06-12',
        reason: 'Leave request approved',
      }),
    );
  });

  it('resubmits a returned leave request through HTTP with a new approval cycle', async () => {
    const returnedRequest = {
      id: 89,
      company_id: 10,
      employee_id: 501,
      leave_type_id: 7,
      leave_no: 'LV-2026-000003',
      start_date: '2026-06-13',
      end_date: '2026-06-13',
      duration_type: null,
      half_day_session: null,
      start_time: null,
      end_time: null,
      total_days: '1.00',
      requested_minutes: null,
      reason: 'Updated reason',
      current_approval_level: 1,
      approval_cycle: 1,
      calculation_version: 1,
      status: LeaveStatusEnum.RETURNED_FOR_CORRECTION,
      rejection_reason: null,
      return_reason: 'Clarify handover',
      returned_at: new Date('2026-06-10T08:00:00Z'),
      applied_at: new Date('2026-06-09T01:00:00Z'),
      approved_at: null,
      cancelled_at: null,
      created_at: new Date('2026-06-09T00:00:00Z'),
      updated_at: new Date('2026-06-10T08:00:00Z'),
      employee: {
        id: 501,
        company_user_id: 44,
        employee_no: 'EMP-501',
        first_name: 'Alice',
        last_name: 'Jones',
        middle_name: null,
        gender: 'female',
        employment_status: EmploymentStatusEnum.ACTIVE,
        hire_date: '2025-01-01',
        primary_branch_id: 1,
        primary_department_id: 2,
        primary_position_id: 3,
        primary_department: { id: 2, name: 'Operations' },
        primary_position: { id: 3, name: 'Analyst' },
        company_user: { id: 44 },
      },
    };
    const finalRequest = {
      ...returnedRequest,
      status: LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER,
      approval_cycle: 2,
      current_approval_level: 1,
      returned_at: null,
      return_reason: null,
      leave_type: {
        id: 7,
        name: 'Emergency Leave',
        code: 'EL',
      },
      approvals: [],
      documents: [],
      medical_detail: null,
    };
    const attendanceHolidayBuilder = createQueryBuilderMock() as ReturnType<
      typeof createQueryBuilderMock
    > & { getMany: jest.Mock };
    attendanceHolidayBuilder.getMany = jest.fn().mockResolvedValue([]);
    attendanceHolidayRepository.createQueryBuilder.mockReturnValue(
      attendanceHolidayBuilder,
    );
    const overlapBuilder = createQueryBuilderMock();
    overlapBuilder.getOne.mockResolvedValue(null);
    const managerLeaveRequestRepository = {
      // Overlap re-check inside the submission transaction finds no conflict.
      createQueryBuilder: jest.fn(() => {
        const builder = createQueryBuilderMock();
        builder.getOne.mockResolvedValue(null);
        return builder;
      }),
      findOne: jest.fn().mockResolvedValue({ ...returnedRequest }),
      save: jest.fn((value: unknown) => value),
      findOneOrFail: jest.fn().mockResolvedValue(finalRequest),
    };
    const manager = {
      query: jest.fn(),
      getRepository: jest.fn((entity: unknown) => {
        if (entity === LeaveRequest) {
          return managerLeaveRequestRepository;
        }
        if (entity === LeaveType) {
          return {
            findOne: jest
              .fn()
              .mockResolvedValue({ requires_attachment: false }),
          };
        }
        throw new Error('Unexpected repository request');
      }),
    };

    leaveRequestRepository.findOne.mockResolvedValue(returnedRequest);
    leaveRequestRepository.createQueryBuilder.mockReturnValue(overlapBuilder);
    leaveTypeRepository.findOne.mockResolvedValue({
      id: 7,
      company_id: 10,
      name: 'Emergency Leave',
      code: 'EL',
      status: LeaveRecordStatusEnum.ACTIVE,
      gender_restriction: LeaveGenderRestrictionEnum.ANY,
      max_days_per_year: '10.00',
      is_carry_forward_allowed: false,
      max_carry_forward_days: '0.00',
      is_paid: true,
      requires_attachment: false,
      description: null,
    });
    holidayRepository.find.mockResolvedValue([]);
    leavePolicyRepository.find.mockResolvedValue([
      {
        company_id: 10,
        status: LeaveRecordStatusEnum.ACTIVE,
        applicable_department_id: null,
        applicable_position_id: null,
        allow_negative_balance: false,
        allow_during_probation: true,
        max_consecutive_days: null,
        min_service_months: 0,
        leave_types: [
          {
            leave_type_id: 7,
            max_per_request_days: null,
            requires_approval: true,
          },
        ],
      },
    ]);
    leaveBalanceService.resolvePolicyAssignment.mockResolvedValue({
      policy: {
        allow_negative_balance: false,
        allow_during_probation: true,
        max_consecutive_days: null,
        min_service_months: 0,
      },
      policyType: {
        requires_approval: true,
        max_per_request_days: null,
      },
    });
    leaveBalanceService.ensureBalancesForEmployeeYear.mockResolvedValue([
      {
        id: 1,
        fiscal_year: '2026',
        used_days: '0.00',
        pending_days: '1.00',
        allocated_days: '10.00',
        carried_forward_days: '0.00',
        expired_days: '0.00',
      },
    ]);
    leaveBalanceLedgerService.reserveLeaveByYear.mockResolvedValue([]);
    leaveWorkflowService.initializeWorkflowForRequest.mockImplementation(
      async (_companyId, leaveRequest) => {
        leaveRequest.status = LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER;
        leaveRequest.current_approval_level = 1;
      },
    );
    dataSource.transaction.mockImplementation(
      (callback: (manager: unknown) => unknown) => callback(manager),
    );

    const response = await request(app.getHttpServer() as App)
      .post('/leave/requests/89/resubmit')
      .expect(201);

    const body = response.body as { status: string; approval_cycle: number };
    expect(body.status).toBe(LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER);
    expect(body.approval_cycle).toBe(2);
    expect(managerLeaveRequestRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        approval_cycle: 2,
        calculation_version: 2,
        return_reason: null,
        returned_at: null,
      }),
    );
    expect(leaveBalanceLedgerService.reserveLeaveByYear).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 1, fiscal_year: '2026' })],
      expect.objectContaining({
        leaveRequestId: 89,
        idempotencyKey: 'leave-request:89:cycle:2:reserve',
      }),
      expect.anything(),
    );
    expect(leaveAuditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'leave_request.resubmitted',
        leave_request_id: 89,
        payload: expect.objectContaining({
          status: LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER,
          approval_cycle: 2,
        }),
      }),
    );
  });

  it('queues attendance recalculation after cancellation through HTTP', async () => {
    leaveRequestRepository.findOne.mockResolvedValue({
      id: 99,
      company_id: 10,
      employee_id: 501,
      leave_type_id: 7,
      total_days: '1.00',
      start_date: '2026-06-15',
      end_date: '2026-06-15',
      status: LeaveStatusEnum.APPROVED,
      employee: {
        id: 501,
        company_user_id: 44,
        company_user: { id: 44 },
      },
      rejection_reason: null,
    });
    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      company_user: { company_id: 10 },
      primary_department_id: 2,
      primary_position_id: 3,
      hire_date: '2025-01-01',
    });
    leaveBalanceService.ensureBalancesForEmployeeYear.mockResolvedValue([
      {
        id: 1,
        fiscal_year: '2026',
        used_days: '1.00',
        pending_days: '0.00',
      },
    ]);
    dataSource.getRepository.mockReturnValue({
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue({
        id: 7,
        name: 'Emergency Leave',
      }),
    });
    dataSource.transaction.mockImplementation(
      (callback: (manager: unknown) => unknown) =>
        callback({
          query: jest.fn().mockResolvedValue([]),
          getRepository: jest.fn((entity: unknown) => {
            if (entity === LeaveRequest) {
              return {
                findOne: leaveRequestRepository.findOne,
                find: jest.fn().mockResolvedValue([]),
                existsBy: jest.fn().mockResolvedValue(false),
                save: jest.fn((value: unknown) => value),
              };
            }
            if (entity === AttendanceRecalculationJob) {
              return attendanceRecalculationJobRepository;
            }
            if (entity === LeaveRequestApproval) {
              return { find: jest.fn().mockResolvedValue([]) };
            }
            throw new Error('Unexpected repository request');
          }),
        }),
    );

    await request(app.getHttpServer() as App)
      .post('/leave/requests/99/cancel')
      .send({ reason: 'Trip postponed' })
      .expect(201);

    expect(attendanceRecalculationJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 10,
        employeeId: 501,
        dateFrom: '2026-06-15',
        dateTo: '2026-06-15',
        reason: 'Leave request cancelled',
      }),
    );
  });
});
