import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
} from '../migration-helpers/role-permission-grants';

/**
 * Replaces the legacy payroll engine with the company payroll configuration
 * (Payroll → Setup): settings, calendars and periods, versioned statutory
 * schemes and tax bands, salary components, grades, versioned salary
 * structures, policies, GL accounts and mappings, and approval workflows.
 *
 * Kept: employee_payroll_profiles, payroll_audit_logs and
 * payroll_overtime_requests (overtime approvals feed attendance and
 * compensatory leave). Employee salary data (compensation versions) is not
 * touched.
 *
 * Irreversible: the legacy payroll data (runs, results, payslips, inputs,
 * remittances, journals) is dropped. Back up the database first; to go back,
 * restore that backup.
 */
export const LEGACY_PAYROLL_TABLES = [
  'payroll_variance_results',
  'payroll_result_adjustments',
  'employee_payroll_line_items',
  'payslips',
  'payroll_run_approvals',
  'payroll_generation_challenges',
  'payroll_deduction_shortfalls',
  'payroll_payment_reconciliations',
  'payroll_payment_import_lines',
  'payroll_payment_imports',
  'payroll_payment_obligations',
  'payroll_statutory_remittances',
  'payroll_bank_batches',
  'payroll_journal_batches',
  'payroll_closure_archives',
  'payroll_overpayment_recovery_entries',
  'payroll_overpayment_recoveries',
  'payroll_final_settlements',
  'payroll_source_records',
  'payroll_inputs',
  'employee_payroll_results',
  'payroll_runs',
  'payroll_integration_sync_logs',
  'payroll_integration_sync_jobs',
  'payroll_integration_connections',
  'payroll_group_assignments',
  'payroll_groups',
  'payroll_periods',
  'payroll_calendars',
  'salary_structure_components',
  'salary_structures',
  'payroll_components',
  'statutory_tax_bands',
  'statutory_rule_versions',
  'statutory_schemes',
  'payroll_accounting_mappings',
  'payroll_approval_workflows',
  'payroll_attendance_deduction_policies',
  'payroll_bonus_schemes',
  'payroll_leave_rules',
  'payroll_overtime_policies',
  'payroll_security_policies',
  'payroll_setup_progress',
];

const LEGACY_ENUM_TYPES = [
  'employee_payroll_result_status_enum',
  'payroll_approval_decision_enum',
  'payroll_approval_stage_enum',
  'payroll_calculation_method_enum',
  'payroll_component_frequency_enum',
  'payroll_component_type_enum',
  'payroll_input_status_enum',
  'payroll_output_status_enum',
  'payroll_period_status_enum',
  'payroll_run_status_enum',
  'payroll_run_type_enum',
  'payroll_tax_treatment_enum',
  'statutory_scheme_type_enum',
];

const permissions = [
  {
    name: 'payroll:structure-approve',
    displayName: 'Approve salary structures',
    description:
      'Allow independently approving submitted salary structure versions',
  },
];

/** Generated from the payroll entities (TypeORM naming, so no drift). */
const CREATE_STATEMENTS: string[] = [
  `CREATE TABLE "salary_grades" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "code" character varying(20) NOT NULL, "name" character varying(150) NOT NULL, "currency" character varying(3) NOT NULL DEFAULT 'TZS', "minimum_amount" numeric(18,2) NOT NULL, "midpoint_amount" numeric(18,2) NOT NULL, "maximum_amount" numeric(18,2) NOT NULL, "sort_order" integer NOT NULL DEFAULT '100', "status" character varying(20) NOT NULL DEFAULT 'ACTIVE', "description" text, "created_by_company_user_id" integer, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_salary_grade_code" UNIQUE ("company_id", "code"), CONSTRAINT "CHK_salary_grade_band" CHECK ("minimum_amount" >= 0 AND "minimum_amount" <= "midpoint_amount" AND "midpoint_amount" <= "maximum_amount"), CONSTRAINT "PK_9c8322a087a4317a11090985bdd" PRIMARY KEY ("id"))`,
  `CREATE TABLE "salary_components" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "code" character varying(40) NOT NULL, "name" character varying(150) NOT NULL, "category" character varying(30) NOT NULL, "calculation_method" character varying(30) NOT NULL, "calculation_base" character varying(20), "default_amount" numeric(18,2), "default_percentage" numeric(9,4), "calculation_config" jsonb, "frequency" character varying(20) NOT NULL DEFAULT 'MONTHLY', "statutory_scheme_code" character varying(30), "include_in_gross" boolean NOT NULL DEFAULT false, "include_in_paye" boolean NOT NULL DEFAULT false, "include_in_pension" boolean NOT NULL DEFAULT false, "include_in_sdl" boolean NOT NULL DEFAULT false, "include_in_wcf" boolean NOT NULL DEFAULT false, "allow_employee_override" boolean NOT NULL DEFAULT false, "prorate" boolean NOT NULL DEFAULT false, "show_on_payslip" boolean NOT NULL DEFAULT true, "statutory_treatment_note" text, "is_system" boolean NOT NULL DEFAULT false, "status" character varying(20) NOT NULL DEFAULT 'ACTIVE', "display_order" integer NOT NULL DEFAULT '100', "description" text, "created_by_company_user_id" integer, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_salary_component_code" UNIQUE ("company_id", "code"), CONSTRAINT "CHK_salary_component_amount" CHECK ("default_amount" IS NULL OR "default_amount" >= 0), CONSTRAINT "CHK_salary_component_percentage" CHECK ("default_percentage" IS NULL OR "default_percentage" BETWEEN 0 AND 1000), CONSTRAINT "PK_07f83a0db55d0f294bfff38fb74" PRIMARY KEY ("id"))`,
  `CREATE TABLE "payroll_settings" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "country_code" character varying(2) NOT NULL DEFAULT 'TZ', "jurisdiction_code" character varying(40) NOT NULL DEFAULT 'TZ_MAINLAND', "currency" character varying(3) NOT NULL DEFAULT 'TZS', "payroll_frequency" character varying(20) NOT NULL DEFAULT 'MONTHLY', "financial_year_start_month" smallint NOT NULL DEFAULT '1', "payment_day" smallint NOT NULL DEFAULT '25', "cutoff_day" smallint NOT NULL DEFAULT '20', "proration_method" character varying(30) NOT NULL DEFAULT 'CALENDAR_DAYS', "decimal_precision" smallint NOT NULL DEFAULT '2', "payment_method" character varying(30) NOT NULL DEFAULT 'BANK_TRANSFER', "negative_net_salary_policy" character varying(30) NOT NULL DEFAULT 'BLOCK_PAYROLL', "payroll_approval_required" boolean NOT NULL DEFAULT true, "salary_structure_approval_required" boolean NOT NULL DEFAULT true, "automatic_employee_enrollment" boolean NOT NULL DEFAULT false, "status" character varying(20) NOT NULL DEFAULT 'DRAFT', "activated_at" TIMESTAMP WITH TIME ZONE, "activated_by_company_user_id" integer, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_payroll_settings_company" UNIQUE ("company_id"), CONSTRAINT "CHK_payroll_settings_fy_month" CHECK ("financial_year_start_month" BETWEEN 1 AND 12), CONSTRAINT "CHK_payroll_settings_precision" CHECK ("decimal_precision" BETWEEN 0 AND 4), CONSTRAINT "CHK_payroll_settings_days" CHECK ("payment_day" BETWEEN 1 AND 31 AND "cutoff_day" BETWEEN 1 AND 31), CONSTRAINT "PK_3af3a5d80e2d046e95031f39a0a" PRIMARY KEY ("id"))`,
  `CREATE TABLE "payroll_policies" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "policy_key" character varying(60) NOT NULL, "treatment" character varying(60) NOT NULL, "parameters" jsonb, "notes" text, "effective_from" date NOT NULL, "is_active" boolean NOT NULL DEFAULT true, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_payroll_policy_key" UNIQUE ("company_id", "policy_key"), CONSTRAINT "PK_7772b93d94609fbac797e252696" PRIMARY KEY ("id"))`,
  `CREATE TABLE "statutory_schemes" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "code" character varying(30) NOT NULL, "name" character varying(150) NOT NULL, "scheme_type" character varying(40) NOT NULL, "jurisdiction_code" character varying(40) NOT NULL, "employee_component_code" character varying(40), "employer_component_code" character varying(40), "is_active" boolean NOT NULL DEFAULT false, "description" text, "created_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_statutory_scheme_code" UNIQUE ("company_id", "code"), CONSTRAINT "PK_47d8ded68326dcf273b770cfa25" PRIMARY KEY ("id"))`,
  `CREATE TABLE "statutory_scheme_versions" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "scheme_id" integer NOT NULL, "version_number" integer NOT NULL, "effective_from" date NOT NULL, "effective_to" date, "status" character varying(20) NOT NULL DEFAULT 'DRAFT', "calculation_method" character varying(20) NOT NULL, "calculation_base" character varying(30) NOT NULL, "employee_rate" numeric(7,4), "employer_rate" numeric(7,4), "base_ceiling" numeric(18,2), "contribution_frequency" character varying(20) NOT NULL DEFAULT 'MONTHLY', "applicability" character varying(30) NOT NULL, "eligibility_rules" jsonb, "deduct_before_paye" boolean NOT NULL DEFAULT false, "membership_number_required" boolean NOT NULL DEFAULT false, "generates_liability" boolean NOT NULL DEFAULT true, "legal_reference" character varying(255), "change_reason" text, "requires_verification" boolean NOT NULL DEFAULT false, "created_by_company_user_id" integer, "submitted_by_company_user_id" integer, "submitted_at" TIMESTAMP WITH TIME ZONE, "approved_by_company_user_id" integer, "approved_at" TIMESTAMP WITH TIME ZONE, "rejection_reason" text, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_statutory_scheme_version_number" UNIQUE ("scheme_id", "version_number"), CONSTRAINT "CHK_statutory_version_rates" CHECK (("employee_rate" IS NULL OR "employee_rate" BETWEEN 0 AND 100) AND ("employer_rate" IS NULL OR "employer_rate" BETWEEN 0 AND 100)), CONSTRAINT "CHK_statutory_version_dates" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"), CONSTRAINT "PK_cca27879d2082ab6fd0e0b63f55" PRIMARY KEY ("id"))`,
  `CREATE TABLE "statutory_tax_bands" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "scheme_version_id" integer NOT NULL, "sequence" smallint NOT NULL, "lower_bound" numeric(18,2) NOT NULL, "upper_bound" numeric(18,2), "fixed_amount" numeric(18,2) NOT NULL, "rate" numeric(7,4) NOT NULL, CONSTRAINT "UQ_statutory_tax_band_sequence" UNIQUE ("scheme_version_id", "sequence"), CONSTRAINT "CHK_statutory_tax_band_bounds" CHECK ("upper_bound" IS NULL OR "upper_bound" > "lower_bound"), CONSTRAINT "PK_7d043d7a08f6f34f373f848e5ec" PRIMARY KEY ("id"))`,
  `CREATE TABLE "salary_structures" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "code" character varying(40) NOT NULL, "name" character varying(150) NOT NULL, "version_number" integer NOT NULL DEFAULT '1', "status" character varying(20) NOT NULL DEFAULT 'DRAFT', "salary_grade_id" integer, "target_employees" character varying(255), "frequency" character varying(20) NOT NULL DEFAULT 'MONTHLY', "currency" character varying(3) NOT NULL DEFAULT 'TZS', "minimum_basic" numeric(18,2), "maximum_basic" numeric(18,2), "effective_from" date NOT NULL, "effective_to" date, "description" text, "change_reason" text, "created_by_company_user_id" integer, "submitted_by_company_user_id" integer, "submitted_at" TIMESTAMP WITH TIME ZONE, "approved_by_company_user_id" integer, "approved_at" TIMESTAMP WITH TIME ZONE, "rejection_reason" text, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_salary_structure_version" UNIQUE ("company_id", "code", "version_number"), CONSTRAINT "CHK_salary_structure_dates" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from"), CONSTRAINT "CHK_salary_structure_basic_range" CHECK ("minimum_basic" IS NULL OR "maximum_basic" IS NULL OR "minimum_basic" <= "maximum_basic"), CONSTRAINT "PK_1800f745fd1ebe08981cd422acd" PRIMARY KEY ("id"))`,
  `CREATE TABLE "salary_structure_lines" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "structure_id" integer NOT NULL, "component_id" integer NOT NULL, "calculation_method" character varying(30) NOT NULL, "calculation_base" character varying(20), "amount" numeric(18,2), "percentage" numeric(9,4), "applicability" character varying(20) NOT NULL DEFAULT 'ALWAYS', "display_order" integer NOT NULL DEFAULT '100', CONSTRAINT "UQ_salary_structure_line_component" UNIQUE ("structure_id", "component_id"), CONSTRAINT "CHK_salary_structure_line_values" CHECK (("amount" IS NULL OR "amount" >= 0) AND ("percentage" IS NULL OR "percentage" BETWEEN 0 AND 1000)), CONSTRAINT "PK_0f77af5f0e3c203bc89774f01f2" PRIMARY KEY ("id"))`,
  `CREATE TABLE "payroll_calendars" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "code" character varying(40) NOT NULL, "name" character varying(150) NOT NULL, "frequency" character varying(20) NOT NULL DEFAULT 'MONTHLY', "start_date" date NOT NULL, "end_date" date NOT NULL, "payment_day" smallint NOT NULL, "cutoff_day" smallint NOT NULL, "status" character varying(20) NOT NULL DEFAULT 'DRAFT', "is_default" boolean NOT NULL DEFAULT false, "created_by_company_user_id" integer, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_payroll_calendar_code" UNIQUE ("company_id", "code"), CONSTRAINT "CHK_payroll_calendar_days" CHECK ("payment_day" BETWEEN 1 AND 31 AND "cutoff_day" BETWEEN 1 AND 31), CONSTRAINT "CHK_payroll_calendar_dates" CHECK ("end_date" >= "start_date"), CONSTRAINT "PK_5366891c9e968fe6da39f0f7bc8" PRIMARY KEY ("id"))`,
  `CREATE TABLE "payroll_periods" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "calendar_id" integer NOT NULL, "sequence" smallint NOT NULL, "code" character varying(20) NOT NULL, "name" character varying(60) NOT NULL, "start_date" date NOT NULL, "end_date" date NOT NULL, "cutoff_date" date NOT NULL, "payment_date" date NOT NULL, "status" character varying(20) NOT NULL DEFAULT 'SCHEDULED', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_payroll_period_code" UNIQUE ("company_id", "calendar_id", "code"), CONSTRAINT "UQ_payroll_period_sequence" UNIQUE ("calendar_id", "sequence"), CONSTRAINT "CHK_payroll_period_dates" CHECK ("end_date" >= "start_date"), CONSTRAINT "PK_2afd9a853dd55d80ef644b74358" PRIMARY KEY ("id"))`,
  `CREATE TABLE "payroll_gl_accounts" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "code" character varying(40) NOT NULL, "name" character varying(150) NOT NULL, "account_type" character varying(20) NOT NULL, "status" character varying(20) NOT NULL DEFAULT 'ACTIVE', "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_payroll_gl_account_code" UNIQUE ("company_id", "code"), CONSTRAINT "PK_2782e542e2fc258da5cba226aba" PRIMARY KEY ("id"))`,
  `CREATE TABLE "payroll_accounting_mappings" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "posting_event" character varying(30) NOT NULL DEFAULT 'COMPONENT', "component_id" integer, "debit_account_id" integer NOT NULL, "credit_account_id" integer NOT NULL, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "CHK_payroll_accounting_mapping_accounts" CHECK ("debit_account_id" <> "credit_account_id"), CONSTRAINT "CHK_payroll_accounting_mapping_target" CHECK (("posting_event" = 'COMPONENT') = ("component_id" IS NOT NULL)), CONSTRAINT "PK_914e5e57a91b85acfc7ab2da855" PRIMARY KEY ("id"))`,
  `CREATE TABLE "payroll_approval_workflows" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "workflow_type" character varying(40) NOT NULL, "name" character varying(150) NOT NULL, "is_active" boolean NOT NULL DEFAULT false, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_payroll_approval_workflow_type" UNIQUE ("company_id", "workflow_type"), CONSTRAINT "PK_02252dc0efa10deb525b9d9e771" PRIMARY KEY ("id"))`,
  `CREATE TABLE "payroll_approval_levels" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "workflow_id" integer NOT NULL, "level_order" smallint NOT NULL, "name" character varying(120) NOT NULL, "responsibility" character varying(255), "approver_type" character varying(10) NOT NULL, "role_id" integer, "company_user_id" integer, CONSTRAINT "UQ_payroll_approval_level_order" UNIQUE ("workflow_id", "level_order"), CONSTRAINT "CHK_payroll_approval_level_approver" CHECK (("approver_type" = 'ROLE' AND "role_id" IS NOT NULL AND "company_user_id" IS NULL) OR ("approver_type" = 'USER' AND "company_user_id" IS NOT NULL AND "role_id" IS NULL)), CONSTRAINT "PK_0ae2f9b602d23cc78bb33a4fa5c" PRIMARY KEY ("id"))`,
  `CREATE INDEX "IDX_salary_component_company_category" ON "salary_components" ("company_id", "category") `,
  `CREATE INDEX "IDX_statutory_scheme_version_effective" ON "statutory_scheme_versions" ("company_id", "scheme_id", "effective_from") `,
  `CREATE INDEX "IDX_salary_structure_company_code_status" ON "salary_structures" ("company_id", "code", "status") `,
  `CREATE INDEX "IDX_payroll_period_company_dates" ON "payroll_periods" ("company_id", "start_date", "end_date") `,
  `CREATE UNIQUE INDEX "UQ_payroll_accounting_mapping_event" ON "payroll_accounting_mappings" ("company_id", "posting_event") WHERE "posting_event" <> 'COMPONENT'`,
  `CREATE UNIQUE INDEX "UQ_payroll_accounting_mapping_component" ON "payroll_accounting_mappings" ("company_id", "component_id") WHERE "component_id" IS NOT NULL`,
  `ALTER TABLE "statutory_scheme_versions" ADD CONSTRAINT "FK_ba5aaa984bcd72efeeee4bcb902" FOREIGN KEY ("scheme_id") REFERENCES "statutory_schemes"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
  `ALTER TABLE "statutory_tax_bands" ADD CONSTRAINT "FK_d3eda0ebd518a7663e1d188e169" FOREIGN KEY ("scheme_version_id") REFERENCES "statutory_scheme_versions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
  `ALTER TABLE "salary_structures" ADD CONSTRAINT "FK_b91e8bb2fc861789e46a9bf6fa4" FOREIGN KEY ("salary_grade_id") REFERENCES "salary_grades"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
  `ALTER TABLE "salary_structure_lines" ADD CONSTRAINT "FK_dc62b0b6495dadb6e73cf232c57" FOREIGN KEY ("structure_id") REFERENCES "salary_structures"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
  `ALTER TABLE "salary_structure_lines" ADD CONSTRAINT "FK_151e494900d0e519834b1b9e5f5" FOREIGN KEY ("component_id") REFERENCES "salary_components"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
  `ALTER TABLE "payroll_periods" ADD CONSTRAINT "FK_31b009aa341c9a3a198f47fe1ac" FOREIGN KEY ("calendar_id") REFERENCES "payroll_calendars"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
  `ALTER TABLE "payroll_accounting_mappings" ADD CONSTRAINT "FK_a2e8ac467b7a38a960bad67fb87" FOREIGN KEY ("component_id") REFERENCES "salary_components"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
  `ALTER TABLE "payroll_accounting_mappings" ADD CONSTRAINT "FK_40c42dbc48c06bb5608e4421336" FOREIGN KEY ("debit_account_id") REFERENCES "payroll_gl_accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
  `ALTER TABLE "payroll_accounting_mappings" ADD CONSTRAINT "FK_491c088d94ca385b12fc6c0171a" FOREIGN KEY ("credit_account_id") REFERENCES "payroll_gl_accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
  `ALTER TABLE "payroll_approval_levels" ADD CONSTRAINT "FK_01c331e7fd0916c11de679ca150" FOREIGN KEY ("workflow_id") REFERENCES "payroll_approval_workflows"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
  `ALTER TABLE "payroll_approval_levels" ADD CONSTRAINT "FK_3d469fe9e358238934cb09bfe0a" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
  `ALTER TABLE "payroll_approval_levels" ADD CONSTRAINT "FK_66b5d61f07a2846cc36c9673dd7" FOREIGN KEY ("company_user_id") REFERENCES "company_users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
];

export class ReplacePayrollWithConfigurationSetup1798660000000 implements MigrationInterface {
  name = 'ReplacePayrollWithConfigurationSetup1798660000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // Staff loan installments reserved for a legacy payroll run go back to
    // their schedule; their legacy period ids no longer exist.
    await queryRunner.query(`
      UPDATE "employee_finance_installments"
      SET "status" = CASE
            WHEN "paid_amount" > 0 THEN 'PARTIALLY_PAID'
            ELSE 'SCHEDULED'
          END::"employee_finance_installment_status_enum"
      WHERE "status" = 'RESERVED_FOR_PAYROLL'
    `);
    await queryRunner.query(
      `UPDATE "employee_finance_installments" SET "payroll_period_id" = NULL WHERE "payroll_period_id" IS NOT NULL`,
    );
    // Deduction instructions that never posted can no longer be processed.
    await queryRunner.query(`
      UPDATE "employee_finance_payroll_instructions"
      SET "status" = 'CANCELLED',
          "snapshot" = COALESCE("snapshot", '{}'::jsonb)
            || jsonb_build_object(
              'cancelled_reason', 'Legacy payroll engine removed',
              'previous_status', "status"::text
            )
      WHERE "status" IN ('OPEN', 'RESERVED', 'LOCKED', 'SHORTFALL')
    `);

    for (const table of LEGACY_PAYROLL_TABLES)
      await queryRunner.query(`DROP TABLE IF EXISTS "${table}" CASCADE`);
    for (const type of LEGACY_ENUM_TYPES)
      await queryRunner.query(`DROP TYPE IF EXISTS "${type}"`);

    for (const statement of CREATE_STATEMENTS)
      await queryRunner.query(statement);

    await ensurePermissions(queryRunner, permissions);
    await grantPermissionsToSystemRoles(queryRunner, {
      PAYROLL_APPROVER: ['payroll:structure-approve'],
    });
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'ReplacePayrollWithConfigurationSetup cannot be reverted: the legacy payroll data was dropped. Restore the backup taken before this migration.',
      ),
    );
  }
}
