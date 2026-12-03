import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
} from '../migration-helpers/role-permission-grants';

export class DataProtectionAndPublishedPolicies1798630000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await ensurePermissions(runner, [
      {
        name: 'privacy_requests:manage',
        displayName: 'Manage data protection requests',
        description:
          'Assign, verify and resolve the company’s data protection requests',
      },
      {
        name: 'privacy_requests:assign-access',
        displayName: 'Designate data protection case staff',
        description: 'Delegate access to the data protection case register',
      },
      {
        name: 'recruitment:request',
        displayName: 'Open hiring requests',
        description:
          'Use the hiring request workspace for requests assigned to you',
      },
    ]);
    await grantPermissionsToSystemRoles(runner, {
      COMPANY_ADMIN: ['privacy_requests:assign-access'],
      DATA_PROTECTION_OFFICER: ['privacy_requests:manage'],
      MANAGER: ['recruitment:request'],
    });
    await runner.query(`CREATE TABLE data_protection_requests (
      id serial PRIMARY KEY, company_id integer NOT NULL REFERENCES companies(id),
      requester_company_user_id integer REFERENCES company_users(id) ON DELETE SET NULL,
      requester_name varchar(180), requester_contact varchar(250),
      request_type varchar(20) NOT NULL CHECK (request_type IN ('ACCESS','CORRECTION','ERASURE')),
      description text NOT NULL, status varchar(20) NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN','IN_REVIEW','FULFILLED','DECLINED')),
      assigned_company_user_id integer REFERENCES company_users(id) ON DELETE SET NULL,
      due_on date, verified_at timestamptz, requester_message text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      closed_at timestamptz
    )`);
    await runner.query(
      `CREATE INDEX idx_privacy_requests_company_status ON data_protection_requests(company_id, status, due_on)`,
    );
    await runner.query(
      `CREATE INDEX idx_privacy_requests_requester ON data_protection_requests(company_id, requester_company_user_id, id)`,
    );
    await runner.query(`CREATE TABLE data_protection_request_events (
      id serial PRIMARY KEY, request_id integer NOT NULL REFERENCES data_protection_requests(id),
      actor_company_user_id integer, action varchar(25) NOT NULL, details jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await runner.query(
      `CREATE INDEX idx_privacy_events_request ON data_protection_request_events(request_id, id)`,
    );
    await runner.query(`CREATE TABLE installation_public_policies (
      id serial PRIMARY KEY, kind varchar(20) NOT NULL CHECK (kind IN ('privacy','terms')),
      revision integer NOT NULL DEFAULT 1,
      body text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by integer NOT NULL,
      published_at timestamptz, published_by integer, approval_reference varchar(500)
    )`);
    await runner.query(
      `CREATE UNIQUE INDEX uq_installation_policy_draft ON installation_public_policies(kind) WHERE published_at IS NULL`,
    );
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Use a forward migration to preserve privacy requests and publication history.',
      ),
    );
  }
}
