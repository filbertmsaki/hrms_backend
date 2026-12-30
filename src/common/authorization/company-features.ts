import { BadRequestException } from '@nestjs/common';

const FEATURE_CONTROLLERS = {
  'access-control': [
    'AccessDoorsController',
    'AccessGroupsController',
    'AccessOrganizationsController',
    'AccessReconciliationOperationsController',
    'AccessScheduleTemplatesController',
    'AccessWeekPlansController',
    'AttendanceDevicesController',
    'DeviceCommandLogsController',
    'DeviceReconciliationController',
    'DeviceSetupPreviewController',
    'EffectiveAccessController',
    'EmployeeAccessCredentialsController',
    'EmployeeDeviceAccessAuditLogsController',
    'EmployeeDeviceAssignmentsController',
    'HikvisionAttendanceController',
    'HikvisionPeopleCredentialSyncController',
    'HikvisionSyncLogsController',
    'ScheduleDeploymentsController',
    'ScheduleImpactController',
  ],
  activities: [
    'ManagerActivitiesController',
    'ManagerFieldVisitsController',
    'MyDailyActivitiesController',
    'MyFieldVisitsController',
    'WorkActivitiesAdminController',
  ],
  attendance: [
    'AttendanceBusinessTripsController',
    'AttendanceCheckpointsController',
    'AttendanceDeviceSyncLogsController',
    'AttendanceGeofencesController',
    'AttendanceHolidayGroupsController',
    'AttendanceHolidaysController',
    'AttendanceMobilePunchesController',
    'AttendancePoliciesController',
    'AttendanceProcessingController',
    'AttendanceRetentionGovernanceController',
    'AttendanceSchedulePreviewController',
    'AttendanceSetupController',
    'AttendanceWifiNetworksController',
    'AttendanceWorkFromHomeController',
    'EmployeeTimetablesController',
    'EmployeeWorkSchedulesController',
    'ShiftAssignmentsController',
    'ShiftBreaksController',
    'ShiftRotationGroupsController',
    'ShiftRotationRulesController',
    'ShiftSchedulesController',
    'ShiftsController',
    'TimetableDayShiftOptionsController',
    'TimetableDaysController',
    'TimetableHolidayRulesController',
    'TimetableRotationRulesController',
    'TimetableRotationsController',
    'TimetablesController',
  ],
  documents: [
    'ContractSignatoriesController',
    'EmployeeLettersController',
    'EmploymentContractsController',
    'EmploymentLettersController',
    'LetterTemplatesController',
    'LetterVerificationController',
  ],
  'employee-finance': [
    'EmployeeFinanceApplicationsController',
    'EmployeeFinanceDelegationsController',
    'EmployeeFinanceIntegrationsController',
    'EmployeeFinanceLoanReportsController',
    'EmployeeFinanceMigrationController',
    'EmployeeFinanceProductsController',
    'EmployeeFinanceReconciliationController',
    'EmployeeFinanceReportsController',
    'EmployeeFinanceTemplatesController',
    'FinanceEmployeeFinanceController',
    'HrEmployeeFinanceController',
    'ManagementEmployeeFinanceController',
    'ManagerEmployeeFinanceController',
    'MyEmployeeFinanceController',
  ],
  employees: [
    'DefaultAvatarsController',
    'EmployeeFamilyContactsController',
    'EmployeeNumberController',
    'EmployeeStatusChangeController',
    'EmployeesController',
    'EmploymentHistoryController',
    'FamilyContactPolicyController',
    'HrProfileRecordChangesController',
    'MyFamilyContactsController',
    'MyProfileRecordsController',
  ],
  'forms-feedback': [
    'EmployeeFormsFeedbackController',
    'FormsFeedbackController',
  ],
  insights: ['AnalyticsController', 'DashboardsController'],
  kpi: [
    'AchievementController',
    'EvaluationController',
    'KpiAnalyticsController',
    'KpiController',
    'KpiReportController',
    'KpiWorkflowController',
    'ScorecardController',
  ],
  leave: [
    'LeaveAccrualController',
    'LeaveActingAssignmentsController',
    'LeaveCarryForwardController',
    'LeaveCompOffController',
    'LeaveController',
    'LeaveDelegationsController',
    'LeaveEngineController',
    'LeaveExitSettlementsController',
    'LeaveManagementRulesController',
    'LeaveOpeningReviewsController',
    'LeaveOperationsController',
    'LeaveRecalculationController',
    'LeaveReportsController',
    'LeaveSignaturesController',
    'LeaveVerificationController',
    'MyLeaveSignaturesController',
  ],
  movements: ['EmployeeMovementsController'],
  notifications: [
    'AttendanceSyncAlertsController',
    'NotificationsController',
    'NotificationBroadcastController',
  ],
  offboarding: ['OffboardingController'],
  onboarding: [
    'EmployeeInvitationsController',
    'HrLaunchReadinessController',
    'OnboardingController',
  ],
  payroll: [
    'EmployeePayrollComponentsController',
    'EmployeePayrollController',
    'EmployeePayrollEnrollmentsController',
    'EmployeePayrollSourceController',
    'MyFinancePayrollController',
    'PayrollActivationController',
    'PayrollOvertimeRequestsController',
    'PayrollRunsController',
    'PayrollSetupController',
    'PublishedPayslipsController',
  ],
  privacy: [
    'DataProtectionController',
    'LocationPrivacyController',
    'PublicPoliciesAdminController',
    'PublicPoliciesController',
  ],
  probation: ['ProbationController'],
  recruitment: ['RecruitmentController', 'RecruitmentOffersController'],
  'scheduled-reporting': ['ScheduledReportingController'],
  security: ['IdentityAuditController', 'SecurityEventsController'],
  'self-service': [
    'EmployeeSelfServiceApprovalController',
    'EmployeeSelfServiceController',
    'HrProfileChangeRequestsController',
    'MeProfileChangeRequestsController',
  ],
  sms: ['SmsAdminController'],
  structure: [
    'BranchesController',
    'CostCentersController',
    'DepartmentsController',
    'EmployeeGradesController',
    'EmployeePositionsController',
    'PositionsController',
  ],
  team: [
    'HrManagerRecommendationsController',
    'ManagerRecommendationsController',
    'ManagerSelfServiceController',
    'ReviewRecommendationsController',
    'TeamRecommendationsController',
  ],
} as const;

function subfeatureId(controller: string) {
  return controller
    .replace(/Controller$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

const featureByController = new Map(
  Object.entries<readonly string[]>(FEATURE_CONTROLLERS).flatMap(
    ([feature, controllers]) =>
      controllers.map(
        (controller) =>
          [
            controller,
            [feature, feature + '.' + subfeatureId(controller)],
          ] as const,
      ),
  ),
);

export const COMPANY_FEATURE_KEYS = new Set(
  [...featureByController.values()].flat(),
);

export function companyFeatureKeys(
  controller: string,
  route: string,
): readonly string[] {
  const keys = featureByController.get(controller) ?? [];
  if (controller === 'EmployeeSelfServiceController') {
    const module = route.match(
      /\/me\/(attendance|leave|onboarding|offboarding|probation|movements)(?=\/|$)/,
    )?.[1];
    if (module) return [...keys, module];
  }
  return keys;
}

export function readCompanyFeatures(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key, enabled]) =>
        COMPANY_FEATURE_KEYS.has(key) && typeof enabled === 'boolean',
    ),
  );
}

export function validateCompanyFeatures(
  value: Record<string, unknown>,
): Record<string, boolean> {
  const known = readCompanyFeatures(value);
  if (Object.keys(value).length !== Object.keys(known).length)
    throw new BadRequestException('Unknown feature or invalid feature setting');
  return known;
}
