import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProvideAttendanceDeductionRefund1799000098000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      WITH components AS (
        INSERT INTO salary_components (company_id,code,name,category,calculation_method,frequency,report_group,
          include_in_gross,statutory_treatment_note,version)
        SELECT company_id,'ATTENDANCE_REFUND','Attendance deduction refund','EARNING','CALCULATED','ONE_OFF','ARREARS',
          true,'Restores a payroll deduction previously taken after statutory calculation.',1 FROM payroll_settings
        ON CONFLICT (company_id,code) DO NOTHING RETURNING company_id,id
      )
      INSERT INTO payroll_accounting_mappings (company_id,component_id,debit_account_id,credit_account_id,version)
      SELECT component.company_id,component.id,debit.id,credit.id,1 FROM components component
      JOIN payroll_gl_accounts debit ON debit.company_id=component.company_id AND debit.code='SALARY_EXPENSE'
      JOIN payroll_gl_accounts credit ON credit.company_id=component.company_id AND credit.code='SALARY_PAYABLE'
      ON CONFLICT DO NOTHING;
    `);
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Attendance deduction refund components may be in use. Preserve their accounting records in a forward migration.',
      ),
    );
  }
}
