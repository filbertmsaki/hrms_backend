import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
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
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  DecidePayrollComponentDto,
  EmployeePayrollComponentDto,
} from '../dto/employee-payroll-component.dto';
import { EmployeePayrollComponentsService } from '../services/employee-payroll-components.service';

type Authed = Request & { user: AuthenticatedUser };

@Controller('payroll/employees/:employeeId/components')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class EmployeePayrollComponentsController {
  constructor(private readonly components: EmployeePayrollComponentsService) {}

  @Get()
  @PermissionsAny(
    'payroll:inputs-read',
    'payroll:inputs',
    'payroll:inputs-approve',
  )
  list(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  ) {
    return this.components.workspace(
      req.user,
      employeeId,
      Math.max(1, Math.min(100000, page)),
    );
  }

  @Post()
  @Permissions('payroll:inputs')
  create(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: EmployeePayrollComponentDto,
  ) {
    return this.components.create(req.user, employeeId, dto);
  }

  @Post(':id/approve')
  @PermissionsAny('payroll:inputs-approve', 'payroll:workflow-manage')
  approve(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePayrollComponentDto,
  ) {
    return this.components.decide(
      req.user,
      employeeId,
      id,
      dto.expected_version,
      'APPROVED',
      dto.reason,
    );
  }

  @Post(':id/reject')
  @PermissionsAny('payroll:inputs-approve', 'payroll:workflow-manage')
  reject(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePayrollComponentDto,
  ) {
    return this.components.decide(
      req.user,
      employeeId,
      id,
      dto.expected_version,
      'REJECTED',
      dto.reason,
    );
  }

  @Post(':id/cancel')
  @Permissions('payroll:inputs')
  cancel(
    @Req() req: Authed,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePayrollComponentDto,
  ) {
    return this.components.decide(
      req.user,
      employeeId,
      id,
      dto.expected_version,
      'CANCELLED',
      dto.reason,
    );
  }
}
