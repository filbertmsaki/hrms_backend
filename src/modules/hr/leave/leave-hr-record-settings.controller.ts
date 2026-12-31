import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request as ExpressRequest } from 'express';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { UpdateHrLeaveRecordSettingsDto } from './dtos/hr-leave-record.dto';
import {
  HR_RECORD_SETTINGS_PERMISSION,
  LeaveHrRecordingSettingsService,
} from './services/leave-hr-recording-settings.service';

type AuthedRequest = ExpressRequest & { user: AuthenticatedUser };

/** Company administrators only; HR recorders cannot change these rules. */
@ApiTags('Leave')
@ApiBearerAuth('access-token')
@Controller('leave/hr-record-settings')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
@Permissions(HR_RECORD_SETTINGS_PERMISSION)
export class LeaveHrRecordSettingsController {
  constructor(private readonly service: LeaveHrRecordingSettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Rules for HR-recorded leave' })
  get(@Req() req: AuthedRequest) {
    return this.service.get(req.user.companyId!);
  }

  @Put()
  @ApiOperation({ summary: 'Allow or stop HR recording their own leave' })
  update(
    @Req() req: AuthedRequest,
    @Body() dto: UpdateHrLeaveRecordSettingsDto,
  ) {
    return this.service.update(
      req.user.companyId!,
      dto.allow_own_leave,
      req.user,
    );
  }
}
