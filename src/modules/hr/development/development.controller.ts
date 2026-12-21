import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Response } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { reportCsv, reportPdf, reportXlsx } from '../kpi/kpi-report-export';
import { HrEvidencePollService } from '../shared/hr-evidence-poll.service';
import {
  DevelopmentOverviewDto,
  developmentPermissions,
} from './development-overview.dto';
import { DevelopmentOverviewService } from './development-overview.service';
import {
  AdoptHrTemplateDto,
  GroupTemplatesService,
  ShareHrTemplateDto,
} from './group-templates.service';

type Request = { user: AuthenticatedUser };

@Controller('hr/development')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class DevelopmentController {
  constructor(
    private readonly metrics: DevelopmentOverviewService,
    private readonly templates: GroupTemplatesService,
    private readonly scheduler: HrEvidencePollService,
  ) {}

  @Get('scope')
  @PermissionsAny(...developmentPermissions)
  scope(@Req() req: Request) {
    return this.metrics.scope(req.user);
  }

  @Get('overview')
  @PermissionsAny(...developmentPermissions)
  overview(@Req() req: Request, @Query() filters: DevelopmentOverviewDto) {
    return this.metrics.overview(req.user, filters);
  }

  @Get('overview/:format')
  @PermissionsAny(
    'training:export',
    'engagement:export',
    'engagement:reward-export',
    'kpi_reports:export',
  )
  async export(
    @Req() req: Request,
    @Param('format') format: string,
    @Query() filters: DevelopmentOverviewDto,
    @Res() res: Response,
  ) {
    if (format !== 'csv' && format !== 'xlsx' && format !== 'pdf')
      throw new NotFoundException('Report format not found.');
    const report = await this.metrics.report(req.user, filters);
    res.set('Cache-Control', 'private, no-store');
    res.attachment(`people-development.${format}`);
    if (format === 'csv') return res.type('text/csv').send(reportCsv(report));
    if (format === 'xlsx')
      return res
        .type(
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        .send(await reportXlsx(report));
    return res.type('application/pdf').send(await reportPdf(report));
  }

  @Get('templates')
  @Permissions('kpi:administer')
  library(@Req() req: Request) {
    return this.templates.library(req.user);
  }

  @Post('templates')
  @Permissions('kpi:administer')
  publish(@Req() req: Request, @Body() dto: ShareHrTemplateDto) {
    return this.templates.share(req.user, dto);
  }

  @Post('templates/:id/adoptions')
  @Permissions('kpi:administer')
  adopt(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AdoptHrTemplateDto,
  ) {
    return this.templates.adopt(req.user, id, dto);
  }

  @Post('templates/:id/withdraw')
  @Permissions('kpi:administer')
  withdraw(@Req() req: Request, @Param('id', ParseIntPipe) id: number) {
    return this.templates.withdraw(req.user, id);
  }

  @Post('kpi-connections/:code/sync')
  @Permissions('kpi:administer')
  sync(@Req() req: Request, @Param('code') code: string) {
    return this.scheduler.runNow(req.user, code);
  }
}
