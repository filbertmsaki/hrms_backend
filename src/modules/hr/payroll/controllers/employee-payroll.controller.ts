import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request as ExpressRequest } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  AssignEmployeeSalaryDto,
  AssignSalaryApproversDto,
  EmployeeSalaryPreviewQueryDto,
  PayrollProfileQueryDto,
  RejectStartingSalaryDto,
  SalaryProposalDto,
  SalaryGradeOptionsDto,
  UpsertEmployeePayrollProfileDto,
} from '../dto/employee-salary.dto';
import { PayrollWorkflowOverrideDto } from '../dto/payroll-run.dto';
import {
  AuthorizeCompanyAction,
  SALARY_APPROVER_MANAGE,
} from '../../../../common/authorization/company-action-policy';
import {
  EmployeePayrollProfileService,
  EmployeeSalaryService,
} from '../services/employee-salary.service';

type AuthedRequest = ExpressRequest & { user: AuthenticatedUser };

/** Employee salary records and payroll profiles. */
@ApiTags('Payroll Employees')
@ApiBearerAuth('access-token')
@Controller('payroll/employees')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class EmployeePayrollController {
  constructor(
    private readonly service: EmployeePayrollProfileService,
    private readonly salaryService: EmployeeSalaryService,
  ) {}

  @Get('options')
  @PermissionsAny('payroll:profiles', 'payroll:config')
  employeeOptions(@Req() req: AuthedRequest, @Query('search') search?: string) {
    return this.service.employeeOptions(
      req.user,
      typeof search === 'string' ? search : '',
    );
  }

  @Get(':employeeId/bank-account-options')
  @Permissions('payroll:profiles')
  bankAccountOptions(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.service.bankAccountOptions(req.user, employeeId);
  }

  @Get('salary-approvers')
  @PermissionsAny(
    'payroll:salary-approve',
    'payroll:profiles',
    'employee_salary:assign',
    SALARY_APPROVER_MANAGE,
  )
  listSalaryApprovers(@Req() req: AuthedRequest) {
    return this.salaryService.listEligibleApprovers(req.user);
  }

  @Get('salary-approver-candidates')
  @AuthorizeCompanyAction('payroll.salary-approver.manage')
  listSalaryApproverCandidates(@Req() req: AuthedRequest) {
    return this.salaryService.listApproverCandidates(req.user);
  }

  @Post('salary-approvers/assign')
  @AuthorizeCompanyAction('payroll.salary-approver.manage')
  assignSalaryApprovers(
    @Req() req: AuthedRequest,
    @Body() dto: AssignSalaryApproversDto,
  ) {
    return this.salaryService.assignEligibleApprovers(
      req.user,
      dto.company_user_ids,
    );
  }

  @Delete('salary-approvers/:companyUserId')
  @AuthorizeCompanyAction('payroll.salary-approver.manage')
  removeSalaryApprover(
    @Req() req: AuthedRequest,
    @Param('companyUserId', ParseIntPipe) companyUserId: number,
  ) {
    return this.salaryService.removeEligibleApprover(req.user, companyUserId);
  }

  @Get('salary-approvals')
  @PermissionsAny(
    'payroll:salary-approve',
    'payroll:profiles-read',
    'employee_salary:read',
  )
  listSalaryApprovals(@Req() req: AuthedRequest) {
    return this.salaryService.listSalaryApprovals(req.user);
  }

  @Get(':employeeId/salary')
  @PermissionsAny('payroll:profiles-read', 'employee_salary:read')
  getSalary(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query() query: EmployeeSalaryPreviewQueryDto,
  ) {
    return this.salaryService.getEmployeeSalary(
      req.user,
      employeeId,
      query.as_of,
      query.history_page,
    );
  }

  @Post(':employeeId/salary')
  @Permissions('employee_salary:assign')
  assignSalary(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: AssignEmployeeSalaryDto,
  ) {
    return this.salaryService.assignInitialSalary(req.user, employeeId, dto);
  }

  @Post(':employeeId/salary/preview')
  @PermissionsAny(
    'employee_salary:assign',
    'employee_salary:read',
    'payroll:profiles-read',
  )
  previewSalary(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: SalaryProposalDto,
  ) {
    return this.salaryService.previewProposal(req.user, employeeId, dto);
  }

  @Get(':employeeId/salary/grade-options')
  @PermissionsAny(
    'employee_salary:read',
    'employee_salary:assign',
    'payroll:profiles-read',
  )
  gradeOptions(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query() dto: SalaryGradeOptionsDto,
  ) {
    return this.salaryService.gradeOptions(req.user, employeeId, dto);
  }

  @Post(':employeeId/salary/approve')
  @Permissions('payroll:salary-approve')
  approveSalary(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.salaryService.approveInitialSalary(req.user, employeeId);
  }

  @Post(':employeeId/salary/:compensationId/override')
  @Permissions('payroll:workflow-override')
  overrideSalary(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('compensationId', ParseIntPipe) compensationId: number,
    @Body() dto: PayrollWorkflowOverrideDto,
  ) {
    return this.salaryService.approveInitialSalary(req.user, employeeId, {
      compensationId,
      version: dto.expected_version,
      reason: dto.reason,
    });
  }

  @Post('profiles')
  @Permissions('payroll:profiles')
  upsertProfile(
    @Req() req: AuthedRequest,
    @Body() dto: UpsertEmployeePayrollProfileDto,
  ) {
    return this.service.upsert(req.user, dto);
  }

  @Post(':employeeId/salary/reject')
  @Permissions('payroll:salary-approve')
  rejectSalary(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: RejectStartingSalaryDto,
  ) {
    return this.salaryService.rejectInitialSalary(
      req.user,
      employeeId,
      dto.reason,
    );
  }

  @Get('profiles')
  @Permissions('payroll:profiles-read')
  listProfiles(
    @Req() req: AuthedRequest,
    @Query() query: PayrollProfileQueryDto,
  ) {
    return this.service.list(req.user, query);
  }
}
