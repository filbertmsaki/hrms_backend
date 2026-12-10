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
import { ShiftAssignmentsService } from './shift-assignments.service';
import { CreateShiftAssignmentDto } from './dtos/create-shift-assignment.dto';
import { UpdateShiftAssignmentDto } from './dtos/update-shift-assignment.dto';
import { ShiftAssignmentQueryDto } from './dtos/shift-assignment-query.dto';

@ApiTags('Shift Assignments')
@ApiBearerAuth('access-token')
@Controller('attendance/assignments/shifts')
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class ShiftAssignmentsController {
  constructor(
    private readonly shiftAssignmentsService: ShiftAssignmentsService,
    private readonly access: HrAccessService,
  ) {}

  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('shift_assignments:create')
  @ApiCreateOperation('Shift Assignment', 'Create shift assignment')
  async create(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateShiftAssignmentDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    this.assertEmployeeScope(scope, dto.employee_id);
    return this.shiftAssignmentsService.create(req.user.companyId!, dto);
  }

  @Get()
  @UseGuards(PermissionsGuard)
  @Permissions('shift_assignments:read')
  @ApiListOperation('Shift Assignment', 'List shift assignments')
  async findAll(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: ShiftAssignmentQueryDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    return this.shiftAssignmentsService.findAll(
      req.user.companyId!,
      query,
      scope,
    );
  }

  @Get(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_assignments:read')
  @ApiGetOneOperation('Shift Assignment', 'Get shift assignment by ID')
  async findOne(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    const row = await this.shiftAssignmentsService.findOne(
      req.user.companyId!,
      id,
    );
    this.assertEmployeeScope(scope, row.employeeId);
    return row;
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_assignments:update')
  @ApiUpdateOperation('Shift Assignment', 'Update shift assignment')
  async update(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateShiftAssignmentDto,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    if (scope) {
      const row = await this.shiftAssignmentsService.findOne(
        req.user.companyId!,
        id,
      );
      this.assertEmployeeScope(scope, row.employeeId);
      if (dto.employee_id !== undefined)
        this.assertEmployeeScope(scope, dto.employee_id);
    }
    return this.shiftAssignmentsService.update(req.user.companyId!, id, dto);
  }

  @Delete(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('shift_assignments:delete')
  @ApiDeleteOperation('Shift Assignment', 'Delete shift assignment')
  async remove(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    const scope = await this.access.getAccessibleEmployeeIds(req.user);
    if (scope) {
      const row = await this.shiftAssignmentsService.findOne(
        req.user.companyId!,
        id,
      );
      this.assertEmployeeScope(scope, row.employeeId);
    }
    return this.shiftAssignmentsService.remove(req.user.companyId!, id);
  }

  private assertEmployeeScope(scope: number[] | null, employeeId: number) {
    if (scope && !scope.includes(employeeId))
      throw new ForbiddenException(
        'Employee is outside your attendance scope.',
      );
  }
}
