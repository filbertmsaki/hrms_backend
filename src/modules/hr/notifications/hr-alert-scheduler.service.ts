import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import { AppNotification } from '../../notifications/entities/app-notification.entity';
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
import { formatAttendanceTime } from '../attendance/processing/reports/attendance-report.utils';
import { Employee } from '../employees/entities/employee.entity';
import { DailyActivityReport } from '../work-activities/entities/daily-activity.entities';
import { FieldVisit } from '../work-activities/entities/field-visit.entities';
import {
  DailyActivityReportStatusEnum,
  FieldVisitStatusEnum,
} from '../work-activities/enums/work-activity.enums';
import {
  addDaysToDateOnly,
  formatDateInTimeZone,
  formatDateOnly,
} from '../shared/hr.utils';
import {
  isLinkedToActiveDevice,
  loadActiveAttendanceDeviceLinks,
} from './attendance-alert-device-links';
import { findAttendanceBranchHrRecipients } from './notification-recipient.util';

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
// Lateness can turn a day into a half day or an absence, which hides LATE.
const LATE_OUTCOME_STATUSES = [
  AttendanceDailyStatusEnum.HALF_DAY,
  AttendanceDailyStatusEnum.ABSENT,
];
const MISSING_PUNCH_STATUSES = [
  AttendancePunchStatus.MISSING_CHECK_IN,
  AttendancePunchStatus.MISSING_CHECK_OUT,
];
const NOT_LINKED_REASON = 'Not linked to a device';

type HrAttendanceGroup = {
  companyId: number;
  branchId: number | null;
  attendanceDate: string;
  lines: string[];
};
type HrAttendanceGroups = Map<string, HrAttendanceGroup>;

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
    for (let days = 0; days <= ATTENDANCE_ALERT_LOOKBACK_DAYS; days++) {
      await this.scanLateArrivals(this.dateDaysAgo(days));
    }
    await this.scanMissingAttendance();
  }

  private async scanMissingAttendance(): Promise<void> {
    const now = new Date();
    const today = formatDateInTimeZone(now, 'UTC');
    const earliest = addDaysToDateOnly(
      today,
      -ATTENDANCE_ALERT_LOOKBACK_DAYS - 1,
    );
    const latest = addDaysToDateOnly(today, 1);
    const hrGroups: HrAttendanceGroups = new Map();
    let lastId = 0;

    for (;;) {
      const rows = await this.attendanceSummaryRepository
        .createQueryBuilder('summary')
        .innerJoinAndSelect('summary.employee', 'employee')
        .where('summary.attendanceDate BETWEEN :earliest AND :latest', {
          earliest,
          latest,
        })
        .andWhere('summary.id > :lastId', { lastId })
        .andWhere(
          '(summary.attendanceStatus = :absent OR summary.punchStatus IN (:...statuses))',
          {
            absent: AttendanceDailyStatusEnum.ABSENT,
            statuses: MISSING_PUNCH_STATUSES,
          },
        )
        .orderBy('summary.id', 'ASC')
        .take(ATTENDANCE_ALERT_BATCH_SIZE)
        .getMany();
      if (!rows.length) break;

      const links = await loadActiveAttendanceDeviceLinks(
        this.attendanceSummaryRepository.manager,
        [...new Set(rows.map((row) => row.employeeId))],
      );
      const previouslyAlerted =
        await this.findLegacyMissingAlertSummaries(rows);
      const linkedAbsences: AttendanceDailySummary[] = [];
      for (const row of rows) {
        const localToday = formatDateInTimeZone(now, row.timezone);
        if (
          row.attendanceDate > localToday ||
          row.attendanceDate <
            addDaysToDateOnly(localToday, -ATTENDANCE_ALERT_LOOKBACK_DAYS)
        )
          continue;

        const isAbsent =
          row.attendanceStatus === String(AttendanceDailyStatusEnum.ABSENT);
        const dayEnded = row.attendanceDate < localToday;
        if (
          isAbsent &&
          (!dayEnded ||
            row.flags?.isHoliday === true ||
            row.flags?.isOffDay === true)
        )
          continue;

        const linked = isLinkedToActiveDevice(row, links, now);
        if (dayEnded) {
          this.collectForHr(
            hrGroups,
            row,
            linked ? this.missingAttendanceReason(row) : NOT_LINKED_REASON,
          );
        }
        if (!linked) continue;
        if (!row.employee.company_user_id) continue;
        if (isAbsent) linkedAbsences.push(row);
        else if (!previouslyAlerted.has(row.id)) {
          await this.alertMissingPunch(row, row.employee.company_user_id);
        }
      }
      await this.alertAttendanceSummaries(linkedAbsences, previouslyAlerted);

      if (rows.length < ATTENDANCE_ALERT_BATCH_SIZE) break;
      lastId = rows[rows.length - 1].id;
    }
    for (const group of hrGroups.values()) {
      await this.alertHrAboutAttendance(group, {
        type: NotificationTypeEnum.ATTENDANCE_MISSING,
        title: 'Missing attendance',
        // Keeps the key of the earlier unlinked-only list, so days already
        // sent to HR are updated instead of being announced twice.
        dedupePrefix: 'attendance:unlinked:branch',
      });
    }
  }

  private async findLegacyMissingAlertSummaries(
    rows: AttendanceDailySummary[],
  ) {
    const keys = new Map<string, number>();
    for (const { id, employee } of rows) {
      if (!employee.company_user_id) continue;
      const suffix = `${id}:${employee.company_user_id}`;
      keys.set(`attendance:ABSENT:employee:${suffix}`, id);
      keys.set(`attendance.missing_check_in:${suffix}`, id);
      keys.set(`attendance.missing_check_out:${suffix}`, id);
    }
    const alerted = new Set<number>();
    if (!keys.size) return alerted;
    const notices = await this.attendanceSummaryRepository.manager
      .getRepository(AppNotification)
      .find({
        where: { dedupe_key: In([...keys.keys()]) },
        select: { dedupe_key: true },
      });
    for (const { dedupe_key: key } of notices) {
      const summaryId = key ? keys.get(key) : undefined;
      if (summaryId !== undefined) alerted.add(summaryId);
    }
    return alerted;
  }

  private missingAttendanceEmployeeKey(row: AttendanceDailySummary) {
    return `attendance:missing:employee:${row.employeeId}:${row.attendanceDate}`;
  }

  private async alertMissingPunch(
    row: AttendanceDailySummary,
    receiverId: number,
  ) {
    const missingIn =
      row.punchStatus === AttendancePunchStatus.MISSING_CHECK_IN;
    const eventKey = missingIn
      ? 'attendance.missing_check_in'
      : 'attendance.missing_check_out';
    await this.notify({
      company_id: row.companyId,
      receiver_company_user_id: receiverId,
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
      dedupe_key: this.missingAttendanceEmployeeKey(row),
      metadata: { attendance_date: row.attendanceDate },
    });
  }

  private missingAttendanceReason(row: AttendanceDailySummary) {
    if (row.attendanceStatus === String(AttendanceDailyStatusEnum.ABSENT)) {
      return row.checkInAt
        ? `Counted absent, checked in at ${this.checkInTime(row)}`
        : 'No punches';
    }
    return row.punchStatus === AttendancePunchStatus.MISSING_CHECK_IN
      ? 'Missing check-in'
      : 'Missing check-out';
  }

  private lateArrivalReason(row: AttendanceDailySummary) {
    const outcome =
      row.attendanceStatus === String(AttendanceDailyStatusEnum.ABSENT)
        ? ', counted absent'
        : row.attendanceStatus === String(AttendanceDailyStatusEnum.HALF_DAY)
          ? ', counted half day'
          : '';
    const checkedIn = row.checkInAt
      ? `, checked in at ${this.checkInTime(row)}`
      : '';
    return `${row.lateMinutes} min late${checkedIn}${outcome}`;
  }

  private checkInTime(row: AttendanceDailySummary) {
    return formatAttendanceTime(row.checkInAt, row.timezone).slice(0, 5);
  }

  private collectForHr(
    groups: HrAttendanceGroups,
    row: AttendanceDailySummary,
    reason: string,
  ) {
    const branchId = row.branchId ?? row.employee.primary_branch_id ?? null;
    const key = `${row.companyId}:${branchId}:${row.attendanceDate}`;
    const group = groups.get(key) ?? {
      companyId: row.companyId,
      branchId,
      attendanceDate: row.attendanceDate,
      lines: [],
    };
    group.lines.push(
      `${this.employeeName(row.employee)} (${row.employee.employee_no}) · ${row.attendanceDate} · ${reason}`,
    );
    groups.set(key, group);
  }

  private async alertHrAboutAttendance(
    group: HrAttendanceGroup,
    alert: { type: NotificationTypeEnum; title: string; dedupePrefix: string },
  ) {
    const { companyId, branchId, attendanceDate, lines } = group;
    const manager = this.attendanceSummaryRepository.manager;
    const recipients = await findAttendanceBranchHrRecipients(
      manager,
      companyId,
      branchId,
    );
    const message = lines.join('\n');

    for (const { id, branchName } of recipients) {
      const notice = await this.notify({
        company_id: companyId,
        receiver_company_user_id: id,
        branch_id: branchId,
        type: alert.type,
        category: NotificationCategoryEnum.HR,
        title: `${alert.title} · ${branchName ?? 'Unassigned branch'}`,
        message,
        related_module: 'attendance',
        action_url: '/dashboard/attendance/daily-summaries',
        channels: [NotificationChannelEnum.IN_APP],
        is_mandatory: true,
        dedupe_key: `${alert.dedupePrefix}:${branchId ?? 'none'}:${attendanceDate}`,
        metadata: {
          attendance_date: attendanceDate,
          action_label: 'Review daily attendance',
        },
      });
      // Later scans and recalculation can surface more employees for the same day.
      // Keep one inbox entry and preserve its delivery and read state.
      if (notice && notice.message !== message) {
        await manager
          .getRepository(AppNotification)
          .update(notice.id, { message });
      }
    }
  }

  private async scanLateArrivals(attendanceDate: string): Promise<void> {
    const hrGroups: HrAttendanceGroups = new Map();
    let lastId = 0;

    for (;;) {
      const summaries = await this.attendanceSummaryRepository.find({
        where: [
          {
            id: MoreThan(lastId),
            attendanceDate,
            attendanceStatus: In(LATE_STATUSES),
          },
          {
            id: MoreThan(lastId),
            attendanceDate,
            attendanceStatus: In(LATE_OUTCOME_STATUSES),
            lateMinutes: MoreThan(0),
          },
        ],
        relations: { employee: true },
        order: { id: 'ASC' },
        take: ATTENDANCE_ALERT_BATCH_SIZE,
      });
      if (!summaries.length) break;

      for (const row of summaries) {
        if (row.employee) {
          this.collectForHr(hrGroups, row, this.lateArrivalReason(row));
        }
      }
      // Absences are sent to the employee by the missing attendance scan.
      await this.alertAttendanceSummaries(
        summaries.filter(
          (row) =>
            row.attendanceStatus !== String(AttendanceDailyStatusEnum.ABSENT),
        ),
      );

      if (summaries.length < ATTENDANCE_ALERT_BATCH_SIZE) break;
      lastId = summaries[summaries.length - 1].id;
    }
    for (const group of hrGroups.values()) {
      await this.alertHrAboutAttendance(group, {
        type: NotificationTypeEnum.ATTENDANCE_LATE,
        title: 'Late arrivals',
        dedupePrefix: 'attendance:late:branch',
      });
    }
  }

  private async alertAttendanceSummaries(
    summaries: AttendanceDailySummary[],
    previouslyAlerted?: ReadonlySet<number>,
  ): Promise<void> {
    const managerMap = await this.loadManagers(
      summaries.map((summary) => summary.employee).filter(Boolean),
    );

    for (const summary of summaries) {
      const employee = summary.employee;
      if (!employee?.company_user_id) continue;
      const attendanceDate = summary.attendanceDate;

      const isAbsent =
        summary.attendanceStatus === String(AttendanceDailyStatusEnum.ABSENT);
      // The "no punch" templates are wrong for someone who did check in.
      const absentAfterCheckIn = isAbsent && !!summary.checkInAt;
      // One late alert per day, even if the status later gains an early exit.
      const dedupeStatus = isAbsent
        ? AttendanceDailyStatusEnum.ABSENT
        : AttendanceDailyStatusEnum.LATE;

      const type = isAbsent
        ? NotificationTypeEnum.ATTENDANCE_MISSING
        : NotificationTypeEnum.ATTENDANCE_LATE;
      const employeeEventKey = absentAfterCheckIn
        ? 'attendance.absent_after_check_in'
        : isAbsent
          ? 'attendance.missing'
          : 'attendance.late';
      const managerEventKey = absentAfterCheckIn
        ? 'attendance.manager_absent_after_check_in'
        : isAbsent
          ? 'attendance.manager_missing'
          : 'attendance.manager_late';
      const title = absentAfterCheckIn
        ? 'Day Counted as Absent'
        : isAbsent
          ? 'Attendance Missing'
          : 'Late Attendance';
      const checkInTime = this.checkInTime(summary);
      const message = absentAfterCheckIn
        ? `You checked in at ${checkInTime} on ${attendanceDate}, but the day was counted as absent. If this is incorrect, review your attendance and submit a correction request.`
        : isAbsent
          ? `No attendance punch was recorded for ${attendanceDate}.`
          : `Late attendance was recorded for ${attendanceDate}.`;
      const managerMessage = absentAfterCheckIn
        ? `${this.employeeName(employee)} checked in at ${checkInTime} on ${attendanceDate}, but the day was counted as absent.`
        : `${this.employeeName(employee)} has ${isAbsent ? 'missing' : 'late'} attendance for ${attendanceDate}.`;

      if (!previouslyAlerted?.has(summary.id))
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
          dedupe_key: isAbsent
            ? this.missingAttendanceEmployeeKey(summary)
            : `attendance:${dedupeStatus}:employee:${summary.id}:${employee.company_user_id}`,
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
        message: managerMessage,
        related_module: 'attendance',
        entity_type: 'ATTENDANCE_DAILY_SUMMARY',
        entity_id: summary.id,
        action_url: '/dashboard/attendance/daily-summaries',
        channels: [
          NotificationChannelEnum.IN_APP,
          NotificationChannelEnum.EMAIL,
        ],
        dedupe_key: `attendance:${dedupeStatus}:manager:${summary.id}:${manager.company_user_id}`,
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

  private async notify(input: CreateNotificationInput) {
    try {
      return await this.notificationsService.createAndPush(input);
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
