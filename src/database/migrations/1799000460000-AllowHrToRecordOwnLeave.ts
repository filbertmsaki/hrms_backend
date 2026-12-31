import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const PERMISSION = {
  name: 'leave_requests:hr_record_settings',
  displayName: 'Manage HR leave recording settings',
  description:
    'Decide whether HR may record their own leave without approval, and be notified each time they do.',
};

// Not granted to HR roles: HR must not switch on their own exception.
const GRANTS: Record<string, string[]> = {
  COMPANY_ADMIN: [PERMISSION.name],
};

/** Off for every company until a company administrator turns it on. */
export class AllowHrToRecordOwnLeave1799000460000 implements MigrationInterface {
  name = 'AllowHrToRecordOwnLeave1799000460000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE leave_hr_recording_settings (
        company_id integer NOT NULL,
        allow_own_leave boolean NOT NULL DEFAULT false,
        updated_by_company_user_id integer,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_leave_hr_recording_settings" PRIMARY KEY (company_id),
        CONSTRAINT "FK_72da574ed5d726114be4d5bd31c" FOREIGN KEY (company_id)
          REFERENCES companies(id) ON DELETE CASCADE
      )
    `);
    await ensurePermissions(queryRunner, [PERMISSION]);
    await grantPermissionsToSystemRoles(queryRunner, GRANTS);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(queryRunner, GRANTS);
    await removePermissions(queryRunner, [PERMISSION.name]);
    await queryRunner.query(`DROP TABLE leave_hr_recording_settings`);
  }
}
