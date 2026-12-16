import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseBoolPipe,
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
import { createDownloadStream } from '../../../files/file-download.util';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  CreatePayrollArrearsDto,
  GenerateSalaryArrearsDto,
  PayrollArrearsDecisionDto,
  PayrollArrearsPolicyDto,
  PayrollArrearsQueryDto,
  QueuePayrollAdjustmentJobsDto,
  ReviseArrearsScheduleDto,
  UploadArrearsEvidenceDto,
} from '../dto/payroll-arrears.dto';
import {
  CreatePayrollStatutoryCorrectionDto,
  DecidePayrollStatutoryCorrectionDto,
  PayrollStatutoryCorrectionQueryDto,
} from '../dto/payroll-statutory-correction.dto';
import { PayrollArrearsService } from '../services/payroll-arrears.service';
import { PayrollAdjustmentJobsService } from '../services/payroll-adjustment-jobs.service';
import { PayrollAdjustmentOverviewService } from '../services/payroll-adjustment-overview.service';
import { PayrollStatutoryCorrectionsService } from '../services/payroll-statutory-corrections.service';
import {
  arrearsExportFormats,
  exportArrears,
} from '../services/payroll-arrears-report';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class PayrollArrearsController {
  constructor(
    private readonly arrears: PayrollArrearsService,
    private readonly corrections: PayrollStatutoryCorrectionsService,
    private readonly jobs: PayrollAdjustmentJobsService,
    private readonly adjustmentOverview: PayrollAdjustmentOverviewService,
  ) {}

  @Get('arrears/overview')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read')
  overview(
    @Req() req: Authed,
    @Query('assigned_companies', new ParseBoolPipe({ optional: true }))
    assigned?: boolean,
  ) {
    return this.adjustmentOverview.overview(req.user, assigned ?? false);
  }

  @Get('statutory-corrections')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read')
  statutoryCorrections(
    @Req() req: Authed,
    @Query() filters: PayrollStatutoryCorrectionQueryDto,
  ) {
    return this.corrections.list(req.user, filters);
  }

  @Post('statutory-corrections')
  @Permissions('payroll:arrears-prepare')
  createStatutoryCorrection(
    @Req() req: Authed,
    @Body() dto: CreatePayrollStatutoryCorrectionDto,
  ) {
    return this.corrections.create(req.user, dto);
  }

  @Post('statutory-corrections/:id/decision')
  @Permissions('payroll:arrears-approve')
  decideStatutoryCorrection(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePayrollStatutoryCorrectionDto,
  ) {
    return this.corrections.decide(req.user, id, dto);
  }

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

  @Post('arrears/evidence')
  @Permissions('payroll:arrears-prepare')
  uploadEvidence(@Req() req: Authed, @Body() dto: UploadArrearsEvidenceDto) {
    return this.arrears.uploadEvidence(req.user, dto);
  }

  @Get('arrears/:id/evidence')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read')
  async downloadEvidence(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return createDownloadStream(
      await this.arrears.downloadEvidence(req.user, id),
    );
  }

  @Post('arrears/:id/evidence/verify')
  @Permissions('payroll:arrears-approve')
  verifyEvidence(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.arrears.verifyEvidence(req.user, id);
  }

  @Get('arrears/:id/history')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-read')
  history(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.arrears.events(req.user, id);
  }

  @Get('arrears/:id/schedule-options')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-approve')
  scheduleOptions(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.arrears.scheduleOptions(req.user, id);
  }

  @Post('arrears/:id/schedule')
  @Permissions('payroll:arrears-approve')
  schedule(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviseArrearsScheduleDto,
  ) {
    return this.arrears.reviseSchedule(req.user, id, dto);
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

  @Get('arrears/jobs')
  @Header('Cache-Control', 'private, no-store')
  @Permissions('payroll:arrears-generate')
  generationJobs(@Req() req: Authed) {
    return this.jobs.list(req.user);
  }

  @Post('arrears/jobs')
  @Permissions('payroll:arrears-generate')
  queueGeneration(
    @Req() req: Authed,
    @Body() dto: QueuePayrollAdjustmentJobsDto,
  ) {
    return this.jobs.enqueue(req.user, dto);
  }

  @Post('arrears/jobs/:id/retry')
  @Permissions('payroll:arrears-generate')
  retryGeneration(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.jobs.retry(req.user, id);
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
