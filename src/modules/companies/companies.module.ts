import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { Permission } from '../permissions/entities/permission.entity';
import { Role } from '../roles/entities/role.entity';
import { User } from '../users/entities/user.entity';
import { AttendanceDevice } from '../access-control/attendance-devices/entities/attendance-device.entity';
import { AttendancePolicy } from '../hr/attendance/policies/entities/attendance-policy.entity';
import { Timetable } from '../hr/attendance/timetable/timetables/entities/timetable.entity';
import { Branch } from '../hr/branches/entities/branch.entity';
import { Department } from '../hr/departments/entities/department.entity';
import { Employee } from '../hr/employees/entities/employee.entity';
import { Company } from './entities/company.entity';
import { CompanyUser } from './entities/company-user.entity';
import { CompanyUserPermission } from './entities/company-user-permission.entity';
import { CompanyUserRole } from './entities/company-user-role.entity';
import { CompaniesService } from './companies.service';
import { CompaniesController } from './companies.controller';
import { DefaultAvatarsModule } from '../hr/default-avatars/default-avatars.module';
import { ScheduledReportingModule } from '../scheduled-reporting/scheduled-reporting.module';
import { OrganizationAccessGuard } from './organization-access.guard';
import { OrganizationWorkforceReportService } from './organization-workforce-report.service';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';
import { HrSharedModule } from '../hr/shared/hr-shared.module';
import { CentralHrController } from './central-hr.controller';
import { CentralHrService } from './central-hr.service';
import { CentralHrTemplatesService } from './central-hr-templates.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Company,
      CompanyUser,
      CompanyUserRole,
      CompanyUserPermission,
      User,
      Role,
      Permission,
      Branch,
      Department,
      Employee,
      AttendancePolicy,
      Timetable,
      AttendanceDevice,
    ]),
    DefaultAvatarsModule,
    HrSharedModule,
    ScheduledReportingModule,
  ],
  controllers: [
    CompaniesController,
    OrganizationsController,
    CentralHrController,
  ],
  providers: [
    CompaniesService,
    TenantGuard,
    OrganizationsService,
    OrganizationAccessGuard,
    OrganizationWorkforceReportService,
    CentralHrService,
    CentralHrTemplatesService,
  ],
  exports: [
    CompaniesService,
    OrganizationsService,
    OrganizationAccessGuard,
    OrganizationWorkforceReportService,
    TypeOrmModule,
  ],
})
export class CompaniesModule {}
