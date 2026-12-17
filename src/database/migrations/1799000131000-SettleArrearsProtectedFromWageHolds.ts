import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SettleArrearsProtectedFromWageHolds1799000131000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await this.replaceView(runner, true);
  }

  async down(runner: QueryRunner) {
    await this.replaceView(runner, false);
  }

  private async replaceView(runner: QueryRunner, useHoldAllocation: boolean) {
    const standardPaid =
      "slip.payment_status='PAID' OR (slip.net_salary=0 AND slip.wage_adjustment IS NULL)";
    const paid = useHoldAllocation
      ? `CASE WHEN (slip.wage_adjustment #>> '{hold,protectedArrears}')::numeric > 0 THEN
          COALESCE((SELECT SUM(payment.amount) FROM payroll_verified_wage_payments payment
            WHERE (payment.company_id,payment.run_id,payment.target,payment.currency)=
              (slip.company_id,run.id,'salary:'||arrears.employee_id,slip.currency)
              AND NOT payment.from_release),0) >= slip.net_salary - (slip.wage_adjustment #>> '{hold,amount}')::numeric
          ELSE ${standardPaid} END`
      : standardPaid;
    const statement = useHoldAllocation
      ? `(payslip.payroll_run_id=run.id OR (payslip.payroll_run_id IS NULL
          AND payslip.reference='RUN-' || run.id || '-' || arrears.employee_id))`
      : `payslip.reference='RUN-' || run.id || '-' || arrears.employee_id`;
    await runner.query(`
      CREATE OR REPLACE VIEW payroll_run_arrears_allocation_status AS
      SELECT allocation.company_id,allocation.arrears_id,allocation.run_id,run.period_id,allocation.amount,
        COALESCE(${paid},false) AS paid
      FROM payroll_arrears_allocations allocation
      JOIN payroll_arrears arrears ON (arrears.company_id,arrears.id)=(allocation.company_id,allocation.arrears_id)
      JOIN payroll_runs run ON (run.company_id,run.id)=(allocation.company_id,allocation.run_id)
      LEFT JOIN LATERAL (
        SELECT payslip.* FROM published_payslips payslip WHERE payslip.company_id=allocation.company_id
          AND payslip.employee_id=arrears.employee_id AND ${statement} ORDER BY payslip.id DESC LIMIT 1
      ) slip ON true
    `);
  }
}
