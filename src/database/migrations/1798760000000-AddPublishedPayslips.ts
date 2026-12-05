import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPublishedPayslips1798760000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "published_payslips" (
        "id" SERIAL CONSTRAINT "PK_published_payslip" PRIMARY KEY,
        "company_id" integer NOT NULL,
        "employee_id" integer NOT NULL,
        "reference" varchar(80) NOT NULL,
        "period" varchar(7) NOT NULL,
        "currency" varchar(3) NOT NULL,
        "basic_salary" numeric(18,2) NOT NULL,
        "gross_salary" numeric(18,2) NOT NULL,
        "net_salary" numeric(18,2) NOT NULL,
        "total_deductions" numeric(18,2) NOT NULL,
        "employer_contributions" numeric(18,2) NOT NULL,
        "lines" jsonb NOT NULL,
        "approval_reference" varchar(200) NOT NULL,
        "payment_status" varchar(10) NOT NULL,
        "payment_date" date,
        "payment_reference" varchar(200),
        "published_by_company_user_id" integer,
        "published_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_published_payslip_employee_period" UNIQUE ("company_id", "employee_id", "period"),
        CONSTRAINT "CHK_published_payslip_period" CHECK ("period" ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$'),
        CONSTRAINT "CHK_published_payslip_totals" CHECK (
          "basic_salary" >= 0 AND "net_salary" >= 0 AND "total_deductions" >= 0
          AND "employer_contributions" >= 0 AND "gross_salary" = "net_salary" + "total_deductions"
        ),
        CONSTRAINT "CHK_published_payslip_payment" CHECK (
          "payment_status" IN ('PAID', 'PENDING', 'FAILED')
          AND (("payment_status" = 'PAID') = ("payment_date" IS NOT NULL))
        ),
        CONSTRAINT "FK_published_payslip_company" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_published_payslip_employee" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_published_payslip_publisher" FOREIGN KEY ("published_by_company_user_id") REFERENCES "company_users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      'CREATE INDEX "IDX_published_payslip_employee" ON "published_payslips" ("employee_id")',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'LOCK TABLE "published_payslips" IN ACCESS EXCLUSIVE MODE',
    );
    const [row] = (await queryRunner.query(
      'SELECT EXISTS (SELECT 1 FROM "published_payslips") AS "exists"',
    )) as Array<{ exists: boolean }>;
    if (row?.exists) {
      throw new Error('Cannot remove storage containing published payslips.');
    }
    await queryRunner.query('DROP TABLE "published_payslips"');
  }
}
