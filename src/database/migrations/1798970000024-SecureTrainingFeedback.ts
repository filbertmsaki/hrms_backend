import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const permission = 'training:read-feedback';
const grants = { COMPANY_ADMIN: [permission], HR_MANAGER: [permission] };

export class SecureTrainingFeedback1798970000024 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`ALTER TABLE training_participants
      ADD COLUMN learner_satisfaction smallint CHECK (learner_satisfaction BETWEEN 1 AND 5),
      ADD COLUMN baseline_score numeric(5,2) CHECK (baseline_score BETWEEN 0 AND 100),
      ADD COLUMN followup_score numeric(5,2) CHECK (followup_score BETWEEN 0 AND 100),
      ADD CONSTRAINT training_effectiveness_pair CHECK ((baseline_score IS NULL) = (followup_score IS NULL))`);
    await ensurePermissions(db, [
      {
        name: permission,
        displayName: 'Read confidential training feedback',
        description:
          'View training feedback for employees within the role’s authorized scope.',
      },
    ]);
    await grantPermissionsToSystemRoles(db, grants);
  }

  async down(db: QueryRunner) {
    await revokePermissionsFromSystemRoles(db, grants);
    await removePermissions(db, [permission]);
    await db.query(`ALTER TABLE training_participants DROP CONSTRAINT training_effectiveness_pair,
      DROP COLUMN followup_score, DROP COLUMN baseline_score, DROP COLUMN learner_satisfaction`);
  }
}
