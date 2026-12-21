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
import { EmployeeTimetablesService } from './employee-timetables.service';
import { CreateEmployeeTimetableDto } from './dtos/create-employee-timetable.dto';
import { UpdateEmployeeTimetableDto } from './dtos/update-employee-timetable.dto';
import { EmployeeTimetableQueryDto } from './dtos/employee-timetable-query.dto';

@ApiTags('Employee Timetables')
@ApiBearerAuth('access-token')
@Controller('attendance/assignments/timetables')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class EmployeeTimetablesController {
  constructor(
    private readonly employeeTimetablesService: EmployeeTimetablesService,
    private readonly access: HrAccessService,
  ) {}

  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('employee_timetables:create')
  @ApiCreateOperation('Employee Timetable', 'Create employee timetable')
  async create(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateEmployeeTimetableDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    this.assertEmployeeScope(scope, dto.employee_id);
    return this.employeeTimetablesService.create(req.user.companyId!, dto);
  }

  @Get()
  @UseGuards(PermissionsGuard)
  @Permissions('employee_timetables:read')
  @ApiListOperation('Employee Timetable', 'List employee timetables')
  async findAll(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: EmployeeTimetableQueryDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    return this.employeeTimetablesService.findAll(
      req.user.companyId!,
      query,
      scope,
    );
  }

  @Get(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_timetables:read')
  @ApiGetOneOperation('Employee Timetable', 'Get employee timetable by ID')
  async findOne(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    const row = await this.employeeTimetablesService.findOne(
      req.user.companyId!,
      id,
    );
    this.assertEmployeeScope(scope, row.employeeId);
    return row;
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_timetables:update')
  @ApiUpdateOperation('Employee Timetable', 'Update employee timetable')
  async update(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateEmployeeTimetableDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    if (scope) {
      const row = await this.employeeTimetablesService.findOne(
        req.user.companyId!,
        id,
      );
      this.assertEmployeeScope(scope, row.employeeId);
      if (dto.employee_id !== undefined)
        this.assertEmployeeScope(scope, dto.employee_id);
    }
    return this.employeeTimetablesService.update(req.user.companyId!, id, dto);
  }

  @Delete(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_timetables:delete')
  @ApiDeleteOperation('Employee Timetable', 'Delete employee timetable')
  async remove(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    if (scope) {
      const row = await this.employeeTimetablesService.findOne(
        req.user.companyId!,
        id,
      );
      this.assertEmployeeScope(scope, row.employeeId);
    }
    return this.employeeTimetablesService.remove(req.user.companyId!, id);
  }

  private assertEmployeeScope(scope: number[] | null, employeeId: number) {
    if (scope && !scope.includes(employeeId))
      throw new ForbiddenException(
        'Employee is outside your attendance scope.',
      );
  }
}
