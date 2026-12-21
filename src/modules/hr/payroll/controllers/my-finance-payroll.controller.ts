import {
  Body,
  Controller,
  ForbiddenException,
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
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsOptional, Matches } from 'class-validator';
import type { Request } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import { PayslipQueryDto } from '../dto/published-payslip.dto';
import { MyFinanceOverviewService } from '../services/my-finance-overview.service';
import { PayslipDownloadPasswordDto } from '../dto/payslip-issuance.dto';
import { PayslipIssuanceService } from '../services/payslip-issuance.service';
import { PublishedPayslipService } from '../services/published-payslip.service';
import { PayeCertificatesService } from '../services/paye-certificates.service';
import { payeCertificatePdf } from './paye-certificates.controller';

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
    private readonly issuance: PayslipIssuanceService,
    private readonly overviewService: MyFinanceOverviewService,
    private readonly certificates: PayeCertificatesService,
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
    return this.payslipFile(req.user, id);
  }

  @Post('payslips/pdf-password/reset')
  @Header('Cache-Control', NO_STORE)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  resetPayslipPassword(@Req() req: AuthedRequest) {
    const { companyId, employeeId } = this.employeeContext(req.user);
    return this.issuance.resetPassword(companyId, employeeId);
  }

  @Post('payslips/:id/download')
  @Header('Cache-Control', NO_STORE)
  @Throttle({ default: { limit: 12, ttl: 60000 } })
  downloadProtected(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PayslipDownloadPasswordDto,
  ) {
    return this.payslipFile(req.user, id, dto.password);
  }

  private async payslipFile(
    actor: AuthenticatedUser,
    id: number,
    password?: string,
  ) {
    const { companyId, employeeId } = this.employeeContext(actor);
    const { payslip, buffer } = await this.payslips.downloadForEmployee(
      companyId,
      employeeId,
      id,
      password,
    );
    const revision =
      payslip.issuanceRevision && payslip.issuanceRevision > 1
        ? `-r${payslip.issuanceRevision}`
        : '';
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="payslip-${payslip.period}-${payslip.id}${revision}.pdf"`,
      length: buffer.length,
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

  @Get('paye-certificates')
  @Header('Cache-Control', NO_STORE)
  listPayeCertificates(@Req() req: AuthedRequest) {
    const { companyId, employeeId } = this.employeeContext(req.user);
    return this.certificates.selfList(companyId, employeeId);
  }

  @Get('paye-certificates/:id/download')
  @Header('Cache-Control', NO_STORE)
  async downloadPayeCertificate(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const { companyId, employeeId } = this.employeeContext(req.user);
    return payeCertificatePdf(
      id,
      await this.certificates.pdf(companyId, employeeId, id, true),
    );
  }

  private employeeContext(actor: AuthenticatedUser) {
    const companyId = this.access.ensureActorCompanyId(actor);
    if (!actor.employeeId)
      throw new ForbiddenException('Employee profile is required.');
    return { companyId, employeeId: actor.employeeId };
  }
}
