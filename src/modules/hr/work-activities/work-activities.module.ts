import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActionInboxModule } from '../action-inbox/action-inbox.module';
import { AttendanceDailySummary } from '../attendance/processing/entities/attendance-daily-summary.entity';
import { AttendanceBusinessTrip } from '../attendance/processing/entities/attendance-business-trip.entity';
import { AttendanceProcessingModule } from '../attendance/processing/attendance-processing.module';
import { AttendanceModule } from '../attendance/attendance.module';
import { Employee } from '../employees/entities/employee.entity';
import {
  KpiAssignment,
  KpiDefinitionVersion,
  KpiPeriod,
} from '../kpi/kpi.entities';
import { EmployeeDepartmentAssignmentHistory } from '../employees/entities/employee-department-assignment-history.entity';
import { Position } from '../positions/entities/position.entity';
import { EmployeeGrade } from '../grades/entities/employee-grade.entity';
import { Department } from '../departments/entities/department.entity';
import { LeaveRequest } from '../leave/entities/leave-request.entity';
import { HrSharedModule } from '../shared/hr-shared.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { DefaultAvatarsModule } from '../default-avatars/default-avatars.module';
import {
  ActivityCategory,
  ActivityPolicy,
  FieldParty,
} from './entities/activity-config.entities';
import {
  FieldLocationAccessLog,
  WorkActivityAuditLog,
  WorkActivityException,
  WorkActivityPeriodSummary,
} from './entities/analytics.entities';
import {
  DailyActivityEntry,
  DailyActivityEvidence,
  DailyActivityReport,
  DailyActivityComment,
} from './entities/daily-activity.entities';
import {
  FieldFollowUp,
  FieldMobileSyncRequest,
  FieldOpportunity,
  FieldVisit,
  FieldVisitEvidence,
  FieldVisitExpense,
  FieldVisitLocationEvent,
  FieldVisitCommercialPolicy,
  FieldVisitPlan,
  FieldVisitPlanItem,
  FieldVisitCheckoutCorrection,
  FieldVisitAttachment,
} from './entities/field-visit.entities';
import { ManagerActivitiesController } from './controllers/manager-activities.controller';
import { ManagerFieldVisitsController } from './controllers/manager-field-visits.controller';
import { MyDailyActivitiesController } from './controllers/my-daily-activities.controller';
import { MyFieldVisitsCompatController } from './controllers/my-field-visits-compat.controller';
import { MyFieldVisitsController } from './controllers/my-field-visits.controller';
import { WorkActivitiesAdminController } from './controllers/work-activities-admin.controller';
import { ActivityPolicyService } from './services/activity-policy.service';
import { DailyActivityService } from './services/daily-activity.service';
import { FieldLocationEnrichmentService } from './services/field-location-enrichment.service';
import { FieldLocationRetentionService } from './services/field-location-retention.service';
import { FieldMobileSyncService } from './services/field-mobile-sync.service';
import { FieldPartyService } from './services/field-party.service';
import { FieldVisitService } from './services/field-visit.service';
import { WorkActivityAuditService } from './services/work-activity-audit.service';
import { WorkActivityExceptionService } from './services/work-activity-exception.service';
import { WorkActivityInsightsService } from './services/work-activity-insights.service';
import { WorkActivityReminderService } from './services/work-activity-reminder.service';
import { WorkActivityEligibilityService } from './services/work-activity-eligibility.service';
import { WorkActivityReportingService } from './services/work-activity-reporting.service';
import { PlannedCompletedActivityReportService } from './services/planned-completed-activity-report.service';
import { LocationPrivacyModule } from '../location-privacy/location-privacy.module';
import { FilesModule } from '../../files/files.module';

@Module({
  imports: [
    ConfigModule,
    FilesModule,
    TypeOrmModule.forFeature([
      Employee,
      KpiAssignment,
      KpiDefinitionVersion,
      KpiPeriod,
      EmployeeDepartmentAssignmentHistory,
      Department,
      Position,
      EmployeeGrade,
      LeaveRequest,
      AttendanceDailySummary,
      AttendanceBusinessTrip,
      ActivityCategory,
      ActivityPolicy,
      FieldParty,
      DailyActivityReport,
      DailyActivityEntry,
      DailyActivityEvidence,
      DailyActivityComment,
      FieldVisitPlan,
      FieldVisitPlanItem,
      FieldVisitCheckoutCorrection,
      FieldVisitAttachment,
      FieldVisit,
      FieldVisitLocationEvent,
      FieldVisitEvidence,
      FieldOpportunity,
      FieldVisitCommercialPolicy,
      FieldFollowUp,
      FieldVisitExpense,
      FieldMobileSyncRequest,
      WorkActivityPeriodSummary,
      FieldLocationAccessLog,
      WorkActivityAuditLog,
      WorkActivityException,
    ]),
    HrSharedModule,
    ActionInboxModule,
    NotificationsModule,
    DefaultAvatarsModule,
    AttendanceProcessingModule,
    AttendanceModule,
    LocationPrivacyModule,
  ],
  controllers: [
    MyDailyActivitiesController,
    MyFieldVisitsController,
    MyFieldVisitsCompatController,
    ManagerActivitiesController,
    ManagerFieldVisitsController,
    WorkActivitiesAdminController,
  ],
  providers: [
    ActivityPolicyService,
    DailyActivityService,
    FieldPartyService,
    FieldVisitService,
    FieldMobileSyncService,
    FieldLocationRetentionService,
    FieldLocationEnrichmentService,
    WorkActivityAuditService,
    WorkActivityExceptionService,
    WorkActivityInsightsService,
    WorkActivityReminderService,
    WorkActivityEligibilityService,
    WorkActivityReportingService,
    PlannedCompletedActivityReportService,
  ],
  exports: [WorkActivityInsightsService, WorkActivityReportingService],
})
export class WorkActivitiesModule {}
