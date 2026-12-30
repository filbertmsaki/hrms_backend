import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAssetInventory1799000420000 implements MigrationInterface {
  name = 'AddAssetInventory1799000420000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "asset_inventory" (
        "id" SERIAL PRIMARY KEY,
        "company_id" integer NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
        "asset_type" varchar(40) NOT NULL,
        "name" varchar(180) NOT NULL,
        "tag" varchar(120) NOT NULL,
        "description" varchar(500),
        "condition" varchar(50),
        "status" varchar(20) NOT NULL DEFAULT 'AVAILABLE',
        "created_at" timestamp NOT NULL DEFAULT now(),
        "updated_at" timestamp NOT NULL DEFAULT now(),
        CONSTRAINT "CHK_asset_inventory_status" CHECK ("status" IN ('AVAILABLE', 'ISSUED', 'MISSING', 'RETIRED'))
      )
    `);
    await queryRunner.query(
      'CREATE UNIQUE INDEX "UQ_asset_inventory_company_tag" ON "asset_inventory" ("company_id", "tag")',
    );
    await queryRunner.query(
      'CREATE INDEX "IDX_asset_inventory_company_status" ON "asset_inventory" ("company_id", "status")',
    );
    await queryRunner.query(
      'ALTER TABLE "employee_assets" ADD "inventory_asset_id" integer REFERENCES "asset_inventory"("id") ON DELETE RESTRICT',
    );
    await queryRunner.query(
      'CREATE INDEX "IDX_employee_asset_inventory" ON "employee_assets" ("inventory_asset_id")',
    );
    await queryRunner.query(
      'CREATE UNIQUE INDEX "UQ_employee_asset_inventory_active" ON "employee_assets" ("inventory_asset_id") WHERE "inventory_asset_id" IS NOT NULL AND "status" = \'ACTIVE\'',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX "UQ_employee_asset_inventory_active"');
    await queryRunner.query('DROP INDEX "IDX_employee_asset_inventory"');
    await queryRunner.query(
      'ALTER TABLE "employee_assets" DROP COLUMN "inventory_asset_id"',
    );
    await queryRunner.query('DROP TABLE "asset_inventory"');
  }
}
