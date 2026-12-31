import { MigrationInterface, QueryRunner } from 'typeorm';

export class CompanyMembershipPermissionDenies1799000320000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE company_user_permission_denies (
        id serial PRIMARY KEY,
        company_user_id integer NOT NULL,
        permission_id integer NOT NULL,
        reason text NOT NULL CHECK (length(btrim(reason)) > 0),
        denied_by integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz,
        CONSTRAINT "UQ_member_permission_deny" UNIQUE (company_user_id, permission_id),
        CONSTRAINT "FK_permission_deny_member" FOREIGN KEY (company_user_id) REFERENCES company_users(id) ON DELETE CASCADE,
        CONSTRAINT "FK_permission_deny_permission" FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE RESTRICT
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'LOCK TABLE company_user_permission_denies IN ACCESS EXCLUSIVE MODE',
    );
    const [state] = (await queryRunner.query(`
      SELECT EXISTS (SELECT 1 FROM company_user_permission_denies
        WHERE expires_at IS NULL OR expires_at > now()) AS active
    `)) as Array<{ active: boolean }>;
    if (state.active)
      throw new Error(
        'Cannot roll back while membership permission blocks are active',
      );
    await queryRunner.query('DROP TABLE company_user_permission_denies');
  }
}
