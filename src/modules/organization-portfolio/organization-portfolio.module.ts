import { Module } from '@nestjs/common';
import { PostgresAdvisoryLockService } from '../../common/database/postgres-advisory-lock.service';
import { CompaniesModule } from '../companies/companies.module';
import { FilesModule } from '../files/files.module';
import { EmployeesModule } from '../hr/employees/employees.module';
import { LeaveModule } from '../hr/leave/leave.module';
import { OrganizationOperationalSettings } from './organization-operational-settings.service';
import { OrganizationEmployeeIntake } from './organization-employee-intake.service';
import { OrganizationPortfolioAccess } from './organization-portfolio-access.service';
import { OrganizationPortfolioReports } from './organization-portfolio-reports.service';
import {
  CompanyFinanceReportApprovalController,
  OrganizationPortfolioController,
} from './organization-portfolio.controller';
import { OrganizationReportSchedules } from './organization-report-schedules.service';

@Module({
  imports: [CompaniesModule, EmployeesModule, FilesModule, LeaveModule],
  controllers: [
    OrganizationPortfolioController,
    CompanyFinanceReportApprovalController,
  ],
  providers: [
    PostgresAdvisoryLockService,
    OrganizationPortfolioAccess,
    OrganizationPortfolioReports,
    OrganizationReportSchedules,
    OrganizationEmployeeIntake,
    OrganizationOperationalSettings,
  ],
})
export class OrganizationPortfolioModule {}
