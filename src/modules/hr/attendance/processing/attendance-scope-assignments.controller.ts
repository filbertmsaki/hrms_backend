import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { AttendanceScopeAssignmentsService } from './attendance-scope-assignments.service';
import {
  CreateAttendanceScopeAssignmentDto,
  ReconcileWorkforceAssignmentDto,
  WorkforceAssignmentOrigin,
} from './dtos/create-attendance-scope-assignment.dto';
import {
  AddWorkforceGroupMembershipDto,
  CreateWorkforceGroupDto,
  EndWorkforceGroupMembershipDto,
} from './dtos/workforce-group.dto';

type ActorRequest = Request & { user: AuthenticatedUser };

@Controller('attendance/assignments')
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

  @Get('conflicts')
  @Permissions('shift_assignments:read')
  conflicts(@Req() req: ActorRequest) {
    return this.assignments.conflicts(req.user);
  }

  @Get('override-conflicts')
  @Permissions('shift_schedules:read')
  overrideConflicts(@Req() req: ActorRequest) {
    return this.assignments.overrideConflicts(req.user);
  }

  @Patch(':origin/:id/reconcile')
  @PermissionsAny('shift_assignments:update', 'employee_timetables:update')
  reconcile(
    @Req() req: ActorRequest,
    @Param('origin', new ParseEnumPipe(WorkforceAssignmentOrigin))
    origin: WorkforceAssignmentOrigin,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReconcileWorkforceAssignmentDto,
  ) {
    return this.assignments.reconcile(req.user, origin, id, dto);
  }

  @Post()
  @Permissions('shift_assignments:create')
  create(
    @Req() req: ActorRequest,
    @Body() dto: CreateAttendanceScopeAssignmentDto,
  ) {
    return this.assignments.create(req.user, dto);
  }

  @Get('groups/:groupId/memberships')
  @Permissions('shift_assignments:read')
  memberships(
    @Req() req: ActorRequest,
    @Param('groupId', ParseIntPipe) groupId: number,
  ) {
    return this.assignments.listMemberships(req.user, groupId);
  }

  @Post('groups')
  @Permissions('shift_assignments:create')
  createGroup(@Req() req: ActorRequest, @Body() dto: CreateWorkforceGroupDto) {
    return this.assignments.createGroup(req.user, dto.name);
  }

  @Post('groups/:groupId/memberships')
  @Permissions('shift_assignments:create')
  addMembership(
    @Req() req: ActorRequest,
    @Param('groupId', ParseIntPipe) groupId: number,
    @Body() dto: AddWorkforceGroupMembershipDto,
  ) {
    return this.assignments.addMembership(req.user, groupId, dto);
  }

  @Patch('groups/:groupId/memberships/:id')
  @Permissions('shift_assignments:update')
  endMembership(
    @Req() req: ActorRequest,
    @Param('groupId', ParseIntPipe) groupId: number,
    @Param('id') id: string,
    @Body() dto: EndWorkforceGroupMembershipDto,
  ) {
    return this.assignments.endMembership(
      req.user,
      groupId,
      id,
      dto.effective_to,
    );
  }
}
