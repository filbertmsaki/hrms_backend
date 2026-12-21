import { MigrationInterface, QueryRunner } from 'typeorm';

export class ReserveDeviceEmployeeNumbers1798960000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE device_employee_number_sequences (
        company_id integer PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
        last_number integer NOT NULL CHECK (last_number BETWEEN 1 AND 99999999)
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE device_employee_number_sequences');
  }
}
