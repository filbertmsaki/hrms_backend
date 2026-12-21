import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import { NotificationCategoryEnum } from '../../notifications/enums/notification-category.enum';
import { NotificationChannelEnum } from '../../notifications/enums/notification-channel.enum';
import { NotificationPriorityEnum } from '../../notifications/enums/notification-priority.enum';
import { NotificationTypeEnum } from '../../notifications/enums/notification-type.enum';
import {
  CreateNotificationInput,
  NotificationsService,
} from '../../notifications/notifications.service';
import { ActionItem } from '../action-inbox/entities/action-item.entity';
import { ActionItemStatusEnum } from '../action-inbox/enums/action-item-status.enum';
import { ActionItemTypeEnum } from '../action-inbox/enums/action-item-type.enum';
import { AttendanceDailySummary } from '../attendance/processing/entities/attendance-daily-summary.entity';
import { AttendanceDailyStatusEnum } from '../attendance/processing/enums/attendance-daily-status.enum';
import { AttendancePunchStatus } from '../attendance/processing/enums/attendance-status-dimensions.enum';
import { Employee } from '../employees/entities/employee.entity';
import { DailyActivityReport } from '../work-activities/entities/daily-activity.entities';
import { FieldVisit } from '../work-activities/entities/field-visit.entities';
import {
  DailyActivityReportStatusEnum,
  FieldVisitStatusEnum,
} from '../work-activities/enums/work-activity.enums';
import { formatDateOnly } from '../shared/hr.utils';

const HR_ALERT_SCAN_LOCK_KEY = 'hr-alert-scheduler:hourly-scan';
const ATTENDANCE_ALERT_BATCH_SIZE = 200;
// Days re-scanned so summaries recalculated after the first pass still alert.
const ATTENDANCE_ALERT_LOOKBACK_DAYS = Math.max(
  1,
  Number(process.env.ATTENDANCE_ALERT_LOOKBACK_DAYS) || 3,
);
const LATE_STATUSES = [
  AttendanceDailyStatusEnum.LATE,
  AttendanceDailyStatusEnum.LATE_AND_EARLY_DEPARTURE,
];

@Injectable()
export class HrAlertSchedulerService {
  private readonly logger = new Logger(HrAlertSchedulerService.name);

  constructor(
    @InjectRepository(AttendanceDailySummary)
    private readonly attendanceSummaryRepository: Repository<AttendanceDailySummary>,
    @InjectRepository(DailyActivityReport)
    private readonly dailyActivityReportRepository: Repository<DailyActivityReport>,
    @InjectRepository(FieldVisit)
    private readonly fieldVisitRepository: Repository<FieldVisit>,
    @InjectRepository(ActionItem)
    private readonly actionItemRepository: Repository<ActionItem>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    private readonly notificationsService: NotificationsService,
    private readonly advisoryLockService: PostgresAdvisoryLockService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async runHourlyAlertScan(): Promise<void> {
    const { acquired } = await this.advisoryLockService.runWithLock(
      HR_ALERT_SCAN_LOCK_KEY,
      () => this.runAlertSteps(),
    );

    if (!acquired) {
      this.logger.log('Skipped HR alert scan: another worker holds the lock');
    }
  }

  private async runAlertSteps(): Promise<void> {
    await this.runStep('attendance alerts', () => this.scanAttendanceIssues());
    await this.runStep('activity alerts', () =>
      this.scanDailyActivitySubmissions(),
    );
    await this.runStep('field visit alerts', () =>
      this.scanFieldVisitReportPending(),
    );
    await this.runStep('approval overdue alerts', () =>
      this.scanOverdueApprovals(),
    );
  }

  private async scanAttendanceIssues(): Promise<void> {
    // Lateness is final once recorded, so alert on it the same day; absence
    // is only known once the day is over.
    await this.scanAttendanceDate(this.dateDaysAgo(0), LATE_STATUSES);

    for (let days = 1; days <= ATTENDANCE_ALERT_LOOKBACK_DAYS; days++) {
      await this.scanAttendanceDate(this.dateDaysAgo(days), [
        AttendanceDailyStatusEnum.ABSENT,
        ...LATE_STATUSES,
      ]);
    }
    await this.scanMissingPunches(
      this.dateDaysAgo(0),
      this.dateDaysAgo(ATTENDANCE_ALERT_LOOKBACK_DAYS),
    );
  }

  private async scanMissingPunches(today: string, earliest: string) {
    const rows = await this.attendanceSummaryRepository
      .createQueryBuilder('summary')
      .innerJoinAndSelect('summary.employee', 'employee')
      .where('summary.attendance_date BETWEEN :earliest AND :today', {
        earliest,
        today,
      })
      .andWhere('summary.punch_status IN (:...statuses)', {
        statuses: [
          AttendancePunchStatus.MISSING_CHECK_IN,
          AttendancePunchStatus.MISSING_CHECK_OUT,
        ],
      })
      .andWhere('employee.company_user_id IS NOT NULL')
      .getMany();
    for (const row of rows) {
      const missingIn =
        row.punchStatus === AttendancePunchStatus.MISSING_CHECK_IN;
      const eventKey = missingIn
        ? 'attendance.missing_check_in'
        : 'attendance.missing_check_out';
      await this.notify({
        company_id: row.companyId,
        receiver_company_user_id: row.employee.company_user_id!,
        type: NotificationTypeEnum.ATTENDANCE_MISSING,
        category: NotificationCategoryEnum.HR,
        title: missingIn
          ? 'Attendance check-in missing'
          : 'Attendance check-out missing',
        message: `Review the missing punch on ${row.attendanceDate}.`,
        related_module: 'attendance',
        entity_type: 'ATTENDANCE_DAILY_SUMMARY',
        entity_id: row.id,
        action_url: '/dashboard/attendance/attendance-history',
        event_key: eventKey,
        template_code: eventKey,
        dedupe_key: `${eventKey}:${row.id}:${row.employee.company_user_id}`,
        metadata: { attendance_date: row.attendanceDate },
      });
    }
  }

  private async scanAttendanceDate(
    attendanceDate: string,
    statuses: AttendanceDailyStatusEnum[],
  ): Promise<void> {
    let lastId = 0;

    for (;;) {
      const summaries = await this.attendanceSummaryRepository.find({
        where: {
          id: MoreThan(lastId),
          attendanceDate,
          attendanceStatus: In(statuses),
        },
        relations: { employee: true },
        order: { id: 'ASC' },
        take: ATTENDANCE_ALERT_BATCH_SIZE,
      });
      if (!summaries.length) return;

      await this.alertAttendanceSummaries(attendanceDate, summaries);

      if (summaries.length < ATTENDANCE_ALERT_BATCH_SIZE) return;
      lastId = summaries[summaries.length - 1].id;
    }
  }

  private async alertAttendanceSummaries(
    attendanceDate: string,
    summaries: AttendanceDailySummary[],
  ): Promise<void> {
    const managerMap = await this.loadManagers(
      summaries.map((summary) => summary.employee).filter(Boolean),
    );

    for (const summary of summaries) {
      const employee = summary.employee;
      if (!employee?.company_user_id) continue;

      const isAbsent =
        summary.attendanceStatus === String(AttendanceDailyStatusEnum.ABSENT);
      const isHolidayOrOffDay =
        summary.flags?.isHoliday === true || summary.flags?.isOffDay === true;
      if (isAbsent && isHolidayOrOffDay) continue;

      const type = isAbsent
        ? NotificationTypeEnum.ATTENDANCE_MISSING
        : NotificationTypeEnum.ATTENDANCE_LATE;
      const employeeEventKey = isAbsent
        ? 'attendance.missing'
        : 'attendance.late';
      const managerEventKey = isAbsent
        ? 'attendance.manager_missing'
        : 'attendance.manager_late';
      const title = isAbsent ? 'Attendance Missing' : 'Late Attendance';
      const message = isAbsent
        ? `No attendance punch was recorded for ${attendanceDate}.`
        : `Late attendance was recorded for ${attendanceDate}.`;

      await this.notify({
        company_id: summary.companyId,
        receiver_company_user_id: employee.company_user_id,
        type,
        category: NotificationCategoryEnum.HR,
        priority: isAbsent
          ? NotificationPriorityEnum.HIGH
          : NotificationPriorityEnum.MEDIUM,
        title,
        message,
        related_module: 'attendance',
        entity_type: 'ATTENDANCE_DAILY_SUMMARY',
        entity_id: summary.id,
        action_url: '/dashboard/attendance/today',
        channels: [
          NotificationChannelEnum.IN_APP,
          NotificationChannelEnum.EMAIL,
        ],
        dedupe_key: `attendance:${summary.attendanceStatus}:employee:${summary.id}:${employee.company_user_id}`,
        event_key: employeeEventKey,
        template_code: employeeEventKey,
        metadata: {
          action_label: 'Review your attendance',
          attendance_date: attendanceDate,
          attendance_status: summary.attendanceStatus,
          late_minutes: summary.lateMinutes,
          employee_name: this.employeeName(employee),
        },
      });

      const manager = employee.reports_to
        ? managerMap.get(employee.reports_to)
        : null;
      if (!manager?.company_user_id) continue;

      await this.notify({
        company_id: summary.companyId,
        receiver_company_user_id: manager.company_user_id,
        type,
        category: NotificationCategoryEnum.HR,
        priority: isAbsent
          ? NotificationPriorityEnum.HIGH
          : NotificationPriorityEnum.MEDIUM,
        title,
        message: `${this.employeeName(employee)} has ${isAbsent ? 'missing' : 'late'} attendance for ${attendanceDate}.`,
        related_module: 'attendance',
        entity_type: 'ATTENDANCE_DAILY_SUMMARY',
        entity_id: summary.id,
        action_url: '/dashboard/attendance/daily-summaries',
        channels: [
          NotificationChannelEnum.IN_APP,
          NotificationChannelEnum.EMAIL,
        ],
        dedupe_key: `attendance:${summary.attendanceStatus}:manager:${summary.id}:${manager.company_user_id}`,
        event_key: managerEventKey,
        template_code: managerEventKey,
        metadata: {
          action_label: 'Review team attendance',
          attendance_date: attendanceDate,
          attendance_status: summary.attendanceStatus,
          late_minutes: summary.lateMinutes,
          employee_name: this.employeeName(employee),
        },
      });
    }
  }

  private async scanDailyActivitySubmissions(): Promise<void> {
    const fromDate = this.dateDaysAgo(7);
    const toDate = this.dateDaysAgo(1);
    const reports = await this.dailyActivityReportRepository
      .createQueryBuilder('report')
      .where('report.activity_date BETWEEN :fromDate AND :toDate', {
        fromDate,
        toDate,
      })
      .andWhere('report.status IN (:...statuses)', {
        statuses: [
          DailyActivityReportStatusEnum.DRAFT,
          DailyActivityReportStatusEnum.RETURNED_FOR_CORRECTION,
        ],
      })
      .orderBy('report.activity_date', 'DESC')
      .take(200)
      .getMany();

    const employees = await this.loadEmployees(
      reports.map((report) => report.employeeId),
    );

    for (const report of reports) {
      const employee = employees.get(report.employeeId);
      if (employee?.company_user_id) {
        await this.notify({
          company_id: report.companyId,
          receiver_company_user_id: employee.company_user_id,
          type: NotificationTypeEnum.DAILY_ACTIVITY_NOT_SUBMITTED,
          category: NotificationCategoryEnum.HR,
          priority: NotificationPriorityEnum.HIGH,
          title: 'Daily Activity Not Submitted',
          message: `Your daily activity report for ${report.activityDate} is not submitted.`,
          related_module: 'work-activities',
          entity_type: 'DAILY_ACTIVITY_REPORT',
          entity_id: report.id,
          action_url: '/me/daily-activities',
          channels: [
            NotificationChannelEnum.IN_APP,
            NotificationChannelEnum.EMAIL,
          ],
          dedupe_key: `daily-activity:not-submitted:employee:${report.id}:${employee.company_user_id}`,
          metadata: {
            template_code: 'daily_activity.not_submitted',
            activity_date: report.activityDate,
            employee_name: this.employeeName(employee),
          },
        });
      }
    }
  }

  private async scanFieldVisitReportPending(): Promise<void> {
    const cutoff = new Date();
    cutoff.setHours(cutoff.getHours() - 1);

    const visits = await this.fieldVisitRepository
      .createQueryBuilder('visit')
      .where('visit.check_out_at IS NOT NULL')
      .andWhere('visit.check_out_at <= :cutoff', { cutoff })
      .andWhere("(visit.outcome IS NULL OR BTRIM(visit.outcome) = '')")
      .andWhere('visit.status NOT IN (:...excludedStatuses)', {
        excludedStatuses: [
          FieldVisitStatusEnum.CANCELLED,
          FieldVisitStatusEnum.REJECTED,
        ],
      })
      .andWhere('visit.visit_date >= :windowStart', {
        windowStart: this.dateDaysAgo(14),
      })
      .orderBy('visit.check_out_at', 'DESC')
      .take(200)
      .getMany();

    const employees = await this.loadEmployees(
      visits.map((visit) => visit.employeeId),
    );

    for (const visit of visits) {
      const employee = employees.get(visit.employeeId);
      if (employee?.company_user_id) {
        await this.notify({
          company_id: visit.companyId,
          receiver_company_user_id: employee.company_user_id,
          type: NotificationTypeEnum.FIELD_VISIT_REPORT_PENDING,
          category: NotificationCategoryEnum.HR,
          priority: NotificationPriorityEnum.HIGH,
          title: 'Field Visit Report Pending',
          message: `Submit the outcome for field visit ${visit.visitNo}.`,
          related_module: 'field-visits',
          entity_type: 'FIELD_VISIT',
          entity_id: visit.id,
          action_url: '/me/field-visits',
          channels: [
            NotificationChannelEnum.IN_APP,
            NotificationChannelEnum.EMAIL,
          ],
          dedupe_key: `field-visit:report-pending:employee:${visit.id}:${employee.company_user_id}`,
          metadata: {
            template_code: 'field_visit.report_pending',
            visit_no: visit.visitNo,
            visit_date: visit.visitDate,
            employee_name: this.employeeName(employee),
          },
        });
      }

      if (!visit.managerCompanyUserId) continue;
      await this.notify({
        company_id: visit.companyId,
        receiver_company_user_id: visit.managerCompanyUserId,
        type: NotificationTypeEnum.FIELD_VISIT_REPORT_PENDING,
        category: NotificationCategoryEnum.HR,
        priority: NotificationPriorityEnum.MEDIUM,
        title: 'Field Visit Outcome Pending',
        message: `${this.employeeName(employee)} has a field visit outcome pending for ${visit.visitNo}.`,
        related_module: 'field-visits',
        entity_type: 'FIELD_VISIT',
        entity_id: visit.id,
        action_url: '/manager/field-visits',
        channels: [NotificationChannelEnum.IN_APP],
        dedupe_key: `field-visit:report-pending:manager:${visit.id}:${visit.managerCompanyUserId}`,
        metadata: {
          template_code: 'field_visit.manager_report_pending',
          visit_no: visit.visitNo,
          visit_date: visit.visitDate,
          employee_name: this.employeeName(employee),
        },
      });
    }
  }

  private async scanOverdueApprovals(): Promise<void> {
    const today = formatDateOnly(new Date());
    const actionItems = await this.actionItemRepository
      .createQueryBuilder('item')
      .where('item.action_type = :actionType', {
        actionType: ActionItemTypeEnum.APPROVAL,
      })
      .andWhere('item.status IN (:...statuses)', {
        statuses: [ActionItemStatusEnum.OPEN, ActionItemStatusEnum.IN_PROGRESS],
      })
      .andWhere('item.due_at IS NOT NULL')
      .andWhere('item.due_at <= :now', { now: new Date() })
      .orderBy('item.due_at', 'ASC')
      .take(200)
      .getMany();

    for (const item of actionItems) {
      await this.notify({
        company_id: item.companyId,
        receiver_company_user_id: item.assigneeCompanyUserId,
        type: NotificationTypeEnum.APPROVAL_OVERDUE,
        category: NotificationCategoryEnum.HR,
        priority: NotificationPriorityEnum.HIGH,
        title: 'Approval Overdue',
        message: item.description ?? `${item.title} is overdue.`,
        related_module: item.sourceModule,
        entity_type: item.sourceEntityType,
        entity_id: item.sourceEntityId,
        branch_id: item.branchId,
        department_id: item.departmentId,
        action_url: item.actionUrl,
        channels: [
          NotificationChannelEnum.IN_APP,
          NotificationChannelEnum.EMAIL,
        ],
        dedupe_key: `approval:overdue:${item.id}:${item.assigneeCompanyUserId}:${today}`,
        metadata: {
          template_code: 'approval.overdue',
          action_item_id: item.id,
          action_item_title: item.title,
          source_key: item.sourceKey,
          due_at: item.dueAt,
          source_module: item.sourceModule,
        },
      });
    }
  }

  private async loadEmployees(employeeIds: Array<number | null | undefined>) {
    const ids = [...new Set(employeeIds.filter((id) => this.isNumber(id)))];
    if (!ids.length) return new Map<number, Employee>();

    const employees = await this.employeeRepository.findBy({ id: In(ids) });
    return new Map(employees.map((employee) => [employee.id, employee]));
  }

  private async loadManagers(employees: Employee[]) {
    return this.loadEmployees(employees.map((employee) => employee.reports_to));
  }

  private async notify(input: CreateNotificationInput): Promise<void> {
    try {
      await this.notificationsService.createAndPush(input);
    } catch (error) {
      this.logger.error(
        `Failed to send HR alert ${input.dedupe_key ?? input.type}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async runStep(
    label: string,
    handler: () => Promise<void>,
  ): Promise<void> {
    try {
      await handler();
    } catch (error) {
      this.logger.error(
        `Failed to scan ${label}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private employeeName(employee?: Employee | null): string {
    if (!employee) return 'Employee';
    return (
      [employee.first_name, employee.middle_name, employee.last_name]
        .filter(Boolean)
        .join(' ') || employee.employee_no
    );
  }

  private dateDaysAgo(days: number): string {
    const date = new Date();
    date.setDate(date.getDate() - days);
    return formatDateOnly(date);
  }

  private isNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
  }
}
