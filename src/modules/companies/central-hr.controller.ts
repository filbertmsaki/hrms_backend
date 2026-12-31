import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Put,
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
import { CentralHrService } from './central-hr.service';
import { CentralHrTemplatesService } from './central-hr-templates.service';
import {
  AdoptCentralHrTemplateDto,
  CentralHrCompanyQuery,
  CentralHrEmployeeQuery,
  CentralHrPageQuery,
  CentralHrReportQuery,
  PublishCentralHrTemplateDto,
} from './dtos/central-hr.dto';
import { OrganizationAccessGuard } from './organization-access.guard';
import { AuthorizeOrganizationAction } from './organization-access.policy';

type OrganizationRequest = Request & { user: AuthenticatedUser };

@ApiTags('Central HR')
@ApiBearerAuth('access-token')
@Controller('organizations/:organizationId')
@UseGuards(OrganizationAccessGuard)
export class CentralHrController {
  constructor(
    private readonly hr: CentralHrService,
    private readonly templates: CentralHrTemplatesService,
  ) {}

  @Get('central-hr')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  overview(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: OrganizationRequest,
    @Query() query: CentralHrCompanyQuery,
  ) {
    return this.hr.overview(id, req.user, query);
  }

  @Get('central-hr/report')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  report(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: OrganizationRequest,
    @Query() query: CentralHrReportQuery,
  ) {
    return this.hr.report(id, req.user, query);
  }

  @Get('central-hr/report/export')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  async exportReport(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: OrganizationRequest,
    @Query() query: CentralHrReportQuery,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    const file = await this.hr.exportReport(id, req.user, query, context);
    return new StreamableFile(file.buffer, {
      type: file.contentType,
      disposition: `attachment; filename="${file.filename}"`,
    });
  }

  @Get('central-hr/employees')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  employees(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: OrganizationRequest,
    @Query() query: CentralHrEmployeeQuery,
  ) {
    return this.hr.employees(id, req.user, query);
  }

  @Get('central-hr/approvals')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  approvals(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: OrganizationRequest,
    @Query() query: CentralHrPageQuery,
  ) {
    return this.hr.approvals(id, req.user, query);
  }

  @Get('central-hr/templates')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('central-hr')
  catalog(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: OrganizationRequest,
    @Query() query: CentralHrCompanyQuery,
  ) {
    return this.templates.catalog(id, req.user, query.company_id);
  }

  @Get('hr-templates')
  @Header('Cache-Control', 'private, no-store')
  @AuthorizeOrganizationAction('management')
  published(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: OrganizationRequest,
  ) {
    return this.templates.published(id, req.user);
  }

  @Post('hr-templates')
  @AuthorizeOrganizationAction('management')
  publish(
    @Param('organizationId', ParseIntPipe) id: number,
    @Req() req: OrganizationRequest,
    @Body() dto: PublishCentralHrTemplateDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.templates.publish(id, req.user, dto, context);
  }

  @Put('central-hr/companies/:companyId/templates')
  @AuthorizeOrganizationAction('central-hr')
  adopt(
    @Param('organizationId', ParseIntPipe) id: number,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Req() req: OrganizationRequest,
    @Body() dto: AdoptCentralHrTemplateDto,
    @CurrentAuditContext() context: AuditRequestContext,
  ) {
    return this.templates.adopt(id, companyId, req.user, dto, context);
  }
}
