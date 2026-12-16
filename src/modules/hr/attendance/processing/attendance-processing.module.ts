import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Company } from '../../../companies/entities/company.entity';
import { HikvisionAttendanceLog } from '../../../hikvision/entities/hikvision-attendance-log.entity';
import { AttendanceHoliday } from '../holidays/entities/holiday.entity';
import { AttendanceDevice } from '../../../access-control/attendance-devices/entities/attendance-device.entity';
import { EmployeeDeviceAssignment } from '../../../access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { LeaveRequest } from '../../leave/entities/leave-request.entity';
import { LeaveType } from '../../leave/entities/leave-type.entity';
import { LeaveModule } from '../../leave/leave.module';
import { HrSharedModule } from '../../shared/hr-shared.module';
import { ShiftAssignment } from '../shift/shift-assignments/entities/shift-assignment.entity';
import { ShiftBreak } from '../shift/shift-breaks/entities/shift-break.entity';
import { ShiftRotationGroup } from '../shift/shift-rotation-groups/entities/shift-rotation-group.entity';
import { ShiftRotationRule } from '../shift/shift-rotation-rules/entities/shift-rotation-rule.entity';
import { ShiftSchedule } from '../shift/shift-schedules/entities/shift-schedule.entity';
import { Shift } from '../shift/shifts/entities/shift.entity';
import { AttendancePolicy } from '../policies/entities/attendance-policy.entity';
import { AttendanceCheckpoint } from '../checkpoints/entities/attendance-checkpoint.entity';
import { EmployeeTimetable } from '../timetable/employee-timetables/entities/employee-timetable.entity';
import { TimetableHolidayRule } from '../timetable/timetable-holiday-rules/entities/timetable-holiday-rule.entity';
import { TimetableRotation } from '../timetable/timetable-rotations/entities/timetable-rotation.entity';
import { TimetableRotationRule } from '../timetable/timetable-rotation-rules/entities/timetable-rotation-rule.entity';
import { Timetable } from '../timetable/timetables/entities/timetable.entity';
import { TimetableDay } from '../timetable/timetable-days/entities/timetable-day.entity';
import { TimetableDayShiftOption } from '../timetable/timetable-days/entities/timetable-day-shift-option.entity';
import { EmployeeWorkSchedule } from '../schedules/entities/employee-work-schedule.entity';
import { OfficialDutyAssignment } from '../../official-duty/entities/official-duty-assignment.entity';
import { AttendanceDailySummaryAdjustment } from './entities/attendance-daily-summary-adjustment.entity';
import { AttendanceDailySummary } from './entities/attendance-daily-summary.entity';
import { AttendanceProcessingException } from './entities/attendance-processing-exception.entity';
import { AttendanceProcessedEvent } from './entities/attendance-processed-event.entity';
import { AttendanceRecalculationJob } from './entities/attendance-recalculation-job.entity';
import { EmployeeDeviceIdentity } from './entities/employee-device-identity.entity';
import { AttendanceMobilePunch } from '../mobile-punches/entities/attendance-mobile-punch.entity';
import { AttendanceLocationAccessLog } from '../mobile-punches/entities/attendance-location-access-log.entity';
import { AttendanceBusinessTripsController } from './attendance-business-trips.controller';
import { AttendanceBusinessTripsService } from './attendance-business-trips.service';
import { AttendanceEventDirectionResolverService } from './attendance-event-direction-resolver.service';
import { AttendanceEventIngestionService } from './attendance-event-ingestion.service';
import { AttendanceProcessingController } from './attendance-processing.controller';
import { AttendanceEmployeeResolverService } from './attendance-employee-resolver.service';
import { AttendanceProcessingExceptionsService } from './attendance-processing-exceptions.service';
import { AttendanceScheduleResolverService } from './attendance-schedule-resolver.service';
import { WorkforceConfigurationVersionsService } from './workforce-configuration-versions.service';
import { WorkforceConfigurationVersionsController } from './workforce-configuration-versions.controller';
import { WorkforceWorkingTimeController } from './workforce-working-time.controller';
import { WorkforceOverridesService } from './workforce-overrides.service';
import { WorkforceOrganizationService } from './workforce-organization.service';
import { AttendanceDailySummaryService } from './attendance-daily-summary.service';
import { AttendanceProcessingService } from './attendance-processing.service';
import { AttendanceRecalculationService } from './attendance-recalculation.service';
import { AttendanceExemptionService } from './attendance-exemption.service';
import { AttendanceProcessingCronService } from './attendance-processing-cron.service';
import { AttendanceCleanupSettingsService } from './attendance-cleanup-settings.service';
import { AttendanceAuxiliaryCleanupService } from './attendance-auxiliary-cleanup.service';
import { AttendanceCleanupMonitorService } from './attendance-cleanup-monitor.service';
import { AttendanceTempScanCleanupService } from './attendance-temp-scan-cleanup.service';
import { TimetableScheduleGenerationService } from './timetable-schedule-generation.service';
import { AttendanceCompanyConfigService } from '../shared/attendance-company-config.service';
import { AttendanceReportCsvService } from './reports/attendance-report-csv.service';
import { AttendanceReportPdfService } from './reports/attendance-report-pdf.service';
import { AttendanceReportPreflightService } from './reports/attendance-report-preflight.service';
import { AttendanceReportService } from './reports/attendance-report.service';
import { AttendanceReportXlsxService } from './reports/attendance-report-xlsx.service';
import { HikvisionModule } from '../../../hikvision/hikvision.module';
import { PostgresAdvisoryLockService } from '../../../../common/database/postgres-advisory-lock.service';
import { AttendanceRawLogRetentionService } from './attendance-raw-log-retention.service';
import { AttendanceDataRetentionHold } from './entities/attendance-data-retention-hold.entity';
import { AttendanceRetentionPurgeApproval } from './entities/attendance-retention-purge-approval.entity';
import { AttendanceRetentionGovernanceController } from './attendance-retention-governance.controller';
import { AttendanceRetentionGovernanceService } from './attendance-retention-governance.service';
import { AttendanceLocationRetentionService } from './attendance-location-retention.service';
import { FieldVisitLocationEvent } from '../../work-activities/entities/field-visit.entities';
import { AttendancePeriodsController } from './attendance-periods.controller';
import { AttendancePeriodsService } from './attendance-periods.service';
import { AttendancePunchImportService } from './attendance-punch-import.service';
import { AttendanceReviewQueueController } from './attendance-review-queue.controller';
import { AttendanceReviewQueueService } from './attendance-review-queue.service';
import { AttendanceScheduleCalendarController } from './attendance-schedule-calendar.controller';
import { AttendanceScheduleCalendarService } from './attendance-schedule-calendar.service';
import { AttendanceScopeAssignmentsService } from './attendance-scope-assignments.service';
import { AttendanceScopeAssignmentsController } from './attendance-scope-assignments.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CompanyUser,
      Company,
      Employee,
      AttendanceDevice,
      AttendanceHoliday,
      AttendancePolicy,
      AttendanceCheckpoint,
      LeaveRequest,
      LeaveType,
      HikvisionAttendanceLog,
      Shift,
      ShiftAssignment,
      ShiftBreak,
      ShiftSchedule,
      ShiftRotationGroup,
      ShiftRotationRule,
      Timetable,
      EmployeeTimetable,
      TimetableDay,
      TimetableDayShiftOption,
      EmployeeWorkSchedule,
      TimetableHolidayRule,
      TimetableRotation,
      TimetableRotationRule,
      EmployeeDeviceAssignment,
      EmployeeDeviceIdentity,
      AttendanceMobilePunch,
      AttendanceLocationAccessLog,
      FieldVisitLocationEvent,
      AttendanceProcessedEvent,
      AttendanceProcessingException,
      AttendanceDailySummary,
      AttendanceDailySummaryAdjustment,
      AttendanceRecalculationJob,
      OfficialDutyAssignment,
      AttendanceDataRetentionHold,
      AttendanceRetentionPurgeApproval,
    ]),
    HrSharedModule,
    forwardRef(() => LeaveModule),
    forwardRef(() => HikvisionModule),
  ],
  controllers: [
    AttendanceProcessingController,
    AttendanceBusinessTripsController,
    AttendanceRetentionGovernanceController,
    AttendancePeriodsController,
    AttendanceReviewQueueController,
    AttendanceScheduleCalendarController,
    AttendanceScopeAssignmentsController,
    WorkforceConfigurationVersionsController,
    WorkforceWorkingTimeController,
  ],
  providers: [
    AttendanceBusinessTripsService,
    AttendanceEventDirectionResolverService,
    AttendanceEventIngestionService,
    AttendanceEmployeeResolverService,
    AttendanceProcessingExceptionsService,
    AttendanceScheduleResolverService,
    WorkforceConfigurationVersionsService,
    WorkforceOverridesService,
    WorkforceOrganizationService,
    AttendanceDailySummaryService,
    TimetableScheduleGenerationService,
    AttendanceProcessingService,
    AttendanceRecalculationService,
    AttendanceExemptionService,
    AttendanceProcessingCronService,
    AttendanceCleanupSettingsService,
    AttendanceAuxiliaryCleanupService,
    AttendanceCleanupMonitorService,
    AttendanceTempScanCleanupService,
    AttendanceRawLogRetentionService,
    AttendanceLocationRetentionService,
    AttendanceRetentionGovernanceService,
    AttendancePeriodsService,
    AttendancePunchImportService,
    AttendanceReviewQueueService,
    AttendanceScheduleCalendarService,
    AttendanceScopeAssignmentsService,
    AttendanceCompanyConfigService,
    AttendanceReportCsvService,
    AttendanceReportPdfService,
    AttendanceReportService,
    AttendanceReportXlsxService,
    AttendanceReportPreflightService,
    PostgresAdvisoryLockService,
  ],
  exports: [
    AttendanceBusinessTripsService,
    AttendanceRetentionGovernanceService,
    AttendanceEventDirectionResolverService,
    AttendanceEventIngestionService,
    AttendanceProcessingExceptionsService,
    AttendanceScheduleResolverService,
    AttendanceProcessingService,
    AttendanceDailySummaryService,
    AttendanceRecalculationService,
    AttendanceReportPreflightService,
    PostgresAdvisoryLockService,
    WorkforceConfigurationVersionsService,
    TypeOrmModule,
  ],
})
export class AttendanceProcessingModule {}
