import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseArrayPipe,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { EmployeeWorkSchedulesService } from './employee-work-schedules.service';
import { UpsertEmployeeWorkScheduleDto } from './dtos/upsert-employee-work-schedule.dto';
import { EmployeeWorkSchedule } from './entities/employee-work-schedule.entity';
import { HrAccessService } from '../../shared/hr-access.service';

@ApiTags('Generated Employee Schedules')
@ApiBearerAuth('access-token')
@Controller('attendance/schedules/generated-schedules')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class EmployeeWorkSchedulesController {
  constructor(
    private readonly service: EmployeeWorkSchedulesService,
    private readonly access: HrAccessService,
  ) {}
  @Get()
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:read')
  async list(
    @Req() req: Request & { user: AuthenticatedUser },
    @Query('from_date') from?: string,
    @Query('to_date') to?: string,
    @Query('employee_id') employee?: string,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    return this.service.findAll(
      req.user.companyId!,
      from,
      to,
      employee ? Number(employee) : undefined,
      scope,
    );
  }
  @Get(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:read')
  async findOne(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    const row = await this.service.findOne(req.user.companyId!, id);
    this.assertEmployees(await this.access.getAccessibleEmployeeIds(req.user), [
      row.employeeId,
    ]);
    return row;
  }
  @Get(':id/audit')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:read')
  async audit(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.assertRecord(req.user, id);
    return this.service.listAudit(req.user.companyId!, id);
  }
  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:create')
  async upsert(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body() dto: UpsertEmployeeWorkScheduleDto,
  ) {
    this.assertEmployees(await this.access.getAccessibleEmployeeIds(req.user), [
      dto.employee_id,
    ]);
    return this.service.upsert(req.user.companyId!, req.user.id, dto);
  }
  @Post('bulk')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:create')
  async bulkUpsert(
    @Req() req: Request & { user: AuthenticatedUser },
    @Body(new ParseArrayPipe({ items: UpsertEmployeeWorkScheduleDto }))
    dtos: UpsertEmployeeWorkScheduleDto[],
  ): Promise<EmployeeWorkSchedule[]> {
    this.assertEmployees(
      await this.access.getAccessibleEmployeeIds(req.user),
      dtos.map((dto) => dto.employee_id),
    );
    return this.service.bulkUpsert(req.user.companyId!, req.user.id, dtos);
  }
  @Patch(':id/publish')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:update')
  async publish(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.assertRecord(req.user, id);
    return this.service.publish(req.user.companyId!, req.user.id, id);
  }
  @Patch(':id/unpublish')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:update')
  async unpublish(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.assertRecord(req.user, id);
    return this.service.unpublish(req.user.companyId!, req.user.id, id);
  }
  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:update')
  async update(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpsertEmployeeWorkScheduleDto,
  ): Promise<EmployeeWorkSchedule> {
    await this.assertRecord(req.user, id, dto.employee_id);
    return this.service.update(req.user.companyId!, req.user.id, id, dto);
  }
  @Delete(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_schedules:delete')
  async remove(
    @Req() req: Request & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.assertRecord(req.user, id);
    return this.service.remove(req.user.companyId!, req.user.id, id);
  }

  private async assertRecord(
    actor: AuthenticatedUser,
    id: number,
    nextEmployeeId?: number,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(actor);
    if (!scope) return;
    const row = await this.service.findOne(actor.companyId!, id);
    this.assertEmployees(
      scope,
      nextEmployeeId === undefined
        ? [row.employeeId]
        : [row.employeeId, nextEmployeeId],
    );
  }

  private assertEmployees(scope: number[] | null, employeeIds: number[]) {
    if (scope && employeeIds.some((id) => !scope.includes(id)))
      throw new ForbiddenException(
        'Employee is outside your attendance scope.',
      );
  }
}
