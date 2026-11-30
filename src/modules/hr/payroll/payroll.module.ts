import { FieldEncryptionStartupCheck } from '../../../common/crypto/field-encryption-startup.service';
import { PayrollPaymentObligation } from './entities/payroll-payment-obligation.entities';
import { PayrollObligationService } from './services/payroll-obligation.service';
import { PayrollAttendanceDeductionPolicy } from './entities/payroll-attendance-deduction-policy.entities';
import { PayrollAttendanceDeductionPolicyService } from './services/payroll-attendance-deduction-policy.service';
import { PayrollApprovalWorkflow } from './entities/payroll-approval-workflow.entities';
import { PayrollApprovalWorkflowService } from './services/payroll-approval-workflow.service';
import {
  PayrollOverpaymentRecovery,
  PayrollOverpaymentRecoveryEntry,
} from './entities/payroll-recovery.entities';
import { PayrollRecoveryService } from './services/payroll-recovery.service';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AttendanceHoliday } from '../attendance/holidays/entities/holiday.entity';
import { AttendanceDailySummary } from '../attendance/processing/entities/attendance-daily-summary.entity';
import { EmployeeFinanceModule } from '../employee-finance/employee-finance.module';
import {
  EmployeeFinanceAccount,
  EmployeeFinanceLedgerEntry,
  EmployeeFinancePayrollInstruction,
} from '../employee-finance/entities/employee-finance-account.entities';
import { EmployeeCompensationVersion } from '../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeBankAccount } from '../employees/entities/employee-bank-account.entity';
import { Employee } from '../employees/entities/employee.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Department } from '../departments/entities/department.entity';
import { CostCenter } from '../cost-centers/entities/cost-center.entity';
import { LeaveRequest } from '../leave/entities/leave-request.entity';
import { OffboardingRequest } from '../offboarding/entities/offboarding-request.entity';
import { OffboardingSettlementItem } from '../offboarding/entities/offboarding-settlement-item.entity';
import { HrSharedModule } from '../shared/hr-shared.module';
import { HrDocumentsModule } from '../documents/hr-documents.module';
import { ContractPayrollModule } from '../contracts/contract-payroll.module';
import { TwoFaModule } from '../../auth/2fa/2fa.module';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { CompanyUserPermission } from '../../companies/entities/company-user-permission.entity';
import { Permission } from '../../permissions/entities/permission.entity';
import { NotificationsModule } from '../../notifications/notifications.module';
import { DefaultAvatarsModule } from '../default-avatars/default-avatars.module';
import {
  EmployeePayrollController,
  MyPayslipsController,
  PayrollAccountingController,
  PayrollBankingController,
  PayrollConfigurationController,
  PayrollInputsController,
  PayrollReportsController,
  PayrollRunsController,
  PayrollRecoveriesController,
  PayrollApprovalWorkflowsController,
  PayrollAttendanceDeductionPoliciesController,
  PayrollSourcesController,
  PayslipsController,
} from './controllers/payroll.controllers';
import { PayrollOvertimeRequestsController } from './controllers/payroll-overtime-requests.controller';
import { PayrollOvertimeRequest } from './entities/payroll-overtime-request.entity';
import { PayrollOvertimeRequestService } from './services/payroll-overtime-request.service';
import { EmployeePayrollProfile } from './entities/employee-payroll-profile.entity';
import {
  PayrollAccountingMapping,
  PayrollBonusScheme,
  PayrollCalendar,
  PayrollComponent,
  PayrollGroup,
  PayrollGroupAssignment,
  PayrollLeaveRule,
  PayrollOvertimePolicy,
  PayrollPeriod,
  PayrollSecurityPolicy,
  SalaryStructure,
  SalaryStructureComponent,
  StatutoryRuleVersion,
  StatutoryScheme,
  StatutoryTaxBand,
} from './entities/payroll-configuration.entities';
import {
  EmployeePayrollLineItem,
  EmployeePayrollResult,
  PayrollAuditLog,
  PayrollBankBatch,
  PayrollDeductionShortfall,
  PayrollFinalSettlement,
  PayrollGenerationChallenge,
  PayrollInput,
  PayrollIntegrationConnection,
  PayrollIntegrationSyncJob,
  PayrollIntegrationSyncLog,
  PayrollJournalBatch,
  PayrollPaymentImport,
  PayrollPaymentImportLine,
  PayrollPaymentReconciliation,
  PayrollResultAdjustment,
  PayrollRun,
  PayrollRunApproval,
  PayrollSourceRecord,
  PayrollVarianceResult,
  Payslip,
} from './entities/payroll-run.entities';
import {
  EmployeePayrollCalculationService,
  EmployeePayrollProfileService,
  EmployeeSalaryService,
  PayrollAccountingService,
  PayrollAuditService,
  PayrollBankService,
  PayrollConfigurationService,
  PayrollFinalSettlementService,
  PayrollInputService,
  PayrollProrationService,
  PayrollReconciliationService,
  PayrollReportsService,
  PayrollRunService,
  PayrollSourceService,
  PayslipService,
  ProgressiveTaxService,
  SalaryStructureResolver,
  StatutoryCalculationService,
} from './services/payroll-core.services';

import { PayrollSetupService } from './services/payroll-setup.service';

@Module({
  imports: [
    ContractPayrollModule,
    ConfigModule,
    TypeOrmModule.forFeature([
      EmployeePayrollProfile,
      CompanyUser,
      CompanyUserPermission,
      Permission,
      PayrollComponent,
      SalaryStructure,
      SalaryStructureComponent,
      PayrollCalendar,
      PayrollPeriod,
      PayrollSecurityPolicy,
      PayrollRun,
      PayrollRunApproval,
      PayrollInput,
      EmployeePayrollResult,
      EmployeePayrollLineItem,
      PayrollResultAdjustment,
      PayrollDeductionShortfall,
      PayrollOverpaymentRecovery,
      PayrollApprovalWorkflow,
      PayrollPaymentObligation,
      PayrollAttendanceDeductionPolicy,
      PayrollOverpaymentRecoveryEntry,
      StatutoryScheme,
      StatutoryRuleVersion,
      StatutoryTaxBand,
      Payslip,
      PayrollBankBatch,
      PayrollPaymentImport,
      PayrollPaymentImportLine,
      PayrollAccountingMapping,
      PayrollGroup,
      PayrollGroupAssignment,
      PayrollOvertimePolicy,
      PayrollOvertimeRequest,
      PayrollBonusScheme,
      PayrollLeaveRule,
      PayrollJournalBatch,
      PayrollPaymentReconciliation,
      PayrollSourceRecord,
      PayrollIntegrationConnection,
      PayrollIntegrationSyncJob,
      PayrollIntegrationSyncLog,
      PayrollVarianceResult,
      PayrollFinalSettlement,
      PayrollAuditLog,
      PayrollGenerationChallenge,
      Employee,
      Branch,
      Department,
      CostCenter,
      EmployeeBankAccount,
      EmployeeCompensationVersion,
      AttendanceHoliday,
      AttendanceDailySummary,
      LeaveRequest,
      OffboardingRequest,
      OffboardingSettlementItem,
      EmployeeFinanceAccount,
      EmployeeFinancePayrollInstruction,
      EmployeeFinanceLedgerEntry,
      EmployeePayrollProfile,
    ]),
    HrSharedModule,
    HrDocumentsModule,
    EmployeeFinanceModule,
    TwoFaModule,
    NotificationsModule,
    DefaultAvatarsModule,
  ],
  controllers: [
    PayrollConfigurationController,
    EmployeePayrollController,
    PayrollInputsController,
    PayrollSourcesController,
    PayrollOvertimeRequestsController,
    PayrollRunsController,
    PayrollRecoveriesController,
    PayrollApprovalWorkflowsController,
    PayrollAttendanceDeductionPoliciesController,
    PayslipsController,
    MyPayslipsController,
    PayrollBankingController,
    PayrollAccountingController,
    PayrollReportsController,
  ],
  providers: [
    PayrollSetupService,
    PayrollAuditService,
    SalaryStructureResolver,
    EmployeePayrollProfileService,
    EmployeeSalaryService,
    PayrollConfigurationService,
    PayrollInputService,
    PayrollSourceService,
    PayrollOvertimeRequestService,
    PayrollProrationService,
    ProgressiveTaxService,
    StatutoryCalculationService,
    EmployeePayrollCalculationService,
    PayrollRunService,
    PayslipService,
    PayrollBankService,
    PayrollRecoveryService,
    PayrollApprovalWorkflowService,
    PayrollObligationService,
    FieldEncryptionStartupCheck,
    PayrollAttendanceDeductionPolicyService,
    PayrollAccountingService,
    PayrollReportsService,
    PayrollReconciliationService,
    PayrollFinalSettlementService,
  ],
  exports: [
    EmployeePayrollProfileService,
    PayrollConfigurationService,
    PayrollRunService,
    PayrollReportsService,
    PayrollReconciliationService,
    PayrollFinalSettlementService,
  ],
})
export class PayrollModule {}
