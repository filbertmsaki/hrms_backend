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
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  DecidePayeCertificateDto,
  PayeCertificatePeriodDto,
  PreparePayeCertificateDto,
  ServePayeCertificateDto,
} from '../dto/paye-certificate.dto';
import { PayeCertificatesService } from '../services/paye-certificates.service';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll/paye-certificates')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class PayeCertificatesController {
  constructor(private readonly certificates: PayeCertificatesService) {}

  @Get('employees/:employeeId')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read')
  list(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employee: number,
  ) {
    return this.certificates.list(req.user, employee);
  }

  @Post('employees/:employeeId/preview')
  @Permissions('payroll:arrears-prepare')
  preview(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employee: number,
    @Body() dto: PayeCertificatePeriodDto,
  ) {
    return this.certificates.preview(req.user, employee, dto);
  }

  @Post('employees/:employeeId')
  @Permissions('payroll:arrears-prepare')
  prepare(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employee: number,
    @Body() dto: PreparePayeCertificateDto,
  ) {
    return this.certificates.prepare(req.user, employee, dto);
  }

  @Post('employees/:employeeId/:id/decision')
  @Permissions('payroll:arrears-approve')
  decide(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employee: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePayeCertificateDto,
  ) {
    return this.certificates.decide(req.user, employee, id, dto);
  }

  @Post('employees/:employeeId/:id/delivery')
  @Permissions('payroll:arrears-approve')
  serve(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employee: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ServePayeCertificateDto,
  ) {
    return this.certificates.serve(req.user, employee, id, dto);
  }

  @Get('employees/:employeeId/:id/download')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read')
  async download(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employee: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return payeCertificatePdf(
      id,
      await this.certificates.staffPdf(req.user, employee, id),
    );
  }
}

export function payeCertificatePdf(id: number, pdf: Buffer) {
  return new StreamableFile(pdf, {
    type: 'application/pdf',
    disposition: `attachment; filename="paye-certificate-${id}.pdf"`,
    length: pdf.length,
  });
}
