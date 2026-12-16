import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { IsISO8601, Matches } from 'class-validator';
import type { Request } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { HrAccessService } from '../../shared/hr-access.service';
import { AttendanceScheduleCalendarService } from './attendance-schedule-calendar.service';

const MAX_EMPLOYEES = 50;
const MAX_DAYS = 31;

class ScheduleCalendarQueryDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  from: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  through: string;

  @Matches(/^\d{1,9}(,\d{1,9})*$/)
  employee_ids: string;
}

@Controller('attendance/schedule-calendar')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class AttendanceScheduleCalendarController {
  constructor(
    private readonly calendar: AttendanceScheduleCalendarService,
    private readonly access: HrAccessService,
  ) {}

  @Get()
  @Permissions('shift_schedules:read')
  async list(
    @Req() { user }: Request & { user: AuthenticatedUser },
    @Query() query: ScheduleCalendarQueryDto,
  ) {
    const days =
      (Date.parse(query.through) - Date.parse(query.from)) / 86_400_000 + 1;
    const requested = [...new Set(query.employee_ids.split(',').map(Number))];
    if (days < 1 || days > MAX_DAYS || requested.length > MAX_EMPLOYEES)
      throw new BadRequestException(
        `Choose up to ${MAX_EMPLOYEES} employees and ${MAX_DAYS} days.`,
      );
    const accessible = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(user, ['shift_schedules:read']),
    );
    return this.calendar.list(
      user.companyId!,
      accessible === null
        ? requested
        : requested.filter((id) => accessible.includes(id)),
      query.from,
      query.through,
    );
  }
}
