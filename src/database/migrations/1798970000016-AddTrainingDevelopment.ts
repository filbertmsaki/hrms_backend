import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const hr = [
  'training:configure',
  'training:manage',
  'training:approve',
  'training:verify',
  'training:certify',
  'training:export',
  'training:own',
];
const grants = {
  COMPANY_ADMIN: hr,
  HR_MANAGER: hr,
  MANAGER: ['training:own'],
  EMPLOYEE: ['training:own'],
  PAYROLL_APPROVER: ['training:budget'],
};
const permissions = [...hr, 'training:budget'].map((name) => ({
  name,
  displayName: `Training ${name.split(':')[1]}`,
  description:
    'Manage the indicated training activity in the active company and authorized scope.',
}));

export class AddTrainingDevelopment1798970000016 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE training_providers (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name varchar(150) NOT NULL, email varchar(180), reference varchar(120),
        created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id)
      );
      CREATE UNIQUE INDEX training_provider_unique_name ON training_providers(company_id,lower(name));
      CREATE TABLE training_program_versions (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        code varchar(60) NOT NULL, revision int NOT NULL, title varchar(150) NOT NULL, category varchar(120) NOT NULL,
        objectives text NOT NULL, provider_id int NOT NULL, effective_from date NOT NULL,
        minimum_attendance int NOT NULL CHECK (minimum_attendance BETWEEN 1 AND 100),
        pass_mark int CHECK (pass_mark BETWEEN 0 AND 100), certificate_months int CHECK (certificate_months BETWEEN 1 AND 120),
        qualification_required varchar(150), target_position_id int REFERENCES positions(id) ON DELETE SET NULL,
        mandatory boolean NOT NULL DEFAULT false, created_by int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,id), UNIQUE(company_id,code,revision),
        FOREIGN KEY(company_id,provider_id) REFERENCES training_providers(company_id,id)
      );
      CREATE TABLE training_budgets (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        title varchar(160) NOT NULL, starts_on date NOT NULL, ends_on date NOT NULL, currency varchar(3) NOT NULL,
        "limit" numeric(18,2) NOT NULL CHECK ("limit" > 0), committed numeric(18,2) NOT NULL DEFAULT 0,
        spent numeric(18,2) NOT NULL DEFAULT 0, UNIQUE(company_id,id), CHECK (starts_on <= ends_on),
        CHECK (committed >= 0 AND spent >= 0 AND committed + spent <= "limit")
      );
      CREATE TABLE training_sessions (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        program_id int NOT NULL, series_id uuid, starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
        registration_deadline timestamptz, delivery varchar(15) NOT NULL CHECK (delivery IN ('CLASSROOM','ONLINE','HYBRID','ON_THE_JOB','EXTERNAL')),
        venue varchar(200) NOT NULL, trainer varchar(150) NOT NULL, meeting_url varchar(500), material_reference varchar(300),
        capacity int NOT NULL CHECK (capacity BETWEEN 1 AND 1000), budget_id int, estimated_cost numeric(18,2) NOT NULL DEFAULT 0,
        actual_cost numeric(18,2), status varchar(20) NOT NULL CHECK (status IN ('DRAFT','PENDING_APPROVAL','SCHEDULED','COMPLETED','CANCELLED')),
        requested_by int NOT NULL, approved_by int, version int NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id),
        FOREIGN KEY(company_id,program_id) REFERENCES training_program_versions(company_id,id),
        FOREIGN KEY(company_id,budget_id) REFERENCES training_budgets(company_id,id),
        CHECK (starts_at < ends_at), CHECK (registration_deadline IS NULL OR registration_deadline <= starts_at),
        CHECK (estimated_cost >= 0 AND (actual_cost IS NULL OR actual_cost >= 0))
      );
      CREATE INDEX training_session_calendar ON training_sessions(company_id,starts_at,ends_at);
      CREATE TABLE training_participants (
        id serial PRIMARY KEY, company_id int NOT NULL, session_id int NOT NULL, employee_id int NOT NULL REFERENCES employees(id),
        employee_name varchar(180) NOT NULL, department_id int, status varchar(16) NOT NULL
          CHECK (status IN ('REQUESTED','WAITLISTED','CONFIRMED','ATTENDED','PARTIAL','ABSENT','FAILED','COMPLETED','WITHDRAWN','CANCELLED')),
        mandatory boolean NOT NULL DEFAULT false, requested_by int NOT NULL, verified_from timestamptz, verified_to timestamptz,
        assessment_score numeric(5,2) CHECK (assessment_score BETWEEN 0 AND 100), completion_at timestamptz,
        official_duty_id int REFERENCES attendance_business_trips(id) ON DELETE SET NULL, learner_feedback text, manager_feedback text,
        version int NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,id),
        UNIQUE(company_id,session_id,employee_id), CHECK ((verified_from IS NULL AND verified_to IS NULL) OR verified_from < verified_to),
        FOREIGN KEY(company_id,session_id) REFERENCES training_sessions(company_id,id) ON DELETE CASCADE
      );
      CREATE INDEX training_participant_employee ON training_participants(company_id,employee_id,session_id);
      CREATE TABLE training_certificates (
        id serial PRIMARY KEY, company_id int NOT NULL, participant_id int NOT NULL, employee_id int NOT NULL REFERENCES employees(id),
        qualification_id int REFERENCES employee_professional_qualifications(id) ON DELETE SET NULL,
        replaces_id int REFERENCES training_certificates(id), issued_on date NOT NULL, expires_on date,
        issued_by int NOT NULL, revoked_at timestamptz, revocation_reason text,
        FOREIGN KEY(company_id,participant_id) REFERENCES training_participants(company_id,id) ON DELETE CASCADE,
        CHECK (expires_on IS NULL OR issued_on <= expires_on)
      );
      CREATE UNIQUE INDEX training_certificate_one_current ON training_certificates(company_id,participant_id) WHERE revoked_at IS NULL;
      CREATE INDEX training_certificate_expiry ON training_certificates(company_id,expires_on) WHERE revoked_at IS NULL;
      CREATE TABLE training_events (
        id serial PRIMARY KEY, company_id int NOT NULL, session_id int NOT NULL, participant_id int,
        actor_id int NOT NULL, action varchar(35) NOT NULL, details jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(company_id,session_id) REFERENCES training_sessions(company_id,id) ON DELETE CASCADE,
        FOREIGN KEY(company_id,participant_id) REFERENCES training_participants(company_id,id) ON DELETE CASCADE
      );
      CREATE INDEX training_event_lookup ON training_events(company_id,session_id,id);
    `);
    await ensurePermissions(db, permissions);
    await grantPermissionsToSystemRoles(db, grants);
  }

  async down(db: QueryRunner) {
    await revokePermissionsFromSystemRoles(db, grants);
    await removePermissions(
      db,
      permissions.map(({ name }) => name),
    );
    await db.query(
      'DROP TABLE training_events, training_certificates, training_participants, training_sessions, training_budgets, training_program_versions, training_providers',
    );
  }
}
