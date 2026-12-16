import { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkEncashmentToInternalPayroll1799000093000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE leave_encashment_requests ADD COLUMN internal_payroll_period_id int REFERENCES payroll_periods(id);
      CREATE INDEX leave_encashment_internal_payroll_idx
        ON leave_encashment_requests (company_id, internal_payroll_period_id, employee_id)
        WHERE internal_payroll_period_id IS NOT NULL;
      ALTER TABLE payroll_overtime_requests ADD COLUMN pay_kind varchar(16) NOT NULL DEFAULT 'ORDINARY'
        CHECK (pay_kind IN ('ORDINARY', 'CALL_OUT'));
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const [usage] = (await queryRunner.query(`SELECT EXISTS (
      SELECT 1 FROM leave_encashment_requests WHERE internal_payroll_period_id IS NOT NULL
      UNION ALL SELECT 1 FROM payroll_overtime_requests WHERE pay_kind='CALL_OUT'
    ) AS used`)) as { used: boolean }[];
    if (usage.used)
      throw new Error(
        'Internal encashments and approved call-out details must be retained.',
      );
    await queryRunner.query(
      'ALTER TABLE payroll_overtime_requests DROP COLUMN pay_kind',
    );
    await queryRunner.query(
      'ALTER TABLE leave_encashment_requests DROP COLUMN internal_payroll_period_id',
    );
  }
}
