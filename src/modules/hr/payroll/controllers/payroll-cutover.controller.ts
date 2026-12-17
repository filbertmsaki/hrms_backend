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
  CutoverBatchDto,
  CutoverDecisionDto,
  CutoverRemittanceDto,
} from '../dto/payroll-cutover.dto';
import {
  cutoverRead,
  cutoverReview,
  PayrollCutoverService,
} from '../services/payroll-cutover.service';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll/cutover')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
export class PayrollCutoverController {
  constructor(private readonly cutover: PayrollCutoverService) {}

  @Get()
  @PermissionsAny(...cutoverRead)
  @Header('Cache-Control', 'private, no-store')
  workspace(@Req() req: Authed) {
    return this.cutover.workspace(req.user);
  }

  @Get('batches/:id')
  @PermissionsAny(...cutoverRead)
  @Header('Cache-Control', 'private, no-store')
  detail(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Query('after_id', new ParseIntPipe({ optional: true })) after?: number,
  ) {
    return this.cutover.detail(req.user, id, after);
  }

  @Get('batches/:id/evidence')
  @PermissionsAny(...cutoverRead)
  @Header('Cache-Control', 'private, no-store')
  async evidence(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    const exported = await this.cutover.evidence(req.user, id);
    return new StreamableFile(Buffer.from(JSON.stringify(exported, null, 2)), {
      type: 'application/json',
      disposition: `attachment; filename="payroll-cutover-${id}.json"`,
    });
  }

  @Post('validate')
  @Permissions('payroll:accounting')
  @Header('Cache-Control', 'private, no-store')
  dryRun(@Req() req: Authed, @Body() dto: CutoverBatchDto) {
    return this.cutover.dryRun(req.user, dto);
  }

  @Post('batches')
  @Permissions('payroll:accounting')
  @Header('Cache-Control', 'private, no-store')
  stage(@Req() req: Authed, @Body() dto: CutoverBatchDto) {
    return this.cutover.stage(req.user, dto);
  }

  @Post('batches/:id/decision')
  @PermissionsAny(...cutoverReview)
  decide(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CutoverDecisionDto,
  ) {
    return this.cutover.decide(req.user, id, dto);
  }

  @Post('liabilities/:id/remittances')
  @Permissions('payroll:payments-confirm')
  remittance(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CutoverRemittanceDto,
  ) {
    return this.cutover.remittance(req.user, id, dto);
  }
}
