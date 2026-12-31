import {
  Body,
  Controller,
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
import { KpiPermissions, KpiRolesGuard } from './kpi-roles.guard';
import { KPI_PERMISSIONS as P } from './kpi-permissions';
import {
  EvaluationActionDto,
  EvaluationAckDto,
  EvaluationCycleDto,
  EvaluationDeadlineExceptionDto,
  EvaluationDeadlinePolicyDto,
  EvaluationDevelopmentDto,
  AdditionalAssessmentDto,
  AssignAdditionalEvaluatorDto,
  EvaluationEnrollDto,
  EvaluationReviewerDto,
  EvaluationTemplateDto,
  ManagerAssessmentDto,
  SelfAssessmentDto,
  TemplateRevisionDto,
} from './dto/evaluation.dto';
import { EvaluationService } from './evaluation.service';
import { KpiWorkflowService } from './kpi-workflow.service';

type SessionRequest = Request & { user: AuthenticatedUser };
const administrators = [P.administer];
const reviewers = [P.evaluationManagerReview];
const readers = [
  P.administer,
  P.selfService,
  P.evaluationManagerReview,
  P.evaluationHrReview,
];
const hrReviewers = [P.evaluationHrReview];

@ApiTags('KPI Phase 4 Evaluations')
@ApiBearerAuth('access-token')
@Controller('hr/kpi/evaluations')
@UseGuards(AuthGuard('jwt'), TenantGuard, KpiRolesGuard)
export class EvaluationController {
  private readonly logger = new Logger(EvaluationController.name);
  constructor(
    private readonly service: EvaluationService,
    private readonly workflow: KpiWorkflowService,
  ) {}
  @Get('templates') @KpiPermissions(...administrators) templates(
    @Req() req: SessionRequest,
  ) {
    return this.service.templates(req.user);
  }
  @Post('templates') @KpiPermissions(...administrators) createTemplate(
    @Req() req: SessionRequest,
    @Body() dto: EvaluationTemplateDto,
  ) {
    return this.service.createTemplate(req.user, dto);
  }
  @Post('templates/:id/revisions')
  @KpiPermissions(...administrators)
  reviseTemplate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TemplateRevisionDto,
  ) {
    return this.service.reviseTemplate(req.user, id, dto);
  }
  @Post('template-versions/:id/publish')
  @KpiPermissions(...administrators)
  publishTemplate(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.publishTemplate(req.user, id);
  }
  @Get('cycles') @KpiPermissions(...administrators) cycles(
    @Req() req: SessionRequest,
  ) {
    return this.service.cycles(req.user);
  }
  @Post('cycles') @KpiPermissions(...administrators) createCycle(
    @Req() req: SessionRequest,
    @Body() dto: EvaluationCycleDto,
  ) {
    return this.service.createCycle(req.user, dto);
  }
  @Post('cycles/:id/open') @KpiPermissions(...administrators) openCycle(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.cycleStatus(req.user, id, 'open');
  }
  @Post('cycles/:id/in-progress')
  @KpiPermissions(...administrators)
  inProgressCycle(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.cycleStatus(req.user, id, 'in_progress');
  }
  @Post('cycles/:id/review') @KpiPermissions(...administrators) reviewCycle(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.cycleStatus(req.user, id, 'review');
  }
  @Post('cycles/:id/close') @KpiPermissions(...administrators) closeCycle(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.cycleStatus(req.user, id, 'closed');
  }
  @Post('cycles/:id/participants') @KpiPermissions(...administrators) enroll(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationEnrollDto,
  ) {
    return this.service.enroll(req.user, id, dto);
  }
  @Post('cycles/:id/deadline-policy')
  @KpiPermissions(...administrators)
  deadlinePolicy(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationDeadlinePolicyDto,
  ) {
    return this.service.setDeadlinePolicy(req.user, id, dto);
  }
  @Get('dashboard') @KpiPermissions(...readers) dashboard(
    @Req() req: SessionRequest,
  ) {
    return this.service.dashboard(req.user);
  }
  @Get('me') @KpiPermissions(...readers) mine(@Req() req: SessionRequest) {
    return this.service.mine(req.user);
  }
  @Get('additional-assessments')
  @KpiPermissions(...readers)
  additionalAssessments(@Req() req: SessionRequest) {
    return this.service.additionalAssessmentTasks(req.user);
  }
  @Post(':id/additional-assessments')
  @KpiPermissions(...readers)
  submitAdditionalAssessment(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AdditionalAssessmentDto,
  ) {
    return this.service.submitAdditionalAssessment(req.user, id, dto);
  }
  @Post(':id/additional-evaluators')
  @KpiPermissions(...hrReviewers, ...administrators)
  assignAdditionalEvaluator(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AssignAdditionalEvaluatorDto,
  ) {
    return this.service.assignAdditionalEvaluator(req.user, id, dto);
  }
  @Get(':id/development')
  @KpiPermissions(...readers)
  developmentHistory(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.developmentHistory(req.user, id);
  }
  @Get(':id/development/programs')
  @KpiPermissions(...readers)
  developmentPrograms(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query('search') search = '',
  ) {
    return this.service.developmentPrograms(req.user, id, search);
  }
  @Post(':id/development')
  @KpiPermissions(...readers)
  recordDevelopment(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationDevelopmentDto,
  ) {
    return this.service.recordDevelopment(req.user, id, dto);
  }
  @Get() @KpiPermissions(...readers) list(@Req() req: SessionRequest) {
    return this.service.list(req.user);
  }
  @Get(':id') @KpiPermissions(...readers) get(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.get(req.user, id);
  }
  @Patch(':id/self') @KpiPermissions(...readers) self(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SelfAssessmentDto,
  ) {
    return this.service.saveSelf(req.user, id, dto);
  }
  @Post(':id/self/submit') @KpiPermissions(...readers) submitSelf(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationActionDto,
  ) {
    return this.service.submitSelf(req.user, id, dto);
  }
  @Patch(':id/manager') @KpiPermissions(...reviewers) manager(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ManagerAssessmentDto,
  ) {
    return this.service.saveManager(req.user, id, dto);
  }
  @Post(':id/manager/submit') @KpiPermissions(...reviewers) submitManager(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationActionDto,
  ) {
    return this.service.managerAction(req.user, id, 'submit', dto);
  }
  @Post(':id/manager/return') @KpiPermissions(...reviewers) returnSelf(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationActionDto,
  ) {
    return this.service.managerAction(req.user, id, 'return', dto);
  }
  @Post(':id/hr/review') @KpiPermissions(...hrReviewers) hrReview(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationActionDto,
  ) {
    return this.service.hrAction(req.user, id, 'review', dto);
  }
  @Post(':id/hr/approve') @KpiPermissions(...hrReviewers) hrApprove(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationActionDto,
  ) {
    return this.service.hrAction(req.user, id, 'approve', dto);
  }
  @Post(':id/hr/return') @KpiPermissions(...hrReviewers) hrReturn(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationActionDto,
  ) {
    return this.service.hrAction(req.user, id, 'return', dto);
  }
  @Post(':id/finalize') @KpiPermissions(...administrators) async finalize(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationActionDto,
  ) {
    const result = await this.service.finalize(req.user, id, dto);
    await this.workflow
      .resolveIssue(req.user.companyId!, `hr_finalization:${id}`)
      .catch(() =>
        this.logger.warn(
          'KPI reminder resolution failed after a successful operation',
        ),
      );
    return result;
  }
  @Post(':id/acknowledge') @KpiPermissions(...readers) acknowledge(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationAckDto,
  ) {
    return this.service.acknowledge(req.user, id, dto);
  }
  @Post(':id/amend') @KpiPermissions(...administrators) amend(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body('reason') reason: string,
  ) {
    return this.service.amend(req.user, id, reason);
  }
  @Post(':id/cancel') @KpiPermissions(...administrators) cancel(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationActionDto,
  ) {
    return this.service.cancel(req.user, id, dto);
  }
  @Post(':id/reassign-manager') @KpiPermissions(...administrators) reassign(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body('managerEmployeeId', ParseIntPipe) managerEmployeeId: number,
    @Body('reason') reason: string,
  ) {
    return this.service.reassignManager(
      req.user,
      id,
      managerEmployeeId,
      reason,
    );
  }
  @Post(':id/reassign-hr-reviewer')
  @KpiPermissions(...administrators)
  reassignHr(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationReviewerDto,
  ) {
    return this.service.reassignHrReviewer(req.user, id, dto);
  }
  @Post(':id/deadline-exceptions')
  @KpiPermissions(...administrators)
  deadlineException(
    @Req() req: SessionRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EvaluationDeadlineExceptionDto,
  ) {
    return this.service.grantDeadlineException(req.user, id, dto);
  }
}
