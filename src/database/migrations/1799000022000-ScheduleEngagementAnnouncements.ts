import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ScheduleEngagementAnnouncements1799000022000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`ALTER TABLE engagement_cases ADD COLUMN announce_on date, ADD COLUMN announcement_requested_by integer;
      ALTER TABLE engagement_cases ADD CONSTRAINT ck_engagement_announcement_schedule CHECK (
        (announce_on IS NULL AND announcement_requested_by IS NULL) OR
        (announce_on IS NOT NULL AND announcement_requested_by IS NOT NULL AND status = 'APPROVED'
          AND kind IN ('RECOGNITION','AWARD') AND visibility <> 'PRIVATE' AND public_message IS NOT NULL));
      CREATE INDEX ix_engagement_announcements_due ON engagement_cases(announce_on, id) WHERE announce_on IS NOT NULL;`);
  }

  async down(queryRunner: QueryRunner) {
    const [{ present }] = (await queryRunner.query(
      'SELECT EXISTS (SELECT 1 FROM engagement_cases WHERE announce_on IS NOT NULL) AS present',
    )) as { present: boolean }[];
    if (present)
      throw new Error(
        'Preserve scheduled engagement announcements before reverting the schema.',
      );
    await queryRunner.query(`DROP INDEX ix_engagement_announcements_due;
      ALTER TABLE engagement_cases DROP CONSTRAINT ck_engagement_announcement_schedule,
        DROP COLUMN announce_on, DROP COLUMN announcement_requested_by;`);
  }
}
