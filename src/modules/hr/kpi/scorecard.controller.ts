import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { KpiPermissions, KpiRolesGuard } from './kpi-roles.guard';
import { KPI_PERMISSIONS as P } from './kpi-permissions';
import {
  CloneDto,
  PolicyDraftDto,
  PolicyDto,
  PreviewDto,
  ScorecardCreateDto,
  ScorecardDraftDto,
  ScorecardTemplateDto,
  UseScorecardTemplateDto,
} from './dto/scorecard.dto';
import { ScorecardService } from './scorecard.service';

type SessionRequest = Request & { user: AuthenticatedUser };
const admins = [P.administer];
const managers = [P.manage];
const readers = [P.read];

@ApiTags('KPI Phase 2 Scorecards')
@ApiBearerAuth('access-token')
@Controller('hr/kpi')
@UseGuards(AuthGuard('jwt'), TenantGuard, KpiRolesGuard)
export class ScorecardController {
  constructor(private readonly service: ScorecardService) {}
  @Get('scorecards') @KpiPermissions(...readers) list(
    @Req() req: SessionRequest,
  ) {
    return this.service.list(req.user);
  }
  @Get('scorecards/me') @KpiPermissions(P.selfService, ...readers) mine(
    @Req() req: SessionRequest,
  ) {
    return this.service.mine(req.user);
  }
  @Post('scorecards') @KpiPermissions(...managers) create(
    @Req() req: SessionRequest,
    @Body() dto: ScorecardCreateDto,
  ) {
    return this.service.create(req.user, dto);
  }
  @Get('scorecards/:id') @KpiPermissions(P.selfService, ...readers) get(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.get(req.user, id);
  }
  @Patch('scorecards/:id/draft') @KpiPermissions(...managers) update(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ScorecardDraftDto,
  ) {
    return this.service.updateDraft(req.user, id, dto);
  }
  @Post('scorecards/:id/revisions') @KpiPermissions(...managers) revise(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.revise(req.user, id);
  }
  @Post('scorecards/:id/publish') @KpiPermissions(...managers) publish(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.publish(req.user, id);
  }
  @Post('scorecards/:id/activate') @KpiPermissions(...managers) activate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.activate(req.user, id);
  }
  @Post('scorecards/:id/clone') @KpiPermissions(...managers) clone(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CloneDto,
  ) {
    return this.service.clone(req.user, id, dto);
  }
  @Delete('scorecards/:id') @KpiPermissions(...managers) archive(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.archive(req.user, id);
  }
  @Post('scorecards/:id/preview') @KpiPermissions(...managers) preview(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PreviewDto,
  ) {
    return this.service.preview(req.user, id, dto);
  }

  @Get('scoring-policies') @KpiPermissions(...readers) policies(
    @Req() req: SessionRequest,
  ) {
    return this.service.listPolicies(req.user);
  }
  @Post('scoring-policies') @KpiPermissions(...admins) createPolicy(
    @Req() req: SessionRequest,
    @Body() dto: PolicyDto,
  ) {
    return this.service.createPolicy(req.user, dto);
  }
  @Get('scoring-policies/:id') @KpiPermissions(...readers) policy(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.getPolicy(req.user, id);
  }
  @Patch('scoring-policies/:id/draft') @KpiPermissions(...admins) updatePolicy(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PolicyDraftDto,
  ) {
    return this.service.updatePolicyDraft(req.user, id, dto);
  }
  @Post('scoring-policies/:id/revisions')
  @KpiPermissions(...admins)
  revisePolicy(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.revisePolicy(req.user, id);
  }
  @Post('scoring-policies/:id/publish')
  @KpiPermissions(...admins)
  publishPolicy(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.publishPolicy(req.user, id);
  }

  @Get('scorecard-templates') @KpiPermissions(...readers) templates(
    @Req() req: SessionRequest,
  ) {
    return this.service.listTemplates(req.user);
  }
  @Post('scorecard-templates') @KpiPermissions(...admins) createTemplate(
    @Req() req: SessionRequest,
    @Body() dto: ScorecardTemplateDto,
  ) {
    return this.service.createTemplate(req.user, dto);
  }
  @Patch('scorecard-templates/:id') @KpiPermissions(...admins) updateTemplate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ScorecardTemplateDto,
  ) {
    return this.service.updateTemplate(req.user, id, dto);
  }
  @Post('scorecard-templates/:id/publish')
  @KpiPermissions(...admins)
  publishTemplate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.publishTemplate(req.user, id);
  }
  @Post('scorecard-templates/:id/scorecards')
  @KpiPermissions(...managers)
  useTemplate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UseScorecardTemplateDto,
  ) {
    return this.service.useTemplate(req.user, id, dto);
  }
}
