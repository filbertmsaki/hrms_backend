import { Repository } from 'typeorm';
import { AttendanceBusinessTripsService } from './attendance-business-trips.service';
import { OfficialDutyAssignment } from '../../official-duty/entities/official-duty-assignment.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { AttendanceRecalculationJob } from './entities/attendance-recalculation-job.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import { AttendanceBusinessTripStatusEnum } from './enums/attendance-business-trip-status.enum';
import { AttendanceProcessingJobStatusEnum } from './enums/attendance-processing-job-status.enum';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { SortDirection } from '../../../../common/dto/pagination.dto';

type MockRepo = Record<string, jest.Mock>;

const createRepositoryMock = (): MockRepo => ({
  findOne: jest.fn(),
  save: jest.fn((value: unknown) => Promise.resolve(value)),
  create: jest.fn((value: unknown) => value),
  remove: jest.fn((value: unknown) => Promise.resolve(value)),
  createQueryBuilder: jest.fn(),
});

const createQueryBuilderMock = () => ({
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  skip: jest.fn().mockReturnThis(),
  take: jest.fn().mockReturnThis(),
  getOne: jest.fn(),
  getManyAndCount: jest.fn(),
});

describe('AttendanceBusinessTripsService', () => {
  let service: AttendanceBusinessTripsService;
  let businessTripRepository: MockRepo;
  let employeeRepository: MockRepo;
  let recalculationJobRepository: MockRepo;
  let hrAccessService: {
    assertCanAccessEmployee: jest.Mock;
    getAccessibleEmployeeIds: jest.Mock;
  };
  let actor: AuthenticatedUser;

  beforeEach(() => {
    businessTripRepository = createRepositoryMock();
    employeeRepository = createRepositoryMock();
    recalculationJobRepository = createRepositoryMock();
    const manager = {
      getRepository: jest.fn((entity) =>
        entity === AttendanceRecalculationJob
          ? recalculationJobRepository
          : businessTripRepository,
      ),
    };
    Object.assign(businessTripRepository, {
      manager: {
        transaction: jest.fn(async (run) => run(manager)),
      },
    });
    hrAccessService = {
      assertCanAccessEmployee: jest.fn(),
      getAccessibleEmployeeIds: jest.fn().mockResolvedValue(null),
    };
    actor = {
      id: 1,
      email: 'manager@example.com',
      scope: 'company',
      userType: 'COMPANY_USER',
      companyId: 10,
      companyMembershipId: 42,
      roles: [],
      permissions: [],
    };

    service = new AttendanceBusinessTripsService(
      businessTripRepository as unknown as Repository<OfficialDutyAssignment>,
      employeeRepository as unknown as Repository<Employee>,
      hrAccessService as unknown as HrAccessService,
    );
  });

  it('creates a submitted business trip for an active employee', async () => {
    const overlapBuilder = createQueryBuilderMock();
    overlapBuilder.getOne.mockResolvedValue(null);
    businessTripRepository.createQueryBuilder.mockReturnValue(overlapBuilder);
    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      company_user: { company_id: 10 },
      primary_department: null,
      primary_position: null,
      employment_status: EmploymentStatusEnum.ACTIVE,
      exit_date: null,
    });

    const result = await service.create(
      10,
      {
        employee_id: 501,
        start_date: '2026-06-15',
        end_date: '2026-06-17',
        reason: 'Client visit',
        submit: true,
      },
      actor,
    );

    expect(result.status).toBe(AttendanceBusinessTripStatusEnum.SUBMITTED);
    expect(businessTripRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: 501,
        activityType: 'BUSINESS_TRIP',
        startDate: '2026-06-15',
        endDate: '2026-06-17',
        status: AttendanceBusinessTripStatusEnum.SUBMITTED,
      }),
    );
  });

  it('queues attendance recalculation when a submitted trip is approved', async () => {
    businessTripRepository.findOne.mockResolvedValue({
      id: 7,
      companyId: 10,
      employeeId: 501,
      startDate: '2026-06-15',
      endDate: '2026-06-17',
      reason: 'Client visit',
      activityType: 'BUSINESS_TRIP',
      status: AttendanceBusinessTripStatusEnum.SUBMITTED,
      approvedByCompanyUserId: null,
      metadata: null,
    });
    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      company_user: { company_id: 10 },
      primary_department: null,
      primary_position: null,
      employment_status: EmploymentStatusEnum.ACTIVE,
      exit_date: null,
    });

    const result = await service.approve(
      10,
      7,
      { note: 'Approved by HR' },
      actor,
    );

    expect(result.status).toBe(AttendanceBusinessTripStatusEnum.APPROVED);
    expect(recalculationJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 10,
        employeeId: 501,
        dateFrom: '2026-06-15',
        dateTo: '2026-06-17',
        reason: 'Business trip approved',
        metadata: expect.objectContaining({ official_duty_assignment_id: 7 }),
        status: AttendanceProcessingJobStatusEnum.PENDING,
      }),
    );
  });

  it('queues attendance recalculation when an approved trip is cancelled', async () => {
    businessTripRepository.findOne.mockResolvedValue({
      id: 8,
      companyId: 10,
      employeeId: 501,
      startDate: '2026-06-20',
      endDate: '2026-06-20',
      reason: 'Site meeting',
      activityType: 'BUSINESS_TRIP',
      status: AttendanceBusinessTripStatusEnum.APPROVED,
      approvedByCompanyUserId: 42,
      metadata: null,
    });
    employeeRepository.findOne.mockResolvedValue({
      id: 501,
      company_user: { company_id: 10 },
      primary_department: null,
      primary_position: null,
      employment_status: EmploymentStatusEnum.ACTIVE,
      exit_date: null,
    });

    const result = await service.cancel(10, 8, { reason: 'Postponed' }, actor);

    expect(result.status).toBe(AttendanceBusinessTripStatusEnum.CANCELLED);
    expect(result.approved_by_company_user_id).toBe(42);
    expect(recalculationJobRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId: 10,
        employeeId: 501,
        dateFrom: '2026-06-20',
        dateTo: '2026-06-20',
        reason: 'Business trip cancelled',
      }),
    );
  });

  it('maps created_at to createdAt when listing business trips', async () => {
    const qb = createQueryBuilderMock();
    qb.getManyAndCount.mockResolvedValue([[], 0]);
    businessTripRepository.createQueryBuilder.mockReturnValue(qb);

    await service.findAll(
      10,
      {
        page: 1,
        limit: 20,
        sortBy: 'created_at',
        sortOrder: SortDirection.DESC,
      },
      actor,
    );

    expect(qb.orderBy).toHaveBeenCalledWith('trip.createdAt', 'DESC');
    expect(qb.getManyAndCount).toHaveBeenCalled();
  });
});
