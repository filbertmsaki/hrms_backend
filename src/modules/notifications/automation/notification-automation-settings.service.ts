import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { NotificationConfigurationService } from '../notification-configuration.service';
import {
  AUDIENCES,
  NotificationAutomationPolicyDto,
  UpdateNotificationAutomationPreferencesDto,
} from './notification-automation.dto';
import {
  notificationSourceDefinition,
  NOTIFICATION_SOURCES,
} from './notification-sources.service';

export const BIRTHDAY_EVENT = 'hr.employee.birthday';
export type AutomationConfig = Omit<
  NotificationAutomationPolicyDto,
  'version' | 'enabled'
>;
export type AutomationPolicy = {
  company_id: number;
  event_code: string;
  version: number;
  enabled: boolean;
  settings: AutomationConfig;
  updated_at: Date;
  inherited_group_key?: string | null;
};
type GroupPolicy = Omit<
  AutomationPolicy,
  'company_id' | 'inherited_group_key'
> & { group_key: string };
export type AutomationPreferences = UpdateNotificationAutomationPreferencesDto;
export type CompanyTimeZone = { company_id: number; time_zone: string | null };

@Injectable()
export class NotificationAutomationSettingsService {
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly configuration: NotificationConfigurationService,
  ) {}

  listEvents() {
    return [
      ...Object.entries(NOTIFICATION_SOURCES).map(([code, v]) => ({
        code,
        name: v.name,
        module: v.module,
        allowedAudiences: v.allowedAudiences,
        requiresDate: true,
      })),
      {
        code: BIRTHDAY_EVENT,
        name: 'Employee birthday',
        module: 'employees',
        allowedAudiences: AUDIENCES.filter((audience) => audience !== 'OWNER'),
        requiresDate: false,
      },
    ];
  }

  list(companyId: number) {
    return this.database.query<AutomationPolicy[]>(
      'SELECT * FROM notification_automation_policies WHERE company_id = $1 ORDER BY event_code',
      [companyId],
    );
  }

  async find(
    companyId: number,
    code: string,
  ): Promise<AutomationPolicy | null> {
    const [row] = await this.database.query<AutomationPolicy[]>(
      'SELECT * FROM notification_automation_policies WHERE company_id = $1 AND event_code = $2',
      [companyId, code],
    );
    return row ?? null;
  }

  private validatedSettings(
    code: string,
    dto: NotificationAutomationPolicyDto,
  ) {
    const definition = this.listEvents().find((event) => event.code === code);
    if (!definition)
      throw new NotFoundException('Notification event not found');
    const { version: _version, enabled: _enabled, ...settings } = dto;
    if (
      code === 'hr.task.overdue' &&
      settings.slots.some(({ offsetMinutes }) => offsetMinutes < 0)
    ) {
      throw new BadRequestException(
        'Overdue reminders must be scheduled at or after the deadline',
      );
    }
    if (
      settings.fallbackChannel &&
      settings.channels.includes(settings.fallbackChannel)
    ) {
      throw new BadRequestException(
        'Select a fallback channel outside the primary channels',
      );
    }
    const audiences = [
      settings.audience,
      ...settings.slots.flatMap((slot) => slot.audience ?? []),
    ];
    if (code === BIRTHDAY_EVENT && settings.birthdayVisibility)
      audiences.push(settings.birthdayVisibility);
    if (
      audiences.some(
        (audience) =>
          !definition.allowedAudiences.some((allowed) => allowed === audience),
      )
    ) {
      throw new BadRequestException(
        'A selected audience is not available for this event',
      );
    }
    if (
      settings.effectiveFrom &&
      settings.effectiveUntil &&
      new Date(settings.effectiveFrom) >= new Date(settings.effectiveUntil)
    ) {
      throw new BadRequestException('The policy end must be after its start');
    }
    if (settings.repeatEveryMinutes && settings.slots.length !== 1) {
      throw new BadRequestException(
        'Use a single starting slot when repeating a reminder',
      );
    }
    if (
      settings.repeatEveryMinutes &&
      Math.abs(
        settings.slots[0].offsetMinutes +
          settings.repeatEveryMinutes *
            ((settings.maximumOccurrences ?? 1) - 1),
      ) > 525600
    ) {
      throw new BadRequestException(
        'Repeated occurrences must fit within one year of the deadline',
      );
    }
    if (
      new Set(settings.slots.map((slot) => slot.offsetMinutes)).size !==
      settings.slots.length
    ) {
      throw new BadRequestException('Reminder offsets must be unique');
    }
    if (
      code === BIRTHDAY_EVENT &&
      (settings.slots.some((slot) => Math.abs(slot.offsetMinutes) > 43200) ||
        settings.repeatEveryMinutes)
    ) {
      throw new BadRequestException(
        'Birthday offsets must be within 30 days of the birthday',
      );
    }
    return { settings, audiences };
  }

  async save(
    companyId: number,
    memberId: number,
    code: string,
    dto: NotificationAutomationPolicyDto,
  ) {
    const { version, enabled } = dto;
    const { settings, audiences } = this.validatedSettings(code, dto);
    if (audiences.includes('CUSTOM')) {
      const ids = [...new Set(settings.companyMemberIds ?? [])];
      if (!ids.length)
        throw new BadRequestException(
          'Choose at least one authorized recipient',
        );
      const allowed = await this.database.query<{ id: number }[]>(
        "SELECT id FROM company_users WHERE company_id = $1 AND status = 'active' AND id = ANY($2::int[])",
        [companyId, ids],
      );
      if (allowed.length !== ids.length)
        throw new BadRequestException(
          'Every recipient must be active in this company',
        );
    }
    if (audiences.includes('GROUP') && !(await this.groupKey(companyId))) {
      throw new BadRequestException(
        'This company has no authorized notification group',
      );
    }
    if (settings.templateCode) {
      const template = await this.configuration.renderTemplate(
        companyId,
        settings.templateCode,
        {},
      );
      if (!template)
        throw new BadRequestException(
          'The template must be active in this company',
        );
    }

    return this.database.transaction(async (manager) => {
      await this.lockGroupPolicyChanges(manager);
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [JSON.stringify(['automation-policy', companyId, code])],
      );
      const [current] = await manager.query<{ version: number }[]>(
        'SELECT version FROM notification_automation_policies WHERE company_id = $1 AND event_code = $2',
        [companyId, code],
      );
      if ((current?.version ?? 0) !== version) {
        throw new ConflictException(
          'The policy changed. Refresh and try again',
        );
      }
      const [row] = await manager.query<AutomationPolicy[]>(
        `
        INSERT INTO notification_automation_policies
          (company_id, event_code, version, enabled, settings, updated_by)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6)
        ON CONFLICT (company_id, event_code) DO UPDATE SET
          version = EXCLUDED.version, enabled = EXCLUDED.enabled,
          settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by, updated_at = now(), inherited_group_key = NULL
        RETURNING *
      `,
        [
          companyId,
          code,
          version + 1,
          enabled,
          JSON.stringify(settings),
          memberId,
        ],
      );
      await manager.query(
        `
        INSERT INTO notification_automation_policy_history
        SELECT * FROM notification_automation_policies WHERE company_id = $1 AND event_code = $2
      `,
        [companyId, code],
      );
      return row;
    });
  }

  history(companyId: number, code: string) {
    return this.database.query<AutomationPolicy[]>(
      `
      SELECT * FROM notification_automation_policy_history
      WHERE company_id = $1 AND event_code = $2 ORDER BY version DESC LIMIT 100
    `,
      [companyId, code],
    );
  }

  async preferences(
    companyId: number,
    memberId: number,
  ): Promise<AutomationPreferences> {
    const [row] = await this.database.query<
      { settings: AutomationPreferences }[]
    >(
      `
      SELECT settings FROM notification_automation_preferences WHERE company_id = $1 AND member_id = $2
    `,
      [companyId, memberId],
    );
    return row?.settings ?? {};
  }

  async savePreferences(
    companyId: number,
    memberId: number,
    patch: AutomationPreferences,
  ) {
    const [row] = await this.database.query<
      { settings: AutomationPreferences }[]
    >(
      `
      INSERT INTO notification_automation_preferences (company_id, member_id, settings)
      SELECT company_id, id, $3::jsonb FROM company_users
      WHERE company_id = $1 AND id = $2 AND status = 'active'
      ON CONFLICT (company_id, member_id) DO UPDATE
        SET settings = notification_automation_preferences.settings || excluded.settings,
            updated_at = now()
      RETURNING settings
    `,
      [companyId, memberId, JSON.stringify(patch)],
    );
    if (!row) throw new NotFoundException('Active company membership required');
    return row.settings;
  }

  async timezone(companyId: number): Promise<string | null> {
    const [row] = await this.database.query<CompanyTimeZone[]>(
      "SELECT id AS company_id, metadata->>'timezone' AS time_zone FROM companies WHERE id = $1",
      [companyId],
    );
    return row?.time_zone ?? null;
  }

  async groupKey(companyId: number): Promise<string | null> {
    const [row] = await this.database.query<{ group_key: string }[]>(
      'SELECT group_key FROM notification_company_groups WHERE company_id = $1',
      [companyId],
    );
    return row?.group_key ?? null;
  }

  async groupBirthdayPolicies(companyId: number) {
    return this.database.query<AutomationPolicy[]>(
      `
      SELECT p.* FROM notification_company_groups source
      JOIN notification_company_groups peer ON peer.group_key = source.group_key AND peer.company_id <> source.company_id
      JOIN companies c ON c.id = peer.company_id AND lower(c.status) = 'active'
      JOIN notification_automation_policies p ON p.company_id = peer.company_id AND p.event_code = $2
      WHERE source.company_id = $1
    `,
      [companyId, BIRTHDAY_EVENT],
    );
  }

  listGroups() {
    return this.database.query<
      { company_id: number; name: string; group_key: string | null }[]
    >(`
      SELECT c.id company_id, c.name, g.group_key FROM companies c
      LEFT JOIN notification_company_groups g ON g.company_id = c.id
      WHERE lower(c.status) = 'active' ORDER BY c.name, c.id
    `);
  }

  updateGroup(companyId: number, groupKey: string | null, actorId: number) {
    if (groupKey !== null && !/^[a-z0-9][a-z0-9-]{0,47}$/.test(groupKey)) {
      throw new BadRequestException(
        'Enter a group key with lowercase letters, digits or hyphens',
      );
    }
    return this.database.transaction(async (manager) => {
      await this.lockGroupPolicyChanges(manager);
      const [company] = await manager.query<{ id: number }[]>(
        "SELECT id FROM companies WHERE id = $1 AND lower(status) = 'active' FOR UPDATE",
        [companyId],
      );
      if (!company) throw new NotFoundException('Active company not found');
      const [previous] = await manager.query<{ group_key: string }[]>(
        'SELECT group_key FROM notification_company_groups WHERE company_id = $1',
        [companyId],
      );
      if ((previous?.group_key ?? null) === groupKey)
        return { company_id: companyId, group_key: groupKey };
      await manager.query(
        `DELETE FROM notification_group_reporting_grants gr USING company_users cu
        WHERE cu.id = gr.member_id AND cu.company_id = $1`,
        [companyId],
      );
      if (groupKey) {
        await manager.query(
          `
          INSERT INTO notification_company_groups(company_id, group_key, assigned_by_user_id)
          VALUES ($1, $2, $3) ON CONFLICT (company_id) DO UPDATE
           SET group_key = EXCLUDED.group_key, assigned_by_user_id = EXCLUDED.assigned_by_user_id, updated_at = now()
        `,
          [companyId, groupKey, actorId],
        );
      } else {
        await manager.query(
          'DELETE FROM notification_company_groups WHERE company_id = $1',
          [companyId],
        );
      }
      await manager.query(
        `
        INSERT INTO notification_company_group_audit(company_id, previous_group_key, new_group_key, actor_user_id)
        VALUES ($1, $2, $3, $4)
      `,
        [companyId, previous?.group_key ?? null, groupKey, actorId],
      );
      await manager.query(
        `WITH changed AS (
        UPDATE notification_automation_policies p SET enabled = false, version = p.version + 1, updated_at = now()
        WHERE p.company_id = $1 AND p.inherited_group_key IS NOT NULL AND p.enabled
          AND NOT EXISTS (SELECT 1 FROM notification_group_policy_defaults d WHERE d.group_key = $2 AND d.event_code = p.event_code)
        RETURNING p.*
      ) INSERT INTO notification_automation_policy_history SELECT * FROM changed`,
        [companyId, groupKey],
      );
      if (groupKey) await this.copyGroupDefaults(manager, groupKey, companyId);
      return { company_id: companyId, group_key: groupKey };
    });
  }

  async isManaged(companyId: number, code: string): Promise<boolean> {
    const row = await this.find(companyId, code);
    if (
      row?.inherited_group_key &&
      row.inherited_group_key !== (await this.groupKey(companyId))
    )
      return false;
    return !!row && policyIsInEffect({ ...row, enabled: true }, new Date());
  }

  groupPolicies(groupKey: string) {
    return this.database.query<GroupPolicy[]>(
      `SELECT * FROM notification_group_policy_defaults
      WHERE group_key = $1 ORDER BY event_code`,
      [groupKey],
    );
  }

  async companyGroupEvents(companyId: number) {
    const groupKey = await this.groupKey(companyId);
    if (!groupKey) return [];
    return (await this.groupPolicies(groupKey)).map(
      (policy) => policy.event_code,
    );
  }

  groupReportingMembers(groupKey: string) {
    return this.database.query<
      { member_id: number; name: string; company: string; granted: boolean }[]
    >(
      `
      SELECT cu.id member_id, concat_ws(' ', u.first_name, u.last_name) name, c.name company, gr.member_id IS NOT NULL granted
      FROM notification_company_groups g JOIN companies c ON c.id = g.company_id AND lower(c.status) = 'active'
      JOIN company_users cu ON cu.company_id = g.company_id AND cu.status = 'active'
      JOIN users u ON u.id = cu.user_id AND u.status = 'active'
      LEFT JOIN notification_group_reporting_grants gr ON gr.group_key = g.group_key AND gr.member_id = cu.id
      WHERE g.group_key = $1 ORDER BY company, name, cu.id`,
      [groupKey],
    );
  }

  async updateGroupReportingGrant(
    groupKey: string,
    memberId: number,
    enabled: boolean,
    userId: number,
  ) {
    return this.database.transaction(async (manager) => {
      await this.lockGroupPolicyChanges(manager);
      if (enabled) {
        const [membership] = await manager.query<{ id: number }[]>(
          `SELECT cu.id FROM company_users cu
          JOIN notification_company_groups g ON g.company_id = cu.company_id
          WHERE g.group_key = $1 AND cu.id = $2 AND cu.status = 'active'`,
          [groupKey, memberId],
        );
        if (!membership)
          throw new NotFoundException(
            'Active membership in this company group not found',
          );
        await manager.query(
          `INSERT INTO notification_group_reporting_grants (group_key, member_id, granted_by_user_id)
          VALUES ($1, $2, $3) ON CONFLICT (group_key, member_id) DO NOTHING`,
          [groupKey, memberId, userId],
        );
      } else {
        await manager.query(
          'DELETE FROM notification_group_reporting_grants WHERE group_key = $1 AND member_id = $2',
          [groupKey, memberId],
        );
      }
      return { member_id: memberId, granted: enabled };
    });
  }

  async saveGroupPolicy(
    groupKey: string,
    code: string,
    dto: NotificationAutomationPolicyDto,
    userId: number,
  ) {
    const { settings, audiences } = this.validatedSettings(code, dto);
    if (
      audiences.some(
        (audience) => audience === 'CUSTOM' || audience === 'GROUP',
      ) ||
      settings.companyMemberIds?.length ||
      settings.templateCode ||
      settings.acceptGroupBirthdays ||
      settings.acceptGroupBirthdayVisibility
    ) {
      throw new BadRequestException(
        'Configure company-specific recipients, templates and cross-company birthday sharing in each company',
      );
    }
    return this.database.transaction(async (manager) => {
      await this.lockGroupPolicyChanges(manager);
      const [group] = await manager.query<{ group_key: string }[]>(
        'SELECT group_key FROM notification_company_groups WHERE group_key = $1 LIMIT 1',
        [groupKey],
      );
      if (!group) throw new NotFoundException('Company group not found');
      const [current] = await manager.query<{ version: number }[]>(
        `SELECT version FROM notification_group_policy_defaults
        WHERE group_key = $1 AND event_code = $2`,
        [groupKey, code],
      );
      if ((current?.version ?? 0) !== dto.version)
        throw new ConflictException(
          'The group policy changed. Refresh and try again',
        );
      const [policy] = await manager.query<GroupPolicy[]>(
        `INSERT INTO notification_group_policy_defaults
        (group_key, event_code, version, enabled, settings, updated_by_user_id)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6)
        ON CONFLICT (group_key, event_code) DO UPDATE SET version = EXCLUDED.version, enabled = EXCLUDED.enabled,
          settings = EXCLUDED.settings, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()
        RETURNING *`,
        [
          groupKey,
          code,
          dto.version + 1,
          dto.enabled,
          JSON.stringify(settings),
          userId,
        ],
      );
      await manager.query(
        `INSERT INTO notification_group_policy_history SELECT * FROM notification_group_policy_defaults
        WHERE group_key = $1 AND event_code = $2`,
        [groupKey, code],
      );
      await this.copyGroupDefaults(manager, groupKey);
      return policy;
    });
  }

  async inheritGroupPolicy(
    companyId: number,
    code: string,
    expectedVersion: number,
  ) {
    return this.database.transaction(async (manager) => {
      await this.lockGroupPolicyChanges(manager);
      const [row] = await manager.query<
        { version: number; group_key: string; has_default: boolean }[]
      >(
        `
        SELECT COALESCE(p.version, 0) version, g.group_key, d.event_code IS NOT NULL has_default
        FROM notification_company_groups g
        LEFT JOIN notification_automation_policies p ON p.company_id = g.company_id AND p.event_code = $2
        LEFT JOIN notification_group_policy_defaults d ON d.group_key = g.group_key AND d.event_code = $2
        WHERE g.company_id = $1`,
        [companyId, code],
      );
      if (!row?.has_default)
        throw new NotFoundException('This event has no group default');
      if (row.version !== expectedVersion)
        throw new ConflictException(
          'The policy changed. Refresh and try again',
        );
      await this.copyGroupDefaults(manager, row.group_key, companyId, code);
      const [policy] = await manager.query<AutomationPolicy[]>(
        `SELECT * FROM notification_automation_policies
        WHERE company_id = $1 AND event_code = $2`,
        [companyId, code],
      );
      return policy;
    });
  }

  private lockGroupPolicyChanges(manager: EntityManager) {
    return manager.query('SELECT pg_advisory_xact_lock(518134031)');
  }

  private copyGroupDefaults(
    manager: EntityManager,
    groupKey: string,
    companyId?: number,
    eventCode?: string,
  ) {
    return manager.query(
      `WITH changed AS (
      INSERT INTO notification_automation_policies AS p (company_id, event_code, version, enabled, settings, inherited_group_key)
      SELECT g.company_id, d.event_code, 1, d.enabled, d.settings, g.group_key
      FROM notification_company_groups g JOIN notification_group_policy_defaults d ON d.group_key = g.group_key
      WHERE g.group_key = $1 AND ($2::int IS NULL OR g.company_id = $2) AND ($3::varchar IS NULL OR d.event_code = $3)
      ON CONFLICT (company_id, event_code) DO UPDATE SET version = p.version + 1, enabled = EXCLUDED.enabled,
        settings = EXCLUDED.settings, updated_at = now(), updated_by = NULL, inherited_group_key = EXCLUDED.inherited_group_key
      WHERE ($3::varchar IS NOT NULL OR p.inherited_group_key IS NOT NULL)
        AND (p.inherited_group_key, p.enabled, p.settings) IS DISTINCT FROM (EXCLUDED.inherited_group_key, EXCLUDED.enabled, EXCLUDED.settings)
      RETURNING p.*
    ) INSERT INTO notification_automation_policy_history SELECT * FROM changed`,
      [groupKey, companyId ?? null, eventCode ?? null],
    );
  }
}

export function policyIsInEffect(policy: AutomationPolicy, now: Date): boolean {
  return (
    policy.enabled &&
    (!policy.settings.effectiveFrom ||
      new Date(policy.settings.effectiveFrom) <= now) &&
    (!policy.settings.effectiveUntil ||
      new Date(policy.settings.effectiveUntil) > now)
  );
}
