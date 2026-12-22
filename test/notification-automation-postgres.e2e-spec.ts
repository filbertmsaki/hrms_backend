import './setup-e2e';
import { randomBytes, createHmac } from 'node:crypto';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { createAppDataSourceOptions } from '../src/database/typeorm-options';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import {
  BIRTHDAY_EVENT,
  NotificationAutomationSettingsService,
} from '../src/modules/notifications/automation/notification-automation-settings.service';
import { NotificationAudiencesService } from '../src/modules/notifications/automation/notification-audiences.service';
import { NotificationBirthdaysService } from '../src/modules/notifications/automation/notification-birthdays.service';
import {
  NotificationSourcesService,
  NOTIFICATION_SOURCES,
} from '../src/modules/notifications/automation/notification-sources.service';
import { NotificationAutomationService } from '../src/modules/notifications/automation/notification-automation.service';
import { NotificationEligibilityService } from '../src/modules/notifications/automation/notification-eligibility.service';
import { NotificationReportService } from '../src/modules/notifications/automation/notification-report.service';
import { NotificationQueueMonitorService } from '../src/modules/notifications/automation/notification-queue-monitor.service';
import {
  EMPLOYEE_ATTACHMENT_PERMISSIONS,
  NotificationEmployeeAttachmentsService,
} from '../src/modules/notifications/notification-employee-attachments.service';
import { NotificationConfigurationService } from '../src/modules/notifications/notification-configuration.service';
import { NotificationOrchestratorService } from '../src/modules/notifications/notification-orchestrator.service';
import { NotificationTemplate } from '../src/modules/notifications/entities/notification-template.entity';
import { NotificationRule } from '../src/modules/notifications/entities/notification-rule.entity';
import { NotificationDelivery } from '../src/modules/notifications/entities/notification-delivery.entity';
import { NotificationOutboxEvent } from '../src/modules/notifications/entities/notification-outbox-event.entity';
import { AppNotification } from '../src/modules/notifications/entities/app-notification.entity';
import { NotificationChannelEnum } from '../src/modules/notifications/enums/notification-channel.enum';
import { NotificationDeliveryStatusEnum } from '../src/modules/notifications/enums/notification-delivery-status.enum';
import {
  NotificationDeliveryEvidenceService,
  notificationReceiptPayload,
} from '../src/modules/notifications/notification-delivery-evidence.service';
import { PostgresAdvisoryLockService } from '../src/common/database/postgres-advisory-lock.service';
import { ActionItem } from '../src/modules/hr/action-inbox/entities/action-item.entity';
import { ActionItemsService } from '../src/modules/hr/action-inbox/action-items.service';
import { TrainingActionQueueService } from '../src/modules/hr/training/training-action-queue.service';
import { TrainingService } from '../src/modules/hr/training/training.service';

describe('Notification automation with PostgreSQL', () => {
  let admin: DataSource;
  let db: DataSource;
  let settings: NotificationAutomationSettingsService;
  let birthdays: NotificationBirthdaysService;
  let automation: NotificationAutomationService;
  let eligibility: NotificationEligibilityService;
  let configuration: NotificationConfigurationService;
  let orchestrator: NotificationOrchestratorService;
  let company: Company;
  let unrelated: Company;
  let employee: CompanyUser;
  let colleague: CompanyUser;
  let outsider: CompanyUser;
  let historicalIds: number[];
  const key = randomBytes(5).toString('hex');
  const fixtureDatabase = `notification_automation_${key}_test_db`;
  let fixtureDatabaseCreated = false;
  const clock = new Date('2028-02-29T05:30:00Z');

  async function membership(tenant: Company, index: number) {
    // The historical schema predates some columns on the current entities.
    const [user] = await db.query<{ id: number }[]>(
      `INSERT INTO users (user_no, first_name, last_name, phone, email, password)
       VALUES ($1, 'Example', $2, $3, $4, $5) RETURNING id`,
      [
        'NT-' + key + '-' + index,
        String(index),
        '+2557' +
          ((Number.parseInt(key.slice(0, 7), 16) % 99_999_000) + index)
            .toString()
            .padStart(8, '0'),
        `fixture-${key}-${index}@example.test`,
        'unused-test-fixture',
      ],
    );
    const member = await db
      .getRepository(CompanyUser)
      .save({ company_id: tenant.id, user_id: user.id });
    // This fixture is inserted before later migrations add columns to Employee.
    await db.query(
      `INSERT INTO employees (
        company_id, company_user_id, employee_no, first_name, last_name,
        gender, employment_status, date_of_birth, version
      ) VALUES ($1, $2, $3, 'Example', $4, 'unspecified', $5, $6, 1)`,
      [
        tenant.id,
        member.id,
        'NT-' + index,
        String(index),
        EmploymentStatusEnum.ACTIVE,
        index === 1 ? '1992-02-29' : null,
      ],
    );
    return member;
  }

  beforeAll(async () => {
    const options = createAppDataSourceOptions(process.env);
    admin = new DataSource({ ...options, entities: [], migrations: [] });
    await admin.initialize();
    // This suite verifies an upgrade from historical rows to the deduplicated schema.
    // CI and the other E2E suites use the already migrated database.
    await admin.query(`CREATE DATABASE "${fixtureDatabase}"`);
    fixtureDatabaseCreated = true;
    db = new DataSource({ ...options, database: fixtureDatabase });
    await db.initialize();
    const allMigrations = [...db.migrations];
    const baseline = allMigrations.filter(
      ({ constructor }) => Number(constructor.name.slice(-13)) < 1799000010000,
    );
    db.migrations.splice(0, db.migrations.length, ...baseline);
    await db.runMigrations();
    company = await db.getRepository(Company).save({
      name: 'Notification test',
      slug: 'nt-' + key,
      metadata: { timezone: 'Africa/Dar_es_Salaam' },
    });
    unrelated = await db
      .getRepository(Company)
      .save({ name: 'Unrelated test', slug: 'nt2-' + key });
    await db.query(
      `INSERT INTO employee_number_sequences (company_id, prefix)
       VALUES ($1, 'NT'), ($2, 'NTX')`,
      [company.id, unrelated.id],
    );
    employee = await membership(company, 1);
    colleague = await membership(company, 2);
    outsider = await membership(unrelated, 3);
    historicalIds = (
      await db.query<{ id: number }[]>(
        `
      INSERT INTO notifications(company_id, receiver_company_user_id, title, message, dedupe_key, delivery_channel, archived_at)
      VALUES ($1, $2, 'Historical email', 'Fixture', 'old-key', 'EMAIL', now()),
             ($1, $2, 'Historical push', 'Fixture', 'old-key', 'PUSH', NULL) RETURNING id
    `,
        [company.id, employee.id],
      )
    ).map(({ id }) => id);
    await db.query(
      `INSERT INTO notification_deliveries(notification_id, channel, status, delivered_at)
      VALUES ($1, 'EMAIL', 'DELIVERED', now()), ($2, 'PUSH', 'DELIVERED', now())`,
      historicalIds,
    );
    const [device] = await db.query<{ id: number }[]>(
      `INSERT INTO notification_push_devices
      (company_id, company_user_id, expo_push_token, platform) VALUES ($1, $2, $3, 'android') RETURNING id`,
      [company.id, employee.id, 'test-' + key],
    );
    await db.query(
      `INSERT INTO notification_push_receipts(ticket_id, push_device_id, notification_delivery_id, status)
      SELECT $1, $2, id, 'DELIVERED' FROM notification_deliveries WHERE notification_id = $3`,
      ['fixture-' + key, device.id, historicalIds[1]],
    );
    db.migrations.splice(0, db.migrations.length, ...allMigrations);
    await db.runMigrations();
    configuration = new NotificationConfigurationService(
      db.getRepository(NotificationTemplate),
      db.getRepository(NotificationRule),
    );
    settings = new NotificationAutomationSettingsService(db, configuration);
    const audiences = new NotificationAudiencesService(db);
    birthdays = new NotificationBirthdaysService(db, settings, audiences);
    const sources = new NotificationSourcesService(db);
    const locks = new PostgresAdvisoryLockService(db);
    orchestrator = new NotificationOrchestratorService(
      db.getRepository(AppNotification),
      db.getRepository(CompanyUser),
      db.getRepository(NotificationDelivery),
      db.getRepository(NotificationOutboxEvent),
      {} as never,
      {
        filterEnabledChannels: (_a: number, _b: string, channel: string[]) =>
          channel,
      } as never,
      {
        resolveEnabledChannels: ({ channels }: { channels: string[] }) => ({
          enabledChannels: channels,
          disabledChannels: [],
        }),
      } as never,
      { enqueueOutboxEvent: async () => undefined } as never,
      configuration,
    );
    automation = new NotificationAutomationService(
      db,
      locks,
      settings,
      sources,
      audiences,
      birthdays,
      orchestrator,
    );
    eligibility = new NotificationEligibilityService(
      db,
      settings,
      sources,
      audiences,
      birthdays,
    );
  }, 240_000);

  afterAll(async () => {
    try {
      if (db?.isInitialized) await db.destroy();
      if (fixtureDatabaseCreated) {
        await admin.query(`DROP DATABASE "${fixtureDatabase}"`);
      }
    } finally {
      if (admin?.isInitialized) await admin.destroy();
    }
  });

  it('validates every source query against the migrated schema', async () => {
    const sources = new NotificationSourcesService(db);
    for (const code of Object.keys(NOTIFICATION_SOURCES)) {
      await expect(
        sources.read(company.id, code, {
          firstDate: '2026-01-01',
          lastDate: '2030-01-01',
        }),
      ).resolves.toBeInstanceOf(Array);
    }
  });

  it('inherits group defaults until a company overrides them and checks group reporting grants on every read', async () => {
    const group = 'notification-group-' + key;
    const event = 'hr.task.pending';
    const [actor] = await db.query<{ user_id: number }[]>(
      'SELECT user_id FROM company_users WHERE id = $1',
      [employee.id],
    );
    await settings.updateGroup(company.id, group, actor.user_id);
    await settings.updateGroup(unrelated.id, group, actor.user_id);
    const rule = {
      enabled: true,
      version: 0,
      audience: 'OWNER' as const,
      channels: [NotificationChannelEnum.IN_APP],
      slots: [{ offsetMinutes: 0 }],
    };
    await settings.saveGroupPolicy(group, event, rule, actor.user_id);
    const inherited = await settings.find(company.id, event);
    expect(inherited).toMatchObject({
      inherited_group_key: group,
      enabled: true,
      version: 1,
    });
    await settings.save(company.id, employee.id, event, {
      ...rule,
      version: inherited!.version,
      enabled: false,
    });
    await settings.saveGroupPolicy(
      group,
      event,
      { ...rule, version: 1, slots: [{ offsetMinutes: 60 }] },
      actor.user_id,
    );
    expect(await settings.find(company.id, event)).toMatchObject({
      inherited_group_key: null,
      enabled: false,
      version: 2,
    });
    expect(await settings.find(unrelated.id, event)).toMatchObject({
      settings: { slots: [{ offsetMinutes: 60 }] },
    });
    expect(
      await settings.inheritGroupPolicy(company.id, event, 2),
    ).toMatchObject({ inherited_group_key: group, enabled: true });
    const reports = new NotificationReportService(db);
    await expect(
      reports.groupSummary(company.id, employee.id),
    ).resolves.toMatchObject({ accessible: false });
    await settings.updateGroupReportingGrant(
      group,
      employee.id,
      true,
      actor.user_id,
    );
    const summary = await reports.groupSummary(company.id, employee.id);
    expect(
      summary.companies.map((row: { company_id: number }) => row.company_id),
    ).toEqual(expect.arrayContaining([company.id, unrelated.id]));
    await expect(
      reports.groupSummary(unrelated.id, employee.id),
    ).resolves.toMatchObject({ accessible: false });
    await settings.updateGroup(company.id, null, actor.user_id);
    expect(await settings.find(company.id, event)).toMatchObject({
      enabled: false,
    });
    await expect(
      reports.groupSummary(company.id, employee.id),
    ).resolves.toMatchObject({ accessible: false });
    await settings.updateGroup(unrelated.id, null, actor.user_id);
  });

  it('opens a durable queue incident for delayed work and clears it after recovery', async () => {
    const record = await orchestrator.create({
      company_id: company.id,
      receiver_company_user_id: employee.id,
      title: 'Queue fixture',
      message: 'Notification queue backlog fixture',
      channels: [NotificationChannelEnum.IN_APP],
    });
    await db.query(
      "UPDATE notification_outbox_events SET created_at = now() - interval '20 minutes' WHERE notification_id = $1",
      [record!.id],
    );
    const monitor = new NotificationQueueMonitorService(
      db,
      new PostgresAdvisoryLockService(db),
      orchestrator,
    );
    await monitor.check();
    expect(await monitor.status(company.id)).toMatchObject({
      incident_number: 1,
      open_since: expect.any(Date),
    });
    await monitor.check();
    expect(await monitor.status(company.id)).toMatchObject({
      incident_number: 1,
    });
    await db.query(
      "UPDATE notification_outbox_events SET status = 'PROCESSED' WHERE notification_id = $1",
      [record!.id],
    );
    await monitor.check();
    expect(await monitor.status(company.id)).toMatchObject({
      incident_number: 1,
      open_since: null,
    });
  });

  it('allows one peer greeting for a visible opted-in birthday and scopes the HR register', async () => {
    const version =
      (await settings.find(company.id, BIRTHDAY_EVENT))?.version ?? 0;
    await settings.save(company.id, employee.id, BIRTHDAY_EVENT, {
      version,
      enabled: false,
      channels: [NotificationChannelEnum.IN_APP],
      audience: 'EMPLOYEE',
      slots: [{ offsetMinutes: 0 }],
      birthdayVisibilityEnabled: true,
      birthdayVisibility: 'COMPANY',
      allowPeerBirthdayGreetings: true,
    });
    await settings.savePreferences(company.id, employee.id, {
      birthdayPublication: true,
      birthdayGreetings: true,
    });
    const [person] = await db
      .getRepository(Employee)
      .findBy({ company_user_id: employee.id });
    const calendar = await birthdays.calendar(
      company.id,
      colleague.id,
      1,
      clock,
    );
    expect(calendar.birthdays).toEqual([
      { name: 'Example 1', day: 29, month: 2, greetingId: person.id },
    ]);
    const publish = orchestrator.create.bind(orchestrator);
    await expect(
      birthdays.greet(company.id, colleague.id, person.id, publish, clock),
    ).resolves.toEqual({ sent: true });
    await expect(
      birthdays.greet(company.id, colleague.id, person.id, publish, clock),
    ).resolves.toEqual({ sent: false });
    await expect(
      birthdays.greet(unrelated.id, outsider.id, person.id, publish, clock),
    ).rejects.toThrow('unavailable');
    await expect(
      birthdays.register(company.id, [person.id], 1, null, clock),
    ).resolves.toMatchObject({
      employees: [{ name: 'Example 1', month_day: '02-29' }],
      departments: [{ count: 1 }],
    });
    await expect(
      birthdays.register(company.id, [], 1, null, clock),
    ).resolves.toMatchObject({ employees: [] });
    await db
      .getRepository(Employee)
      .update(person.id, { exit_date: '2028-02-28' });
    try {
      const dayBefore = new Date('2028-02-28T05:30:00Z');
      await expect(
        birthdays.calendar(company.id, colleague.id, 2, dayBefore),
      ).resolves.toMatchObject({ birthdays: [] });
      await expect(
        birthdays.register(company.id, [person.id], 1, null, clock),
      ).resolves.toMatchObject({ employees: [], departments: [] });
      await expect(
        birthdays.greet(company.id, colleague.id, person.id, publish, clock),
      ).rejects.toThrow('unavailable');
    } finally {
      await db.getRepository(Employee).update(person.id, { exit_date: null });
    }
    await settings.savePreferences(company.id, employee.id, {
      birthdayPublication: false,
    });
    await expect(
      birthdays.greet(company.id, colleague.id, person.id, publish, clock),
    ).rejects.toThrow('unavailable');
    await db.query(
      'DELETE FROM notification_automation_policies WHERE company_id = $1 AND event_code = $2',
      [company.id, BIRTHDAY_EVENT],
    );
  });

  it('queues a verified employee PDF for its owner and revalidates private attachment access before sending', async () => {
    const [person] = await db
      .getRepository(Employee)
      .findBy({ company_user_id: employee.id });
    await db.query('UPDATE users SET is_email_verified = true WHERE id = $1', [
      employee.user_id,
    ]);
    const [role] = await db.query<{ id: number }[]>(
      `INSERT INTO roles(name, display_name, company_id, default_scope_type)
      VALUES ($1, 'Attachment operator', $2, 'company') RETURNING id`,
      ['attachment-' + key, company.id],
    );
    await db.query(
      `INSERT INTO permissions(name, display_name) SELECT name, name FROM unnest($1::varchar[]) name
      ON CONFLICT (name) DO NOTHING`,
      [EMPLOYEE_ATTACHMENT_PERMISSIONS],
    );
    await db.query(
      `INSERT INTO permission_role ("rolesId", "permissionsId") SELECT $1, id FROM permissions WHERE name = ANY($2::varchar[])`,
      [role.id, EMPLOYEE_ATTACHMENT_PERMISSIONS],
    );
    await db.query(
      'INSERT INTO company_user_roles(company_user_id, role_id) VALUES ($1, $2)',
      [colleague.id, role.id],
    );
    const [file] = await db.query<{ id: number }[]>(
      `INSERT INTO employee_documents(employee_id, file_url, mime_type, file_size, original_file_name)
      VALUES ($1, '/fixture.pdf', 'application/pdf', 16, 'employee-file.pdf') RETURNING id`,
      [person.id],
    );
    const storage = {
      readManagedFile: async () => Buffer.from('%PDF-1.7 sample'),
    } as never;
    const config = {
      get: (key: string, fallback: unknown) =>
        key === 'APP_ENV' ? 'production' : fallback,
    } as unknown as ConfigService;
    const service = new NotificationEmployeeAttachmentsService(
      db,
      storage,
      config,
    );
    const publish = orchestrator.create.bind(orchestrator);
    await expect(
      service.queue(company.id, outsider.id, person.id, file.id, publish),
    ).rejects.toThrow('eligible');
    await expect(
      service.queue(company.id, colleague.id, person.id, file.id, publish),
    ).resolves.toEqual({ queued: true });
    const notice = await db.getRepository(AppNotification).findOneByOrFail({
      company_id: company.id,
      receiver_company_user_id: employee.id,
      event_key: 'hr.employee.authorized_document_email',
    });
    await expect(service.prepare(notice)).resolves.toMatchObject({
      attachment: {
        filename: 'employee-file.pdf',
        contentType: 'application/pdf',
      },
    });
    await db.query(
      "UPDATE employee_documents SET notes = '[ARCHIVED_DOCUMENT]' WHERE id = $1",
      [file.id],
    );
    await expect(service.prepare(notice)).resolves.toBeNull();
  });

  it('projects an independent training completion approval and closes the action when approved', async () => {
    const [person] = await db
      .getRepository(Employee)
      .findBy({ company_user_id: employee.id });
    const [reviewer] = await db
      .getRepository(Employee)
      .findBy({ company_user_id: colleague.id });
    const [role] = await db.query<{ id: number }[]>(
      `INSERT INTO roles(name, display_name, company_id, default_scope_type)
      VALUES ($1, 'Training completion approver', $2, 'company') RETURNING id`,
      ['training-' + key, company.id],
    );
    await db.query(
      `INSERT INTO permission_role ("rolesId", "permissionsId") SELECT $1, id FROM permissions WHERE name = 'training:approve'`,
      [role.id],
    );
    await db.query(
      'INSERT INTO company_user_roles(company_user_id, role_id) VALUES ($1, $2)',
      [colleague.id, role.id],
    );
    const [provider] = await db.query<{ id: number }[]>(
      'INSERT INTO training_providers(company_id, name) VALUES ($1, $2) RETURNING id',
      [company.id, 'Fixture'],
    );
    const [program] = await db.query<{ id: number }[]>(
      `INSERT INTO training_program_versions
      (company_id, code, revision, title, category, objectives, provider_id, effective_from, minimum_attendance, created_by, requires_completion_approval)
      VALUES ($1, 'TEST', 1, 'Fixture training', 'Fixture', 'Fixture', $2, '2026-01-01', 50, $3, true) RETURNING id`,
      [company.id, provider.id, employee.id],
    );
    const [session] = await db.query<{ id: number }[]>(
      `INSERT INTO training_sessions
      (company_id, program_id, starts_at, ends_at, delivery, venue, trainer, capacity, estimated_cost, status, requested_by)
      VALUES ($1, $2, now() - interval '2 hours', now() - interval '1 hour', 'ONLINE', 'Fixture', 'Fixture', 1, 0, 'SCHEDULED', $3) RETURNING id`,
      [company.id, program.id, employee.id],
    );
    const [participant] = await db.query<{ id: number }[]>(
      `INSERT INTO training_participants
      (company_id, session_id, employee_id, employee_name, status, requested_by)
      VALUES ($1, $2, $3, 'Example 1', 'PENDING_COMPLETION', $4) RETURNING id`,
      [company.id, session.id, person.id, employee.id],
    );
    await db.query(
      `INSERT INTO training_events(company_id, session_id, participant_id, actor_id, action, details)
      VALUES ($1, $2, $3, $4, 'ASSESS', '{}')`,
      [company.id, session.id, participant.id, employee.id],
    );
    const items = db.getRepository(ActionItem);
    const queue = new TrainingActionQueueService(
      db,
      new PostgresAdvisoryLockService(db),
      new ActionItemsService(items, new EventEmitter2()),
    );
    await db.transaction((manager) =>
      queue.sync(manager, company.id, participant.id),
    );
    const [action] = await items.findBy({
      companyId: company.id,
      sourceModule: 'training',
      sourceEntityId: String(participant.id),
    });
    expect(action.assigneeCompanyUserId).toBe(colleague.id);
    const access = {
      assertCompanyScopedActor: () => undefined,
      assertCanAccessEmployee: async () => undefined,
    } as never;
    const training = new TrainingService(
      db,
      access,
      {} as never,
      { createAndPush: orchestrator.create.bind(orchestrator) } as never,
      {} as never,
      queue,
    );
    const result = await training.decideParticipant(
      {
        companyId: company.id,
        companyMembershipId: colleague.id,
        id: colleague.user_id,
        employeeId: reviewer.id,
        email: '',
        scope: 'company',
        userType: 'COMPANY_USER',
        roles: [],
        permissions: ['training:approve', 'data_scope:company'],
      },
      participant.id,
      { version: 1, action: 'APPROVE_COMPLETION' },
    );
    expect(result.status).toBe('COMPLETED');
    expect((await items.findOneByOrFail({ id: action.id })).status).toBe(
      'CANCELLED',
    );
  });

  it('preserves confirmed historical push receipts and classifies unconfirmed email submissions', async () => {
    const rows = await db.query(
      `SELECT n.dedupe_key, n.metadata, d.status, d.accepted_at, d.delivered_at
      FROM notifications n JOIN notification_deliveries d ON d.notification_id = n.id
      WHERE n.id = ANY($1::int[]) ORDER BY n.id`,
      [historicalIds],
    );
    expect(rows).toMatchObject([
      {
        dedupe_key: null,
        metadata: { historical_dedupe_key: 'old-key' },
        status: 'ACCEPTED',
        accepted_at: expect.any(Date),
        delivered_at: null,
      },
      {
        dedupe_key: 'old-key',
        status: 'DELIVERED',
        delivered_at: expect.any(Date),
      },
    ]);
  });

  it('replaces pending occurrences when the authoritative action deadline moves', async () => {
    const event = 'hr.task.overdue';
    const policy = {
      version: 0,
      enabled: true,
      channels: [NotificationChannelEnum.IN_APP],
      audience: 'OWNER' as const,
      slots: [{ offsetMinutes: 0 }],
    };
    await expect(
      settings.save(company.id, employee.id, event, {
        ...policy,
        slots: [{ offsetMinutes: -1 }],
      }),
    ).rejects.toThrow(
      'Overdue reminders must be scheduled at or after the deadline',
    );
    await settings.save(company.id, employee.id, event, policy);
    const original = new Date(clock.getTime() + 3_600_000);
    const replacement = new Date(clock.getTime() + 7_200_000);
    const [item] = await db.query<{ id: number }[]>(
      `
      INSERT INTO action_items(company_id, assignee_company_user_id, action_type, source_module,
        source_entity_type, source_entity_id, source_key, title, opened_at, due_at, version)
      VALUES ($1, $2, 'TASK', 'test', 'FIXTURE', '1', 'deadline-fixture', 'Review deadline', $3, $4, 1)
      RETURNING id`,
      [company.id, employee.id, clock, original],
    );
    await automation.run(clock);
    await db.query('UPDATE action_items SET due_at = $2 WHERE id = $1', [
      item.id,
      replacement,
    ]);
    await automation.run(clock);
    const rows = await db.query(
      `SELECT scheduled_at, state, notification_id FROM notification_occurrences
       WHERE company_id = $1 AND event_code = $2 AND source_id = $3 ORDER BY id`,
      [company.id, event, String(item.id)],
    );
    expect(rows).toEqual([
      { scheduled_at: original, state: 'CANCELLED', notification_id: null },
      { scheduled_at: replacement, state: 'PENDING', notification_id: null },
    ]);
  });

  it('filters notification reports without including inaccessible recipients or other companies', async () => {
    const event = 'hr.test.report';
    const report = new NotificationReportService(db);
    const record = await orchestrator.create({
      company_id: company.id,
      receiver_company_user_id: employee.id,
      event_key: event,
      title: 'Notification report fixture',
      message: 'Open HRMS to review.',
      channels: [NotificationChannelEnum.SMS],
    });
    await db.getRepository(NotificationDelivery).update(
      { notificationId: record!.id },
      {
        status: NotificationDeliveryStatusEnum.ACCEPTED,
        acceptedAt: new Date(),
        attemptCount: 2,
        metadata: {
          provider_code: 'FIXTURE',
          sms_segments: 2,
          sms_estimated_cost: '70.500000',
          sms_cost_currency: 'TZS',
        },
      },
    );
    const [person] = await db
      .getRepository(Employee)
      .findBy({ company_user_id: employee.id });
    const query = { report: 'sms-usage' as const, event, provider: 'FIXTURE' };
    const local = await report.read(company.id, query, [person.id], 10);
    expect(local.summary).toMatchObject({
      notifications: 1,
      sms: 1,
      sms_segments: 2,
      delivered: 0,
    });
    expect(local.rows).toMatchObject([
      { notification_id: record!.id, status: 'ACCEPTED' },
    ]);
    expect(local.smsCosts).toEqual([
      { currency: 'TZS', estimated: '70.500000', messages: 1 },
    ]);
    await db.query(
      `INSERT INTO sms_notification_logs(company_id, notification_code, module, recipient_phone,
      recipient_employee_id, message, status, provider_response_code, sent_at, segment_count, estimated_cost, cost_currency)
      VALUES ($1, $2, 'notifications', '+255700000000', $3, 'Fixture', 'SENT', 'FIXTURE', now(), 1, 12.35, 'TZS')`,
      [company.id, event, person.id],
    );
    const combined = await report.read(company.id, query, [person.id], 10, [
      person.id,
    ]);
    expect(combined.smsCosts).toEqual([
      { currency: 'TZS', estimated: '82.850000', messages: 2 },
    ]);
    await expect(
      report.read(company.id, query, [person.id], 10, []),
    ).resolves.toMatchObject({ smsCosts: local.smsCosts });
    await expect(report.read(company.id, query, [], 10)).resolves.toMatchObject(
      { rows: [] },
    );
    await expect(
      report.read(unrelated.id, query, null, 10),
    ).resolves.toMatchObject({ rows: [] });
  });

  it('reminds about the frozen statutory due date while amounts remain outstanding', async () => {
    const [calendar] = await db.query<{ id: number }[]>(
      `INSERT INTO payroll_calendars
      (company_id, code, name, start_date, end_date, payment_day, cutoff_day, version)
      VALUES ($1, 'NOTIFICATION', 'Notification fixture', '2028-01-01', '2028-12-31', 26, 18, 1) RETURNING id`,
      [company.id],
    );
    const [period] = await db.query<{ id: number }[]>(
      `INSERT INTO payroll_periods
      (company_id, calendar_id, sequence, code, name, start_date, end_date, cutoff_date, payment_date, version)
      VALUES ($1, $2, 1, '2028-01', 'January 2028', '2028-01-01', '2028-01-31', '2028-01-18', '2028-01-26', 1)
      RETURNING id`,
      [company.id, calendar.id],
    );
    const line = {
      scheme_code: 'FIXTURE',
      version_id: 12,
      generates_liability: true,
      employee_amount: '10.00',
      employer_amount: '20.00',
      remittance_due_rule: { basis: 'PERIOD_END', type: 'NEXT_MONTH_END' },
    };
    const [run] = await db.query<{ id: number }[]>(
      `INSERT INTO payroll_runs
      (company_id, period_id, status, results, fingerprint, prepared_by, report_context)
      VALUES ($1, $2, 'LOCKED', $3::jsonb, 'fixture', $4, $5::jsonb) RETURNING id`,
      [
        company.id,
        period.id,
        JSON.stringify([{ currency: 'TZS', report: { statutory: [line] } }]),
        employee.id,
        JSON.stringify({
          period: { endDate: '2028-01-31', paymentDate: '2028-01-26' },
        }),
      ],
    );
    const sources = new NotificationSourcesService(db);
    const code = 'hr.payroll.statutory_remittance_due';
    const sourceId = `${period.id}:statutory:FIXTURE:12:TZS`;
    await expect(sources.read(company.id, code, {})).resolves.toMatchObject([
      { source_id: sourceId, due: '2028-02-29' },
    ]);
    await expect(sources.read(unrelated.id, code, {})).resolves.toEqual([]);
    await db.query(
      `INSERT INTO payroll_settlement_entries
      (company_id, run_id, target, currency, amount, kind, settlement_date, reference, recorded_by)
      VALUES ($1, $2, 'statutory:FIXTURE:12', 'TZS', 30, 'SETTLEMENT', '2028-02-29', 'Fixture', $3)`,
      [company.id, run.id, employee.id],
    );
    await expect(sources.read(company.id, code, { sourceId })).resolves.toEqual(
      [],
    );
  });

  it('separates calendar visibility, opt-in and message delivery and deduplicates an annual send', async () => {
    const policy = await settings.save(
      company.id,
      employee.id,
      BIRTHDAY_EVENT,
      {
        version: 0,
        enabled: true,
        channels: [NotificationChannelEnum.IN_APP],
        audience: 'EMPLOYEE',
        birthdayVisibilityEnabled: true,
        birthdayVisibility: 'COMPANY',
        slots: [{ offsetMinutes: 0 }],
      },
    );
    await expect(
      settings.save(company.id, employee.id, BIRTHDAY_EVENT, {
        ...policy.settings,
        enabled: true,
        version: 0,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(
      (await birthdays.calendar(company.id, colleague.id, 1, clock)).birthdays,
    ).toEqual([]);
    await settings.savePreferences(company.id, employee.id, {
      birthdayPublication: true,
    });
    expect(
      (await birthdays.calendar(company.id, colleague.id, 1, clock)).birthdays,
    ).toEqual([{ name: 'Example 1', month: 2, day: 29 }]);
    expect(
      (await birthdays.calendar(unrelated.id, outsider.id, 1, clock)).birthdays,
    ).toEqual([]);
    await Promise.all([automation.run(clock), automation.run(clock)]);
    await automation.run(clock);
    const queued = await db
      .getRepository(AppNotification)
      .findBy({ company_id: company.id, event_key: BIRTHDAY_EVENT });
    expect(queued).toHaveLength(1);
    expect(queued[0].receiver_company_user_id).toBe(employee.id);
    expect(queued[0].in_app_visible).toBe(false);

    await settings.savePreferences(company.id, employee.id, {
      birthdayGreetings: false,
      birthdayPublication: false,
    });
    await expect(
      eligibility.isCurrent(queued[0], NotificationChannelEnum.IN_APP),
    ).resolves.toBe(false);
    expect(
      (await birthdays.calendar(company.id, colleague.id, 1, clock)).birthdays,
    ).toEqual([]);
  });

  it('uses a single durable outbox row for concurrent publication and records signed provider receipts', async () => {
    const request = {
      company_id: company.id,
      receiver_company_user_id: employee.id,
      title: 'Review deadline',
      message: 'Open HRMS to review.',
      dedupe_key: 'receipt-test-' + key,
      channels: [NotificationChannelEnum.EMAIL],
    };
    const [first, second] = await Promise.all([
      orchestrator.create(request),
      orchestrator.create(request),
    ]);
    expect(first?.id).toBe(second?.id);
    expect(
      await db
        .getRepository(NotificationOutboxEvent)
        .countBy({ notificationId: first!.id }),
    ).toBe(1);
    const delivery = await db
      .getRepository(NotificationDelivery)
      .findOneByOrFail({ notificationId: first!.id });
    await db.getRepository(NotificationDelivery).update(delivery.id, {
      status: NotificationDeliveryStatusEnum.ACCEPTED,
      providerMessageId: 'provider-' + key,
      acceptedAt: new Date(),
    });
    const secret = 'unit-test-only-notification-receipt-secret';
    const evidence = new NotificationDeliveryEvidenceService(
      db,
      new ConfigService({
        NOTIFICATION_EMAIL_RECEIPT_SECRET: secret,
      }),
    );
    const receipt = {
      companyId: company.id,
      eventId: 'event-' + key,
      reference: 'provider-' + key,
      status: 'DELIVERED' as const,
    };
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret)
      .update(notificationReceiptPayload('email', timestamp, receipt))
      .digest('hex');
    await expect(
      evidence.acceptReceipt('email', timestamp, '0'.repeat(64), receipt),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await Promise.all([
      evidence.acceptReceipt('email', timestamp, signature, receipt),
      evidence.acceptReceipt('email', timestamp, signature, receipt),
    ]);
    const accepted = await db
      .getRepository(NotificationDelivery)
      .findOneByOrFail({ id: delivery.id });
    expect(accepted.status).toBe(NotificationDeliveryStatusEnum.DELIVERED);
    expect(accepted.deliveredAt).toBeInstanceOf(Date);
    expect(
      await db.query(
        'SELECT event_id FROM notification_provider_receipts WHERE delivery_id = $1',
        [delivery.id],
      ),
    ).toHaveLength(1);
  });

  it('requires explicit linked companies and permission to show and send group birthdays', async () => {
    const source = (await settings.find(company.id, BIRTHDAY_EVENT))!;
    await settings.updateGroup(company.id, 'test-' + key, employee.user_id);
    await settings.updateGroup(unrelated.id, 'test-' + key, employee.user_id);
    const outbound = await settings.save(
      company.id,
      employee.id,
      BIRTHDAY_EVENT,
      {
        ...source.settings,
        version: source.version,
        enabled: true,
        audience: 'GROUP',
        birthdayVisibility: 'GROUP',
      },
    );
    await settings.save(unrelated.id, outsider.id, BIRTHDAY_EVENT, {
      version: 0,
      enabled: false,
      channels: [NotificationChannelEnum.IN_APP],
      audience: 'EMPLOYEE',
      slots: [{ offsetMinutes: 0 }],
      acceptGroupBirthdayVisibility: true,
      acceptGroupBirthdays: true,
    });
    await settings.savePreferences(company.id, employee.id, {
      birthdayPublication: true,
    });
    await settings.savePreferences(unrelated.id, outsider.id, {
      birthdayAnnouncements: true,
    });
    expect(
      (await birthdays.calendar(unrelated.id, outsider.id, 1, clock)).birthdays,
    ).toEqual([{ name: 'Example 1', day: 29, month: 2 }]);
    const [subject] = await birthdays.listEligible(company.id, {
      asOf: '2028-02-29',
    });
    expect(
      await birthdays.destinations(outbound, subject, 'GROUP'),
    ).toContainEqual({
      companyId: unrelated.id,
      memberId: outsider.id,
    });
    const isQueuedBirthdayEligible = () =>
      birthdays.isEligible(
        outbound,
        String(subject.id),
        '2028:2028-02-29',
        outsider.id,
        unrelated.id,
        'GROUP',
        clock,
      );
    await expect(isQueuedBirthdayEligible()).resolves.toBe(true);
    await db
      .getRepository(Employee)
      .update(subject.id, { exit_date: '2028-02-28' });
    try {
      await expect(isQueuedBirthdayEligible()).resolves.toBe(false);
    } finally {
      await db.getRepository(Employee).update(subject.id, { exit_date: null });
    }
    await settings.updateGroup(unrelated.id, null, employee.user_id);
    expect(
      (await birthdays.calendar(unrelated.id, outsider.id, 1, clock)).birthdays,
    ).toEqual([]);
    expect(
      await birthdays.destinations(outbound, subject, 'GROUP'),
    ).not.toContainEqual({
      companyId: unrelated.id,
      memberId: outsider.id,
    });
  });

  it('rejects undeclared template placeholders and restores a template as a new version', async () => {
    const code = 'test-template-' + key;
    await expect(
      configuration.createTemplate(company.id, {
        template_code: code,
        title: 'Invalid {{date_of_birth}}',
        system_message: 'Example',
      }),
    ).rejects.toThrow('placeholder');
    const initial = await configuration.createTemplate(company.id, {
      template_code: code,
      title: 'First',
      system_message: 'Example',
    });
    await configuration.updateTemplate(company.id, initial.id, {
      title: 'Second',
    });
    expect(
      (await configuration.templateVersions(company.id, initial.id)).map(
        (row) => row.version,
      ),
    ).toEqual([2, 1]);
    await configuration.restoreTemplate(company.id, initial.id, 1);
    expect(
      (await configuration.getTemplate(company.id, initial.id)).title,
    ).toBe('First');
    expect(
      (await configuration.templateVersions(company.id, initial.id)).map(
        (row) => row.version,
      ),
    ).toEqual([3, 2, 1]);
  });
});
