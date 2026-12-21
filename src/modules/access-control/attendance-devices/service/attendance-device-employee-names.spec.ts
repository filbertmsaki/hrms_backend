import type { Repository } from 'typeorm';
import type { AttendanceDevice } from '../entities/attendance-device.entity';
import type { Employee } from '../../../hr/employees/entities/employee.entity';
import type { EmployeeDeviceAssignment } from '../../employee-device-assignments/entity/employee-device-assignment.entity';
import type { Branch } from '../../../hr/branches/entities/branch.entity';
import type { HikvisionService } from '../../../hikvision/hikvision.service';
import { AccessControlAttendanceDevicesService } from './attendance-devices.service';

describe('device employee names', () => {
  it('uses the device name for unlinked users, retains linked HR names, and searches device names', async () => {
    const qb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([
        [
          {
            id: 1,
            employeeId: null,
            employeeName: '  Device User  ',
            employee: null,
          },
          {
            id: 2,
            employeeId: 12,
            employeeName: 'Device Name',
            employeeNo: '00000072',
            employee: {
              first_name: 'HR',
              last_name: 'Name',
              employee_no: 'HR/072',
            },
          },
          { id: 3, employeeId: null, employeeName: '   ', employee: null },
        ],
        3,
      ]),
    };
    const service = new AccessControlAttendanceDevicesService(
      {
        exists: jest.fn().mockResolvedValue(true),
      } as unknown as Repository<AttendanceDevice>,
      {} as Repository<Employee>,
      {
        createQueryBuilder: jest.fn().mockReturnValue(qb),
      } as unknown as Repository<EmployeeDeviceAssignment>,
      {} as Repository<Branch>,
      {} as HikvisionService,
    );
    const result = await service.findDeviceEmployees(1, 1, {
      search: 'Device',
    });
    expect(
      result.data.map((row) => [row.employee_name, row.device_user_name]),
    ).toEqual([
      ['Device User', 'Device User'],
      ['HR Name', 'Device Name'],
      [null, null],
    ]);
    expect(result.data[1]).toMatchObject({
      hrms_employee_no: 'HR/072',
      device_employee_no: '00000072',
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('assignment.employee_name ILIKE :term'),
      { term: '%Device%' },
    );
  });

  it('looks up an unlinked imported user by exact device number even without a name match', async () => {
    const candidate = {
      id: 52,
      employee_name: 'Misspelled user',
      employee_no: '00000072',
    };
    const assignmentQuery = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([candidate]),
    };
    const employeeQuery = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      getOne: jest
        .fn()
        .mockResolvedValue({ first_name: 'Amina', last_name: 'Mwakalinga' }),
    };
    const service = new AccessControlAttendanceDevicesService(
      {
        exists: jest.fn().mockResolvedValue(true),
      } as unknown as Repository<AttendanceDevice>,
      {
        createQueryBuilder: jest.fn().mockReturnValue(employeeQuery),
      } as unknown as Repository<Employee>,
      {
        createQueryBuilder: jest.fn().mockReturnValue(assignmentQuery),
      } as unknown as Repository<EmployeeDeviceAssignment>,
      {} as Repository<Branch>,
      {} as HikvisionService,
    );
    await expect(
      service.searchEmployeeDeviceAssignmentMatches(3, {
        employeeId: 32,
        deviceId: 1,
        deviceEmployeeNo: ' 00000072 ',
      }),
    ).resolves.toEqual([candidate]);
    expect(assignmentQuery.where).toHaveBeenCalledWith(
      'assignment.company_id = :companyId',
      { companyId: 3 },
    );
    expect(assignmentQuery.andWhere).toHaveBeenCalledWith(
      'assignment.device_id = :deviceId',
      { deviceId: 1 },
    );
    expect(assignmentQuery.andWhere).toHaveBeenCalledWith(
      'assignment.employee_id IS NULL',
    );
    expect(assignmentQuery.andWhere).toHaveBeenCalledWith(
      'assignment.employee_no = :deviceEmployeeNo',
      { deviceEmployeeNo: '00000072' },
    );
    expect(assignmentQuery.andWhere).not.toHaveBeenCalledWith(
      'assignment.employee_name IS NOT NULL',
    );
  });
});
