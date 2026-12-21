import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Res,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request as ExpressRequest, Response } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  ApiActionOperation,
  ApiListOperation,
} from '../../../../docs/swagger-decorators';
import { AttendanceDailySummaryService } from './attendance-daily-summary.service';
import { AttendanceProcessingExceptionsService } from './attendance-processing-exceptions.service';
import { AttendanceProcessingService } from './attendance-processing.service';
import { AttendanceRecalculationService } from './attendance-recalculation.service';
import { AttendanceCleanupSettingsService } from './attendance-cleanup-settings.service';
import { AttendanceCleanupMonitorService } from './attendance-cleanup-monitor.service';
import { UpdateAttendanceCleanupSettingsDto } from './dtos/update-attendance-cleanup-settings.dto';
import { AttendanceExemptionService } from './attendance-exemption.service';
import { AttendanceReportService } from './reports/attendance-report.service';
import { ProcessAttendanceRangeDto } from './dtos/process-attendance-range.dto';
import { ProcessPendingRecalculationJobsDto } from './dtos/process-pending-recalculation-jobs.dto';
import { DownloadAttendanceReportDto } from './dtos/download-attendance-report.dto';
import { QueryAttendanceExceptionsDto } from './dtos/query-attendance-exceptions.dto';
import { QueryAttendanceDailySummariesDto } from './dtos/query-attendance-daily-summaries.dto';
import { QueryAttendanceProcessingJobsDto } from './dtos/query-attendance-processing-jobs.dto';
import { QueryUnmatchedAttendanceLogsDto } from './dtos/query-unmatched-attendance-logs.dto';
import {
  AttendanceRefreshExecutionEnum,
  AttendanceRefreshExecutionModeEnum,
  AttendanceRefreshModeEnum,
  AttendanceRefreshProcessingSourceEnum,
  RefreshAttendanceDailySummariesDto,
} from './dtos/refresh-attendance-daily-summaries.dto';
import { UpdateAttendanceExceptionStatusDto } from './dtos/update-attendance-exception-status.dto';
import {
  QueryAttendanceExemptionCandidatesDto,
  UpdateAttendanceExemptionsDto,
} from './dtos/update-attendance-exemptions.dto';
import { UpsertAttendanceDailySummaryAdjustmentDto } from './dtos/upsert-attendance-daily-summary-adjustment.dto';
import {
  AttendancePunchImportService,
  type AttendanceImportFile,
} from './attendance-punch-import.service';

@ApiTags('Attendance Processing')
@ApiBearerAuth('access-token')
@Controller('attendance')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class AttendanceProcessingController {
  constructor(
    private readonly processingService: AttendanceProcessingService,
    private readonly dailySummaryService: AttendanceDailySummaryService,
    private readonly exceptionService: AttendanceProcessingExceptionsService,
    private readonly recalculationService: AttendanceRecalculationService,
    private readonly attendanceReportService: AttendanceReportService,
    private readonly exemptionService: AttendanceExemptionService,
    private readonly cleanupSettings: AttendanceCleanupSettingsService,
    private readonly cleanupMonitor: AttendanceCleanupMonitorService,
    private readonly hrAccessService: HrAccessService,
    private readonly punchImports: AttendancePunchImportService,
  ) {}

  @Post('punch-imports/preview')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:execute')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024 } }),
  )
  previewPunchImport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @UploadedFile() file: AttendanceImportFile | undefined,
  ) {
    return this.punchImports.preview(req.user, file);
  }

  @Post('punch-imports')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:execute')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024 } }),
  )
  importPunches(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @UploadedFile() file: AttendanceImportFile | undefined,
    @Body('sha256') sha256: string,
  ) {
    return this.punchImports.import(req.user, file, sha256);
  }

  @Get('processing/cleanup-settings')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:update')
  getCleanupSettings(@Req() req: ExpressRequest & { user: AuthenticatedUser }) {
    return this.cleanupSettings.get(req.user.companyId!);
  }

  @Get('processing/cleanup-preview')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:update')
  async previewCleanup(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
  ) {
    const settings = await this.cleanupSettings.get(req.user.companyId!);
    const [preview, storage, history] = await Promise.all([
      this.cleanupMonitor.preview(
        req.user.companyId!,
        settings.queueRetentionDays,
      ),
      this.cleanupMonitor.storage(req.user.companyId!),
      this.cleanupMonitor.history(req.user.companyId!),
    ]);
    return { preview, storage, history };
  }

  @Put('processing/cleanup-settings')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:update')
  updateCleanupSettings(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: UpdateAttendanceCleanupSettingsDto,
  ) {
    return this.cleanupSettings.update(req.user.companyId!, dto);
  }

  @Post('processing/run-range')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:execute')
  @ApiActionOperation(
    'Process Attendance Range',
    'Transform raw logs into processed events and daily summaries',
  )
  async processRange(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: ProcessAttendanceRangeDto,
  ) {
    await this.assertProcessingScope(req.user, dto.employee_id);
    return this.processingService.processRange(req.user.companyId!, dto);
  }

  @Post('processing/jobs/run-pending')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_recalculation:execute')
  @ApiActionOperation(
    'Run Pending Recalculation Jobs',
    'Execute queued attendance recalculation jobs',
  )
  async runPendingJobs(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: ProcessPendingRecalculationJobsDto,
  ) {
    const employeeIds = await this.hrAccessService.getAccessibleEmployeeIds(
      req.user,
    );
    return this.recalculationService.processPendingJobs(dto.limit ?? 20, {
      companyId: req.user.companyId!,
      employeeIds,
    });
  }

  @Get('processing/jobs')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:read')
  @ApiListOperation(
    'Attendance Processing Jobs',
    'List attendance recalculation jobs',
  )
  async getJobs(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: QueryAttendanceProcessingJobsDto,
  ) {
    const employeeIds = await this.hrAccessService.getAccessibleEmployeeIds(
      req.user,
    );
    return this.recalculationService.findJobs(
      req.user.companyId!,
      query,
      employeeIds,
    );
  }

  @Post('daily-summaries/refresh')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_recalculation:execute')
  @ApiActionOperation(
    'Refresh Attendance Daily Summaries',
    'Refresh attendance for a date range by either rebuilding summaries only or reprocessing from raw logs.',
  )
  async refreshDailySummaries(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: RefreshAttendanceDailySummariesDto,
  ) {
    const normalized = this.normalizeRefreshDailySummariesDto(dto);
    await this.assertProcessingScope(req.user, normalized.employee_id);
    return this.recalculationService.refreshSummaries(
      req.user.companyId!,
      req.user.companyMembershipId ?? null,
      normalized,
    );
  }

  @Get('exemptions')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_summaries:read')
  @ApiListOperation(
    'Attendance Exemptions',
    'List employees exempt from attendance tracking',
  )
  async getExemptions(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
  ) {
    const scope = await this.hrAccessService.getAccessibleEmployeeIds(req.user);
    return this.exemptionService.listExempt(req.user.companyId!, scope);
  }

  @Get('exemptions/candidates')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_summaries:read')
  @ApiListOperation(
    'Attendance Exemption Candidates',
    'Suggest employees with no device assignment and no recent punches',
  )
  async getExemptionCandidates(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: QueryAttendanceExemptionCandidatesDto,
  ) {
    const scope = await this.hrAccessService.getAccessibleEmployeeIds(req.user);
    return this.exemptionService.listCandidates(
      req.user.companyId!,
      query,
      scope,
    );
  }

  @Put('exemptions')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_recalculation:execute')
  @ApiActionOperation(
    'Update Attendance Exemptions',
    'Exempt employees from attendance tracking (or clear it) and queue recalculation',
  )
  async updateExemptions(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: UpdateAttendanceExemptionsDto,
  ) {
    const scope = await this.hrAccessService.getAccessibleEmployeeIds(req.user);
    if (scope && dto.employee_ids.some((id) => !scope.includes(id)))
      throw new ForbiddenException(
        'Select employees within your attendance scope.',
      );
    return this.exemptionService.updateExemptions(
      req.user.companyId!,
      req.user.companyMembershipId ?? null,
      dto,
    );
  }

  @Get('daily-summaries')
  @UseGuards(PermissionsGuard)
  @Throttle({ default: { limit: 300, ttl: 60000 } })
  @Permissions('attendance_summaries:read')
  @ApiListOperation(
    'Attendance Daily Summaries',
    'List processed daily attendance summaries',
  )
  getDailySummaries(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: QueryAttendanceDailySummariesDto,
  ) {
    return this.dailySummaryService.findDailySummaries(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('daily-summaries/status-counts')
  @UseGuards(PermissionsGuard)
  @Throttle({ default: { limit: 300, ttl: 60000 } })
  @Permissions('attendance_summaries:read')
  @ApiActionOperation(
    'Attendance Daily Summary Status Counts',
    'Count daily summaries per attendance status for the given filters.',
  )
  getDailySummaryStatusCounts(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: QueryAttendanceDailySummariesDto,
  ) {
    return this.dailySummaryService.countDailySummariesByStatus(
      req.user.companyId!,
      query,
      req.user,
    );
  }

  @Get('reports/download')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_summaries:read')
  @ApiActionOperation(
    'Download Attendance Report',
    'Download filtered attendance summaries as XLSX, CSV, or PDF.',
  )
  async downloadReport(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: DownloadAttendanceReportDto,
    @Res() res: Response,
  ) {
    await this.attendanceReportService.downloadReport(res, req.user, query);
  }

  @Get('daily-summaries/:employeeId/:date')
  @UseGuards(PermissionsGuard)
  @Throttle({ default: { limit: 300, ttl: 60000 } })
  @Permissions('attendance_summaries:read')
  @ApiActionOperation(
    'Attendance Daily Summary',
    'Read one employee-day attendance summary without recalculating it.',
  )
  getOneDaySummary(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('date') date: string,
  ) {
    return this.dailySummaryService.findDailySummaries(
      req.user.companyId!,
      {
        employee_id: employeeId,
        from_date: date,
        to_date: date,
        page: 1,
        limit: 1,
      },
      req.user,
    );
  }

  @Get('processing/unmatched-logs')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:read')
  @ApiListOperation(
    'Unmatched Attendance Logs',
    'List processed events with unmatched employees',
  )
  async getUnmatchedLogs(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: QueryUnmatchedAttendanceLogsDto,
  ) {
    if (
      (await this.hrAccessService.getAccessibleEmployeeIds(req.user)) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide scope is required to review unmatched device events.',
      );
    }
    return this.dailySummaryService.findUnmatchedLogs(
      req.user.companyId!,
      query,
    );
  }

  @Get('processing/exceptions')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:read')
  @ApiListOperation(
    'Attendance Exceptions',
    'List attendance processing exceptions',
  )
  async getExceptions(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: QueryAttendanceExceptionsDto,
  ) {
    const scoped = await this.hrAccessService.getAccessibleEmployeeIds(
      req.user,
    );
    return this.exceptionService.findAll(req.user.companyId!, query, scoped);
  }

  @Get('processing/exceptions/status-counts')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:read')
  @ApiListOperation(
    'Attendance Exception Status Counts',
    'Count attendance processing exceptions per status for the given filters',
  )
  async getExceptionStatusCounts(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: QueryAttendanceExceptionsDto,
  ) {
    const scoped = await this.hrAccessService.getAccessibleEmployeeIds(
      req.user,
    );
    return this.exceptionService.countByStatus(
      req.user.companyId!,
      query,
      scoped,
    );
  }

  @Patch('processing/exceptions/:id')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:execute')
  @ApiActionOperation(
    'Update Attendance Exception',
    'Resolve or ignore an attendance processing exception',
  )
  async updateException(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAttendanceExceptionStatusDto,
  ) {
    const scoped = await this.hrAccessService.getAccessibleEmployeeIds(
      req.user,
    );
    return this.exceptionService.updateStatus(
      req.user.companyId!,
      id,
      dto,
      req.user.companyMembershipId ?? null,
      scoped,
    );
  }

  @Put('daily-summaries/:employeeId/:date/adjustment')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:execute')
  @ApiActionOperation(
    'Adjust Attendance Daily Summary',
    'Apply a manual adjustment while keeping raw punches unchanged',
  )
  async upsertAdjustment(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('date') date: string,
    @Body() dto: UpsertAttendanceDailySummaryAdjustmentDto,
  ) {
    await this.assertProcessingScope(req.user, employeeId);
    return this.dailySummaryService.upsertAdjustment(
      req.user.companyId!,
      employeeId,
      date,
      dto,
      req.user.companyMembershipId ?? null,
    );
  }

  @Delete('daily-summaries/:employeeId/:date/adjustment')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_processing:execute')
  @ApiActionOperation(
    'Clear Attendance Daily Summary Adjustment',
    'Remove the active manual adjustment and recompute from raw punches',
  )
  async clearAdjustment(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('date') date: string,
  ) {
    await this.assertProcessingScope(req.user, employeeId);
    return this.dailySummaryService.clearAdjustment(
      req.user.companyId!,
      employeeId,
      date,
    );
  }

  private async assertProcessingScope(
    actor: AuthenticatedUser,
    employeeId?: number,
  ) {
    const allowed = await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (
      allowed !== null &&
      (employeeId === undefined || !allowed.includes(employeeId))
    ) {
      throw new ForbiddenException(
        'Select an employee in your attendance scope.',
      );
    }
  }

  private normalizeRefreshDailySummariesDto(
    dto: RefreshAttendanceDailySummariesDto,
  ): RefreshAttendanceDailySummariesDto {
    return {
      ...dto,
      start_date: dto.start_date ?? dto.startDate,
      end_date: dto.end_date ?? dto.endDate,
      processing_source:
        dto.processing_source ??
        dto.processingSource ??
        (dto.mode === AttendanceRefreshModeEnum.FROM_RAW_LOGS
          ? AttendanceRefreshProcessingSourceEnum.DATABASE_ONLY
          : undefined),
      execution_mode:
        dto.execution_mode ??
        dto.executionMode ??
        (dto.execution === AttendanceRefreshExecutionEnum.SYNC
          ? AttendanceRefreshExecutionModeEnum.IMMEDIATE
          : dto.execution === AttendanceRefreshExecutionEnum.ASYNC
            ? AttendanceRefreshExecutionModeEnum.BACKGROUND
            : undefined),
      device_id: dto.device_id ?? this.toPositiveInteger(dto.deviceId),
      employee_id: dto.employee_id ?? this.toPositiveInteger(dto.employeeId),
    };
  }

  private toPositiveInteger(value: number | string | undefined) {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
}
