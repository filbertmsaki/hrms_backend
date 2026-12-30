import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAssetCategoriesAndBatches1799000430000 implements MigrationInterface {
  name = 'AddAssetCategoriesAndBatches1799000430000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "asset_categories" (
      "id" SERIAL PRIMARY KEY,
      "company_id" integer NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
      "name" varchar(120) NOT NULL,
      "description" varchar(500),
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now(),
      CONSTRAINT "UQ_asset_category_company_id" UNIQUE ("company_id", "id"),
      CONSTRAINT "UQ_asset_category_company_name" UNIQUE ("company_id", "name")
    )`);
    await queryRunner.query(`CREATE TABLE "asset_batches" (
      "id" SERIAL PRIMARY KEY,
      "company_id" integer NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
      "batch_number" varchar(80) NOT NULL,
      "description" varchar(500),
      "created_at" timestamp NOT NULL DEFAULT now(),
      "updated_at" timestamp NOT NULL DEFAULT now(),
      CONSTRAINT "UQ_asset_batch_company_id" UNIQUE ("company_id", "id"),
      CONSTRAINT "UQ_asset_batch_company_number" UNIQUE ("company_id", "batch_number")
    )`);
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" ADD "category_id" integer',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" ADD "batch_id" integer',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" ADD "purchase_date" date',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" ADD "purchase_cost" numeric(14,2)',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" ADD "warranty_expiry" date',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" ADD CONSTRAINT "CHK_asset_inventory_purchase_cost" CHECK ("purchase_cost" IS NULL OR "purchase_cost" >= 0)',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" ADD CONSTRAINT "FK_asset_inventory_category_company" FOREIGN KEY ("company_id", "category_id") REFERENCES "asset_categories"("company_id", "id") ON DELETE RESTRICT',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" ADD CONSTRAINT "FK_asset_inventory_batch_company" FOREIGN KEY ("company_id", "batch_id") REFERENCES "asset_batches"("company_id", "id") ON DELETE RESTRICT',
    );
    await queryRunner.query(
      'CREATE INDEX "IDX_asset_inventory_category" ON "asset_inventory" ("company_id", "category_id")',
    );
    await queryRunner.query(
      'CREATE INDEX "IDX_asset_inventory_batch" ON "asset_inventory" ("company_id", "batch_id")',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX "IDX_asset_inventory_batch"');
    await queryRunner.query('DROP INDEX "IDX_asset_inventory_category"');
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" DROP CONSTRAINT "FK_asset_inventory_batch_company"',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" DROP CONSTRAINT "FK_asset_inventory_category_company"',
    );
    await queryRunner.query(
      'ALTER TABLE "asset_inventory" DROP CONSTRAINT "CHK_asset_inventory_purchase_cost"',
    );
    for (const column of [
      'warranty_expiry',
      'purchase_cost',
      'purchase_date',
      'batch_id',
      'category_id',
    ]) {
      await queryRunner.query(
        `ALTER TABLE "asset_inventory" DROP COLUMN "${column}"`,
      );
    }
    await queryRunner.query('DROP TABLE "asset_batches"');
    await queryRunner.query('DROP TABLE "asset_categories"');
  }
}
