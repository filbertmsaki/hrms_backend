import {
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
  AchievementActivityDto,
  AchievementActivityUpdateDto,
  AchievementDraftDto,
  AchievementReviewDto,
  AchievementUpdateDto,
  EvidenceRuleDto,
  EvidenceUploadDto,
} from './dto/achievement.dto';
import { AchievementService } from './achievement.service';

type SessionRequest = Request & { user: AuthenticatedUser };
const managers = [P.manage];
const readers = [P.selfService, P.read];

@ApiTags('KPI Phase 3 Achievements')
@ApiBearerAuth('access-token')
@Controller('hr/kpi')
@UseGuards(AuthGuard('jwt'), TenantGuard, KpiRolesGuard)
export class AchievementController {
  constructor(private readonly service: AchievementService) {}
  @Get('me/achievements') @KpiPermissions(...readers) mine(
    @Req() req: SessionRequest,
  ) {
    return this.service.mine(req.user);
  }
  @Get('achievements/pending') @KpiPermissions(...managers) pending(
    @Req() req: SessionRequest,
    @Query('status') status?: string,
  ) {
    return this.service.pending(req.user, status);
  }
  @Post('achievements') @KpiPermissions(...readers) create(
    @Req() req: SessionRequest,
    @Body() dto: AchievementDraftDto,
  ) {
    return this.service.create(req.user, dto);
  }
  @Get('assignments/:id/verified-training')
  @KpiPermissions(...readers, ...managers)
  verifiedTraining(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.verifiedTraining(req.user, id);
  }
  @Get('assignments/:id/verified-operational')
  @KpiPermissions(...readers, ...managers)
  verifiedOperational(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.verifiedOperational(req.user, id);
  }
  @Get('achievements/:id') @KpiPermissions(...readers) get(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.get(req.user, id);
  }
  @Post('achievements/:id/activities')
  @KpiPermissions(P.selfService)
  addActivity(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AchievementActivityDto,
  ) {
    return this.service.addActivity(req.user, id, dto);
  }
  @Patch('achievements/:id/activities/:activityId')
  @KpiPermissions(P.selfService)
  updateActivity(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() dto: AchievementActivityUpdateDto,
  ) {
    return this.service.updateActivity(req.user, id, activityId, dto);
  }
  @Post('achievements/:id/activities/:activityId/evidence')
  @KpiPermissions(P.selfService)
  uploadActivityEvidence(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() dto: EvidenceUploadDto,
  ) {
    return this.service.uploadActivityEvidence(req.user, id, activityId, dto);
  }
  @Get('achievements/:id/activities/:activityId/evidence/:evidenceId')
  @KpiPermissions(...readers)
  downloadActivityEvidence(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Param('evidenceId', ParseIntPipe) evidenceId: number,
  ) {
    return this.service.downloadActivityEvidence(
      req.user,
      id,
      activityId,
      evidenceId,
    );
  }
  @Delete('achievements/:id/activities/:activityId')
  @KpiPermissions(P.selfService)
  removeActivity(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body('rowVersion', ParseIntPipe) rowVersion: number,
  ) {
    return this.service.removeActivity(req.user, id, activityId, rowVersion);
  }
  @Patch('achievements/:id/draft') @KpiPermissions(...readers) update(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AchievementUpdateDto,
  ) {
    return this.service.update(req.user, id, dto);
  }
  @Post('achievements/:id/submit') @KpiPermissions(...readers) submit(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AchievementReviewDto,
  ) {
    return this.service.submit(req.user, id, dto.rowVersion);
  }
  @Post('achievements/:id/review') @KpiPermissions(...managers) review(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AchievementReviewDto,
  ) {
    return this.service.startReview(req.user, id, dto.rowVersion);
  }
  @Post('achievements/:id/approve') @KpiPermissions(...managers) approve(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AchievementReviewDto,
  ) {
    return this.service.decide(req.user, id, 'approved', dto);
  }
  @Post('achievements/:id/return')
  @KpiPermissions(...managers)
  returnForCorrection(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AchievementReviewDto,
  ) {
    return this.service.decide(req.user, id, 'returned', dto);
  }
  @Post('achievements/:id/reject') @KpiPermissions(...managers) reject(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AchievementReviewDto,
  ) {
    return this.service.decide(req.user, id, 'rejected', dto);
  }
  @Post('achievements/:id/correction') @KpiPermissions(...managers) correction(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.correction(req.user, id);
  }
  @Post('achievements/:id/evidence') @KpiPermissions(...readers) upload(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvidenceUploadDto,
  ) {
    return this.service.upload(req.user, id, dto);
  }
  @Get('achievements/:id/evidence/:evidenceId')
  @KpiPermissions(...readers)
  download(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('evidenceId', ParseIntPipe) evidenceId: number,
  ) {
    return this.service.download(req.user, id, evidenceId);
  }
  @Put('definition-versions/:id/evidence-rule')
  @KpiPermissions(P.administer)
  evidenceRule(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvidenceRuleDto,
  ) {
    return this.service.evidenceRule(req.user, id, dto.required);
  }
}
