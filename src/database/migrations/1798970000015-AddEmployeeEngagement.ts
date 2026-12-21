import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

export const engagementGrants = {
  COMPANY_ADMIN: [
    'engagement:configure',
    'engagement:read',
    'engagement:nominate',
    'engagement:review',
    'engagement:approve',
    'engagement:publish',
    'engagement:export',
    'engagement:own',
  ],
  HR_MANAGER: [
    'engagement:configure',
    'engagement:read',
    'engagement:nominate',
    'engagement:review',
    'engagement:approve',
    'engagement:publish',
    'engagement:export',
    'engagement:own',
  ],
  MANAGER: ['engagement:read', 'engagement:nominate', 'engagement:own'],
  EMPLOYEE: ['engagement:nominate', 'engagement:own'],
  PAYROLL_APPROVER: ['engagement:finance'],
  PAYROLL_OFFICER: ['engagement:schedule'],
};

const permissions = [
  ['engagement:configure', 'Configure engagement policies'],
  ['engagement:read', 'Read scoped engagement cases'],
  ['engagement:nominate', 'Submit engagement nominations'],
  ['engagement:review', 'Review engagement nominations'],
  ['engagement:approve', 'Approve recognition and awards'],
  ['engagement:publish', 'Publish recognition and awards'],
  ['engagement:finance', 'Approve reward budgets and cases'],
  ['engagement:schedule', 'Schedule approved payroll rewards'],
  ['engagement:export', 'Export engagement registers'],
  ['engagement:own', 'Read personal and released engagement records'],
].map(([name, displayName]) => ({
  name,
  displayName,
  description: `${displayName} in the active company.`,
}));

export class AddEmployeeEngagement1798970000015 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE engagement_category_versions (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        kind varchar(12) NOT NULL CHECK (kind IN ('RECOGNITION','AWARD','REWARD')), code varchar(60) NOT NULL,
        revision int NOT NULL, name varchar(160) NOT NULL, description text NOT NULL, effective_from date NOT NULL,
        policy jsonb NOT NULL, created_by int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,id), UNIQUE(company_id,kind,code,revision)
      );
      CREATE TABLE engagement_award_campaigns (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        category_id int NOT NULL, title varchar(160) NOT NULL, opens_on date NOT NULL, closes_on date NOT NULL,
        criteria jsonb NOT NULL, panel_ids int[] NOT NULL, created_by int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,id), FOREIGN KEY(company_id,category_id) REFERENCES engagement_category_versions(company_id,id),
        CHECK (opens_on <= closes_on)
      );
      CREATE TABLE engagement_reward_budgets (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        title varchar(160) NOT NULL, starts_on date NOT NULL, ends_on date NOT NULL, currency varchar(3) NOT NULL,
        "limit" numeric(18,2) NOT NULL CHECK ("limit" > 0), committed numeric(18,2) NOT NULL DEFAULT 0,
        created_by int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id),
        CHECK (starts_on <= ends_on), CHECK (committed >= 0 AND committed <= "limit")
      );
      CREATE TABLE engagement_cases (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        kind varchar(12) NOT NULL CHECK (kind IN ('RECOGNITION','AWARD','REWARD')), category_id int NOT NULL,
        campaign_id int, budget_id int, related_case_id int, evaluation_id int REFERENCES phase4_evaluations(id) ON DELETE SET NULL,
        title varchar(160) NOT NULL, reason text NOT NULL, evidence_reference varchar(300), effective_date date NOT NULL,
        visibility varchar(14) NOT NULL CHECK (visibility IN ('PRIVATE','DEPARTMENT','COMPANY')),
        status varchar(16) NOT NULL CHECK (status IN ('DRAFT','SUBMITTED','REVIEWED','APPROVED','REJECTED','PUBLISHED','SCHEDULED','DELIVERED','CANCELLED')),
        requested_by int NOT NULL, reviewed_by int, approved_by int, public_message text, version int NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id),
        FOREIGN KEY(company_id,category_id) REFERENCES engagement_category_versions(company_id,id),
        FOREIGN KEY(company_id,campaign_id) REFERENCES engagement_award_campaigns(company_id,id),
        FOREIGN KEY(company_id,budget_id) REFERENCES engagement_reward_budgets(company_id,id),
        FOREIGN KEY(company_id,related_case_id) REFERENCES engagement_cases(company_id,id),
        CHECK ((kind = 'AWARD') = (campaign_id IS NOT NULL)), CHECK ((kind = 'REWARD') = (budget_id IS NOT NULL))
      );
      CREATE INDEX engagement_case_register ON engagement_cases(company_id,kind,effective_date DESC,id DESC);
      CREATE TABLE engagement_recipients (
        id serial PRIMARY KEY, company_id int NOT NULL, case_id int NOT NULL, employee_id int NOT NULL REFERENCES employees(id),
        employee_name varchar(180) NOT NULL, department_id int, campaign_id int, award_granted boolean NOT NULL DEFAULT false,
        amount numeric(18,2) CHECK (amount >= 0), payroll_input_id int REFERENCES employee_payroll_period_inputs(id),
        payment_reference varchar(120), acknowledged_at timestamptz,
        FOREIGN KEY(company_id,case_id) REFERENCES engagement_cases(company_id,id) ON DELETE CASCADE,
        FOREIGN KEY(company_id,campaign_id) REFERENCES engagement_award_campaigns(company_id,id),
        UNIQUE(company_id,case_id,employee_id)
      );
      CREATE INDEX engagement_recipient_lookup ON engagement_recipients(company_id,employee_id,case_id);
      CREATE INDEX engagement_recipient_input ON engagement_recipients(payroll_input_id) WHERE payroll_input_id IS NOT NULL;
      CREATE UNIQUE INDEX engagement_award_one_grant ON engagement_recipients(company_id,campaign_id,employee_id) WHERE award_granted;
      CREATE TABLE engagement_case_events (
        id serial PRIMARY KEY, company_id int NOT NULL, case_id int NOT NULL, actor_id int NOT NULL,
        action varchar(35) NOT NULL, details jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(company_id,case_id) REFERENCES engagement_cases(company_id,id) ON DELETE CASCADE
      );
      CREATE INDEX engagement_case_event_lookup ON engagement_case_events(company_id,case_id,id);
    `);
    await ensurePermissions(db, permissions);
    await grantPermissionsToSystemRoles(db, engagementGrants);
  }

  async down(db: QueryRunner) {
    await revokePermissionsFromSystemRoles(db, engagementGrants);
    await removePermissions(
      db,
      permissions.map(({ name }) => name),
    );
    await db.query(
      'DROP TABLE engagement_case_events, engagement_recipients, engagement_cases, engagement_reward_budgets, engagement_award_campaigns, engagement_category_versions',
    );
  }
}
