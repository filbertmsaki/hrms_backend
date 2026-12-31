import { ContractExitModule } from '../contracts/contract-exit.module';
import { EmploymentContractsModule } from '../contracts/employment-contracts.module';
import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FilesModule } from '../../files/files.module';
import { CompaniesModule } from '../../companies/companies.module';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { User } from '../../users/entities/user.entity';
import { UsersModule } from '../../users/users.module';
import { AccessControlAttendanceDevicesModule } from '../../access-control/attendance-devices/attendance-devices.module';
import { EmployeeAccessCredentialsModule } from '../../access-control/employee-access-credentials/employee-access-credentials.module';
import { EmployeeDeviceAssignmentsModule } from '../../access-control/employee-device-assignments/employee-device-assignments.module';
import { Branch } from '../branches/entities/branch.entity';
import { Department } from '../departments/entities/department.entity';
import { DepartmentPosition } from '../departments/entities/department-position.entity';
import { ShiftEngineModule } from '../attendance/shift/shift-engine.module';
import { TimetableEngineModule } from '../attendance/timetable/timetable-engine.module';
import { Position } from '../positions/entities/position.entity';
import { OnboardingModule } from '../onboarding/onboarding.module';
import { ProbationModule } from '../probation/probation.module';
import { HrSharedModule } from '../shared/hr-shared.module';
import { HrLaunchReadinessModule } from '../launch-readiness/hr-launch-readiness.module';
import { EmployeesController } from './employees.controller';
import { AssetRegisterController } from './asset-register.controller';
import { AssetRegisterService } from './asset-register.service';
import { AssetInventoryService } from './asset-inventory.service';
import { EmployeeImportCleanupService } from './import/employee-import-cleanup.service';
import { EmployeeImportOutboxDispatcher } from './import/employee-import-outbox.dispatcher';
import { EmployeeImportProcessor } from './import/employee-import.processor';
import { EMPLOYEE_IMPORT_QUEUE } from './import/employee-import-job.constants';
import { EmployeeImportService } from './import/employee-import.service';
import { EmployeeImportSignInSheetService } from './import/employee-import-sign-in-sheet.service';
import { EmployeeImportBatch } from './import/entities/employee-import-batch.entity';
import { EmployeeImportOutboxEvent } from './import/entities/employee-import-outbox-event.entity';
import { EmployeeImportRow } from './import/entities/employee-import-row.entity';
import { EmployeeAssignmentService } from './employee-assignment.service';
import { EmployeeAccountAccessService } from './employee-account-access.service';
import { EmployeeLifecycleService } from './employee-lifecycle.service';
import { EmployeeNumberController } from './employee-number.controller';
import { EmployeeNumberService } from './employee-number.service';
import { EmployeePermanentDeletionService } from './employee-permanent-deletion.service';
import { EmployeesService } from './employees.service';
import { EmploymentClassificationCronService } from './employment-classification-cron.service';
import { EmploymentClassificationReportService } from './employment-classification-report.service';
import { EmployeeProfileRecordsService } from './employee-profile-records.service';
import { FamilyContactsModule } from './family-contacts.module';
import {
  HrProfileRecordChangesController,
  MyProfileRecordsController,
} from './employee-profile-records.controller';
import { EmployeeProfileRecordChange } from './entities/employee-profile-record-change.entity';
import { EmployeeAddress } from './entities/employee-address.entity';
import { EmployeeBankAccount } from './entities/employee-bank-account.entity';
import { CompanyBank } from './entities/company-bank.entity';
import { EmployeeBranchAssignment } from './entities/employee-branch-assignment.entity';
import { EmployeeContact } from './entities/employee-contact.entity';
import { EmployeeDepartmentAssignmentHistory } from './entities/employee-department-assignment-history.entity';
import { EmployeeDepartment } from './entities/employee-department.entity';
import { EmployeeDocument } from './entities/employee-document.entity';
import { EmployeeExperience } from './entities/employee-experience.entity';
import { EmployeeIdentification } from './entities/employee-identification.entity';
import { EmployeeNumberSequence } from './entities/employee-number-sequence.entity';
import { EmployeeAcademicQualification } from './entities/employee-academic-qualification.entity';
import { EmployeePosition } from './entities/employee-position.entity';
import { EmployeeProfessionalQualification } from './entities/employee-professional-qualification.entity';
import { EmployeeReportingLine } from './entities/employee-reporting-line.entity';
import { EmployeeRelative } from './entities/employee-relative.entity';
import { Employee } from './entities/employee.entity';
import { EmployeeAsset } from './entities/employee-asset.entity';
import { InventoryAsset } from './entities/inventory-asset.entity';
import { AssetCategory } from './entities/asset-category.entity';
import { AssetBatch } from './entities/asset-batch.entity';
import { LeaveModule } from '../leave/leave.module';
import { Shift } from '../attendance/shift/shifts/entities/shift.entity';
import { Timetable } from '../attendance/timetable/timetables/entities/timetable.entity';
import { AttendanceDevice } from '../../access-control/attendance-devices/entities/attendance-device.entity';
import { Role } from '../../roles/entities/role.entity';
import { EmployeeDeviceAssignment } from '../../access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { EmployeeAccessCredential } from '../../access-control/employee-access-credentials/entity/employee-access-credential.entity';
import { DefaultAvatarsModule } from '../default-avatars/default-avatars.module';
import { HikvisionModule } from '../../hikvision/hikvision.module';
import { BranchesModule } from '../branches/branches.module';
import { ConditionalBullModule } from '../../../infrastructure/queues/conditional-bull.module';

@Module({
  imports: [
    ContractExitModule,
    EmploymentContractsModule,
    TypeOrmModule.forFeature([
      Employee,
      EmployeeProfileRecordChange,
      EmployeeAsset,
      InventoryAsset,
      AssetCategory,
      AssetBatch,
      EmployeeDepartment,
      EmployeeDocument,
      EmployeeContact,
      EmployeeAddress,
      EmployeeRelative,
      EmployeeIdentification,
      EmployeeNumberSequence,
      EmployeeBranchAssignment,
      EmployeeDepartmentAssignmentHistory,
      EmployeeReportingLine,
      EmployeeBankAccount,
      CompanyBank,
      EmployeeAcademicQualification,
      EmployeeProfessionalQualification,
      EmployeeExperience,
      EmployeePosition,
      CompanyUser,
      User,
      Branch,
      Department,
      DepartmentPosition,
      Position,
      Shift,
      Timetable,
      AttendanceDevice,
      Role,
      EmployeeImportBatch,
      EmployeeImportOutboxEvent,
      EmployeeImportRow,
      EmployeeDeviceAssignment,
      EmployeeAccessCredential,
    ]),
    ConditionalBullModule.registerQueue(EMPLOYEE_IMPORT_QUEUE),
    FilesModule,
    CompaniesModule,
    UsersModule,
    DefaultAvatarsModule,
    HrSharedModule,
    FamilyContactsModule,
    forwardRef(() => OnboardingModule),
    forwardRef(() => ProbationModule),
    HrLaunchReadinessModule,
    LeaveModule,
    ShiftEngineModule,
    TimetableEngineModule,
    AccessControlAttendanceDevicesModule,
    EmployeeDeviceAssignmentsModule,
    EmployeeAccessCredentialsModule,
    BranchesModule,
    HikvisionModule,
  ],
  controllers: [
    EmployeesController,
    AssetRegisterController,
    EmployeeNumberController,
    MyProfileRecordsController,
    HrProfileRecordChangesController,
  ],
  providers: [
    EmployeesService,
    AssetRegisterService,
    AssetInventoryService,
    EmployeeAccountAccessService,
    EmploymentClassificationCronService,
    EmploymentClassificationReportService,
    EmployeeProfileRecordsService,
    EmployeePermanentDeletionService,
    EmployeeImportService,
    EmployeeImportSignInSheetService,
    EmployeeNumberService,
    EmployeeAssignmentService,
    EmployeeLifecycleService,
    EmployeeImportProcessor,
    EmployeeImportOutboxDispatcher,
    EmployeeImportCleanupService,
  ],
  exports: [
    EmployeeNumberService,
    EmployeesService,
    EmployeeImportService,
    EmployeeAssignmentService,
    EmployeeLifecycleService,
    TypeOrmModule,
  ],
})
export class EmployeesModule {}
