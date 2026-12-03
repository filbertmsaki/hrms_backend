import { MigrationInterface, QueryRunner } from 'typeorm';

export class BusinessTripSelfService1798300000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "permission_role" ("rolesId", "permissionsId")
      SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
      WHERE r.company_id IS NOT NULL AND r.is_system_generated = true
        AND ((r.name IN ('EMPLOYEE', 'MANAGER') AND p.name IN
          ('attendance_business_trips:read', 'attendance_business_trips:create', 'attendance_business_trips:update'))
          OR (r.name = 'MANAGER' AND p.name = 'attendance_business_trips:approve'))
      ON CONFLICT DO NOTHING
    `);
  }

  // Existing grants may predate this migration, so they cannot safely be removed.
  async down(): Promise<void> {}
}
