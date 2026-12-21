import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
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
  CreatePaymentBatchDto,
  DecidePaymentBatchDto,
  FundingAccountDto,
  PaymentEvidenceDto,
  ImportPaymentBatchResultsDto,
  RecordPaymentBatchResultsDto,
  SubmitPaymentBatchDto,
} from '../dto/payroll-payment-batch.dto';
import { PayrollPaymentBatchService } from '../services/payroll-payment-batch.service';

type Authed = Request & { user: AuthenticatedUser };
const paymentReaders = [
  'payroll:runs-read',
  'payroll:runs-process',
  'payroll:runs-approve',
  'payroll:workflow-manage',
  'payroll:payments-confirm',
];

@Controller('payroll/payments')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
export class PayrollPaymentBatchController {
  constructor(private readonly batches: PayrollPaymentBatchService) {}

  @Get('funding-accounts')
  @PermissionsAny(...paymentReaders)
  @Header('Cache-Control', 'private, no-store')
  funding(@Req() request: Authed) {
    return this.batches.fundingAccounts(request.user);
  }

  @Post('funding-accounts')
  @Permissions('payroll:runs-process')
  createFunding(@Req() request: Authed, @Body() dto: FundingAccountDto) {
    return this.batches.createFundingAccount(request.user, dto);
  }

  @Post('funding-accounts/:id/verify')
  @PermissionsAny('payroll:runs-approve', 'payroll:workflow-manage')
  verifyFunding(
    @Req() request: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PaymentEvidenceDto,
  ) {
    return this.batches.decideFundingAccount(request.user, id, dto.evidence);
  }

  @Post('funding-accounts/:id/disable')
  @PermissionsAny('payroll:runs-approve', 'payroll:workflow-manage')
  disableFunding(
    @Req() request: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PaymentEvidenceDto,
  ) {
    return this.batches.decideFundingAccount(
      request.user,
      id,
      dto.evidence,
      true,
    );
  }

  @Get('periods/:periodId')
  @PermissionsAny(...paymentReaders)
  @Header('Cache-Control', 'private, no-store')
  workspace(
    @Req() request: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
  ) {
    return this.batches.workspace(request.user, periodId);
  }

  @Get('periods/:periodId/report.csv')
  @Permissions('payroll:runs-export')
  @Header('Cache-Control', 'private, no-store')
  async reconciliationReport(
    @Req() request: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
  ) {
    return new StreamableFile(
      await this.batches.reconciliationReport(request.user, periodId),
      {
        type: 'text/csv; charset=utf-8',
        disposition:
          'attachment; filename="payroll-payments-' + periodId + '.csv"',
      },
    );
  }

  @Post('periods/:periodId/batches')
  @Permissions('payroll:runs-process')
  create(
    @Req() request: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: CreatePaymentBatchDto,
  ) {
    return this.batches.createBatch(request.user, periodId, dto);
  }

  @Post('batches/:id/decision')
  @PermissionsAny(
    'payroll:runs-process',
    'payroll:runs-approve',
    'payroll:workflow-manage',
    'payroll:payments-confirm',
  )
  decide(
    @Req() request: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePaymentBatchDto,
  ) {
    return this.batches.decideBatch(request.user, id, dto);
  }

  @Get('batches/:id/file')
  @Permissions('payroll:payments-confirm')
  @Header('Cache-Control', 'private, no-store')
  async file(@Req() request: Authed, @Param('id', ParseIntPipe) id: number) {
    const { buffer, filename } = await this.batches.download(request.user, id);
    return new StreamableFile(buffer, {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="' + filename + '"',
    });
  }

  @Post('batches/:id/submitted')
  @Permissions('payroll:payments-confirm')
  submit(
    @Req() request: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SubmitPaymentBatchDto,
  ) {
    return this.batches.submitted(request.user, id, dto);
  }

  @Post('batches/:id/results')
  @Permissions('payroll:payments-confirm')
  results(
    @Req() request: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordPaymentBatchResultsDto,
  ) {
    return this.batches.recordResults(request.user, id, dto.results);
  }

  @Post('batches/:id/results-import')
  @Permissions('payroll:payments-confirm')
  importResults(
    @Req() request: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ImportPaymentBatchResultsDto,
  ) {
    return this.batches.importResults(request.user, id, dto.csv);
  }
}
