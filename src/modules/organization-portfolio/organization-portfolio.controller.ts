import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';
import type { Request } from 'express';
import { RequireCompanyWidePermissions } from '../../common/authorization/company-action-policy';
import { CurrentAuditContext } from '../../common/decorators/audit-request-context.decorator';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import {
  OrganizationWorkforceExportFormat,
  OrganizationWorkforceReportDto,
} from '../companies/dtos/organization-workforce-report.dto';
import { OrganizationAccessGuard } from '../companies/organization-access.guard';
import { AuthorizeOrganizationAction } from '../companies/organization-access.policy';
import { EmployeeImportPreviewRequestDto } from '../hr/employees/import/dto/employee-import-preview-request.dto';
import { OrganizationEmployeeIntake } from './organization-employee-intake.service';
import {
  CompanyOperationalBatchDto,
  PublishOperationalDefaultsDto,
} from './organization-operational-settings.dto';
import { OrganizationOperationalSettings } from './organization-operational-settings.service';
import { financeReportGrants } from './organization-portfolio-access.service';
import { OrganizationPortfolioReports } from './organization-portfolio-reports.service';
import {
  FinanceReportApprovalDto,
  OrganizationReportScheduleDto,
} from './organization-portfolio.dto';
import { OrganizationReportSchedules } from './organization-report-schedules.service';

type ActorRequest = Request & { user: AuthenticatedUser };

const optionalFormat = new ParseEnumPipe(OrganizationWorkforceExportFormat, {
  optional: true,
});

class GroupPayrollExportDto extends OrganizationWorkforceReportDto {
  @IsOptional()
  @IsEnum(OrganizationWorkforceExportFormat)
  format?: OrganizationWorkforceExportFormat;
}

function attachment(file: {
  buffer: Buffer;
  contentType: string;
  filename: string;
}) {
  return new StreamableFile(file.buffer, {
    type: file.contentType,
    disposition: `attachment; filename="${file.filename}"`,
  });
}

@ApiTags('Organization reporting and imports')
@ApiBearerAuth('access-token')
@Controller('organizations/:organizationId/portfolio')
@UseGuards(OrganizationAccessGuard)
export class OrganizationPortfolioController {
  constructor(
    private readonly reports: OrganizationPortfolioReports,
    private readonly schedules: OrganizationReportSchedules,
    private readonly intake: OrganizationEmployeeIntake,
    private readonly operationalSettings: OrganizationOperationalSettings,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  workspace(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
  ) {
    return this.reports.workspace(id, req.user);
  }

  @Get('payroll')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  payroll(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
    @Query() query: OrganizationWorkforceReportDto,
  ) {
    return this.reports.payroll(id, req.user, query);
  }

  @Get('payroll/export')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  async exportPayroll(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
    @Query() query: GroupPayrollExportDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return attachment(
      await this.reports.exportPayroll(
        id,
        req.user,
        query,
        context,
        query.format,
      ),
    );
  }

  @Get('schedules')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  listSchedules(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
  ) {
    return this.schedules.list(id, req.user);
  }

  @Post('schedules')
  @AuthorizeOrganizationAction('central-hr')
  createSchedule(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
    @Body() dto: OrganizationReportScheduleDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.schedules.create(id, req.user, dto, context);
  }

  @Post('schedules/:scheduleId/pause')
  @AuthorizeOrganizationAction('central-hr')
  pauseSchedule(
    @Param('organizationId', ParseIntPipe) id: number,
    @Param('scheduleId', ParseIntPipe) scheduleId: number,
    @Req() req: ActorRequest,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.schedules.pause(id, scheduleId, req.user, context);
  }

  @Get('deliveries')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  listDeliveries(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
  ) {
    return this.schedules.deliveries(id, req.user);
  }

  @Get('deliveries/:deliveryId/download')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  async download(
    @Param('organizationId', ParseIntPipe) id: number,
    @Param('deliveryId', ParseIntPipe) deliveryId: number,
    @Req() req: ActorRequest,
    @CurrentAuditContext() context: AuditRequestContext,
    @Query('format', optionalFormat) format?: OrganizationWorkforceExportFormat,
  ) {
    return attachment(
      await this.schedules.download(id, deliveryId, req.user, context, format),
    );
  }

  @Get('configuration/defaults')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  sharedDefaults(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
  ) {
    return this.operationalSettings.defaults(id, req.user, false);
  }

  @Get('configuration/defaults/manage')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('management')
  manageDefaults(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
  ) {
    return this.operationalSettings.defaults(id, req.user, true);
  }

  @Put('configuration/defaults/manage')
  @AuthorizeOrganizationAction('management')
  publishDefaults(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
    @Body() dto: PublishOperationalDefaultsDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.operationalSettings.publish(id, req.user, dto, context);
  }

  @Post('configuration/preview')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  previewConfiguration(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
    @Body() dto: CompanyOperationalBatchDto,
  ) {
    return this.operationalSettings.preview(id, req.user, dto);
  }

  @Post('configuration/apply')
  @AuthorizeOrganizationAction('central-hr')
  applyConfiguration(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
    @Body() dto: CompanyOperationalBatchDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.operationalSettings.apply(id, req.user, dto, context);
  }

  @Get('imports')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  history(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
  ) {
    return this.intake.history(id, req.user);
  }

  @Post('imports/preview')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    }),
  )
  preview(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: ActorRequest,
    @UploadedFile()
    file: { originalname: string; size: number; buffer: Buffer } | undefined,
    @Body() dto: EmployeeImportPreviewRequestDto,
    @Headers('idempotency-key') requestId: string | undefined,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.intake.preview(id, req.user, file, dto, requestId, context);
  }
}

@ApiTags('Organization reporting and imports')
@ApiBearerAuth('access-token')
@Controller('organization-reporting/finance-approval')
@UseGuards(TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
@Permissions(...financeReportGrants.flat(), 'payroll:workflow-manage')
export class CompanyFinanceReportApprovalController {
  constructor(private readonly reports: OrganizationPortfolioReports) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  get(@Req() req: ActorRequest) {
    return this.reports.financeApproval(req.user);
  }

  @Put()
  @Header('Cache-Control', 'private, no-store')
  update(
    @Req() req: ActorRequest,
    @Body() dto: FinanceReportApprovalDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.reports.updateFinanceApproval(req.user, dto, context);
  }
}
