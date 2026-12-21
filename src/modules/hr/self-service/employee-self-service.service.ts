import { UpsertLeaveMedicalDetailDto } from '../leave/dtos/upsert-leave-medical-detail.dto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { AttendanceCorrectionRequestTypeEnum } from './enums/attendance-correction-request-type.enum';
import { AttendanceCorrectionRequest } from './entities/attendance-correction-request.entity';
import { AttendanceCorrectionDocument } from './entities/attendance-correction-document.entity';
import { AddAttendanceCorrectionDocumentDto } from './dtos/add-attendance-correction-document.dto';
import { EmployeeProfileUpdateRequest } from './entities/employee-profile-update-request.entity';
import { SelfServiceRequestStatusEnum } from './enums/self-service-request-status.enum';
import { CreateAttendanceCorrectionRequestDto } from './dtos/create-attendance-correction-request.dto';
import { QuerySelfServiceRequestDto } from './dtos/query-self-service-request.dto';
import { CreateProfileUpdateRequestDto } from './dtos/create-profile-update-request.dto';
import { TeamAttendanceQueryDto } from './dtos/team-attendance-query.dto';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { UsersService } from '../../users/users.service';
import { EmployeesService } from '../employees/employees.service';
import { FamilyContactsService } from '../employees/family-contacts.service';
import { LeaveService } from '../leave/leave.service';
import { CancelLeaveRequestDto } from '../leave/dtos/cancel-leave-request.dto';
import { UpdateLeaveRequestDto } from '../leave/dtos/update-leave-request.dto';
import { LeaveBalanceProjectionQueryDto } from '../leave/dtos/leave-balance-projection-query.dto';
import { LeaveBalanceQueryDto } from '../leave/dtos/leave-balance-query.dto';
import { LeaveRequestQueryDto } from '../leave/dtos/leave-request-query.dto';
import { CreateLeaveRequestDto } from '../leave/dtos/create-leave-request.dto';
import { AddLeaveDocumentDto } from '../leave/dtos/add-leave-document.dto';
import { LeaveStatusEnum } from '../leave/enums/leave-status.enum';
import { LeaveRequest } from '../leave/entities/leave-request.entity';
import { AttendanceDailySummaryService } from '../attendance/processing/attendance-daily-summary.service';
import { QueryAttendanceDailySummariesDto } from '../attendance/processing/dtos/query-attendance-daily-summaries.dto';
import { AttendanceDailySummary } from '../attendance/processing/entities/attendance-daily-summary.entity';
import { AttendanceDailyStatusEnum } from '../attendance/processing/enums/attendance-daily-status.enum';
import { AttendanceMobilePunchesService } from '../attendance/mobile-punches/attendance-mobile-punches.service';
import { AttendanceMobilePunchQueryDto } from '../attendance/mobile-punches/dtos/attendance-mobile-punch-query.dto';
import { AttendanceMobilePunch } from '../attendance/mobile-punches/entities/attendance-mobile-punch.entity';
import { AttendancePunchTypeEnum } from '../attendance/mobile-punches/enums/attendance-punch-type.enum';
import { AttendancePunchValidationStatusEnum } from '../attendance/mobile-punches/enums/attendance-punch-validation-status.enum';
import { ShiftSchedule } from '../attendance/shift/shift-schedules/entities/shift-schedule.entity';
import { ShiftAssignment } from '../attendance/shift/shift-assignments/entities/shift-assignment.entity';
import { ShiftAssignmentStatusEnum } from '../attendance/shift/shift-assignments/enums/shift-assignment-status.enum';
import { EmployeeTimetable } from '../attendance/timetable/employee-timetables/entities/employee-timetable.entity';
import { EmployeeTimetableStatusEnum } from '../attendance/timetable/employee-timetables/enums/employee-timetable-status.enum';
import { ResolvedAttendanceSchedule } from '../attendance/processing/entities/resolved-attendance-schedule.type';
import { withFinalizedSchedule } from '../attendance/processing/entities/employee-daily-schedule.type';
import { formatDateInTimeZone } from '../shared/hr.utils';
import { AttendanceScheduleResolverService } from '../attendance/processing/attendance-schedule-resolver.service';
import { CreateMyLeaveRequestDto } from './dtos/create-my-leave-request.dto';
import { PreviewMyLeaveRequestDto } from '../leave/dtos/preview-leave-request.dto';
import { MyScheduleQueryDto } from './dtos/my-schedule-query.dto';
import { SelectDefaultAvatarDto } from '../default-avatars/dtos/select-default-avatar.dto';
import { CreateAttendanceMobilePunchDto } from '../attendance/mobile-punches/dtos/create-attendance-mobile-punch.dto';
import { Shift } from '../attendance/shift/shifts/entities/shift.entity';
import { ShiftBreak } from '../attendance/shift/shift-breaks/entities/shift-break.entity';
import { Timetable } from '../attendance/timetable/timetables/entities/timetable.entity';
import { TimetableDay } from '../attendance/timetable/timetable-days/entities/timetable-day.entity';
import { AttendanceCompanyConfigService } from '../attendance/shared/attendance-company-config.service';
import { TimetableStatusEnum } from '../attendance/timetable/timetables/enums/timetable-status.enum';
import { CreateMyAttendancePunchDto } from './dtos/create-my-attendance-punch.dto';
import { MyAttendanceOverviewQueryDto } from './dtos/my-attendance-overview-query.dto';
import { MyAttendanceAssignmentQueryDto } from './dtos/my-attendance-assignment-query.dto';
import { FilesService } from '../../files/files.service';
import {
  HR_PRIVATE_DOCUMENT_MAX_BYTES,
  HR_PRIVATE_DOCUMENT_MIME_TYPES,
} from '../../files/file-policy';
import { ProfileChangeRequestsService } from './profile-change-requests.service';
import { ProfileChangeRequest } from './entities/profile-change-request.entity';
import { MyRequestTimelineQueryDto } from './dtos/my-request-timeline-query.dto';
import { CreateMyResignationDto } from './dtos/create-my-resignation.dto';
import { ActionItemsService } from '../action-inbox/action-items.service';
import { ActionItemQueryDto } from '../action-inbox/dtos/action-item-query.dto';
import { HrDocumentsService } from '../documents/hr-documents.service';
import { UploadDocumentDto } from '../documents/dtos/upload-document.dto';
import { DocumentEntityTypeEnum } from '../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../documents/enums/document-module.enum';
import { OnboardingRequest } from '../onboarding/entities/onboarding-request.entity';
import { OffboardingRequest } from '../offboarding/entities/offboarding-request.entity';
import { OffboardingService } from '../offboarding/offboarding.service';
import { OffboardingTypeEnum } from '../offboarding/enums/offboarding-type.enum';
import { HrAccessService } from '../shared/hr-access.service';
import { DefaultAvatarsService } from '../default-avatars/default-avatars.service';
import { ProfileImageSourceEnum } from '../employees/enums/profile-image-source.enum';
import { WorkActivityInsightsService } from '../work-activities/services/work-activity-insights.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { SelfServiceRequestTransitionedEvent } from '../notifications/events/self-service.events';
import {
  SELF_SERVICE_CANCELLABLE_STATUSES,
  SELF_SERVICE_EDITABLE_STATUSES,
  SELF_SERVICE_PENDING_STATUSES,
} from './enums/self-service-request-status.enum';
import { SelfServiceRequestKind } from './entities/self-service-request-approval.entity';
import {
  loadSelfServiceApprovalHistory,
  recordSelfServiceApproval,
  resolveSubmittedStatus,
} from './self-service-approval-workflow';
import { UpdateAttendanceCorrectionRequestDto } from './dtos/update-attendance-correction-request.dto';
import { UpdateMyProfileUpdateRequestDto } from './dtos/update-my-profile-update-request.dto';

type EmployeeProfileShape = {
  id?: number;
  employee_no?: string;
  profile_photo_url?: string | null;
  employment_status?: string;
  employment_type?: string;
  hire_date?: string | null;
  exit_date?: string | null;
  primary_branch?: { id: number; name: string } | null;
  primary_department?: { id: number; name: string } | null;
  primary_position?: { id: number; name: string } | null;
  manager?: {
    id: number;
    first_name?: string;
    last_name?: string;
    profile_photo_url?: string | null;
  } | null;
  [key: string]: unknown;
};

type UploadedProfilePhoto = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

type WorkActivityInsightsPort = Pick<
  WorkActivityInsightsService,
  'getEmployeeSummary'
>;

const ACTIVE_PROFILE_UPDATE_REQUEST_STATUSES = [
  ...SELF_SERVICE_CANCELLABLE_STATUSES,
];

@Injectable()
export class EmployeeSelfServiceService {
  constructor(
    private readonly usersService: UsersService,
    private readonly employeesService: EmployeesService,
    private readonly leaveService: LeaveService,
    private readonly attendanceDailySummaryService: AttendanceDailySummaryService,
    private readonly attendanceMobilePunchesService: AttendanceMobilePunchesService,
    private readonly attendanceScheduleResolverService: AttendanceScheduleResolverService,
    @InjectRepository(AttendanceDailySummary)
    private readonly attendanceDailySummaryRepository: Repository<AttendanceDailySummary>,
    @InjectRepository(AttendanceMobilePunch)
    private readonly attendanceMobilePunchRepository: Repository<AttendanceMobilePunch>,
    @InjectRepository(LeaveRequest)
    private readonly leaveRequestRepository: Repository<LeaveRequest>,
    @InjectRepository(ShiftSchedule)
    private readonly shiftScheduleRepository: Repository<ShiftSchedule>,
    @InjectRepository(ShiftAssignment)
    private readonly shiftAssignmentRepository: Repository<ShiftAssignment>,
    @InjectRepository(EmployeeTimetable)
    private readonly employeeTimetableRepository: Repository<EmployeeTimetable>,
    @InjectRepository(Shift)
    private readonly shiftRepository: Repository<Shift>,
    @InjectRepository(Timetable)
    private readonly timetableRepository: Repository<Timetable>,
    @InjectRepository(AttendanceCorrectionRequest)
    private readonly correctionRequestRepository: Repository<AttendanceCorrectionRequest>,
    @InjectRepository(EmployeeProfileUpdateRequest)
    private readonly profileUpdateRequestRepository: Repository<EmployeeProfileUpdateRequest>,
    private readonly filesService: FilesService,
    private readonly profileChangeRequestsService: ProfileChangeRequestsService,
    @InjectRepository(ProfileChangeRequest)
    private readonly profileChangeRequestRepository: Repository<ProfileChangeRequest>,
    @InjectRepository(OnboardingRequest)
    private readonly onboardingRequestRepository: Repository<OnboardingRequest>,
    @InjectRepository(OffboardingRequest)
    private readonly offboardingRequestRepository: Repository<OffboardingRequest>,
    private readonly actionItemsService: ActionItemsService,
    private readonly hrDocumentsService: HrDocumentsService,
    private readonly offboardingService: OffboardingService,
    private readonly hrAccessService: HrAccessService,
    private readonly defaultAvatarsService: DefaultAvatarsService,
    private readonly familyContacts: FamilyContactsService,
    @Optional()
    @Inject(WorkActivityInsightsService)
    private readonly workActivityInsightsService: WorkActivityInsightsPort = {
      getEmployeeSummary: () =>
        Promise.resolve({
          reports_submitted: 0,
          approved_reports: 0,
          reviewed_visits: 0,
          open_follow_ups: 0,
          open_exceptions: 0,
        }),
    },
    @Optional()
    @InjectRepository(ShiftBreak)
    private readonly shiftBreakRepository: Repository<ShiftBreak> = {
      find: () => Promise.resolve([]),
    } as unknown as Repository<ShiftBreak>,
    @Optional()
    @InjectRepository(TimetableDay)
    private readonly timetableDayRepository: Repository<TimetableDay> = {
      findOne: () => Promise.resolve(null),
    } as unknown as Repository<TimetableDay>,
    @Optional()
    @Inject(AttendanceCompanyConfigService)
    private readonly attendanceCompanyConfigService?: AttendanceCompanyConfigService,
    @Optional()
    @InjectRepository(AttendanceCorrectionDocument)
    private readonly correctionDocumentRepository?: Repository<AttendanceCorrectionDocument>,
    @Optional()
    private readonly eventEmitter?: EventEmitter2,
  ) {}

  async getMyActionItems(actor: AuthenticatedUser, query: ActionItemQueryDto) {
    return this.actionItemsService.findMine(actor, query);
  }

  reportActionItemIssue(actor: AuthenticatedUser, id: number, comment: string) {
    return this.actionItemsService.reportIssue(actor, id, comment);
  }

  async getMyRequestTimeline(
    actor: AuthenticatedUser,
    query: MyRequestTimelineQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    const [
      leaveRequests,
      attendanceCorrections,
      profileChanges,
      onboardingRequests,
      offboardingRequests,
    ] = await Promise.all([
      this.leaveRequestRepository.find({
        where: { company_id: companyId, employee_id: employeeId },
        order: { created_at: 'DESC' },
        take: 100,
      }),
      this.correctionRequestRepository.find({
        where: { companyId, employeeId },
        order: { createdAt: 'DESC' },
        take: 100,
      }),
      this.profileChangeRequestRepository.find({
        where: { company_id: companyId, employee_id: employeeId },
        order: { created_at: 'DESC' },
        take: 100,
      }),
      this.onboardingRequestRepository.find({
        where: { company_id: companyId, employee_id: employeeId },
        order: { created_at: 'DESC' },
        take: 20,
      }),
      this.offboardingRequestRepository.find({
        where: { company_id: companyId, employee_id: employeeId },
        order: { created_at: 'DESC' },
        take: 20,
      }),
    ]);

    const items = [
      ...leaveRequests.map((request) => ({
        source: 'leave',
        type: 'LEAVE_REQUEST',
        id: request.id,
        reference: request.leave_no,
        title: 'Leave request',
        status: request.status,
        submitted_at: request.applied_at,
        created_at: request.created_at,
        updated_at: request.updated_at,
        action_url: `/me/leave/requests/${request.id}`,
        summary: {
          start_date: request.start_date,
          end_date: request.end_date,
          total_days: request.total_days,
        },
      })),
      ...attendanceCorrections.map((request) => ({
        source: 'attendance',
        type: 'ATTENDANCE_CORRECTION',
        id: request.id,
        reference: null,
        title: 'Attendance correction',
        status: request.status,
        submitted_at: request.submittedAt,
        created_at: request.createdAt,
        updated_at: request.updatedAt,
        action_url: `/dashboard/attendance/corrections?highlight=${request.id}`,
        summary: {
          attendance_date: request.attendanceDate,
          request_type: request.requestType,
        },
      })),
      ...profileChanges.map((request) => ({
        source: 'profile',
        type: 'PROFILE_CHANGE_REQUEST',
        id: request.id,
        reference: request.reference_number,
        title: 'Profile change request',
        status: request.status,
        submitted_at: request.submitted_at,
        created_at: request.created_at,
        updated_at: request.updated_at,
        action_url: `/me/profile-change-requests/${request.id}`,
        summary: { request_type: request.request_type },
      })),
      ...onboardingRequests.map((request) => ({
        source: 'onboarding',
        type: 'ONBOARDING_REQUEST',
        id: request.id,
        reference: request.onboarding_no,
        title: request.title,
        status: request.status,
        submitted_at: request.submitted_at,
        created_at: request.created_at,
        updated_at: request.updated_at,
        action_url: `/me/onboarding/${request.id}`,
        summary: { progress_percentage: request.progress_percentage },
      })),
      ...offboardingRequests.map((request) => ({
        source: 'offboarding',
        type: 'OFFBOARDING_REQUEST',
        id: request.id,
        reference: request.offboarding_code,
        title: request.title,
        status: request.status,
        submitted_at: request.submitted_at,
        created_at: request.created_at,
        updated_at: request.updated_at,
        action_url: `/me/offboarding/${request.id}`,
        summary: {
          last_working_date: request.last_working_date,
          offboarding_type: request.offboarding_type,
        },
      })),
    ]
      .filter((item) => !query.module || item.source === query.module)
      .filter((item) => !query.status || String(item.status) === query.status)
      .sort(
        (left, right) =>
          new Date(right.updated_at).getTime() -
          new Date(left.updated_at).getTime(),
      );

    const page = Number(query.page ?? 1);
    const limit = Math.min(Number(query.limit ?? 20), 100);
    const start = (page - 1) * limit;

    return {
      data: items.slice(start, start + limit),
      meta: {
        page,
        limit,
        total: items.length,
        total_pages: Math.ceil(items.length / limit),
      },
    };
  }

  async getMyDocuments(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employee = await this.requireMyEmployeeProfile(actor);

    return this.hrDocumentsService.findForEntity(
      companyId,
      DocumentEntityTypeEnum.EMPLOYEE,
      employee.id!,
    );
  }

  async uploadMyDocument(actor: AuthenticatedUser, dto: UploadDocumentDto) {
    const companyId = this.ensureCompanyId(actor);
    const employee = await this.requireMyEmployeeProfile(actor);

    return this.hrDocumentsService.upload({
      companyId,
      entityType: DocumentEntityTypeEnum.EMPLOYEE,
      entityId: employee.id!,
      module: DocumentModuleEnum.EMPLOYEE,
      documentTypeCode: dto.document_type_code ?? null,
      title: dto.title,
      description: dto.description ?? null,
      expiryDate: dto.expiry_date ? new Date(dto.expiry_date) : null,
      file: dto.file,
      uploadedByCompanyUserId: actor.companyMembershipId ?? null,
      directorySegments: ['documents', 'employees', `company-${companyId}`],
      fileNamePrefix: `employee-${employee.id}`,
    });
  }

  async downloadMyDocument(actor: AuthenticatedUser, documentId: number) {
    const companyId = this.ensureCompanyId(actor);
    const employee = await this.requireMyEmployeeProfile(actor);

    const document = await this.hrDocumentsService.findOneForEntityOrFail(
      companyId,
      DocumentEntityTypeEnum.EMPLOYEE,
      employee.id!,
      documentId,
    );

    const buffer = await this.hrDocumentsService.readFile(document);
    if (!buffer) {
      throw new NotFoundException('Document file could not be read');
    }

    return {
      buffer,
      mimeType: document.mime_type ?? 'application/octet-stream',
      fileName: document.original_file_name,
    };
  }

  async getMyOnboarding(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    return this.onboardingRequestRepository.find({
      where: { company_id: companyId, employee_id: employeeId },
      order: { created_at: 'DESC' },
    });
  }

  async getMyOffboarding(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    return this.offboardingRequestRepository.find({
      where: { company_id: companyId, employee_id: employeeId },
      order: { created_at: 'DESC' },
    });
  }

  async createMyResignation(
    actor: AuthenticatedUser,
    dto: CreateMyResignationDto,
    context: { ip_address: string | null; user_agent: string | null },
  ) {
    const employeeId = await this.resolveEmployeeId(actor);

    return this.offboardingService.createOffboardingRequest(
      this.ensureCompanyId(actor),
      {
        employee_id: employeeId,
        title: 'Employee resignation',
        offboarding_type: OffboardingTypeEnum.RESIGNATION,
        reason: dto.reason,
        last_working_date: dto.last_working_date,
        notice_date: dto.notice_date,
        submit: true,
      },
      actor,
      context,
    );
  }

  async getProfile(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employee = await this.requireMyEmployeeProfile(actor);
    const user = await this.usersService.findMyProfileById(actor.id, companyId);
    const pending = await this.getPendingProfileChangeSummary(
      companyId,
      employee.id!,
    );

    return {
      user,
      employee,
      pending_profile_change: pending,
      links: {
        dashboard: '/me/dashboard',
        profile: '/me/profile',
        attendance_today: '/me/attendance/today',
        attendance_overview: '/me/attendance/overview',
        attendance_history: '/me/attendance/history',
        attendance_schedule: '/me/attendance/schedule',
        attendance_assignments: '/me/attendance/assignments',
        attendance_punches: '/me/attendance/punches',
        attendance_check_in: '/me/attendance/check-in',
        attendance_check_out: '/me/attendance/check-out',
        leave_balances: '/me/leave/balances',
        leave_requests: '/me/leave/requests',
      },
    };
  }

  async getProfilePhoto(actor: AuthenticatedUser) {
    const employee = await this.requireMyEmployeeProfile(actor);
    const resolved =
      await this.defaultAvatarsService.resolveEmployeeProfileAvatar(
        this.ensureCompanyId(actor),
        {
          id: employee.id!,
          profile_photo_url:
            (typeof employee.uploaded_profile_photo_url === 'string'
              ? employee.uploaded_profile_photo_url
              : null) ??
            (typeof employee.profile_photo_url === 'string'
              ? employee.profile_photo_url
              : null),
          profile_image_source:
            (employee.profile_photo_source as ProfileImageSourceEnum | null) ??
            null,
          default_avatar_id:
            typeof employee.default_avatar_id === 'number'
              ? employee.default_avatar_id
              : null,
          gender: typeof employee.gender === 'string' ? employee.gender : null,
        },
      );

    return {
      employee_id: employee.id ?? null,
      profile_photo_path: resolved.uploaded_profile_photo_url,
      profile_photo_url: resolved.profile_photo_url,
      profile_photo_source: resolved.profile_photo_source,
      default_avatar_id: resolved.default_avatar_id,
    };
  }

  async uploadProfilePhoto(
    actor: AuthenticatedUser,
    file: UploadedProfilePhoto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employee = await this.requireMyEmployeeProfile(actor);
    const employeeId = employee.id!;
    const storedFile = await this.filesService.saveBufferFile({
      buffer: file.buffer,
      fileName: file.originalname,
      fileSize: file.size,
      mimeType: file.mimetype,
      directorySegments: ['profile-photos', `company-${companyId}`],
      fileNamePrefix: `employee-${employeeId}`,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    });

    try {
      const updatedEmployee = await this.employeesService.updateMyProfilePhoto(
        companyId,
        actor.id,
        storedFile.publicPath,
      );

      await this.filesService.removeManagedFile(employee.profile_photo_url);

      return {
        message: 'Profile picture uploaded successfully.',
        profile_photo_url: storedFile.publicPath,
        employee: updatedEmployee,
      };
    } catch (error) {
      await this.filesService.removeManagedFile(storedFile.publicPath);
      throw error;
    }
  }

  async listAvailableProfileAvatars(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);

    return this.employeesService.listMyAvailableDefaultAvatars(
      companyId,
      actor.id,
    );
  }

  async selectProfileAvatar(
    actor: AuthenticatedUser,
    dto: SelectDefaultAvatarDto,
  ) {
    const companyId = this.ensureCompanyId(actor);

    return this.employeesService.selectMyDefaultAvatar(
      companyId,
      actor.id,
      dto.default_avatar_id ?? null,
    );
  }

  async getStatus(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employee = await this.requireMyEmployeeProfile(actor);
    const [user, todayAttendance] = await Promise.all([
      this.usersService.findMyProfileById(actor.id, companyId),
      this.getTodayAttendance(actor),
    ]);
    const pending = await this.getPendingProfileChangeSummary(
      companyId,
      employee.id!,
    );

    return {
      account_status: user.status ?? null,
      employment_status: employee?.employment_status ?? null,
      employment_type: employee?.employment_type ?? null,
      employee_no: employee?.employee_no ?? actor.employeeNo ?? null,
      company: user.active_company ?? null,
      branch: employee?.primary_branch ?? null,
      department: employee?.primary_department ?? null,
      position: employee?.primary_position ?? null,
      manager: this.mapManager(employee),
      roles: (user.roles ?? [])
        .map((role) => role.name ?? role.display_name)
        .filter(Boolean),
      permissions: (user.permissions ?? [])
        .map((permission) => permission.name ?? permission.display_name)
        .filter(Boolean),
      attendance: {
        date: todayAttendance.date,
        summary_status: todayAttendance.summary?.attendance_status ?? null,
        punch_state: todayAttendance.punch_state,
        processing_state: todayAttendance.processing_state,
        has_activity: todayAttendance.punches.length > 0,
      },
      action_flags: {
        has_employee_profile: !!employee,
        can_check_in: todayAttendance.action_flags.can_check_in,
        can_check_out: todayAttendance.action_flags.can_check_out,
        can_request_leave:
          (employee?.employment_status ?? '').toLowerCase() === 'active',
      },
      pending_profile_change: pending,
    };
  }

  async getMyInsights(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const today = this.getCurrentDateString();
    const [attendance, leave] = await Promise.all([
      this.buildAttendanceStats(
        companyId,
        employeeId,
        this.addDays(today, -29),
        today,
      ),
      this.buildLeaveCounts(companyId, employeeId),
    ]);
    return { attendance, leave };
  }

  async getDashboard(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const employee = await this.requireMyEmployeeProfile(actor);
    const today = this.getCurrentDateString();
    const lastThirtyDaysStart = this.addDays(today, -29);
    const currentFiscalYear = this.getFiscalYear(today);

    const [
      user,
      todayAttendance,
      attendanceHistory,
      attendanceStats,
      leaveBalances,
      recentLeaveRequests,
      pendingLeaveCounts,
      upcomingApprovedLeave,
      schedulePreview,
      workActivitySummary,
    ] = await Promise.all([
      this.usersService.findMyProfileById(actor.id, companyId),
      this.getTodayAttendance(actor),
      this.attendanceDailySummaryService.findDailySummaries(companyId, {
        employee_id: employeeId,
        from_date: lastThirtyDaysStart,
        to_date: today,
        page: 1,
        limit: 5,
      }),
      this.buildAttendanceStats(
        companyId,
        employeeId,
        lastThirtyDaysStart,
        today,
      ),
      this.getLeaveBalances(actor, {
        fiscal_year: currentFiscalYear,
        page: 1,
        limit: 50,
      }),
      this.leaveService.findMyLeaveRequests(
        companyId,
        { page: 1, limit: 5, sortBy: 'created_at' },
        actor,
      ),
      this.buildLeaveCounts(companyId, employeeId),
      this.findUpcomingApprovedLeave(companyId, employeeId, today),
      this.getAttendanceSchedule(actor, { from_date: today, days: 7 }),
      this.workActivityInsightsService.getEmployeeSummary(actor),
    ]);
    const pending = await this.getPendingProfileChangeSummary(
      companyId,
      employee.id!,
    );

    return {
      generated_at: new Date().toISOString(),
      user,
      employee,
      status: {
        account_status: user.status ?? null,
        employment_status: employee?.employment_status ?? null,
        employment_type: employee?.employment_type ?? null,
      },
      attendance_today: todayAttendance,
      attendance_overview: {
        recent_history: attendanceHistory.data,
        stats_last_30_days: attendanceStats,
      },
      leave: {
        balances: leaveBalances.data,
        balance_meta: leaveBalances.meta,
        current_fiscal_year: currentFiscalYear,
        counts: pendingLeaveCounts,
        recent_requests: recentLeaveRequests.data,
        upcoming_approved_leave: upcomingApprovedLeave,
      },
      schedule_preview: schedulePreview,
      work_activities: workActivitySummary,
      action_flags: {
        can_check_in: todayAttendance.action_flags.can_check_in,
        can_check_out: todayAttendance.action_flags.can_check_out,
        can_request_leave:
          (employee?.employment_status ?? '').toLowerCase() === 'active',
        has_employee_profile: !!employee,
      },
      pending_profile_change: pending,
      links: {
        profile: '/me/profile',
        status: '/me/status',
        attendance_today: '/me/attendance/today',
        attendance_overview: '/me/attendance/overview',
        attendance_history: '/me/attendance/history',
        attendance_schedule: '/me/attendance/schedule',
        attendance_assignments: '/me/attendance/assignments',
        attendance_punches: '/me/attendance/punches',
        attendance_check_in: '/me/attendance/check-in',
        attendance_check_out: '/me/attendance/check-out',
        daily_activities: '/me/activities',
        field_visits: '/me/field-visits',
        leave_balances: '/me/leave/balances',
        leave_requests: '/me/leave/requests',
      },
    };
  }

  async getTodayAttendance(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const now = new Date();
    let today = formatDateInTimeZone(now, this.getSelfServiceTimezone());
    let resolvedSchedule =
      await this.attendanceScheduleResolverService.resolveForDate(
        companyId,
        employeeId,
        today,
      );
    if (resolvedSchedule?.timezone) {
      const scheduleDate = formatDateInTimeZone(now, resolvedSchedule.timezone);
      if (today !== scheduleDate) {
        today = scheduleDate;
        resolvedSchedule =
          await this.attendanceScheduleResolverService.resolveForDate(
            companyId,
            employeeId,
            today,
          );
      }
      if (
        !resolvedSchedule?.scheduleStartAt ||
        now < resolvedSchedule.scheduleStartAt
      ) {
        const previousDate = this.addDays(today, -1);
        const previousSchedule =
          await this.attendanceScheduleResolverService.resolveForDate(
            companyId,
            employeeId,
            previousDate,
          );
        if (
          previousSchedule?.scheduleEndAt &&
          now <= previousSchedule.scheduleEndAt
        ) {
          today = previousDate;
          resolvedSchedule = previousSchedule;
        }
      }
    }
    const [summaryResponse, punches] = await Promise.all([
      this.attendanceDailySummaryService.findDailySummaries(companyId, {
        employee_id: employeeId,
        from_date: today,
        to_date: today,
        page: 1,
        limit: 1,
      }),
      this.findAttendancePunchesForDate(companyId, employeeId, today),
    ]);

    let scheduledBreakMinutes = resolvedSchedule?.unpaidBreakMinutes ?? 0;
    if (
      resolvedSchedule?.unpaidBreakMinutes === undefined &&
      resolvedSchedule?.shiftId
    ) {
      const shiftBreaks = await this.shiftBreakRepository.find({
        where: { shiftId: resolvedSchedule.shiftId },
      });
      scheduledBreakMinutes = shiftBreaks.reduce(
        (total, item) =>
          item.isPaid ? total : total + Math.max(0, item.durationMinutes ?? 0),
        0,
      );
    } else if (
      resolvedSchedule?.unpaidBreakMinutes === undefined &&
      resolvedSchedule?.timetableId
    ) {
      const dayOfWeek = new Date(`${today}T00:00:00Z`).getUTCDay();
      const timetableDay = await this.timetableDayRepository.findOne({
        where: { timetableId: resolvedSchedule.timetableId, dayOfWeek },
      });
      if (timetableDay?.breakRequired) {
        scheduledBreakMinutes = Math.max(0, timetableDay.breakMinutes ?? 0);
      }
    }

    const summary = summaryResponse.data[0] ?? null;
    const splitShift = (resolvedSchedule?.workingIntervals?.length ?? 0) > 1;
    const currentSession = splitShift
      ? await this.attendanceMobilePunchesService.getEmployeePunchState(
          companyId,
          employeeId,
          new Date(),
        )
      : null;
    const punchState = currentSession
      ? currentSession.hasCheckOut
        ? 'checked_out'
        : currentSession.hasCheckIn
          ? 'checked_in'
          : 'not_checked_in'
      : this.resolvePunchState(punches, summary);
    const firstPunch = punches[0] ?? null;
    const lastPunch = punches.length > 0 ? punches[punches.length - 1] : null;

    return {
      date: today,
      summary: summary
        ? {
            id: summary.id,
            attendance_status: summary.attendanceStatus,
            primary_status: summary.primaryStatus,
            punch_status: summary.punchStatus,
            arrival_status: summary.arrivalStatus,
            departure_status: summary.departureStatus,
            is_provisional: summary.isProvisional,
            leave_type_name: summary.leaveTypeName,
            schedule_start_at: summary.scheduleStartAt,
            schedule_end_at: summary.scheduleEndAt,
            schedule_snapshot: summary.scheduleSnapshot,
            check_in_at: summary.checkInAt,
            check_out_at: summary.checkOutAt,
            work_minutes: summary.workMinutes,
            break_minutes: summary.breakMinutes,
            late_minutes: summary.lateMinutes,
            early_departure_minutes: summary.earlyDepartureMinutes,
            overtime_minutes: summary.overtimeMinutes,
            timezone: summary.timezone,
            flags: summary.flags ?? null,
          }
        : null,
      scheduled_break_minutes: scheduledBreakMinutes,
      punches: punches.map((punch) => this.mapPunch(punch)),
      first_punch: firstPunch ? this.mapPunch(firstPunch) : null,
      last_punch: lastPunch ? this.mapPunch(lastPunch) : null,
      punch_state: punchState,
      processing_state: summary
        ? 'processed'
        : punches.length > 0
          ? 'pending_processing'
          : 'no_activity',
      action_flags: {
        // One check-in and one check-out per attendance day (enforced by the
        // punch service), so a completed day offers neither action.
        can_check_in:
          punchState === 'not_checked_in' &&
          (!summary ||
            ![
              AttendanceDailyStatusEnum.LEAVE,
              AttendanceDailyStatusEnum.SICK_LEAVE,
              AttendanceDailyStatusEnum.ANNUAL_LEAVE,
              AttendanceDailyStatusEnum.UNPAID_LEAVE,
              AttendanceDailyStatusEnum.HOLIDAY,
            ].includes(summary.attendanceStatus as AttendanceDailyStatusEnum)),
        can_check_out: punchState === 'checked_in',
      },
    };
  }

  async getAttendanceHistory(
    actor: AuthenticatedUser,
    query: QueryAttendanceDailySummariesDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    return this.attendanceDailySummaryService.findDailySummaries(companyId, {
      ...query,
      employee_id: employeeId,
    });
  }

  async getAttendancePunches(
    actor: AuthenticatedUser,
    query: AttendanceMobilePunchQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    return this.attendanceMobilePunchesService.findAll(companyId, {
      ...query,
      employeeId,
    });
  }

  async getAttendanceSchedule(
    actor: AuthenticatedUser,
    query: MyScheduleQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const { fromDate, toDate } = this.resolveScheduleRange(query);

    const [schedules, processed, plans] = await Promise.all([
      this.attendanceScheduleResolverService.resolveForDateRange(
        companyId,
        employeeId,
        this.buildDateRange(fromDate, toDate),
      ),
      this.attendanceDailySummaryRepository.find({
        where: {
          companyId,
          employeeId,
          attendanceDate: Between(fromDate, toDate),
          scheduleSnapshot: Not(IsNull()),
        },
        select: {
          attendanceDate: true,
          finalizedAt: true,
          scheduleSnapshot: true,
        },
      }),
      this.attendanceScheduleResolverService.dailyPlans?.(
        companyId,
        employeeId,
        fromDate,
        toDate,
      ) ?? [],
    ]);
    const plansByDate = new Map(
      plans.map((plan) => [plan.date, plan.snapshot] as const),
    );
    const processedByDate = new Map(
      processed.map((row) => [row.attendanceDate, row]),
    );
    const days = await Promise.all(
      schedules.map(async (current) => {
        const record = processedByDate.get(current.scheduleDate);
        const plan = plansByDate.get(current.scheduleDate);
        const snapshot = record?.finalizedAt
          ? record.scheduleSnapshot
          : (plan ?? record?.scheduleSnapshot);
        const schedule = withFinalizedSchedule(
          current,
          record?.finalizedAt ? snapshot : null,
        );
        return {
          date: schedule.scheduleDate,
          source:
            schedule.source === 'NONE'
              ? 'unassigned'
              : schedule.source === 'COMPANY_DEFAULT_TIMETABLE'
                ? 'default_timetable'
                : schedule.source.toLowerCase(),
          is_off_day: schedule.isOffDay,
          timezone: schedule.timezone,
          policy_id: schedule.policyId ?? null,
          expected_work_minutes: schedule.expectedWorkMinutes ?? null,
          shift_sessions: snapshot?.shiftSessions ?? [],
          availability: (schedule.availability ?? []).map(
            ({ kind, startAt, endAt }) => ({
              kind,
              starts_at: startAt,
              ends_at: endAt,
              start_time: this.formatTimeInTimezone(startAt, schedule.timezone),
              end_time: this.formatTimeInTimezone(endAt, schedule.timezone),
            }),
          ),
          working_intervals: schedule.workingIntervals?.map(
            ({ startAt, endAt }) => ({
              starts_at: startAt,
              ends_at: endAt,
              start_time: this.formatTimeInTimezone(startAt, schedule.timezone),
              end_time: this.formatTimeInTimezone(endAt, schedule.timezone),
            }),
          ),
          schedule_snapshot:
            snapshot &&
            (record?.finalizedAt ||
              plan ||
              (snapshot.source === current.source &&
                snapshot.shiftId === current.shiftId &&
                snapshot.workScheduleId === current.timetableId &&
                snapshot.policyId === (current.policyId ?? null) &&
                snapshot.scheduled.startsAt ===
                  (current.scheduleStartAt?.toISOString() ?? null) &&
                snapshot.scheduled.endsAt ===
                  (current.scheduleEndAt?.toISOString() ?? null)))
              ? snapshot
              : null,
          holiday: schedule.holidayId
            ? {
                id: schedule.holidayId,
                name: schedule.holidayName ?? null,
                date: schedule.scheduleDate,
              }
            : null,
          shift: await this.mapResolvedScheduleShift(companyId, schedule),
          timetable: await this.mapResolvedScheduleTimetable(
            companyId,
            schedule.timetableId,
          ),
          remarks: schedule.remarks ?? null,
          assignment_window: schedule.effectiveFrom
            ? {
                effective_from: schedule.effectiveFrom,
                effective_to: schedule.effectiveTo ?? null,
              }
            : undefined,
        };
      }),
    );

    return {
      from_date: fromDate,
      to_date: toDate,
      days,
    };
  }

  async getLeaveBalanceProjection(
    actor: AuthenticatedUser,
    query: LeaveBalanceProjectionQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    return this.leaveService.getLeaveBalanceProjection(
      companyId,
      employeeId,
      query,
      actor,
    );
  }

  /** How my balances are earned: accrual start, probation status, next credit. */
  async getLeaveAccrualSummary(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    return this.leaveService.getAccrualSummary(companyId, employeeId);
  }

  async getApplicableLeavePolicies(actor: AuthenticatedUser) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const balances = await this.getLeaveBalances(actor, {});
    const groups = Array.isArray(balances.data) ? balances.data : [];
    const leaveTypeIds = groups.flatMap((group) => {
      const rows = (
        group as { leave_balances?: Array<{ leave_type_id?: number }> }
      ).leave_balances;
      return Array.isArray(rows)
        ? rows.map((row) => Number(row.leave_type_id))
        : [];
    });
    return this.leaveService.getApplicableLeavePolicies(
      companyId,
      employeeId,
      leaveTypeIds,
    );
  }

  async getLeaveBalances(
    actor: AuthenticatedUser,
    query: LeaveBalanceQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const currentFiscalYear = this.getFiscalYear(this.getCurrentDateString());
    const response = await this.leaveService.findAllLeaveBalances(
      companyId,
      {
        ...query,
        employee_id: employeeId,
        fiscal_year: query.fiscal_year?.trim() || currentFiscalYear,
      },
      actor,
    );

    const leaveBalances: Array<Record<string, unknown>> = Array.isArray(
      response.data,
    )
      ? (((response.data[0] as { leave_balances?: unknown[] } | undefined)
          ?.leave_balances as Array<Record<string, unknown>> | undefined) ?? [])
      : [];

    const totals = leaveBalances.reduce(
      (acc: Record<string, number>, item) => {
        acc.allocated_days += this.toNumber(item.allocated_days);
        acc.opening_balance_days += this.toNumber(item.opening_balance_days);
        acc.entitlement_days += this.toNumber(item.entitlement_days);
        acc.used_days += this.toNumber(item.used_days);
        acc.pending_days += this.toNumber(item.pending_days);
        acc.carried_forward_days += this.toNumber(item.carried_forward_days);
        acc.expired_days += this.toNumber(item.expired_days);
        acc.adjusted_days += this.toNumber(item.adjusted_days);
        acc.attendance_deduction_days += this.toNumber(
          item.attendance_deduction_days,
        );
        acc.available_days += this.toNumber(item.available_days);
        return acc;
      },
      {
        allocated_days: 0,
        opening_balance_days: 0,
        entitlement_days: 0,
        used_days: 0,
        pending_days: 0,
        carried_forward_days: 0,
        expired_days: 0,
        adjusted_days: 0,
        attendance_deduction_days: 0,
        available_days: 0,
      },
    );

    return {
      ...response,
      current_fiscal_year: query.fiscal_year?.trim() || currentFiscalYear,
      totals,
    };
  }

  async getLeaveRequests(
    actor: AuthenticatedUser,
    query: LeaveRequestQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    return this.leaveService.findMyLeaveRequests(companyId, query, actor);
  }

  async getLeaveRequestSummary(
    actor: AuthenticatedUser,
    query: LeaveRequestQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    return this.leaveService.summarizeLeaveRequests(
      companyId,
      { ...query, view: 'mine', employee_id: undefined },
      actor,
    );
  }

  async getLeaveRequest(actor: AuthenticatedUser, leaveRequestId: number) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    const request = await this.leaveService.findOneLeaveRequest(
      companyId,
      leaveRequestId,
      actor,
    );
    return {
      ...request,
      documents: request.documents.map((document) => ({
        ...document,
        file_url: `/api/me/leave/requests/${leaveRequestId}/documents/${document.id}/download`,
      })),
    };
  }

  async previewLeaveRequest(
    actor: AuthenticatedUser,
    dto: PreviewMyLeaveRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    return this.leaveService.previewLeaveRequest(
      companyId,
      { ...dto, employee_id: employeeId },
      actor,
    );
  }

  async createLeaveRequest(
    actor: AuthenticatedUser,
    dto: CreateMyLeaveRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    const payload: CreateLeaveRequestDto = {
      employee_id: employeeId,
      leave_type_id: dto.leave_type_id,
      duration_type: dto.duration_type,
      start_date: dto.start_date,
      end_date: dto.end_date,
      half_day_session: dto.half_day_session,
      start_time: dto.start_time,
      end_time: dto.end_time,
      reason: dto.reason,
      event_date: dto.event_date,
      submit: dto.submit,
    };

    return this.leaveService.createLeaveRequest(companyId, payload, actor);
  }

  async addMyLeaveRequestDocument(
    actor: AuthenticatedUser,
    leaveRequestId: number,
    dto: AddLeaveDocumentDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    const document = await this.leaveService.addLeaveDocument(
      companyId,
      leaveRequestId,
      dto,
      actor,
    );
    return {
      ...document,
      file_url: `/api/me/leave/requests/${leaveRequestId}/documents/${document.id}/download`,
    };
  }

  async downloadMyLeaveDocument(
    actor: AuthenticatedUser,
    leaveRequestId: number,
    documentId: number,
  ) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    return this.leaveService.downloadLeaveDocument(
      companyId,
      leaveRequestId,
      documentId,
      actor,
    );
  }

  async updateMyLeaveMedicalDetail(
    actor: AuthenticatedUser,
    leaveRequestId: number,
    dto: UpsertLeaveMedicalDetailDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    return this.leaveService.upsertMedicalDetail(
      companyId,
      leaveRequestId,
      dto,
      actor,
    );
  }

  async updateLeaveRequest(
    actor: AuthenticatedUser,
    leaveRequestId: number,
    dto: UpdateLeaveRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    return this.leaveService.updateLeaveRequest(
      companyId,
      leaveRequestId,
      dto,
      actor,
    );
  }

  async resubmitLeaveRequest(
    actor: AuthenticatedUser,
    leaveRequestId: number,
    dto: UpdateLeaveRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    return this.leaveService.resubmitLeaveRequest(
      companyId,
      leaveRequestId,
      actor,
      dto,
    );
  }

  async submitLeaveRequest(actor: AuthenticatedUser, leaveRequestId: number) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    return this.leaveService.submitLeaveRequest(
      companyId,
      leaveRequestId,
      actor,
    );
  }

  async cancelLeaveRequest(
    actor: AuthenticatedUser,
    leaveRequestId: number,
    dto: CancelLeaveRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    return this.leaveService.cancelLeaveRequest(
      companyId,
      leaveRequestId,
      dto,
      actor,
    );
  }

  async getLeaveRequestPdf(
    actor: AuthenticatedUser,
    leaveRequestId: number,
    options: { attachments?: 'include' | 'exclude' } = {},
  ) {
    const companyId = this.ensureCompanyId(actor);
    await this.ensureOwnLeaveRequest(companyId, actor, leaveRequestId);
    return this.leaveService.getLeaveRequestPdf(
      companyId,
      leaveRequestId,
      actor,
      options,
    );
  }

  // ─── Attendance Correction Requests ────────────────────────────────────────

  async listMyCorrectionRequests(
    actor: AuthenticatedUser,
    query: QuerySelfServiceRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const qb = this.correctionRequestRepository
      .createQueryBuilder('r')
      .where('r.companyId = :companyId', { companyId })
      .andWhere('r.employeeId = :employeeId', { employeeId })
      .orderBy('r.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status) {
      qb.andWhere('r.status = :status', { status: query.status });
    }
    if (query.date_from) {
      qb.andWhere('r.attendanceDate >= :dateFrom', {
        dateFrom: query.date_from,
      });
    }
    if (query.date_to) {
      qb.andWhere('r.attendanceDate <= :dateTo', { dateTo: query.date_to });
    }

    const [items, total] = await qb.getManyAndCount();

    return {
      data: items.map((r) => this.mapCorrectionRequest(r)),
      meta: this.buildSelfServicePaginationMeta(total, page, limit),
    };
  }

  async getMyCorrectionRequest(actor: AuthenticatedUser, id: number) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.correctionRequestRepository.findOne({
      where: { id, companyId, employeeId },
    });

    if (!request) {
      throw new NotFoundException('Attendance correction request not found.');
    }

    return {
      ...this.mapCorrectionRequest(request),
      approval_history: await this.loadMyApprovalHistory(
        companyId,
        'attendance_correction',
        request.id,
      ),
    };
  }

  async createMyCorrectionRequest(
    actor: AuthenticatedUser,
    dto: CreateAttendanceCorrectionRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    const request = this.correctionRequestRepository.create({
      companyId,
      employeeId,
      attendanceDate: dto.attendance_date,
      requestType: dto.request_type,
      requestedCheckInAt: dto.requested_check_in_at
        ? new Date(dto.requested_check_in_at)
        : null,
      requestedCheckOutAt: dto.requested_check_out_at
        ? new Date(dto.requested_check_out_at)
        : null,
      requestedStatus: dto.requested_status ?? null,
      reason: dto.reason ?? null,
      status: SelfServiceRequestStatusEnum.DRAFT,
    });

    const saved = await this.correctionRequestRepository.save(request);
    return this.mapCorrectionRequest(saved);
  }

  async addMyCorrectionDocument(
    actor: AuthenticatedUser,
    requestId: number,
    dto: AddAttendanceCorrectionDocumentDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.correctionRequestRepository.findOne({
      where: { id: requestId, companyId, employeeId },
    });
    if (!request)
      throw new NotFoundException('Attendance correction request not found.');
    if (!this.isEditableSelfServiceStatus(request.status)) {
      throw new BadRequestException(
        'Evidence can only be added to a draft or returned correction request.',
      );
    }
    if (!this.correctionDocumentRepository) {
      throw new ServiceUnavailableException(
        'Attendance correction evidence storage is unavailable.',
      );
    }
    const storedFile = await this.filesService.savePrivateBase64File(dto.file, {
      directorySegments: [
        'documents',
        'attendance-corrections',
        `company-${companyId}`,
      ],
      fileNamePrefix: `correction-${requestId}`,
      allowedMimeTypes: [...HR_PRIVATE_DOCUMENT_MIME_TYPES],
      maxFileSizeBytes: HR_PRIVATE_DOCUMENT_MAX_BYTES,
      validateFileSignature: true,
    });
    const document = await this.correctionDocumentRepository.save(
      this.correctionDocumentRepository.create({
        companyId,
        requestId,
        fileUrl: storedFile.publicPath,
        fileName: storedFile.originalFileName,
        fileType: storedFile.mimeType,
        uploadedByCompanyUserId: actor.companyMembershipId ?? null,
      }),
    );
    return {
      id: document.id,
      file_name: document.fileName,
      file_type: document.fileType,
      uploaded_at: document.uploadedAt,
      file_url: `/api/me/attendance/correction-requests/${requestId}/documents/${document.id}/download`,
    };
  }

  async listMyCorrectionDocuments(actor: AuthenticatedUser, requestId: number) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.correctionRequestRepository.findOne({
      where: { id: requestId, companyId, employeeId },
    });
    if (!request)
      throw new NotFoundException('Attendance correction request not found.');
    const rows = await this.correctionDocumentRepository?.find({
      where: { companyId, requestId },
      order: { uploadedAt: 'ASC' },
    });
    return (rows ?? []).map((document) => ({
      id: document.id,
      file_name: document.fileName,
      file_type: document.fileType,
      uploaded_at: document.uploadedAt,
      file_url: `/api/me/attendance/correction-requests/${requestId}/documents/${document.id}/download`,
    }));
  }

  async downloadMyCorrectionDocument(
    actor: AuthenticatedUser,
    requestId: number,
    documentId: number,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.correctionRequestRepository.findOne({
      where: { id: requestId, companyId, employeeId },
    });
    if (!request)
      throw new NotFoundException('Attendance correction request not found.');
    const document = await this.correctionDocumentRepository?.findOne({
      where: { id: documentId, companyId, requestId },
    });
    if (!document)
      throw new NotFoundException('Attendance correction evidence not found.');
    const buffer = await this.filesService.readManagedFile(document.fileUrl);
    if (!buffer)
      throw new NotFoundException(
        'Attendance correction evidence file was not found.',
      );
    return { buffer, fileName: document.fileName, mimeType: document.fileType };
  }

  async submitMyCorrectionRequest(actor: AuthenticatedUser, id: number) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    return this.correctionRequestRepository.manager
      .transaction(async (manager) => {
        const repository = manager.getRepository(AttendanceCorrectionRequest);
        const request = await repository.findOne({
          where: { id, companyId, employeeId },
          lock: { mode: 'pessimistic_write' },
        });

        if (!request) {
          throw new NotFoundException(
            'Attendance correction request not found.',
          );
        }

        if (!this.isEditableSelfServiceStatus(request.status)) {
          throw new BadRequestException(
            `Cannot submit a request in status '${request.status}'.`,
          );
        }
        const fromStatus = request.status;
        this.assertCorrectionRequestFields(request);

        const policy =
          await this.attendanceCompanyConfigService?.resolveRuntimeDefaults(
            companyId,
            employeeId,
          );
        const today = this.getCurrentDateString();
        this.validateAttendanceRegularization(request, today, policy);

        const configuredStatuses = policy?.regularization_eligible_statuses;
        if (configuredStatuses !== null && configuredStatuses !== undefined) {
          const summary = await manager
            .getRepository(AttendanceDailySummary)
            .findOne({
              where: {
                companyId,
                employeeId,
                attendanceDate: request.attendanceDate,
              },
              select: { attendanceStatus: true },
            });
          const currentStatus = summary?.attendanceStatus ?? 'NO_SUMMARY';
          if (!configuredStatuses.includes(currentStatus)) {
            throw new BadRequestException({
              message:
                'This attendance status is not eligible for regularization under the active policy.',
              attendance_status: currentStatus,
              eligible_statuses: configuredStatuses,
            });
          }
        }

        if (policy?.regularization_evidence_required) {
          const documentCount = await manager
            .getRepository(AttendanceCorrectionDocument)
            .count({ where: { companyId, requestId: request.id } });
          if (documentCount === 0) {
            throw new BadRequestException(
              'Supporting evidence is required by the active attendance regularization policy.',
            );
          }
        }

        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `attendance-regularization-date:${companyId}:${employeeId}:${request.attendanceDate}`,
        ]);

        const duplicate = await repository
          .createQueryBuilder('r')
          .where('r.companyId = :companyId', { companyId })
          .andWhere('r.employeeId = :employeeId', { employeeId })
          .andWhere('r.attendanceDate = :attendanceDate', {
            attendanceDate: request.attendanceDate,
          })
          .andWhere('r.id <> :requestId', { requestId: request.id })
          .andWhere('r.status IN (:...statuses)', {
            statuses: [
              ...SELF_SERVICE_PENDING_STATUSES,
              SelfServiceRequestStatusEnum.APPROVED,
            ],
          })
          .getOne();
        if (duplicate) {
          throw new ConflictException(
            'An active or approved attendance regularization already exists for this date.',
          );
        }

        const lockedPayrollPeriods = (await manager.query(
          `SELECT id FROM payroll_periods
           WHERE company_id = $1 AND $2::date BETWEEN start_date AND end_date
             AND status IN ('INPUT_CLOSED', 'PROCESSING', 'REVIEW', 'APPROVED', 'LOCKED', 'PAID', 'CLOSED')
           LIMIT 1`,
          [companyId, request.attendanceDate],
        )) as unknown as Array<{ id: number }>;
        if (lockedPayrollPeriods.length > 0) {
          throw new ConflictException(
            'Attendance regularization is closed because payroll input has closed for this date.',
          );
        }

        const monthStart = `${request.attendanceDate.slice(0, 7)}-01`;
        const monthEndDay = new Date(
          Date.UTC(
            Number(request.attendanceDate.slice(0, 4)),
            Number(request.attendanceDate.slice(5, 7)),
            0,
          ),
        )
          .getUTCDate()
          .toString()
          .padStart(2, '0');
        const monthEnd = `${request.attendanceDate.slice(0, 7)}-${monthEndDay}`;

        if (policy?.regularization_monthly_request_limit != null) {
          await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
            `attendance-regularization:${companyId}:${employeeId}:${request.attendanceDate.slice(0, 7)}`,
          ]);
          const monthlySubmittedCount = await repository
            .createQueryBuilder('r')
            .where('r.companyId = :companyId', { companyId })
            .andWhere('r.employeeId = :employeeId', { employeeId })
            .andWhere('r.attendanceDate >= :monthStart', { monthStart })
            .andWhere('r.attendanceDate <= :monthEnd', { monthEnd })
            .andWhere('r.submittedAt IS NOT NULL')
            // A resubmitted request was already counted on first submission.
            .andWhere('r.id <> :requestId', { requestId: request.id })
            .getCount();

          if (
            monthlySubmittedCount >= policy.regularization_monthly_request_limit
          ) {
            throw new BadRequestException(
              'The monthly attendance regularization request limit has been reached.',
            );
          }
        }

        const currentSummary = await manager
          .getRepository(AttendanceDailySummary)
          .findOne({
            where: {
              companyId,
              employeeId,
              attendanceDate: request.attendanceDate,
            },
          });
        request.originalSnapshot = currentSummary
          ? {
              summary_id: currentSummary.id,
              attendance_status: currentSummary.attendanceStatus ?? null,
              check_in_at: currentSummary.checkInAt ?? null,
              check_out_at: currentSummary.checkOutAt ?? null,
            }
          : { summary_id: null };

        const submitted = await this.submitSelfServiceRequest(
          manager,
          actor,
          'attendance_correction',
          request,
          fromStatus,
        );
        return {
          data: this.mapCorrectionRequest(
            await repository.save(submitted.request),
          ),
          event: submitted.event,
        };
      })
      .then(({ data, event }) => {
        this.emitTransition(event);
        return data;
      });
  }

  async updateMyCorrectionRequest(
    actor: AuthenticatedUser,
    id: number,
    dto: UpdateAttendanceCorrectionRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.correctionRequestRepository.findOne({
      where: { id, companyId, employeeId },
    });
    if (!request) {
      throw new NotFoundException('Attendance correction request not found.');
    }
    if (!this.isEditableSelfServiceStatus(request.status)) {
      throw new BadRequestException(
        `Cannot edit a request in status '${request.status}'.`,
      );
    }

    if (dto.attendance_date !== undefined) {
      request.attendanceDate = dto.attendance_date;
    }
    if (dto.request_type !== undefined) request.requestType = dto.request_type;
    if (dto.requested_check_in_at !== undefined) {
      request.requestedCheckInAt = dto.requested_check_in_at
        ? new Date(dto.requested_check_in_at)
        : null;
    }
    if (dto.requested_check_out_at !== undefined) {
      request.requestedCheckOutAt = dto.requested_check_out_at
        ? new Date(dto.requested_check_out_at)
        : null;
    }
    if (dto.requested_status !== undefined) {
      request.requestedStatus = dto.requested_status ?? null;
    }
    if (dto.reason !== undefined) request.reason = dto.reason ?? null;
    this.assertCorrectionRequestFields(request);

    const saved = await this.correctionRequestRepository.save(request);
    return this.mapCorrectionRequest(saved);
  }

  /** Each correction type must carry the values it asks to apply. */
  private assertCorrectionRequestFields(request: AttendanceCorrectionRequest) {
    const type = request.requestType;
    const needsCheckIn =
      type === AttendanceCorrectionRequestTypeEnum.CHECK_IN ||
      type === AttendanceCorrectionRequestTypeEnum.CHECK_IN_AND_CHECK_OUT;
    const needsCheckOut =
      type === AttendanceCorrectionRequestTypeEnum.CHECK_OUT ||
      type === AttendanceCorrectionRequestTypeEnum.CHECK_IN_AND_CHECK_OUT;
    if (needsCheckIn && !request.requestedCheckInAt) {
      throw new BadRequestException('A requested check-in time is required.');
    }
    if (needsCheckOut && !request.requestedCheckOutAt) {
      throw new BadRequestException('A requested check-out time is required.');
    }
    if (
      type === AttendanceCorrectionRequestTypeEnum.MISSING_PUNCH &&
      !request.requestedCheckInAt &&
      !request.requestedCheckOutAt
    ) {
      throw new BadRequestException(
        'A missing punch correction needs a check-in or check-out time.',
      );
    }
    if (
      request.requestedStatus &&
      !(Object.values(AttendanceDailyStatusEnum) as string[]).includes(
        request.requestedStatus,
      )
    ) {
      throw new BadRequestException(
        'The requested attendance status is not a valid attendance status.',
      );
    }
    if (
      type === AttendanceCorrectionRequestTypeEnum.STATUS_CORRECTION &&
      !request.requestedStatus?.trim()
    ) {
      throw new BadRequestException(
        'A requested attendance status is required.',
      );
    }
    if (
      request.requestedCheckInAt &&
      request.requestedCheckOutAt &&
      request.requestedCheckOutAt <= request.requestedCheckInAt
    ) {
      throw new BadRequestException(
        'The requested check-out must be after the requested check-in.',
      );
    }
  }

  // ─── Shared submission / cancellation workflow ─────────────────────────────

  private isEditableSelfServiceStatus(status: SelfServiceRequestStatusEnum) {
    return (SELF_SERVICE_EDITABLE_STATUSES as readonly string[]).includes(
      status,
    );
  }

  /**
   * Routes a draft or returned request to its first approval stage, records
   * the history entry and returns the notification to emit after commit.
   */
  private async submitSelfServiceRequest<
    T extends {
      id: number;
      companyId: number;
      employeeId: number;
      status: SelfServiceRequestStatusEnum;
      submittedAt: Date | null;
      managerReviewedByCompanyUserId: number | null;
      managerReviewedAt: Date | null;
      managerReviewComment: string | null;
      reviewedByCompanyUserId: number | null;
      reviewedAt: Date | null;
      reviewComment: string | null;
    },
  >(
    manager: EntityManager,
    actor: AuthenticatedUser,
    kind: SelfServiceRequestKind,
    request: T,
    fromStatus: SelfServiceRequestStatusEnum,
  ) {
    const toStatus = await resolveSubmittedStatus(
      manager,
      request.companyId,
      request.employeeId,
    );
    const resubmitted =
      fromStatus === SelfServiceRequestStatusEnum.RETURNED_FOR_CORRECTION;
    request.status = toStatus;
    request.submittedAt = new Date();
    // A resubmission restarts review from the first stage.
    request.managerReviewedByCompanyUserId = null;
    request.managerReviewedAt = null;
    request.managerReviewComment = null;
    request.reviewedByCompanyUserId = null;
    request.reviewedAt = null;
    request.reviewComment = null;

    await recordSelfServiceApproval(manager, {
      companyId: request.companyId,
      requestKind: kind,
      requestId: request.id,
      stage: 'employee',
      action: resubmitted ? 'resubmitted' : 'submitted',
      fromStatus,
      toStatus,
      actorCompanyUserId: actor.companyMembershipId ?? null,
      actorEmployeeId: request.employeeId,
    });
    const event = new SelfServiceRequestTransitionedEvent(
      request.companyId,
      kind,
      request.id,
      request.employeeId,
      resubmitted ? 'resubmitted' : 'submitted',
      fromStatus,
      toStatus,
      actor.companyMembershipId ?? null,
      null,
    );
    return { request, toStatus, event };
  }

  private emitTransition(event: SelfServiceRequestTransitionedEvent) {
    try {
      this.eventEmitter?.emit(SelfServiceRequestTransitionedEvent.EVENT, event);
    } catch {
      // Notifications must never fail a committed request.
    }
  }

  private async cancelSelfServiceRequest<
    T extends {
      id: number;
      companyId: number;
      employeeId: number;
      status: SelfServiceRequestStatusEnum;
      cancelledAt: Date | null;
    },
  >(
    repository: Repository<T>,
    actor: AuthenticatedUser,
    kind: SelfServiceRequestKind,
    request: T,
  ) {
    if (
      !(SELF_SERVICE_CANCELLABLE_STATUSES as readonly string[]).includes(
        request.status,
      )
    ) {
      throw new BadRequestException(
        `Cannot cancel a request in status '${request.status}'.`,
      );
    }
    const fromStatus = request.status;
    request.status = SelfServiceRequestStatusEnum.CANCELLED;
    request.cancelledAt = new Date();
    return repository.manager.transaction(async (manager) => {
      const saved = await manager
        .getRepository<T>(repository.target)
        .save(request);
      if (fromStatus !== SelfServiceRequestStatusEnum.DRAFT) {
        await recordSelfServiceApproval(manager, {
          companyId: request.companyId,
          requestKind: kind,
          requestId: request.id,
          stage: 'employee',
          action: 'cancelled',
          fromStatus,
          toStatus: SelfServiceRequestStatusEnum.CANCELLED,
          actorCompanyUserId: actor.companyMembershipId ?? null,
          actorEmployeeId: request.employeeId,
        });
      }
      return saved;
    });
  }

  private async loadMyApprovalHistory(
    companyId: number,
    kind: SelfServiceRequestKind,
    requestId: number,
  ) {
    const history = await loadSelfServiceApprovalHistory(
      this.correctionRequestRepository.manager,
      companyId,
      kind,
      [requestId],
    );
    return history.get(requestId) ?? [];
  }

  private validateAttendanceRegularization(
    request: AttendanceCorrectionRequest,
    today: string,
    policy?: {
      regularization_backdate_days?: number | null;
      regularization_reason_required?: boolean;
      regularization_evidence_required?: boolean;
      regularization_eligible_statuses?: string[] | null;
    } | null,
  ) {
    if (request.attendanceDate > today) {
      throw new BadRequestException(
        'Attendance corrections cannot be submitted for a future date.',
      );
    }

    if (policy?.regularization_backdate_days != null) {
      const requested = new Date(`${request.attendanceDate}T00:00:00Z`);
      const current = new Date(`${today}T00:00:00Z`);
      const ageDays = Math.floor(
        (current.getTime() - requested.getTime()) / 86_400_000,
      );
      if (ageDays > policy.regularization_backdate_days) {
        throw new BadRequestException({
          message:
            'The attendance correction is outside the configured backdate window.',
          maximum_backdate_days: policy.regularization_backdate_days,
        });
      }
    }

    if (policy?.regularization_reason_required && !request.reason?.trim()) {
      throw new BadRequestException(
        'A reason is required by the active attendance regularization policy.',
      );
    }
  }

  async cancelMyCorrectionRequest(actor: AuthenticatedUser, id: number) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.correctionRequestRepository.findOne({
      where: { id, companyId, employeeId },
    });

    if (!request) {
      throw new NotFoundException('Attendance correction request not found.');
    }

    const saved = await this.cancelSelfServiceRequest(
      this.correctionRequestRepository,
      actor,
      'attendance_correction',
      request,
    );
    return this.mapCorrectionRequest(saved);
  }

  private mapCorrectionRequest(r: AttendanceCorrectionRequest) {
    return {
      id: r.id,
      employee_id: r.employeeId,
      attendance_date: r.attendanceDate,
      request_type: r.requestType,
      requested_check_in_at: r.requestedCheckInAt,
      requested_check_out_at: r.requestedCheckOutAt,
      requested_status: r.requestedStatus,
      original_snapshot: r.originalSnapshot ?? null,
      reason: r.reason,
      status: r.status,
      submitted_at: r.submittedAt,
      cancelled_at: r.cancelledAt,
      ...this.mapSelfServiceReviewFields(r),
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    };
  }

  private mapSelfServiceReviewFields(r: {
    status: SelfServiceRequestStatusEnum;
    managerReviewedByCompanyUserId: number | null;
    managerReviewedAt: Date | null;
    managerReviewComment: string | null;
    reviewedByCompanyUserId: number | null;
    reviewedAt: Date | null;
    reviewComment: string | null;
  }) {
    return {
      manager_reviewed_by_company_user_id: r.managerReviewedByCompanyUserId,
      manager_reviewed_at: r.managerReviewedAt,
      manager_review_comment: r.managerReviewComment,
      reviewed_by_company_user_id: r.reviewedByCompanyUserId,
      reviewed_at: r.reviewedAt,
      review_comment: r.reviewComment,
      can_edit: this.isEditableSelfServiceStatus(r.status),
      can_cancel: (
        SELF_SERVICE_CANCELLABLE_STATUSES as readonly string[]
      ).includes(r.status),
    };
  }

  // ─── Profile Update Requests ────────────────────────────────────────────────

  async listMyProfileUpdateRequests(
    actor: AuthenticatedUser,
    query: QuerySelfServiceRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const qb = this.profileUpdateRequestRepository
      .createQueryBuilder('r')
      .where('r.companyId = :companyId', { companyId })
      .andWhere('r.employeeId = :employeeId', { employeeId })
      .orderBy('r.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status) {
      qb.andWhere('r.status = :status', { status: query.status });
    }

    const [items, total] = await qb.getManyAndCount();

    return {
      data: items.map((r) => this.mapProfileUpdateRequest(r)),
      meta: this.buildSelfServicePaginationMeta(total, page, limit),
    };
  }

  async getMyProfileUpdateRequest(actor: AuthenticatedUser, id: number) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.profileUpdateRequestRepository.findOne({
      where: { id, companyId, employeeId },
    });

    if (!request) {
      throw new NotFoundException('Profile update request not found.');
    }

    return {
      ...this.mapProfileUpdateRequest(request),
      approval_history: await this.loadMyApprovalHistory(
        companyId,
        'profile_update',
        request.id,
      ),
    };
  }

  async createMyProfileUpdateRequest(
    actor: AuthenticatedUser,
    dto: CreateProfileUpdateRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    await this.assertLegacyEmergencyUpdateAllowed(
      companyId,
      dto.requested_changes,
    );

    const request = this.profileUpdateRequestRepository.create({
      companyId,
      employeeId,
      requestedChanges: dto.requested_changes,
      reason: dto.reason ?? null,
      status: SelfServiceRequestStatusEnum.DRAFT,
    });

    const saved = await this.profileUpdateRequestRepository.save(request);
    return this.mapProfileUpdateRequest(saved);
  }

  async submitMyProfileUpdateRequest(actor: AuthenticatedUser, id: number) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const { data, event } =
      await this.profileUpdateRequestRepository.manager.transaction(
        async (manager) => {
          const repository = manager.getRepository(
            EmployeeProfileUpdateRequest,
          );
          const request = await repository.findOne({
            where: { id, companyId, employeeId },
            lock: { mode: 'pessimistic_write' },
          });

          if (!request) {
            throw new NotFoundException('Profile update request not found.');
          }

          await this.assertLegacyEmergencyUpdateAllowed(
            companyId,
            request.requestedChanges,
          );

          if (!this.isEditableSelfServiceStatus(request.status)) {
            throw new BadRequestException(
              `Cannot submit a request in status '${request.status}'.`,
            );
          }

          const submitted = await this.submitSelfServiceRequest(
            manager,
            actor,
            'profile_update',
            request,
            request.status,
          );
          return {
            data: this.mapProfileUpdateRequest(
              await repository.save(submitted.request),
            ),
            event: submitted.event,
          };
        },
      );
    this.emitTransition(event);
    return data;
  }

  async updateMyProfileUpdateRequest(
    actor: AuthenticatedUser,
    id: number,
    dto: UpdateMyProfileUpdateRequestDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.profileUpdateRequestRepository.findOne({
      where: { id, companyId, employeeId },
    });
    if (!request) {
      throw new NotFoundException('Profile update request not found.');
    }
    if (!this.isEditableSelfServiceStatus(request.status)) {
      throw new BadRequestException(
        `Cannot edit a request in status '${request.status}'.`,
      );
    }
    if (dto.requested_changes !== undefined) {
      await this.assertLegacyEmergencyUpdateAllowed(
        companyId,
        dto.requested_changes,
      );
      request.requestedChanges = dto.requested_changes;
    }
    if (dto.reason !== undefined) request.reason = dto.reason ?? null;
    const saved = await this.profileUpdateRequestRepository.save(request);
    return this.mapProfileUpdateRequest(saved);
  }

  async cancelMyProfileUpdateRequest(actor: AuthenticatedUser, id: number) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);
    const request = await this.profileUpdateRequestRepository.findOne({
      where: { id, companyId, employeeId },
    });

    if (!request) {
      throw new NotFoundException('Profile update request not found.');
    }

    const saved = await this.cancelSelfServiceRequest(
      this.profileUpdateRequestRepository,
      actor,
      'profile_update',
      request,
    );
    return this.mapProfileUpdateRequest(saved);
  }

  private mapProfileUpdateRequest(r: EmployeeProfileUpdateRequest) {
    return {
      id: r.id,
      employee_id: r.employeeId,
      requested_changes: r.requestedChanges,
      reason: r.reason,
      status: r.status,
      submitted_at: r.submittedAt,
      cancelled_at: r.cancelledAt,
      ...this.mapSelfServiceReviewFields(r),
      created_at: r.createdAt,
      updated_at: r.updatedAt,
    };
  }

  private async assertLegacyEmergencyUpdateAllowed(
    companyId: number,
    changes: Record<string, unknown>,
  ) {
    if (
      (changes.emergency_contact_name !== undefined ||
        changes.emergency_contact_phone !== undefined) &&
      !(await this.familyContacts.policy(companyId)).allow_self_service
    ) {
      throw new ForbiddenException(
        'Self-service family contact updates are unavailable.',
      );
    }
  }

  // ─── Manager / Team Attendance ──────────────────────────────────────────────

  async getMyTeamAttendance(
    actor: AuthenticatedUser,
    query: TeamAttendanceQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const accessibleEmployeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);

    if (accessibleEmployeeIds !== null && accessibleEmployeeIds.length === 0) {
      return {
        data: [],
        meta: this.buildSelfServicePaginationMeta(0, page, limit),
      };
    }

    const qb = this.attendanceDailySummaryRepository
      .createQueryBuilder('s')
      .where('s.companyId = :companyId', { companyId })
      .orderBy('s.attendanceDate', 'DESC')
      .addOrderBy('s.employeeId', 'ASC')
      .skip((page - 1) * limit)
      .take(limit);

    if (accessibleEmployeeIds !== null) {
      qb.andWhere('s.employeeId IN (:...employeeIds)', {
        employeeIds: accessibleEmployeeIds,
      });
    }

    if (query.date_from) {
      qb.andWhere('s.attendanceDate >= :dateFrom', {
        dateFrom: query.date_from,
      });
    }
    if (query.date_to) {
      qb.andWhere('s.attendanceDate <= :dateTo', { dateTo: query.date_to });
    }

    const [items, total] = await qb.getManyAndCount();

    return {
      data: items.map((s) => ({
        id: s.id,
        employee_id: s.employeeId,
        attendance_date: s.attendanceDate,
        status: s.attendanceStatus,
        check_in_at: s.checkInAt,
        check_out_at: s.checkOutAt,
        work_minutes: s.workMinutes,
        late_minutes: s.lateMinutes,
        overtime_minutes: s.overtimeMinutes,
        early_departure_minutes: s.earlyDepartureMinutes,
      })),
      meta: this.buildSelfServicePaginationMeta(total, page, limit),
    };
  }

  private buildSelfServicePaginationMeta(
    total: number,
    page: number,
    limit: number,
  ) {
    const totalPages = Math.ceil(total / limit);
    return {
      total,
      count: Math.min(limit, total - (page - 1) * limit),
      limit,
      page,
      total_pages: totalPages,
      has_next_page: page < totalPages,
      has_previous_page: page > 1,
    };
  }

  private ensureCompanyId(actor: AuthenticatedUser): number {
    if (!actor.companyId) {
      throw new ForbiddenException('Active company context is required.');
    }

    return actor.companyId;
  }

  private async getPendingProfileChangeSummary(
    companyId: number,
    employeeId: number,
  ) {
    try {
      return await this.profileChangeRequestsService.getPendingSummary(
        companyId,
        employeeId,
      );
    } catch (error) {
      if (!this.isMissingLegacyProfileChangeTableError(error)) {
        throw error;
      }

      try {
        const count = await this.profileUpdateRequestRepository.count({
          where: {
            companyId,
            employeeId,
            status: In(ACTIVE_PROFILE_UPDATE_REQUEST_STATUSES),
          },
        });

        return {
          has_pending_profile_change: count > 0,
          pending_request_count: count,
        };
      } catch {
        throw new ServiceUnavailableException(
          'Profile change request data is not available. Please complete the self-service profile request setup.',
        );
      }
    }
  }

  private isMissingLegacyProfileChangeTableError(error: unknown) {
    if (!(error instanceof Error)) {
      return false;
    }

    return /relation "profile_change_requests" does not exist/i.test(
      error.message,
    );
  }

  private async findMyEmployeeProfile(
    actor: AuthenticatedUser,
  ): Promise<EmployeeProfileShape | null> {
    const companyId = this.ensureCompanyId(actor);

    try {
      const employee = (await this.employeesService.findMyProfile(
        companyId,
        actor.id,
      )) as EmployeeProfileShape;

      return employee;
    } catch (error) {
      if (error instanceof NotFoundException) {
        return null;
      }

      throw error;
    }
  }

  private async requireMyEmployeeProfile(
    actor: AuthenticatedUser,
  ): Promise<EmployeeProfileShape> {
    const employee = await this.findMyEmployeeProfile(actor);

    if (!employee?.id) {
      throw new NotFoundException(
        'Employee profile not found for the current company user.',
      );
    }

    return employee;
  }

  private async resolveEmployeeId(actor: AuthenticatedUser): Promise<number> {
    if (actor.employeeId) {
      return actor.employeeId;
    }

    const employee = await this.requireMyEmployeeProfile(actor);
    return employee.id!;
  }

  private async findAttendancePunchesForDate(
    companyId: number,
    employeeId: number,
    date: string,
  ): Promise<AttendanceMobilePunch[]> {
    return this.attendanceMobilePunchRepository.find({
      where: {
        companyId,
        employeeId,
        attendanceDate: date,
      },
      order: {
        punchTime: 'ASC',
      },
    });
  }

  private resolvePunchState(
    punches: AttendanceMobilePunch[],
    summary?: { checkInAt?: Date | null; checkOutAt?: Date | null } | null,
  ): 'not_checked_in' | 'checked_in' | 'checked_out' {
    // Rejected punches never count. Pending ones do, matching the duplicate
    // check in AttendanceMobilePunchesService. The daily summary covers
    // biometric/device punches, which are not in the mobile punch table.
    const livePunches = punches.filter(
      (punch) =>
        punch.validationStatus !==
          AttendancePunchValidationStatusEnum.REJECTED &&
        punch.validationStatus !==
          AttendancePunchValidationStatusEnum.OVERRIDE_REJECTED,
    );
    const hasCheckIn =
      livePunches.some(
        (punch) => punch.punchType === AttendancePunchTypeEnum.CHECK_IN,
      ) || Boolean(summary?.checkInAt);
    const hasCheckOut =
      livePunches.some(
        (punch) => punch.punchType === AttendancePunchTypeEnum.CHECK_OUT,
      ) || Boolean(summary?.checkOutAt);

    if (hasCheckOut) return 'checked_out';
    if (hasCheckIn) return 'checked_in';
    return 'not_checked_in';
  }

  private mapPunch(punch: AttendanceMobilePunch) {
    return {
      id: punch.id,
      punch_type: punch.punchType,
      punch_time: punch.punchTime,
      attendance_date: punch.attendanceDate,
      validation_status: punch.validationStatus,
      validation_message: punch.validationMessage,
      branch_id: punch.branchId,
      latitude: punch.latitude,
      longitude: punch.longitude,
      distance_from_geofence_meters: punch.distanceFromGeofenceMeters,
      wifi_ssid: punch.wifiSsid,
      wifi_bssid: punch.wifiBssid,
      ip_address: punch.ipAddress,
      is_override_requested: punch.isOverrideRequested,
      override_reason: punch.overrideReason,
      override_reviewed_at: punch.overrideReviewedAt,
      override_review_note: punch.overrideReviewNote,
      is_processed: punch.isProcessed,
    };
  }

  private mapManager(employee: EmployeeProfileShape | null) {
    if (!employee?.manager) {
      return null;
    }

    const manager = employee.manager;
    return {
      id: manager.id,
      name: [manager.first_name, manager.last_name].filter(Boolean).join(' '),
      profile_photo_url: manager.profile_photo_url ?? null,
    };
  }

  private mapShift(
    shift:
      | {
          id: number;
          name: string;
          code: string;
          startTime: string;
          endTime: string;
          expectedWorkMinutes: number;
          requiresCheckout: boolean;
          allowOvertime: boolean | null;
          crossesMidnight: boolean;
        }
      | null
      | undefined,
  ) {
    if (!shift) {
      return null;
    }

    return {
      id: shift.id,
      name: shift.name,
      code: shift.code,
      start_time: shift.startTime,
      end_time: shift.endTime,
      expected_work_minutes: shift.expectedWorkMinutes,
      requires_checkout: shift.requiresCheckout,
      allow_overtime: shift.allowOvertime,
      crosses_midnight: shift.crossesMidnight,
    };
  }

  private resolveScheduleRange(query: MyScheduleQueryDto) {
    const today = this.getCurrentDateString();
    const fromDate = query.from_date ?? today;
    const days = query.days ?? 7;
    const toDate = query.to_date ?? this.addDays(fromDate, days - 1);

    if (toDate < fromDate) {
      throw new BadRequestException(
        'to_date cannot be earlier than from_date.',
      );
    }

    return { fromDate, toDate };
  }

  private buildDateRange(startDate: string, endDate: string) {
    const dates: string[] = [];
    const start = new Date(`${startDate}T00:00:00.000Z`);
    const end = new Date(`${endDate}T00:00:00.000Z`);

    for (
      let cursor = new Date(start);
      cursor <= end;
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    ) {
      dates.push(cursor.toISOString().slice(0, 10));
    }

    return dates;
  }

  private getCurrentDateString(timezone = this.getSelfServiceTimezone()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());

    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;

    return `${year}-${month}-${day}`;
  }

  private getSelfServiceTimezone() {
    return process.env.DEFAULT_TIMEZONE || 'Africa/Dar_es_Salaam';
  }

  private addDays(baseDate: string, days: number) {
    const next = new Date(`${baseDate}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + days);
    return next.toISOString().slice(0, 10);
  }

  private getFiscalYear(date: string) {
    return String(new Date(`${date}T00:00:00.000Z`).getUTCFullYear());
  }

  private async buildAttendanceStats(
    companyId: number,
    employeeId: number,
    fromDate: string,
    toDate: string,
  ) {
    const raw = await this.attendanceDailySummaryRepository
      .createQueryBuilder('summary')
      .select('COUNT(*)', 'total_days')
      .addSelect(
        `SUM(CASE WHEN summary.attendance_status = :presentStatus THEN 1 ELSE 0 END)`,
        'present_days',
      )
      .addSelect(
        `SUM(CASE WHEN summary.attendance_status = :absentStatus THEN 1 ELSE 0 END)`,
        'absent_days',
      )
      .addSelect(
        `SUM(CASE WHEN summary.attendance_status = :halfDayStatus THEN 1 ELSE 0 END)`,
        'half_days',
      )
      .addSelect(
        `SUM(CASE WHEN summary.attendance_status IN ('LEAVE','SICK_LEAVE','ANNUAL_LEAVE','UNPAID_LEAVE') THEN 1 ELSE 0 END)`,
        'leave_days',
      )
      .addSelect(
        `SUM(CASE WHEN summary.attendance_status = :noShiftStatus THEN 1 ELSE 0 END)`,
        'incomplete_days',
      )
      .addSelect(
        `SUM(CASE WHEN summary.late_minutes > 0 THEN 1 ELSE 0 END)`,
        'late_days',
      )
      .addSelect(
        `SUM(CASE WHEN summary.overtime_minutes > 0 THEN 1 ELSE 0 END)`,
        'overtime_days',
      )
      .where('summary.company_id = :companyId', { companyId })
      .andWhere('summary.employee_id = :employeeId', { employeeId })
      .andWhere('summary.attendance_date >= :fromDate', { fromDate })
      .andWhere('summary.attendance_date <= :toDate', { toDate })
      .setParameters({
        presentStatus: AttendanceDailyStatusEnum.PRESENT,
        absentStatus: AttendanceDailyStatusEnum.ABSENT,
        halfDayStatus: AttendanceDailyStatusEnum.HALF_DAY,
        noShiftStatus: AttendanceDailyStatusEnum.NO_SHIFT_SCHEDULE,
      })
      .getRawOne<{
        total_days: string | null;
        present_days: string | null;
        absent_days: string | null;
        half_days: string | null;
        leave_days: string | null;
        incomplete_days: string | null;
        late_days: string | null;
        overtime_days: string | null;
      }>();

    return {
      from_date: fromDate,
      to_date: toDate,
      total_days: Number(raw?.total_days ?? 0),
      present_days: Number(raw?.present_days ?? 0),
      absent_days: Number(raw?.absent_days ?? 0),
      half_days: Number(raw?.half_days ?? 0),
      leave_days: Number(raw?.leave_days ?? 0),
      incomplete_days: Number(raw?.incomplete_days ?? 0),
      late_days: Number(raw?.late_days ?? 0),
      overtime_days: Number(raw?.overtime_days ?? 0),
    };
  }

  private async buildLeaveCounts(companyId: number, employeeId: number) {
    const rows = await this.leaveRequestRepository
      .createQueryBuilder('leaveRequest')
      .select('leaveRequest.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('leaveRequest.company_id = :companyId', { companyId })
      .andWhere('leaveRequest.employee_id = :employeeId', { employeeId })
      .groupBy('leaveRequest.status')
      .getRawMany<{ status: string; count: string }>();

    const counts = rows.reduce<Record<string, number>>((acc, row) => {
      acc[row.status] = Number(row.count);
      return acc;
    }, {});

    return {
      draft: counts[LeaveStatusEnum.DRAFT] ?? 0,
      submitted: counts[LeaveStatusEnum.SUBMITTED] ?? 0,
      in_review: counts[LeaveStatusEnum.IN_REVIEW] ?? 0,
      pending_department_manager:
        counts[LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER] ?? 0,
      pending_hr: counts[LeaveStatusEnum.PENDING_HR] ?? 0,
      returned_for_correction:
        counts[LeaveStatusEnum.RETURNED_FOR_CORRECTION] ?? 0,
      approved: counts[LeaveStatusEnum.APPROVED] ?? 0,
      rejected: counts[LeaveStatusEnum.REJECTED] ?? 0,
      cancelled: counts[LeaveStatusEnum.CANCELLED] ?? 0,
      pending_total:
        (counts[LeaveStatusEnum.SUBMITTED] ?? 0) +
        (counts[LeaveStatusEnum.IN_REVIEW] ?? 0) +
        (counts[LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER] ?? 0) +
        (counts[LeaveStatusEnum.PENDING_HR] ?? 0) +
        (counts[LeaveStatusEnum.RETURNED_FOR_CORRECTION] ?? 0),
    };
  }

  private async findUpcomingApprovedLeave(
    companyId: number,
    employeeId: number,
    today: string,
  ) {
    const items = await this.leaveRequestRepository
      .createQueryBuilder('leaveRequest')
      .leftJoinAndSelect('leaveRequest.leave_type', 'leaveType')
      .where('leaveRequest.company_id = :companyId', { companyId })
      .andWhere('leaveRequest.employee_id = :employeeId', { employeeId })
      .andWhere('leaveRequest.status = :status', {
        status: LeaveStatusEnum.APPROVED,
      })
      .andWhere('leaveRequest.end_date >= :today', { today })
      .orderBy('leaveRequest.start_date', 'ASC')
      .limit(5)
      .getMany();

    return items.map((item) => ({
      id: item.id,
      leave_no: item.leave_no,
      leave_type: item.leave_type
        ? {
            id: item.leave_type.id,
            name: item.leave_type.name,
            code: item.leave_type.code,
          }
        : null,
      start_date: item.start_date,
      end_date: item.end_date,
      total_days: item.total_days,
      status: item.status,
      approved_at: item.approved_at,
    }));
  }

  private async ensureOwnLeaveRequest(
    companyId: number,
    actor: AuthenticatedUser,
    leaveRequestId: number,
  ) {
    const employeeId = await this.resolveEmployeeId(actor);
    const leaveRequest = await this.leaveRequestRepository.findOne({
      where: {
        id: leaveRequestId,
        company_id: companyId,
      },
      select: ['id', 'employee_id'],
    });

    if (!leaveRequest) {
      throw new NotFoundException('Leave request not found.');
    }

    if (leaveRequest.employee_id !== employeeId) {
      throw new ForbiddenException(
        'You can only manage your own leave requests.',
      );
    }
  }

  private toNumber(value: unknown) {
    if (value === null || value === undefined) {
      return 0;
    }

    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  async checkIn(
    actor: AuthenticatedUser,
    dto: CreateMyAttendancePunchDto,
    requestIp?: string | null,
    userAgent?: string | null,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    const payload: CreateAttendanceMobilePunchDto = {
      ...dto,
      employeeId,
    };

    return this.attendanceMobilePunchesService.checkIn({
      companyId,
      authenticatedEmployeeId: employeeId,
      employeeId,
      dto: payload,
      channel: 'WEB',
      requestIp,
      userAgent,
    });
  }

  async checkOut(
    actor: AuthenticatedUser,
    dto: CreateMyAttendancePunchDto,
    requestIp?: string | null,
    userAgent?: string | null,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    const payload: CreateAttendanceMobilePunchDto = {
      ...dto,
      employeeId,
    };

    return this.attendanceMobilePunchesService.checkOut({
      companyId,
      authenticatedEmployeeId: employeeId,
      employeeId,
      dto: payload,
      channel: 'WEB',
      requestIp,
      userAgent,
    });
  }

  async getAttendanceOverview(
    actor: AuthenticatedUser,
    query: MyAttendanceOverviewQueryDto,
  ) {
    this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    const timezone = this.getSelfServiceTimezone();
    const today = this.getCurrentDateString(timezone);

    const fromDate = query.from_date ?? this.addDays(today, -29);
    const toDate = query.to_date ?? today;

    if (toDate < fromDate) {
      throw new BadRequestException(
        'to_date cannot be earlier than from_date.',
      );
    }

    const [todayAttendance, history, punches, schedule, assignments] =
      await Promise.all([
        this.getTodayAttendance(actor),
        this.getAttendanceHistory(actor, {
          ...query,
          employee_id: employeeId,
          from_date: fromDate,
          to_date: toDate,
          page: query.page ?? 1,
          limit: query.limit ?? 20,
        }),
        this.getAttendancePunches(actor, {
          employeeId,
          fromDate,
          toDate,
          page: 1,
          limit: 50,
        } as AttendanceMobilePunchQueryDto),
        this.getAttendanceSchedule(actor, {
          from_date: fromDate,
          to_date: toDate,
        }),
        this.getAttendanceAssignments(actor, {
          from_date: fromDate,
          to_date: toDate,
        }),
      ]);

    return {
      generated_at: new Date().toISOString(),
      timezone,
      employee_id: employeeId,
      period: {
        from_date: fromDate,
        to_date: toDate,
      },
      today: todayAttendance,
      history,
      punches,
      schedule,
      assignments,
      links: {
        today: '/me/attendance/today',
        history: '/me/attendance/history',
        punches: '/me/attendance/punches',
        schedule: '/me/attendance/schedule',
        assignments: '/me/attendance/assignments',
        check_in: '/me/attendance/check-in',
        check_out: '/me/attendance/check-out',
      },
    };
  }

  async getAttendanceAssignments(
    actor: AuthenticatedUser,
    query: MyAttendanceAssignmentQueryDto,
  ) {
    const companyId = this.ensureCompanyId(actor);
    const employeeId = await this.resolveEmployeeId(actor);

    const today = this.getCurrentDateString();
    const fromDate = query.from_date ?? this.addDays(today, -90);
    const toDate = query.to_date ?? this.addDays(today, 90);

    if (toDate < fromDate) {
      throw new BadRequestException(
        'to_date cannot be earlier than from_date.',
      );
    }

    const shiftScheduleQb = this.shiftScheduleRepository
      .createQueryBuilder('schedule')
      .leftJoinAndSelect('schedule.shift', 'shift')
      .leftJoinAndSelect('schedule.overrideShift', 'overrideShift')
      .leftJoinAndSelect('schedule.holiday', 'holiday')
      .where('schedule.company_id = :companyId', { companyId })
      .andWhere('schedule.employee_id = :employeeId', { employeeId })
      .andWhere('schedule.effective_from <= :toDate', { toDate })
      .andWhere(
        '(schedule.effective_to IS NULL OR schedule.effective_to >= :fromDate)',
        { fromDate },
      )
      .orderBy('schedule.effective_from', 'ASC');

    const shiftAssignmentQb = this.shiftAssignmentRepository
      .createQueryBuilder('assignment')
      .leftJoinAndSelect('assignment.shift', 'shift')
      .leftJoinAndSelect('assignment.rotationGroup', 'rotationGroup')
      .where('assignment.company_id = :companyId', { companyId })
      .andWhere('assignment.employee_id = :employeeId', { employeeId })
      .andWhere('assignment.effective_from <= :toDate', { toDate })
      .andWhere(
        '(assignment.effective_to IS NULL OR assignment.effective_to >= :fromDate)',
        { fromDate },
      )
      .orderBy('assignment.effective_from', 'ASC');

    const timetableAssignmentQb = this.employeeTimetableRepository
      .createQueryBuilder('employeeTimetable')
      .leftJoinAndSelect('employeeTimetable.timetable', 'timetable')
      .leftJoinAndSelect('timetable.days', 'timetableDay')
      .leftJoinAndSelect('timetableDay.defaultShift', 'defaultShift')
      .where('employeeTimetable.company_id = :companyId', { companyId })
      .andWhere('employeeTimetable.employee_id = :employeeId', { employeeId })
      .andWhere('employeeTimetable.effective_from <= :toDate', { toDate })
      .andWhere(
        '(employeeTimetable.effective_to IS NULL OR employeeTimetable.effective_to >= :fromDate)',
        { fromDate },
      )
      .orderBy('employeeTimetable.effective_from', 'ASC');

    if (!query.include_inactive) {
      shiftAssignmentQb.andWhere('assignment.status = :assignmentStatus', {
        assignmentStatus: ShiftAssignmentStatusEnum.ACTIVE,
      });

      timetableAssignmentQb.andWhere('employeeTimetable.status = :status', {
        status: EmployeeTimetableStatusEnum.ACTIVE,
      });
    }

    const [
      shiftSchedules,
      shiftAssignments,
      employeeTimetables,
      defaultTimetables,
    ] = await Promise.all([
      shiftScheduleQb.getMany(),
      shiftAssignmentQb.getMany(),
      timetableAssignmentQb.getMany(),
      this.timetableRepository.find({
        where: {
          companyId,
          isDefault: true,
          status: TimetableStatusEnum.ACTIVE,
        },
        relations: {
          days: {
            defaultShift: true,
          },
        },
        order: {
          id: 'ASC',
          days: {
            dayOfWeek: 'ASC',
          },
        },
      }),
    ]);

    return {
      employee_id: employeeId,
      period: {
        from_date: fromDate,
        to_date: toDate,
      },
      source_priority: [
        {
          priority: 1,
          source: 'shift_schedule',
          description:
            'Manual/specific shift schedule override. This has the highest priority.',
        },
        {
          priority: 2,
          source: 'shift_assignment',
          description:
            'Direct shift assignment. Used when there is no manual schedule override.',
        },
        {
          priority: 3,
          source: 'employee_timetable',
          description:
            'Employee timetable assignment. Used as normal working plan.',
        },
        {
          priority: 4,
          source: 'default_timetable',
          description:
            'Company default timetable. Used when employee has no direct timetable.',
        },
      ],
      shift_schedules: shiftSchedules.map((item) =>
        this.mapShiftScheduleAssignment(item),
      ),
      shift_assignments: shiftAssignments.map((item) =>
        this.mapShiftAssignment(item),
      ),
      employee_timetables: employeeTimetables.map((item) =>
        this.mapEmployeeTimetableAssignment(item),
      ),
      default_timetables: defaultTimetables.map((item) =>
        this.mapDefaultTimetable(item),
      ),
    };
  }

  private async mapResolvedScheduleShift(
    companyId: number,
    schedule: ResolvedAttendanceSchedule,
  ) {
    if (
      !schedule.shiftId &&
      !schedule.scheduleStartAt &&
      !schedule.scheduleEndAt
    )
      return null;
    const shift = schedule.shiftId
      ? await this.shiftRepository.findOne({
          where: { id: schedule.shiftId, companyId },
        })
      : null;
    return {
      id: schedule.shiftId,
      name: shift?.name ?? null,
      code: shift?.code ?? null,
      start_time: this.formatTimeInTimezone(
        schedule.scheduleStartAt,
        schedule.timezone,
      ),
      end_time: this.formatTimeInTimezone(
        schedule.scheduleEndAt,
        schedule.timezone,
      ),
      expected_work_minutes: schedule.expectedWorkMinutes ?? null,
      requires_checkout: schedule.requiresCheckout,
      allow_overtime: schedule.allowOvertime,
      crosses_midnight:
        schedule.scheduleEndAt !== null &&
        formatDateInTimeZone(schedule.scheduleEndAt, schedule.timezone) >
          schedule.scheduleDate,
    };
  }

  private async mapResolvedScheduleTimetable(
    companyId: number,
    timetableId: number | null,
  ) {
    if (!timetableId) {
      return null;
    }

    const timetable = await this.timetableRepository.findOne({
      where: {
        id: timetableId,
        companyId,
      },
    });

    if (timetable) {
      return {
        id: timetable.id,
        name: timetable.name,
        code: timetable.code,
        timezone: timetable.timezone,
      };
    }

    return {
      id: timetableId,
      name: null,
      code: null,
      timezone: null,
    };
  }

  private formatTimeInTimezone(date: Date | null, timezone: string) {
    if (!date) {
      return null;
    }

    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(date);

      const hour = parts.find((part) => part.type === 'hour')?.value ?? '00';
      const minute =
        parts.find((part) => part.type === 'minute')?.value ?? '00';
      const second =
        parts.find((part) => part.type === 'second')?.value ?? '00';

      return `${hour}:${minute}:${second}`;
    } catch {
      return date.toISOString().slice(11, 19);
    }
  }

  private mapShiftScheduleAssignment(item: ShiftSchedule) {
    const effectiveShift = item.overrideShift ?? item.shift ?? null;

    return {
      id: item.id,
      source: 'shift_schedule',
      schedule_date: item.scheduleDate,
      effective_from: item.effectiveFrom,
      effective_to: item.effectiveTo,
      is_off_day: item.isOffDay,
      generated_from_rotation: item.generatedFromRotation,
      remarks: item.remarks,
      shift: this.mapShift(item.shift),
      override_shift: this.mapShift(item.overrideShift),
      effective_shift: this.mapShift(effectiveShift),
      holiday: item.holiday
        ? {
            id: item.holiday.id,
            name: item.holiday.name,
            date: item.holiday.date,
          }
        : null,
      priority: 1,
    };
  }

  private mapShiftAssignment(item: ShiftAssignment) {
    return {
      id: item.id,
      source: 'shift_assignment',
      effective_from: item.effectiveFrom,
      effective_to: item.effectiveTo,
      is_primary: item.isPrimary,
      status: item.status,
      shift: this.mapShift(item.shift),
      rotation_group: item.rotationGroup
        ? {
            id: item.rotationGroup.id,
            name: (item.rotationGroup as { name?: string }).name ?? null,
            code: (item.rotationGroup as { code?: string }).code ?? null,
          }
        : null,
      priority: 2,
    };
  }

  private mapEmployeeTimetableAssignment(item: EmployeeTimetable) {
    return {
      id: item.id,
      source: 'employee_timetable',
      timetable_id: item.timetableId,
      effective_from: item.effectiveFrom,
      effective_to: item.effectiveTo,
      status: item.status,
      timetable: item.timetable
        ? {
            id: item.timetable.id,
            name: item.timetable.name,
            code: item.timetable.code,
            type: item.timetable.timetableType,
            timezone: item.timetable.timezone,
            is_default: item.timetable.isDefault,
            days: this.mapTimetableDays(item.timetable.days ?? []),
          }
        : null,
      priority: 3,
    };
  }

  private mapDefaultTimetable(item: Timetable) {
    return {
      id: item.id,
      source: 'default_timetable',
      name: item.name,
      code: item.code,
      type: item.timetableType,
      timezone: item.timezone,
      is_default: item.isDefault,
      status: item.status,
      days: this.mapTimetableDays(item.days ?? []),
      priority: 4,
    };
  }

  private mapTimetableDays(
    days: Array<{
      id: number;
      dayOfWeek: number;
      isWorkingDay: boolean;
      minimumWorkMinutes: number;
      expectedCheckInTime: string | null;
      expectedCheckOutTime: string | null;
      allowFlexibleTime: boolean;
      flexibleStartFrom: string | null;
      flexibleStartTo: string | null;
      overtimeAllowed: boolean;
      breakRequired: boolean;
      breakMinutes: number;
      defaultShift?: Shift | null;
    }>,
  ) {
    return [...days]
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek)
      .map((day) => ({
        id: day.id,
        day_of_week: day.dayOfWeek,
        day_name: this.getDayName(day.dayOfWeek),
        is_working_day: day.isWorkingDay,
        minimum_work_minutes: day.minimumWorkMinutes,
        expected_check_in_time: day.expectedCheckInTime,
        expected_check_out_time: day.expectedCheckOutTime,
        allow_flexible_time: day.allowFlexibleTime,
        flexible_start_from: day.flexibleStartFrom,
        flexible_start_to: day.flexibleStartTo,
        overtime_allowed: day.overtimeAllowed,
        break_required: day.breakRequired,
        break_minutes: day.breakMinutes,
        default_shift: this.mapShift(day.defaultShift),
      }));
  }

  private getDayName(dayOfWeek: number) {
    const names: Record<number, string> = {
      0: 'Sunday',
      1: 'Monday',
      2: 'Tuesday',
      3: 'Wednesday',
      4: 'Thursday',
      5: 'Friday',
      6: 'Saturday',
    };

    return names[dayOfWeek] ?? `Day ${dayOfWeek}`;
  }
}
