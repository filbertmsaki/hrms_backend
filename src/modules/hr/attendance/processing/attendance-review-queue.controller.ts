import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { AttendanceReviewQueueService } from './attendance-review-queue.service';
import { LinkUnlinkedPersonDto } from './dtos/link-unlinked-person.dto';

type ActorRequest = Request & { user: AuthenticatedUser };

@Controller('attendance/review')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class AttendanceReviewQueueController {
  constructor(private readonly queue: AttendanceReviewQueueService) {}

  @Get('counts')
  @PermissionsAny(
    'shift_change_requests:update',
    'attendance_mobile_punches:read',
    'attendance_processing:read',
  )
  counts(@Req() req: ActorRequest) {
    return this.queue.counts(req.user);
  }

  @Get('unlinked-people')
  @Permissions('attendance_processing:read')
  unlinkedPeople(@Req() req: ActorRequest) {
    return this.queue.unlinkedPeople(req.user);
  }

  @Post('unlinked-people/link')
  @Permissions('attendance_processing:execute')
  link(@Req() req: ActorRequest, @Body() dto: LinkUnlinkedPersonDto) {
    return this.queue.link(req.user, dto);
  }
}
