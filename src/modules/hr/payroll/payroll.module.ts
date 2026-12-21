import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FieldEncryptionStartupCheck } from '../../../common/crypto/field-encryption-startup.service';
import { CompaniesModule } from '../../companies/companies.module';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { CompanyUserPermission } from '../../companies/entities/company-user-permission.entity';
import { NotificationsModule } from '../../notifications/notifications.module';
import { ActionInboxModule } from '../action-inbox/action-inbox.module';
import { Permission } from '../../permissions/entities/permission.entity';
import { Role } from '../../roles/entities/role.entity';
import { AttendanceDailySummary } from '../attendance/processing/entities/attendance-daily-summary.entity';
import { DefaultAvatarsModule } from '../default-avatars/default-avatars.module';
import { EmployeeFinanceModule } from '../employee-finance/employee-finance.module';
import { LeaveModule } from '../leave/leave.module';
import { OffboardingModule } from '../offboarding/offboarding.module';
import { EmployeeCompensationVersion } from '../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeBankAccount } from '../employees/entities/employee-bank-account.entity';
import { Employee } from '../employees/entities/employee.entity';
import { HrSharedModule } from '../shared/hr-shared.module';
import { EmployeePayrollController } from './controllers/employee-payroll.controller';
import { EmployeeDeductionsController } from './controllers/employee-deductions.controller';
import { EmployeePayrollComponentsController } from './controllers/employee-payroll-components.controller';
import { EmployeePayrollEnrollmentsController } from './controllers/employee-payroll-enrollments.controller';
import { MyFinancePayrollController } from './controllers/my-finance-payroll.controller';
import { PayrollActivationController } from './controllers/payroll-activation.controller';
import { PayrollOvertimeRequestsController } from './controllers/payroll-overtime-requests.controller';
import { PayrollSetupController } from './controllers/payroll-setup.controller';
import { PayrollRunsController } from './controllers/payroll-runs.controller';
import { PayrollPaymentBatchController } from './controllers/payroll-payment-batch.controller';
import { PayrollLedgerController } from './controllers/payroll-ledger.controller';
import { OpeningObligationController } from './opening-balances/opening-obligation.controller';
import { OpeningObligationService } from './opening-balances/opening-obligation.service';
import { PublishedPayslipsController } from './controllers/published-payslip.controller';
import { PayslipIssuanceController } from './controllers/payslip-issuance.controller';
import {
  EmployeePayrollEnrollment,
  EmployeePayrollEnrollmentApproval,
  EmployeeStatutoryMembership,
} from './entities/employee-payroll-enrollment.entities';
import { EmployeePayrollProfile } from './entities/employee-payroll-profile.entity';
import { EmployeePayrollSourceController } from './controllers/employee-payroll-source.controller';
import { EmployeePayrollSourceService } from './services/employee-payroll-source.service';
import { EmployeePayrollComponentChange } from './entities/employee-payroll-component.entity';
import { PayrollEnrollmentInputs } from './entities/payroll-enrollment-inputs.entity';
import {
  PayrollAccountingMapping,
  PayrollGlAccount,
} from './entities/payroll-accounting.entities';
import {
  PayrollApprovalLevel,
  PayrollApprovalWorkflow,
} from './entities/payroll-approval.entities';
import { PayrollAuditLog } from './entities/payroll-audit-log.entity';
import {
  PayrollCalendar,
  PayrollPeriod,
} from './entities/payroll-calendar.entities';
import { PayrollOvertimeRequest } from './entities/payroll-overtime-request.entity';
import { PayrollPolicy } from './entities/payroll-policy.entity';
import { PayrollPeriodInput, PayrollRun } from './entities/payroll-run.entity';
import { PayrollSettings } from './entities/payroll-settings.entity';
import { PublishedPayslip } from './entities/published-payslip.entity';
import { SalaryComponent } from './entities/salary-component.entity';
import { SalaryGrade } from './entities/salary-grade.entity';
import { SalaryGradeAdministrationService } from './services/salary-grade-administration.service';
import {
  SalaryStructure,
  SalaryStructureLine,
} from './entities/salary-structure.entities';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
  StatutoryTaxBand,
} from './entities/statutory.entities';
import {
  EmployeePayrollProfileService,
  EmployeeSalaryService,
} from './services/employee-salary.service';
import { EmployeePayrollEnrollmentService } from './services/employee-payroll-enrollment.service';
import { EmployeePayrollComponentsService } from './services/employee-payroll-components.service';
import { EmployeeDeductionsService } from './services/employee-deductions.service';
import { EnrollmentReadinessService } from './services/enrollment-readiness.service';
import { MyFinanceOverviewService } from './services/my-finance-overview.service';
import { FilesModule } from '../../files/files.module';
import { HrDocumentsModule } from '../documents/hr-documents.module';
import { MyPayslipPdfService } from './services/my-payslip-pdf.service';
import { PayrollAccountingService } from './services/payroll-accounting.service';
import { PayrollActivationService } from './services/payroll-activation.service';
import { PayrollAuditService } from './services/payroll-audit.service';
import { PayrollOvertimeRequestService } from './services/payroll-overtime-request.service';
import { PayrollRunService } from './services/payroll-run.service';
import { PayrollProcessingScheduleService } from './services/payroll-processing-schedule.service';
import { PayrollSettlementService } from './services/payroll-settlement.service';
import { PayrollPaymentBatchService } from './services/payroll-payment-batch.service';
import { PayrollLedgerService } from './services/payroll-ledger.service';
import { PayrollWageAdjustmentsService } from './services/payroll-wage-adjustments.service';
import { PayrollArrearsService } from './services/payroll-arrears.service';
import { PayrollAdjustmentJobsService } from './services/payroll-adjustment-jobs.service';
import { PayrollAdjustmentOverviewService } from './services/payroll-adjustment-overview.service';
import { PayrollAdjustmentRemindersService } from './services/payroll-adjustment-reminders.service';
import { PayrollStatutoryCorrectionsService } from './services/payroll-statutory-corrections.service';
import { PayrollArrearsController } from './controllers/payroll-arrears.controller';
import { FinalSettlementPostingService } from './services/final-settlement-posting.service';
import { FinalSettlementService } from './services/final-settlement.service';
import { FinalSettlementReportService } from './services/final-settlement-report.service';
import { FinalSettlementController } from './controllers/final-settlement.controller';
import { PayrollSettingsService } from './services/payroll-settings.service';
import { PayrollSetupStatusService } from './services/payroll-setup-status.service';
import { PublishedPayslipService } from './services/published-payslip.service';
import { PayslipIssuanceService } from './services/payslip-issuance.service';
import { SalaryCatalogService } from './services/salary-catalog.service';
import {
  SalaryStructureResolver,
  SalaryStructuresService,
} from './services/salary-structures.service';
import { StatutoryConfigurationService } from './services/statutory-configuration.service';
import { PayeCertificatesService } from './services/paye-certificates.service';
import { PayeCertificatesController } from './controllers/paye-certificates.controller';
import { OpeningBalanceController } from './opening-balances/opening-balance.controller';
import { OpeningBalanceService } from './opening-balances/opening-balance.service';
import { OpeningBalanceImportService } from './opening-balances/opening-balance-import.service';
import { OpeningBalancePostingService } from './opening-balances/opening-balance-posting.service';
import { OpeningBalanceWorkflowService } from './opening-balances/opening-balance-workflow.service';

/** Every entity the payroll module owns. */
export const PAYROLL_ENTITIES = [
  PayrollSettings,
  PayrollCalendar,
  PayrollPeriod,
  StatutoryScheme,
  StatutorySchemeVersion,
  StatutoryTaxBand,
  SalaryComponent,
  SalaryGrade,
  SalaryStructure,
  SalaryStructureLine,
  PayrollPolicy,
  PayrollGlAccount,
  PayrollAccountingMapping,
  PayrollApprovalWorkflow,
  PayrollApprovalLevel,
  PayrollAuditLog,
  EmployeePayrollProfile,
  EmployeePayrollComponentChange,
  EmployeePayrollEnrollment,
  EmployeePayrollEnrollmentApproval,
  PayrollEnrollmentInputs,
  EmployeeStatutoryMembership,
  PayrollOvertimeRequest,
  PublishedPayslip,
  PayrollRun,
  PayrollPeriodInput,
];

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ...PAYROLL_ENTITIES,
      AttendanceDailySummary,
      CompanyUser,
      CompanyUserPermission,
      EmployeeBankAccount,
      EmployeeCompensationVersion,
      Employee,
      Permission,
      Role,
    ]),
    HrSharedModule,
    CompaniesModule,
    NotificationsModule,
    ActionInboxModule,
    DefaultAvatarsModule,
    EmployeeFinanceModule,
    LeaveModule,
    OffboardingModule,
    FilesModule,
    HrDocumentsModule,
  ],
  controllers: [
    PayrollSetupController,
    EmployeePayrollSourceController,
    EmployeePayrollController,
    EmployeePayrollComponentsController,
    EmployeeDeductionsController,
    PayrollArrearsController,
    FinalSettlementController,
    PayrollOvertimeRequestsController,
    EmployeePayrollEnrollmentsController,
    PayrollActivationController,
    MyFinancePayrollController,
    PublishedPayslipsController,
    PayslipIssuanceController,
    PayrollRunsController,
    PayrollPaymentBatchController,
    OpeningObligationController,
    PayrollLedgerController,
    PayeCertificatesController,
    OpeningBalanceController,
  ],
  providers: [
    EmployeePayrollSourceService,
    FieldEncryptionStartupCheck,
    PayrollAuditService,
    PayrollSettingsService,
    PayrollSetupStatusService,
    StatutoryConfigurationService,
    SalaryCatalogService,
    SalaryGradeAdministrationService,
    SalaryStructureResolver,
    SalaryStructuresService,
    PayrollAccountingService,
    EmployeePayrollProfileService,
    EmployeeSalaryService,
    PayrollOvertimeRequestService,
    EmployeePayrollEnrollmentService,
    EmployeePayrollComponentsService,
    EmployeeDeductionsService,
    PayrollArrearsService,
    PayrollAdjustmentJobsService,
    PayrollAdjustmentOverviewService,
    PayrollAdjustmentRemindersService,
    PayrollStatutoryCorrectionsService,
    PayeCertificatesService,
    EnrollmentReadinessService,
    PayrollActivationService,
    MyFinanceOverviewService,
    MyPayslipPdfService,
    PublishedPayslipService,
    PayslipIssuanceService,
    PayrollRunService,
    PayrollProcessingScheduleService,
    PayrollSettlementService,
    PayrollPaymentBatchService,
    OpeningObligationService,
    PayrollLedgerService,
    PayrollWageAdjustmentsService,
    FinalSettlementPostingService,
    FinalSettlementService,
    FinalSettlementReportService,
    OpeningBalanceService,
    OpeningBalanceImportService,
    OpeningBalancePostingService,
    OpeningBalanceWorkflowService,
  ],
  exports: [
    PayrollAdjustmentJobsService,
    EmployeePayrollProfileService,
    EmployeeSalaryService,
    SalaryStructureResolver,
    StatutoryConfigurationService,
    PayrollRunService,
  ],
})
export class PayrollModule {}
