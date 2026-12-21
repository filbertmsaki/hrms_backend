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
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  ExitServiceCertificateDeliveryDto,
  FinalSettlementDecisionDto,
  FinalSettlementPaymentDto,
  FinalSettlementPolicyDto,
  PensionReferralDto,
  PrepareFinalSettlementDto,
} from '../dto/final-settlement.dto';
import { FinalSettlementService } from '../services/final-settlement.service';
import { ReviewPaymentMonthsDto } from '../dto/payroll-run.dto';
import { FinalSettlementReportService } from '../services/final-settlement-report.service';

type Authed = Request & { user: AuthenticatedUser };

@Controller()
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class FinalSettlementController {
  constructor(
    private readonly settlements: FinalSettlementService,
    private readonly reports: FinalSettlementReportService,
  ) {}

  @Get('payroll/final-settlement-policies')
  @Permissions('payroll:exit-settlement-policy')
  policies(@Req() req: Authed) {
    return this.settlements.policies(req.user);
  }

  @Post('payroll/final-settlement-policies')
  @Permissions('payroll:exit-settlement-policy')
  createPolicy(@Req() req: Authed, @Body() dto: FinalSettlementPolicyDto) {
    return this.settlements.createPolicy(req.user, dto);
  }

  @Post('payroll/final-settlement-policies/:id/approve')
  @Permissions('payroll:exit-settlement-policy')
  approvePolicy(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.settlements.approvePolicy(req.user, id);
  }

  @Get('offboarding/requests/:caseId/final-settlement')
  @Permissions('payroll:exit-settlement-read')
  workspace(@Req() req: Authed, @Param('caseId', ParseIntPipe) caseId: number) {
    return this.settlements.workspace(req.user, caseId);
  }

  @Post('offboarding/requests/:caseId/final-settlement/pension-referral')
  @Permissions('payroll:exit-settlement-prepare')
  pensionReferral(
    @Req() req: Authed,
    @Param('caseId', ParseIntPipe) caseId: number,
    @Body() dto: PensionReferralDto,
  ) {
    return this.settlements.recordPensionReferral(req.user, caseId, dto);
  }

  @Post(
    'offboarding/requests/:caseId/final-settlement/service-certificate-delivery',
  )
  @Permissions('payroll:exit-settlement-approve')
  certificateDelivery(
    @Req() req: Authed,
    @Param('caseId', ParseIntPipe) caseId: number,
    @Body() dto: ExitServiceCertificateDeliveryDto,
  ) {
    return this.settlements.recordCertificateDelivery(req.user, caseId, dto);
  }

  @Post('offboarding/requests/:caseId/final-settlement')
  @Permissions('payroll:exit-settlement-prepare')
  prepare(
    @Req() req: Authed,
    @Param('caseId', ParseIntPipe) caseId: number,
    @Body() dto: PrepareFinalSettlementDto,
  ) {
    return this.settlements.prepare(req.user, caseId, dto);
  }

  @Post('offboarding/requests/:caseId/final-settlement/:id/actions/:action')
  @PermissionsAny(
    'payroll:exit-settlement-prepare',
    'payroll:exit-settlement-approve',
  )
  decide(
    @Req() req: Authed,
    @Param('caseId', ParseIntPipe) caseId: number,
    @Param('id', ParseIntPipe) id: number,
    @Param('action') action: 'submit' | 'approve' | 'reject' | 'void',
    @Body() dto: FinalSettlementDecisionDto,
  ) {
    return this.settlements.decide(req.user, caseId, id, action, dto);
  }

  @Post('offboarding/requests/:caseId/final-settlement/:id/payments')
  @Permissions('payroll:exit-settlement-pay')
  payment(
    @Req() req: Authed,
    @Param('caseId', ParseIntPipe) caseId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FinalSettlementPaymentDto,
  ) {
    return this.settlements.recordPayment(req.user, caseId, id, dto);
  }

  @Post(
    'offboarding/requests/:caseId/final-settlement/:id/payment-month-review',
  )
  @Permissions('payroll:exit-settlement-approve')
  reviewPaymentMonths(
    @Req() req: Authed,
    @Param('caseId', ParseIntPipe) caseId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewPaymentMonthsDto,
  ) {
    return this.settlements.reviewPaymentMonths(req.user, caseId, id, dto);
  }

  @Get('payroll/final-settlements')
  @Permissions('payroll:exit-settlement-read')
  register(@Req() req: Authed, @Query() query: Record<string, string>) {
    return this.reports.register(req.user, query);
  }

  @Get('payroll/final-settlements/cases')
  @Permissions('payroll:exit-settlement-read')
  cases(@Req() req: Authed, @Query('search') search?: string) {
    return this.reports.cases(req.user, search);
  }

  @Get('payroll/final-settlements/filter-options')
  @Permissions('payroll:exit-settlement-read')
  filterOptions(@Req() req: Authed) {
    return this.reports.filterOptions(req.user);
  }

  @Get('payroll/final-settlements.xlsx')
  @Permissions('payroll:exit-settlement-read', 'payroll:runs-export')
  async workbook(
    @Req() req: Authed,
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    const workbook = await this.reports.workbook(req.user, query);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="final-settlements.xlsx"',
    );
    await workbook.xlsx.write(res);
    res.end();
  }

  @Get('offboarding/requests/:caseId/final-settlement/:id/statement.pdf')
  @Permissions('payroll:exit-settlement-read')
  async statement(
    @Req() req: Authed,
    @Param('caseId', ParseIntPipe) caseId: number,
    @Param('id', ParseIntPipe) id: number,
    @Res() res: Response,
  ) {
    const pdf = await this.reports.statement(req.user, caseId, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="settlement-${id}.pdf"`,
    );
    res.send(pdf);
  }

  @Get('payroll/my-final-settlements')
  @Permissions('payroll:payslips-self')
  @Header('Cache-Control', 'private, no-store')
  selfStatements(@Req() req: Authed) {
    return this.reports.selfStatements(req.user);
  }

  @Get('payroll/my-final-settlements/:id/statement.pdf')
  @Permissions('payroll:payslips-self')
  async selfStatement(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Res() res: Response,
  ) {
    const pdf = await this.reports.selfStatement(req.user, id);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="settlement-${id}.pdf"`,
    );
    res.send(pdf);
  }
}
