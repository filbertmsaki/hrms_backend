import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';
import {
  FAMILY_CONTACT_PERMISSION_DEFINITIONS,
  FAMILY_CONTACT_ROLE_GRANTS,
} from '../../modules/hr/employees/family-contact-permissions';

export class AddEmployeeFamilyContacts1798790000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE employee_relatives
      ADD COLUMN is_relative boolean NOT NULL DEFAULT true,
      ADD COLUMN is_next_of_kin boolean NOT NULL DEFAULT false,
      ADD COLUMN is_primary_next_of_kin boolean NOT NULL DEFAULT false,
      ADD COLUMN emergency_priority integer,
      ADD COLUMN archived_at timestamp,
      ADD COLUMN review_required boolean NOT NULL DEFAULT false,
      ADD COLUMN record_version integer NOT NULL DEFAULT 1,
      ADD COLUMN alternative_phone varchar(30),
      ADD COLUMN gender varchar(40),
      ADD COLUMN date_of_birth date,
      ADD COLUMN national_id_ciphertext text,
      ADD COLUMN supporting_document_id integer,
      ADD COLUMN notes text,
      ADD CONSTRAINT "FK_employee_relative_support_document" FOREIGN KEY (supporting_document_id) REFERENCES employee_documents(id) ON DELETE SET NULL`);

    await runner.query(`UPDATE employee_relatives SET archived_at = updated_at
      WHERE left(relationship, length('[ARCHIVED_RELATIVE]')) = '[ARCHIVED_RELATIVE]'`);
    await runner.query(`UPDATE employee_relatives
      SET is_relative = lower(btrim(relationship)) IN (
        'spouse', 'husband', 'wife', 'parent', 'father', 'mother', 'child', 'son', 'daughter',
        'sibling', 'brother', 'sister', 'grandparent', 'grandfather', 'grandmother', 'grandchild',
        'uncle', 'aunt', 'cousin', 'nephew', 'niece', 'relative', 'father-in-law', 'mother-in-law'
      )
      WHERE archived_at IS NULL`);
    await runner.query(`UPDATE employee_relatives
      SET review_required = (NOT is_relative AND lower(btrim(relationship)) NOT IN
        ('friend', 'colleague', 'coworker', 'emergency contact', 'emergency_contact'))
        OR (NOT is_relative AND NOT is_emergency_contact)
        OR (is_emergency_contact AND NOT coalesce(btrim(phone) ~ '^[+](255|256)[0-9]{9}$', false))
        OR NULLIF(btrim(full_name), '') IS NULL
      WHERE archived_at IS NULL`);
    await runner.query(`WITH ranked AS (
      SELECT id, row_number() OVER (PARTITION BY employee_id ORDER BY is_primary DESC, id)::int AS priority,
        count(*) FILTER (WHERE is_primary) OVER (PARTITION BY employee_id) AS primaries
      FROM employee_relatives WHERE archived_at IS NULL AND is_emergency_contact
    ) UPDATE employee_relatives contact SET emergency_priority = ranked.priority,
      review_required = contact.review_required OR ranked.primaries > 1
      FROM ranked WHERE contact.id = ranked.id`);
    await runner.query(`WITH duplicates AS (
      SELECT employee_id, lower(regexp_replace(btrim(full_name), '\\s+', ' ', 'g')) AS name
      FROM employee_relatives WHERE archived_at IS NULL GROUP BY 1, 2 HAVING count(*) > 1
    ) UPDATE employee_relatives contact SET review_required = true FROM duplicates
      WHERE contact.archived_at IS NULL AND contact.employee_id = duplicates.employee_id
        AND lower(regexp_replace(btrim(contact.full_name), '\\s+', ' ', 'g')) = duplicates.name`);
    await runner.query(`ALTER TABLE employee_relatives
      ADD CONSTRAINT "CHK_employee_relative_primary_kin" CHECK (NOT is_primary_next_of_kin OR is_next_of_kin),
      ADD CONSTRAINT "CHK_employee_relative_priority" CHECK
        (emergency_priority IS NULL OR (is_emergency_contact AND emergency_priority > 0))`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_employee_relative_primary_kin"
      ON employee_relatives (employee_id) WHERE archived_at IS NULL AND is_primary_next_of_kin`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_employee_relative_emergency_priority"
      ON employee_relatives (employee_id, emergency_priority)
      WHERE archived_at IS NULL AND emergency_priority IS NOT NULL`);
    await runner.query(`CREATE OR REPLACE FUNCTION eprc_block_delete() RETURNS trigger AS $$
      BEGIN
        IF pg_trigger_depth() > 1 AND NOT EXISTS (SELECT 1 FROM employees WHERE id = OLD.employee_id) THEN
          RETURN OLD;
        END IF;
        RAISE EXCEPTION 'employee_profile_record_changes is append-only';
      END;
      $$ LANGUAGE plpgsql`);
    await ensurePermissions(runner, FAMILY_CONTACT_PERMISSION_DEFINITIONS);
    await grantPermissionsToSystemRoles(runner, FAMILY_CONTACT_ROLE_GRANTS);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [result] = (await runner.query(`SELECT EXISTS (
      SELECT 1 FROM employee_relatives WHERE record_version > 1 OR is_next_of_kin OR alternative_phone IS NOT NULL
        OR gender IS NOT NULL OR date_of_birth IS NOT NULL OR national_id_ciphertext IS NOT NULL
        OR supporting_document_id IS NOT NULL OR notes IS NOT NULL
        OR (archived_at IS NOT NULL AND left(relationship, length('[ARCHIVED_RELATIVE]')) <> '[ARCHIVED_RELATIVE]')
    ) AS has_contact_data, EXISTS (
      SELECT 1 FROM companies WHERE metadata::jsonb ? 'family_contacts'
    ) AS has_contact_policy`)) as Array<{
      has_contact_data: boolean;
      has_contact_policy: boolean;
    }>;
    if (!result || result.has_contact_data || result.has_contact_policy) {
      throw new Error(
        'Retain the family contact columns when rolling back an application with saved contact data or policy.',
      );
    }
    await revokePermissionsFromSystemRoles(runner, FAMILY_CONTACT_ROLE_GRANTS);
    await runner.query(`CREATE OR REPLACE FUNCTION eprc_block_delete() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'employee_profile_record_changes is append-only'; END;
      $$ LANGUAGE plpgsql`);
    await runner.query('DROP INDEX "UQ_employee_relative_emergency_priority"');
    await runner.query('DROP INDEX "UQ_employee_relative_primary_kin"');
    await runner.query(`ALTER TABLE employee_relatives
      DROP CONSTRAINT "CHK_employee_relative_primary_kin", DROP CONSTRAINT "CHK_employee_relative_priority",
      DROP COLUMN is_relative, DROP COLUMN is_next_of_kin, DROP COLUMN is_primary_next_of_kin,
      DROP COLUMN emergency_priority, DROP COLUMN archived_at, DROP COLUMN review_required, DROP COLUMN record_version,
      DROP COLUMN alternative_phone, DROP COLUMN gender, DROP COLUMN date_of_birth,
      DROP COLUMN national_id_ciphertext, DROP COLUMN supporting_document_id, DROP COLUMN notes`);
  }
}
