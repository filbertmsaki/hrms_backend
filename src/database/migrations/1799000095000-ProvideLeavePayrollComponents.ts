import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProvideLeavePayrollComponents1799000095000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      WITH components AS (
        INSERT INTO salary_components (company_id,code,name,category,calculation_method,frequency,
          include_in_gross,include_in_paye,include_in_pension,include_in_sdl,include_in_wcf,version)
        SELECT settings.company_id,seed.code,seed.name,seed.category,seed.method,seed.frequency,
          seed.earning,seed.earning,seed.earning,seed.earning,seed.earning,1
        FROM payroll_settings settings CROSS JOIN (VALUES
          ('UNPAID_LEAVE','Unpaid time adjustment','DEDUCTION','POLICY_BASED','MONTHLY',false),
          ('LEAVE_ENCASHMENT','Leave encashment','EARNING','VARIABLE','ONE_OFF',true)
        ) seed(code,name,category,method,frequency,earning)
        ON CONFLICT (company_id,code) DO NOTHING RETURNING company_id,id,code
      )
      INSERT INTO payroll_accounting_mappings (company_id,component_id,debit_account_id,credit_account_id,version)
      SELECT c.company_id,c.id,debit.id,credit.id,1 FROM components c
      JOIN payroll_gl_accounts debit ON debit.company_id=c.company_id AND debit.code=
        CASE WHEN c.code='UNPAID_LEAVE' THEN 'SALARY_PAYABLE' ELSE 'ALLOWANCE_EXPENSE' END
      JOIN payroll_gl_accounts credit ON credit.company_id=c.company_id AND credit.code=
        CASE WHEN c.code='UNPAID_LEAVE' THEN 'SALARY_EXPENSE' ELSE 'SALARY_PAYABLE' END
      ON CONFLICT DO NOTHING;
    `);
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Leave payroll components may be in use. Preserve the accounting records in a forward migration.',
      ),
    );
  }
}
