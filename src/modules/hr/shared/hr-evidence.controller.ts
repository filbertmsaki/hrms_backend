import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  Permissions,
  PermissionsAny,
} from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { HrEvidenceProviderDto, SignedHrEvidenceDto } from './hr-evidence.dto';
import { HrEvidenceService } from './hr-evidence.service';

@Controller('hr/evidence')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class HrEvidenceController {
  constructor(private readonly evidence: HrEvidenceService) {}

  @Get('providers')
  @PermissionsAny('kpi:administer', 'training:configure')
  providers(
    @Req() req: { user: AuthenticatedUser },
    @Query('purpose') purpose: HrEvidenceProviderDto['purpose'],
  ) {
    if (purpose !== 'KPI' && purpose !== 'CREDENTIAL')
      throw new BadRequestException('Choose an evidence purpose.');
    return this.evidence.list(req.user, purpose);
  }

  @Post('providers')
  @PermissionsAny('kpi:administer', 'training:configure')
  configure(
    @Req() req: { user: AuthenticatedUser },
    @Body() dto: HrEvidenceProviderDto,
  ) {
    return this.evidence.configure(req.user, dto);
  }

  @Post('kpi-observations')
  @Permissions('kpi:administer')
  observations(
    @Req() req: { user: AuthenticatedUser },
    @Body() dto: SignedHrEvidenceDto,
  ) {
    return this.evidence.importKpi(req.user, dto);
  }
}
