import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { RequireCompanyWidePermissions } from '../../../../common/authorization/company-action-policy';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  OpeningObligationBatchDto,
  OpeningObligationDecisionDto,
  OpeningObligationRemittanceDto,
} from './opening-obligation.dto';
import {
  obligationRead,
  obligationReview,
  OpeningObligationService,
} from './opening-obligation.service';

type Authed = Request & { user: AuthenticatedUser };

@Controller('opening-balances/obligations')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
export class OpeningObligationController {
  constructor(private readonly obligations: OpeningObligationService) {}

  @Get()
  @PermissionsAny(...obligationRead)
  @Header('Cache-Control', 'private, no-store')
  workspace(@Req() req: Authed) {
    return this.obligations.workspace(req.user);
  }

  @Get('batches/:id')
  @PermissionsAny(...obligationRead)
  @Header('Cache-Control', 'private, no-store')
  detail(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Query('after_id', new ParseIntPipe({ optional: true })) after?: number,
  ) {
    return this.obligations.detail(req.user, id, after);
  }

  @Get('batches/:id/evidence')
  @PermissionsAny(...obligationRead)
  @Header('Cache-Control', 'private, no-store')
  async evidence(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    const exported = await this.obligations.evidence(req.user, id);
    return new StreamableFile(Buffer.from(JSON.stringify(exported, null, 2)), {
      type: 'application/json',
      disposition: `attachment; filename="payroll-opening-obligations-${id}.json"`,
    });
  }

  @Post('validate')
  @Permissions('payroll:accounting')
  @Header('Cache-Control', 'private, no-store')
  dryRun(@Req() req: Authed, @Body() dto: OpeningObligationBatchDto) {
    return this.obligations.dryRun(req.user, dto);
  }

  @Post('batches')
  @Permissions('payroll:accounting')
  @Header('Cache-Control', 'private, no-store')
  stage(@Req() req: Authed, @Body() dto: OpeningObligationBatchDto) {
    return this.obligations.stage(req.user, dto);
  }

  @Post('batches/:id/decision')
  @PermissionsAny(...obligationReview)
  decide(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: OpeningObligationDecisionDto,
  ) {
    return this.obligations.decide(req.user, id, dto);
  }

  @Post('liabilities/:id/remittances')
  @Permissions('payroll:payments-confirm')
  remittance(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: OpeningObligationRemittanceDto,
  ) {
    return this.obligations.remittance(req.user, id, dto);
  }
}
