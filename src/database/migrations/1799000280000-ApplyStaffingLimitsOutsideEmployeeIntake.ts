import { MigrationInterface, QueryRunner } from 'typeorm';

export class ApplyStaffingLimitsOutsideEmployeeIntake1799000280000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(
      'DROP TRIGGER invitation_staffing_capacity ON employee_invitations',
    );
    await db.query('DROP TRIGGER employee_staffing_capacity ON employees');
    await db.query(`
      CREATE TRIGGER employee_staffing_capacity
      BEFORE UPDATE OF company_id, primary_department_id, primary_position_id, employment_status
      ON employees FOR EACH ROW
      WHEN (current_setting('hrms.staffing_intake', true) IS DISTINCT FROM 'true')
      EXECUTE FUNCTION hrms_check_staffing_capacity()
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TRIGGER employee_staffing_capacity ON employees');
    await db.query(`
      CREATE TRIGGER employee_staffing_capacity
      BEFORE INSERT OR UPDATE OF company_id, primary_department_id, primary_position_id, employment_status
      ON employees FOR EACH ROW EXECUTE FUNCTION hrms_check_staffing_capacity()
    `);
    await db.query(`
      CREATE TRIGGER invitation_staffing_capacity
      BEFORE INSERT OR UPDATE OF company_id, primary_department_id, primary_position_id, status, expires_at
      ON employee_invitations FOR EACH ROW EXECUTE FUNCTION hrms_check_staffing_capacity()
    `);
  }
}
