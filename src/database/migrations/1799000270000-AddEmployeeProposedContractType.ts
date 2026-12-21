import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEmployeeProposedContractType1799000270000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE employees ADD COLUMN proposed_contract_type varchar(30)
        CONSTRAINT "CHK_employee_proposed_contract_type"
        CHECK (proposed_contract_type IN ('PERMANENT', 'FIXED_TERM', 'SPECIFIC_TASK'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM employees WHERE proposed_contract_type IS NOT NULL) THEN
          RAISE EXCEPTION 'Export recorded employee contract types before rolling back';
        END IF;
      END $$;
      ALTER TABLE employees DROP COLUMN proposed_contract_type
    `);
  }
}
