import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { AttendanceScopeAssignmentsService } from './attendance-scope-assignments.service';
import { CreateAttendanceScopeAssignmentDto } from './dtos/create-attendance-scope-assignment.dto';

type ActorRequest = Request & { user: AuthenticatedUser };

@Controller('attendance/scope-assignments')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class AttendanceScopeAssignmentsController {
  constructor(
    private readonly assignments: AttendanceScopeAssignmentsService,
  ) {}

  @Get()
  @Permissions('shift_assignments:read')
  list(@Req() req: ActorRequest) {
    return this.assignments.list(req.user);
  }

  @Get('options')
  @Permissions('shift_assignments:read')
  options(@Req() req: ActorRequest) {
    return this.assignments.options(req.user);
  }

  @Post()
  @Permissions('shift_assignments:create')
  create(
    @Req() req: ActorRequest,
    @Body() dto: CreateAttendanceScopeAssignmentDto,
  ) {
    return this.assignments.create(req.user, dto);
  }
}
