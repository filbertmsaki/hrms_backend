import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentAuditContext } from '../../common/decorators/audit-request-context.decorator';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import {
  GrantOrganizationAppointmentDto,
  OrganizationAppointmentReasonDto,
} from './dtos/organization-appointment.dto';
import {
  OrganizationCandidateQueryDto,
  OrganizationCompanyDto,
  UpdateOrganizationProfileDto,
  UpdateOrganizationWorkforceDto,
} from './dtos/organization-management.dto';
import { OrganizationAccessGuard } from './organization-access.guard';
import { AuthorizeOrganizationAction } from './organization-access.policy';
import { OrganizationsService } from './organizations.service';
import {
  OrganizationWorkforceExportFormat,
  OrganizationWorkforceReportDto,
} from './dtos/organization-workforce-report.dto';
import { exportOrganizationWorkforceReport } from './organization-workforce-exports';
import { OrganizationWorkforceReportService } from './organization-workforce-report.service';

type OrganizationRequest = Request & { user: AuthenticatedUser };

@ApiTags('Organizations')
@ApiBearerAuth('access-token')
@Controller('organizations')
@UseGuards(OrganizationAccessGuard)
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    private readonly workforce: OrganizationWorkforceReportService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('discover')
  discover(@Req() req: OrganizationRequest) {
    return this.organizations.discover(req.user);
  }

  @Get(':organizationId/companies')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('directory')
  companies(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
  ) {
    return this.organizations.listCompanies(req.user, id);
  }

  @Get(':organizationId/profile')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('management')
  profile(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
  ) {
    return this.organizations.getProfile(id, req.user);
  }

  @Patch(':organizationId/profile')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('management')
  updateProfile(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
    @Body() dto: UpdateOrganizationProfileDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.organizations.updateProfile(id, dto, req.user, context);
  }

  @Patch(':organizationId/workforce-settings')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('management')
  updateWorkforce(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
    @Body() dto: UpdateOrganizationWorkforceDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.organizations.updateWorkforce(id, dto, req.user, context);
  }

  @Post(':organizationId/companies')
  @AuthorizeOrganizationAction('management')
  provisionCompany(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
    @Body() dto: OrganizationCompanyDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.organizations.provisionCompany(id, dto, req.user, context);
  }

  @Get(':organizationId/workforce-report')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('workforce-reporting')
  workforceReport(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
    @Query() query: OrganizationWorkforceReportDto,
  ) {
    return this.workforce.report(req.user, id, query);
  }

  @Get(':organizationId/workforce-report/export/:format')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('workforce-reporting')
  async workforceExport(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
    @Param('format', new ParseEnumPipe(OrganizationWorkforceExportFormat))
    format: OrganizationWorkforceExportFormat,
    @Query() query: OrganizationWorkforceReportDto,
  ) {
    const report = await this.workforce.report(req.user, id, query);
    const { buffer, contentType, filename } =
      await exportOrganizationWorkforceReport(report, format);
    return new StreamableFile(buffer, {
      type: contentType,
      disposition: `attachment; filename="${filename}"`,
    });
  }

  @Get(':organizationId/appointments')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('management')
  appointments(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
  ) {
    return this.organizations.listAppointments(id, req.user);
  }

  @Get(':organizationId/appointment-candidates')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('management')
  candidates(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
    @Query() query: OrganizationCandidateQueryDto,
  ) {
    return this.organizations.searchAppointmentCandidates(
      id,
      req.user,
      query.search,
    );
  }

  @Post(':organizationId/appointments')
  @AuthorizeOrganizationAction('management')
  grant(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
    @Body() dto: GrantOrganizationAppointmentDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.organizations.grant(id, dto, req.user, context);
  }

  @Post(':organizationId/appointments/:appointmentId/revoke')
  @AuthorizeOrganizationAction('management')
  revoke(
    @Req() req: OrganizationRequest,
    @Param('organizationId', ParseIntPipe) id: number,
    @Param('appointmentId', ParseIntPipe) appointmentId: number,
    @Body() dto: OrganizationAppointmentReasonDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.organizations.revoke(
      id,
      appointmentId,
      req.user,
      dto.reason,
      context,
    );
  }
}
