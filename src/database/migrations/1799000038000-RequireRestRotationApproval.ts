import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const approvalPermission = 'rest_day_rotations:approve';

export class RequireRestRotationApproval1799000038000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE workforce_rest_rotation_proposals (
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        scope_type varchar(16) NOT NULL CHECK (scope_type IN ('COMPANY','BRANCH','DEPARTMENT','GROUP')),
        scope_id integer,
        month date NOT NULL CHECK (extract(day from month)=1),
        payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'),
        status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','PUBLISHED')),
        submitted_by integer NOT NULL,
        submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        reviewed_by integer,
        reviewed_at timestamptz,
        decision_note text,
        published_rotation_id integer REFERENCES attendance_saturday_rotations(id) ON DELETE RESTRICT,
        CHECK ((scope_type='COMPANY') = (scope_id IS NULL)),
        CHECK (reviewed_by IS NULL OR reviewed_by<>submitted_by),
        CHECK ((status='PENDING') = (reviewed_by IS NULL)),
        CHECK ((status='PUBLISHED') = (published_rotation_id IS NOT NULL))
      );
      CREATE UNIQUE INDEX workforce_rest_rotation_open_proposal
        ON workforce_rest_rotation_proposals (company_id,scope_type,COALESCE(scope_id,0),month)
        WHERE status IN ('PENDING','APPROVED');
      CREATE INDEX workforce_rest_rotation_decision_queue
        ON workforce_rest_rotation_proposals (company_id,status,submitted_at);
    `);
    await ensurePermissions(queryRunner, [
      {
        name: approvalPermission,
        displayName: 'Approve rest-day rotation proposals',
        description:
          'Review and approve or reject rest-day rotation proposals submitted by another user',
      },
    ]);
    await grantPermissionsToSystemRoles(queryRunner, {
      COMPANY_ADMIN: [approvalPermission],
      HR_ADMIN: [approvalPermission],
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(queryRunner, [approvalPermission]);
    await queryRunner.query('DROP TABLE workforce_rest_rotation_proposals');
  }
}
