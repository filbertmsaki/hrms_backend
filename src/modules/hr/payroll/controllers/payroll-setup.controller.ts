import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request as ExpressRequest } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  ApproveStatutoryVersionDto,
  CreatePayrollCalendarDto,
  CreateStatutorySchemeDto,
  ExpectedVersionDto,
  ExtendPayrollCalendarDto,
  NewSalaryStructureVersionDto,
  PayrollAuditQueryDto,
  PayrollSetupStatusQueryDto,
  ReasonDto,
  SaveAccountingMappingsDto,
  SaveApprovalWorkflowDto,
  SaveGlAccountDto,
  SavePayrollPolicyDto,
  SavePayrollSettingsDto,
  SaveSalaryComponentDto,
  SaveSalaryGradeDto,
  MapPositionSalaryGradeDto,
  MapEmploymentSalaryGradeDto,
  ReviewGradeChangeDto,
  SaveSalaryStructureDto,
  SaveStatutoryVersionDto,
  SalaryStructureQueryDto,
  SalaryStructurePreviewQueryDto,
  SalaryStructureRetirementDateDto,
  RetireSalaryStructureDto,
  StatutoryPreviewDto,
  UpdatePayrollCalendarDto,
  UpdatePayrollPeriodDatesDto,
  UpdateStatutorySchemeDto,
} from '../dto/payroll-setup.dto';
import {
  PayrollApprovalWorkflowTypeEnum,
  PayrollRecordStatusEnum,
} from '../payroll.enums';
import { PayrollAccountingService } from '../services/payroll-accounting.service';
import { PayrollAuditService } from '../services/payroll-audit.service';
import { SalaryGradeAdministrationService } from '../services/salary-grade-administration.service';
import { PayrollSettingsService } from '../services/payroll-settings.service';
import { PAYROLL_SETUP_APPROVE } from '../services/payroll-self-approval';
import { PayrollSetupStatusService } from '../services/payroll-setup-status.service';
import { SalaryCatalogService } from '../services/salary-catalog.service';
import { SalaryStructuresService } from '../services/salary-structures.service';
import { StatutoryConfigurationService } from '../services/statutory-configuration.service';

type AuthedRequest = ExpressRequest & { user: AuthenticatedUser };

const READ = 'payroll:config-read';
const WRITE = 'payroll:config';

/** Payroll → Setup: company payroll configuration (performed once). */
@ApiTags('Payroll Setup')
@ApiBearerAuth('access-token')
@Controller('payroll/setup')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class PayrollSetupController {
  constructor(
    private readonly status: PayrollSetupStatusService,
    private readonly settings: PayrollSettingsService,
    private readonly statutory: StatutoryConfigurationService,
    private readonly catalog: SalaryCatalogService,
    private readonly grades: SalaryGradeAdministrationService,
    private readonly structures: SalaryStructuresService,
    private readonly accounting: PayrollAccountingService,
    private readonly audit: PayrollAuditService,
  ) {}

  @Get('status')
  @Permissions(READ)
  getStatus(
    @Req() req: AuthedRequest,
    @Query() query: PayrollSetupStatusQueryDto,
  ) {
    return this.status.status(req.user, query.target_date);
  }

  @Get('audit')
  @Permissions(READ)
  listAudit(@Req() req: AuthedRequest, @Query() query: PayrollAuditQueryDto) {
    return this.audit.list(req.user, {
      entityType: query.entity_type,
      entityId: query.entity_id,
      limit: query.limit,
    });
  }

  /* Step 1: General settings */

  @Get('settings')
  @Permissions(READ)
  getSettings(@Req() req: AuthedRequest) {
    return this.settings.getSettings(req.user);
  }

  @Put('settings')
  @Permissions(WRITE)
  saveSettings(@Req() req: AuthedRequest, @Body() dto: SavePayrollSettingsDto) {
    return this.settings.saveSettings(req.user, dto);
  }

  @Post('settings/activate')
  @Permissions(WRITE)
  activateSettings(@Req() req: AuthedRequest) {
    return this.settings.activateSettings(req.user);
  }

  /* Step 2: Calendars */

  @Get('calendars')
  @Permissions(READ)
  listCalendars(@Req() req: AuthedRequest) {
    return this.settings.listCalendars(req.user);
  }

  @Post('calendars')
  @Permissions(WRITE)
  createCalendar(
    @Req() req: AuthedRequest,
    @Body() dto: CreatePayrollCalendarDto,
  ) {
    return this.settings.createCalendar(req.user, dto);
  }

  @Patch('calendars/:id')
  @Permissions(WRITE)
  updateCalendar(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePayrollCalendarDto,
  ) {
    return this.settings.updateCalendar(req.user, id, dto);
  }

  @Delete('calendars/:id')
  @Permissions(WRITE)
  deleteCalendar(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.settings.deleteCalendar(req.user, id);
  }

  @Post('calendars/:id/activate')
  @Permissions(WRITE)
  activateCalendar(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.settings.activateCalendar(req.user, id);
  }

  @Post('calendars/:id/extend')
  @Permissions(WRITE)
  extendCalendar(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExtendPayrollCalendarDto,
  ) {
    return this.settings.extendCalendar(req.user, id, dto);
  }

  @Post('calendars/:id/close')
  @Permissions(WRITE)
  closeCalendar(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.settings.closeCalendar(req.user, id);
  }

  @Get('calendars/:id/periods')
  @Permissions(READ)
  listPeriods(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.settings.listPeriods(req.user, id);
  }

  /** Re-applies the calendar's date rules and current holidays. */
  @Post('calendars/:id/recalculate-dates')
  @Permissions(WRITE)
  recalculateCalendarDates(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExpectedVersionDto,
  ) {
    return this.settings.recalculateDates(req.user, id, dto.expected_version);
  }

  @Patch('calendars/:id/periods/:periodId/dates')
  @Permissions(WRITE)
  updatePeriodDates(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('periodId', ParseIntPipe) periodId: number,
    @Body() dto: UpdatePayrollPeriodDatesDto,
  ) {
    return this.settings.updatePeriodDates(req.user, id, periodId, dto);
  }

  /* Step 3: Statutory configuration */

  @Post('statutory/presets/zanzibar')
  @Permissions(WRITE)
  addZanzibarDrafts(@Req() req: AuthedRequest) {
    return this.statutory.addZanzibarDrafts(req.user);
  }

  @Get('statutory/schemes')
  @Permissions(READ)
  listSchemes(@Req() req: AuthedRequest, @Query('as_of') asOf?: string) {
    return this.statutory.listSchemes(
      req.user,
      typeof asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asOf)
        ? asOf
        : undefined,
    );
  }

  @Post('statutory/schemes')
  @Permissions(WRITE)
  createScheme(
    @Req() req: AuthedRequest,
    @Body() dto: CreateStatutorySchemeDto,
  ) {
    return this.statutory.createScheme(req.user, dto);
  }

  @Patch('statutory/schemes/:id')
  @Permissions(WRITE)
  updateScheme(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateStatutorySchemeDto,
  ) {
    return this.statutory.updateScheme(req.user, id, dto);
  }

  @Delete('statutory/schemes/:id')
  @Permissions(WRITE)
  deleteScheme(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.statutory.deleteScheme(req.user, id);
  }

  @Post('statutory/schemes/:id/versions')
  @Permissions(WRITE)
  createVersion(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveStatutoryVersionDto,
  ) {
    return this.statutory.createVersion(req.user, id, dto);
  }

  @Put('statutory/versions/:id')
  @Permissions(WRITE)
  updateVersion(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveStatutoryVersionDto,
  ) {
    return this.statutory.updateVersion(req.user, id, dto);
  }

  @Delete('statutory/versions/:id')
  @Permissions(WRITE)
  deleteVersion(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.statutory.deleteVersion(req.user, id);
  }

  @Post('statutory/versions/:id/submit')
  @Permissions(WRITE)
  submitVersion(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.statutory.submitVersion(req.user, id);
  }

  @Post('statutory/versions/:id/withdraw')
  @Permissions(WRITE)
  withdrawVersion(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ExpectedVersionDto,
  ) {
    return this.statutory.withdrawVersion(req.user, id, dto.expected_version);
  }

  @Post('statutory/versions/:id/approve')
  @PermissionsAny('payroll:statutory-approve', PAYROLL_SETUP_APPROVE)
  approveVersion(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveStatutoryVersionDto,
  ) {
    return this.statutory.approveVersion(req.user, id, dto);
  }

  @Post('statutory/versions/:id/reject')
  @PermissionsAny('payroll:statutory-approve', PAYROLL_SETUP_APPROVE)
  rejectVersion(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReasonDto,
  ) {
    return this.statutory.rejectVersion(req.user, id, dto.reason);
  }

  @Post('statutory/preview')
  @Permissions(READ)
  previewStatutory(
    @Req() req: AuthedRequest,
    @Body() dto: StatutoryPreviewDto,
  ) {
    return this.statutory.preview(req.user, dto);
  }

  /* Step 4: Salary components */

  @Get('components')
  @PermissionsAny(READ, 'employee_salary:read', 'employee_salary:assign')
  listComponents(@Req() req: AuthedRequest) {
    return this.catalog.listComponents(req.user);
  }

  @Get('components/leave-types')
  @PermissionsAny(READ, WRITE)
  earningLeaveTypes(@Req() req: AuthedRequest) {
    return this.catalog.earningLeaveTypes(req.user);
  }

  @Post('components')
  @Permissions(WRITE)
  createComponent(
    @Req() req: AuthedRequest,
    @Body() dto: SaveSalaryComponentDto,
  ) {
    return this.catalog.createComponent(req.user, dto);
  }

  @Put('components/:id')
  @Permissions(WRITE)
  updateComponent(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveSalaryComponentDto,
  ) {
    return this.catalog.updateComponent(req.user, id, dto);
  }

  @Get('components/:id/rules')
  @PermissionsAny(READ, WRITE)
  earningRuleHistory(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.catalog.earningRuleHistory(req.user, id);
  }

  @Post('components/:id/rules/:ruleId/:decision')
  @PermissionsAny(WRITE, 'payroll:structure-approve', PAYROLL_SETUP_APPROVE)
  reviewEarningRule(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('ruleId', ParseIntPipe) ruleId: number,
    @Param(
      'decision',
      new ParseEnumPipe({ approve: 'approve', reject: 'reject' }),
    )
    decision: 'approve' | 'reject',
  ) {
    return this.catalog.reviewEarningRule(
      req.user,
      id,
      ruleId,
      decision === 'approve',
    );
  }

  @Post('components/:id/activate')
  @Permissions(WRITE)
  activateComponent(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.catalog.setComponentStatus(
      req.user,
      id,
      PayrollRecordStatusEnum.ACTIVE,
    );
  }

  @Post('components/:id/deactivate')
  @Permissions(WRITE)
  deactivateComponent(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.catalog.setComponentStatus(
      req.user,
      id,
      PayrollRecordStatusEnum.INACTIVE,
    );
  }

  /* Step 5: Salary grades */

  @Get('grades')
  @PermissionsAny(READ, 'employee_salary:read', 'employee_salary:assign')
  listGrades(
    @Req() req: AuthedRequest,
    @Query() query: PayrollSetupStatusQueryDto,
  ) {
    return this.grades.listGrades(req.user, query.target_date);
  }

  @Get('grades/positions')
  @Permissions(READ)
  listPositionGrades(@Req() req: AuthedRequest) {
    return this.grades.listTargets(req.user, 'POSITION');
  }

  @Put('grades/positions/:id')
  @Permissions(WRITE)
  mapPositionGrade(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MapPositionSalaryGradeDto,
  ) {
    return this.grades.mapTarget(req.user, 'POSITION', id, dto);
  }

  @Get('grades/employment-grades')
  @Permissions(READ)
  listEmploymentGradeMappings(@Req() req: AuthedRequest) {
    return this.grades.listTargets(req.user, 'EMPLOYMENT_GRADE');
  }

  @Put('grades/employment-grades/:id')
  @Permissions(WRITE)
  mapEmploymentGrade(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MapEmploymentSalaryGradeDto,
  ) {
    return this.grades.mapTarget(req.user, 'EMPLOYMENT_GRADE', id, dto);
  }

  @Post('grades/positions/:id/impact')
  @Permissions(READ)
  positionMappingImpact(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MapEmploymentSalaryGradeDto,
  ) {
    return this.grades.previewMapping(req.user, 'POSITION', id, dto);
  }

  @Post('grades/employment-grades/:id/impact')
  @Permissions(READ)
  employmentMappingImpact(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MapEmploymentSalaryGradeDto,
  ) {
    return this.grades.previewMapping(req.user, 'EMPLOYMENT_GRADE', id, dto);
  }

  @Get('grades/:id/versions')
  @Permissions(READ)
  gradeHistory(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.grades.history(req.user, id);
  }

  @Post('grades/:id/impact')
  @Permissions(READ)
  gradeImpact(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveSalaryGradeDto,
  ) {
    return this.grades.previewGrade(req.user, id, dto);
  }

  @Post('grades/versions/:id/review')
  @PermissionsAny('payroll:structure-approve', PAYROLL_SETUP_APPROVE)
  reviewGrade(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewGradeChangeDto,
  ) {
    return this.grades.reviewGrade(req.user, id, dto);
  }

  @Post('grades/mappings/:id/review')
  @PermissionsAny('payroll:structure-approve', PAYROLL_SETUP_APPROVE)
  reviewGradeMapping(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewGradeChangeDto,
  ) {
    return this.grades.reviewMapping(req.user, id, dto);
  }

  @Post('grades')
  @Permissions(WRITE)
  createGrade(@Req() req: AuthedRequest, @Body() dto: SaveSalaryGradeDto) {
    return this.grades.createGrade(req.user, dto);
  }

  @Put('grades/:id')
  @Permissions(WRITE)
  updateGrade(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveSalaryGradeDto,
  ) {
    return this.grades.updateGrade(req.user, id, dto);
  }

  @Post('grades/:id/activate')
  @Permissions(WRITE)
  activateGrade(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.grades.setGradeStatus(
      req.user,
      id,
      PayrollRecordStatusEnum.ACTIVE,
    );
  }

  @Post('grades/:id/deactivate')
  @Permissions(WRITE)
  deactivateGrade(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.grades.setGradeStatus(
      req.user,
      id,
      PayrollRecordStatusEnum.INACTIVE,
    );
  }

  /* Step 6: Salary structures */

  @Get('salary-structures')
  @PermissionsAny(READ, 'employee_salary:read', 'employee_salary:assign')
  listStructures(
    @Req() req: AuthedRequest,
    @Query() query: SalaryStructureQueryDto,
  ) {
    return this.structures.list(req.user, query.versions);
  }

  @Get('salary-structures/:id')
  @PermissionsAny(READ, 'employee_salary:read', 'employee_salary:assign')
  getStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.structures.get(req.user, id);
  }

  @Get('salary-structures/:id/preview')
  @PermissionsAny(READ, 'employee_salary:read', 'employee_salary:assign')
  previewStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: SalaryStructurePreviewQueryDto,
  ) {
    return this.structures.preview(req.user, id, query);
  }

  @Post('salary-structures')
  @Permissions(WRITE)
  createStructure(
    @Req() req: AuthedRequest,
    @Body() dto: SaveSalaryStructureDto,
  ) {
    return this.structures.create(req.user, dto);
  }

  @Put('salary-structures/:id')
  @Permissions(WRITE)
  updateStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveSalaryStructureDto,
  ) {
    return this.structures.update(req.user, id, dto);
  }

  @Delete('salary-structures/:id')
  @Permissions(WRITE)
  deleteStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.structures.remove(req.user, id);
  }

  @Post('salary-structures/:id/versions')
  @Permissions(WRITE)
  newStructureVersion(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: NewSalaryStructureVersionDto,
  ) {
    return this.structures.newVersion(req.user, id, dto);
  }

  @Post('salary-structures/:id/submit')
  @Permissions(WRITE)
  submitStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.structures.submit(req.user, id);
  }

  @Post('salary-structures/:id/withdraw')
  @Permissions(WRITE)
  withdrawStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.structures.withdraw(req.user, id);
  }

  @Post('salary-structures/:id/approve')
  @PermissionsAny('payroll:structure-approve', PAYROLL_SETUP_APPROVE)
  approveStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.structures.approve(req.user, id);
  }

  @Get('salary-structures/:id/retirement-impact')
  @Permissions(WRITE)
  structureRetirementImpact(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query() dto: SalaryStructureRetirementDateDto,
  ) {
    return this.structures.retirementImpact(req.user, id, dto.last_active_date);
  }

  @Post('salary-structures/:id/reject')
  @PermissionsAny('payroll:structure-approve', PAYROLL_SETUP_APPROVE)
  rejectStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReasonDto,
  ) {
    return this.structures.reject(req.user, id, dto.reason);
  }

  @Post('salary-structures/:id/retire')
  @Permissions(WRITE)
  retireStructure(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RetireSalaryStructureDto,
  ) {
    return this.structures.retire(req.user, id, dto);
  }

  /* Step 7: Payroll policies */

  @Get('policies')
  @Permissions(READ)
  listPolicies(@Req() req: AuthedRequest) {
    return this.settings.listPolicies(req.user);
  }

  @Put('policies/:key')
  @Permissions(WRITE)
  savePolicy(
    @Req() req: AuthedRequest,
    @Param('key') key: string,
    @Body() dto: SavePayrollPolicyDto,
  ) {
    return this.settings.savePolicy(req.user, key, dto);
  }

  /* Step 8: Accounting & approvals */

  @Get('gl-accounts')
  @Permissions(READ)
  listAccounts(@Req() req: AuthedRequest) {
    return this.accounting.listAccounts(req.user);
  }

  @Post('gl-accounts')
  @Permissions(WRITE)
  createAccount(@Req() req: AuthedRequest, @Body() dto: SaveGlAccountDto) {
    return this.accounting.createAccount(req.user, dto);
  }

  @Put('gl-accounts/:id')
  @Permissions(WRITE)
  updateAccount(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SaveGlAccountDto,
  ) {
    return this.accounting.updateAccount(req.user, id, dto);
  }

  @Get('accounting-mappings')
  @Permissions(READ)
  listMappings(@Req() req: AuthedRequest) {
    return this.accounting.listMappings(req.user);
  }

  @Put('accounting-mappings')
  @Permissions(WRITE)
  saveMappings(
    @Req() req: AuthedRequest,
    @Body() dto: SaveAccountingMappingsDto,
  ) {
    return this.accounting.saveMappings(req.user, dto);
  }

  @Delete('accounting-mappings/:id')
  @Permissions(WRITE)
  deleteMapping(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.accounting.deleteMapping(req.user, id);
  }

  @Get('approval-workflows/approver-options')
  @Permissions(READ)
  approverOptions(@Req() req: AuthedRequest) {
    return this.accounting.approverOptions(req.user);
  }

  @Get('approval-workflows/:type')
  @Permissions(READ)
  getWorkflow(
    @Req() req: AuthedRequest,
    @Param('type', new ParseEnumPipe(PayrollApprovalWorkflowTypeEnum))
    type: PayrollApprovalWorkflowTypeEnum,
  ) {
    return this.accounting.getWorkflow(req.user, type);
  }

  @Put('approval-workflows/:type')
  @Permissions(WRITE)
  saveWorkflow(
    @Req() req: AuthedRequest,
    @Param('type', new ParseEnumPipe(PayrollApprovalWorkflowTypeEnum))
    type: PayrollApprovalWorkflowTypeEnum,
    @Body() dto: SaveApprovalWorkflowDto,
  ) {
    return this.accounting.saveWorkflow(req.user, type, dto);
  }
}
