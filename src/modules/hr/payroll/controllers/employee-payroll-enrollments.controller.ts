import {
  Body,
  Controller,
  Delete,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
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
  ApproveEnrollmentDto,
  BulkCreateEnrollmentsDto,
  EnrollmentCandidateQueryDto,
  EnrollmentListQueryDto,
  EnrollmentOptionsQueryDto,
  RejectEnrollmentDto,
  SaveEnrollmentDto,
} from '../dto/enrollment.dto';
import { ExpectedVersionDto } from '../dto/payroll-setup.dto';
import { PayrollWorkflowOverrideDto } from '../dto/payroll-run.dto';
import { EmployeePayrollEnrollmentService } from '../services/employee-payroll-enrollment.service';

type AuthedRequest = ExpressRequest & { user: AuthenticatedUser };

const READ = 'payroll:profiles-read';
const WRITE = 'payroll:profiles';

/**
 * Payroll → Enrollment. Approve, reject, "my approvals" and the detail carry
 * no route permission: approvers are decided by the EMPLOYEE_ENROLLMENT
 * workflow levels, so the service checks the actor (PermissionsGuard lets a
 * route without @Permissions through once the JWT and tenant guards pass).
 */
@ApiTags('Payroll Enrollment')
@ApiBearerAuth('access-token')
@Controller('payroll/enrollments')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class EmployeePayrollEnrollmentsController {
  constructor(private readonly enrollments: EmployeePayrollEnrollmentService) {}

  @Get()
  @PermissionsAny(READ, WRITE)
  list(@Req() req: AuthedRequest, @Query() query: EnrollmentListQueryDto) {
    return this.enrollments.list(req.user, query);
  }

  @Get('candidates')
  @Permissions(WRITE)
  candidates(
    @Req() req: AuthedRequest,
    @Query() query: EnrollmentCandidateQueryDto,
  ) {
    return this.enrollments.candidates(req.user, query.search);
  }

  @Get('approvals/mine')
  myApprovals(@Req() req: AuthedRequest) {
    return this.enrollments.myApprovals(req.user);
  }

  @Get('employee/:employeeId')
  @PermissionsAny(READ, WRITE)
  forEmployee(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.enrollments.forEmployee(req.user, employeeId);
  }

  @Get('employee/:employeeId/workspace')
  @PermissionsAny(READ, WRITE, 'payroll:activate')
  employeeWorkspace(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.enrollments.employeeEnrollmentWorkspace(req.user, employeeId);
  }

  @Get('employee/:employeeId/history')
  @PermissionsAny(READ, WRITE, 'payroll:activate')
  employeeHistory(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    return this.enrollments.employeeEnrollmentHistory(
      req.user,
      employeeId,
      Math.max(1, Math.min(100000, page)),
    );
  }

  @Get('employee/:employeeId/options')
  @Permissions(WRITE)
  options(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query() query: EnrollmentOptionsQueryDto,
  ) {
    return this.enrollments.employeeOptions(
      req.user,
      employeeId,
      query.effective_from,
    );
  }

  @Post(':id/preview')
  preview(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query('as_of') asOf?: string,
  ) {
    return this.enrollments.preview(req.user, id, asOf);
  }

  @Get(':id')
  get(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.enrollments.get(req.user, id);
  }

  @Post()
  @Permissions(WRITE)
  create(@Req() req: AuthedRequest, @Body() dto: SaveEnrollmentDto) {
    return this.enrollments.create(req.user, dto);
  }

  @Post('bulk')
  @Permissions(WRITE)
  bulkCreate(@Req() req: AuthedRequest, @Body() dto: BulkCreateEnrollmentsDto) {
    return this.enrollments.bulkCreate(req.user, dto);
  }

  @Put(':id')
  @Permissions(WRITE)
  update(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveEnrollmentDto,
  ) {
    return this.enrollments.update(req.user, id, dto);
  }

  @Delete(':id')
  @Permissions(WRITE)
  remove(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.enrollments.remove(req.user, id);
  }

  @Post(':id/submit')
  @Permissions(WRITE)
  submit(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExpectedVersionDto,
  ) {
    return this.enrollments.submit(req.user, id, dto.expected_version);
  }

  @Post(':id/withdraw')
  @Permissions(WRITE)
  withdraw(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExpectedVersionDto,
  ) {
    return this.enrollments.withdraw(req.user, id, dto.expected_version);
  }

  @Post(':id/approve')
  approve(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveEnrollmentDto,
  ) {
    return this.enrollments.approve(req.user, id, dto.note);
  }

  @Post(':id/reject')
  reject(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectEnrollmentDto,
  ) {
    return this.enrollments.reject(req.user, id, dto.reason);
  }

  @Post(':id/override')
  @Permissions('payroll:workflow-override')
  override(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PayrollWorkflowOverrideDto,
  ) {
    return this.enrollments.approve(
      req.user,
      id,
      dto.reason,
      dto.expected_version,
    );
  }

  @Post(':id/return')
  returnForCorrection(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectEnrollmentDto,
  ) {
    return this.enrollments.reject(req.user, id, dto.reason, true);
  }

  @Post(':id/cancel')
  @Permissions(WRITE)
  cancel(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectEnrollmentDto,
  ) {
    return this.enrollments.cancel(req.user, id, dto.reason);
  }
}
