import { DepartmentPosition } from '../departments/entities/department-position.entity';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { EmployeeMovementsService } from './employee-movements.service';
import {
  SALARY_APPROVAL_OVERRIDE_PERMISSION,
  SALARY_PRIMARY_OVERRIDE_PERMISSION,
} from './employee-movement-permissions';
import { EmployeeMovementApprovalRequiredEvent } from '../notifications/events';
import { AttendanceRecalculationJob } from '../attendance/processing/entities/attendance-recalculation-job.entity';
import { CompanyUserBranchAccess } from '../branches/entities/company-user-branch-access.entity';
import { EmployeeMovement } from './entities/employee-movement.entity';
import { EmployeeMovementChange } from './entities/employee-movement-change.entity';
import { EmployeeMovementOperation } from './entities/employee-movement-operation.entity';
import { EmployeeCompensationVersion } from './entities/employee-compensation-version.entity';
import { EmployeeMovementTypeEnum } from './enums/employee-movement-type.enum';
import { EmployeeMovementOperationStatusEnum } from './enums/employee-movement-operation-status.enum';
import { EmployeeMovementOperationTypeEnum } from './enums/employee-movement-operation-type.enum';
import { EmployeeMovementStatusEnum } from './enums/employee-movement-status.enum';
import { EmployeeMovementFieldEnum } from './enums/employee-movement-field.enum';
import { Employee } from '../employees/entities/employee.entity';
import { PerformanceEvaluation } from '../kpi/evaluation.entities';
import type { EntityManager } from 'typeorm';
import { EmployeePosition } from '../employees/entities/employee-position.entity';
import { Position } from '../positions/entities/position.entity';
import { Branch } from '../branches/entities/branch.entity';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { EmploymentTypeEnum } from '../employees/enums/employment-type.enum';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import {
  SalaryStructure,
  SalaryStructureLine,
} from '../payroll/entities/salary-structure.entities';
import {
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
} from '../payroll/payroll.enums';
import { SalaryGrade } from '../payroll/entities/salary-grade.entity';

type MockRepo = Record<string, jest.Mock>;

const createQueryBuilderMock = (overrides: Record<string, unknown> = {}) => {
  const builder: Record<string, jest.Mock> = {
    setLock: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    innerJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(null),
    getOneOrFail: jest.fn().mockRejectedValue(new Error('not stubbed')),
    getCount: jest.fn().mockResolvedValue(0),
    execute: jest.fn().mockResolvedValue({ affected: 0 }),
    ...overrides,
  };
  return builder;
};

const createRepositoryMock = (): MockRepo => ({
  find: jest.fn(),
  findOne: jest.fn(),
  findOneOrFail: jest.fn(),
  update: jest.fn(),
  count: jest.fn().mockResolvedValue(0),
  save: jest.fn((value: unknown) => Promise.resolve(value)),
  create: jest.fn((value: unknown) => value),
  createQueryBuilder: jest.fn(() => createQueryBuilderMock()),
});

describe('EmployeeMovementsService', () => {
  let service: EmployeeMovementsService;
  let dataSource: {
    transaction: jest.Mock;
    manager: { getRepository: jest.Mock; query: jest.Mock };
  };
  let configService: { get: jest.Mock };
  let hrAccessService: {
    ensureActorCompanyId: jest.Mock;
    assertCanAccessEmployee: jest.Mock;
    getAccessibleEmployeeIds: jest.Mock;
  };
  let positionAvailabilityService: {
    isPositionAvailableForDepartment: jest.Mock;
    isPositionAvailableForBranch: jest.Mock;
  };
  let movementRepository: MockRepo;
  let eventEmitter: { emit: jest.Mock };
  let letterService: { generateAndStore: jest.Mock };
  let companiesService: { listActiveMembershipsWithPermission: jest.Mock };

  const actor: AuthenticatedUser = {
    id: 1,
    email: 'hr@example.com',
    scope: 'company',
    userType: 'COMPANY_USER',
    companyId: 10,
    companyMembershipId: 90,
    employeeId: 5,
    roles: [],
    permissions: ['employee_movements:approve'],
  };

  const buildEmployee = (overrides: Partial<Employee> = {}): Employee =>
    ({
      id: 2,
      company_id: 10,
      company_user_id: 20,
      employee_no: 'EMP-002',
      first_name: 'John',
      last_name: 'Smith',
      employment_status: EmploymentStatusEnum.ACTIVE,
      employment_type: EmploymentTypeEnum.FULL_TIME,
      hire_date: '2025-01-01',
      exit_date: null,
      primary_branch_id: 1,
      primary_department_id: 1,
      primary_position_id: 1,
      grade_id: null,
      cost_center_id: null,
      reports_to: null,
      version: 1,
      ...overrides,
    }) as Employee;

  beforeEach(() => {
    dataSource = {
      transaction: jest.fn(),
      manager: {
        getRepository: jest.fn(),
        query: jest.fn().mockResolvedValue([]),
      },
    };
    configService = {
      get: jest.fn((key: string) => {
        const defaults: Record<string, unknown> = {
          MOVEMENT_ALLOW_BACKDATED_APPLICATION: false,
          MOVEMENT_MAX_BACKDATE_DAYS: 30,
          MOVEMENT_REQUIRE_MANAGEMENT_APPROVAL_FOR_PROMOTION: true,
          APP_FRONTEND_URL: 'https://hrms.example.test/',
        };
        return defaults[key];
      }),
    };
    hrAccessService = {
      ensureActorCompanyId: jest.fn(() => 10),
      assertCanAccessEmployee: jest.fn(),
      getAccessibleEmployeeIds: jest.fn().mockResolvedValue(null),
    };
    positionAvailabilityService = {
      isPositionAvailableForDepartment: jest.fn().mockResolvedValue(true),
      isPositionAvailableForBranch: jest.fn().mockResolvedValue(true),
    };
    movementRepository = createRepositoryMock();
    eventEmitter = { emit: jest.fn() };
    letterService = {
      generateAndStore: jest.fn().mockResolvedValue({ id: 501 }),
    };
    companiesService = {
      listActiveMembershipsWithPermission: jest.fn().mockResolvedValue([]),
    };

    service = new EmployeeMovementsService(
      dataSource as never,
      configService as never,
      hrAccessService as never,
      positionAvailabilityService as never,
      eventEmitter as never,
      letterService as never,
      movementRepository as never,
      { findOneBy: jest.fn().mockResolvedValue(null) } as never,
      { record: jest.fn() } as never,
      { snapshot: jest.fn().mockResolvedValue(null) } as never,
      {} as never,
      companiesService as never,
    );
  });

  it('requires current, undisputed performance evidence scoped to the employee and company', async () => {
    const movement = Object.assign(new EmployeeMovement(), {
      companyId: 10,
      employeeId: 2,
      movementType: EmployeeMovementTypeEnum.DEMOTION,
      effectiveDate: '2026-12-01',
      caseTerms: {
        demotion_category: 'PERFORMANCE',
        legal_basis: 'Independent review required by the employment policy',
        consultation_reference: 'CONSULT-19',
        related_case_reference: 'PIP-19',
        performance_evaluation_id: 19,
      },
    });
    const evaluations = { findOne: jest.fn(), existsBy: jest.fn() };
    dataSource.manager.getRepository.mockReturnValue(evaluations);
    const manager = dataSource.manager as unknown as EntityManager;
    const validate = () => service['assertCaseTerms'](manager, movement);
    evaluations.findOne.mockResolvedValueOnce(null);
    await expect(validate()).rejects.toThrow('finalized for this employee');
    expect(dataSource.manager.getRepository).toHaveBeenCalledWith(
      PerformanceEvaluation,
    );
    expect(evaluations.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 19, companyId: 10, employeeId: 2, status: 'finalized' },
      }),
    );
    const evaluation = {
      id: 19,
      cycleId: 6,
      finalizedAt: new Date('2026-11-15T08:00:00Z'),
      ackStatus: 'acknowledged',
    };
    evaluations.findOne.mockResolvedValueOnce({
      ...evaluation,
      ackStatus: 'disputed',
    });
    await expect(validate()).rejects.toThrow('any dispute must be resolved');
    evaluations.findOne.mockResolvedValue(evaluation);
    evaluations.existsBy
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(validate()).rejects.toThrow('current finalized evaluation');
    await expect(validate()).resolves.toBeUndefined();
  });

  describe('create — field validation', () => {
    it('rejects a branch transfer without a new_branch_id', async () => {
      await expect(
        service.create(actor, {
          employee_id: 2,
          movement_type: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
          title: 'Transfer',
          reason: 'Business need',
          effective_date: '2026-09-01',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('rejects a promotion without a new position or grade', async () => {
      await expect(
        service.create(actor, {
          employee_id: 2,
          movement_type: EmployeeMovementTypeEnum.PROMOTION,
          title: 'Promotion',
          reason: 'Performance',
          effective_date: '2026-09-01',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('create — effective date validation', () => {
    it('rejects a backdated movement without the backdate permission', async () => {
      const employee = buildEmployee();
      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn((entity: unknown) => {
            if (entity === Employee) {
              const repo = createRepositoryMock();
              repo.createQueryBuilder.mockReturnValue(
                createQueryBuilderMock({
                  getOne: jest.fn().mockResolvedValue(employee),
                }),
              );
              return repo;
            }
            throw new Error('Unexpected repository requested');
          }),
        }),
      );

      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      const backdate = yesterday.toISOString().slice(0, 10);

      await expect(
        service.create(actor, {
          employee_id: 2,
          movement_type: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
          new_branch_id: 5,
          title: 'Transfer',
          reason: 'Business need',
          effective_date: backdate,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findAll — scoped access', () => {
    it('filters movement lists to employees in the actor accessible scope', async () => {
      hrAccessService.getAccessibleEmployeeIds.mockResolvedValue([2, 3]);
      movementRepository.find.mockResolvedValue([]);

      await service.findAll(actor, {});

      expect(movementRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            companyId: 10,
            employeeId: expect.objectContaining({
              _value: [2, 3],
            }),
          }),
        }),
      );
    });

    it('returns an empty list when a requested employee is outside scope', async () => {
      hrAccessService.getAccessibleEmployeeIds.mockResolvedValue([2, 3]);

      await expect(
        service.findAll(actor, { employee_id: 99 }),
      ).resolves.toEqual([]);

      expect(movementRepository.find).not.toHaveBeenCalled();
    });
  });

  describe('maker-checker enforcement', () => {
    const buildMovement = (
      overrides: Partial<EmployeeMovement> = {},
    ): EmployeeMovement =>
      ({
        id: 1,
        companyId: 10,
        employeeId: 2,
        status: EmployeeMovementStatusEnum.PENDING_APPROVAL,
        requestedByCompanyUserId: 90,
        movementType: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
        effectiveDate: '2026-09-01',
        changes: [],
        employee: buildEmployee({ company_user_id: 20 }),
        metadata: null,
        ...overrides,
      }) as EmployeeMovement;

    it('rejects the movement creator approving their own movement', async () => {
      const movement = buildMovement({ requestedByCompanyUserId: 90 });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );

      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn(() => movementRepo),
        }),
      );

      await expect(service.approve(actor, 1, {})).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('rejects the employee approving their own movement', async () => {
      const movement = buildMovement({
        requestedByCompanyUserId: 999,
        employee: buildEmployee({ company_user_id: actor.companyMembershipId }),
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );

      dataSource.transaction.mockImplementation(async (cb) =>
        cb({ getRepository: jest.fn(() => movementRepo) }),
      );

      await expect(service.approve(actor, 1, {})).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('requires finance-approve permission when the movement includes a salary change', async () => {
      const movement = buildMovement({
        requestedByCompanyUserId: 999,
        changes: [{ field: EmployeeMovementFieldEnum.BASE_SALARY } as never],
        metadata: {
          approval_steps: ['PRIMARY', 'FINANCE'],
          completed_approval_steps: ['PRIMARY'],
        },
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );

      dataSource.transaction.mockImplementation(async (cb) =>
        cb({ getRepository: jest.fn(() => movementRepo) }),
      );

      await expect(service.approve(actor, 1, {})).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('requires management-approve permission for a promotion', async () => {
      const movement = buildMovement({
        requestedByCompanyUserId: 999,
        movementType: EmployeeMovementTypeEnum.PROMOTION,
        metadata: {
          approval_steps: ['PRIMARY', 'MANAGEMENT'],
          completed_approval_steps: ['PRIMARY'],
        },
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );

      dataSource.transaction.mockImplementation(async (cb) =>
        cb({ getRepository: jest.fn(() => movementRepo) }),
      );

      await expect(service.approve(actor, 1, {})).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('apply — status guards', () => {
    it('rejects applying a movement that is not approved, scheduled, or failed', async () => {
      const movement = {
        id: 1,
        companyId: 10,
        employeeId: 2,
        status: EmployeeMovementStatusEnum.DRAFT,
        changes: [],
        employee: buildEmployee(),
      } as unknown as EmployeeMovement;

      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );

      dataSource.transaction.mockImplementation(async (_level, cb) =>
        cb({ getRepository: jest.fn(() => movementRepo) }),
      );

      await expect(service.apply(actor, 1)).rejects.toThrow();
      expect(movementRepository.update).not.toHaveBeenCalled();
    });
  });

  describe('retryOperation - downstream integrations', () => {
    const buildMovement = (
      overrides: Partial<EmployeeMovement> = {},
    ): EmployeeMovement =>
      ({
        id: 1,
        companyId: 10,
        employeeId: 2,
        movementNo: 'MOV-2026-000001',
        status: EmployeeMovementStatusEnum.APPLIED,
        requestedByCompanyUserId: 90,
        approvedByCompanyUserId: 91,
        movementType: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
        effectiveDate: '2026-08-01',
        changes: [],
        employee: buildEmployee({ company_user_id: 20 }),
        metadata: null,
        ...overrides,
      }) as EmployeeMovement;

    it('queues an attendance recalculation job when retrying that operation type', async () => {
      const movement = buildMovement();
      const operation = {
        id: 55,
        companyId: 10,
        movementId: movement.id,
        operationType:
          EmployeeMovementOperationTypeEnum.RECALCULATE_ATTENDANCE_ASSIGNMENT,
        status: EmployeeMovementOperationStatusEnum.FAILED,
        attemptCount: 0,
        payload: { employee_id: movement.employeeId },
      } as EmployeeMovementOperation;

      const operationRepo = createRepositoryMock();
      operationRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(operation),
        }),
      );

      const movementTxRepo = createRepositoryMock();
      movementTxRepo.findOneOrFail.mockResolvedValue(movement);

      const jobRepo = createRepositoryMock();
      jobRepo.findOne.mockResolvedValue(null);
      jobRepo.save.mockImplementation(
        async (value: Record<string, unknown>) => ({
          id: 77,
          ...value,
        }),
      );

      movementRepository.findOne.mockResolvedValue(movement);
      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn((entity: unknown) => {
            if (entity === EmployeeMovementOperation) {
              return operationRepo;
            }
            if (entity === EmployeeMovement) {
              return movementTxRepo;
            }
            if (entity === AttendanceRecalculationJob) {
              return jobRepo;
            }
            throw new Error('Unexpected repository requested');
          }),
        }),
      );

      const result = await service.retryOperation(
        actor,
        movement.id,
        operation.id,
      );

      expect(result.status).toBe(EmployeeMovementOperationStatusEnum.COMPLETED);
      expect(result.result).toEqual(
        expect.objectContaining({
          queued: true,
          job_id: 77,
        }),
      );
      expect(jobRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          companyId: 10,
          employeeId: movement.employeeId,
          reason: `Employee movement ${movement.movementNo} attendance refresh`,
        }),
      );
    });

    it('grants missing branch access when retrying the branch access operation', async () => {
      const movement = buildMovement({
        changes: [
          {
            field: EmployeeMovementFieldEnum.BRANCH,
            newReferenceId: 5,
          } as never,
        ],
      });
      const operation = {
        id: 56,
        companyId: 10,
        movementId: movement.id,
        operationType: EmployeeMovementOperationTypeEnum.UPDATE_BRANCH_ACCESS,
        status: EmployeeMovementOperationStatusEnum.FAILED,
        attemptCount: 0,
        payload: { branch_id: 5 },
      } as EmployeeMovementOperation;

      const operationRepo = createRepositoryMock();
      operationRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(operation),
        }),
      );

      const movementTxRepo = createRepositoryMock();
      movementTxRepo.findOne.mockResolvedValue(movement);

      const employeeRepo = createRepositoryMock();
      employeeRepo.findOne.mockResolvedValue({
        id: movement.employeeId,
        company_user_id: 20,
      });

      const branchAccessRepo = createRepositoryMock();
      branchAccessRepo.findOne.mockResolvedValue(null);
      branchAccessRepo.save.mockImplementation(
        async (value: Record<string, unknown>) => ({
          id: 88,
          ...value,
        }),
      );

      movementRepository.findOne.mockResolvedValue(movement);
      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn((entity: unknown) => {
            if (entity === EmployeeMovementOperation) {
              return operationRepo;
            }
            if (entity === EmployeeMovement) {
              return movementTxRepo;
            }
            if (entity === Employee) {
              return employeeRepo;
            }
            if (entity === CompanyUserBranchAccess) {
              return branchAccessRepo;
            }
            throw new Error('Unexpected repository requested');
          }),
        }),
      );

      const result = await service.retryOperation(
        actor,
        movement.id,
        operation.id,
      );

      expect(result.status).toBe(EmployeeMovementOperationStatusEnum.COMPLETED);
      expect(result.result).toEqual(
        expect.objectContaining({
          granted: true,
          assignment_id: 88,
          branch_id: 5,
        }),
      );
      expect(branchAccessRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          company_user_id: 20,
          branch_id: 5,
        }),
      );
    });
  });

  describe('approve — multi-step progression', () => {
    const hrApprover = {
      ...actor,
      permissions: [SALARY_PRIMARY_OVERRIDE_PERMISSION, 'employee_salary:read'],
    };
    const hrFinalApprover = {
      ...actor,
      permissions: [
        SALARY_APPROVAL_OVERRIDE_PERMISSION,
        'employee_salary:read',
      ],
    };

    const buildMovement = (
      overrides: Partial<EmployeeMovement> = {},
    ): EmployeeMovement =>
      ({
        id: 1,
        companyId: 10,
        employeeId: 2,
        status: EmployeeMovementStatusEnum.PENDING_APPROVAL,
        requestedByCompanyUserId: 999,
        movementType: EmployeeMovementTypeEnum.SALARY_REVISION,
        effectiveDate: '2026-09-01',
        changes: [{ field: EmployeeMovementFieldEnum.BASE_SALARY } as never],
        employee: buildEmployee({ company_user_id: 20 }),
        metadata: null,
        approvedAt: null,
        approvedByCompanyUserId: null,
        ...overrides,
      }) as EmployeeMovement;

    const mockTransactionOnMovementRepo = (movementRepo: MockRepo) => {
      const otherRepo = createRepositoryMock();
      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn((entity) =>
            entity === EmployeeMovement ? movementRepo : otherRepo,
          ),
          query: jest.fn().mockResolvedValue([]),
        }),
      );
    };

    it('allows HR to finish their own submission for another employee and keeps completed approvals', async () => {
      const previousApproval = {
        step: 'PRIMARY',
        approved_by_company_user_id: 30,
      };
      const movement = buildMovement({
        requestedByCompanyUserId: hrFinalApprover.companyMembershipId,
        effectiveDate: '2099-12-01',
        metadata: {
          approval_steps: ['PRIMARY', 'FINANCE', 'MANAGEMENT'],
          completed_approval_steps: ['PRIMARY'],
          approval_history: [previousApproval],
        },
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);
      movementRepository.find.mockResolvedValue([
        { ...movement, changes: undefined },
      ]);

      await expect(service.findAll(hrFinalApprover, {})).resolves.toMatchObject(
        [{ canOverrideSalaryApproval: true }],
      );

      const result = await service.approve(
        hrFinalApprover,
        movement.id,
        { comments: 'Reviewed by HR' },
        'HR_FINAL_OVERRIDE',
      );
      expect(result).toMatchObject({
        status: EmployeeMovementStatusEnum.SCHEDULED,
        approvedByCompanyUserId: hrFinalApprover.companyMembershipId,
        metadata: {
          completed_approval_steps: ['PRIMARY', 'FINANCE', 'MANAGEMENT'],
          approval_history: [
            previousApproval,
            ...['FINANCE', 'MANAGEMENT'].map((step) => ({
              step,
              approved_via: 'HR_OVERRIDE',
              approved_by_company_user_id: hrFinalApprover.companyMembershipId,
              comments: 'Reviewed by HR',
            })),
          ],
        },
      });
      await expect(
        service.approve(hrFinalApprover, movement.id, {}, 'HR_FINAL_OVERRIDE'),
      ).rejects.toThrow(ConflictException);
      expect(movementRepo.save).toHaveBeenCalledTimes(1);
    });

    it('hides the full override and rejects an attempt to override the reviewer’s own salary', async () => {
      const movement = buildMovement({
        employeeId: hrFinalApprover.employeeId,
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);

      await expect(
        service.visibleMovement(hrFinalApprover, movement),
      ).resolves.not.toHaveProperty('canOverrideSalaryApproval');
      await expect(
        service.approve(hrFinalApprover, movement.id, {}, 'HR_FINAL_OVERRIDE'),
      ).rejects.toThrow(ForbiddenException);
      expect(movementRepo.save).not.toHaveBeenCalled();
    });

    it('records an HR override and leaves Finance and management approval pending', async () => {
      const movement = buildMovement({
        metadata: {
          approval_steps: ['PRIMARY', 'FINANCE', 'MANAGEMENT'],
          completed_approval_steps: [],
        },
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);

      await expect(
        service.visibleMovement(hrApprover, movement),
      ).resolves.toMatchObject({
        canOverrideSalaryPrimary: true,
      });
      const result = await service.approve(
        hrApprover,
        movement.id,
        { comments: 'Reviewed by HR' },
        'HR_OVERRIDE',
      );

      expect(movementRepo.save).toHaveBeenCalledWith(result);
      expect(result).toMatchObject({
        status: EmployeeMovementStatusEnum.PENDING_APPROVAL,
        approvedAt: null,
        metadata: {
          approval_steps: ['PRIMARY', 'FINANCE', 'MANAGEMENT'],
          completed_approval_steps: ['PRIMARY'],
          approval_history: [
            {
              step: 'PRIMARY',
              approved_via: 'HR_OVERRIDE',
              approved_by_company_user_id: hrApprover.companyMembershipId,
              comments: 'Reviewed by HR',
              approved_at: expect.any(String),
            },
          ],
        },
      });
      await expect(
        service.visibleMovement(hrApprover, movement),
      ).resolves.not.toHaveProperty('canOverrideSalaryPrimary');
      await expect(
        service.approve(hrApprover, movement.id, {}, 'HR_OVERRIDE'),
      ).rejects.toThrow(ConflictException);
      expect(movementRepo.save).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        scenario: 'a non-salary movement',
        overrides: { changes: [] },
        error: ConflictException,
      },
      {
        scenario: 'the creator',
        overrides: { requestedByCompanyUserId: actor.companyMembershipId },
        error: ForbiddenException,
      },
      {
        scenario: 'the employee',
        overrides: {
          employee: buildEmployee({
            company_user_id: actor.companyMembershipId,
          }),
        },
        error: ForbiddenException,
      },
    ])(
      'rejects an HR override by or for $scenario',
      async ({ error, overrides }) => {
        const movement = buildMovement(overrides);
        const movementRepo = createRepositoryMock();
        movementRepo.createQueryBuilder.mockReturnValue(
          createQueryBuilderMock({
            getOne: jest.fn().mockResolvedValue(movement),
          }),
        );
        mockTransactionOnMovementRepo(movementRepo);

        await expect(
          service.approve(hrApprover, movement.id, {}, 'HR_OVERRIDE'),
        ).rejects.toThrow(error);
        expect(movementRepo.save).not.toHaveBeenCalled();
      },
    );

    it('notifies HR override approvers when no regular primary approver is available', async () => {
      const movement = buildMovement({
        status: EmployeeMovementStatusEnum.DRAFT,
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);
      companiesService.listActiveMembershipsWithPermission
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            membershipId: hrApprover.companyMembershipId,
            userId: hrApprover.id,
            firstName: 'HR',
            lastName: 'Reviewer',
            email: hrApprover.email,
            permissions: hrApprover.permissions,
            roles: [],
            grants: [],
          },
        ]);

      await service.submit(actor, movement.id);

      expect(
        companiesService.listActiveMembershipsWithPermission,
      ).toHaveBeenLastCalledWith(10, SALARY_PRIMARY_OVERRIDE_PERMISSION);
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        EmployeeMovementApprovalRequiredEvent.EVENT,
        expect.objectContaining({
          approvers: [
            expect.objectContaining({
              companyUserId: hrApprover.companyMembershipId,
            }),
          ],
          salaryApproval: {
            step: 'PRIMARY',
            eligibleApproverNames: ['HR Reviewer'],
            recipientCanApprove: true,
            escalatedToHr: false,
          },
        }),
      );
    });

    it('keeps Finance approval pending when no eligible approver or HR recipient exists', async () => {
      const movement = buildMovement();
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);

      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        const result = await service.approve(actor, 1, {});

        expect(result.status).toBe(EmployeeMovementStatusEnum.PENDING_APPROVAL);
        expect(result.metadata?.completed_approval_steps).toEqual(['PRIMARY']);
        expect(eventEmitter.emit).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('No HR alert recipient'),
        );
      } finally {
        warn.mockRestore();
      }
    });

    it.each([
      {
        step: 'PRIMARY',
        names: [
          'Finance Reviewer',
          'Primary Reviewer',
          'Reviewer Without Salary Access',
        ],
      },
      { step: 'FINANCE', names: ['Finance Reviewer'] },
    ])(
      'shows eligible names in the $step salary notice',
      async ({ step, names }) => {
        const movement = buildMovement({
          status:
            step === 'PRIMARY'
              ? EmployeeMovementStatusEnum.DRAFT
              : EmployeeMovementStatusEnum.PENDING_APPROVAL,
          employee: buildEmployee({ reports_to: 3 }),
        });
        const movementRepo = createRepositoryMock();
        movementRepo.createQueryBuilder.mockReturnValue(
          createQueryBuilderMock({
            getOne: jest.fn().mockResolvedValue(movement),
          }),
        );
        mockTransactionOnMovementRepo(movementRepo);
        dataSource.manager.getRepository.mockReturnValue({
          findOne: jest.fn().mockResolvedValue({
            id: 3,
            company_user_id: 30,
            company_user: {
              user: {
                first_name: 'Reporting',
                last_name: 'Manager',
                email: 'manager@example.com',
              },
            },
          }),
        });

        const primary = 'employee_movements:approve';
        const finance = 'employee_movements:finance-approve';
        const salary = 'employee_salary:read';
        const member = (
          membershipId: number,
          firstName: string,
          lastName: string,
          permissions: string[],
        ) => ({
          membershipId,
          userId: membershipId,
          firstName,
          lastName,
          permissions,
          email: 'reviewer@example.com',
          roles: [],
          grants: [],
        });
        companiesService.listActiveMembershipsWithPermission.mockResolvedValue([
          member(40, 'Primary', 'Reviewer', [primary]),
          member(50, 'Finance', 'Reviewer', [primary, finance, salary]),
          member(60, 'Reviewer', 'Without Salary Access', [primary, finance]),
          member(70, 'Out of Scope', 'Reviewer', [primary, finance, salary]),
          member(999, 'Movement', 'Creator', [primary, finance, salary]),
          member(20, 'Salary', 'Employee', [primary, finance, salary]),
        ]);
        hrAccessService.assertCanAccessEmployee.mockImplementation(
          (reviewer: AuthenticatedUser) => {
            if (reviewer.companyMembershipId === 70)
              throw new ForbiddenException();
          },
        );

        if (step === 'PRIMARY') await service.submit(actor, movement.id);
        else await service.approve(actor, movement.id, {});

        expect(
          companiesService.listActiveMembershipsWithPermission,
        ).toHaveBeenCalledWith(10, primary);
        expect(eventEmitter.emit).toHaveBeenCalledTimes(1);
        expect(eventEmitter.emit).toHaveBeenCalledWith(
          EmployeeMovementApprovalRequiredEvent.EVENT,
          expect.objectContaining({
            approvers: [
              expect.objectContaining({ email: 'manager@example.com' }),
            ],
            salaryApproval: {
              step,
              eligibleApproverNames: names,
              recipientCanApprove: false,
              escalatedToHr: false,
            },
          }),
        );
        expect(dataSource.manager.query).not.toHaveBeenCalled();
      },
    );

    it.each([
      { step: 'PRIMARY', reportsTo: null },
      { step: 'FINANCE', reportsTo: 3 },
    ])('routes blocked $step approval to HR', async ({ step, reportsTo }) => {
      const movement = buildMovement({
        status:
          step === 'PRIMARY'
            ? EmployeeMovementStatusEnum.DRAFT
            : EmployeeMovementStatusEnum.PENDING_APPROVAL,
        employee: buildEmployee({ reports_to: reportsTo }),
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);
      dataSource.manager.query.mockResolvedValue([
        {
          id: 55,
          first_name: 'HR',
          last_name: 'Officer',
          email: 'hr@example.com',
        },
        { id: 56, first_name: 'HR', last_name: 'Backup', email: ' ' },
      ]);

      const result =
        step === 'PRIMARY'
          ? await service.submit(actor, movement.id)
          : await service.approve(actor, movement.id, {});

      expect(result.status).toBe(EmployeeMovementStatusEnum.PENDING_APPROVAL);
      expect(dataSource.manager.query).toHaveBeenCalledWith(
        expect.any(String),
        [10, 'hr_notifications:receive'],
      );
      expect(dataSource.manager.getRepository).not.toHaveBeenCalled();
      expect(eventEmitter.emit).toHaveBeenCalledTimes(1);
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        EmployeeMovementApprovalRequiredEvent.EVENT,
        expect.objectContaining({
          approvers: [
            expect.objectContaining({
              companyUserId: 55,
              email: 'hr@example.com',
            }),
          ],
          salaryApproval: {
            step,
            eligibleApproverNames: [],
            recipientCanApprove: false,
            escalatedToHr: true,
          },
        }),
      );
    });

    it('requires the finance-approve permission for the second step', async () => {
      const movement = buildMovement({
        metadata: {
          approval_steps: ['PRIMARY', 'FINANCE'],
          completed_approval_steps: ['PRIMARY'],
        },
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);

      await expect(service.approve(actor, 1, {})).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('reaches APPROVED/SCHEDULED only after both PRIMARY and FINANCE steps complete', async () => {
      const financeActor: AuthenticatedUser = {
        ...actor,
        permissions: [
          'employee_movements:approve',
          'employee_movements:finance-approve',
          'employee_salary:read',
        ],
      };
      const movement = buildMovement({
        metadata: {
          approval_steps: ['PRIMARY', 'FINANCE'],
          completed_approval_steps: ['PRIMARY'],
        },
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);

      const result = await service.approve(financeActor, 1, {});

      expect(
        (result.metadata as { completed_approval_steps: string[] })
          .completed_approval_steps,
      ).toEqual(['PRIMARY', 'FINANCE']);
      expect([
        EmployeeMovementStatusEnum.APPROVED,
        EmployeeMovementStatusEnum.SCHEDULED,
      ]).toContain(result.status);
    });

    it('requires PRIMARY then MANAGEMENT for a promotion when management approval is required by config', async () => {
      configService.get.mockImplementation((key: string) => {
        if (key === 'MOVEMENT_REQUIRE_MANAGEMENT_APPROVAL_FOR_PROMOTION') {
          return true;
        }
        return undefined;
      });
      const movement = buildMovement({
        movementType: EmployeeMovementTypeEnum.PROMOTION,
        changes: [],
        metadata: null,
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);

      const result = await service.approve(actor, 1, {});

      expect(result.status).toBe(EmployeeMovementStatusEnum.PENDING_APPROVAL);
      expect(
        (result.metadata as { approval_steps: string[] }).approval_steps,
      ).toEqual(['PRIMARY', 'MANAGEMENT']);
    });

    it('allows PRIMARY alone to fully approve a promotion when management approval is not required', async () => {
      configService.get.mockImplementation((key: string) => {
        if (key === 'MOVEMENT_REQUIRE_MANAGEMENT_APPROVAL_FOR_PROMOTION') {
          return false;
        }
        return undefined;
      });
      const movement = buildMovement({
        movementType: EmployeeMovementTypeEnum.PROMOTION,
        changes: [],
        metadata: null,
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      mockTransactionOnMovementRepo(movementRepo);

      const result = await service.approve(actor, 1, {});

      expect([
        EmployeeMovementStatusEnum.APPROVED,
        EmployeeMovementStatusEnum.SCHEDULED,
      ]).toContain(result.status);
    });
  });

  describe('assertMovementStillApplicable — snapshot conflict detection', () => {
    const buildApplyMovement = (
      overrides: Partial<EmployeeMovement> = {},
    ): EmployeeMovement =>
      ({
        id: 1,
        companyId: 10,
        employeeId: 2,
        movementNo: 'MOV-2026-000001',
        status: EmployeeMovementStatusEnum.APPROVED,
        movementType: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
        effectiveDate: '2026-01-01',
        applicationAttemptCount: 0,
        applicationError: null,
        changes: [
          {
            field: EmployeeMovementFieldEnum.BRANCH,
            newReferenceId: 5,
          } as never,
        ],
        currentSnapshot: {
          branch_id: 1,
          department_id: 1,
          position_id: 1,
          grade_id: null,
          cost_center_id: null,
          reporting_manager_employee_id: null,
          employment_type: EmploymentTypeEnum.FULL_TIME,
          base_salary: null,
          salary_currency: null,
          salary_structure_code: null,
        },
        snapshotHash: 'stale-hash',
        employee: buildEmployee(),
        ...overrides,
      }) as EmployeeMovement;

    const mockApplyTransaction = (
      movement: EmployeeMovement,
      employeeAtApplyTime: Employee,
    ) => {
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );

      const employeeRepo = createRepositoryMock();
      employeeRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOneOrFail: jest.fn().mockResolvedValue(employeeAtApplyTime),
        }),
      );
      employeeRepo.save = jest.fn((value: unknown) => Promise.resolve(value));

      const compensationRepo = createRepositoryMock();
      compensationRepo.findOne.mockResolvedValue(null);

      const operationRepo = createRepositoryMock();
      operationRepo.find.mockResolvedValue([]);

      dataSource.transaction.mockImplementation(
        async (isolationOrFn: unknown, maybeFn?: unknown) => {
          const cb = (
            typeof isolationOrFn === 'function' ? isolationOrFn : maybeFn
          ) as (manager: unknown) => Promise<unknown>;

          return cb({
            query: jest.fn().mockResolvedValue([]),
            getRepository: jest.fn((entity: unknown) => {
              if (entity === EmployeeMovement) return movementRepo;
              if (entity === Employee) return employeeRepo;
              if (entity === EmployeeCompensationVersion)
                return compensationRepo;
              if (entity === EmployeeMovementOperation) return operationRepo;
              throw new Error('Unexpected repository requested');
            }),
          });
        },
      );

      return { movementRepo, employeeRepo, compensationRepo, operationRepo };
    };

    it('throws ConflictException with conflicting_fields when a touched field drifted', async () => {
      const movement = buildApplyMovement();
      const driftedEmployee = buildEmployee({ primary_branch_id: 2 });
      mockApplyTransaction(movement, driftedEmployee);

      await expect(service.apply(actor, 1)).rejects.toThrow(ConflictException);

      try {
        await service.apply(actor, 1);
      } catch (error) {
        expect((error as { response?: unknown }).response).toEqual(
          expect.objectContaining({
            conflicting_fields: [EmployeeMovementFieldEnum.BRANCH],
          }),
        );
      }
    });

    it('does not block application when the drifted field is not part of this movement changes', async () => {
      const movement = buildApplyMovement({
        changes: [],
        currentSnapshot: {
          branch_id: 1,
          department_id: 1,
          position_id: 1,
          grade_id: null,
          cost_center_id: null,
          reporting_manager_employee_id: null,
          employment_type: EmploymentTypeEnum.FULL_TIME,
          base_salary: null,
          salary_currency: null,
          salary_structure_code: null,
        },
      });
      const driftedEmployee = buildEmployee({ primary_department_id: 99 });
      mockApplyTransaction(movement, driftedEmployee);

      const result = await service.apply(actor, 1);

      expect(result.status).toBe(EmployeeMovementStatusEnum.APPLIED);
    });
  });

  describe('salary revision — structure overrides', () => {
    // STD-MONTHLY: HOUSING + TRANSPORT. MGMT-MONTHLY: HOUSING + CAR.
    const structures: Record<
      string,
      { id: number; code: string; currency: string }
    > = {
      'STD-MONTHLY': { id: 1, code: 'STD-MONTHLY', currency: 'TZS' },
      'MGMT-MONTHLY': { id: 2, code: 'MGMT-MONTHLY', currency: 'TZS' },
    };
    const componentIdsByStructure: Record<number, number[]> = {
      1: [11, 12, 13],
      2: [11, 12, 14],
    };
    const codeByComponentId: Record<number, string> = {
      11: 'BASIC',
      12: 'HOUSING',
      13: 'TRANSPORT',
      14: 'CAR',
    };

    type SalaryRevisionInternals = {
      applySalaryRevision: (...args: unknown[]) => Promise<void>;
      createMovementChanges: (...args: unknown[]) => Promise<void>;
    };
    const internals = () => service as unknown as SalaryRevisionInternals;

    const buildManager = (
      current: Partial<EmployeeCompensationVersion> | null,
      stepGrade?: SalaryGrade,
    ) => {
      const structureRepo = createRepositoryMock();
      structureRepo.findOne.mockImplementation(
        ({ where }: { where: Array<{ code: string }> }) =>
          Promise.resolve(
            structures[where[0].code]
              ? {
                  ...structures[where[0].code],
                  salaryGradeId: stepGrade?.id,
                }
              : null,
          ),
      );
      const lineRepo = createRepositoryMock();
      lineRepo.find.mockImplementation(
        ({ where }: { where: { structureId: number } }) =>
          Promise.resolve(
            componentIdsByStructure[where.structureId].map((componentId) => ({
              componentId,
              component: {
                id: componentId,
                code: codeByComponentId[componentId],
                allowEmployeeOverride: true,
                calculationMethod:
                  codeByComponentId[componentId] === 'BASIC'
                    ? SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC
                    : SalaryComponentCalculationEnum.FIXED_AMOUNT,
              },
            })),
          ),
      );
      const compensationRepo = createRepositoryMock();
      compensationRepo.findOne.mockImplementation(
        ({ where }: { where: { effectiveFrom?: unknown } }) =>
          Promise.resolve(where.effectiveFrom ? null : current),
      );
      compensationRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(current),
        }),
      );
      const changeRepo = createRepositoryMock();

      const manager = {
        query: jest.fn().mockImplementation((sql: string) =>
          Promise.resolve(
            stepGrade && sql.includes('FROM payroll_grade_revisions')
              ? [
                  {
                    id: 21,
                    gradeId: stepGrade.id,
                    versionNumber: 1,
                    effectiveFrom: '2026-01-01',
                    band: {
                      ...stepGrade,
                      steps: ['2000000.00', '2500000.00'],
                      progressionMonths: 12,
                    },
                  },
                ]
              : [],
          ),
        ),
        getRepository: jest.fn((entity: unknown) => {
          if (entity === SalaryStructure) return structureRepo;
          if (entity === SalaryStructureLine) return lineRepo;
          if (entity === EmployeeCompensationVersion) return compensationRepo;
          if (entity === EmployeeMovementChange) return changeRepo;
          if (entity === Employee)
            return {
              findOneByOrFail: jest.fn().mockResolvedValue({
                id: current.employeeId,
                company_id: current.companyId,
                primary_position_id: null,
                grade_id: null,
              }),
            };
          if (entity === SalaryGrade)
            return {
              findBy: jest.fn().mockResolvedValue(stepGrade ? [stepGrade] : []),
            };
          if (entity === EmployeePosition)
            return { find: jest.fn().mockResolvedValue([]) };
          throw new Error('Unexpected repository requested');
        }),
      };
      return { manager, compensationRepo, changeRepo };
    };

    const currentCompensation = {
      id: 7,
      companyId: 10,
      employeeId: 2,
      salaryStructureCode: 'STD-MONTHLY',
      componentOverrides: {
        HOUSING: { amount: '400000.00', rate: null, excluded: false },
        TRANSPORT: { amount: null, rate: null, excluded: true },
      },
      status: 'ACTIVE',
    } as unknown as EmployeeCompensationVersion;

    const salaryMovement = {
      id: 1,
      companyId: 10,
      employeeId: 2,
      effectiveDate: '2026-10-01',
      approvedByCompanyUserId: 90,
      requestedByCompanyUserId: 91,
    } as EmployeeMovement;

    const savedCompensation = (compensationRepo: MockRepo) =>
      compensationRepo.save.mock.calls
        .map(([value]) => value as Partial<EmployeeCompensationVersion>)
        .find((value) => value.movementId === 1);

    it('keeps overrides for shared components when switching structures', async () => {
      const { manager, compensationRepo } = buildManager({
        ...currentCompensation,
      });

      await internals().applySalaryRevision(
        salaryMovement,
        buildEmployee(),
        {
          newValue: {
            amount: '2500000.00',
            currency: 'TZS',
            salary_structure_code: 'MGMT-MONTHLY',
            justification: 'Promotion',
          },
        },
        manager,
      );

      expect(savedCompensation(compensationRepo)).toMatchObject({
        salaryStructureCode: 'MGMT-MONTHLY',
        componentOverrides: {
          HOUSING: { amount: '400000.00', rate: null, excluded: false },
        },
      });
    });

    it('persists the step and its effective date when applying an approved salary revision', async () => {
      const grade = {
        id: 4,
        code: 'G04',
        currency: 'TZS',
        status: PayrollRecordStatusEnum.ACTIVE,
        minimumAmount: '1500000.00',
        midpointAmount: '2000000.00',
        maximumAmount: '2800000.00',
      } as SalaryGrade;
      const { manager, compensationRepo } = buildManager(
        currentCompensation,
        grade,
      );
      await internals().applySalaryRevision(
        salaryMovement,
        buildEmployee(),
        {
          newValue: {
            amount: '2500000.00',
            currency: 'TZS',
            salary_structure_code: 'STD-MONTHLY',
            salary_step_number: 2,
            justification: 'Approved movement to step 2',
          },
        },
        manager,
      );
      expect(savedCompensation(compensationRepo)).toMatchObject({
        baseSalary: '2500000.00',
        salaryStepNumber: 2,
        salaryStepGradeId: 4,
        salaryStepSince: salaryMovement.effectiveDate,
      });
    });

    it('uses overrides set on the revision, and null clears them', async () => {
      const { manager, compensationRepo } = buildManager({
        ...currentCompensation,
      });

      await internals().applySalaryRevision(
        salaryMovement,
        buildEmployee(),
        {
          newValue: {
            amount: '2500000.00',
            currency: 'TZS',
            component_overrides: null,
            justification: 'Reset allowances',
          },
        },
        manager,
      );

      expect(savedCompensation(compensationRepo)).toMatchObject({
        salaryStructureCode: 'STD-MONTHLY',
        componentOverrides: null,
      });
    });

    it('stores validated overrides on the movement change', async () => {
      const { manager, changeRepo } = buildManager({ ...currentCompensation });

      await internals().createMovementChanges(
        salaryMovement,
        {
          salary_revision: {
            base_salary: '2500000.00',
            currency: 'tzs',
            salary_structure_code: 'mgmt-monthly',
            component_overrides: [
              { component_code: 'car', amount: '300000.00' },
              { component_code: 'HOUSING', rate: '15' },
            ],
            justification: 'Promotion',
          },
        },
        { base_salary: '2000000.00', salary_currency: 'TZS' },
        manager,
      );

      const [[changes]] = changeRepo.save.mock.calls as Array<
        [Array<{ oldValue: unknown; newValue: unknown }>]
      >;
      expect(changes[0].newValue).toMatchObject({
        salary_structure_code: 'MGMT-MONTHLY',
        component_overrides: {
          CAR: { amount: '300000.00', rate: null, excluded: false },
          HOUSING: { amount: null, rate: '15', excluded: false },
        },
      });
      expect(changes[0].oldValue).toMatchObject({
        component_overrides: currentCompensation.componentOverrides,
      });
    });

    it('rejects overrides for components missing from the target structure', async () => {
      const { manager } = buildManager({ ...currentCompensation });

      await expect(
        internals().createMovementChanges(
          salaryMovement,
          {
            salary_revision: {
              base_salary: '2500000.00',
              currency: 'TZS',
              salary_structure_code: 'MGMT-MONTHLY',
              component_overrides: [
                { component_code: 'TRANSPORT', amount: '1.00' },
              ],
              justification: 'Promotion',
            },
          },
          {},
          manager,
        ),
      ).rejects.toThrow('TRANSPORT is not part of salary structure');
    });

    it('keeps overrides saved on the movement when an edit omits them', () => {
      const merge = (
        service as unknown as {
          mergeUpdateDto: (
            movement: unknown,
            dto: unknown,
          ) => {
            mergedDto: { salary_revision?: Record<string, unknown> };
            savedOverridesKept: boolean;
          };
        }
      ).mergeUpdateDto.bind(service);
      const savedMovement = {
        ...salaryMovement,
        movementType: EmployeeMovementTypeEnum.SALARY_REVISION,
        title: 'Raise',
        reason: 'Annual review',
        changes: [
          {
            field: EmployeeMovementFieldEnum.BASE_SALARY,
            newValue: {
              amount: '2500000.00',
              currency: 'TZS',
              component_overrides: {
                HOUSING: { amount: '500000.00', rate: null, excluded: false },
              },
              justification: 'Annual review',
            },
          },
        ],
      };

      const kept = merge(savedMovement, {
        salary_revision: {
          base_salary: '2600000.00',
          currency: 'TZS',
          component_overrides: undefined,
          justification: 'Fixed justification',
        },
      });
      expect(kept.savedOverridesKept).toBe(true);
      expect(kept.mergedDto.salary_revision).toMatchObject({
        base_salary: '2600000.00',
        component_overrides: [
          { component_code: 'HOUSING', amount: '500000.00' },
        ],
      });

      const replaced = merge(savedMovement, {
        salary_revision: {
          base_salary: '2600000.00',
          currency: 'TZS',
          component_overrides: [],
          justification: 'Clear overrides',
        },
      });
      expect(replaced.savedOverridesKept).toBe(false);
      expect(replaced.mergedDto.salary_revision?.component_overrides).toEqual(
        [],
      );
    });

    it('treats component_overrides: null as a clear instead of crashing', async () => {
      const { manager, changeRepo } = buildManager({ ...currentCompensation });

      await internals().createMovementChanges(
        salaryMovement,
        {
          salary_revision: {
            base_salary: '2500000.00',
            currency: 'TZS',
            component_overrides: null,
            justification: 'Reset allowances',
          },
        },
        {},
        manager,
      );

      const [[changes]] = changeRepo.save.mock.calls as Array<
        [Array<{ newValue: Record<string, unknown> }>]
      >;
      expect(changes[0].newValue).toHaveProperty('component_overrides', null);
    });

    it('rejects a structure with no active version on the effective date', async () => {
      const { manager } = buildManager({ ...currentCompensation });

      await expect(
        internals().createMovementChanges(
          salaryMovement,
          {
            salary_revision: {
              base_salary: '2500000.00',
              currency: 'TZS',
              salary_structure_code: 'UNKNOWN',
              justification: 'Promotion',
            },
          },
          {},
          manager,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('retryOperation — attempt tracking', () => {
    it('increments attemptCount and moves a retried operation through processing', async () => {
      const movement = {
        id: 1,
        companyId: 10,
        employeeId: 2,
        movementNo: 'MOV-2026-000002',
        status: EmployeeMovementStatusEnum.APPLIED,
        changes: [],
        employee: buildEmployee(),
      } as unknown as EmployeeMovement;

      movementRepository.findOne.mockResolvedValue(movement);

      const operation = {
        id: 60,
        companyId: 10,
        movementId: movement.id,
        operationType:
          EmployeeMovementOperationTypeEnum.REEVALUATE_PROBATION_REVIEWER,
        status: EmployeeMovementOperationStatusEnum.FAILED,
        attemptCount: 1,
        payload: {
          employee_id: movement.employeeId,
          new_manager_employee_id: null,
        },
      } as EmployeeMovementOperation;

      const operationRepo = createRepositoryMock();
      operationRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(operation),
        }),
      );
      operationRepo.save.mockImplementation((value: unknown) =>
        Promise.resolve(value),
      );

      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn((entity: unknown) => {
            if (entity === EmployeeMovementOperation) return operationRepo;
            throw new Error('Unexpected repository requested');
          }),
        }),
      );

      const result = await service.retryOperation(
        actor,
        movement.id,
        operation.id,
      );

      expect(operation.attemptCount).toBe(2);
      expect(operationRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ attemptCount: 2 }),
      );
      expect(result.status).toBe(EmployeeMovementOperationStatusEnum.COMPLETED);
    });

    it('rejects retrying an operation that is not FAILED', async () => {
      const movement = {
        id: 1,
        companyId: 10,
        employeeId: 2,
        movementNo: 'MOV-2026-000002',
        status: EmployeeMovementStatusEnum.APPLIED,
        changes: [],
        employee: buildEmployee(),
      } as unknown as EmployeeMovement;

      movementRepository.findOne.mockResolvedValue(movement);

      const operation = {
        id: 61,
        companyId: 10,
        movementId: movement.id,
        operationType:
          EmployeeMovementOperationTypeEnum.REEVALUATE_PROBATION_REVIEWER,
        status: EmployeeMovementOperationStatusEnum.COMPLETED,
        attemptCount: 1,
        payload: {
          employee_id: movement.employeeId,
          new_manager_employee_id: null,
        },
      } as EmployeeMovementOperation;

      const operationRepo = createRepositoryMock();
      operationRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(operation),
        }),
      );

      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn((entity: unknown) => {
            if (entity === EmployeeMovementOperation) return operationRepo;
            throw new Error('Unexpected repository requested');
          }),
        }),
      );

      await expect(
        service.retryOperation(actor, movement.id, operation.id),
      ).rejects.toThrow(ConflictException);
      expect(operationRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('reject / returnForCorrection flows', () => {
    const buildMovement = (
      overrides: Partial<EmployeeMovement> = {},
    ): EmployeeMovement =>
      ({
        id: 1,
        companyId: 10,
        employeeId: 2,
        status: EmployeeMovementStatusEnum.PENDING_APPROVAL,
        requestedByCompanyUserId: 999,
        movementType: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
        effectiveDate: '2026-09-01',
        changes: [],
        employee: buildEmployee({ company_user_id: 20 }),
        metadata: null,
        ...overrides,
      }) as EmployeeMovement;

    const mockLockOnMovementRepo = (movement: EmployeeMovement) => {
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      dataSource.transaction.mockImplementation(async (cb) =>
        cb({ getRepository: jest.fn(() => movementRepo) }),
      );
      return movementRepo;
    };

    it('rejects a PENDING_APPROVAL movement, sets REJECTED, and emits the rejected event', async () => {
      const movement = buildMovement();
      const employeeRepo = createRepositoryMock();
      employeeRepo.findOne.mockResolvedValue({
        id: movement.employeeId,
        company_user: {
          user: {
            first_name: 'Jane',
            last_name: 'Doe',
            email: 'jane@example.com',
          },
        },
      });
      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(movement),
        }),
      );
      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn((entity: unknown) => {
            if (entity === Employee) return employeeRepo;
            return movementRepo;
          }),
        }),
      );

      const result = await service.reject(actor, 1, 'Not aligned with policy');

      expect(result.status).toBe(EmployeeMovementStatusEnum.REJECTED);
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({}),
      );
    });

    it('blocks reject when the actor is the requester', async () => {
      const movement = buildMovement({ requestedByCompanyUserId: 90 });
      mockLockOnMovementRepo(movement);

      await expect(service.reject(actor, 1, 'comment')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('blocks reject when the actor is the employee themself', async () => {
      const movement = buildMovement({
        employee: buildEmployee({ company_user_id: actor.companyMembershipId }),
      });
      mockLockOnMovementRepo(movement);

      await expect(service.reject(actor, 1, 'comment')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('rejects reject() for a movement that is not PENDING_APPROVAL', async () => {
      const movement = buildMovement({
        status: EmployeeMovementStatusEnum.APPROVED,
      });
      mockLockOnMovementRepo(movement);

      await expect(service.reject(actor, 1, 'comment')).rejects.toThrow(
        ConflictException,
      );
    });

    it('returns a PENDING_APPROVAL movement for correction', async () => {
      const movement = buildMovement();
      mockLockOnMovementRepo(movement);

      const result = await service.returnForCorrection(
        actor,
        1,
        'Fix the reason',
      );

      expect(result.status).toBe(
        EmployeeMovementStatusEnum.RETURNED_FOR_CORRECTION,
      );
    });

    it('rejects returnForCorrection() for a movement that is not PENDING_APPROVAL', async () => {
      const movement = buildMovement({
        status: EmployeeMovementStatusEnum.DRAFT,
      });
      mockLockOnMovementRepo(movement);

      await expect(
        service.returnForCorrection(actor, 1, 'comment'),
      ).rejects.toThrow(ConflictException);
    });

    it('allows a RETURNED_FOR_CORRECTION movement to be re-submitted', async () => {
      const movement = buildMovement({
        status: EmployeeMovementStatusEnum.RETURNED_FOR_CORRECTION,
        employee: buildEmployee({ company_user_id: 20, reports_to: null }),
      });
      const movementRepo = mockLockOnMovementRepo(movement);
      movementRepo.save = jest.fn((value: unknown) => Promise.resolve(value));

      const result = await service.submit(actor, 1);

      expect(result.status).toBe(EmployeeMovementStatusEnum.PENDING_APPROVAL);
    });

    it('allows a RETURNED_FOR_CORRECTION movement to be edited via update()', async () => {
      const movement = buildMovement({
        status: EmployeeMovementStatusEnum.RETURNED_FOR_CORRECTION,
        movementType: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
        changes: [
          {
            field: EmployeeMovementFieldEnum.BRANCH,
            newReferenceId: 5,
          } as never,
        ],
      });
      const employee = buildEmployee();

      const movementRepo = createRepositoryMock();
      movementRepo.createQueryBuilder
        .mockReturnValueOnce(
          createQueryBuilderMock({
            getOne: jest.fn().mockResolvedValue(movement),
          }),
        )
        .mockReturnValueOnce(
          createQueryBuilderMock({ getOne: jest.fn().mockResolvedValue(null) }),
        );
      movementRepo.save = jest.fn((value: unknown) => Promise.resolve(value));
      movementRepo.findOneOrFail.mockResolvedValue(movement);

      const employeeRepo = createRepositoryMock();
      employeeRepo.createQueryBuilder.mockReturnValue(
        createQueryBuilderMock({
          getOne: jest.fn().mockResolvedValue(employee),
        }),
      );

      const branchRepo = createRepositoryMock();
      branchRepo.findOne.mockResolvedValue({ id: 5, company_id: 10 });

      const positionRepo = createRepositoryMock();
      positionRepo.findOne.mockResolvedValue({
        id: 1,
        company_id: 10,
        is_active: true,
        headcount: 10,
      });

      const employeePositionRepo = createRepositoryMock();
      employeePositionRepo.count.mockResolvedValue(0);

      const changeRepo = createRepositoryMock();
      changeRepo.delete = jest.fn().mockResolvedValue({ affected: 1 });

      const compensationRepo = createRepositoryMock();
      compensationRepo.findOne.mockResolvedValue(null);

      dataSource.transaction.mockImplementation(async (cb) =>
        cb({
          getRepository: jest.fn((entity: unknown) => {
            if (entity === EmployeeMovement) return movementRepo;
            if (entity === DepartmentPosition)
              return {
                findOneBy: jest.fn().mockResolvedValue({ headcount: 2 }),
              };
            if (entity === Employee)
              return {
                ...employeeRepo,
                countBy: jest.fn().mockResolvedValue(0),
              };
            if (entity === Branch) return branchRepo;
            if (entity === Position) return positionRepo;
            if (entity === EmployeePosition) return employeePositionRepo;
            if (entity === EmployeeMovementChange) return changeRepo;
            if (entity === EmployeeCompensationVersion) return compensationRepo;
            throw new Error(`Unexpected repository requested`);
          }),
        }),
      );

      await service.update(actor, 1, {
        employee_id: 2,
        movement_type: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
        title: 'Updated transfer',
        reason: 'Updated reason',
        effective_date: '2099-09-05',
        employee_acknowledgement_required: true,
        new_branch_id: 5,
      });

      expect(movementRepo.save).toHaveBeenCalled();
      expect(movement.employeeAcknowledgementRequired).toBe(true);
      expect(changeRepo.delete).toHaveBeenCalledWith({ movementId: 1 });
    });
  });

  describe('generateLetter', () => {
    const buildMovement = (
      overrides: Partial<EmployeeMovement> = {},
    ): EmployeeMovement =>
      ({
        id: 1,
        companyId: 10,
        employeeId: 2,
        status: EmployeeMovementStatusEnum.APPROVED,
        movementType: EmployeeMovementTypeEnum.BRANCH_TRANSFER,
        employee: buildEmployee(),
        ...overrides,
      }) as EmployeeMovement;

    it('delegates to the letter service for an eligible movement', async () => {
      const movement = buildMovement();
      movementRepository.findOne.mockResolvedValue(movement);

      const result = await service.generateLetter(
        actor,
        1,
        'TRANSFER' as never,
      );

      expect(hrAccessService.assertCanAccessEmployee).toHaveBeenCalledWith(
        actor,
        movement.employee,
      );
      expect(letterService.generateAndStore).toHaveBeenCalledWith(
        10,
        1,
        'TRANSFER',
      );
      expect(result).toEqual({ id: 501 });
    });

    it('rejects generating a letter for a movement that is not approved/scheduled/applied', async () => {
      const movement = buildMovement({
        status: EmployeeMovementStatusEnum.DRAFT,
      });
      movementRepository.findOne.mockResolvedValue(movement);

      await expect(
        service.generateLetter(actor, 1, 'TRANSFER' as never),
      ).rejects.toThrow(ConflictException);

      expect(letterService.generateAndStore).not.toHaveBeenCalled();
    });
  });
});
