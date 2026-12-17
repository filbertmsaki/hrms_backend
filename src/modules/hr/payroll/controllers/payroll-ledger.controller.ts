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
  LedgerDecisionDto,
  LedgerDraftDto,
  LedgerErpDestinationDto,
  LedgerErpOutcomeDto,
  LedgerErpQueueDto,
  LedgerEvidenceDto,
  LedgerPeriodDto,
} from '../dto/payroll-ledger.dto';
import {
  ledgerRead,
  ledgerReview,
  PayrollLedgerService,
} from '../services/payroll-ledger.service';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll/ledger')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
export class PayrollLedgerController {
  constructor(private readonly ledger: PayrollLedgerService) {}

  @Get()
  @PermissionsAny(...ledgerRead)
  @Header('Cache-Control', 'private, no-store')
  workspace(@Req() req: Authed, @Query('month') month?: string) {
    return this.ledger.workspace(req.user, month);
  }

  @Get('journals/:id')
  @PermissionsAny(...ledgerRead)
  @Header('Cache-Control', 'private, no-store')
  journal(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.ledger.journal(req.user, id);
  }

  @Post('periods')
  @Permissions('payroll:accounting')
  openPeriod(@Req() req: Authed, @Body() dto: LedgerPeriodDto) {
    return this.ledger.openPeriod(req.user, dto.month_start);
  }

  @Post('periods/:month/close')
  @PermissionsAny(...ledgerReview)
  closePeriod(
    @Req() req: Authed,
    @Param('month') month: string,
    @Body() dto: LedgerEvidenceDto,
  ) {
    return this.ledger.closePeriod(req.user, month, dto.evidence);
  }

  @Post('sync')
  @Permissions('payroll:accounting')
  sync(@Req() req: Authed) {
    return this.ledger.sync(req.user);
  }

  @Post('drafts')
  @Permissions('payroll:accounting')
  draft(@Req() req: Authed, @Body() dto: LedgerDraftDto) {
    return this.ledger.createDraft(req.user, dto);
  }

  @Post('drafts/:id/decision')
  @PermissionsAny(...ledgerReview)
  decide(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: LedgerDecisionDto,
  ) {
    return this.ledger.decideDraft(req.user, id, dto);
  }

  @Post('erp/destinations')
  @Permissions('payroll:accounting')
  saveDestination(@Req() req: Authed, @Body() dto: LedgerErpDestinationDto) {
    return this.ledger.destination(req.user, dto);
  }

  @Post('erp/deliveries')
  @Permissions('payroll:accounting')
  queueExport(@Req() req: Authed, @Body() dto: LedgerErpQueueDto) {
    return this.ledger.queueExport(req.user, dto);
  }

  @Get('erp/deliveries/:id/file')
  @Permissions('payroll:accounting')
  @Header('Cache-Control', 'private, no-store')
  async download(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Query('format') input?: string,
  ) {
    const format = input === 'csv' ? 'csv' : 'json';
    return new StreamableFile(
      await this.ledger.downloadExport(req.user, id, format),
      {
        type: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json',
        disposition:
          'attachment; filename="payroll-ledger-' + id + '.' + format + '"',
      },
    );
  }

  @Post('erp/deliveries/:id/outcome')
  @Permissions('payroll:accounting')
  outcome(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: LedgerErpOutcomeDto,
  ) {
    return this.ledger.exportOutcome(req.user, id, dto);
  }
}
