import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { AttendanceRotationService } from './attendance-rotation.service';
import {
  AttendanceScheduleChangeDto,
  PublishSaturdayRotationDto,
  ReviewAttendanceScheduleChangeDto,
  SaturdayRotationQueryDto,
} from './attendance-rotation.dto';

type ActorRequest = Request & { user: AuthenticatedUser };

@Controller('attendance')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class AttendanceRotationController {
  constructor(private readonly rotations: AttendanceRotationService) {}

  @Get('saturday-rotations')
  @Permissions('shift_schedules:read')
  list(@Req() req: ActorRequest) {
    return this.rotations.list(req.user);
  }

  @Get('saturday-rotations/departments')
  @Permissions('shift_schedules:read')
  departments(@Req() req: ActorRequest) {
    return this.rotations.departments(req.user);
  }

  @Post('saturday-rotations/preview')
  @Permissions('shift_schedules:read')
  preview(@Req() req: ActorRequest, @Body() dto: SaturdayRotationQueryDto) {
    return this.rotations.preview(req.user, dto);
  }

  @Post('saturday-rotations')
  @Permissions('shift_schedules:update')
  publish(@Req() req: ActorRequest, @Body() dto: PublishSaturdayRotationDto) {
    return this.rotations.publish(req.user, dto);
  }

  @Get('my-schedule-change-requests')
  @Permissions('shift_change_requests:read')
  myRequests(@Req() req: ActorRequest) {
    return this.rotations.requests(req.user, true);
  }

  @Post('my-schedule-change-requests')
  @Permissions('shift_change_requests:create')
  request(@Req() req: ActorRequest, @Body() dto: AttendanceScheduleChangeDto) {
    return this.rotations.request(req.user, dto);
  }

  @Get('my-schedule-change-requests/shifts')
  @Permissions('shift_change_requests:create')
  shifts(@Req() req: ActorRequest) {
    return this.rotations.requestableShifts(req.user);
  }

  @Get('schedule-change-requests')
  @Permissions('shift_change_requests:update')
  requests(@Req() req: ActorRequest) {
    return this.rotations.requests(req.user, false);
  }

  @Patch('schedule-change-requests/:id')
  @Permissions('shift_change_requests:update')
  review(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewAttendanceScheduleChangeDto,
  ) {
    return this.rotations.review(req.user, id, dto);
  }
}
