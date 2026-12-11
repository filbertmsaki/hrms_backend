import { isInternalNotificationPath } from '../notification-action-path';
import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import {
  addDaysToDateOnly,
  formatDateInTimeZone,
} from '../../hr/shared/hr.utils';
import { NotificationOrchestratorService } from '../notification-orchestrator.service';
import { NotificationCategoryEnum } from '../enums/notification-category.enum';
import { NotificationPriorityEnum } from '../enums/notification-priority.enum';
import type { NotificationScheduleSlotDto } from './notification-automation.dto';
import { NotificationAudiencesService } from './notification-audiences.service';
import {
  birthdayWhileEmployed,
  NotificationBirthdaysService,
} from './notification-birthdays.service';
import {
  AutomationPolicy,
  BIRTHDAY_EVENT,
  NotificationAutomationSettingsService,
  policyIsInEffect,
} from './notification-automation-settings.service';
import {
  birthdayInYear,
  isDuringQuietTime,
  notificationOccurrenceTime,
  validNotificationTimezone,
} from './notification-calendar';
import {
  NotificationSourcesService,
  STALE_NOTIFICATION_SOURCE,
  notificationSourceDefinition,
} from './notification-sources.service';

const DEFAULT_CATCH_UP_MINUTES = 24 * 60;

type ScheduledSource = {
  sourceId: string;
  revision: string;
  due: string;
  entityType: string;
  reference: string;
  title: string;
  message: string;
  module: string;
};

type Holiday = {
  date: string;
  is_recurring: boolean;
  branch_id: number | null;
};

const isInPlanningWindow = (
  planned: Date,
  now: Date,
  policy: AutomationPolicy,
) =>
  planned <= new Date(now.getTime() + 24 * 60 * 60_000) &&
  planned >
    new Date(
      now.getTime() -
        (policy.settings.catchUpMinutes ?? DEFAULT_CATCH_UP_MINUTES) * 60_000,
    ) &&
  (!policy.settings.effectiveFrom ||
    planned >= new Date(policy.settings.effectiveFrom));

@Injectable()
export class NotificationAutomationService {
  private readonly logger = new Logger(NotificationAutomationService.name);

  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly locks: PostgresAdvisoryLockService,
    private readonly settings: NotificationAutomationSettingsService,
    private readonly sources: NotificationSourcesService,
    private readonly audiences: NotificationAudiencesService,
    private readonly birthdays: NotificationBirthdaysService,
    private readonly orchestrator: NotificationOrchestratorService,
  ) {}

  @Interval(60_000)
  async run(now = new Date()) {
    await this.database.query(
      `
      UPDATE notification_occurrences o
      SET state = 'CANCELLED', cancelled_at = $1, cancellation_reason = 'The source or policy changed or the delivery window expired'
      FROM notification_automation_policies p
      WHERE o.company_id = p.company_id AND o.event_code = p.event_code AND o.state = 'PENDING'
        AND o.scheduled_at < $1::timestamptz - make_interval(mins => COALESCE((p.settings->>'catchUpMinutes')::int, $2))
    `,
      [now, DEFAULT_CATCH_UP_MINUTES],
    );
    const policies = await this.database.query<AutomationPolicy[]>(`
      SELECT p.* FROM notification_automation_policies p
      JOIN companies c ON c.id = p.company_id AND lower(c.status) = 'active'
      WHERE p.enabled ORDER BY p.company_id, p.event_code
    `);
    for (const policy of policies) {
      if (!policyIsInEffect(policy, now)) continue;
      try {
        await this.locks.runWithLock(
          'notification-policy:' + policy.company_id + ':' + policy.event_code,
          () => this.runPolicy(policy, now),
        );
      } catch {
        this.logger.warn(
          'Scheduled notification scan failed for ' +
            policy.event_code +
            ' in company ' +
            policy.company_id,
        );
      }
    }
  }

  private async runPolicy(policy: AutomationPolicy, now: Date) {
    const zone = validNotificationTimezone(
      await this.settings.timezone(policy.company_id),
    );
    const holidays =
      policy.settings.calendar === 'WORKING'
        ? await this.database.query<Holiday[]>(
            `
          SELECT date::text, is_recurring, branch_id FROM attendance_holidays
          WHERE company_id = $1 AND NOT counts_as_working_day AND NOT is_provisional
        `,
            [policy.company_id],
          )
        : [];
    const holidayFor = (branch: number | null) => (day: string) =>
      holidays.some(
        (holiday) =>
          (holiday.branch_id === null || holiday.branch_id === branch) &&
          (holiday.is_recurring
            ? holiday.date.slice(5) === day.slice(5)
            : holiday.date === day),
      );
    const today = formatDateInTimeZone(now, zone);
    const slots = this.slots(policy);

    if (policy.event_code === BIRTHDAY_EVENT) {
      const year = Number(today.slice(0, 4));
      for (let afterId = 0; ; ) {
        const page = await this.birthdays.listEligible(policy.company_id, {
          afterId,
          asOf: today,
        });
        for (const employee of page) {
          for (const occurrenceYear of [year - 1, year, year + 1]) {
            const birthday = birthdayInYear(
              employee.month_day,
              occurrenceYear,
              policy.settings.leapDay,
            );
            if (!birthday || !birthdayWhileEmployed(employee, birthday))
              continue;
            for (const slot of slots) {
              const planned = notificationOccurrenceTime(
                birthday,
                zone,
                slot.offsetMinutes,
                policy.settings,
                holidayFor(employee.branch_id),
              );
              if (!isInPlanningWindow(planned, now, policy)) continue;
              const audience = slot.audience ?? policy.settings.audience;
              const members = await this.birthdays.destinations(
                policy,
                employee,
                audience,
                now,
              );
              for (const member of members) {
                const self =
                  member.memberId === employee.member_id &&
                  member.companyId === policy.company_id;
                await this.notify(
                  policy,
                  {
                    sourceId: String(employee.id),
                    revision: occurrenceYear + ':' + birthday,
                    due: birthday,
                    entityType: 'BIRTHDAY_OCCURRENCE',
                    title: self ? 'Happy birthday' : 'Employee birthday',
                    message: self
                      ? 'Wishing you a wonderful birthday!'
                      : 'Join us in wishing ' +
                        employee.name +
                        ' a happy birthday.',
                    module: 'employees',
                    reference: '',
                  },
                  slot,
                  planned,
                  member.memberId,
                  '/dashboard',
                  now,
                  zone,
                  { employee_name: employee.name },
                  member.companyId,
                );
              }
            }
          }
        }
        if (page.length < 500) break;
        afterId = page[page.length - 1].id;
      }
      return;
    }

    const definition = notificationSourceDefinition(policy.event_code);
    if (!definition) return;
    await this.sources.cancelStaleOccurrences(
      policy.company_id,
      policy.event_code,
      now,
    );
    const days = Math.ceil(
      Math.max(...slots.map((slot) => Math.abs(slot.offsetMinutes))) / 1440,
    );
    const workingDayMultiplier =
      policy.settings.calendar === 'WORKING'
        ? Math.ceil(
            7 / new Set(policy.settings.workingDays ?? [1, 2, 3, 4, 5]).size,
          ) + 1
        : 1;
    const range =
      (days + Math.ceil((policy.settings.slaMinutes ?? 0) / 1440)) *
        workingDayMultiplier +
      Math.ceil(
        (policy.settings.catchUpMinutes ?? DEFAULT_CATCH_UP_MINUTES) / 1440,
      ) +
      7;
    for (let afterId = ''; ; ) {
      const page = await this.sources.read(
        policy.company_id,
        policy.event_code,
        {
          firstDate: addDaysToDateOnly(today, -range),
          lastDate: addDaysToDateOnly(today, range),
          afterId,
        },
      );
      for (const source of page) {
        const employee = await this.audiences.employee(
          policy.company_id,
          source.employee_id,
        );
        if (source.employee_id && !employee) continue;
        const needsSla =
          policy.event_code === 'hr.task.overdue' && source.inferred_due;
        if (needsSla && !policy.settings.slaMinutes) continue;
        const actionRecord = definition.entityType === 'ACTION_ITEM';
        for (const slot of slots) {
          const holiday = holidayFor(employee?.branch_id ?? null);
          const due = needsSla
            ? notificationOccurrenceTime(
                source.due,
                zone,
                policy.settings.slaMinutes!,
                policy.settings,
                holiday,
              ).toISOString()
            : source.due;
          const planned = notificationOccurrenceTime(
            due,
            zone,
            slot.offsetMinutes,
            policy.settings,
            holiday,
          );
          if (!isInPlanningWindow(planned, now, policy)) continue;
          const audience = slot.audience ?? policy.settings.audience;
          const members = await this.audiences.resolve(
            policy.company_id,
            audience,
            employee,
            source.owner_id,
            policy.settings.companyMemberIds ?? [],
            definition.permission,
          );
          for (const member of members) {
            if (definition.excludeOwner && member === source.owner_id) continue;
            const isEmployee = member === employee?.member_id;
            const isActionOwner = actionRecord && member === source.owner_id;
            const sourceRoute =
              typeof definition.route === 'function'
                ? definition.route(source.source_id)
                : definition.route;
            const route = isActionOwner
              ? source.action_url
              : isEmployee && definition.employeeRoute
                ? definition.employeeRoute
                : sourceRoute;
            const reference = source.reference ?? source.source_id;
            await this.notify(
              policy,
              {
                sourceId: source.source_id,
                revision: source.revision,
                due,
                entityType: definition.entityType,
                title: definition.name,
                message: 'Open HRMS to review the activity and its deadline.',
                module: source.source_module ?? definition.module,
                reference,
              },
              slot,
              planned,
              member,
              route,
              now,
              zone,
            );
          }
        }
      }
      if (page.length < 500) break;
      afterId = page[page.length - 1].source_id;
    }
  }

  private slots(policy: AutomationPolicy): NotificationScheduleSlotDto[] {
    const { slots, repeatEveryMinutes, maximumOccurrences } = policy.settings;
    if (!repeatEveryMinutes) return slots;
    const first = slots[0];
    return Array.from({ length: maximumOccurrences ?? 1 }, (_, index) => ({
      ...first,
      offsetMinutes: first.offsetMinutes + index * repeatEveryMinutes,
    }));
  }

  private async notify(
    policy: AutomationPolicy,
    source: ScheduledSource,
    slot: NotificationScheduleSlotDto,
    planned: Date,
    recipient: number,
    path: string | null,
    now: Date,
    zone: string,
    variables: Record<string, unknown> = {},
    recipientCompanyId = policy.company_id,
  ) {
    const preference = await this.settings.preferences(
      recipientCompanyId,
      recipient,
    );
    const recipientZone =
      recipientCompanyId === policy.company_id
        ? zone
        : validNotificationTimezone(
            await this.settings.timezone(recipientCompanyId),
          );
    const deferred =
      planned > now ||
      isDuringQuietTime(
        now,
        recipientZone,
        preference.quietFrom,
        preference.quietTo,
      );
    const channels = policy.settings.channels.filter(
      (channel) =>
        !preference.allowedChannels ||
        preference.allowedChannels.includes(channel),
    );
    const fallback = policy.settings.fallbackChannel;
    const fallbackChannel =
      !fallback ||
      (preference.allowedChannels &&
        !preference.allowedChannels.includes(fallback))
        ? undefined
        : fallback;
    const audience = slot.audience ?? policy.settings.audience;
    await this.database.transaction(async (manager) => {
      const [row] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO notification_occurrences
          (company_id, event_code, member_id, source_id, source_revision, slot_key, scheduled_at, policy_version, recipient_company_id)
        SELECT $1::int, $2::varchar, $3::int, $4::varchar, $5::varchar, $6::varchar, $7::timestamptz, $8::int, $9::int
        WHERE EXISTS (SELECT 1 FROM notification_automation_policies
          WHERE company_id = $1 AND event_code = $2 AND version = $8 AND enabled)
        ON CONFLICT (company_id, event_code, member_id, source_id, source_revision, slot_key)
          DO UPDATE SET scheduled_at = EXCLUDED.scheduled_at, policy_version = EXCLUDED.policy_version,
            state = 'PENDING', cancelled_at = NULL, cancellation_reason = NULL
          WHERE notification_occurrences.state = 'PENDING'
            OR (notification_occurrences.state = 'CANCELLED' AND notification_occurrences.cancellation_reason = $10
              AND notification_occurrences.notification_id IS NULL)
        RETURNING id
      `,
        [
          policy.company_id,
          policy.event_code,
          recipient,
          source.sourceId,
          source.revision,
          String(slot.offsetMinutes),
          planned,
          policy.version,
          recipientCompanyId,
          STALE_NOTIFICATION_SOURCE,
        ],
      );
      if (!row) return;
      if (deferred) return;
      if (!channels.length) {
        await manager.query(
          "UPDATE notification_occurrences SET state = 'SUPPRESSED' WHERE id = $1",
          [row.id],
        );
        return;
      }
      const isSafePath = path && isInternalNotificationPath(path);
      const swahili = preference.language === 'sw';
      const birthday = policy.event_code === BIRTHDAY_EVENT;
      const delivery = await this.orchestrator.create(
        {
          company_id: recipientCompanyId,
          receiver_company_user_id: recipient,
          type: policy.event_code.toUpperCase().replace(/\./g, '_'),
          event_key: policy.event_code,
          recipient_type: audience,
          managed_occurrence_id: row.id,
          category: NotificationCategoryEnum.HR,
          priority: policy.settings.priority ?? NotificationPriorityEnum.MEDIUM,
          title: swahili
            ? birthday
              ? 'Siku ya kuzaliwa'
              : 'Kikumbusho cha HRMS'
            : source.title,
          message: swahili
            ? birthday
              ? 'Heri ya siku ya kuzaliwa!'
              : 'Fungua HRMS ili uhakiki shughuli na tarehe yake.'
            : source.message,
          related_module: source.module,
          entity_type: source.entityType,
          entity_id: source.sourceId,
          action_url: isSafePath ? path : '/dashboard',
          channels,
          fallback_channel: fallbackChannel,
          use_company_smtp:
            policy.settings.useCompanySmtp &&
            recipientCompanyId === policy.company_id,
          template_code:
            recipientCompanyId === policy.company_id
              ? (policy.settings.templateCode ?? null)
              : null,
          payload: {
            ...variables,
            due_date: source.due,
            reference: source.reference,
          },
          metadata: {
            escalation: audience !== policy.settings.audience,
            delivery_window_ends_at: new Date(
              planned.getTime() +
                (policy.settings.catchUpMinutes ?? DEFAULT_CATCH_UP_MINUTES) *
                  60_000,
            ).toISOString(),
          },
          dedupe_key: 'automation-occurrence:' + row.id,
        },
        manager,
      );
      await manager.query(
        'UPDATE notification_occurrences SET notification_id = $2, state = $3 WHERE id = $1',
        [row.id, delivery?.id ?? null, delivery ? 'QUEUED' : 'SUPPRESSED'],
      );
    });
  }
}
