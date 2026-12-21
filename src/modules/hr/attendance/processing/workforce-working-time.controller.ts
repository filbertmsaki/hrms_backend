import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { Request } from 'express';
import { DataSource, QueryFailedError } from 'typeorm';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { HrAccessService } from '../../shared/hr-access.service';
import { AttendanceScheduleResolverService } from './attendance-schedule-resolver.service';
import {
  WorkforceOrganizationService,
  type WorkforceDayAssignment,
} from './workforce-organization.service';

const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const offsetAtEnd = /(?:Z|[+-]\d{2}:\d{2})$/;
type ActorRequest = Request & { user: AuthenticatedUser };

type WorkingTimeRule = {
  id: number;
  company_id: number;
  effective_on: string;
  max_daily_minutes: number | null;
  max_weekly_minutes: number | null;
  min_shift_rest_minutes: number | null;
  min_weekly_rest_minutes: number | null;
  max_consecutive_days: number | null;
  max_daily_availability_minutes: number | null;
  on_call_counts_as_work: boolean;
  standby_counts_as_work: boolean;
  block_period: boolean;
  recorded_by: number;
  recorded_at: Date;
};

type NamedOption = { id: number; name: string };

type WorkingTimeIssue = {
  employee_id: number;
  employee_name: string;
  attendance_date: string;
  rule_id: number;
  reason: string;
  measured_minutes: number;
  limit_minutes: number;
  block_period: boolean;
};

class WorkingTimeRuleDto {
  @Matches(dateOnly) @IsISO8601({ strict: true }) effective_on: string;
  @IsOptional() @IsInt() @Min(1) @Max(1440) max_daily_minutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(10080) max_weekly_minutes?: number;
  @IsOptional() @IsInt() @Min(0) @Max(2880) min_shift_rest_minutes?: number;
  @IsOptional() @IsInt() @Min(0) @Max(10080) min_weekly_rest_minutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(31) max_consecutive_days?: number;
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  max_daily_availability_minutes?: number;
  @IsOptional() @IsBoolean() on_call_counts_as_work?: boolean;
  @IsOptional() @IsBoolean() standby_counts_as_work?: boolean;
  @IsOptional() @IsBoolean() block_period?: boolean;
}

class DayAssignmentDto {
  @IsInt() @Min(1) employee_id: number;
  @Matches(dateOnly) @IsISO8601({ strict: true }) date: string;
  @IsIn(['SHIFT', 'ON_CALL', 'STANDBY']) kind: 'SHIFT' | 'ON_CALL' | 'STANDBY';
  @IsOptional() @IsInt() @Min(1) shift_id?: number;
  @IsOptional()
  @Matches(offsetAtEnd)
  @IsISO8601({ strict: true, strictSeparator: true })
  starts_at?: string;
  @IsOptional()
  @Matches(offsetAtEnd)
  @IsISO8601({ strict: true, strictSeparator: true })
  ends_at?: string;
  @IsString() @MaxLength(500) reason: string;
}

@Controller('attendance/working-time')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class WorkforceWorkingTimeController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly schedules: AttendanceScheduleResolverService,
    private readonly organization: WorkforceOrganizationService,
  ) {}

  @Get('rules')
  @Permissions('attendance_policies:read')
  async rules(@Req() { user }: ActorRequest) {
    return this.dataSource.query<WorkingTimeRule[]>(
      `SELECT r.id, r.company_id, r.effective_on::text AS effective_on,
         r.max_daily_minutes, r.max_weekly_minutes, r.min_shift_rest_minutes,
         r.min_weekly_rest_minutes, r.max_consecutive_days,
         r.max_daily_availability_minutes, r.on_call_counts_as_work,
         r.standby_counts_as_work, r.block_period, r.recorded_by, r.recorded_at
       FROM workforce_working_time_rules r
       WHERE r.company_id = $1
       ORDER BY r.effective_on DESC, r.id DESC`,
      [user.companyId],
    );
  }

  @Post('rules')
  @Permissions('attendance_policies:update')
  async setRule(
    @Req() { user }: ActorRequest,
    @Body() dto: WorkingTimeRuleDto,
  ) {
    const companyId = user.companyId!;
    if (
      (await this.access.getAccessibleEmployeeIds(
        narrowActorToPermissions(user, ['attendance_policies:update']),
      )) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide attendance policy permission is required.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock_shared(41951,$1)', [
        companyId,
      ]);
      const [rule] = await manager.query<WorkingTimeRule[]>(
        `INSERT INTO workforce_working_time_rules (company_id,effective_on,max_daily_minutes,max_weekly_minutes,
          min_shift_rest_minutes,min_weekly_rest_minutes,max_consecutive_days,max_daily_availability_minutes,
          on_call_counts_as_work,standby_counts_as_work,block_period,recorded_by)
         SELECT $1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12 WHERE $2::date>=workforce_company_today($1)
         AND NOT EXISTS (SELECT 1 FROM attendance_periods WHERE company_id=$1 AND status='LOCKED' AND end_date>=$2::date)
         RETURNING *,effective_on::text`,
        [
          companyId,
          dto.effective_on,
          dto.max_daily_minutes,
          dto.max_weekly_minutes,
          dto.min_shift_rest_minutes,
          dto.min_weekly_rest_minutes,
          dto.max_consecutive_days,
          dto.max_daily_availability_minutes,
          dto.on_call_counts_as_work ?? false,
          dto.standby_counts_as_work ?? false,
          dto.block_period ?? false,
          user.id,
        ],
      );
      if (!rule)
        throw new BadRequestException(
          'Choose a current or future date after all locked attendance periods.',
        );
      return rule;
    });
  }

  @Get('issues')
  @Permissions('shift_schedules:read')
  async issues(
    @Req() { user }: ActorRequest,
    @Query('from') from: string,
    @Query('through') through: string,
  ) {
    this.checkRange(from, through);
    const accessible = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(user, ['shift_schedules:read']),
    );
    return this.dataSource.query<WorkingTimeIssue[]>(
      `SELECT issue.*,issue.attendance_date::text,concat_ws(' ',e.first_name,e.last_name) AS employee_name
       FROM workforce_working_time_issues($1,$2::date,$3::date) issue JOIN employees e ON e.id=issue.employee_id
       WHERE $4::integer[] IS NULL OR issue.employee_id=ANY($4)
       ORDER BY issue.attendance_date,issue.employee_id,issue.reason LIMIT 1000`,
      [user.companyId, from, through, accessible],
    );
  }

  /** The people and shifts this actor can use when adding an extra shift. */
  @Get('options')
  @Permissions('shift_schedules:create')
  async options(@Req() { user }: ActorRequest) {
    const accessible = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(user, ['shift_schedules:create']),
    );
    const [employees, shifts, [company]] = await Promise.all([
      this.dataSource.query<NamedOption[]>(
        `SELECT id,concat(employee_no,' · ',concat_ws(' ',first_name,last_name)) AS name FROM employees
         WHERE company_id=$1 AND employment_status='active' AND ($2::integer[] IS NULL OR id=ANY($2))
         ORDER BY first_name,last_name`,
        [user.companyId, accessible],
      ),
      this.dataSource.query<NamedOption[]>(
        `SELECT id,name FROM shifts WHERE company_id=$1 AND status='ACTIVE' AND deleted_at IS NULL ORDER BY name`,
        [user.companyId],
      ),
      this.dataSource.query<{ timezone: string }[]>(
        `SELECT COALESCE(z.name,'UTC') AS timezone FROM companies c
         LEFT JOIN pg_timezone_names z ON z.name=c.metadata->>'timezone' WHERE c.id=$1`,
        [user.companyId],
      ),
    ]);
    return { employees, shifts, timezone: company.timezone };
  }

  @Get('day-assignments')
  @Permissions('shift_schedules:read')
  async listAll(
    @Req() { user }: ActorRequest,
    @Query('from') from: string,
    @Query('through') through: string,
  ) {
    this.checkRange(from, through);
    const accessible = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(user, ['shift_schedules:read']),
    );
    return this.dataSource.query<
      (WorkforceDayAssignment & {
        employee_id: number;
        employee_name: string;
        shift_name: string | null;
        start_time: string | null;
        end_time: string | null;
      })[]
    >(
      `SELECT a.id,a.employee_id,concat_ws(' ',e.first_name,e.last_name) AS employee_name,
         a.attendance_date::text AS date,a.kind,a.shift_id,s.name AS shift_name,a.starts_at,a.ends_at,a.reason,
         COALESCE(to_char(a.starts_at AT TIME ZONE zone.name,'HH24:MI'),left(s.start_time::text,5)) AS start_time,
         COALESCE(to_char(a.ends_at AT TIME ZONE zone.name,'HH24:MI'),left(s.end_time::text,5)) AS end_time
       FROM workforce_day_assignments a JOIN employees e ON e.id=a.employee_id
       LEFT JOIN shifts s ON s.id=a.shift_id
       CROSS JOIN (SELECT COALESCE((SELECT z.name FROM pg_timezone_names z JOIN companies c
         ON z.name=c.metadata->>'timezone' WHERE c.id=$1),'UTC') AS name) zone
       WHERE a.company_id=$1 AND a.attendance_date BETWEEN $2 AND $3 AND a.cancelled_at IS NULL
         AND ($4::integer[] IS NULL OR a.employee_id=ANY($4))
       ORDER BY a.attendance_date,employee_name,a.id`,
      [user.companyId, from, through, accessible],
    );
  }

  @Get('employees/:id/day-assignments')
  @Permissions('shift_schedules:read')
  async list(
    @Req() { user }: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Query('from') from: string,
    @Query('through') through: string,
  ) {
    this.checkRange(from, through);
    await this.assertEmployee(user, id, 'shift_schedules:read');
    return this.organization.dayAssignments(user.companyId!, id, from, through);
  }

  @Post('day-assignments')
  @Permissions('shift_schedules:create')
  async assign(@Req() { user }: ActorRequest, @Body() dto: DayAssignmentDto) {
    await this.assertEmployee(user, dto.employee_id, 'shift_schedules:create');
    const companyId = user.companyId!;
    const shift = dto.kind === 'SHIFT';
    if (
      !dto.reason.trim() ||
      (shift && (!dto.shift_id || dto.starts_at || dto.ends_at)) ||
      (!shift && (dto.shift_id || !dto.starts_at || !dto.ends_at))
    ) {
      throw new BadRequestException(
        'Enter a reason and the applicable shift or availability times.',
      );
    }
    try {
      return await this.dataSource.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock(41952,$1)', [
          companyId,
        ]);
        await manager.query('SELECT pg_advisory_xact_lock_shared(41951,$1)', [
          companyId,
        ]);
        await manager.query('SELECT pg_advisory_xact_lock(41958,$1)', [
          dto.employee_id,
        ]);
        const [eligible] = await manager.query<
          { employed: boolean; date_allowed: boolean; time_allowed: boolean }[]
        >(
          `SELECT EXISTS (SELECT 1 FROM workforce_employment_on($1,$2,$3::date) employment
             WHERE (employment.employment_status='active' OR employment.exit_date >= $3::date)
             AND (employment.hire_date IS NULL OR employment.hire_date <= $3::date)
             AND (employment.exit_date IS NULL OR employment.exit_date >= $3::date)) AS employed,
             $3::date>=workforce_company_today($1) AS date_allowed,
             $4::timestamptz IS NULL OR (($4 AT TIME ZONE COALESCE((SELECT name FROM pg_timezone_names
               WHERE name=c.metadata->>'timezone'),'UTC'))::date=$3::date
               AND $5::timestamptz>$4::timestamptz AND $5::timestamptz<=$4::timestamptz+interval '24 hours') AS time_allowed
           FROM companies c WHERE c.id=$1`,
          [companyId, dto.employee_id, dto.date, dto.starts_at, dto.ends_at],
        );
        if (
          !eligible?.employed ||
          !eligible.date_allowed ||
          !eligible.time_allowed
        ) {
          throw new BadRequestException(
            'Choose a current or future work date within employment and valid local availability times.',
          );
        }
        if (shift) {
          const preview = await this.schedules.previewAdditionalShift(
            companyId,
            dto.employee_id,
            dto.date,
            dto.shift_id!,
          );
          if (preview.source !== 'MULTIPLE_SHIFTS') {
            throw new ConflictException(
              preview.remarks ||
                'The additional shift conflicts with the employee schedule.',
            );
          }
        }
        const [assignment] = await manager.query<WorkforceDayAssignment[]>(
          `INSERT INTO workforce_day_assignments (company_id,employee_id,attendance_date,kind,shift_id,starts_at,ends_at,reason,assigned_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,attendance_date::text AS date,kind,shift_id,starts_at,ends_at,reason`,
          [
            companyId,
            dto.employee_id,
            dto.date,
            dto.kind,
            dto.shift_id,
            dto.starts_at,
            dto.ends_at,
            dto.reason.trim(),
            user.id,
          ],
        );
        return assignment;
      });
    } catch (error) {
      const driverError: unknown =
        error instanceof QueryFailedError ? error.driverError : undefined;
      if (
        typeof driverError === 'object' &&
        driverError !== null &&
        'code' in driverError &&
        (driverError.code === '23505' || driverError.code === '23P01')
      ) {
        throw new ConflictException(
          'This assignment duplicates or overlaps an existing assignment.',
        );
      }
      throw error;
    }
  }

  @Delete('employees/:employeeId/day-assignments/:id')
  @Permissions('shift_schedules:delete')
  async remove(
    @Req() { user }: ActorRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.assertEmployee(user, employeeId, 'shift_schedules:delete');
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(41952,$1)', [
        user.companyId,
      ]);
      await manager.query('SELECT pg_advisory_xact_lock_shared(41951,$1)', [
        user.companyId,
      ]);
      const [cancelled] = await manager.query<{ id: number }[]>(
        `WITH removed AS (
           UPDATE workforce_day_assignments SET cancelled_by=$4,cancelled_at=clock_timestamp()
           WHERE company_id=$1 AND employee_id=$2 AND id=$3 AND cancelled_at IS NULL
             AND attendance_date>=workforce_company_today($1) RETURNING id
         ) SELECT id FROM removed`,
        [user.companyId, employeeId, id, user.id],
      );
      if (!cancelled)
        throw new NotFoundException('Current or future assignment not found.');
      return cancelled;
    });
  }

  private async assertEmployee(
    user: AuthenticatedUser,
    employeeId: number,
    permission: string,
  ) {
    const [employee] = await this.dataSource.query<{ id: number }[]>(
      'SELECT id FROM employees WHERE company_id=$1 AND id=$2',
      [user.companyId, employeeId],
    );
    if (!employee) throw new NotFoundException('Employee not found.');
    const ids = await this.access.getAccessibleEmployeeIds(
      narrowActorToPermissions(user, [permission]),
    );
    if (ids && !ids.includes(employeeId))
      throw new NotFoundException('Employee not found.');
  }

  private checkRange(from: string, through: string) {
    const start = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${through}T00:00:00.000Z`);
    if (
      !dateOnly.test(from) ||
      !dateOnly.test(through) ||
      !Number.isFinite(+start) ||
      !Number.isFinite(+end) ||
      start.toISOString().slice(0, 10) !== from ||
      end.toISOString().slice(0, 10) !== through ||
      end < start ||
      +end - +start > 62 * 86_400_000
    ) {
      throw new BadRequestException('Choose a date range of up to 63 days.');
    }
  }
}
