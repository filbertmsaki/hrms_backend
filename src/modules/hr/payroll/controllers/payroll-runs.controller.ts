import {
  Body,
  Controller,
  DefaultValuePipe,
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
import {
  AuthorizeCompanyAction,
  RequireCompanyWidePermissions,
} from '../../../../common/authorization/company-action-policy';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  PayrollPeriodInputDto,
  ImportApprovedEarningsDto,
  CancelPayrollCalculationDto,
  PayrollRunVersionDto,
  PayrollRunOverrideDto,
  PayrollMovementDto,
  PayrollSettlementDto,
  ReviewPayrollPaymentMonthsDto,
  WithdrawPayrollPaymentMonthReviewDto,
  PayrollStatementDto,
} from '../dto/payroll-run.dto';
import { PayrollRunService } from '../services/payroll-run.service';
import { PayrollWageAdjustmentsService } from '../services/payroll-wage-adjustments.service';
import {
  DecidePayrollWageAdjustmentDto,
  DirectWageReleaseReceiptDto,
  RequestPayrollWageAdjustmentDto,
  WageHoldNoticeDto,
  WageHoldPolicyDto,
} from '../dto/payroll-wage-adjustment.dto';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll/runs')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
export class PayrollRunsController {
  constructor(
    private readonly runs: PayrollRunService,
    private readonly wages: PayrollWageAdjustmentsService,
  ) {}

  @Get('wage-hold-policies')
  @PermissionsAny(
    'payroll:runs-read',
    'payroll:inputs',
    'payroll:inputs-approve',
  )
  listWageHoldPolicies(@Req() req: Authed) {
    return this.wages.policies(req.user);
  }

  @Post('wage-hold-policies')
  @Permissions('payroll:inputs')
  createWageHoldPolicy(@Req() req: Authed, @Body() dto: WageHoldPolicyDto) {
    return this.wages.createPolicy(req.user, dto);
  }

  @Post('wage-hold-policies/:id/approve')
  @Permissions('payroll:inputs-approve')
  approveWageHoldPolicy(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.wages.approvePolicy(req.user, id);
  }

  @Get('periods/:periodId/wage-adjustments')
  @PermissionsAny(
    'payroll:runs-read',
    'payroll:inputs',
    'payroll:inputs-approve',
    'payroll:payments-confirm',
  )
  @Header('Cache-Control', 'private, no-store')
  listWageAdjustments(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
  ) {
    return this.wages.list(req.user, periodId);
  }

  @Get('periods/:periodId/wage-adjustments.xlsx')
  @AuthorizeCompanyAction('payroll.run.export')
  @Header('Cache-Control', 'private, no-store')
  async exportWageAdjustments(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
  ) {
    return new StreamableFile(
      await this.wages.exportReport(req.user, periodId),
      {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        disposition: `attachment; filename="payroll-wage-adjustments-${periodId}.xlsx"`,
      },
    );
  }

  @Post('periods/:periodId/wage-adjustments')
  @Permissions('payroll:inputs')
  requestWageAdjustment(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: RequestPayrollWageAdjustmentDto,
  ) {
    return this.wages.request(req.user, periodId, dto);
  }

  @Post('periods/:periodId/wage-adjustments/:id/decision')
  @Permissions('payroll:inputs-approve')
  decideWageAdjustment(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePayrollWageAdjustmentDto,
  ) {
    return this.wages.decide(req.user, periodId, id, dto);
  }

  @Post('periods/:periodId/wage-adjustments/:id/notice')
  @Permissions('payroll:inputs-approve')
  recordWageHoldNotice(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: WageHoldNoticeDto,
  ) {
    return this.wages.recordNotice(req.user, periodId, id, dto);
  }

  @Post('periods/:periodId/wage-adjustments/:id/review')
  @Permissions('payroll:inputs-approve')
  recordWageHoldReview(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: WageHoldNoticeDto,
  ) {
    return this.wages.recordNotice(req.user, periodId, id, dto, true);
  }

  @Post('periods/:periodId/wage-adjustments/:id/receipts')
  @Permissions('payroll:payments-confirm')
  recordDirectWageReleaseReceipt(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DirectWageReleaseReceiptDto,
  ) {
    return this.wages.recordDirectReceipt(req.user, periodId, id, dto);
  }

  @Get('periods/:periodId')
  @Permissions('payroll:runs-read')
  get(@Req() req: Authed, @Param('periodId', ParseIntPipe) periodId: number) {
    return this.runs.get(req.user, periodId);
  }

  @Get('periods/:periodId/report.xlsx')
  @AuthorizeCompanyAction('payroll.run.export')
  @Header('Cache-Control', 'private, no-store')
  async exportReport(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
  ) {
    const { buffer, filename } = await this.runs.exportReport(
      req.user,
      periodId,
    );
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="${filename}"`,
    });
  }

  @Post('periods/:periodId/calculate')
  @Permissions('payroll:runs-process')
  calculate(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollRunVersionDto,
  ) {
    return this.runs.calculate(req.user, periodId, dto.expected_version);
  }

  @Post('periods/:periodId/cancel-calculation')
  @Permissions('payroll:runs-process')
  cancelCalculation(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: CancelPayrollCalculationDto,
  ) {
    return this.runs.cancelCalculation(
      req.user,
      periodId,
      dto.expected_version,
      dto.reason,
    );
  }

  @Get('periods/:periodId/movements')
  @Permissions('payroll:runs-read')
  movements(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
  ) {
    return this.runs.movements(req.user, periodId);
  }

  @Post('periods/:periodId/movements')
  @PermissionsAny('payroll:inputs-approve', 'payroll:workflow-manage')
  recordMovement(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollMovementDto,
  ) {
    return this.runs.recordMovement(req.user, periodId, dto);
  }

  @Get('periods/:periodId/reconciliation')
  @PermissionsAny('payroll:payments-confirm', 'payroll:workflow-manage')
  @Header('Cache-Control', 'private, no-store')
  reconciliation(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
  ) {
    return this.runs.getReconciliation(req.user, periodId);
  }

  @Post('periods/:periodId/statements')
  @PermissionsAny('payroll:payments-confirm', 'payroll:workflow-manage')
  importStatement(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollStatementDto,
  ) {
    return this.runs.importStatement(req.user, periodId, dto);
  }

  @Post('periods/:periodId/settlements')
  @PermissionsAny('payroll:payments-confirm', 'payroll:workflow-manage')
  recordSettlement(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollSettlementDto,
  ) {
    return this.runs.recordSettlement(req.user, periodId, dto);
  }

  @Post('periods/:periodId/payment-month-review')
  @Permissions('payroll:payments-confirm')
  reviewPaymentMonths(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: ReviewPayrollPaymentMonthsDto,
  ) {
    return this.runs.reviewPaymentMonths(req.user, periodId, dto);
  }

  @Post('periods/:periodId/payment-month-review/withdraw')
  @Permissions('payroll:payments-confirm')
  withdrawPaymentMonthReview(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: WithdrawPayrollPaymentMonthReviewDto,
  ) {
    return this.runs.withdrawPaymentMonthReview(req.user, periodId, dto);
  }

  @Post('periods/:periodId/approve')
  @Permissions('payroll:runs-approve')
  approve(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollRunVersionDto,
  ) {
    return this.runs.decideApproval(
      req.user,
      periodId,
      dto.expected_version,
      'Approval',
    );
  }

  @Post('periods/:periodId/review')
  @Permissions('payroll:runs-review')
  review(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollRunVersionDto,
  ) {
    return this.runs.decideApproval(
      req.user,
      periodId,
      dto.expected_version,
      'Review',
    );
  }

  @Post('periods/:periodId/override')
  @Permissions('payroll:workflow-override')
  override(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollRunOverrideDto,
  ) {
    return this.runs.decideApproval(
      req.user,
      periodId,
      dto.expected_version,
      dto.stage,
      dto.reason,
    );
  }

  @Post('periods/:periodId/lock')
  @PermissionsAny('payroll:runs-lock', 'payroll:workflow-manage')
  lock(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollRunVersionDto,
  ) {
    return this.runs.lock(req.user, periodId, dto.expected_version);
  }

  @Post('periods/:periodId/close')
  @PermissionsAny('payroll:runs-close', 'payroll:workflow-manage')
  close(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: PayrollRunVersionDto,
  ) {
    return this.runs.close(req.user, periodId, dto.expected_version);
  }

  @Get('employees/:employeeId/inputs')
  @RequireCompanyWidePermissions(false)
  @PermissionsAny(
    'payroll:inputs-read',
    'payroll:inputs',
    'payroll:inputs-approve',
  )
  inputs(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.runs.inputWorkspace(req.user, employeeId);
  }

  @Get('employees/:employeeId/inputs/history')
  @RequireCompanyWidePermissions(false)
  @PermissionsAny(
    'payroll:inputs-read',
    'payroll:inputs',
    'payroll:inputs-approve',
  )
  inputHistory(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    return this.runs.inputHistory(
      req.user,
      employeeId,
      Math.max(1, Math.min(100000, page)),
    );
  }

  @Post('employees/:employeeId/inputs')
  @RequireCompanyWidePermissions(false)
  @Permissions('payroll:inputs')
  addInput(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: PayrollPeriodInputDto,
  ) {
    return this.runs.createInput(req.user, employeeId, dto);
  }

  @Post('periods/:periodId/import-earnings')
  @RequireCompanyWidePermissions(false)
  @Permissions('payroll:inputs')
  importEarnings(
    @Req() req: Authed,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: ImportApprovedEarningsDto,
  ) {
    return this.runs.importApprovedEarnings(req.user, periodId, dto);
  }

  @Post('employees/:employeeId/inputs/:inputId/approve')
  @RequireCompanyWidePermissions(false)
  @PermissionsAny('payroll:inputs-approve', 'payroll:workflow-manage')
  approveInput(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('inputId', ParseIntPipe) inputId: number,
    @Body() dto: PayrollRunVersionDto,
  ) {
    return this.runs.decideInput(
      req.user,
      employeeId,
      inputId,
      dto.expected_version,
      true,
    );
  }

  @Post('employees/:employeeId/inputs/:inputId/cancel')
  @RequireCompanyWidePermissions(false)
  @Permissions('payroll:inputs')
  cancelInput(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('inputId', ParseIntPipe) inputId: number,
    @Body() dto: PayrollRunVersionDto,
  ) {
    return this.runs.decideInput(
      req.user,
      employeeId,
      inputId,
      dto.expected_version,
      false,
    );
  }
}
