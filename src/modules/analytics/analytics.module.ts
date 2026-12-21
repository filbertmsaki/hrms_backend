import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AttendanceProcessingModule } from '../hr/attendance/processing/attendance-processing.module';
import { EmployeeFinanceModule } from '../hr/employee-finance/employee-finance.module';
import { LeaveModule } from '../hr/leave/leave.module';
import { HrSharedModule } from '../hr/shared/hr-shared.module';
import { WorkActivitiesModule } from '../hr/work-activities/work-activities.module';
import { AnalyticsController } from './controllers/analytics.controller';
import { PayrollReportWorkspaceController } from './controllers/payroll-report-workspace.controller';
import {
  AnalyticsAccessLog,
  AnalyticsAlertRule,
  AnalyticsAttendanceDailyFact,
  AnalyticsChangeEvent,
  AnalyticsDashboardDefinition,
  AnalyticsDashboardWidgetDefinition,
  AnalyticsDataset,
  AnalyticsDateDimension,
  AnalyticsEmployeeFinanceMonthlyFact,
  AnalyticsEmployeeHistoryDimension,
  AnalyticsExportJob,
  AnalyticsGenericFact,
  AnalyticsMetricDefinition,
  AnalyticsPayrollEmployeePeriodFact,
  AnalyticsRefreshCheckpoint,
  AnalyticsReportDefinition,
  AnalyticsSavedReport,
  AnalyticsSnapshotRun,
  AnalyticsWorkforceDailyFact,
  StatutoryReportDefinition,
  StatutoryReportRun,
} from './entities/analytics.entities';
import {
  AnalyticsAlertService,
  AnalyticsAuditService,
  AnalyticsCacheService,
  AnalyticsChangeEventService,
  AnalyticsDashboardService,
  AnalyticsDatasetService,
  AnalyticsDimensionService,
  AnalyticsExportService,
  AnalyticsFreshnessService,
  AnalyticsMetricService,
  AnalyticsOperationalReportService,
  AnalyticsPrivacyService,
  AnalyticsReconciliationService,
  AnalyticsReportService,
  AnalyticsSavedReportService,
  AnalyticsScopeService,
  AnalyticsSnapshotService,
  AnalyticsSourceRegistryService,
  AnalyticsStatutoryReportService,
} from './services/analytics-core.services';
import { StatutoryFilingExportService } from './services/statutory-filing-export.service';
import { PayrollReportWorkspaceService } from './services/payroll-report-workspace.service';

const analyticsEntities = [
  AnalyticsAccessLog,
  AnalyticsAlertRule,
  AnalyticsAttendanceDailyFact,
  AnalyticsChangeEvent,
  AnalyticsDashboardDefinition,
  AnalyticsDashboardWidgetDefinition,
  AnalyticsDataset,
  AnalyticsDateDimension,
  AnalyticsEmployeeFinanceMonthlyFact,
  AnalyticsEmployeeHistoryDimension,
  AnalyticsExportJob,
  AnalyticsGenericFact,
  AnalyticsMetricDefinition,
  AnalyticsPayrollEmployeePeriodFact,
  AnalyticsRefreshCheckpoint,
  AnalyticsReportDefinition,
  AnalyticsSavedReport,
  AnalyticsSnapshotRun,
  AnalyticsWorkforceDailyFact,
  StatutoryReportDefinition,
  StatutoryReportRun,
];

@Module({
  imports: [
    ConfigModule,
    HrSharedModule,
    AttendanceProcessingModule,
    EmployeeFinanceModule,
    LeaveModule,
    WorkActivitiesModule,
    TypeOrmModule.forFeature(analyticsEntities),
  ],
  controllers: [AnalyticsController, PayrollReportWorkspaceController],
  providers: [
    AnalyticsAlertService,
    AnalyticsAuditService,
    AnalyticsCacheService,
    AnalyticsChangeEventService,
    AnalyticsDashboardService,
    AnalyticsDatasetService,
    AnalyticsDimensionService,
    AnalyticsExportService,
    AnalyticsFreshnessService,
    AnalyticsMetricService,
    AnalyticsOperationalReportService,
    AnalyticsPrivacyService,
    AnalyticsReconciliationService,
    AnalyticsReportService,
    AnalyticsSavedReportService,
    AnalyticsScopeService,
    AnalyticsSnapshotService,
    AnalyticsSourceRegistryService,
    AnalyticsStatutoryReportService,
    StatutoryFilingExportService,
    PayrollReportWorkspaceService,
  ],
  exports: [
    AnalyticsDashboardService,
    AnalyticsDatasetService,
    AnalyticsMetricService,
    AnalyticsOperationalReportService,
    AnalyticsSnapshotService,
    AnalyticsSourceRegistryService,
  ],
})
export class AnalyticsModule {}
