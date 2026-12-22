import { MigrationInterface, QueryRunner } from 'typeorm';

export class DirectReportsDataScope1799000330000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE company_user_permissions
      DROP CONSTRAINT "CHK_direct_permission_scope",
      ADD CONSTRAINT "CHK_direct_permission_scope"
        CHECK (scope_type IN ('self', 'direct_reports', 'team', 'department', 'branch', 'company'))`);
    await queryRunner.query(`CREATE INDEX "IDX_security_event_membership_history"
      ON security_events (company_id, target_company_user_id, occurred_at, id)`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'LOCK TABLE company_user_permissions, company_user_roles, roles IN ACCESS EXCLUSIVE MODE',
    );
    const [state] = (await queryRunner.query(`SELECT EXISTS (
      SELECT 1 FROM company_user_roles WHERE scope_type = 'direct_reports'
      UNION ALL SELECT 1 FROM company_user_permissions WHERE scope_type = 'direct_reports'
      UNION ALL SELECT 1 FROM roles WHERE default_scope_type = 'direct_reports'
    ) AS assigned`)) as Array<{ assigned: boolean }>;
    if (state.assigned)
      throw new Error('Cannot roll back while Direct reports is assigned');
    await queryRunner.query(
      'DROP INDEX "IDX_security_event_membership_history"',
    );
    await queryRunner.query(`ALTER TABLE company_user_permissions
      DROP CONSTRAINT "CHK_direct_permission_scope",
      ADD CONSTRAINT "CHK_direct_permission_scope"
        CHECK (scope_type IN ('self', 'team', 'department', 'branch', 'company'))`);
  }
}
