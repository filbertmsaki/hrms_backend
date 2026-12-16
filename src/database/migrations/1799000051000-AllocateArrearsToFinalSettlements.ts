import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AllocateArrearsToFinalSettlements1799000051000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      CREATE TABLE payroll_exit_arrears_allocations (
        company_id integer NOT NULL,
        arrears_id integer NOT NULL,
        settlement_id integer NOT NULL,
        policy_id integer NOT NULL,
        amount numeric(18,2) NOT NULL CHECK (amount > 0),
        PRIMARY KEY (company_id,arrears_id,settlement_id),
        FOREIGN KEY (company_id,arrears_id) REFERENCES payroll_arrears(company_id,id),
        FOREIGN KEY (company_id,settlement_id) REFERENCES payroll_exit_settlements(company_id,id),
        FOREIGN KEY (company_id,policy_id) REFERENCES payroll_arrears_policies(company_id,id)
      );
      CREATE TRIGGER payroll_exit_arrears_allocation_immutable
        BEFORE UPDATE OR DELETE ON payroll_exit_arrears_allocations
        FOR EACH ROW EXECUTE FUNCTION immutable_payroll_adjustment_entry();

      ALTER VIEW payroll_arrears_allocation_status RENAME TO payroll_run_arrears_allocation_status;
      CREATE VIEW payroll_arrears_allocation_status AS
      SELECT t.company_id, t.arrears_id, t.run_id, t.period_id, t.amount,
             (t.paid OR EXISTS (
               SELECT 1 FROM payroll_exit_settlements s WHERE s.company_id = t.company_id
                 AND s.employee_id = arrears.employee_id AND s.status = 'PAID'
                 AND s.inputs #>> '{decision,prior_payroll,run_id}' = t.run_id::text
                 AND COALESCE((s.inputs #>> '{decision,prior_payroll,transferred}')::numeric,0) > 0
             )) AS paid,
             NULL::integer AS settlement_id, NULL::varchar AS settlement_reference
      FROM payroll_run_arrears_allocation_status t
      JOIN payroll_arrears arrears ON (arrears.company_id,arrears.id) = (t.company_id,t.arrears_id)
      UNION ALL
      SELECT a.company_id, a.arrears_id, NULL::integer, s.period_id, a.amount, s.status = 'PAID', s.id, s.reference
      FROM payroll_exit_arrears_allocations a
      JOIN payroll_exit_settlements s ON (s.company_id,s.id) = (a.company_id,a.settlement_id)
      WHERE s.status IN ('APPROVED','IN_PAYMENT','PAID');
    `);
  }

  async down(queryRunner: QueryRunner) {
    const [{ present }] = await queryRunner.manager.query<
      { present: boolean }[]
    >(`
      SELECT EXISTS (SELECT 1 FROM payroll_exit_arrears_allocations) AS present
    `);
    if (present)
      throw new Error(
        'Preserve final settlement arrears history before reverting.',
      );
    await queryRunner.query(`
      DROP VIEW payroll_arrears_allocation_status;
      ALTER VIEW payroll_run_arrears_allocation_status RENAME TO payroll_arrears_allocation_status;
      DROP TABLE payroll_exit_arrears_allocations;
    `);
  }
}
