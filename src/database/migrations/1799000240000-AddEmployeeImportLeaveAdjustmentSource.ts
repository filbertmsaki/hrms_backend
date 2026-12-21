import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Annual leave opening balances set by the employee import are recorded as
 * leave balance adjustments with their own source.
 */
export class AddEmployeeImportLeaveAdjustmentSource1799000240000 implements MigrationInterface {
  name = 'AddEmployeeImportLeaveAdjustmentSource1799000240000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."leave_balance_adjustments_source_enum" ADD VALUE IF NOT EXISTS 'EMPLOYEE_IMPORT'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Postgres cannot drop a single enum value. Employee-import adjustments
    // are relabelled so the column still validates against the old enum.
    await queryRunner.query(
      `UPDATE "leave_balance_adjustments" SET "source" = 'MANUAL' WHERE "source"::text = 'EMPLOYEE_IMPORT'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."leave_balance_adjustments_source_enum" RENAME TO "leave_balance_adjustments_source_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."leave_balance_adjustments_source_enum" AS ENUM('MANUAL', 'BULK_IMPORT')`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_balance_adjustments" ALTER COLUMN "source" DROP DEFAULT`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_balance_adjustments" ALTER COLUMN "source" TYPE "public"."leave_balance_adjustments_source_enum" USING "source"::text::"public"."leave_balance_adjustments_source_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "leave_balance_adjustments" ALTER COLUMN "source" SET DEFAULT 'MANUAL'`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."leave_balance_adjustments_source_enum_old"`,
    );
  }
}
