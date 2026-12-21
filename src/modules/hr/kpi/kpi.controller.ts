import {
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import {
  AssignmentDto,
  ApproveKpiProposalDto,
  AssignmentUpdateDto,
  CreateKpiFromTemplateDto,
  DefinitionDto,
  EmployeeKpiProposalDto,
  GeneratePositionKpisDto,
  KpiInitiativeDto,
  KpiProposalRevisionDto,
  PeriodDto,
  PeriodTimezoneDto,
  PositionKpiMappingDto,
  RejectKpiProposalDto,
  ReviseKpiProposalDto,
  TargetRevisionDto,
  TemplateDto,
} from './dto/kpi.dto';
import { KpiPermissions, KpiRolesGuard } from './kpi-roles.guard';
import { KPI_PERMISSIONS as P } from './kpi-permissions';
import { KpiService } from './kpi.service';
import { KpiWorkflowService } from './kpi-workflow.service';

type SessionRequest = Request & { user: AuthenticatedUser };
const admin = [P.administer];
const assign = [P.manage];
const read = [P.read];

@ApiTags('KPI Phase 1A')
@ApiBearerAuth('access-token')
@Controller('hr/kpi')
@UseGuards(AuthGuard('jwt'), TenantGuard, KpiRolesGuard)
export class KpiController {
  private readonly logger = new Logger(KpiController.name);
  constructor(
    private readonly service: KpiService,
    private readonly workflow: KpiWorkflowService,
  ) {}
  @Post('me/proposals')
  @KpiPermissions(P.selfService)
  createMyProposal(
    @Req() req: SessionRequest,
    @Body() dto: EmployeeKpiProposalDto,
  ) {
    return this.service.createEmployeeProposal(req.user, dto);
  }
  @Patch('me/proposals/:id')
  @KpiPermissions(P.selfService)
  editMyProposal(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviseKpiProposalDto,
  ) {
    return this.service.reviseEmployeeProposal(req.user, id, dto, false);
  }
  @Post('me/proposals/:id/resubmit')
  @KpiPermissions(P.selfService)
  resubmitMyProposal(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviseKpiProposalDto,
  ) {
    return this.service.reviseEmployeeProposal(req.user, id, dto, true);
  }
  @Post('me/proposals/:id/withdraw')
  @KpiPermissions(P.selfService)
  withdrawMyProposal(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: KpiProposalRevisionDto,
  ) {
    return this.service.withdrawEmployeeProposal(
      req.user,
      id,
      dto.expectedRevision,
    );
  }
  @Get('proposals')
  @KpiPermissions('kpi_assignments:update', ...assign)
  listProposals(@Req() req: SessionRequest) {
    return this.service.listEmployeeProposals(req.user);
  }
  @Post('position-mappings')
  @KpiPermissions(...admin)
  createPositionMapping(
    @Req() req: SessionRequest,
    @Body() dto: PositionKpiMappingDto,
  ) {
    return this.service.createPositionMapping(req.user, dto);
  }
  @Get('initiatives')
  @KpiPermissions(...admin)
  initiatives(@Req() req: SessionRequest) {
    return this.service.initiativeSubjects(req.user);
  }

  @Post('initiatives')
  @KpiPermissions(...admin)
  createInitiative(@Req() req: SessionRequest, @Body() dto: KpiInitiativeDto) {
    return this.service.createInitiative(req.user, dto);
  }
  @Post('position-suggestions/preview')
  @KpiPermissions(...assign)
  previewPositionSuggestions(
    @Req() req: SessionRequest,
    @Body() dto: GeneratePositionKpisDto,
  ) {
    return this.service.generatePositionAssignments(req.user, dto, true);
  }
  @Get('position-suggestions/movements')
  @KpiPermissions(...assign)
  movementSuggestions(@Req() req: SessionRequest) {
    return this.service.positionMovementReviews(req.user);
  }
  @Post('position-suggestions')
  @KpiPermissions(...assign)
  submitPositionSuggestions(
    @Req() req: SessionRequest,
    @Body() dto: GeneratePositionKpisDto,
  ) {
    return this.service.generatePositionAssignments(req.user, dto, false);
  }
  @Post('me/assignments/:id/acknowledge')
  @KpiPermissions(P.selfService)
  acknowledgeAssignment(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.acknowledgeAssignment(req.user, id);
  }
  @Post('proposals/:id/approve')
  @KpiPermissions('kpi_assignments:update', ...assign)
  async approveProposal(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveKpiProposalDto,
  ) {
    const approved = await this.service.reviewEmployeeProposal(
      req.user,
      id,
      true,
      dto.expectedRevision,
      undefined,
      dto.target,
    );
    if (approved.subjectType === 'employee')
      void this.workflow
        .resolveIssue(req.user.companyId!, 'assignment', approved.subjectId)
        .catch(() =>
          this.logger.warn(
            'KPI reminder resolution failed after assignment approval',
          ),
        );
    return approved;
  }
  @Post('proposals/:id/reject')
  @KpiPermissions('kpi_assignments:update', ...assign)
  rejectProposal(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectKpiProposalDto,
  ) {
    return this.service.reviewEmployeeProposal(
      req.user,
      id,
      false,
      dto.expectedRevision,
      dto.reason,
    );
  }
  @Post('definitions')
  @KpiPermissions(...assign, 'kpi_definitions:create')
  createDefinition(@Req() req: SessionRequest, @Body() dto: DefinitionDto) {
    return this.service.createDefinition(req.user, dto);
  }
  @Get('definitions')
  @KpiPermissions('kpi_assignments:read', 'kpi_definitions:create', ...read)
  listDefinitions(
    @Req() req: SessionRequest,
    @Query('search') search?: string,
    @Query('scope') scope?: string,
  ) {
    return this.service.listDefinitions(req.user, search, scope);
  }
  @Get('definitions/:id')
  @KpiPermissions('kpi_assignments:read', 'kpi_definitions:create', ...read)
  getDefinition(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.getDefinition(req.user, id);
  }
  @Patch('definitions/:id/draft')
  @KpiPermissions(...assign, 'kpi_definitions:create')
  updateDefinition(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DefinitionDto,
  ) {
    return this.service.updateDraft(req.user, id, dto);
  }
  @Post('definitions/:id/revisions')
  @KpiPermissions(...assign, 'kpi_definitions:create')
  createRevision(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.createRevision(req.user, id);
  }
  @Post('definitions/:id/publish')
  @KpiPermissions(...assign, 'kpi_definitions:create')
  async publishDefinition(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const result = await this.service.publishDefinition(req.user, id);
    await this.workflow
      .resolveIssue(req.user.companyId!, 'definition')
      .catch(() =>
        this.logger.warn(
          'KPI reminder resolution failed after a successful operation',
        ),
      );
    return result;
  }
  @Delete('definitions/:id') @KpiPermissions(...admin) archiveDefinition(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.archiveDefinition(req.user, id);
  }
  @Delete('definitions/:id/permanent')
  @KpiPermissions(...assign, 'kpi_definitions:create')
  deleteUnassignedDefinition(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.deleteUnassignedDefinition(req.user, id);
  }
  @Post('templates') @KpiPermissions(...admin) createTemplate(
    @Req() req: SessionRequest,
    @Body() dto: TemplateDto,
  ) {
    return this.service.createTemplate(req.user, dto);
  }
  @Get('templates') @KpiPermissions(...read) listTemplates(
    @Req() req: SessionRequest,
    @Query('search') search?: string,
    @Query('status') status?: 'draft' | 'published',
  ) {
    return this.service.listTemplates(req.user, search, status);
  }
  @Patch('templates/:id') @KpiPermissions(...admin) updateTemplate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TemplateDto,
  ) {
    return this.service.updateTemplate(req.user, id, dto);
  }
  @Post('templates/:id/publish') @KpiPermissions(...admin) publishTemplate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.publishTemplate(req.user, id);
  }
  @Post('templates/:id/definitions')
  @KpiPermissions(...admin)
  createFromTemplate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateKpiFromTemplateDto,
  ) {
    return this.service.createFromTemplate(
      req.user,
      id,
      dto.code,
      dto.preferredPeriodId,
    );
  }
  @Post('periods') @KpiPermissions(...admin) async createPeriod(
    @Req() req: SessionRequest,
    @Body() dto: PeriodDto,
  ) {
    const result = await this.service.createPeriod(req.user, dto);
    void this.workflow
      .resolveIssue(req.user.companyId!, 'period')
      .catch(() =>
        this.logger.warn(
          'KPI reminder resolution failed after a successful operation',
        ),
      );
    return result;
  }
  @Get('periods')
  @KpiPermissions(
    P.selfService,
    'kpi_assignments:read',
    'kpi_definitions:create',
    ...read,
  )
  listPeriods(@Req() req: SessionRequest) {
    return this.service.listPeriods(req.user);
  }
  @Patch('periods/:id/timezone')
  @KpiPermissions(...admin)
  setPeriodTimezone(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PeriodTimezoneDto,
  ) {
    return this.service.setPeriodTimezone(req.user, id, dto);
  }
  @Post('assignments')
  @KpiPermissions('kpi_assignments:create', ...assign)
  async createAssignment(
    @Req() req: SessionRequest,
    @Body() dto: AssignmentDto,
  ) {
    return this.service.createAssignment(req.user, dto);
  }
  @Get('assignments')
  @KpiPermissions('kpi_assignments:read', ...read)
  listAssignments(@Req() req: SessionRequest) {
    return this.service.listAssignments(req.user);
  }
  @Get('assignments/:id')
  @KpiPermissions('kpi_assignments:read', ...read)
  getAssignment(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.getAssignment(req.user, id);
  }
  @Get('assignments/:id/daily-work-summary')
  @KpiPermissions(...read)
  dailyWorkSummary(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.dailyWorkSummary(req.user, id);
  }
  @Get('me/assignments/:id/activity-result-preview')
  @KpiPermissions(P.selfService, ...read)
  activityResultPreview(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.activityResultPreview(req.user, id);
  }
  @Patch('assignments/:id')
  @KpiPermissions('kpi_assignments:update', ...assign)
  updateAssignment(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AssignmentUpdateDto,
  ) {
    return this.service.updateAssignment(req.user, id, dto);
  }
  @Post('assignments/:id/targets')
  @KpiPermissions('kpi_targets:revise', ...assign)
  reviseTarget(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TargetRevisionDto,
  ) {
    return this.service.reviseTarget(req.user, id, dto);
  }
  @Get('me/assignments')
  @KpiPermissions(P.selfService, ...read)
  personalAssignments(@Req() req: SessionRequest) {
    return this.service.personalAssignments(req.user);
  }
}
