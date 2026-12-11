import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import {
  EntityManager,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import { SortDirection } from '../../../../common/dto/pagination.dto';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { Employee } from '../../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import { buildPaginationMeta } from '../../shared/hr.utils';
import { AttendanceRecalculationJob } from './entities/attendance-recalculation-job.entity';
import {
  BUSINESS_TRIP_ACTIVITY_TYPE,
  OfficialDutyAssignment,
  OfficialDutyType,
} from '../../official-duty/entities/official-duty-assignment.entity';
import { LeaveRequest } from '../../leave/entities/leave-request.entity';
import { LeaveStatusEnum } from '../../leave/enums/leave-status.enum';
import { FieldVisitPlan } from '../../work-activities/entities/field-visit.entities';
import { FieldVisitService } from '../../work-activities/services/field-visit.service';
import { AttendanceProcessingJobStatusEnum } from './enums/attendance-processing-job-status.enum';
import { AttendanceBusinessTripStatusEnum } from './enums/attendance-business-trip-status.enum';
import { CreateAttendanceBusinessTripDto } from './dtos/create-attendance-business-trip.dto';
import { UpdateAttendanceBusinessTripDto } from './dtos/update-attendance-business-trip.dto';
import { QueryAttendanceBusinessTripsDto } from './dtos/query-attendance-business-trips.dto';
import { ReviewAttendanceBusinessTripDto } from './dtos/review-attendance-business-trip.dto';
import { CancelAttendanceBusinessTripDto } from './dtos/cancel-attendance-business-trip.dto';

@Injectable()
export class AttendanceBusinessTripsService {
  constructor(
    @InjectRepository(OfficialDutyAssignment)
    private readonly businessTripRepository: Repository<OfficialDutyAssignment>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    private readonly hrAccessService: HrAccessService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  private map(item: OfficialDutyAssignment) {
    return {
      id: item.id,
      company_id: item.companyId,
      employee_id: item.employeeId,
      activity_type: item.activityType,
      location: item.location,
      organizer: item.organizer,
      field_start_at: item.fieldStartAt,
      field_end_at: item.fieldEndAt,
      field_plan_id: item.fieldPlan?.id ?? null,
      field_plan_status: item.fieldPlan?.status ?? null,
      field_managed: item.fieldManaged ?? false,
      start_date: item.startDate,
      end_date: item.endDate,
      reason: item.reason,
      status: item.status,
      approved_by_company_user_id: item.approvedByCompanyUserId,
      metadata: item.metadata,
      created_at: item.createdAt,
      updated_at: item.updatedAt,
    };
  }

  private applyDetails(
    activity: OfficialDutyAssignment,
    dto: Partial<CreateAttendanceBusinessTripDto>,
  ) {
    if (dto.location !== undefined)
      activity.location = dto.location?.trim() || null;
    if (dto.organizer !== undefined)
      activity.organizer = dto.organizer?.trim() || null;
    if (dto.field_start_at !== undefined) {
      activity.fieldStartAt = dto.field_start_at
        ? new Date(dto.field_start_at)
        : null;
    }
    if (dto.field_end_at !== undefined) {
      activity.fieldEndAt = dto.field_end_at
        ? new Date(dto.field_end_at)
        : null;
    }
  }

  private assertActivityDetails(activity: OfficialDutyAssignment) {
    if (!activity.location || !activity.reason) {
      throw new BadRequestException('Location and purpose are required.');
    }
    if (
      (activity.activityType === OfficialDutyType.TRAINING ||
        activity.activityType === OfficialDutyType.CONFERENCE) &&
      !activity.organizer
    ) {
      throw new BadRequestException(
        'Enter the training provider or conference organizer.',
      );
    }
    if (activity.activityType === OfficialDutyType.FIELD_VISIT) {
      const day = Date.parse(activity.startDate + 'T00:00:00Z');
      const earliest = day - 14 * 60 * 60 * 1000;
      const latest = day + 36 * 60 * 60 * 1000;
      if (
        !activity.organizer ||
        activity.startDate !== activity.endDate ||
        !activity.fieldStartAt ||
        !activity.fieldEndAt ||
        !Number.isFinite(activity.fieldStartAt.getTime()) ||
        !Number.isFinite(activity.fieldEndAt.getTime()) ||
        activity.fieldStartAt.getTime() < earliest ||
        activity.fieldEndAt.getTime() > latest ||
        activity.fieldStartAt >= activity.fieldEndAt ||
        activity.fieldEndAt.getTime() - activity.fieldStartAt.getTime() >
          24 * 60 * 60 * 1000
      ) {
        throw new BadRequestException(
          'Field visits require a client or contact and start and end times on one day.',
        );
      }
    } else if (activity.fieldStartAt || activity.fieldEndAt) {
      throw new BadRequestException(
        'Only Field Visit requests accept visit times.',
      );
    }
  }

  private get fieldVisits() {
    return this.moduleRef!.get(FieldVisitService, { strict: false });
  }

  private async assertNoApprovedLeave(
    activity: OfficialDutyAssignment,
    manager: EntityManager,
  ) {
    const leave = await manager.getRepository(LeaveRequest).existsBy({
      company_id: activity.companyId,
      employee_id: activity.employeeId,
      status: LeaveStatusEnum.APPROVED,
      start_date: LessThanOrEqual(activity.endDate),
      end_date: MoreThanOrEqual(activity.startDate),
    });
    if (leave)
      throw new ConflictException('The activity overlaps approved leave.');
  }

  private assertManagedHere(activity: OfficialDutyAssignment) {
    if (activity.metadata?.training_participant_id) {
      throw new ConflictException(
        'Correct verified training attendance from Training and Development.',
      );
    }
    if (activity.fieldManaged) {
      throw new ConflictException(
        'Manage this existing visit plan from Field Visits.',
      );
    }
  }

  private assertUnmanagedMetadata(
    metadata: Record<string, unknown> | null | undefined,
  ) {
    if (
      metadata &&
      ('training_participant_id' in metadata || 'training_partial' in metadata)
    ) {
      throw new BadRequestException(
        'Training attendance metadata is maintained by Training and Development.',
      );
    }
  }

  private async findEmployeeOrFail(
    companyId: number,
    employeeId: number,
  ): Promise<Employee> {
    const employee = await this.employeeRepository.findOne({
      where: { id: employeeId },
      relations: {
        company_user: true,
        primary_department: true,
        primary_position: true,
      },
    });

    if (
      !employee ||
      (employee.company_id ?? employee.company_user?.company_id) !== companyId
    ) {
      throw new NotFoundException('Employee not found');
    }

    return employee;
  }

  private assertDateOrder(startDate: string, endDate: string): void {
    if (new Date(startDate) > new Date(endDate)) {
      throw new BadRequestException('end_date cannot be before start_date');
    }
  }

  private assertEmployeeEligible(
    employee: Employee,
    startDate: string,
    endDate: string,
  ): void {
    if (employee.employment_status !== EmploymentStatusEnum.ACTIVE) {
      throw new BadRequestException(
        'Only active employees can be assigned business trips.',
      );
    }

    if (
      employee.exit_date &&
      (startDate > employee.exit_date || endDate > employee.exit_date)
    ) {
      throw new BadRequestException(
        'Business trip dates cannot be after the employee exit date.',
      );
    }
  }

  private async ensureNoOverlap(
    activity: OfficialDutyAssignment,
    manager?: EntityManager,
  ): Promise<void> {
    const {
      companyId,
      employeeId,
      startDate,
      endDate,
      activityType,
      fieldStartAt,
      fieldEndAt,
    } = activity;
    const qb = (
      manager?.getRepository(OfficialDutyAssignment) ??
      this.businessTripRepository
    )
      .createQueryBuilder('trip')
      .where('trip.company_id = :companyId', { companyId })
      .andWhere('trip.employee_id = :employeeId', { employeeId })
      .andWhere('trip.status IN (:...statuses)', {
        statuses: [
          AttendanceBusinessTripStatusEnum.SUBMITTED,
          AttendanceBusinessTripStatusEnum.APPROVED,
        ],
      })
      .andWhere('trip.start_date <= :endDate', { endDate })
      .andWhere('trip.end_date >= :startDate', { startDate });
    if (activityType === OfficialDutyType.FIELD_VISIT) {
      qb.andWhere('trip.activity_type != :businessTrip', {
        businessTrip: OfficialDutyType.BUSINESS_TRIP,
      });
      qb.andWhere(
        '(trip.activity_type != :fieldVisit OR trip.field_start_at IS NULL OR trip.field_end_at IS NULL OR (trip.field_start_at < :fieldEndAt AND trip.field_end_at > :fieldStartAt))',
        { fieldVisit: OfficialDutyType.FIELD_VISIT, fieldStartAt, fieldEndAt },
      );
    } else if (activityType === BUSINESS_TRIP_ACTIVITY_TYPE) {
      qb.andWhere('trip.activity_type != :fieldVisit', {
        fieldVisit: OfficialDutyType.FIELD_VISIT,
      });
    }

    if (activity.id) qb.andWhere('trip.id != :id', { id: activity.id });

    const overlap = await qb.getOne();
    if (overlap) {
      throw new ConflictException(
        `Activity overlaps with request ${overlap.id}`,
      );
    }
  }

  private async queueAttendanceRecalculation(
    activity: OfficialDutyAssignment,
    reason: string,
    actor: AuthenticatedUser,
    manager: EntityManager,
  ): Promise<void> {
    const jobs = manager.getRepository(AttendanceRecalculationJob);
    await jobs.save(
      jobs.create({
        companyId: activity.companyId,
        employeeId: activity.employeeId,
        dateFrom: activity.startDate,
        dateTo: activity.endDate,
        reason,
        status: AttendanceProcessingJobStatusEnum.PENDING,
        attempts: 0,
        requestedByCompanyUserId: actor.companyMembershipId ?? null,
        metadata: {
          source:
            activity.activityType === BUSINESS_TRIP_ACTIVITY_TYPE
              ? 'business_trip'
              : 'official_duty',
          official_duty_assignment_id: activity.id,
        },
      }),
    );
  }

  async create(
    companyId: number,
    dto: CreateAttendanceBusinessTripDto,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    this.assertUnmanagedMetadata(dto.metadata);
    if (
      !unified &&
      dto.activity_type &&
      dto.activity_type !== BUSINESS_TRIP_ACTIVITY_TYPE
    ) {
      throw new BadRequestException(
        'Use Activity Requests to create other official duty types.',
      );
    }
    const activityType = unified
      ? (dto.activity_type ?? OfficialDutyType.BUSINESS_TRIP)
      : BUSINESS_TRIP_ACTIVITY_TYPE;
    this.assertDateOrder(dto.start_date, dto.end_date);
    const employee = await this.findEmployeeOrFail(companyId, dto.employee_id);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    this.assertEmployeeEligible(employee, dto.start_date, dto.end_date);
    const status =
      (dto.submit ?? true)
        ? AttendanceBusinessTripStatusEnum.SUBMITTED
        : AttendanceBusinessTripStatusEnum.DRAFT;

    const activity = this.businessTripRepository.create({
      companyId,
      employeeId: dto.employee_id,
      activityType,
      startDate: dto.start_date,
      endDate: dto.end_date,
      reason: dto.reason?.trim() || null,
      status,
      approvedByCompanyUserId: null,
      metadata: unified ? null : (dto.metadata ?? null),
    });
    if (unified) {
      this.applyDetails(activity, dto);
      this.assertActivityDetails(activity);
    }
    await this.ensureNoOverlap(activity);
    return this.map(await this.businessTripRepository.save(activity));
  }

  async findAll(
    companyId: number,
    query: QueryAttendanceBusinessTripsDto,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'created_at',
      sortOrder = SortDirection.DESC,
      employee_id,
      status,
      from_date,
      to_date,
    } = query;

    const qb = this.businessTripRepository
      .createQueryBuilder('trip')
      .where('trip.company_id = :companyId', { companyId });
    const activityType = unified
      ? query.activity_type
      : BUSINESS_TRIP_ACTIVITY_TYPE;
    if (activityType)
      qb.andWhere('trip.activity_type = :activityType', { activityType });
    if (unified) {
      qb.leftJoinAndMapOne(
        'trip.fieldPlan',
        FieldVisitPlan,
        'fieldPlan',
        'fieldPlan.officialDutyAssignmentId = trip.id AND fieldPlan.companyId = trip.companyId AND fieldPlan.employeeId = trip.employeeId',
      );
    }

    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds !== null) {
      if (!employeeIds.length)
        return { data: [], meta: buildPaginationMeta(0, 0, limit, page) };
      qb.andWhere('trip.employee_id IN (:...employeeIds)', { employeeIds });
    }

    if (employee_id)
      qb.andWhere('trip.employee_id = :employeeId', {
        employeeId: employee_id,
      });
    if (status) qb.andWhere('trip.status = :status', { status });
    if (from_date)
      qb.andWhere('trip.start_date >= :fromDate', { fromDate: from_date });
    if (to_date) qb.andWhere('trip.end_date <= :toDate', { toDate: to_date });

    const sortFieldMap: Record<string, string> = {
      created_at: 'createdAt',
      updated_at: 'updatedAt',
      start_date: 'startDate',
      end_date: 'endDate',
    };
    const safeSortBy = sortFieldMap[sortBy] ?? sortFieldMap.created_at;
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    const [items, total] = await qb
      .orderBy(`trip.${safeSortBy}`, direction)
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: items.map((item) => this.map(item)),
      meta: buildPaginationMeta(total, items.length, limit, page),
    };
  }

  private async findOneOrFail(
    companyId: number,
    id: number,
    manager?: EntityManager,
    unified = false,
  ): Promise<OfficialDutyAssignment> {
    const repository =
      manager?.getRepository(OfficialDutyAssignment) ??
      this.businessTripRepository;
    const trip = await repository.findOne({
      ...(manager ? { lock: { mode: 'pessimistic_write' } } : {}),
      where: {
        id,
        companyId,
        ...(unified ? {} : { activityType: BUSINESS_TRIP_ACTIVITY_TYPE }),
      },
    });

    if (!trip) {
      throw new NotFoundException('Attendance business trip not found');
    }

    return trip;
  }

  async findOne(
    companyId: number,
    id: number,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    const trip = await this.findOneOrFail(companyId, id, undefined, unified);
    const employee = await this.findEmployeeOrFail(companyId, trip.employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    if (unified && trip.activityType === OfficialDutyType.FIELD_VISIT) {
      trip.fieldPlan =
        (await this.businessTripRepository.manager
          .getRepository(FieldVisitPlan)
          .findOneBy({
            companyId,
            employeeId: trip.employeeId,
            officialDutyAssignmentId: trip.id,
          })) ?? undefined;
    }
    return this.map(trip);
  }

  async update(
    companyId: number,
    id: number,
    dto: UpdateAttendanceBusinessTripDto,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    this.assertUnmanagedMetadata(dto.metadata);
    return this.businessTripRepository.manager.transaction(async (manager) => {
      const trip = await this.findOneOrFail(companyId, id, manager, unified);
      this.assertManagedHere(trip);
      if (dto.employee_id != null && dto.employee_id !== trip.employeeId) {
        const original = await this.findEmployeeOrFail(
          companyId,
          trip.employeeId,
        );
        await this.hrAccessService.assertCanAccessEmployee(actor, original);
      }
      const employee = await this.findEmployeeOrFail(
        companyId,
        dto.employee_id ?? trip.employeeId,
      );
      await this.hrAccessService.assertCanAccessEmployee(actor, employee);

      if (
        ![
          AttendanceBusinessTripStatusEnum.DRAFT,
          AttendanceBusinessTripStatusEnum.SUBMITTED,
          AttendanceBusinessTripStatusEnum.REJECTED,
        ].includes(trip.status as AttendanceBusinessTripStatusEnum)
      ) {
        throw new BadRequestException(
          'Only draft, submitted, or rejected business trips can be updated.',
        );
      }

      const nextStartDate = dto.start_date ?? trip.startDate;
      const nextEndDate = dto.end_date ?? trip.endDate;
      this.assertDateOrder(nextStartDate, nextEndDate);
      this.assertEmployeeEligible(employee, nextStartDate, nextEndDate);
      if (
        unified &&
        dto.activity_type &&
        dto.activity_type !== trip.activityType
      ) {
        throw new BadRequestException(
          'The activity type cannot be changed. Create a new request for a different type.',
        );
      }
      trip.employeeId = dto.employee_id ?? trip.employeeId;
      trip.startDate = nextStartDate;
      trip.endDate = nextEndDate;
      if (dto.reason !== undefined) {
        trip.reason = dto.reason?.trim() || null;
      }
      if (unified) {
        this.applyDetails(trip, dto);
        this.assertActivityDetails(trip);
      } else if (dto.metadata !== undefined) {
        trip.metadata = dto.metadata ?? null;
      }
      await this.ensureNoOverlap(trip, manager);

      return this.map(
        await manager.getRepository(OfficialDutyAssignment).save(trip),
      );
    });
  }

  async submit(
    companyId: number,
    id: number,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    return this.businessTripRepository.manager.transaction(async (manager) => {
      const trip = await this.findOneOrFail(companyId, id, manager, unified);
      this.assertManagedHere(trip);
      const employee = await this.findEmployeeOrFail(
        companyId,
        trip.employeeId,
      );
      await this.hrAccessService.assertCanAccessEmployee(actor, employee);

      const status = trip.status as AttendanceBusinessTripStatusEnum;
      if (
        status !== AttendanceBusinessTripStatusEnum.DRAFT &&
        !(unified && status === AttendanceBusinessTripStatusEnum.REJECTED)
      ) {
        throw new BadRequestException(
          'Only draft or returned activity requests can be submitted.',
        );
      }

      await this.ensureNoOverlap(trip, manager);
      if (unified && trip.activityType !== BUSINESS_TRIP_ACTIVITY_TYPE) {
        this.assertActivityDetails(trip);
      }
      trip.status = AttendanceBusinessTripStatusEnum.SUBMITTED;
      return this.map(
        await manager.getRepository(OfficialDutyAssignment).save(trip),
      );
    });
  }

  async approve(
    companyId: number,
    id: number,
    dto: ReviewAttendanceBusinessTripDto,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    return this.businessTripRepository.manager.transaction(async (manager) => {
      const trip = await this.findOneOrFail(companyId, id, manager, unified);
      this.assertManagedHere(trip);
      const employee = await this.findEmployeeOrFail(
        companyId,
        trip.employeeId,
      );
      await this.hrAccessService.assertCanAccessEmployee(actor, employee);

      if (
        (trip.status as AttendanceBusinessTripStatusEnum) !==
        AttendanceBusinessTripStatusEnum.SUBMITTED
      ) {
        throw new BadRequestException(
          'Only submitted business trips can be approved.',
        );
      }

      if (unified) {
        await this.assertNoApprovedLeave(trip, manager);
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1), $2)', [
          'official-duty:' + companyId,
          trip.employeeId,
        ]);
        await this.ensureNoOverlap(trip, manager);
      }
      trip.status = AttendanceBusinessTripStatusEnum.APPROVED;
      trip.approvedByCompanyUserId = actor.companyMembershipId ?? null;
      trip.metadata = {
        ...(trip.metadata ?? {}),
        approval_note: dto.note ?? null,
        approved_at: new Date().toISOString(),
      };
      const saved = await manager
        .getRepository(OfficialDutyAssignment)
        .save(trip);
      if (saved.activityType === OfficialDutyType.FIELD_VISIT) {
        this.assertActivityDetails(saved);
        saved.fieldPlan = await this.fieldVisits.provisionOfficialDutyPlan(
          actor,
          saved,
          manager,
        );
      } else {
        await this.queueAttendanceRecalculation(
          saved,
          trip.activityType === BUSINESS_TRIP_ACTIVITY_TYPE
            ? 'Business trip approved'
            : 'Official duty approved',
          actor,
          manager,
        );
      }

      return this.map(saved);
    });
  }

  async reject(
    companyId: number,
    id: number,
    dto: ReviewAttendanceBusinessTripDto,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    return this.businessTripRepository.manager.transaction(async (manager) => {
      const trip = await this.findOneOrFail(companyId, id, manager, unified);
      this.assertManagedHere(trip);
      const employee = await this.findEmployeeOrFail(
        companyId,
        trip.employeeId,
      );
      await this.hrAccessService.assertCanAccessEmployee(actor, employee);

      if (
        (trip.status as AttendanceBusinessTripStatusEnum) !==
        AttendanceBusinessTripStatusEnum.SUBMITTED
      ) {
        throw new BadRequestException(
          'Only submitted business trips can be rejected.',
        );
      }

      trip.status = AttendanceBusinessTripStatusEnum.REJECTED;
      trip.approvedByCompanyUserId = null;
      trip.metadata = {
        ...(trip.metadata ?? {}),
        rejection_note: dto.note ?? null,
        rejected_at: new Date().toISOString(),
      };

      return this.map(
        await manager.getRepository(OfficialDutyAssignment).save(trip),
      );
    });
  }

  async cancel(
    companyId: number,
    id: number,
    dto: CancelAttendanceBusinessTripDto,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    return this.businessTripRepository.manager.transaction(async (manager) => {
      const trip = await this.findOneOrFail(companyId, id, manager, unified);
      this.assertManagedHere(trip);
      const employee = await this.findEmployeeOrFail(
        companyId,
        trip.employeeId,
      );
      await this.hrAccessService.assertCanAccessEmployee(actor, employee);

      if (
        ![
          AttendanceBusinessTripStatusEnum.DRAFT,
          AttendanceBusinessTripStatusEnum.SUBMITTED,
          AttendanceBusinessTripStatusEnum.APPROVED,
          AttendanceBusinessTripStatusEnum.REJECTED,
        ].includes(trip.status as AttendanceBusinessTripStatusEnum)
      ) {
        throw new BadRequestException('Business trip is already closed.');
      }

      const wasApproved =
        (trip.status as AttendanceBusinessTripStatusEnum) ===
        AttendanceBusinessTripStatusEnum.APPROVED;
      trip.status = AttendanceBusinessTripStatusEnum.CANCELLED;
      trip.metadata = {
        ...(trip.metadata ?? {}),
        cancellation_reason: dto.reason ?? null,
        cancelled_at: new Date().toISOString(),
        cancelled_by_company_user_id: actor.companyMembershipId ?? null,
        was_approved: wasApproved,
      };
      const saved = await manager
        .getRepository(OfficialDutyAssignment)
        .save(trip);

      if (wasApproved && trip.activityType === OfficialDutyType.FIELD_VISIT) {
        await this.fieldVisits.cancelOfficialDutyPlan(trip, manager);
      } else if (wasApproved) {
        await this.queueAttendanceRecalculation(
          saved,
          trip.activityType === BUSINESS_TRIP_ACTIVITY_TYPE
            ? 'Business trip cancelled'
            : 'Official duty cancelled',
          actor,
          manager,
        );
      }

      return this.map(saved);
    });
  }

  async remove(
    companyId: number,
    id: number,
    actor: AuthenticatedUser,
    unified = false,
  ) {
    return this.businessTripRepository.manager.transaction(async (manager) => {
      const trip = await this.findOneOrFail(companyId, id, manager, unified);
      this.assertManagedHere(trip);
      const employee = await this.findEmployeeOrFail(
        companyId,
        trip.employeeId,
      );
      await this.hrAccessService.assertCanAccessEmployee(actor, employee);

      if (
        (trip.status as AttendanceBusinessTripStatusEnum) ===
          AttendanceBusinessTripStatusEnum.APPROVED ||
        trip.approvedByCompanyUserId != null ||
        trip.metadata?.was_approved === true ||
        typeof trip.metadata?.approved_at === 'string'
      ) {
        throw new BadRequestException(
          'Cancel an approved business trip to keep its history.',
        );
      }

      await manager.getRepository(OfficialDutyAssignment).remove(trip);
      return { message: 'Attendance business trip deleted successfully' };
    });
  }
}
