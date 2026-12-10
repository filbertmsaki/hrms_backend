import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { ReserveDeviceEmployeeNumbers1798960000000 } from '../../../../database/migrations/1798960000000-ReserveDeviceEmployeeNumbers';
import { EmployeeDeviceAssignmentsService } from './employee-device-assignments.service';

type NumberAllocator = {
  dataSource: Pick<DataSource, 'query'>;
  reserveDeviceEmployeeNumber(companyId: number): Promise<number>;
};

function allocator(dataSource: NumberAllocator['dataSource']): NumberAllocator {
  const service = Object.create(
    EmployeeDeviceAssignmentsService.prototype,
  ) as NumberAllocator;
  service.dataSource = dataSource;
  return service;
}

it('reports when a company has exhausted its reader numbers', async () => {
  const service = allocator({ query: jest.fn().mockResolvedValue([]) });
  await expect(service.reserveDeviceEmployeeNumber(4)).rejects.toThrow(
    'No 8-digit Hikvision employee numbers are available',
  );
});

const databaseUrl = process.env.DEVICE_NUMBER_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)(
  'PostgreSQL device employee number reservations',
  () => {
    const schema = `device_numbers_test_${randomUUID().replaceAll('-', '')}`;
    let admin: DataSource;
    let database: DataSource;

    beforeAll(async () => {
      admin = await new DataSource({
        type: 'postgres',
        url: databaseUrl,
      }).initialize();
      await admin.query(`CREATE SCHEMA ${schema}`);
      database = await new DataSource({
        type: 'postgres',
        url: databaseUrl,
        extra: { options: `-c search_path=${schema}` },
      }).initialize();
      await database.query(`
      CREATE TABLE companies (id integer PRIMARY KEY);
      CREATE TABLE employee_device_assignments (company_id integer, employee_no text, deleted_at timestamptz);
      CREATE TABLE employee_device_identities (company_id integer, employee_no text, is_active boolean);
      INSERT INTO companies VALUES (1), (2), (3);
      INSERT INTO employee_device_assignments VALUES (1, '120', now()), (1, 'other-id', null);
      INSERT INTO employee_device_identities VALUES (1, '00000130', false);
    `);
      const runner = database.createQueryRunner();
      try {
        await new ReserveDeviceEmployeeNumbers1798960000000().up(runner);
      } finally {
        await runner.release();
      }
    });

    afterAll(async () => {
      if (database?.isInitialized) await database.destroy();
      if (admin?.isInitialized) {
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.destroy();
      }
    });

    it('reserves different numbers concurrently and advances past later imports', async () => {
      const service = allocator(database);
      const numbers = await Promise.all(
        Array.from({ length: 12 }, () =>
          service.reserveDeviceEmployeeNumber(1),
        ),
      );
      expect(numbers.sort((left, right) => left - right)).toEqual(
        Array.from({ length: 12 }, (_, index) => 131 + index),
      );
      await expect(service.reserveDeviceEmployeeNumber(2)).resolves.toBe(1);
      await database.query(
        "INSERT INTO employee_device_identities VALUES (1, '00000400', true)",
      );
      await expect(service.reserveDeviceEmployeeNumber(1)).resolves.toBe(401);
    });

    it('rejects requests once the final number is reserved', async () => {
      const service = allocator(database);
      await database.query(
        "INSERT INTO employee_device_identities VALUES (3, '99999998', true)",
      );
      await expect(service.reserveDeviceEmployeeNumber(3)).resolves.toBe(
        99999999,
      );
      await expect(service.reserveDeviceEmployeeNumber(3)).rejects.toThrow(
        'No 8-digit Hikvision employee numbers are available',
      );
    });
  },
);
