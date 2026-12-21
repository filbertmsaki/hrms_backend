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
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { KpiReportQueryDto } from './dto/kpi-report.dto';
import { reportCsv, reportPdf, reportXlsx } from './kpi-report-export';
import { KpiReportService, type KpiReportKind } from './kpi-report.service';
import { KpiPermissions, KpiRolesGuard } from './kpi-roles.guard';
import { KPI_PERMISSIONS as P, kpiCan } from './kpi-permissions';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';

type SessionRequest = Request & { user: AuthenticatedUser };

@ApiTags('KPI Phase 6 Reports')
@ApiBearerAuth('access-token')
@Controller('hr/kpi/reports')
@UseGuards(AuthGuard('jwt'), TenantGuard, KpiRolesGuard)
export class KpiReportController {
  constructor(private readonly reports: KpiReportService) {}

  @Get(':kind')
  @KpiPermissions(P.read, P.selfService)
  async get(
    @Req() request: SessionRequest,
    @Param('kind') kind: string,
    @Query() query: KpiReportQueryDto,
    @Res() response: Response,
  ) {
    if (
      !['individual', 'department', 'branch', 'hr', 'executive'].includes(kind)
    )
      throw new BadRequestException('Unknown report type');
    const format = query.format;
    const { format: ignoredFormat, ...reportQuery } = query;
    void ignoredFormat;
    let actor = request.user;
    if (format && format !== 'json') {
      if (kpiCan(actor, P.exportReports)) {
        actor = narrowActorToPermissions(actor, [P.exportReports]);
      } else if (
        kind === 'individual' &&
        kpiCan(actor, P.exportOwnReports) &&
        actor.employeeId &&
        (!reportQuery.employeeId || reportQuery.employeeId === actor.employeeId)
      ) {
        reportQuery.employeeId = actor.employeeId;
      } else {
        throw new ForbiddenException(
          'Authorization to export this KPI report is required.',
        );
      }
    }
    const document = await this.reports.create(
      actor,
      kind as KpiReportKind,
      reportQuery,
    );
    if (!format || format === 'json') return response.json(document);
    const bytes =
      format === 'csv'
        ? reportCsv(document)
        : format === 'pdf'
          ? await reportPdf(document)
          : await reportXlsx(document);
    response.setHeader(
      'Content-Type',
      format === 'pdf'
        ? 'application/pdf'
        : format === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="kpi-${kind}-report.${format}"`,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    return response.send(bytes);
  }
}
