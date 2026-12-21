import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { HrAccessService } from '../../../shared/hr-access.service';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request as ExpressRequest } from 'express';
import { Permissions } from '../../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../../common/interfaces/authenticated-user.interface';
import {
  ApiCreateOperation,
  ApiDeleteOperation,
  ApiGetOneOperation,
  ApiListOperation,
  ApiUpdateOperation,
} from '../../../../../docs/swagger-decorators';
import { ShiftSchedulesService } from './shift-schedules.service';
import { CreateShiftScheduleDto } from './dtos/create-shift-schedule.dto';
import { UpdateShiftScheduleDto } from './dtos/update-shift-schedule.dto';
import { ShiftScheduleQueryDto } from './dtos/shift-schedule-query.dto';

@ApiTags('Shift Schedules')
@ApiBearerAuth('access-token')
@Controller('attendance/schedules/manual-overrides')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class ShiftSchedulesController {
  constructor(
    private readonly shiftSchedulesService: ShiftSchedulesService,
    private readonly access: HrAccessService,
  ) {}

  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:create')
  @ApiCreateOperation('Shift Schedule', 'Create shift schedule')
  async create(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateShiftScheduleDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    this.assertEmployeeScope(scope, dto.employee_id);
    return this.shiftSchedulesService.create(req.user.companyId!, dto);
  }

  @Get()
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:read')
  @ApiListOperation('Shift Schedule', 'List shift schedules')
  async findAll(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: ShiftScheduleQueryDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    return this.shiftSchedulesService.findAll(
      req.user.companyId!,
      query,
      scope,
    );
  }

  @Get(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:read')
  @ApiGetOneOperation('Shift Schedule', 'Get shift schedule by ID')
  async findOne(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    const row = await this.shiftSchedulesService.findOne(
      req.user.companyId!,
      id,
    );
    this.assertEmployeeScope(scope, row.employeeId);
    return row;
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:update')
  @ApiUpdateOperation('Shift Schedule', 'Update shift schedule')
  async update(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateShiftScheduleDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    if (scope) {
      const row = await this.shiftSchedulesService.findOne(
        req.user.companyId!,
        id,
      );
      this.assertEmployeeScope(scope, row.employeeId);
      if (dto.employee_id !== undefined)
        this.assertEmployeeScope(scope, dto.employee_id);
    }
    return this.shiftSchedulesService.update(req.user.companyId!, id, dto);
  }

  @Delete(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:delete')
  @ApiDeleteOperation('Shift Schedule', 'Delete shift schedule')
  async remove(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    if (scope) {
      const row = await this.shiftSchedulesService.findOne(
        req.user.companyId!,
        id,
      );
      this.assertEmployeeScope(scope, row.employeeId);
    }
    return this.shiftSchedulesService.remove(req.user.companyId!, id);
  }

  private assertEmployeeScope(scope: number[] | null, employeeId: number) {
    if (scope && !scope.includes(employeeId))
      throw new ForbiddenException(
        'Employee is outside your attendance scope.',
      );
  }
}
