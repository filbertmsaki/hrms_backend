import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Request } from 'express';
import {
  Permissions,
  PermissionsAny,
} from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  EmployeeStatutoryMembershipDto,
  EmployeePayrollNumberDto,
  EmployeeTaxDetailsDto,
  VerifyEmployeeMembershipDto,
} from '../dto/employee-payroll-source.dto';
import { EmployeePayrollSourceService } from '../services/employee-payroll-source.service';

type AuthedRequest = Request & { user: AuthenticatedUser };
const WRITE = 'payroll:profiles';

@Controller('payroll/employees/:employeeId/source-data')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class EmployeePayrollSourceController {
  constructor(private readonly records: EmployeePayrollSourceService) {}

  @Get()
  @PermissionsAny('payroll:profiles-read', WRITE)
  list(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    return this.records.list(req.user, employeeId);
  }

  @Put('identifier')
  @Permissions(WRITE)
  saveNumber(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: EmployeePayrollNumberDto,
  ) {
    return this.records.saveNumber(req.user, employeeId, dto);
  }

  @Post('tax-details')
  @Permissions(WRITE)
  createTax(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: EmployeeTaxDetailsDto,
  ) {
    return this.records.saveTax(req.user, employeeId, dto);
  }

  @Put('tax-details/:id')
  @Permissions(WRITE)
  updateTax(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EmployeeTaxDetailsDto,
  ) {
    return this.records.saveTax(req.user, employeeId, dto, id);
  }

  @Post('memberships')
  @Permissions(WRITE)
  createMembership(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: EmployeeStatutoryMembershipDto,
  ) {
    return this.records.saveMembership(req.user, employeeId, dto);
  }

  @Put('memberships/:id')
  @Permissions(WRITE)
  updateMembership(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EmployeeStatutoryMembershipDto,
  ) {
    return this.records.saveMembership(req.user, employeeId, dto, id);
  }

  @Post('memberships/:id/verify')
  @Permissions(WRITE)
  verifyMembership(
    @Req() req: AuthedRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VerifyEmployeeMembershipDto,
  ) {
    return this.records.verifyMembership(req.user, employeeId, id, dto);
  }
}
