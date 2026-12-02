import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request as ExpressRequest } from 'express';
import { Permissions } from '../../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  ApiActionOperation,
  ApiCreateOperation,
  ApiDeleteOperation,
  ApiGetOneOperation,
  ApiListOperation,
  ApiUpdateOperation,
} from '../../../../docs/swagger-decorators';
import { AttendanceDeviceEmployeesQueryDto } from '../dtos/attendance-device-employees-query.dto';
import { AttendanceDeviceQueryDto } from '../dtos/attendance-device-query.dto';
import { CreateAttendanceDeviceDto } from '../dtos/create-attendance-device.dto';
import { UpdateAttendanceDeviceDto } from '../dtos/update-attendance-device.dto';
import { AccessControlAttendanceDevicesService } from '../service/attendance-devices.service';
import { DeviceUserFingerprintsService } from '../service/device-user-fingerprints.service';
import { EmployeeDeviceAssignmentMatchQueryDto } from '../dto/employee-device-assignment-match-query.dto';

@ApiTags('Attendance Devices')
@ApiBearerAuth('access-token')
@Controller(['access-control/attendance-devices', 'attendance/devices'])
@UseGuards(AuthGuard('jwt'), TenantGuard)
export class AttendanceDevicesController {
  constructor(
    private readonly attendanceDevicesService: AccessControlAttendanceDevicesService,
    private readonly deviceUserFingerprints: DeviceUserFingerprintsService,
  ) {}

  @Post()
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:create')
  @ApiCreateOperation('Attendance Device', 'Create attendance device')
  create(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Body() dto: CreateAttendanceDeviceDto,
  ) {
    return this.attendanceDevicesService.create(req.user.companyId!, dto);
  }

  @Get()
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:read')
  @ApiListOperation('Attendance Device', 'List attendance devices')
  findAll(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: AttendanceDeviceQueryDto,
  ) {
    return this.attendanceDevicesService.findAll(req.user.companyId!, query);
  }

  // Register the static path before :id so Express does not treat it as an ID.
  @Get('employee-device-assignment-matches')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_device_assignments:read')
  @ApiListOperation(
    'Employee Device Assignment Matches',
    'Search unassigned device users matching an employee',
  )
  searchEmployeeDeviceAssignmentMatches(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Query() query: EmployeeDeviceAssignmentMatchQueryDto,
  ) {
    return this.attendanceDevicesService.searchEmployeeDeviceAssignmentMatches(
      req.user.companyId!,
      query,
    );
  }

  @Get(':id/users/:assignmentId/fingerprints')
  @UseGuards(PermissionsGuard)
  @Permissions('employee_device_assignments:read', 'data_scope:company')
  @ApiListOperation(
    'Device User Fingerprints',
    'List fingerprint metadata for a device user',
  )
  getDeviceUserFingerprints(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Param('assignmentId', ParseIntPipe) assignmentId: number,
  ) {
    return this.deviceUserFingerprints.list(
      req.user.companyId!,
      id,
      assignmentId,
    );
  }

  @Get(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:read')
  @ApiGetOneOperation('Attendance Device', 'Get attendance device by ID')
  findOne(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.attendanceDevicesService.findOne(req.user.companyId!, id);
  }

  @Get(':id/employees')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:read')
  @ApiListOperation(
    'Attendance Device Employees',
    'List employees currently assigned/synced for one attendance device',
  )
  findDeviceEmployees(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Query() query: AttendanceDeviceEmployeesQueryDto,
  ) {
    return this.attendanceDevicesService.findDeviceEmployees(
      req.user.companyId!,
      id,
      query,
    );
  }

  @Patch(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:update')
  @ApiUpdateOperation('Attendance Device', 'Update attendance device')
  update(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAttendanceDeviceDto,
  ) {
    return this.attendanceDevicesService.update(req.user.companyId!, id, dto);
  }

  @Post(':id/sync')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:update')
  @ApiActionOperation(
    'Sync Attendance Device Data',
    'Manually sync device information and capabilities into the attendance device record',
  )
  syncDeviceData(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.attendanceDevicesService.syncDeviceData(
      req.user.companyId!,
      id,
    );
  }

  @Post(':id/test-connection')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:update')
  @ApiActionOperation(
    'Test Attendance Device Connection',
    'Test whether the attendance device is reachable and update heartbeat/status metadata',
  )
  testConnection(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.attendanceDevicesService.testConnection(
      req.user.companyId!,
      id,
    );
  }

  @Get(':id/sync-status')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:read')
  @ApiGetOneOperation(
    'Attendance Device Sync Status',
    'Get attendance device connection, heartbeat and sync status',
  )
  getSyncStatus(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.attendanceDevicesService.getSyncStatus(req.user.companyId!, id);
  }

  @Delete(':id')
  @UseGuards(PermissionsGuard)
  @Permissions('attendance_devices:delete')
  @ApiDeleteOperation('Attendance Device', 'Delete attendance device')
  remove(
    @Req() req: ExpressRequest & { user: AuthenticatedUser },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.attendanceDevicesService.remove(req.user.companyId!, id);
  }
}
