import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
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
import ExcelJS from 'exceljs';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { createDownloadStream } from '../../../files/file-download.util';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  AuthorizeProposedRecoveryDto,
  DeductionControlsDto,
  DeductionPayeeDto,
  DeductionPaymentEvidenceDto,
  LinkDeductionObligationsDto,
  RecordDeductionRemittanceDto,
  SaveDeductionLossReviewDto,
  TransferDeductionDto,
  DecideEmployeeDeductionDto,
  DraftDeductionCategoryDto,
  DraftEmployeeDeductionDto,
  EmployeeDeductionResponseDto,
  PayDeductionRefundDto,
  RecordRecoveryRepaymentDto,
  ReviseRecoveryScheduleDto,
  SubmitDeductionRefundDto,
  UploadDeductionDocumentDto,
  UploadRecoveryConsentDto,
} from '../dto/employee-deduction.dto';
import {
  EmployeeDeductionsService,
  type DeductionAction,
} from '../services/employee-deductions.service';
import { PayrollMoney } from '../services/payroll-money.util';
import { excelPayrollAmount } from '../services/payroll-run-report-schedules';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class EmployeeDeductionsController {
  constructor(private readonly deductions: EmployeeDeductionsService) {}

  @Get('deduction-controls')
  @Permissions('payroll:deductions-read')
  controls(@Req() req: Authed) {
    return this.deductions.deductionControls(req.user);
  }

  @Post('deduction-controls')
  @Permissions('payroll:config')
  saveControls(@Req() req: Authed, @Body() dto: DeductionControlsDto) {
    return this.deductions.saveDeductionControls(req.user, dto);
  }

  @Get('deduction-obligations/employees')
  @Permissions('payroll:deductions-read')
  obligationEmployees(
    @Req() req: Authed,
    @Query('search', new DefaultValuePipe('')) search: string,
  ) {
    return this.deductions.obligationEmployees(req.user, search);
  }

  @Get('deduction-obligations/:employeeId')
  @Permissions('payroll:deductions-read')
  obligations(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.deductions.obligationOverview(req.user, employeeId);
  }

  @Post('deduction-obligations')
  @Permissions('payroll:deductions-read', 'payroll:deductions-adjust')
  linkObligations(
    @Req() req: Authed,
    @Body() dto: LinkDeductionObligationsDto,
  ) {
    return this.deductions.linkObligations(req.user, dto);
  }

  @Get('deduction-remittances')
  @Permissions('payroll:deductions-read')
  payees(@Req() req: Authed) {
    return this.deductions.payeeWorkspace(req.user);
  }

  @Get('deduction-remittances.xlsx')
  @Permissions('payroll:deductions-read', 'payroll:runs-export')
  async exportRemittances(@Req() req: Authed, @Res() res: Response) {
    const workbook = new ExcelJS.Workbook();
    const { payables, journal } = await this.deductions.exportPayeeWorkspace(
      req.user,
    );
    const payablesSheet = workbook.addWorksheet('Beneficiary balances');
    payablesSheet.addRow([
      'Beneficiary',
      'Beneficiary reference',
      'Employee',
      'Component',
      'Payroll run',
      'Exit settlement',
      'Due on',
      'Currency',
      'Withheld',
      'Collected',
      'Remitted',
      'Refunded',
      'Outstanding',
    ]);
    for (const p of payables)
      payablesSheet.addRow([
        p.payee_name,
        p.payee_reference,
        p.employee_no,
        p.component_code,
        p.run_id,
        p.settlement_id,
        p.due_date,
        p.currency,
        excelPayrollAmount(PayrollMoney.toCents(p.amount)),
        p.collected,
        excelPayrollAmount(PayrollMoney.toCents(p.remitted)),
        excelPayrollAmount(PayrollMoney.toCents(p.refunded)),
        excelPayrollAmount(PayrollMoney.toCents(p.outstanding)),
      ]);
    const cash = workbook.addWorksheet('Remittance and refund journal');
    cash.addRow([
      'Reference',
      'Paid on',
      'Refund',
      'Reverses',
      'Payable',
      'Beneficiary',
      'Debit account',
      'Credit account',
      'Currency',
      'Amount',
    ]);
    for (const row of journal)
      cash.addRow([
        row.reference,
        row.paid_on,
        row.refund_id,
        row.reverses_id,
        row.payable_id,
        row.payee_name,
        row.debit_account,
        row.credit_account,
        row.currency,
        excelPayrollAmount(PayrollMoney.toCents(row.amount)),
      ]);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="deduction-remittances-and-refunds.xlsx"',
    );
    await workbook.xlsx.write(res);
    res.end();
  }

  @Post('deduction-payees')
  @Permissions('payroll:config')
  savePayee(@Req() req: Authed, @Body() dto: DeductionPayeeDto) {
    return this.deductions.savePayee(req.user, dto);
  }

  @Post('deduction-remittances')
  @Permissions('payroll:deductions-read', 'payroll:payments-confirm')
  remit(@Req() req: Authed, @Body() dto: RecordDeductionRemittanceDto) {
    return this.deductions.remit(req.user, dto);
  }

  @Post('deduction-remittances/:id/reversal')
  @Permissions('payroll:deductions-read', 'payroll:payments-confirm')
  reverseRemittance(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DeductionPaymentEvidenceDto,
  ) {
    return this.deductions.reverseRemittance(req.user, id, dto);
  }

  @Get('my-deductions')
  @Permissions('payroll:payslips-self')
  mine(@Req() req: Authed) {
    return this.deductions.mine(req.user);
  }

  @Post('my-deductions/:id/response')
  @Permissions('payroll:payslips-self')
  respond(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EmployeeDeductionResponseDto,
  ) {
    return this.deductions.respond(req.user, id, dto);
  }

  @Post('my-deductions/:id/consent')
  @Permissions('payroll:payslips-self')
  uploadConsent(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UploadRecoveryConsentDto,
  ) {
    return this.deductions.uploadConsent(req.user, id, dto);
  }

  @Post('employee-deductions/:id/consent-request')
  @Permissions('payroll:deductions-prepare')
  requestConsent(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecideEmployeeDeductionDto,
  ) {
    return this.deductions.requestConsent(req.user, id, dto);
  }

  @Get('deduction-categories')
  @Permissions('payroll:deductions-read')
  categories(@Req() req: Authed) {
    return this.deductions.categories(req.user);
  }

  @Post('deduction-categories')
  @Permissions('payroll:deductions-prepare')
  draftCategory(@Req() req: Authed, @Body() dto: DraftDeductionCategoryDto) {
    return this.deductions.draftCategory(req.user, dto);
  }

  @Post('deduction-categories/:id/approve')
  @Permissions('payroll:deductions-approve')
  approveCategory(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecideEmployeeDeductionDto,
  ) {
    return this.deductions.decideCategory(req.user, id, dto, true);
  }

  @Post('deduction-categories/:id/retire')
  @Permissions('payroll:deductions-approve')
  retireCategory(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecideEmployeeDeductionDto,
  ) {
    return this.deductions.decideCategory(req.user, id, dto, false);
  }

  @Get('employee-deductions')
  @Permissions('payroll:deductions-read')
  list(
    @Req() req: Authed,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('status') status?: string,
  ) {
    return this.deductions.workspace(
      req.user,
      Math.max(1, Math.min(10000, page)),
      status,
    );
  }

  @Get('employee-deductions.xlsx')
  @Permissions('payroll:deductions-read', 'payroll:runs-export')
  async exportRegister(
    @Req() req: Authed,
    @Query('status') status: string | undefined,
    @Res() res: Response,
  ) {
    const rows = await this.deductions.exportRegister(req.user, status);
    const workbook = new ExcelJS.Workbook();
    const columns = [
      { header: 'Employee number', width: 18 },
      { header: 'Employee', width: 32 },
      { header: 'Category', width: 28 },
      { header: 'Case reference', width: 21 },
      { header: 'Starting period', width: 18 },
      { header: 'Status', width: 18 },
      { header: 'Currency', width: 11 },
      ...[
        'Case amount',
        'Reserved',
        'Collected',
        'Refunded',
        'Outstanding',
        'Installment',
        'Collected through payroll',
        'Direct repayments',
      ].map((header) => ({ header, width: 18, style: { numFmt: '#,##0.00' } })),
    ];
    const registers = [
      ['Employee deductions', rows],
      [
        'Collected',
        rows.filter((row) => PayrollMoney.toCents(row.collected) > 0n),
      ],
      [
        'Outstanding',
        rows.filter(
          (row) =>
            ['APPROVED', 'SUSPENDED', 'DISPUTED'].includes(row.status) &&
            PayrollMoney.toCents(row.outstanding) > 0n,
        ),
      ],
      ['Installments', rows.filter((row) => Boolean(row.installment_amount))],
      [
        'Refunded',
        rows.filter((row) => PayrollMoney.toCents(row.refunded) > 0n),
      ],
      [
        'Pending approval',
        rows.filter((row) =>
          ['DRAFT', 'SUBMITTED', 'DISPUTED'].includes(row.status),
        ),
      ],
      [
        'Waived and cancelled',
        rows.filter((row) => ['WAIVED', 'CANCELLED'].includes(row.status)),
      ],
    ] as const;
    for (const [name, records] of registers) {
      if (!records.length && name !== 'Employee deductions') continue;
      const sheet = workbook.addWorksheet(name);
      sheet.columns = columns;
      sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getRow(1).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF183C60' },
      };
      for (const row of records)
        sheet.addRow([
          row.employee_no,
          row.employee_name,
          row.category_name,
          row.reference,
          row.period_name,
          row.settlement_status,
          row.currency,
          ...[
            row.amount,
            row.reserved,
            row.collected,
            row.refunded,
            row.outstanding,
          ].map((amount) => excelPayrollAmount(PayrollMoney.toCents(amount))),
          row.installment_amount
            ? excelPayrollAmount(PayrollMoney.toCents(row.installment_amount))
            : null,
          excelPayrollAmount(PayrollMoney.toCents(row.payroll_collected)),
          excelPayrollAmount(PayrollMoney.toCents(row.direct)),
        ]);
    }
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="employee-deductions.xlsx"',
    );
    await workbook.xlsx.write(res);
    res.end();
  }

  @Post('employee-deductions')
  @Permissions('payroll:deductions-prepare')
  draft(@Req() req: Authed, @Body() dto: DraftEmployeeDeductionDto) {
    return this.deductions.draft(req.user, dto);
  }

  @Get('employee-deductions/options')
  @Permissions('payroll:deductions-prepare')
  options(
    @Req() req: Authed,
    @Query('search', new DefaultValuePipe('')) search: string,
    @Query('employee_id', new ParseIntPipe({ optional: true }))
    employeeId?: number,
  ) {
    return this.deductions.options(req.user, search, employeeId);
  }

  @Post('employee-deductions/documents')
  @Permissions('payroll:deductions-prepare')
  uploadDocument(@Req() req: Authed, @Body() dto: UploadDeductionDocumentDto) {
    return this.deductions.uploadDocument(req.user, dto);
  }

  @Get('employee-deductions/:id/documents/:documentId')
  @Permissions('payroll:deductions-read')
  async downloadDocument(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('documentId', ParseIntPipe) documentId: number,
  ) {
    return createDownloadStream(
      await this.deductions.downloadDocument(req.user, id, documentId),
    );
  }

  @Post('employee-deductions/:id/documents/:documentId/verify')
  @Permissions('payroll:deductions-approve')
  verifyDocument(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('documentId', ParseIntPipe) documentId: number,
  ) {
    return this.deductions.verifyDocument(req.user, id, documentId);
  }

  @Get('employee-deductions/:id/history')
  @Permissions('payroll:deductions-read')
  history(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.deductions.history(req.user, id);
  }

  @Post('employee-deductions/:id/loss-review')
  @PermissionsAny('payroll:deductions-prepare', 'payroll:deductions-approve')
  recordLossReview(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveDeductionLossReviewDto,
  ) {
    return this.deductions.lossReview(req.user, id, dto);
  }

  @Get('employee-deductions/:id/transfer-options')
  @Permissions('payroll:deductions-adjust')
  transferOptions(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.deductions.transferOptions(req.user, id);
  }

  @Post('employee-deductions/:id/transfer')
  @Permissions('payroll:deductions-adjust')
  transfer(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TransferDeductionDto,
  ) {
    return this.deductions.transferDeduction(req.user, id, dto);
  }

  @Post('employee-deductions/:id/repayments')
  @Permissions('payroll:deductions-adjust')
  recordRepayment(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordRecoveryRepaymentDto,
  ) {
    return this.deductions.recordRepayment(req.user, id, dto);
  }

  @Post('employee-deductions/:id/proposal-evidence')
  @Permissions('payroll:deductions-prepare')
  authorizeProposal(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AuthorizeProposedRecoveryDto,
  ) {
    return this.deductions.authorizeProposal(req.user, id, dto);
  }

  @Post('employee-deductions/:id/schedule')
  @Permissions('payroll:deductions-adjust')
  reviseSchedule(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviseRecoveryScheduleDto,
  ) {
    return this.deductions.reviseSchedule(req.user, id, dto);
  }

  @Get('employee-deductions/:id/schedule-options')
  @Permissions('payroll:deductions-adjust')
  scheduleOptions(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.deductions.scheduleOptions(req.user, id);
  }

  @Post('employee-deductions/:id/refunds')
  @Permissions('payroll:deductions-adjust')
  submitRefund(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SubmitDeductionRefundDto,
  ) {
    return this.deductions.submitRefund(req.user, id, dto);
  }

  @Post('employee-deductions/:id/refunds/:refundId/approve')
  @Permissions('payroll:deductions-approve')
  approveRefund(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('refundId', ParseIntPipe) refundId: number,
    @Body() dto: DecideEmployeeDeductionDto,
  ) {
    return this.deductions.decideRefund(req.user, id, refundId, true, dto);
  }

  @Post('employee-deductions/:id/refunds/:refundId/reject')
  @Permissions('payroll:deductions-approve')
  rejectRefund(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('refundId', ParseIntPipe) refundId: number,
    @Body() dto: DecideEmployeeDeductionDto,
  ) {
    return this.deductions.decideRefund(req.user, id, refundId, false, dto);
  }

  @Post('employee-deductions/:id/refunds/:refundId/payment')
  @Permissions('payroll:payments-confirm')
  payRefund(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('refundId', ParseIntPipe) refundId: number,
    @Body() dto: PayDeductionRefundDto,
  ) {
    return this.deductions.payRefund(req.user, id, refundId, dto);
  }

  @Post('employee-deductions/:id/actions/:action')
  @PermissionsAny(
    'payroll:deductions-prepare',
    'payroll:deductions-approve',
    'payroll:deductions-adjust',
  )
  decide(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('action') action: DeductionAction,
    @Body() dto: DecideEmployeeDeductionDto,
  ) {
    return this.deductions.decide(req.user, id, action, dto);
  }
}
