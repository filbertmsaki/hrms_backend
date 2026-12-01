import { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkDailyActivitiesToKpiAssignments1798000600000 implements MigrationInterface {
  name = 'LinkDailyActivitiesToKpiAssignments1798000600000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(
      `ALTER TABLE "daily_activity_entries" ADD COLUMN "kpi_assignment_id" integer`,
    );
    await db.query(
      `CREATE INDEX "IDX_daily_activity_entry_kpi_assignment" ON "daily_activity_entries" ("company_id", "kpi_assignment_id") WHERE "kpi_assignment_id" IS NOT NULL`,
    );
    await db.query(
      `ALTER TABLE "daily_activity_entries" ADD CONSTRAINT "FK_daily_activity_entry_kpi_assignment" FOREIGN KEY ("kpi_assignment_id") REFERENCES "phase1a_kpi_assignments"("id") ON DELETE SET NULL`,
    );
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(
      `ALTER TABLE "daily_activity_entries" DROP CONSTRAINT "FK_daily_activity_entry_kpi_assignment"`,
    );
    await db.query(`DROP INDEX "IDX_daily_activity_entry_kpi_assignment"`);
    await db.query(
      `ALTER TABLE "daily_activity_entries" DROP COLUMN "kpi_assignment_id"`,
    );
  }
}
