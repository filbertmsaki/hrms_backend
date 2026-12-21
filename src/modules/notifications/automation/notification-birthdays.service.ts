import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import {
  addDaysToDateOnly,
  formatDateInTimeZone,
} from '../../hr/shared/hr.utils';
import {
  AutomationPolicy,
  BIRTHDAY_EVENT,
  NotificationAutomationSettingsService,
  policyIsInEffect,
} from './notification-automation-settings.service';
import {
  NotificationAudiencesService,
  EmployeeAudience,
} from './notification-audiences.service';
import {
  birthdayInYear,
  validNotificationTimezone,
} from './notification-calendar';
import type { NotificationAudience } from './notification-automation.dto';
import { NotificationChannelEnum } from '../enums/notification-channel.enum';
import { NotificationCategoryEnum } from '../enums/notification-category.enum';
import type { CreateNotificationInput } from '../notification-orchestrator.service';

export type BirthdayEmployee = EmployeeAudience & {
  name: string;
  month_day: string;
  hire_date: string | null;
  exit_date: string | null;
  publication: boolean;
  greetings: boolean;
};

export function birthdayWhileEmployed(
  employee: BirthdayEmployee,
  date: string,
) {
  return (
    (!employee.hire_date || date >= employee.hire_date) &&
    (!employee.exit_date || date <= employee.exit_date)
  );
}

@Injectable()
export class NotificationBirthdaysService {
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly settings: NotificationAutomationSettingsService,
    private readonly audiences: NotificationAudiencesService,
  ) {}

  listEligible(
    companyId: number,
    options: { asOf: string; employeeId?: number; afterId?: number },
  ) {
    return this.database.query<BirthdayEmployee[]>(
      `
      SELECT e.id, e.company_user_id AS member_id, m.company_user_id AS manager_id,
        e.primary_branch_id AS branch_id, e.primary_department_id AS department_id,
        concat_ws(' ', COALESCE(NULLIF(e.preferred_name, ''), e.first_name), e.last_name) name,
        to_char(e.date_of_birth,'MM-DD') month_day,
        e.hire_date::text, e.exit_date::text,
        (p.settings->'birthdayPublication') IS NOT DISTINCT FROM 'true'::jsonb publication,
        (p.settings->'birthdayGreetings') IS DISTINCT FROM 'false'::jsonb greetings
      FROM employees e
      JOIN company_users c ON c.company_id = e.company_id AND c.id = e.company_user_id AND c.status = 'active'
      LEFT JOIN employees m ON m.company_id = e.company_id AND m.id = e.reports_to AND m.employment_status = 'active'
      LEFT JOIN notification_automation_preferences p ON p.company_id = e.company_id AND p.member_id = e.company_user_id
      WHERE e.company_id = $1 AND e.employment_status = 'active' AND e.date_of_birth IS NOT NULL
        AND ($2::int IS NULL OR e.id = $2) AND e.id > $3
        AND (e.hire_date IS NULL OR e.hire_date <= $4::date)
        AND (e.exit_date IS NULL OR e.exit_date >= $4::date)
      ORDER BY e.id LIMIT 500
    `,
      [
        companyId,
        options.employeeId ?? null,
        options.afterId ?? 0,
        options.asOf,
      ],
    );
  }

  async recipients(
    policy: AutomationPolicy,
    subject: BirthdayEmployee,
    audience: NotificationAudience,
  ) {
    if (
      !subject.publication &&
      audience !== 'EMPLOYEE' &&
      !audience.startsWith('EMPLOYEE_')
    ) {
      return [];
    }
    const members = await this.audiences.resolve(
      policy.company_id,
      audience,
      subject,
      null,
      policy.settings.companyMemberIds ?? [],
    );
    if (!members.length) return [];
    const optedIn = await this.database.query<{ member_id: number }[]>(
      `
      SELECT member_id FROM notification_automation_preferences
      WHERE company_id = $1 AND member_id = ANY($2::int[])
        AND settings->'birthdayAnnouncements' = 'true'::jsonb
    `,
      [policy.company_id, members],
    );
    const subscriptions = new Set(optedIn.map((row) => row.member_id));
    return members.filter((member) =>
      member === subject.member_id
        ? subject.greetings
        : subject.publication && subscriptions.has(member),
    );
  }

  async destinations(
    policy: AutomationPolicy,
    subject: BirthdayEmployee,
    audience: NotificationAudience,
    now = new Date(),
  ) {
    if (audience !== 'GROUP') {
      return (await this.recipients(policy, subject, audience)).map(
        (memberId) => ({
          companyId: policy.company_id,
          memberId,
        }),
      );
    }
    if (
      !subject.publication ||
      !(await this.settings.groupKey(policy.company_id))
    )
      return [];
    const own = await this.recipients(policy, subject, 'COMPANY');
    const destinations = own.map((memberId) => ({
      companyId: policy.company_id,
      memberId,
    }));
    const peers = await this.settings.groupBirthdayPolicies(policy.company_id);
    for (const peer of peers) {
      if (
        !peer.settings.acceptGroupBirthdays ||
        !policyIsInEffect({ ...peer, enabled: true }, now)
      )
        continue;
      const subscribers = await this.database.query<{ member_id: number }[]>(
        `
        SELECT cu.id member_id FROM company_users cu
        JOIN employees e ON e.company_id = cu.company_id AND e.company_user_id = cu.id
        JOIN notification_automation_preferences p ON p.company_id = cu.company_id AND p.member_id = cu.id
        WHERE cu.company_id = $1 AND cu.status = 'active' AND e.employment_status = 'active'
          AND p.settings->'birthdayAnnouncements' = 'true'::jsonb
      `,
        [peer.company_id],
      );
      destinations.push(
        ...subscribers.map((row) => ({
          companyId: peer.company_id,
          memberId: row.member_id,
        })),
      );
    }
    return destinations;
  }

  async calendar(
    companyId: number,
    memberId: number,
    days: number,
    now = new Date(),
  ) {
    const policy = await this.settings.find(companyId, BIRTHDAY_EVENT);
    if (!policy || !policyIsInEffect({ ...policy, enabled: true }, now)) {
      return { enabled: false, birthdays: [] };
    }
    const localVisibility = policy.settings.birthdayVisibilityEnabled
      ? (policy.settings.birthdayVisibility ?? 'EMPLOYEE')
      : null;
    const peers = policy.settings.acceptGroupBirthdayVisibility
      ? (await this.settings.groupBirthdayPolicies(companyId)).filter(
          (peer) =>
            peer.settings.birthdayVisibilityEnabled &&
            peer.settings.birthdayVisibility === 'GROUP' &&
            policyIsInEffect({ ...peer, enabled: true }, now),
        )
      : [];
    if (!localVisibility && !policy.settings.acceptGroupBirthdayVisibility) {
      return { enabled: false, birthdays: [] };
    }
    const timezone = validNotificationTimezone(
      await this.settings.timezone(companyId),
    );
    const start = formatDateInTimeZone(now, timezone);
    const end = addDaysToDateOnly(start, days - 1);
    const year = Number(start.slice(0, 4));
    const birthdays: {
      name: string;
      day: number;
      month: number;
      greetingId?: number;
    }[] = [];
    const scopes = [
      ...(localVisibility
        ? [{ companyId, visibility: localVisibility, crossCompany: false }]
        : []),
      ...peers.map((peer) => ({
        companyId: peer.company_id,
        visibility: 'GROUP' as const,
        crossCompany: true,
      })),
    ];
    for (const scope of scopes) {
      if (
        scope.visibility === 'GROUP' &&
        !(await this.settings.groupKey(scope.companyId))
      )
        continue;
      for (let afterId = 0; ; ) {
        const rows = await this.listEligible(scope.companyId, {
          afterId,
          asOf: start,
        });
        for (const employee of rows) {
          const self = !scope.crossCompany && employee.member_id === memberId;
          if (!self && !employee.publication) continue;
          const occurrence = [year, year + 1]
            .map((y) =>
              birthdayInYear(
                employee.month_day,
                y,
                peers.find((peer) => peer.company_id === scope.companyId)
                  ?.settings.leapDay ?? policy.settings.leapDay,
              ),
            )
            .find(
              (date): date is string =>
                !!date &&
                date >= start &&
                date <= end &&
                birthdayWhileEmployed(employee, date),
            );
          if (!occurrence) continue;
          const allowed =
            scope.crossCompany ||
            (
              await this.audiences.resolve(
                companyId,
                scope.visibility === 'GROUP' ? 'COMPANY' : scope.visibility,
                employee,
                null,
                policy.settings.companyMemberIds ?? [],
              )
            ).includes(memberId);
          if (allowed) {
            birthdays.push({
              name: employee.name,
              month: Number(occurrence.slice(5, 7)),
              day: Number(occurrence.slice(8, 10)),
              ...(!self &&
                !scope.crossCompany &&
                occurrence === start &&
                employee.greetings &&
                policy.settings.allowPeerBirthdayGreetings && {
                  greetingId: employee.id,
                }),
            });
          }
        }
        if (rows.length < 500) break;
        afterId = rows[rows.length - 1].id;
      }
    }
    return { enabled: true, birthdays };
  }

  async peerGreetingRecipient(
    companyId: number,
    sender: number,
    employeeId: number,
    now: Date,
  ) {
    const policy = await this.settings.find(companyId, BIRTHDAY_EVENT);
    if (
      !policy?.settings.birthdayVisibilityEnabled ||
      !policy.settings.allowPeerBirthdayGreetings ||
      !policyIsInEffect({ ...policy, enabled: true }, now)
    )
      return null;
    const zone = validNotificationTimezone(
      await this.settings.timezone(companyId),
    );
    const today = formatDateInTimeZone(now, zone);
    const [employee] = await this.listEligible(companyId, {
      employeeId,
      asOf: today,
    });
    if (
      !employee?.member_id ||
      !employee.publication ||
      !employee.greetings ||
      employee.member_id === sender
    )
      return null;
    const recipients = await this.audiences.resolve(
      companyId,
      policy.settings.birthdayVisibility === 'GROUP'
        ? 'COMPANY'
        : (policy.settings.birthdayVisibility ?? 'EMPLOYEE'),
      employee,
      null,
      policy.settings.companyMemberIds ?? [],
    );
    if (!recipients.includes(sender)) return null;
    const [author] = await this.database.query<{ name: string }[]>(
      `SELECT concat_ws(' ', u.first_name, u.last_name) name
      FROM company_users cu JOIN users u ON u.id = cu.user_id AND u.status = 'active'
      JOIN employees e ON e.company_id = cu.company_id AND e.company_user_id = cu.id AND e.employment_status = 'active'
      WHERE cu.id = $1 AND cu.company_id = $2 AND cu.status = 'active'
        AND (e.hire_date IS NULL OR e.hire_date <= $3::date)
        AND (e.exit_date IS NULL OR e.exit_date >= $3::date) LIMIT 1`,
      [sender, companyId, today],
    );
    if (!author) return null;
    if (
      birthdayInYear(
        employee.month_day,
        Number(today.slice(0, 4)),
        policy.settings.leapDay,
      ) !== today
    )
      return null;
    const preference = await this.settings.preferences(
      companyId,
      employee.member_id,
    );
    if (
      preference.allowedChannels &&
      !preference.allowedChannels.includes(NotificationChannelEnum.IN_APP)
    )
      return null;
    return { memberId: employee.member_id, today, author: author.name };
  }

  async greet(
    companyId: number,
    sender: number,
    employeeId: number,
    publish: (
      input: CreateNotificationInput,
      manager: EntityManager,
    ) => Promise<unknown>,
    now = new Date(),
  ) {
    const target = await this.peerGreetingRecipient(
      companyId,
      sender,
      employeeId,
      now,
    );
    if (!target)
      throw new NotFoundException('Birthday greeting is unavailable');
    return this.database.transaction(async (manager) => {
      const [claim] = await manager.query<unknown[]>(
        `INSERT INTO notification_birthday_greetings
        (company_id, sender_member_id, recipient_member_id, occurrence_date) VALUES ($1, $2, $3, $4::date)
        ON CONFLICT DO NOTHING RETURNING occurrence_date`,
        [companyId, sender, target.memberId, target.today],
      );
      if (!claim) return { sent: false };
      const notification = await publish(
        {
          company_id: companyId,
          sender_company_user_id: sender,
          receiver_company_user_id: target.memberId,
          event_key: 'hr.employee.birthday_greeting',
          title: 'Happy birthday!',
          message: `${target.author} sent you a birthday greeting.`,
          category: NotificationCategoryEnum.HR,
          related_module: 'employees',
          channels: [NotificationChannelEnum.IN_APP],
          dedupe_key: `birthday-greeting:${sender}:${target.today}`,
          metadata: { birthday_peer_employee_id: employeeId },
        },
        manager,
      );
      if (!notification)
        throw new NotFoundException('Birthday greeting is unavailable');
      return { sent: true };
    });
  }

  async register(
    companyId: number,
    allowed: number[] | null,
    days: number | null,
    department: number | null,
    now = new Date(),
  ) {
    const policy = await this.settings.find(companyId, BIRTHDAY_EVENT);
    if (!policy || !policyIsInEffect({ ...policy, enabled: true }, now))
      return { employees: [], departments: [] };
    const zone = validNotificationTimezone(
      await this.settings.timezone(companyId),
    );
    const today = formatDateInTimeZone(now, zone);
    const end = days ? addDaysToDateOnly(today, days - 1) : null;
    const startYear = Number(today.slice(0, 4));
    const access = allowed === null ? null : new Set(allowed);
    const departments = await this.database.query<
      { id: number; name: string }[]
    >('SELECT id, name FROM departments WHERE company_id = $1', [companyId]);
    const names = new Map(departments.map(({ id, name }) => [id, name]));
    const counts = new Map<number | null, number>();
    const employees: {
      name: string;
      department: string;
      month_day: string;
      upcoming: string | null;
    }[] = [];
    for (let afterId = 0; ; ) {
      const page = await this.listEligible(companyId, { afterId, asOf: today });
      for (const employee of page) {
        if (
          !employee.publication ||
          (access && !access.has(employee.id)) ||
          (department !== null && employee.department_id !== department)
        )
          continue;
        const next =
          Array.from({ length: 9 }, (_, offset) =>
            birthdayInYear(
              employee.month_day,
              startYear + offset,
              policy.settings.leapDay,
            ),
          ).find(
            (day): day is string =>
              !!day && day >= today && birthdayWhileEmployed(employee, day),
          ) ?? null;
        if (end && (!next || next > end)) continue;
        counts.set(
          employee.department_id,
          (counts.get(employee.department_id) ?? 0) + 1,
        );
        employees.push({
          name: employee.name,
          department: names.get(employee.department_id ?? 0) ?? 'Unassigned',
          month_day: employee.month_day,
          upcoming: next,
        });
      }
      if (page.length < 500) break;
      afterId = page[page.length - 1].id;
    }
    employees.sort(
      (left, right) =>
        (end
          ? (left.upcoming ?? '').localeCompare(right.upcoming ?? '')
          : left.month_day.localeCompare(right.month_day)) ||
        left.name.localeCompare(right.name),
    );
    return {
      employees,
      departments: Array.from(counts, ([id, count]) => ({
        id,
        department: names.get(id ?? 0) ?? 'Unassigned',
        count,
      })),
    };
  }

  async isEligible(
    policy: AutomationPolicy,
    sourceId: string,
    revision: string,
    recipient: number,
    recipientCompanyId: number,
    audience: NotificationAudience,
    now: Date,
  ): Promise<boolean> {
    if (!policyIsInEffect(policy, now)) return false;
    const zone = validNotificationTimezone(
      await this.settings.timezone(policy.company_id),
    );
    const [subject] = await this.listEligible(policy.company_id, {
      employeeId: Number(sourceId),
      asOf: formatDateInTimeZone(now, zone),
    });
    const [yearText, date] = revision.split(':');
    if (
      !subject ||
      birthdayInYear(
        subject.month_day,
        Number(yearText),
        policy.settings.leapDay,
      ) !== date ||
      !birthdayWhileEmployed(subject, date)
    ) {
      return false;
    }
    return (await this.destinations(policy, subject, audience, now)).some(
      (target) =>
        target.companyId === recipientCompanyId &&
        target.memberId === recipient,
    );
  }
}
