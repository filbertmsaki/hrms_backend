import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { DataSource } from 'typeorm';
import { NotificationChannelEnum } from '../enums/notification-channel.enum';
import { NOTIFICATION_SOURCES } from './notification-sources.service';

export const NOTIFICATION_REPORTS = [
  'history',
  'delivery',
  'failed',
  'email',
  'sms',
  'in-app',
  'scheduled',
  'pending-tasks',
  'overdue-tasks',
  'deadlines',
  'leave',
  'birthdays',
  'escalations',
  'retries',
  'channel-usage',
  'sms-usage',
  'rule-activity',
  'company-summary',
] as const;

const reportConditions: Partial<
  Record<(typeof NOTIFICATION_REPORTS)[number], string>
> = {
  delivery: 'channel IS NOT NULL',
  failed: "status IN ('FAILED','PERMANENT_FAILURE','UNKNOWN')",
  email: "channel = 'EMAIL'",
  sms: "channel = 'SMS'",
  'in-app':
    "channel = 'IN_APP' OR (channel IS NULL AND inbox_status IS NOT NULL)",
  scheduled: 'occurrence_id IS NOT NULL',
  'pending-tasks':
    "event = 'hr.task.pending' OR lower(event) ~ '(approval_required|approval_pending|review_pending|task_assigned)'",
  'overdue-tasks': "event = 'hr.task.overdue'",
  deadlines:
    "occurrence_id IS NOT NULL AND event ~ '(due|expiry|expiring|deadline|cutoff|last_working_day|upcoming)'",
  leave: "event LIKE 'hr.leave.%' OR module = 'leave'",
  birthdays: "event = 'hr.employee.birthday'",
  escalations: 'escalated',
  retries: "attempts > 1 OR is_retry OR status = 'RETRYING'",
  'channel-usage': 'channel IS NOT NULL',
  'sms-usage': "channel = 'SMS'",
  'rule-activity': 'rule_version IS NOT NULL',
};

export class NotificationReportQuery {
  @IsOptional()
  @IsIn(NOTIFICATION_REPORTS)
  report?: (typeof NOTIFICATION_REPORTS)[number];
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) branch?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) department?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) recipient?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) ruleVersion?: number;
  @IsOptional() @IsString() @MaxLength(80) module?: string;
  @IsOptional() @IsString() @MaxLength(120) event?: string;
  @IsOptional() @IsString() @MaxLength(80) category?: string;
  @IsOptional() @IsString() @MaxLength(20) priority?: string;
  @IsOptional()
  @IsIn(Object.values(NotificationChannelEnum))
  channel?: NotificationChannelEnum;
  @IsOptional() @IsString() @MaxLength(30) status?: string;
  @IsOptional() @IsString() @MaxLength(80) provider?: string;
  @IsOptional() @IsIn(['yes', 'no']) escalation?: 'yes' | 'no';
  @IsOptional() @IsIn(['csv', 'xlsx', 'pdf']) format?: 'csv' | 'xlsx' | 'pdf';
}

type ReportRow = {
  notification_id: number | null;
  occurrence_id: number | null;
  recorded_at: Date;
  scheduled_at: Date | null;
  event: string;
  channel: string | null;
  status: string;
  attempts: number | null;
  sms_segments: number | null;
  sms_estimated_cost: string | null;
  sms_cost_currency: string | null;
};

@Injectable()
export class NotificationReportService {
  constructor(@InjectDataSource() private readonly database: DataSource) {}

  async groupSummary(companyId: number, memberId: number) {
    const companies = await this.database.query<Array<Record<string, unknown>>>(
      `WITH allowed AS (
      SELECT g.group_key FROM notification_company_groups g
      JOIN company_users cu ON cu.company_id = g.company_id AND cu.id = $2 AND cu.status = 'active'
      JOIN users u ON u.id = cu.user_id AND u.status = 'active'
      JOIN notification_group_reporting_grants gr ON gr.group_key = g.group_key AND gr.member_id = cu.id
      WHERE g.company_id = $1
    ) SELECT c.id company_id, c.name, g.group_key, count(DISTINCT n.id)::int generated,
      count(*) FILTER (WHERE d.accepted_at IS NOT NULL)::int accepted,
      count(*) FILTER (WHERE d.status = 'DELIVERED')::int delivered,
      count(*) FILTER (WHERE d.status IN ('FAILED', 'PERMANENT_FAILURE', 'UNKNOWN'))::int needs_attention
    FROM allowed JOIN notification_company_groups g USING (group_key)
    JOIN companies c ON c.id = g.company_id AND lower(c.status) = 'active'
    LEFT JOIN notifications n ON n.company_id = c.id
    LEFT JOIN notification_deliveries d ON d.notification_id = n.id
    GROUP BY c.id, c.name, g.group_key ORDER BY c.name`,
      [companyId, memberId],
    );
    return { accessible: companies.length > 0, companies };
  }

  async read(
    companyId: number,
    query: NotificationReportQuery,
    employeeIds: number[] | null,
    limit: number,
    smsLogEmployeeIds?: number[] | null,
  ) {
    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException(
        'The report start date must precede its end date',
      );
    }
    const conditions: string[] = [];
    const modules = Object.fromEntries(
      Object.entries(NOTIFICATION_SOURCES).map(([event, definition]) => [
        event,
        definition.module,
      ]),
    );
    const parameters: Array<string | number | boolean | number[] | null> = [
      companyId,
      JSON.stringify({ ...modules, 'hr.employee.birthday': 'employees' }),
      smsLogEmployeeIds !== undefined,
      smsLogEmployeeIds ?? null,
    ];
    const preset = reportConditions[query.report ?? 'history'];
    if (preset) conditions.push(preset);
    if (employeeIds !== null)
      conditions.push(
        `employee_id = ANY($${parameters.push(employeeIds)}::int[])`,
      );
    const fieldFilters = {
      branch_id: query.branch,
      department_id: query.department,
      recipient_id: query.recipient,
      module: query.module,
      event: query.event,
      category: query.category,
      priority: query.priority,
      channel: query.channel,
      status: query.status,
      provider: query.provider,
      rule_version: query.ruleVersion,
      escalated:
        query.escalation === undefined ? undefined : query.escalation === 'yes',
    };
    for (const [column, value] of Object.entries(fieldFilters)) {
      if (value !== undefined)
        conditions.push(`${column} = $${parameters.push(value)}`);
    }
    if (query.from)
      conditions.push(
        `recorded_at >= ($${parameters.push(query.from)}::date::timestamp AT TIME ZONE 'UTC')`,
      );
    if (query.to)
      conditions.push(
        `recorded_at < (($${parameters.push(query.to)}::date + 1)::timestamp AT TIME ZONE 'UTC')`,
      );
    const filtered = `
      WITH entries AS (
        SELECT n.id notification_id, o.id occurrence_id, d.id delivery_id, n.created_at::timestamptz recorded_at,
          o.scheduled_at, o.state occurrence_status, o.policy_version rule_version, n.receiver_company_user_id recipient_id, e.id employee_id,
          COALESCE(n.branch_id, e.primary_branch_id) branch_id, COALESCE(n.department_id, e.primary_department_id) department_id,
          COALESCE(n.event_key, n.type) event, n.related_module module, n.category, n.priority,
          COALESCE(d.channel, n.delivery_channel) channel, COALESCE(d.status, n.delivery_status) status, d.attempt_count attempts,
          d.accepted_at, d.delivered_at, CASE WHEN n.in_app_visible AND n.archived_at IS NULL THEN n.status END inbox_status,
          COALESCE(n.metadata->>'escalation' = 'true', false) escalated,
          d.metadata->>'provider_code' provider,
          CASE WHEN d.channel = 'SMS' AND d.metadata->>'sms_segments' ~ '^[0-9]{1,6}$'
            THEN (d.metadata->>'sms_segments')::int END sms_segments,
          CASE WHEN d.channel = 'SMS' AND d.metadata->>'sms_estimated_cost' ~ '^[0-9]{1,9}([.][0-9]{1,6})?$'
            THEN CAST(d.metadata->>'sms_estimated_cost' AS numeric) END sms_estimated_cost,
          CASE WHEN d.channel = 'SMS' AND d.metadata->>'sms_cost_currency' ~ '^[A-Z]{3}$'
            THEN d.metadata->>'sms_cost_currency' END sms_cost_currency, false is_retry
        FROM notifications n
        LEFT JOIN notification_deliveries d ON d.notification_id = n.id
        LEFT JOIN notification_occurrences o ON o.notification_id = n.id AND o.recipient_company_id = n.company_id
        LEFT JOIN employees e ON e.id = (SELECT min(person.id) FROM employees person
          WHERE person.company_id = n.company_id AND person.company_user_id = n.receiver_company_user_id)
        WHERE n.company_id = $1
        UNION ALL
        SELECT NULL, o.id, NULL, o.scheduled_at, o.scheduled_at, o.state, o.policy_version,
          o.member_id, e.id, e.primary_branch_id, e.primary_department_id, o.event_code, $2::jsonb->>o.event_code,
          'HR', COALESCE(version.settings->>'priority', 'MEDIUM'), NULL, o.state, NULL, NULL, NULL, NULL, false, NULL, NULL, NULL, NULL, false
        FROM notification_occurrences o
        LEFT JOIN notification_automation_policy_history version ON version.company_id = o.company_id
          AND version.event_code = o.event_code AND version.version = o.policy_version
        LEFT JOIN employees e ON e.id = (SELECT min(person.id) FROM employees person
          WHERE person.company_id = o.company_id AND person.company_user_id = o.member_id)
        WHERE o.company_id = $1 AND o.recipient_company_id = $1 AND o.notification_id IS NULL
        UNION ALL
        SELECT NULL, NULL, -sms.id, sms.created_at::timestamptz, NULL, NULL, NULL,
          sms.recipient_company_user_id, e.id, e.primary_branch_id, e.primary_department_id,
          COALESCE(sms.notification_code, 'SMS_TEST'), sms.module, 'HR', 'MEDIUM', 'SMS',
          CASE WHEN sms.status::text = 'SENT' THEN 'ACCEPTED' ELSE sms.status::text END,
          CASE WHEN sms.sent_at IS NOT NULL OR sms.status::text = 'FAILED' THEN 1 ELSE 0 END, sms.sent_at, NULL, NULL, false,
          sms.provider_response_code, sms.segment_count, sms.estimated_cost, sms.cost_currency, sms.retry_of_log_id IS NOT NULL
        FROM sms_notification_logs sms
        LEFT JOIN employees e ON e.company_id = sms.company_id AND e.id = COALESCE(sms.recipient_employee_id,
          (SELECT min(person.id) FROM employees person WHERE person.company_id = sms.company_id
            AND person.company_user_id = sms.recipient_company_user_id))
        WHERE $3::boolean AND sms.company_id = $1 AND ($4::int[] IS NULL OR e.id = ANY($4::int[]))
      ), filtered AS (
        SELECT * FROM entries ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
      )`;
    const [rows, [summary], smsCosts] = await Promise.all([
      this.database.query<ReportRow[]>(
        `${filtered}
        SELECT notification_id, occurrence_id, recorded_at, scheduled_at, rule_version, recipient_id,
          branch_id, department_id, event, module, category, priority, channel, status, attempts,
          accepted_at, delivered_at, inbox_status, escalated, provider, sms_segments, sms_estimated_cost, sms_cost_currency
        FROM filtered ORDER BY recorded_at DESC, notification_id DESC NULLS LAST,
          occurrence_id DESC NULLS LAST, delivery_id DESC NULLS LAST LIMIT $${parameters.length + 1}`,
        [...parameters, limit],
      ),
      this.database.query<Record<string, number>[]>(
        `${filtered}
        SELECT count(*)::int rows, count(DISTINCT notification_id)::int notifications,
          count(DISTINCT occurrence_id) FILTER (WHERE occurrence_status = 'PENDING')::int scheduled,
          count(*) FILTER (WHERE channel IS NOT NULL AND status IN ('PENDING','SENDING','WAITING_FALLBACK'))::int queued,
          count(*) FILTER (WHERE accepted_at IS NOT NULL)::int accepted,
          count(*) FILTER (WHERE status = 'DELIVERED')::int delivered,
          count(*) FILTER (WHERE status IN ('FAILED','PERMANENT_FAILURE'))::int failed,
          count(*) FILTER (WHERE status = 'UNKNOWN')::int unknown,
          count(*) FILTER (WHERE status = 'RETRYING')::int retrying,
          count(DISTINCT notification_id) FILTER (WHERE inbox_status = 'UNREAD')::int unread,
          count(DISTINCT occurrence_id) FILTER (WHERE event = 'hr.task.pending')::int pending_tasks,
          count(DISTINCT occurrence_id) FILTER (WHERE event = 'hr.task.overdue')::int overdue_tasks,
          count(DISTINCT occurrence_id) FILTER (WHERE scheduled_at > now() AND event ~ '(due|expiry|expiring|deadline|cutoff|last_working_day|upcoming)')::int upcoming_deadlines,
          count(DISTINCT occurrence_id) FILTER (WHERE escalated)::int escalated,
          count(*) FILTER (WHERE channel = 'EMAIL' AND accepted_at IS NOT NULL)::int emails,
          count(*) FILTER (WHERE channel = 'SMS' AND accepted_at IS NOT NULL)::int sms,
          COALESCE(sum(sms_segments),0)::int sms_segments
        FROM filtered`,
        parameters,
      ),
      this.database.query<
        { currency: string; estimated: string; messages: number }[]
      >(
        `${filtered}
        SELECT sms_cost_currency currency, SUM(sms_estimated_cost)::text estimated, count(*)::int messages
        FROM filtered WHERE accepted_at IS NOT NULL AND sms_estimated_cost IS NOT NULL AND sms_cost_currency IS NOT NULL
        GROUP BY sms_cost_currency ORDER BY sms_cost_currency`,
        parameters,
      ),
    ]);
    return { rows, summary, smsCosts };
  }
}
