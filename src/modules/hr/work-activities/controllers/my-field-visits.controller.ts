import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  StreamableFile,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request as ExpressRequest } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  AddFieldVisitEvidenceDto,
  CompleteFieldFollowUpDto,
  CreateFieldFollowUpDto,
  UpdateFieldFollowUpDto,
  CreateFieldOpportunityDto,
  CreateFieldVisitExpenseDto,
  CreateFieldVisitPlanDto,
  CreateUnplannedFieldVisitDto,
  FieldVisitCheckInDto,
  FieldVisitCheckOutDto,
  FieldVisitDispositionDto,
  RepeatFieldVisitPlanDto,
  RequestFieldCheckoutCorrectionDto,
  ReviseFieldVisitOutcomeDto,
  UploadFieldVisitAttachmentDto,
  SubmitFieldVisitPlanDto,
  UpdateFieldVisitPlanDto,
} from '../dto/field-visit.dto';
import { WorkActivityQueryDto } from '../dto/queries.dto';
import { FieldMobileSyncDto } from '../dto/sync.dto';
import { FieldMobileSyncService } from '../services/field-mobile-sync.service';
import { FieldVisitService } from '../services/field-visit.service';
import { createDownloadStream } from '../../../files/file-download.util';

type AuthedRequest = ExpressRequest & { user: AuthenticatedUser };

@ApiTags('My Field Visits')
@ApiBearerAuth('access-token')
@Controller('me')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class MyFieldVisitsController {
  constructor(
    private readonly visitService: FieldVisitService,
    private readonly syncService: FieldMobileSyncService,
  ) {}

  @Get('field-visits/commercial-policy')
  @Permissions('field_visits:self-service-read')
  getCommercialPolicy(@Req() req: AuthedRequest) {
    return this.visitService.getCommercialPolicyForCompany(req.user);
  }

  @Get('field-visits/attendance-policy')
  @Permissions('field_visits:self-service-read')
  attendancePolicy(@Req() req: AuthedRequest) {
    return this.visitService.getMyFieldAttendancePolicy(req.user);
  }

  @Post('field-visits/:id/attendance/:eventType/retry')
  @Permissions('field_visits:self-service-update')
  retryAttendance(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('eventType') eventType: string,
  ) {
    if (eventType !== 'CHECK_IN' && eventType !== 'CHECK_OUT') {
      throw new BadRequestException('Invalid field event type.');
    }
    return this.visitService.retryFieldAttendance(req.user, id, eventType);
  }

  @Get('field-visits/plans')
  @Permissions('field_visits:self-service-read')
  listPlans(@Req() req: AuthedRequest, @Query() query: WorkActivityQueryDto) {
    return this.visitService.listMyPlans(req.user, query);
  }

  @Post('field-visits/plans')
  @Permissions('field_visits:self-service-update')
  createPlan(@Req() req: AuthedRequest, @Body() dto: CreateFieldVisitPlanDto) {
    return this.visitService.createMyPlan(req.user, dto);
  }

  @Get('field-visits/plans/:id')
  @Permissions('field_visits:self-service-read')
  getPlan(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.visitService.getMyPlan(req.user, id);
  }

  @Get('field-visits/plans/:id/route')
  @Permissions('field_visits:self-service-read')
  getRoute(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.visitService.getPlanRoute(req.user, id);
  }

  @Post('field-visits/plans/:id/repeat-weekly')
  @Permissions('field_visits:self-service-update')
  repeatPlan(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RepeatFieldVisitPlanDto,
  ) {
    return this.visitService.repeatPlanWeekly(req.user, id, dto.weeks);
  }

  @Patch('field-visits/plans/:id')
  @Permissions('field_visits:self-service-update')
  updatePlan(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFieldVisitPlanDto,
  ) {
    return this.visitService.updateMyPlan(req.user, id, dto);
  }

  @Post('field-visits/plans/:id/submit')
  @Permissions('field_visits:self-service-update')
  submitPlan(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SubmitFieldVisitPlanDto,
  ) {
    return this.visitService.submitMyPlan(req.user, id, dto);
  }

  @Post('field-visits/unplanned')
  @Permissions('field_visits:self-service-update')
  createUnplanned(
    @Req() req: AuthedRequest,
    @Body() dto: CreateUnplannedFieldVisitDto,
  ) {
    return this.visitService.createUnplannedVisit(req.user, dto);
  }

  @Get('field-visits')
  @Permissions('field_visits:self-service-read')
  listVisits(@Req() req: AuthedRequest, @Query() query: WorkActivityQueryDto) {
    return this.visitService.listMyVisits(req.user, query);
  }

  @Get('field-visits/:id')
  @Permissions('field_visits:self-service-read')
  getVisit(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number) {
    return this.visitService.getMyVisit(req.user, id);
  }

  @Post('field-visits/:id/check-in')
  @Permissions('field_visits:self-service-update')
  checkIn(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FieldVisitCheckInDto,
  ) {
    return this.visitService.checkIn(req.user, id, dto);
  }

  @Post('field-visits/:id/check-out')
  @Permissions('field_visits:self-service-update')
  checkOut(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FieldVisitCheckOutDto,
  ) {
    return this.visitService.checkOut(req.user, id, dto);
  }

  @Post('field-visits/:id/disposition')
  @Permissions('field_visits:self-service-update')
  disposition(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: FieldVisitDispositionDto,
  ) {
    return this.visitService.setVisitDisposition(req.user, id, dto);
  }

  @Post('field-visits/:id/checkout-corrections')
  @Permissions('field_visits:self-service-update')
  requestCheckoutCorrection(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RequestFieldCheckoutCorrectionDto,
  ) {
    return this.visitService.requestCheckoutCorrection(req.user, id, dto);
  }

  @Patch('field-visits/:id/outcome')
  @Permissions('field_visits:self-service-update')
  reviseOutcome(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviseFieldVisitOutcomeDto,
  ) {
    return this.visitService.reviseReturnedVisit(req.user, id, dto);
  }

  @Post('field-visits/:id/evidence')
  @Permissions('field_visits:self-service-update')
  addEvidence(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AddFieldVisitEvidenceDto,
  ) {
    return this.visitService.addEvidence(req.user, id, dto);
  }

  @Post('field-visits/:id/attachments')
  @Permissions('field_visits:self-service-update')
  uploadAttachment(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UploadFieldVisitAttachmentDto,
  ) {
    return this.visitService.uploadAttachment(req.user, id, dto);
  }

  @Get('field-visits/:id/attachments/:attachmentId/download')
  @Permissions('field_visits:self-service-read')
  async downloadAttachment(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
  ): Promise<StreamableFile> {
    return createDownloadStream(
      await this.visitService.downloadAttachment(req.user, id, attachmentId),
    );
  }

  @Post('field-visits/:id/opportunities')
  @Permissions('field_visits:self-service-update')
  addOpportunity(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateFieldOpportunityDto,
  ) {
    return this.visitService.addOpportunity(req.user, id, dto);
  }

  @Post('field-visits/:id/expenses')
  @Permissions('field_visits:self-service-update')
  addExpense(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateFieldVisitExpenseDto,
  ) {
    return this.visitService.addExpense(req.user, id, dto);
  }

  @Get(['field-visits/follow-ups/list', 'field-follow-ups'])
  @Permissions('field_visits:self-service-read')
  listFollowUps(
    @Req() req: AuthedRequest,
    @Query() query: WorkActivityQueryDto,
  ) {
    return this.visitService.listMyFollowUps(req.user, query);
  }

  @Post('field-visits/follow-ups')
  @Permissions('field_visits:self-service-update')
  createFollowUp(
    @Req() req: AuthedRequest,
    @Body() dto: CreateFieldFollowUpDto,
  ) {
    return this.visitService.createMyFollowUp(req.user, dto);
  }

  @Patch('field-visits/follow-ups/:id')
  @Permissions('field_visits:self-service-update')
  updateFollowUp(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFieldFollowUpDto,
  ) {
    return this.visitService.updateMyFollowUp(req.user, id, dto);
  }

  @Delete('field-visits/follow-ups/:id')
  @Permissions('field_visits:self-service-update')
  cancelFollowUp(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.visitService.cancelMyFollowUp(req.user, id);
  }

  @Post([
    'field-visits/follow-ups/:id/complete',
    'field-follow-ups/:id/complete',
  ])
  @Permissions('field_visits:self-service-update')
  completeFollowUp(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CompleteFieldFollowUpDto,
  ) {
    return this.visitService.completeMyFollowUp(req.user, id, dto);
  }

  @Post(['field-visits/sync', 'field-sync'])
  @Permissions('field_visits:self-service-update')
  sync(@Req() req: AuthedRequest, @Body() dto: FieldMobileSyncDto) {
    return this.syncService.sync(req.user, dto);
  }

  @Get(['field-visits/sync/:syncRequestId', 'field-sync/:syncRequestId'])
  @Permissions('field_visits:self-service-read')
  getSyncStatus(
    @Req() req: AuthedRequest,
    @Param('syncRequestId') syncRequestId: string,
  ) {
    return this.syncService.getStatus(req.user, syncRequestId);
  }
}
