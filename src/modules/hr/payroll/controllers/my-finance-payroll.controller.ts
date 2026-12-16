import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import type { Request } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import { PayslipQueryDto } from '../dto/published-payslip.dto';
import { MyFinanceOverviewService } from '../services/my-finance-overview.service';
import { MyPayslipPdfService } from '../services/my-payslip-pdf.service';
import { PublishedPayslipService } from '../services/published-payslip.service';

type AuthedRequest = Request & { user: AuthenticatedUser };
const NO_STORE = 'private, no-store';

class MyPayrollHistoryQueryDto {
  @IsOptional()
  @Matches(/^(19|20|21)\d{2}$/, { message: 'year must be from 1900 to 2199' })
  year?: string;

  @IsOptional()
  @IsIn(['calendar', 'financial'])
  basis?: 'calendar' | 'financial';
}

@ApiTags('My Employee Finance')
@ApiBearerAuth('access-token')
@Controller('me/finance')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@Permissions('payroll:payslips-self')
export class MyFinancePayrollController {
  constructor(
    private readonly access: HrAccessService,
    private readonly payslips: PublishedPayslipService,
    private readonly pdf: MyPayslipPdfService,
    private readonly overviewService: MyFinanceOverviewService,
  ) {}

  @Get('payslips')
  @Header('Cache-Control', NO_STORE)
  list(@Req() req: AuthedRequest, @Query() query: PayslipQueryDto) {
    const { companyId, employeeId } = this.employeeContext(req.user);
    return this.payslips.listForEmployee(companyId, employeeId, query);
  }

  @Get('payslips/:id')
  @Header('Cache-Control', NO_STORE)
  detail(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    const { companyId, employeeId } = this.employeeContext(req.user);
    return this.payslips.findForEmployee(companyId, employeeId, id);
  }

  @Get('payslips/:id/download')
  @Header('Cache-Control', NO_STORE)
  async download(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const { companyId, employeeId } = this.employeeContext(req.user);
    const payslip = await this.payslips.findForEmployee(
      companyId,
      employeeId,
      id,
    );
    const [context, adjustments] = await Promise.all([
      this.pdf.context(companyId, employeeId, payslip.period),
      this.pdf.adjustments(companyId, employeeId, payslip),
    ]);
    const pdf = await this.pdf.render(payslip, context, adjustments);
    return new StreamableFile(pdf, {
      type: 'application/pdf',
      disposition: `attachment; filename="payslip-${payslip.period}-${payslip.id}.pdf"`,
      length: pdf.length,
    });
  }

  @Get('payroll/overview')
  @Header('Cache-Control', NO_STORE)
  overview(@Req() req: AuthedRequest) {
    const { companyId, employeeId } = this.employeeContext(req.user);
    return this.overviewService.overview(companyId, employeeId);
  }

  @Get('payroll/history')
  @Header('Cache-Control', NO_STORE)
  history(@Req() req: AuthedRequest, @Query() query: MyPayrollHistoryQueryDto) {
    const { companyId, employeeId } = this.employeeContext(req.user);
    return this.overviewService.history(
      companyId,
      employeeId,
      query.year,
      query.basis,
    );
  }

  private employeeContext(actor: AuthenticatedUser) {
    const companyId = this.access.ensureActorCompanyId(actor);
    if (!actor.employeeId)
      throw new ForbiddenException('Employee profile is required.');
    return { companyId, employeeId: actor.employeeId };
  }
}
