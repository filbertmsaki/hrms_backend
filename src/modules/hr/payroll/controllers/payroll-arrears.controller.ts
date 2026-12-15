import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseEnumPipe,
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
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  CreatePayrollArrearsDto,
  GenerateSalaryArrearsDto,
  PayrollArrearsDecisionDto,
  PayrollArrearsPolicyDto,
  PayrollArrearsQueryDto,
} from '../dto/payroll-arrears.dto';
import { PayrollArrearsService } from '../services/payroll-arrears.service';
import {
  arrearsExportFormats,
  exportArrears,
} from '../services/payroll-arrears-report';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class PayrollArrearsController {
  constructor(private readonly arrears: PayrollArrearsService) {}

  @Get('arrears')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read')
  list(@Req() req: Authed, @Query() filters: PayrollArrearsQueryDto) {
    return this.arrears.list(req.user, filters);
  }

  @Get('my-arrears')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:payslips-self')
  mine(@Req() req: Authed, @Query() filters: PayrollArrearsQueryDto) {
    return this.arrears.list(req.user, filters, true);
  }

  @Get('arrears/options')
  @Header('Cache-Control', 'private, no-store')
  @PermissionsAny('payroll:arrears-prepare', 'payroll:arrears-generate')
  options(
    @Req() req: Authed,
    @Query('employee_id', new ParseIntPipe({ optional: true }))
    employeeId?: number,
    @Query('search') search?: string,
  ) {
    return this.arrears.options(
      req.user,
      employeeId,
      typeof search === 'string' ? search : '',
    );
  }

  @Get('arrears/:id/history')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read')
  history(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.arrears.events(req.user, id);
  }

  @Get('arrears/export/:format')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read', 'payroll:runs-export')
  async export(
    @Req() req: Authed,
    @Param('format', new ParseEnumPipe(arrearsExportFormats))
    format: (typeof arrearsExportFormats)[number],
    @Query() filters: PayrollArrearsQueryDto,
  ) {
    const records = await this.arrears.list(req.user, filters, false, true);
    if (records.length > 500)
      throw new BadRequestException(
        'Filter the export to 500 or fewer arrears records.',
      );
    const report = await exportArrears(
      records,
      format,
      req.user.email,
      filters.settlement_period_id
        ? `#${filters.settlement_period_id}`
        : 'All periods',
    );
    return new StreamableFile(report.buffer, {
      type: report.contentType,
      disposition: `attachment; filename="payroll-arrears.${format}"`,
    });
  }

  @Post('arrears')
  @Permissions('payroll:arrears-prepare')
  create(@Req() req: Authed, @Body() dto: CreatePayrollArrearsDto) {
    return this.arrears.create(req.user, dto);
  }

  @Post('arrears/generate')
  @Permissions('payroll:arrears-generate')
  generate(@Req() req: Authed, @Body() dto: GenerateSalaryArrearsDto) {
    return this.arrears.generate(req.user, dto);
  }

  @Post('arrears/:id/decision')
  @PermissionsAny('payroll:arrears-prepare', 'payroll:arrears-approve')
  decide(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PayrollArrearsDecisionDto,
  ) {
    return this.arrears.decide(req.user, id, dto);
  }

  @Get('setup/arrears-policies')
  @Permissions('payroll:config')
  policies(@Req() req: Authed) {
    return this.arrears.policies(req.user);
  }

  @Post('setup/arrears-policies')
  @Permissions('payroll:config')
  createPolicy(@Req() req: Authed, @Body() dto: PayrollArrearsPolicyDto) {
    return this.arrears.createPolicy(req.user, dto);
  }
}
