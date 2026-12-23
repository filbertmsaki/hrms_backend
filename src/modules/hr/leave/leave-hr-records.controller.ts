import {
  Body,
  Controller,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request as ExpressRequest } from 'express';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import {
  ActivateHrLeaveRecordDto,
  CancelHrLeaveRecordDto,
  CreateHrLeaveRecordDto,
  PreviewHrLeaveRecordDto,
  UpdateHrLeaveRecordDto,
} from './dtos/hr-leave-record.dto';
import { LeaveHrRecordingService } from './services/leave-hr-recording.service';

type AuthedRequest = ExpressRequest & { user: AuthenticatedUser };

/**
 * HR records leave on behalf of employees. Employee self-service requests
 * keep the normal approval workflow; these routes are HR-only.
 */
@ApiTags('Leave')
@ApiBearerAuth('access-token')
@Controller('leave/hr-records')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@Permissions('leave_requests:hr_record')
export class LeaveHrRecordsController {
  constructor(private readonly service: LeaveHrRecordingService) {}

  @Post('preview')
  @ApiOperation({
    summary:
      'Dry-run HR leave: days, balance before/after per year, clock-in dates, overlaps, locked periods (nothing is saved)',
  })
  preview(@Req() req: AuthedRequest, @Body() dto: PreviewHrLeaveRecordDto) {
    return this.service.preview(req.user.companyId!, dto, req.user);
  }

  @Post()
  @ApiOperation({ summary: 'Record leave for an employee as Draft or Active' })
  create(@Req() req: AuthedRequest, @Body() dto: CreateHrLeaveRecordDto) {
    return this.service.create(req.user.companyId!, dto, req.user);
  }

  @Post(':id/activate')
  @ApiOperation({
    summary:
      'Activate a draft, or complete and activate a request waiting for approval',
  })
  activate(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ActivateHrLeaveRecordDto,
  ) {
    return this.service.activate(req.user.companyId!, id, dto, req.user);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Edit active leave; balance and attendance change by the difference',
  })
  update(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateHrLeaveRecordDto,
  ) {
    return this.service.update(req.user.companyId!, id, dto, req.user);
  }

  @Post(':id/cancel')
  @ApiOperation({
    summary:
      'Cancel active leave (days returned, attendance restored) or a draft',
  })
  cancel(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelHrLeaveRecordDto,
  ) {
    return this.service.cancel(req.user.companyId!, id, dto, req.user);
  }
}
