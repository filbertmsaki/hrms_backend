import { evidenceDueAtLeaveEnd } from './services/leave-evidence';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import { LeaveService } from './leave.service';
import { LeaveType } from './entities/leave-type.entity';
import { LeaveRequest } from './entities/leave-request.entity';
import { LeavePolicy } from './entities/leave-policy.entity';
import { LeaveBalance } from './entities/leave-balance.entity';
import { LeaveEncashmentRequest } from './entities/leave-encashment-request.entity';
import { LeaveApprovalWorkflow } from './entities/leave-approval-workflow.entity';
import { LeaveApprovalWorkflowStep } from './entities/leave-approval-workflow-step.entity';
import { LeaveMedicalDetail } from './entities/leave-medical-detail.entity';
import { LeaveDocument } from './entities/leave-document.entity';
import { LeaveNumberSequence } from './entities/leave-number-sequence.entity';
import { Employee } from '../employees/entities/employee.entity';
import { EmployeeGrade } from '../grades/entities/employee-grade.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Department } from '../departments/entities/department.entity';
import { Position } from '../positions/entities/position.entity';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { Role } from '../../roles/entities/role.entity';
import { HrAccessService } from '../shared/hr-access.service';
import { PositionAvailabilityService } from '../shared/position-availability.service';
import { LeaveAuditService } from './services/leave-audit.service';
import { LeaveBalanceLedgerService } from './services/leave-balance-ledger.service';
import { LeaveBalanceService } from './services/leave-balance.service';
import { LeaveWorkflowService } from './services/leave-workflow.service';
import { LeaveDurationCalculatorService } from './services/leave-duration-calculator.service';
import { LeavePdfService } from './services/leave-pdf.service';
import { AttendanceRecalculationJob } from '../attendance/processing/entities/attendance-recalculation-job.entity';
import { AttendanceHoliday } from '../attendance/holidays/entities/holiday.entity';
import { HolidayGroup } from '../attendance/holidays/entities/holiday-group.entity';
import { LeaveRecordStatusEnum } from './enums/leave-record-status.enum';
import { LeaveGenderRestrictionEnum } from './enums/leave-gender-restriction.enum';
import { LeaveStatusEnum } from './enums/leave-status.enum';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { FilesService } from '../../files/files.service';
import { LeaveVerificationService } from './services/leave-verification.service';
import { LeaveApproverTypeEnum } from './enums/leave-approver-type.enum';

type MockRepo = Record<string, jest.Mock>;

const createRepositoryMock = (): MockRepo => ({
  findOne: jest.fn(),
  update: jest.fn(),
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
  getMany: jest.fn(),
  getManyAndCount: jest.fn(),
});

/** Overlap query that finds no conflicting leave. */
function emptyOverlapBuilder() {
  const builder = createQueryBuilderMock();
  builder.getOne.mockResolvedValue(null);
  return builder;
}

describe('LeaveService', () => {
  let service: LeaveService;
  let dataSource: { transaction: jest.Mock };
  let leaveTypeRepository: MockRepo;
  let leavePolicyRepository: MockRepo;
  let leaveNumberSequenceRepository: MockRepo;
  let leaveBalanceRepository: MockRepo;
  let leaveRequestRepository: MockRepo;
  let leaveApprovalWorkflowRepository: MockRepo;
  let leaveApprovalWorkflowStepRepository: MockRepo;
  let leaveMedicalDetailRepository: MockRepo;
  let leaveDocumentRepository: MockRepo;
  let attendanceHolidayRepository: MockRepo;
  let holidayGroupRepository: MockRepo;
  let employeeRepository: MockRepo;
  let branchRepository: MockRepo;
  let departmentRepository: MockRepo;
  let employeeGradeRepository: MockRepo;
  let positionRepository: MockRepo;
  let companyUserRepository: MockRepo;
  let roleRepository: MockRepo;
  let attendanceRecalculationJobRepository: MockRepo;
  let hrAccessService: {
    assertCanAccessEmployee: jest.Mock;
    assertCompanyScopedActor: jest.Mock;
    hasCompanyWideBranchAccess: jest.Mock;
  };
  let positionAvailabilityService: {
    isPositionAvailableForBranch: jest.Mock;
    isPositionAvailableForDepartment: jest.Mock;
  };
  let leaveAuditService: { log: jest.Mock };
  let leaveBalanceService: {
    toDecimal: jest.Mock;
    toNumber: jest.Mock;
    getFiscalYearFromDate: jest.Mock;
    resolvePolicyAssignment: jest.Mock;
    findActivePolicies: jest.Mock;
    selectPolicyAssignment: jest.Mock;
    resolveCarryForwardPolicy: jest.Mock;
    ensureBalanceForEmployee: jest.Mock;
    ensureBalancesForEmployeeYear: jest.Mock;
    recalculateBalance: jest.Mock;
    applyManualAdjustment: jest.Mock;
    findBalanceAdjustments: jest.Mock;
    generateBalancesForCompany: jest.Mock;
    reserveDays: jest.Mock;
    consumeReservedDays: jest.Mock;
    releaseReservedDays: jest.Mock;
    calculateAvailableDays: jest.Mock;
    effectiveAccrual: jest.Mock;
    isAccruingPolicy: jest.Mock;
    accruedDaysAsOf: jest.Mock;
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
    applyManualAdjustment: jest.Mock;
    findTransactions: jest.Mock;
  };
  let leaveWorkflowService: {
    initializeWorkflowForRequest: jest.Mock;
    applyApprovalAction: jest.Mock;
    notifyCommittedOutcome: jest.Mock;
    closeAllPendingApprovals: jest.Mock;
    resolveHrApproverMembershipIds: jest.Mock;
  };
  let leaveDurationCalculatorService: { calculate: jest.Mock };
  let filesService: {
    saveBase64File: jest.Mock;
    savePrivateBase64File: jest.Mock;
  };
  let actor: AuthenticatedUser;

  beforeEach(() => {
    dataSource = {
      transaction: jest.fn(),
    };
    leaveTypeRepository = createRepositoryMock();
    leavePolicyRepository = createRepositoryMock();
    leaveNumberSequenceRepository = createRepositoryMock();
    leaveBalanceRepository = createRepositoryMock();
    leaveRequestRepository = createRepositoryMock();
    leaveApprovalWorkflowRepository = createRepositoryMock();
    leaveApprovalWorkflowStepRepository = createRepositoryMock();
    leaveMedicalDetailRepository = createRepositoryMock();
    leaveDocumentRepository = createRepositoryMock();
    attendanceHolidayRepository = createRepositoryMock();
    holidayGroupRepository = createRepositoryMock();
    employeeRepository = createRepositoryMock();
    branchRepository = createRepositoryMock();
    departmentRepository = createRepositoryMock();
    employeeGradeRepository = createRepositoryMock();
    positionRepository = createRepositoryMock();
    companyUserRepository = createRepositoryMock();
    roleRepository = createRepositoryMock();
    attendanceRecalculationJobRepository = createRepositoryMock();
    hrAccessService = {
      assertCanAccessEmployee: jest.fn(),
      assertCompanyScopedActor: jest.fn(),
      hasCompanyWideBranchAccess: jest.fn().mockReturnValue(true),
    };
    positionAvailabilityService = {
      isPositionAvailableForBranch: jest.fn().mockResolvedValue(true),
      isPositionAvailableForDepartment: jest.fn().mockResolvedValue(true),
    };
    leaveAuditService = {
      log: jest.fn(),
    };
    leaveBalanceService = {
      toDecimal: jest.fn((value: number) => value.toFixed(2)),
      toNumber: jest.fn((value: string | number | null | undefined) =>
        value === null || value === undefined ? 0 : Number(value),
      ),
      getFiscalYearFromDate: jest.fn(() => '2026'),
      effectiveAccrual: jest.fn(() => null),
      isAccruingPolicy: jest.fn(() => false),
      accruedDaysAsOf: jest.fn(),
      resolvePolicyAssignment: jest.fn(),
      findActivePolicies: jest.fn(),
      selectPolicyAssignment: jest.fn(),
      resolveCarryForwardPolicy: jest.fn(),
      ensureBalanceForEmployee: jest.fn(),
      ensureBalancesForEmployeeYear: jest.fn(
        (_companyId: number, _employee: unknown, year: string) =>
          Promise.resolve([
            {
              id: 1,
              fiscal_year: year,
              pending_days: '2.00',
              used_days: '2.00',
            },
          ]),
      ),
      recalculateBalance: jest.fn(
        (
          _companyId: unknown,
          _employee: unknown,
          _leaveTypeId: unknown,
          _fiscalYear: unknown,
          _manager: unknown,
          balance: unknown,
        ) => balance,
      ),
      applyManualAdjustment: jest.fn(),
      findBalanceAdjustments: jest.fn(),
      generateBalancesForCompany: jest.fn(),
      reserveDays: jest.fn(),
      consumeReservedDays: jest.fn(),
      releaseReservedDays: jest.fn(),
      calculateAvailableDays: jest.fn(() => 10),
    };
    leaveBalanceLedgerService = {
      reserveLeave: jest.fn((balance: unknown) => ({
        balance,
        created: true,
        transaction: { id: 1 },
      })),
      reserveLeaveByYear: jest.fn(),
      consumeReservedLeave: jest.fn((balance: unknown) => ({
        balance,
        created: true,
        transaction: { id: 2 },
      })),
      consumeReservedLeaveByYear: jest.fn(),
      releaseReservedLeave: jest.fn((balance: unknown) => ({
        balance,
        created: true,
        transaction: { id: 3 },
      })),
      releaseReservedLeaveByYear: jest.fn(),
      reverseApprovedLeave: jest.fn((balance: unknown) => ({
        balance,
        created: true,
        transaction: { id: 4 },
      })),
      reverseApprovedLeaveByYear: jest.fn(),
      applyManualAdjustment: jest.fn(),
      findTransactions: jest.fn(),
    };
    leaveWorkflowService = {
      initializeWorkflowForRequest: jest.fn(),
      applyApprovalAction: jest.fn(),
      notifyCommittedOutcome: jest.fn(),
      closeAllPendingApprovals: jest.fn(),
      resolveHrApproverMembershipIds: jest.fn().mockResolvedValue([33]),
    };
    leaveDurationCalculatorService = {
      nextScheduledDay: jest.fn().mockResolvedValue('2026-06-11'),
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
          calculated_at: '2026-08-03T00:00:00.000Z',
        },
        hash: 'leave-calc-hash',
      }),
    };
    filesService = {
      saveBase64File: jest.fn(),
      savePrivateBase64File: jest.fn(),
    };
    actor = {
      id: 9,
      email: 'approver@example.com',
      scope: 'company',
      userType: 'COMPANY_USER',
      companyId: 10,
      companyMembershipId: 33,
      roles: [],
      permissions: ['leave_requests:approve'],
    };

    service = new LeaveService(
      dataSource as unknown as DataSource,
      leaveTypeRepository as unknown as Repository<LeaveType>,
      leavePolicyRepository as unknown as Repository<LeavePolicy>,
      leaveNumberSequenceRepository as unknown as Repository<LeaveNumberSequence>,
      leaveBalanceRepository as unknown as Repository<LeaveBalance>,
      createRepositoryMock() as unknown as Repository<LeaveEncashmentRequest>,
      leaveRequestRepository as unknown as Repository<LeaveRequest>,
      leaveApprovalWorkflowRepository as unknown as Repository<LeaveApprovalWorkflow>,
      leaveApprovalWorkflowStepRepository as unknown as Repository<LeaveApprovalWorkflowStep>,
      leaveMedicalDetailRepository as unknown as Repository<LeaveMedicalDetail>,
      leaveDocumentRepository as unknown as Repository<LeaveDocument>,
      attendanceHolidayRepository as unknown as Repository<AttendanceHoliday>,
      holidayGroupRepository as unknown as Repository<HolidayGroup>,
      employeeRepository as unknown as Repository<Employee>,
      branchRepository as unknown as Repository<Branch>,
      departmentRepository as unknown as Repository<Department>,
      employeeGradeRepository as unknown as Repository<EmployeeGrade>,
      positionRepository as unknown as Repository<Position>,
      companyUserRepository as unknown as Repository<CompanyUser>,
      roleRepository as unknown as Repository<Role>,
      attendanceRecalculationJobRepository as unknown as Repository<AttendanceRecalculationJob>,
      hrAccessService as unknown as HrAccessService,
      positionAvailabilityService as unknown as PositionAvailabilityService,
      leaveAuditService as unknown as LeaveAuditService,
      leaveBalanceService as unknown as LeaveBalanceService,
      leaveBalanceLedgerService as unknown as LeaveBalanceLedgerService,
      leaveDurationCalculatorService as unknown as LeaveDurationCalculatorService,
      leaveWorkflowService as unknown as LeaveWorkflowService,
      {} as LeavePdfService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      { get: jest.fn().mockReturnValue(undefined) } as unknown as ConfigService,
      filesService as unknown as FilesService,
      {} as LeaveVerificationService,
    );
  });

  it('shows only the policy selected for an employee’s own leave type', async () => {
    const employee = { id: 13, company_id: 10 };
    const policy = {
      name: 'Annual leave rules',
      version_no: 2,
      description: 'Current rules',
      effective_from: '2026-11-01',
      effective_to: null,
      minimum_notice_days: 3,
      allow_half_day: true,
      allow_during_probation: false,
      allow_negative_balance: false,
    };
    const policyType = {
      annual_quota_days: '28.00',
      accrual_method: null,
      accrual_start_basis: 'hire_date',
      accrual_timing: 'in_advance',
      max_per_request_days: '10.00',
      requires_approval: true,
      encashment_enabled: false,
    };
    employeeRepository.findOne.mockResolvedValue(employee);
    leaveTypeRepository.find.mockResolvedValue([
      {
        id: 2,
        name: 'Annual Leave',
        max_days_per_year: '28.00',
      },
    ]);
    leaveBalanceService.findActivePolicies.mockResolvedValue([policy]);
    leaveBalanceService.selectPolicyAssignment.mockReturnValue({
      policy,
      policyType,
    });
    leaveBalanceService.resolveCarryForwardPolicy.mockReturnValue({
      enabled: true,
      maxDays: 5,
    });

    const result = await service.getApplicableLeavePolicies(10, 13, [2, 2]);

    expect(leaveBalanceService.selectPolicyAssignment).toHaveBeenCalledWith(
      [policy],
      employee,
      2,
    );
    expect(result).toMatchObject([
      {
        leave_type_id: 2,
        policy: {
          name: 'Annual leave rules',
          version_no: 2,
          carry_forward_max_days: 5,
          encashment_enabled: false,
        },
      },
    ]);
  });

  it.each([
    { levels: [1, 3], required: [true, true], message: 'consecutive' },
    { levels: [2, 3], required: [true, true], message: 'starting at level 1' },
    {
      levels: [1, 2],
      required: [false, false],
      message: 'at least one required',
    },
  ])(
    'rejects invalid leave workflow levels $levels',
    async ({ levels, required, message }) => {
      const dto = {
        name: 'Invalid',
        steps: levels.map((approval_level, index) => ({
          approval_level,
          is_required: required[index],
        })),
      } as Parameters<LeaveService['createLeaveWorkflow']>[1];
      await expect(service.createLeaveWorkflow(10, dto, actor)).rejects.toThrow(
        message,
      );
      expect(dataSource.transaction).not.toHaveBeenCalled();
    },
  );

  it('rejects a custom individual assignee at the dynamic department-manager level', async () => {
    await expect(
      service['validateSupportedLeaveStep'](10, {
        approval_level: 1,
        approver_type: LeaveApproverTypeEnum.COMPANY_USER,
      }),
    ).rejects.toThrow('MANAGER');
  });

  it('accepts the supported department-manager role marker', async () => {
    Object.assign(service, {
      roleRepository: {
        findOne: jest.fn().mockResolvedValue({ name: 'MANAGER' }),
      },
    });
    await expect(
      service['validateSupportedLeaveStep'](10, {
        approval_level: 1,
        approver_type: LeaveApproverTypeEnum.ROLE,
        role_id: 7,
      }),
    ).resolves.toBeUndefined();
  });

  it('submits a draft leave request and queues attendance recalculation when auto-approved', async () => {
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
    const balance = {
      id: 1,
      used_days: '0.00',
      pending_days: '0.00',
      allocated_days: '10.00',
      carried_forward_days: '0.00',
      expired_days: '0.00',
    };
    const overlapBuilder = createQueryBuilderMock();
    overlapBuilder.getOne.mockResolvedValue(null);
    const attendanceHolidayBuilder = createQueryBuilderMock();
    attendanceHolidayBuilder.getMany = jest.fn().mockResolvedValue([]);
    const managerLeaveRequestRepository = {
      findOne: jest.fn().mockResolvedValue({ ...draftRequest }),
      save: jest.fn((value: unknown) => value),
      findOneOrFail: jest.fn().mockResolvedValue(finalRequest),
      createQueryBuilder: jest.fn(() => overlapBuilder),
    };
    const managerRecalculationRepository = {
      create: jest.fn((value: unknown) => value),
      save: jest.fn((value: unknown) => value),
    };
    const manager = {
      query: jest.fn(),
      getRepository: jest.fn((entity) => {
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
        if (entity === AttendanceRecalculationJob) {
          return managerRecalculationRepository;
        }
        throw new Error('Unexpected repository request');
      }),
    };

    leaveRequestRepository.findOne.mockResolvedValue(draftRequest);
    leaveRequestRepository.createQueryBuilder.mockReturnValue(overlapBuilder);
    attendanceHolidayRepository.createQueryBuilder.mockReturnValue(
      attendanceHolidayBuilder,
    );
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
    leaveBalanceService.resolvePolicyAssignment.mockResolvedValue({
      policy: {
        allow_negative_balance: false,
        max_consecutive_days: null,
        min_service_months: 0,
      },
      policyType: {
        max_per_request_days: null,
        requires_approval: false,
      },
    });
    leaveBalanceService.ensureBalanceForEmployee.mockResolvedValue(balance);
    dataSource.transaction.mockImplementation(
      (callback: (manager: unknown) => unknown) => callback(manager),
    );

    const result = await service.submitLeaveRequest(10, 77, actor);

    expect(result.status).toBe(LeaveStatusEnum.APPROVED);
    expect(managerRecalculationRepository.save).toHaveBeenCalledTimes(1);
    expect(managerRecalculationRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 10,
        employeeId: 501,
        dateFrom: '2026-06-10',
        dateTo: '2026-06-10',
        reason: 'Leave request auto-approved',
      }),
    );
    expect(
      leaveWorkflowService.initializeWorkflowForRequest,
    ).not.toHaveBeenCalled();
    expect(leaveAuditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'leave_request.submitted',
        leave_request_id: 77,
      }),
    );
  });

  it('makes evidence due after the leave ends (never blocks submission)', () => {
    const now = new Date('2026-06-01T08:00:00Z');
    // End of the last leave day + grace days.
    expect(evidenceDueAtLeaveEnd('2026-06-10', 3, now).toISOString()).toBe(
      '2026-06-13T23:59:59.000Z',
    );
    expect(evidenceDueAtLeaveEnd('2026-06-10', null, now).toISOString()).toBe(
      '2026-06-13T23:59:59.000Z',
    );
    // Backdated leave still gets at least a day to upload.
    expect(evidenceDueAtLeaveEnd('2026-05-01', 3, now).getTime()).toBe(
      now.getTime() + 86_400_000,
    );
  });

  it('submits without an attachment for every evidence-requiring type and preserves the deadline on resubmission', async () => {
    const request = {
      id: 77,
      leave_type_id: 7,
      total_days: '1.00',
      start_date: '2026-06-10',
      end_date: '2026-06-10',
      approval_cycle: 1,
    } as LeaveRequest;
    const save = jest.fn();
    const manager = {
      query: jest.fn(),
      getRepository: jest.fn((entity) => {
        if (entity === LeaveRequest)
          return { save, createQueryBuilder: emptyOverlapBuilder };
        if (entity === LeaveType)
          return {
            findOne: jest.fn().mockResolvedValue({
              requires_attachment: true,
              allow_deferred_attachment: true,
              attachment_grace_days: 3,
            }),
          };
        if (entity === LeaveDocument)
          return { findOne: jest.fn().mockResolvedValue(null) };
        throw new Error('Unexpected repository');
      }),
    } as unknown as EntityManager;
    // Isolate submission's evidence/reservation behavior from notification delivery.
    const submitted = jest
      .spyOn(
        service as unknown as {
          emitLeaveSubmitted: (...args: unknown[]) => Promise<void>;
        },
        'emitLeaveSubmitted',
      )
      .mockResolvedValue();
    const submit = (
      service as unknown as {
        submitLeaveRequestRecord: (...args: unknown[]) => Promise<void>;
      }
    ).submitLeaveRequestRecord.bind(service);
    const policy = { requiresApproval: true, allowNegativeBalance: false };
    const before = Date.now();
    await submit(10, request, { id: 501 }, policy, actor, manager);
    expect(request.evidence_required).toBe(true);
    // The leave already ended: due no earlier than one day from now.
    expect(request.evidence_due_at!.getTime()).toBeGreaterThanOrEqual(
      before + 86400000 - 1000,
    );
    expect(
      leaveWorkflowService.initializeWorkflowForRequest,
    ).toHaveBeenCalled();
    const due = request.evidence_due_at;
    await submit(10, request, { id: 501 }, policy, actor, manager);
    expect(request.evidence_due_at).toBe(due);
    submitted.mockRestore();
  });

  describe('cancellation balances', () => {
    let current: LeaveRequest;
    const lockedRepo = {
      findOne: jest.fn(),
      existsBy: jest.fn().mockResolvedValue(false),
      save: jest.fn((value: unknown) => value),
    };
    const approvals = { find: jest.fn().mockResolvedValue([]) };
    beforeEach(() => {
      current = {
        id: 77,
        company_id: 10,
        employee_id: 501,
        leave_type_id: 7,
        total_days: '2.00',
        start_date: '2026-10-20',
        end_date: '2026-10-21',
        approval_cycle: 3,
        current_approval_level: 2,
        status: LeaveStatusEnum.PENDING_HR,
      } as LeaveRequest;
      leaveRequestRepository.findOne.mockResolvedValue({
        ...current,
        employee: { id: 501 },
      });
      employeeRepository.findOne.mockResolvedValue({ id: 501, company_id: 10 });
      leaveBalanceService.ensureBalanceForEmployee.mockResolvedValue({ id: 1 });
      lockedRepo.findOne.mockImplementation(() => Promise.resolve(current));
      lockedRepo.save.mockClear();
      approvals.find.mockClear();
      dataSource.transaction.mockImplementation(
        (callback: (manager: unknown) => unknown) =>
          callback({
            query: jest.fn().mockResolvedValue([]),
            getRepository: (entity: unknown) =>
              entity === LeaveRequest
                ? lockedRepo
                : entity === AttendanceRecalculationJob
                  ? attendanceRecalculationJobRepository
                  : approvals,
          }),
      );
      attendanceRecalculationJobRepository.create.mockClear();
      attendanceRecalculationJobRepository.save.mockClear();
    });
    it('does not release another request reservation after a return for correction', async () => {
      current.status = LeaveStatusEnum.RETURNED_FOR_CORRECTION;
      await service.cancelLeaveRequest(
        10,
        77,
        { reason: 'No longer needed' },
        actor,
      );
      expect(
        leaveBalanceLedgerService.releaseReservedLeave,
      ).not.toHaveBeenCalled();
      expect(
        leaveBalanceLedgerService.reverseApprovedLeave,
      ).not.toHaveBeenCalled();
      expect(current.status).toBe(LeaveStatusEnum.CANCELLED);
      expect(attendanceRecalculationJobRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 501,
          dateFrom: '2026-10-20',
          dateTo: '2026-10-21',
          reason: 'Leave request cancelled',
        }),
      );
    });
    it('reverses used days if approval committed after the initial cancellation read', async () => {
      current.status = LeaveStatusEnum.APPROVED;
      await service.cancelLeaveRequest(10, 77, {}, actor);
      expect(lockedRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
      );
      expect(
        leaveBalanceLedgerService.reverseApprovedLeaveByYear,
      ).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ fiscal_year: '2026' }),
        ]),
        expect.objectContaining({ days: 2 }),
        expect.anything(),
      );
      expect(
        leaveBalanceLedgerService.releaseReservedLeave,
      ).not.toHaveBeenCalled();
      expect(attendanceRecalculationJobRepository.save).toHaveBeenCalled();
    });
    it('rejects a concurrent second cancellation without touching balances', async () => {
      current.status = LeaveStatusEnum.CANCELLED;
      await expect(
        service.cancelLeaveRequest(10, 77, {}, actor),
      ).rejects.toThrow('already closed');
      expect(
        leaveBalanceLedgerService.releaseReservedLeave,
      ).not.toHaveBeenCalled();
      expect(
        leaveBalanceLedgerService.reverseApprovedLeave,
      ).not.toHaveBeenCalled();
      expect(lockedRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('routing correction', () => {
    let request: LeaveRequest;
    const approvals = { delete: jest.fn() };
    beforeEach(() => {
      request = {
        id: 77,
        company_id: 10,
        employee_id: 501,
        leave_type_id: 7,
        status: LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER,
        routing_required: true,
        approval_cycle: 2,
      } as LeaveRequest;
      leaveRequestRepository.findOne.mockResolvedValue(request);
      employeeRepository.findOneOrFail.mockResolvedValue({
        id: 501,
        company_user_id: 44,
      });
      dataSource.transaction.mockImplementation(
        (callback: (manager: unknown) => unknown) =>
          callback({
            query: jest.fn(),
            getRepository: (entity: unknown) =>
              entity === LeaveRequest
                ? leaveRequestRepository
                : entity === Employee
                  ? employeeRepository
                  : approvals,
          }),
      );
      approvals.delete.mockClear();
    });
    it('does not reserve balances again when routing is restored', async () => {
      leaveWorkflowService.initializeWorkflowForRequest.mockImplementation(
        () => {
          request.routing_required = false;
          request.current_approval_level = 1;
        },
      );
      jest
        .spyOn(service, 'findOneLeaveRequest')
        .mockResolvedValue({ id: 77 } as Awaited<
          ReturnType<LeaveService['findOneLeaveRequest']>
        >);
      await service.retryLeaveRouting(10, 77, actor);
      expect(approvals.delete).toHaveBeenCalledWith({
        leave_request_id: 77,
        approval_cycle: 2,
      });
      expect(
        leaveBalanceLedgerService.reserveLeaveByYear,
      ).not.toHaveBeenCalled();
      expect(leaveAuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'leave_request.routing_corrected' }),
        expect.anything(),
      );
    });
    it('rejects retry when the manager is still unavailable', async () => {
      await expect(service.retryLeaveRouting(10, 77, actor)).rejects.toThrow(
        'Assign an eligible department manager',
      );
    });
    it('rejects a duplicate retry after routing has resumed', async () => {
      request.routing_required = false;
      await expect(service.retryLeaveRouting(10, 77, actor)).rejects.toThrow(
        'not awaiting routing correction',
      );
      expect(approvals.delete).not.toHaveBeenCalled();
    });
  });

  describe('evidence deadline administration', () => {
    let request: LeaveRequest;
    beforeEach(() => {
      request = {
        id: 77,
        company_id: 10,
        employee_id: 501,
        leave_type_id: 7,
        status: LeaveStatusEnum.APPROVED,
        evidence_required: true,
        evidence_due_at: new Date(Date.now() + 86400000),
        evidence_received_at: null,
      } as LeaveRequest;
      leaveRequestRepository.findOne.mockResolvedValue(request);
      employeeRepository.findOneOrFail.mockResolvedValue({
        id: 501,
        company_user_id: 44,
      });
      dataSource.transaction.mockImplementation(
        (callback: (manager: unknown) => unknown) =>
          callback({
            query: jest.fn(),
            getRepository: (entity: unknown) =>
              entity === LeaveRequest
                ? leaveRequestRepository
                : employeeRepository,
          }),
      );
    });
    it('extends outstanding evidence on approved leave and audits the reason', async () => {
      const due = new Date(Date.now() + 7 * 86400000).toISOString();
      await service.extendEvidenceDeadline(
        10,
        77,
        { evidence_due_at: due, reason: 'Hospital report pending' },
        actor,
      );
      expect(request.evidence_due_at!.toISOString()).toBe(due);
      expect(leaveRequestRepository.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 77, company_id: 10 },
          lock: { mode: 'pessimistic_write' },
        }),
      );
      expect(leaveAuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'leave_request.evidence_deadline_extended',
          payload: expect.objectContaining({
            reason: 'Hospital report pending',
          }),
        }),
        expect.anything(),
      );
    });
    it('prevents an employee extending their own deadline', async () => {
      employeeRepository.findOneOrFail.mockResolvedValue({
        id: 501,
        company_user_id: 33,
      });
      await expect(
        service.extendEvidenceDeadline(
          10,
          77,
          {
            evidence_due_at: new Date(Date.now() + 7 * 86400000).toISOString(),
            reason: 'Pending',
          },
          actor,
        ),
      ).rejects.toThrow('Only an assigned HR reviewer');
      expect(leaveRequestRepository.save).not.toHaveBeenCalled();
    });
    it('prevents non-HR reviewers and shortening deadlines', async () => {
      leaveWorkflowService.resolveHrApproverMembershipIds.mockResolvedValue([]);
      await expect(
        service.extendEvidenceDeadline(
          10,
          77,
          {
            evidence_due_at: new Date(Date.now() + 7 * 86400000).toISOString(),
            reason: 'Pending',
          },
          actor,
        ),
      ).rejects.toThrow('Only an assigned HR reviewer');
      leaveWorkflowService.resolveHrApproverMembershipIds.mockResolvedValue([
        33,
      ]);
      await expect(
        service.extendEvidenceDeadline(
          10,
          77,
          { evidence_due_at: new Date().toISOString(), reason: 'Pending' },
          actor,
        ),
      ).rejects.toThrow('future deadline');
    });
    it.each([LeaveStatusEnum.REJECTED, LeaveStatusEnum.CANCELLED])(
      'does not extend evidence for %s requests',
      async (status) => {
        request.status = status;
        await expect(
          service.extendEvidenceDeadline(
            10,
            77,
            {
              evidence_due_at: new Date(
                Date.now() + 7 * 86400000,
              ).toISOString(),
              reason: 'Pending',
            },
            actor,
          ),
        ).rejects.toThrow('future deadline');
      },
    );
  });

  it('rejects leave requests for employees who are no longer active', async () => {
    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      employment_status: EmploymentStatusEnum.EXITED,
      exit_date: '2026-06-10',
      gender: 'female',
      hire_date: '2025-01-01',
      primary_department_id: 2,
      primary_position_id: 3,
      company_user: {
        id: 44,
        company_id: 10,
      },
    });

    await expect(
      service.createLeaveRequest(
        10,
        {
          employee_id: 501,
          leave_type_id: 7,
          start_date: '2026-06-12',
          end_date: '2026-06-12',
          reason: 'Personal errand',
          submit: true,
        },
        actor,
      ),
    ).rejects.toThrow(
      'Only active employees can create or submit leave requests.',
    );

    expect(leaveTypeRepository.findOne).not.toHaveBeenCalled();
  });

  it('normalizes ISO datetime inputs and an omitted reason when creating a leave request', async () => {
    const overlapBuilder = createQueryBuilderMock();
    overlapBuilder.getOne.mockResolvedValue(null);
    const normalizedDate = '2026-06-10';
    const savedDraft = {
      id: 90,
      company_id: 10,
      employee_id: 501,
      leave_type_id: 4,
      leave_no: 'LV-2026-000090',
      start_date: normalizedDate,
      end_date: normalizedDate,
      total_days: '1.00',
      reason: '',
      current_approval_level: 0,
      status: LeaveStatusEnum.DRAFT,
      rejection_reason: null,
      applied_at: null,
      approved_at: null,
      cancelled_at: null,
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
        primary_branch_id: 2,
        primary_department_id: 2,
        primary_position_id: 3,
        primary_department: { id: 2, name: 'Operations' },
        primary_position: { id: 3, name: 'Analyst' },
        company_user: { id: 44 },
      },
      leave_type: {
        id: 4,
        name: 'Unpaid Leave',
        code: 'UNPAID',
      },
      approvals: [],
      documents: [],
      medical_detail: null,
    };
    const managerSequenceBuilder = {
      setLock: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(null),
      getOneOrFail: jest.fn(),
    };
    const managerSequenceRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(managerSequenceBuilder),
      create: jest.fn((value: unknown) => value),
      save: jest.fn((value: Record<string, unknown>) => ({
        id: 1,
        ...value,
      })),
    };
    const managerLeaveRequestRepository = {
      create: jest.fn((value: unknown) => value),
      save: jest.fn((value: Record<string, unknown>) => ({
        id: 90,
        ...value,
      })),
      findOneOrFail: jest.fn().mockResolvedValue(savedDraft),
    };
    const manager = {
      query: jest.fn(),
      getRepository: jest.fn((entity) => {
        if (entity === LeaveRequest) {
          return managerLeaveRequestRepository;
        }
        if (entity === LeaveNumberSequence) {
          return managerSequenceRepository;
        }
        throw new Error('Unexpected repository request');
      }),
    };

    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      employment_status: EmploymentStatusEnum.ACTIVE,
      exit_date: null,
      gender: 'female',
      hire_date: '2025-01-01',
      primary_branch_id: 2,
      primary_department_id: 2,
      primary_position_id: 3,
      company_user: {
        id: 44,
        company_id: 10,
      },
    });
    leaveTypeRepository.findOne.mockResolvedValue({
      id: 4,
      company_id: 10,
      name: 'Unpaid Leave',
      code: 'UNPAID',
      status: LeaveRecordStatusEnum.ACTIVE,
      gender_restriction: LeaveGenderRestrictionEnum.ANY,
      max_days_per_year: '365.00',
      is_carry_forward_allowed: false,
      max_carry_forward_days: '0.00',
      is_paid: false,
      requires_attachment: false,
      description: null,
    });
    leaveRequestRepository.createQueryBuilder.mockReturnValue(overlapBuilder);
    leaveBalanceService.resolvePolicyAssignment.mockResolvedValue({
      policy: {
        allow_negative_balance: false,
        max_consecutive_days: null,
        min_service_months: 0,
      },
      policyType: {
        max_per_request_days: null,
        requires_approval: true,
      },
    });
    dataSource.transaction.mockImplementation(
      (callback: (manager: unknown) => unknown) => callback(manager),
    );

    await service.createLeaveRequest(
      10,
      {
        employee_id: 501,
        leave_type_id: 4,
        start_date: `${normalizedDate}T00:00:00`,
        end_date: `${normalizedDate}T00:00:00`,
        submit: false,
      },
      actor,
    );

    expect(leaveDurationCalculatorService.calculate).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: normalizedDate,
        endDate: normalizedDate,
      }),
    );
    expect(managerLeaveRequestRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        leave_no: expect.stringMatching(/^LV-\d{4}-000001$/),
        start_date: normalizedDate,
        end_date: normalizedDate,
        total_days: '1.00',
        reason: '',
      }),
    );
  });

  it('counts attendance holidays when calculating leave days for the employee branch', async () => {
    const overlapBuilder = createQueryBuilderMock();
    overlapBuilder.getOne.mockResolvedValue(null);
    leaveDurationCalculatorService.calculate.mockResolvedValueOnce({
      totalDays: 0,
      requestedMinutes: null,
      snapshot: {
        duration_type: 'FULL_DAY',
        start_date: '2026-06-10',
        end_date: '2026-06-10',
        start_time: null,
        end_time: null,
        included_dates: [],
        excluded_dates: [{ date: '2026-06-10', reason: 'holiday' }],
        working_day_minutes: 480,
        policy_id: null,
        calculated_at: '2026-08-03T00:00:00.000Z',
      },
      hash: 'leave-calc-holiday',
    });

    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      employment_status: EmploymentStatusEnum.ACTIVE,
      exit_date: null,
      gender: 'female',
      hire_date: '2025-01-01',
      primary_branch_id: 2,
      primary_department_id: 2,
      primary_position_id: 3,
      company_user: {
        id: 44,
        company_id: 10,
      },
    });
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
    leaveRequestRepository.createQueryBuilder.mockReturnValue(overlapBuilder);

    await expect(
      service.createLeaveRequest(
        10,
        {
          employee_id: 501,
          leave_type_id: 7,
          start_date: '2026-06-10',
          end_date: '2026-06-10',
          reason: 'Public holiday overlap',
          submit: true,
        },
        actor,
      ),
    ).rejects.toThrow(
      'Selected period results in zero leave days after holidays/weekends',
    );
  });

  it('stores leave documents through the shared files service', async () => {
    leaveRequestRepository.findOne.mockResolvedValue({
      id: 77,
      company_id: 10,
      employee: { id: 501 },
    });
    filesService.savePrivateBase64File.mockResolvedValue({
      originalFileName: 'medical-note.pdf',
      mimeType: 'application/pdf',
      publicPath: '/uploads/documents/leave/company-10/medical-note.pdf',
    });
    leaveDocumentRepository.save.mockImplementation((value: object) => ({
      id: 31,
      ...value,
    }));

    await service.addLeaveDocument(
      10,
      77,
      {
        file: {
          fileName: 'medical-note.pdf',
          fileSize: 12,
          mimeType: 'application/pdf',
          fileString: Buffer.from('medical-note').toString('base64'),
        },
      },
      actor,
    );

    expect(filesService.savePrivateBase64File).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: 'medical-note.pdf' }),
      expect.objectContaining({
        directorySegments: ['documents', 'leave', 'company-10'],
      }),
    );
    expect(leaveDocumentRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        file_url: '/uploads/documents/leave/company-10/medical-note.pdf',
        file_name: 'medical-note.pdf',
        file_type: 'application/pdf',
      }),
    );
  });

  it('limits employees without balances to the actor scope and requested year', async () => {
    jest
      .spyOn(service as any, 'resolveLeaveBalanceEmployeeIds')
      .mockResolvedValue([501, 502]);
    const qb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest
        .fn()
        .mockResolvedValue([
          [{ id: 501, first_name: 'Jane', last_name: 'Doe', gender: 'female' }],
          1,
        ]),
    };
    employeeRepository.createQueryBuilder.mockReturnValue(qb);
    leaveTypeRepository.find.mockResolvedValue([
      { id: 1, name: 'Annual', code: 'AN' },
      { id: 2, name: 'Sick', code: 'SK' },
      { id: 3, name: 'Paternity', code: 'PAT', gender_restriction: 'male' },
      { id: 4, name: 'Maternity', code: 'MAT', gender_restriction: 'female' },
    ]);
    leaveBalanceRepository.find.mockResolvedValue([
      { employee_id: 501, leave_type_id: 1 },
    ]);
    const result = await service.findEmployeesWithoutLeaveBalances(
      10,
      { fiscal_year: '2026', page: 1, limit: 20 },
      actor,
    );
    expect(qb.andWhere).toHaveBeenCalledWith('employee.id IN (:...scopedIds)', {
      scopedIds: [501, 502],
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('NOT EXISTS'),
      { activeType: 'active', fiscalYear: '2026' },
    );
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('lt.gender_restriction'),
      { activeType: 'active', fiscalYear: '2026' },
    );
    expect(qb.where).toHaveBeenCalledWith('employee.company_id = :companyId', {
      companyId: 10,
    });
    expect(result.data[0].missing_leave_types).toEqual([
      { id: 2, name: 'Sick', code: 'SK' },
      { id: 4, name: 'Maternity', code: 'MAT' },
    ]);
  });

  it('returns leave balances grouped by employee with employee-based pagination', async () => {
    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      company_user_id: 33,
      company_user: { company_id: 10 },
    });

    const countQb = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ count: '1' }),
    };
    const idsQb = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      offset: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      getRawMany: jest
        .fn()
        .mockResolvedValue([{ employeeId: '501', sortValue: '2026-01-01' }]),
    };
    leaveBalanceRepository.createQueryBuilder
      .mockImplementationOnce(() => countQb)
      .mockImplementationOnce(() => idsQb);

    employeeRepository.find.mockResolvedValue([
      {
        id: 501,
        employee_no: 'AICL/501',
        first_name: 'John',
        middle_name: null,
        last_name: 'Doe',
        primary_department: { id: 1, name: 'IT' },
        primary_position: { id: 2, name: 'Developer' },
        primary_branch: null,
      },
    ]);
    leaveBalanceRepository.find.mockResolvedValue([
      {
        id: 1429,
        employee_id: 501,
        leave_type_id: 1,
        leave_type: { id: 1, name: 'Annual Leave', code: 'ANNUAL' },
        fiscal_year: '2026',
        allocated_days: '28.00',
        opening_balance_days: '0.00',
        entitlement_days: '28.00',
        accrued_days: '28.00',
        used_days: '0.00',
        pending_days: '0.00',
        approved_future_days: '0.00',
        carried_forward_days: '0.00',
        expired_days: '0.00',
        adjusted_days: '0.00',
        attendance_deduction_days: '16.00',
        generated_at: new Date('2026-01-01T00:00:00Z'),
        leave_year_start_date: '2026-01-01',
        leave_year_end_date: '2026-12-31',
        last_transaction_id: null,
        version: 1,
        updated_at: new Date('2026-01-01T00:00:00Z'),
      },
    ]);

    const localActor: AuthenticatedUser = {
      ...actor,
      companyMembershipId: 33,
    };

    const result = await service.findAllLeaveBalances(
      10,
      { employee_id: 501, page: 1, limit: 20 },
      localActor,
    );

    expect(idsQb.orderBy).toHaveBeenCalledWith('"sortValue"', 'DESC');

    expect(result.data).toHaveLength(1);
    expect(result.data[0].employee).toEqual(
      expect.objectContaining({
        id: 501,
        employee_number: 'AICL/501',
        full_name: 'John Doe',
        department: { id: 1, name: 'IT' },
        position: { id: 2, name: 'Developer' },
      }),
    );
    expect(result.data[0].leave_balances).toHaveLength(1);
    expect(result.data[0].leave_balances[0]).toEqual(
      expect.objectContaining({
        id: 1429,
        leave_type_id: 1,
        leave_type: { id: 1, name: 'Annual Leave', code: 'ANNUAL' },
        allocated_days: '28.00',
        attendance_deduction_days: '16.00',
        available_days: '10.00',
        remaining_days: '10.00',
      }),
    );
    expect(result.meta).toEqual(
      expect.objectContaining({
        totalItems: 1,
        itemCount: 1,
        itemsPerPage: 20,
        currentPage: 1,
      }),
    );
  });
});
