import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request as ExpressRequest, Response } from 'express';
import { PermissionsAny } from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { hasPermission } from '../../../common/utils/permission.util';
import { LeaveService } from './leave.service';
import { LeaveRequestQueryDto } from './dtos/leave-request-query.dto';
import {
  LeaveReportService,
  LeaveReportType,
} from './services/leave-report.service';

const TYPES: LeaveReportType[] = [
  'balances',
  'taken',
  'pending',
  'by-department',
  'by-company',
  'utilization',
  'unpaid',
  'approval-history',
  'return-monitoring',
  'adjustments',
  'encashments',
];

@ApiTags('Leave')
@ApiBearerAuth('access-token')
@Controller('leave/reports')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@PermissionsAny(
  'leave_reports:read',
  'leave_reports:export',
  'leave_balances:list',
  'leave_balances:export',
  'leave_requests:approve',
)
export class LeaveReportsController {
  constructor(
    private readonly reports: LeaveReportService,
    private readonly leave: LeaveService,
  ) {}

  @Get('request-register/:format')
  async register(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Res() res: Response,
    @Param('format') format: string,
    @Query() query: LeaveRequestQueryDto,
  ) {
    if (!['xlsx', 'csv', 'pdf'].includes(format))
      throw new BadRequestException('Choose xlsx, csv or pdf.');
    if (!hasPermission(req.user.permissions, 'leave_reports:export'))
      throw new ForbiddenException('Leave export permission is required.');
    const data = await this.leave.buildLeaveRequestRegister(
      req.user.companyId!,
      query,
      req.user,
    );
    await this.reports.send(
      res,
      data,
      format as 'xlsx' | 'csv' | 'pdf',
      'leave-request-register',
    );
  }

  @Get(':type')
  @ApiOperation({
    summary:
      'Download a scoped leave report in Excel, CSV or PDF, or preview it as JSON',
  })
  async download(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Res() res: Response,
    @Param('type') type: string,
    @Query('format') format = 'xlsx',
    @Query('fiscal_year') fiscalYear?: string,
    @Query('from_date') fromDate?: string,
    @Query('to_date') toDate?: string,
    @Query('department_id') departmentId?: string,
    @Query('leave_type_id') leaveTypeId?: string,
  ) {
    if (!TYPES.includes(type as LeaveReportType)) {
      throw new BadRequestException(`Unknown report: ${type}`);
    }
    if (
      format !== 'xlsx' &&
      format !== 'csv' &&
      format !== 'pdf' &&
      format !== 'json'
    ) {
      throw new BadRequestException('Choose xlsx, csv, pdf or json.');
    }
    const reportGrants =
      format === 'json'
        ? ['leave_reports:read', 'leave_reports:export']
        : ['leave_reports:export'];
    if (type === 'balances')
      reportGrants.push(
        ...(format === 'json'
          ? ['leave_balances:list', 'leave_balances:export']
          : ['leave_balances:export']),
      );
    if (
      format === 'json' &&
      ['pending', 'taken', 'by-department'].includes(type)
    ) {
      reportGrants.push('leave_requests:approve');
    }
    if (
      !reportGrants.some((grant) => hasPermission(req.user.permissions, grant))
    ) {
      throw new ForbiddenException(
        'The applicable leave report permission is required.',
      );
    }
    const actor = narrowActorToPermissions(req.user, reportGrants);
    const toId = (value?: string) =>
      value && /^\d+$/.test(value) ? Number(value) : undefined;
    const report = await this.reports.build(
      req.user.companyId!,
      type as LeaveReportType,
      {
        fiscal_year: fiscalYear,
        from_date: fromDate,
        to_date: toDate,
        department_id: toId(departmentId),
        leave_type_id: toId(leaveTypeId),
      },
      actor,
    );
    if (format === 'json') {
      res.status(200).json(report);
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    await this.reports.send(res, report, format, `leave-${type}-${stamp}`);
  }
}
