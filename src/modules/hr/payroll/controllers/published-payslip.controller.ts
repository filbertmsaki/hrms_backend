import {
  Body,
  Controller,
  Header,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  PublishPayslipDto,
  UpdatePayslipPaymentDto,
} from '../dto/published-payslip.dto';
import { PublishedPayslipService } from '../services/published-payslip.service';

@ApiTags('Published Payroll Payslips')
@ApiBearerAuth('access-token')
@Controller('payroll/payslips/published')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class PublishedPayslipsController {
  constructor(private readonly payslips: PublishedPayslipService) {}

  @Post()
  @Permissions('payroll:payslips')
  @Header('Cache-Control', 'private, no-store')
  publish(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: PublishPayslipDto,
  ) {
    return this.payslips.publish(req.user, dto);
  }

  @Patch(':id/payment-status')
  @PermissionsAny('payroll:payments-confirm', 'payroll:workflow-manage')
  @Header('Cache-Control', 'private, no-store')
  updatePayment(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePayslipPaymentDto,
  ) {
    return this.payslips.updatePayment(req.user, id, dto);
  }
}
