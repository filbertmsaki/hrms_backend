import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Put,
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
  PayslipPolicyDto,
  PayslipReissueDecisionDto,
  PayslipReissueDto,
  PayslipReleaseDto,
  PayslipWorkspaceQueryDto,
} from '../dto/payslip-issuance.dto';
import { MyPayslipPdfService } from '../services/my-payslip-pdf.service';
import {
  payslipRead,
  payslipReview,
  PayslipIssuanceService,
} from '../services/payslip-issuance.service';
import { payrollBusinessDate } from '../services/payroll-setup.helpers';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll/payslip-issuance')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
export class PayslipIssuanceController {
  constructor(
    private readonly issuance: PayslipIssuanceService,
    private readonly pdf: MyPayslipPdfService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @PermissionsAny(...payslipRead)
  workspace(@Req() req: Authed, @Query() query: PayslipWorkspaceQueryDto) {
    return this.issuance.workspace(req.user, query);
  }

  @Put('policy')
  @Permissions('payroll:config')
  savePolicy(@Req() req: Authed, @Body() dto: PayslipPolicyDto) {
    return this.issuance.savePolicy(req.user, dto);
  }

  @Post('policy/preview')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:config')
  async preview(@Req() req: Authed, @Body() dto: PayslipPolicyDto) {
    const period = payrollBusinessDate().slice(0, 7);
    const companyId = req.user.companyId!;
    const context = await this.pdf.context(companyId, 0, period);
    context.employee = {
      ...context.employee,
      name: 'Sample employee',
      employeeNo: 'PREVIEW',
      department: 'Finance',
      position: 'Payroll analyst',
      branch: 'Head office',
      paymentMethod: 'Bank transfer',
      bankAccount: '•••• 0123',
    };
    const buffer = await this.pdf.render(
      {
        id: 0,
        reference: 'TEMPLATE-PREVIEW',
        period,
        currency: 'TZS',
        basicSalary: '1000000.00',
        grossSalary: '1000000.00',
        totalDeductions: '100000.00',
        employerContributions: '50000.00',
        netSalary: '900000.00',
        paymentStatus: 'PENDING',
        paymentDate: null,
        publishedAt: new Date().toISOString(),
        template: this.issuance.templateInput(dto),
        lines: [
          {
            code: 'BASIC',
            label: 'Basic salary',
            amount: '1000000.00',
            category: 'BASIC',
          },
          {
            code: 'PAYE',
            label: 'PAYE',
            amount: '100000.00',
            category: 'PAYE',
          },
          {
            code: 'PENSION_ER',
            label: 'Employer pension',
            amount: '50000.00',
            category: 'EMPLOYER_CONTRIBUTION',
          },
        ],
      },
      context,
    );
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: 'attachment; filename="payslip-template-preview.pdf"',
    });
  }

  @Post('runs/:id/release')
  @Permissions('payroll:payslips')
  releaseRun(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) run: number,
    @Body() dto: PayslipReleaseDto,
  ) {
    return this.issuance.release(req.user, { run }, dto);
  }

  @Post('statements/:id/release')
  @Permissions('payroll:payslips')
  releaseOne(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PayslipReleaseDto,
  ) {
    return this.issuance.release(req.user, { id }, dto);
  }

  @Post('statements/:id/reissues')
  @Permissions('payroll:payslips')
  propose(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PayslipReissueDto,
  ) {
    return this.issuance.propose(req.user, id, dto);
  }

  @Post('statements/:id/reissues/:issueId/decision')
  @PermissionsAny(...payslipReview)
  decide(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('issueId', ParseIntPipe) issue: number,
    @Body() dto: PayslipReissueDecisionDto,
  ) {
    return this.issuance.decide(req.user, id, issue, dto);
  }

  @Post('statements/:id/deliveries/:deliveryId/retry')
  @Permissions('payroll:payslips')
  retry(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('deliveryId', ParseIntPipe) delivery: number,
  ) {
    return this.issuance.retryDelivery(req.user, id, delivery);
  }
}
