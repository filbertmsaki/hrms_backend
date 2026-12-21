import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEmployeeMovementDocumentTypes1798870000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."documents_entity_type_enum" ADD VALUE IF NOT EXISTS 'EMPLOYEE_MOVEMENT'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."documents_module_enum" ADD VALUE IF NOT EXISTS 'EMPLOYEE_MOVEMENT'`,
    );
  }

  async down(): Promise<void> {
    // Retain the enum values on rollback because documents may reference them.
  }
}
