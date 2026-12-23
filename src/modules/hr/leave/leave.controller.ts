import { ExtendLeaveEvidenceDto } from './dtos/extend-leave-evidence.dto';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  Optional,
  ServiceUnavailableException,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import type { Response } from 'express';
import type { Request as ExpressRequest } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  Permissions,
  PermissionsAny,
} from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { AddLeaveDocumentDto } from './dtos/add-leave-document.dto';
import { RevokeLeaveVerificationDto } from './dtos/revoke-leave-verification.dto';
import { AdjustLeaveBalanceDto } from './dtos/adjust-leave-balance.dto';
import {
  CancelLeaveRequestDto,
  EndLeaveEarlyDto,
} from './dtos/cancel-leave-request.dto';
import { ConfirmLeaveBalanceImportDto } from './dtos/confirm-leave-balance-import.dto';
import { LeaveBalanceImportHistoryQueryDto } from './dtos/leave-balance-import-history-query.dto';
import { LeaveBalanceImportRowsQueryDto } from './dtos/leave-balance-import-rows-query.dto';
import { LeaveBalanceImportTemplateQueryDto } from './dtos/leave-balance-import-template-query.dto';
import { UploadLeaveBalanceImportDto } from './dtos/upload-leave-balance-import.dto';
import {
  CreateHolidayDto,
  HolidayAutoLoadSettingsDto,
  HolidayCatalogQueryDto,
  ImportReviewedHolidaysDto,
} from './dtos/create-holiday.dto';
import { CreateLeavePolicyDto } from './dtos/create-leave-policy.dto';
import { CreateLeaveRequestDto } from './dtos/create-leave-request.dto';
import { PreviewLeaveRequestDto } from './dtos/preview-leave-request.dto';
import { UpdateLeaveRequestDto } from './dtos/update-leave-request.dto';
import { LeaveBalanceProjectionQueryDto } from './dtos/leave-balance-projection-query.dto';
import { CreateLeaveEncashmentRequestDto } from './dtos/create-leave-encashment-request.dto';
import { DecideLeaveEncashmentRequestDto } from './dtos/decide-leave-encashment-request.dto';
import {
  RecordLeaveEncashmentPayrollHandoffDto,
  RecordLeaveEncashmentPaymentDto,
} from './dtos/record-leave-encashment-payroll-handoff.dto';
import { CreateLeaveTypeDto } from './dtos/create-leave-type.dto';
import { CreateLeaveWorkflowDto } from './dtos/create-leave-workflow.dto';
import { CreateLeaveWorkflowStepDto } from './dtos/create-leave-workflow-step.dto';
import { GenerateLeaveBalancesDto } from './dtos/generate-leave-balances.dto';
import { DeleteHolidayDto } from './dtos/holiday-scope.dto';
import { HolidayQueryDto } from './dtos/holiday-query.dto';
import {
  BulkLeaveApprovalActionDto,
  LeaveApprovalActionDto,
} from './dtos/leave-approval-action.dto';
import { LeaveBalanceAdjustmentQueryDto } from './dtos/leave-balance-adjustment-query.dto';
import { LeaveBalanceQueryDto } from './dtos/leave-balance-query.dto';
import { LeaveBalanceTransactionQueryDto } from './dtos/leave-balance-transaction-query.dto';
import { LeavePolicyQueryDto } from './dtos/leave-policy-query.dto';
import { LeaveRequestQueryDto } from './dtos/leave-request-query.dto';
import {
  ExtendApprovedLeaveDto,
  RecordLeaveReturnDto,
  ReassignLeaveApprovalDto,
} from './dtos/record-leave-return.dto';
import { LeaveTeamCalendarQueryDto } from './dtos/leave-team-calendar-query.dto';
import { LeaveTypeQueryDto } from './dtos/leave-type-query.dto';
import { LeaveWorkflowQueryDto } from './dtos/leave-workflow-query.dto';
import { UpdateHolidayDto } from './dtos/update-holiday.dto';
import { UpdateLeavePolicyDto } from './dtos/update-leave-policy.dto';
import { UpdateLeaveTypeDto } from './dtos/update-leave-type.dto';
import { UpdateLeaveWorkflowDto } from './dtos/update-leave-workflow.dto';
import { UpdateLeaveWorkflowStepDto } from './dtos/update-leave-workflow-step.dto';
import { UpsertLeaveMedicalDetailDto } from './dtos/upsert-leave-medical-detail.dto';
import { LeaveService } from './leave.service';
import { HolidayCatalogService } from './holiday-catalog/holiday-catalog.service';
import { HolidayAutoLoadService } from './holiday-catalog/holiday-auto-load.service';
import { LeaveImportService } from './services/leave-import.service';
import { LeaveBalanceImportService } from './services/leave-balance-import.service';
import { createDownloadStream } from '../../files/file-download.util';

@ApiTags('Leave')
@ApiBearerAuth('access-token')
@Controller('leave')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class LeaveController {
  constructor(
    private readonly leaveService: LeaveService,
    private readonly leaveImportService: LeaveImportService,
    private readonly holidayCatalogService: HolidayCatalogService,
    private readonly holidayAutoLoadService: HolidayAutoLoadService,
    @Optional()
    private readonly leaveBalanceImportService?: LeaveBalanceImportService,
  ) {}

  private getLeaveBalanceImportService(): LeaveBalanceImportService {
    if (!this.leaveBalanceImportService) {
      throw new ServiceUnavailableException(
        'Leave balance import service is unavailable.',
      );
    }
    return this.leaveBalanceImportService;
  }

  @Post('encashments')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:create')
  @ApiOperation({ summary: 'Request leave balance encashment' })
  createLeaveEncashmentRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateLeaveEncashmentRequestDto,
  ) {
    return this.leaveService.createLeaveEncashmentRequest(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Get('encashments/me')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:read')
  @ApiOperation({ summary: 'List own leave encashment requests' })
  listMyLeaveEncashmentRequests(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
  ) {
    return this.leaveService.listMyLeaveEncashmentRequests(
      req.user.companyId!,
      req.user,
    );
  }

  @Get('encashments')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_requests:read', 'leave_requests:approve')
  @ApiOperation({ summary: 'List company leave encashment requests' })
  listLeaveEncashmentRequests(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveRequestQueryDto,
  ) {
    return this.leaveService.listLeaveEncashmentRequests(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Post('encashments/:id/decision')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:approve')
  @ApiOperation({ summary: 'Approve or reject a leave encashment request' })
  decideLeaveEncashmentRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecideLeaveEncashmentRequestDto,
  ) {
    return this.leaveService.decideLeaveEncashmentRequest(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('encashments/:id/payroll-handoff')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_balances:manage', 'leave_balances:adjust-manually')
  @ApiOperation({
    summary: 'Record the payroll handoff reference for an approved encashment',
  })
  recordLeaveEncashmentPayrollHandoff(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordLeaveEncashmentPayrollHandoffDto,
  ) {
    return this.leaveService.recordLeaveEncashmentPayrollHandoff(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Get('encashments/:id/payroll-periods')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_balances:manage', 'leave_balances:adjust-manually')
  listLeaveEncashmentPayrollPeriods(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.listLeaveEncashmentPayrollPeriods(
      req.user.companyId!,
      id,
    );
  }

  @Post('encashments/:id/payment')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_balances:manage', 'leave_balances:adjust-manually')
  @ApiOperation({ summary: 'Record payment for a handed-off leave encashment' })
  recordLeaveEncashmentPayment(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordLeaveEncashmentPaymentDto,
  ) {
    return this.leaveService.recordLeaveEncashmentPayment(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('encashments/:id/cancel')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:cancel')
  @ApiOperation({ summary: 'Cancel own pending leave encashment request' })
  cancelMyLeaveEncashmentRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.cancelMyLeaveEncashmentRequest(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Post('types')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_types:create')
  @ApiOperation({ summary: 'Create leave type' })
  createLeaveType(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateLeaveTypeDto,
  ) {
    return this.leaveService.createLeaveType(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Get('types')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_types:read')
  @ApiOperation({ summary: 'List leave types' })
  listLeaveTypes(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveTypeQueryDto,
  ) {
    return this.leaveService.findAllLeaveTypes(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('types/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_types:read')
  @ApiOperation({ summary: 'Get leave type by id' })
  getLeaveType(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.findOneLeaveType(req.user.companyId!, id);
  }

  @Patch('types/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_types:update')
  @ApiOperation({ summary: 'Update leave type' })
  updateLeaveType(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLeaveTypeDto,
  ) {
    return this.leaveService.updateLeaveType(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Delete('types/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_types:delete')
  @ApiOperation({ summary: 'Delete leave type' })
  removeLeaveType(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.removeLeaveType(req.user.companyId!, id, req.user);
  }

  @Post('policies')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_policies:create')
  @ApiOperation({ summary: 'Create leave policy and quota assignments' })
  createLeavePolicy(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateLeavePolicyDto,
  ) {
    return this.leaveService.createLeavePolicy(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Get('policies')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_policies:read')
  @ApiOperation({ summary: 'List leave policies' })
  listLeavePolicies(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeavePolicyQueryDto,
  ) {
    return this.leaveService.findAllLeavePolicies(req.user.companyId!, query);
  }

  @Get('policies/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_policies:read')
  @ApiOperation({ summary: 'Get leave policy by id' })
  getLeavePolicy(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.findOneLeavePolicy(req.user.companyId!, id);
  }

  @Patch('policies/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_policies:update')
  @ApiOperation({ summary: 'Update leave policy' })
  updateLeavePolicy(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLeavePolicyDto,
  ) {
    return this.leaveService.updateLeavePolicy(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Delete('policies/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_policies:delete')
  @ApiOperation({ summary: 'Delete leave policy' })
  removeLeavePolicy(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.removeLeavePolicy(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Post('workflows')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:create')
  @ApiOperation({ summary: 'Create leave approval workflow' })
  createLeaveWorkflow(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateLeaveWorkflowDto,
  ) {
    return this.leaveService.createLeaveWorkflow(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Get('workflows')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:read')
  @ApiOperation({ summary: 'List leave workflows' })
  listLeaveWorkflows(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveWorkflowQueryDto,
  ) {
    return this.leaveService.findAllLeaveWorkflows(req.user.companyId!, query);
  }

  @Get('workflows/approver-roles')
  @UseGuards(PermissionsGuard)
  @PermissionsAny(
    'leave_workflows:read',
    'leave_workflows:create',
    'leave_workflows:update',
  )
  listLeaveWorkflowApproverRoles(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
  ) {
    return this.leaveService.listLeaveWorkflowApproverRoles(
      req.user.companyId!,
    );
  }

  @Get('workflows/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:read')
  @ApiOperation({ summary: 'Get leave workflow by id' })
  getLeaveWorkflow(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.findOneLeaveWorkflow(req.user.companyId!, id);
  }

  @Patch('workflows/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:update')
  @ApiOperation({ summary: 'Update leave workflow' })
  updateLeaveWorkflow(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLeaveWorkflowDto,
  ) {
    return this.leaveService.updateLeaveWorkflow(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Delete('workflows/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:delete')
  @ApiOperation({ summary: 'Delete leave workflow' })
  removeLeaveWorkflow(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.removeLeaveWorkflow(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Post('workflows/:workflowId/steps')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:create')
  @ApiOperation({ summary: 'Create leave workflow step' })
  createLeaveWorkflowStep(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('workflowId', ParseIntPipe) workflowId: number,
    @Body() dto: CreateLeaveWorkflowStepDto,
  ) {
    return this.leaveService.createLeaveWorkflowStep(
      req.user.companyId!,
      workflowId,
      dto,
      req.user,
    );
  }

  @Get('workflows/:workflowId/steps')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:read')
  @ApiOperation({ summary: 'List leave workflow steps' })
  listLeaveWorkflowSteps(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('workflowId', ParseIntPipe) workflowId: number,
  ) {
    return this.leaveService.findAllLeaveWorkflowSteps(
      req.user.companyId!,
      workflowId,
    );
  }

  @Get('workflows/:workflowId/steps/:stepId')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:read')
  @ApiOperation({ summary: 'Get leave workflow step by id' })
  getLeaveWorkflowStep(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('workflowId', ParseIntPipe) workflowId: number,
    @Param('stepId', ParseIntPipe) stepId: number,
  ) {
    return this.leaveService.findOneLeaveWorkflowStep(
      req.user.companyId!,
      workflowId,
      stepId,
    );
  }

  @Patch('workflows/:workflowId/steps/:stepId')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:update')
  @ApiOperation({ summary: 'Update leave workflow step' })
  updateLeaveWorkflowStep(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('workflowId', ParseIntPipe) workflowId: number,
    @Param('stepId', ParseIntPipe) stepId: number,
    @Body() dto: UpdateLeaveWorkflowStepDto,
  ) {
    return this.leaveService.updateLeaveWorkflowStep(
      req.user.companyId!,
      workflowId,
      stepId,
      dto,
      req.user,
    );
  }

  @Delete('workflows/:workflowId/steps/:stepId')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_workflows:delete')
  @ApiOperation({ summary: 'Delete leave workflow step' })
  removeLeaveWorkflowStep(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('workflowId', ParseIntPipe) workflowId: number,
    @Param('stepId', ParseIntPipe) stepId: number,
  ) {
    return this.leaveService.removeLeaveWorkflowStep(
      req.user.companyId!,
      workflowId,
      stepId,
      req.user,
    );
  }

  @Post('holidays')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('holidays:create', 'attendance_holidays:create')
  @ApiOperation({ summary: 'Create holiday' })
  createHoliday(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateHolidayDto,
  ) {
    return this.leaveService.createHoliday(req.user.companyId!, dto, req.user);
  }

  @Get('holidays/catalog')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('holidays:create', 'attendance_holidays:create')
  @ApiOperation({
    summary:
      'Public and religious holidays for a country and year (Google calendar, offline fallback), checked against the company calendar',
  })
  holidayCatalog(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: HolidayCatalogQueryDto,
  ) {
    return this.holidayCatalogService.catalog(
      req.user.companyId!,
      query.country,
      query.year,
    );
  }

  @Get('holidays/auto-load')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('holidays:create', 'attendance_holidays:create')
  @ApiOperation({
    summary:
      'Automatic public-holiday load: yearly on 1 January, estimated dates checked weekly',
  })
  getHolidayAutoLoad(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.holidayAutoLoadService.getSettings(req.user.companyId!);
  }

  @Put('holidays/auto-load')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('holidays:create', 'attendance_holidays:create')
  @ApiOperation({ summary: 'Turn the automatic public-holiday load on or off' })
  updateHolidayAutoLoad(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: HolidayAutoLoadSettingsDto,
  ) {
    return this.holidayAutoLoadService.updateSettings(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Post('holidays/reviewed-import')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('holidays:create', 'attendance_holidays:create')
  importReviewedHolidays(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: ImportReviewedHolidaysDto,
  ) {
    return this.leaveService.importReviewedHolidays(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Get('holidays')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('holidays:read', 'attendance_holidays:read')
  @ApiOperation({ summary: 'List company holidays' })
  listHolidays(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: HolidayQueryDto,
  ) {
    return this.leaveService.findAllHolidays(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('holidays/branches')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_holidays:create')
  @ApiOperation({ summary: 'List branch choices for an attendance holiday' })
  listHolidayBranches(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
  ) {
    return this.leaveService.listHolidayBranches(req.user.companyId!);
  }

  @Patch('holidays/:id')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('holidays:update', 'attendance_holidays:update')
  @ApiOperation({ summary: 'Update holiday' })
  updateHoliday(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateHolidayDto,
  ) {
    return this.leaveService.updateHoliday(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Delete('holidays/:id')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('holidays:delete', 'attendance_holidays:delete')
  @ApiOperation({ summary: 'Delete holiday' })
  removeHoliday(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Query() query: DeleteHolidayDto,
  ) {
    return this.leaveService.removeHoliday(
      req.user.companyId!,
      id,
      req.user,
      query,
    );
  }

  @Get('balances/projection')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:list')
  @ApiOperation({
    summary:
      'Accrued, available, pending, used and projected leave for a day, week, month or year',
  })
  getLeaveBalanceProjection(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveBalanceProjectionQueryDto,
  ) {
    if (!query.employee_id) {
      throw new BadRequestException('employee_id is required');
    }
    return this.leaveService.getLeaveBalanceProjection(
      req.user.companyId!,
      query.employee_id,
      query,
      req.user,
    );
  }

  @Get('balances')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:list')
  @ApiOperation({ summary: 'List leave balances' })
  listLeaveBalances(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveBalanceQueryDto,
  ) {
    return this.leaveService.findAllLeaveBalances(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('balances/missing')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:list')
  @ApiOperation({ summary: 'List active employees missing generated balances' })
  listEmployeesWithoutLeaveBalances(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveBalanceQueryDto,
  ) {
    return this.leaveService.findEmployeesWithoutLeaveBalances(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('balances/adjustments')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:manage')
  @ApiOperation({ summary: 'List leave balance adjustments' })
  listLeaveBalanceAdjustments(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveBalanceAdjustmentQueryDto,
  ) {
    return this.leaveService.listLeaveBalanceAdjustments(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('balances/transactions')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:list')
  @ApiOperation({ summary: 'List immutable leave balance transactions' })
  listLeaveBalanceTransactions(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveBalanceTransactionQueryDto,
  ) {
    return this.leaveService.listLeaveBalanceTransactions(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('balances/reconciliation')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_balances:list', 'leave_balances:manage')
  @ApiOperation({
    summary: 'Compare leave balance components with ledger totals',
  })
  reconcileLeaveBalances(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveBalanceQueryDto,
  ) {
    return this.leaveService.reconcileLeaveBalances(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Post('balances/generate')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:generate')
  @ApiOperation({ summary: 'Generate or refresh yearly leave balances' })
  generateLeaveBalances(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: GenerateLeaveBalancesDto,
  ) {
    return this.leaveService.generateLeaveBalances(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Post('balances/carry-forward')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:carry-forward')
  @ApiOperation({ summary: 'Recalculate yearly carry-forward balances' })
  carryForwardLeaveBalances(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: GenerateLeaveBalancesDto,
  ) {
    return this.leaveService.carryForwardLeaveBalances(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Patch('balances/adjust')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:adjust-manually')
  @ApiOperation({ summary: 'Adjust leave balance manually' })
  adjustLeaveBalance(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: AdjustLeaveBalanceDto,
  ) {
    return this.leaveService.adjustLeaveBalance(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  // Static import routes are declared before the :batchId routes.
  @Get('balances/import/template')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:export')
  @ApiOperation({
    summary:
      'Download the leave balance template with current balances per employee and leave type',
  })
  async downloadLeaveBalanceImportTemplate(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveBalanceImportTemplateQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.getLeaveBalanceImportService().downloadTemplate(
      req.user.companyId!,
      query,
      req.user,
    );
    this.sendWorkbook(res, result);
  }

  @Get('balances/import/history')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_balances:read-import-history', 'leave_balances:import')
  @ApiOperation({ summary: 'List leave balance import batches' })
  listLeaveBalanceImportHistory(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveBalanceImportHistoryQueryDto,
  ) {
    return this.getLeaveBalanceImportService().listHistory(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Post('balances/import')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:import')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  @ApiOperation({
    summary:
      'Upload a completed leave balance template and validate it. No balances change until the batch is confirmed.',
  })
  uploadLeaveBalanceImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @UploadedFile()
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
    @Body() dto: UploadLeaveBalanceImportDto,
  ) {
    return this.getLeaveBalanceImportService().uploadAndValidate(
      req.user.companyId!,
      file,
      dto,
      req.user,
    );
  }

  @Get('balances/import/:batchId')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_balances:read-import-history', 'leave_balances:import')
  @ApiOperation({ summary: 'Get a leave balance import batch summary' })
  getLeaveBalanceImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
  ) {
    return this.getLeaveBalanceImportService().getBatch(
      req.user.companyId!,
      batchId,
      req.user,
    );
  }

  @Get('balances/import/:batchId/rows')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_balances:read-import-history', 'leave_balances:import')
  @ApiOperation({
    summary: 'List the Employee + Leave Type rows of an import batch',
  })
  listLeaveBalanceImportRows(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
    @Query() query: LeaveBalanceImportRowsQueryDto,
  ) {
    return this.getLeaveBalanceImportService().listRows(
      req.user.companyId!,
      batchId,
      query,
      req.user,
    );
  }

  @Get('balances/import/:batchId/report')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_balances:read-import-history', 'leave_balances:import')
  @ApiOperation({
    summary: 'Download the validation/result report for an import batch',
  })
  async downloadLeaveBalanceImportReport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.getLeaveBalanceImportService().downloadReport(
      req.user.companyId!,
      batchId,
      req.user,
    );
    this.sendWorkbook(res, result);
  }

  @Post('balances/import/:batchId/confirm')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:import')
  @ApiOperation({
    summary:
      'Confirm a validated import. Every changed balance is re-checked and recorded as an adjustment.',
  })
  confirmLeaveBalanceImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
    @Body() dto: ConfirmLeaveBalanceImportDto,
  ) {
    return this.getLeaveBalanceImportService().confirmImport(
      req.user.companyId!,
      batchId,
      dto,
      req.user,
    );
  }

  @Post('balances/import/:batchId/cancel')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_balances:import')
  @ApiOperation({ summary: 'Cancel a validated import that was not confirmed' })
  cancelLeaveBalanceImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('batchId') batchId: string,
  ) {
    return this.getLeaveBalanceImportService().cancelImport(
      req.user.companyId!,
      batchId,
      req.user,
    );
  }

  private sendWorkbook(
    res: Response,
    result: { buffer: Buffer; fileName: string },
  ): void {
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${result.fileName}"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(result.buffer);
  }

  @Post('requests/preview')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:create')
  @ApiOperation({
    summary:
      'Dry-run a leave request: server day count, document rule, notice and balance (nothing is saved)',
  })
  previewLeaveRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: PreviewLeaveRequestDto,
  ) {
    return this.leaveService.previewLeaveRequest(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Post('requests')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:create')
  @ApiOperation({ summary: 'Create leave request (draft or submitted)' })
  createLeaveRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateLeaveRequestDto,
  ) {
    return this.leaveService.createLeaveRequest(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Get('requests/import/template')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:create')
  @ApiOperation({ summary: 'Download company-specific leave import template' })
  async downloadLeaveImportTemplate(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.leaveImportService.downloadTemplate(
      req.user.companyId!,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=${result.fileName}`,
    );
    res.send(result.buffer);
  }

  @Post('requests/import')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:create')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  @ApiOperation({
    summary: 'Preview leave request import without creating rows',
  })
  previewLeaveRequests(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @UploadedFile()
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ) {
    return this.leaveImportService.import(
      req.user.companyId!,
      file,
      req.user,
      true,
    );
  }

  @Post('requests/import/preview')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:create')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  @ApiOperation({
    summary: 'Validate leave request import without creating rows',
  })
  previewLeaveRequestsImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @UploadedFile()
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ) {
    return this.leaveImportService.import(
      req.user.companyId!,
      file,
      req.user,
      true,
    );
  }

  @Post('requests/import/confirm')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:create')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  @ApiOperation({
    summary: 'Confirm a previously reviewed leave import workbook',
  })
  confirmLeaveRequestsImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @UploadedFile()
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ) {
    return this.leaveImportService.import(req.user.companyId!, file, req.user);
  }

  @Get('requests')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_requests:read', 'leave_requests:approve')
  @ApiOperation({
    summary:
      'List leave requests (view: all | mine | pending_my_approval | my_approval_history)',
  })
  listLeaveRequests(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveRequestQueryDto,
  ) {
    return this.leaveService.findAllLeaveRequests(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('requests/summary')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_requests:read', 'leave_requests:approve')
  @ApiOperation({
    summary:
      'Status counts for a leave request view and filters, plus pending-my-approval',
  })
  summarizeLeaveRequests(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveRequestQueryDto,
  ) {
    return this.leaveService.summarizeLeaveRequests(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('team-calendar')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_requests:read', 'leave_requests:approve')
  @ApiOperation({
    summary:
      'List privacy-limited leave entries for the authenticated manager team',
  })
  listTeamLeaveCalendar(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveTeamCalendarQueryDto,
  ) {
    return this.leaveService.findTeamLeaveCalendar(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('requests/me')
  @ApiOperation({ summary: 'List my leave requests' })
  listMyLeaveRequests(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: LeaveRequestQueryDto,
  ) {
    return this.leaveService.findMyLeaveRequests(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('requests/:id/review-context')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_requests:approve', 'leave_requests:read')
  @ApiOperation({
    summary:
      'Balance, overlapping team leave and recent attendance for an approver',
  })
  getLeaveReviewContext(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.getLeaveReviewContext(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Get('requests/:id')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_requests:read', 'leave_requests:approve')
  @ApiOperation({ summary: 'Get leave request by id' })
  getLeaveRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.findOneLeaveRequest(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Post('requests/:id/submit')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:update')
  @ApiOperation({ summary: 'Submit a draft leave request' })
  submitLeaveRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.submitLeaveRequest(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Patch('requests/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:update')
  @ApiOperation({ summary: 'Edit a draft or returned leave request' })
  updateLeaveRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLeaveRequestDto,
  ) {
    return this.leaveService.updateLeaveRequest(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('requests/:id/resubmit')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:update')
  @ApiOperation({
    summary:
      'Resubmit a leave request returned for correction, optionally with edits',
  })
  resubmitLeaveRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLeaveRequestDto = {},
  ) {
    return this.leaveService.resubmitLeaveRequest(
      req.user.companyId!,
      id,
      req.user,
      dto,
    );
  }

  @Post('requests/:id/end-early')
  @UseGuards(PermissionsGuard)
  @PermissionsAny('leave_requests:approve', 'leave_requests:cancel')
  @ApiOperation({
    summary:
      'End approved leave early; unused days are returned to the balance',
  })
  endLeaveEarly(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EndLeaveEarlyDto,
  ) {
    return this.leaveService.endLeaveEarly(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('requests/:id/extensions')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:create')
  proposeLeaveExtension(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExtendApprovedLeaveDto,
  ) {
    return this.leaveService.proposeLeaveExtension(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('requests/:id/approvals/:approvalId/reassign')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:reassign')
  reassignLeaveApproval(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Param('approvalId', ParseIntPipe) approvalId: number,
    @Body() dto: ReassignLeaveApprovalDto,
  ) {
    return this.leaveService.reassignLeaveApproval(
      req.user.companyId!,
      id,
      approvalId,
      dto,
      req.user,
    );
  }

  @Post('requests/:id/return-to-work')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:record-return')
  recordLeaveReturn(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordLeaveReturnDto,
  ) {
    return this.leaveService.recordLeaveReturn(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('requests/bulk-approval-action')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:approve')
  @ApiOperation({
    summary:
      'Apply one decision to several requests; each runs the normal approval checks',
  })
  bulkApprovalAction(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: BulkLeaveApprovalActionDto,
  ) {
    return this.leaveService.bulkApprovalAction(
      req.user.companyId!,
      dto,
      req.user,
    );
  }

  @Post('requests/:id/approval-action')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:approve')
  @ApiOperation({ summary: 'Approve or reject leave request at current level' })
  approvalAction(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: LeaveApprovalActionDto,
  ) {
    return this.leaveService.approveLeaveRequest(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('requests/:id/cancel')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:cancel')
  @ApiOperation({ summary: 'Cancel leave request' })
  cancelLeaveRequest(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelLeaveRequestDto,
  ) {
    return this.leaveService.cancelLeaveRequest(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('requests/:id/evidence-deadline')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:approve')
  extendEvidenceDeadline(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExtendLeaveEvidenceDto,
  ) {
    return this.leaveService.extendEvidenceDeadline(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Post('requests/:id/retry-routing')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:approve')
  retryLeaveRouting(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.retryLeaveRouting(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Post('requests/:id/documents')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:update')
  @ApiOperation({ summary: 'Attach supporting document to leave request' })
  addLeaveDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AddLeaveDocumentDto,
  ) {
    return this.leaveService.addLeaveDocument(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Get('requests/:id/documents/:documentId/download')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:read')
  async downloadLeaveDocument(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Param('documentId', ParseIntPipe) documentId: number,
  ): Promise<StreamableFile> {
    const file = await this.leaveService.downloadLeaveDocument(
      req.user.companyId!,
      id,
      documentId,
      req.user,
    );

    return createDownloadStream(file);
  }

  @Patch('requests/:id/medical-detail')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:update')
  @ApiOperation({ summary: 'Create or update medical leave detail' })
  upsertMedicalDetail(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpsertLeaveMedicalDetailDto,
  ) {
    return this.leaveService.upsertMedicalDetail(
      req.user.companyId!,
      id,
      dto,
      req.user,
    );
  }

  @Get('requests/:id/verification')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:override')
  @ApiOperation({ summary: 'QR verification code state for a leave request' })
  getVerificationCodeState(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.leaveService.getVerificationCodeState(
      req.user.companyId!,
      id,
      req.user,
    );
  }

  @Post('requests/:id/verification/revoke')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:override')
  @ApiOperation({
    summary: 'Revoke the QR verification code on this leave request PDF',
  })
  revokeVerificationCode(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RevokeLeaveVerificationDto,
  ) {
    return this.leaveService.revokeVerificationCode(
      req.user.companyId!,
      id,
      dto.reason,
      req.user,
    );
  }

  @Get('requests/:id/pdf')
  @UseGuards(PermissionsGuard)
  @Permissions('leave_requests:read')
  @ApiOperation({
    summary:
      'Generate the Leave Application Form (PDF), with permitted supporting documents appended (?attachments=exclude for the form only)',
  })
  async getLeaveRequestPdf(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Res() res: Response,
    @Query('attachments') attachments?: string,
  ): Promise<void> {
    const { buffer, filename } = await this.leaveService.getLeaveRequestPdf(
      req.user.companyId!,
      id,
      req.user,
      { attachments: attachments === 'exclude' ? 'exclude' : 'include' },
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.send(buffer);
  }
}
