import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { KpiPermissions, KpiRolesGuard } from './kpi-roles.guard';
import { KPI_PERMISSIONS as P } from './kpi-permissions';
import { KpiAnalyticsQueryDto } from './dto/kpi-analytics.dto';
import { KpiAnalyticsService } from './kpi-analytics.service';

type SessionRequest = Request & { user: AuthenticatedUser };
const management = [P.read];

@ApiTags('KPI Phase 5 Analytics')
@ApiBearerAuth('access-token')
@Controller('hr/kpi/analytics')
@UseGuards(AuthGuard('jwt'), TenantGuard, KpiRolesGuard)
export class KpiAnalyticsController {
  constructor(private readonly analytics: KpiAnalyticsService) {}

  @Get('overview')
  @KpiPermissions(P.selfService, ...management)
  overview(@Req() req: SessionRequest, @Query() query: KpiAnalyticsQueryDto) {
    return this.analytics.overview(req.user, query);
  }
  @Get('coverage')
  @KpiPermissions(P.selfService, ...management)
  coverage(@Req() req: SessionRequest, @Query() query: KpiAnalyticsQueryDto) {
    return this.analytics.coverage(req.user, query);
  }
  @Get('historical-definitions')
  @KpiPermissions(P.selfService, ...management)
  historicalDefinitions(
    @Req() req: SessionRequest,
    @Query() query: KpiAnalyticsQueryDto,
  ) {
    return this.analytics.historicalDefinitions(req.user, query);
  }
  @Get('subjects')
  @KpiPermissions(P.manage)
  subjects(@Req() req: SessionRequest, @Query() query: KpiAnalyticsQueryDto) {
    return this.analytics.subjects(req.user, query);
  }
  @Get('scorecards')
  @KpiPermissions(P.selfService, ...management)
  scorecards(@Req() req: SessionRequest, @Query() query: KpiAnalyticsQueryDto) {
    return this.analytics.scorecards(req.user, query);
  }
  @Get('evaluations')
  @KpiPermissions(P.selfService, ...management)
  evaluations(
    @Req() req: SessionRequest,
    @Query() query: KpiAnalyticsQueryDto,
  ) {
    return this.analytics.evaluations(req.user, query);
  }
  @Get('trends')
  @KpiPermissions(P.selfService, ...management)
  trends(@Req() req: SessionRequest, @Query() query: KpiAnalyticsQueryDto) {
    return this.analytics.trends(req.user, query);
  }

  @Get('scorecard-trends')
  @KpiPermissions(P.selfService, ...management)
  scorecardTrends(
    @Req() req: SessionRequest,
    @Query() query: KpiAnalyticsQueryDto,
  ) {
    return this.analytics.scorecardTrends(req.user, query);
  }

  @Get('comparisons')
  @KpiPermissions(P.companyAnalytics)
  comparisons(
    @Req() req: SessionRequest,
    @Query() query: KpiAnalyticsQueryDto,
  ) {
    return this.analytics.comparisons(req.user, query);
  }

  @Get('team')
  @KpiPermissions(P.manage)
  team(@Req() req: SessionRequest, @Query() query: KpiAnalyticsQueryDto) {
    return this.analytics.team(req.user, query);
  }

  @Get('ratings')
  @KpiPermissions(P.administer)
  ratings(@Req() req: SessionRequest, @Query() query: KpiAnalyticsQueryDto) {
    return this.analytics.ratings(req.user, query);
  }
}
