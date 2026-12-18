import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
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
  OpeningBalanceImportService,
  type OpeningBalanceUpload,
} from './opening-balance-import.service';
import {
  obApprove,
  obPrepare,
  obRead,
  obReview,
  OpeningBalanceService,
} from './opening-balance.service';
import {
  openingBalanceAdmin,
  OpeningBalanceWorkflowService,
} from './opening-balance-workflow.service';
import type { Input } from './opening-balance-validation';

type Authed = Request & { user: AuthenticatedUser };
const optionalInt = new ParseIntPipe({ optional: true });
const uuid = new ParseUUIDPipe({ version: '4' });

@Controller('opening-balances')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@RequireCompanyWidePermissions()
export class OpeningBalanceController {
  constructor(
    private readonly opening: OpeningBalanceService,
    private readonly workbooks: OpeningBalanceImportService,
    private readonly workflow: OpeningBalanceWorkflowService,
  ) {}

  @Get('batches')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  list(
    @Req() req: Authed,
    @Query('year', optionalInt) year?: number,
    @Query('status') status?: string,
  ) {
    return this.opening.list(req.user, year, status);
  }

  @Post('batches')
  @Permissions(obPrepare)
  create(@Req() req: Authed, @Body() body: Input) {
    return this.opening.create(req.user, body);
  }

  @Get('batches/:id')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  detail(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.opening.detail(req.user, id);
  }

  @Get('batches/:id/employees')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  employees(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('department', optionalInt) department?: number,
    @Query('page', optionalInt) page?: number,
  ) {
    return this.opening.roster(req.user, id, {
      status,
      search,
      department,
      page,
    });
  }

  @Get('batches/:id/employees/:employeeId')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  employee(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.opening.employee(req.user, id, employeeId);
  }

  @Put('batches/:id/employees/:employeeId')
  @Permissions(obPrepare)
  save(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() body: Input,
  ) {
    return this.opening.saveEmployee(req.user, id, employeeId, body);
  }

  @Post('batches/:id/employees/:employeeId/validate')
  @Permissions(obPrepare)
  @Header('Cache-Control', 'private, no-store')
  preview(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() body: Input,
  ) {
    return this.opening.saveEmployee(req.user, id, employeeId, body, true);
  }

  @Post('batches/:id/validate')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  validate(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.opening.validateBatch(req.user, id);
  }

  @Post('batches/:id/submit')
  @Permissions(obPrepare)
  submit(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Input,
  ) {
    return this.workflow.submit(req.user, id, body);
  }

  @Post('batches/:id/approve')
  @Permissions(obApprove)
  approve(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Input,
  ) {
    return this.workflow.approve(req.user, id, body);
  }

  @Post('batches/:id/return')
  @PermissionsAny(obReview, obApprove)
  returnBatch(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Input,
  ) {
    return this.workflow.returnToPreparer(req.user, id, body);
  }

  @Post('batches/:id/reverse')
  @Permissions(obApprove)
  reverse(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Input,
  ) {
    return this.workflow.reverse(req.user, id, body);
  }

  @Get('batches/:id/reconciliation')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  reconciliation(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.opening.reconciliation(req.user, id);
  }

  @Put('batches/:id/reconciliation')
  @Permissions(obReview)
  saveReconciliation(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Input,
  ) {
    return this.opening.saveReconciliation(req.user, id, body);
  }

  @Put('settings')
  @Permissions(openingBalanceAdmin)
  configure(@Req() req: Authed, @Body() body: Input) {
    return this.workflow.configure(req.user, body);
  }

  @Get('template')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  async template(
    @Req() req: Authed,
    @Query('prefill') prefill?: string,
    @Query('batchId', optionalInt) batchId?: number,
  ) {
    return this.xlsx(
      await this.workbooks.template(req.user, prefill === 'true', batchId),
      'Payroll_Opening_Balance_Template.xlsx',
    );
  }

  @Post('import')
  @Permissions(obPrepare)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 8 * 1024 * 1024, files: 1 },
    }),
  )
  upload(
    @Req() req: Authed,
    @Body('batchId', ParseIntPipe) batchId: number,
    @UploadedFile() file?: OpeningBalanceUpload,
  ) {
    return this.workbooks.upload(req.user, batchId, file);
  }

  @Get('import/:id')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  importStatus(@Req() req: Authed, @Param('id', uuid) id: string) {
    return this.workbooks.status(req.user, id);
  }

  @Post('import/:id/apply')
  @Permissions(obPrepare)
  apply(
    @Req() req: Authed,
    @Param('id', uuid) id: string,
    @Body() body: Input,
  ) {
    return this.workbooks.apply(req.user, id, body);
  }

  @Get('import/:id/error-report')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  async errors(@Req() req: Authed, @Param('id', uuid) id: string) {
    return this.xlsx(
      await this.workbooks.errors(req.user, id),
      'opening-balance-errors.xlsx',
    );
  }

  @Get('batches/:id/export')
  @PermissionsAny(...obRead)
  @Header('Cache-Control', 'private, no-store')
  async export(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.xlsx(
      await this.workbooks.template(req.user, false, id, true),
      `opening-balance-${id}.xlsx`,
    );
  }

  private xlsx(buffer: Buffer, name: string) {
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="${name}"`,
    });
  }
}
