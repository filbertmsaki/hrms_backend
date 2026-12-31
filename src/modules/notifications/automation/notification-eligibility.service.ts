import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AppNotification } from '../entities/app-notification.entity';
import { NotificationChannelEnum } from '../enums/notification-channel.enum';
import { NotificationAudiencesService } from './notification-audiences.service';
import { NotificationBirthdaysService } from './notification-birthdays.service';
import {
  BIRTHDAY_EVENT,
  NotificationAutomationSettingsService,
  policyIsInEffect,
} from './notification-automation-settings.service';
import {
  NotificationSourcesService,
  notificationSourceDefinition,
} from './notification-sources.service';
import { potentialMissedLeaveReturnSql } from '../../hr/leave/utils/leave-return-evidence';
import { workflowActionVisibilitySql } from '../../hr/action-inbox/workflow-action-visibility';

@Injectable()
export class NotificationEligibilityService {
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly settings: NotificationAutomationSettingsService,
    private readonly sources: NotificationSourcesService,
    private readonly audiences: NotificationAudiencesService,
    private readonly birthdays: NotificationBirthdaysService,
  ) {}

  async isCurrent(
    notification: AppNotification,
    channel: NotificationChannelEnum,
  ): Promise<boolean> {
    const birthdayPeerId = notification.metadata?.birthday_peer_employee_id;
    if (typeof birthdayPeerId === 'number') {
      if (!notification.sender_company_user_id) return false;
      const target = await this.birthdays.peerGreetingRecipient(
        notification.company_id,
        notification.sender_company_user_id,
        birthdayPeerId,
        new Date(),
      );
      return target?.memberId === notification.receiver_company_user_id;
    }
    const actionItemId = notification.metadata?.action_item_id;
    if (typeof actionItemId === 'number') {
      const [action] = await this.database.query<{ id: number }[]>(
        `
        SELECT a.id FROM action_items a WHERE a.id = $1 AND a.company_id = $2
          AND assignee_company_user_id = $3 AND status IN ('OPEN', 'IN_PROGRESS')
          AND ${workflowActionVisibilitySql('a')}
      `,
        [
          actionItemId,
          notification.company_id,
          notification.receiver_company_user_id,
        ],
      );
      if (!action) return false;
    }
    if (notification.event_key === 'hr.employee.profile_change_pending') {
      const [request] = await this.database.query<{ id: number }[]>(
        `
        SELECT id FROM profile_change_requests WHERE company_id = $1 AND id::text = $2
          AND status IN ('PENDING_REVIEW', 'UNDER_REVIEW')
      `,
        [notification.company_id, notification.entity_id],
      );
      if (!request) return false;
    }
    const leaveKind = notification.metadata?.leave_return_kind;
    if (
      typeof leaveKind === 'string' &&
      notification.entity_type === 'LEAVE_REQUEST'
    ) {
      return this.currentLeaveReminder(notification, leaveKind);
    }
    const occurrenceId = notification.metadata?.managed_occurrence_id;
    if (typeof occurrenceId !== 'number') return true;
    const [occurrence] = await this.database.query<
      {
        source_id: string;
        event_code: string;
        source_revision: string;
        company_id: number;
        state: string;
        policy_version: number;
        slot_key: string;
      }[]
    >(
      `
      SELECT o.company_id, o.source_id, o.event_code, o.source_revision, o.state, o.policy_version, o.slot_key
      FROM notification_occurrences o JOIN companies source_company ON source_company.id = o.company_id AND source_company.status = 'active'
      WHERE o.recipient_company_id = $1 AND o.member_id = $2 AND o.notification_id = $3 AND o.id = $4
    `,
      [
        notification.company_id,
        notification.receiver_company_user_id,
        notification.id,
        occurrenceId,
      ],
    );
    if (!occurrence || occurrence.state !== 'QUEUED') return false;
    const policy = await this.settings.find(
      occurrence.company_id,
      occurrence.event_code,
    );
    const preferences = await this.settings.preferences(
      notification.company_id,
      notification.receiver_company_user_id,
    );
    if (
      preferences.allowedChannels &&
      !preferences.allowedChannels.includes(channel)
    )
      return false;
    const now = new Date();
    if (
      !policy ||
      policy.version !== occurrence.policy_version ||
      !policyIsInEffect(policy, now)
    ) {
      return false;
    }
    const selectedSlot =
      policy.settings.slots.find(
        (slot) => slot.offsetMinutes === Number(occurrence.slot_key),
      ) ??
      (policy.settings.repeatEveryMinutes
        ? policy.settings.slots[0]
        : undefined);
    if (!selectedSlot) return false;
    const audience = selectedSlot.audience ?? policy.settings.audience;
    if (occurrence.event_code === BIRTHDAY_EVENT) {
      return this.birthdays.isEligible(
        policy,
        occurrence.source_id,
        occurrence.source_revision,
        notification.receiver_company_user_id,
        notification.company_id,
        audience,
        now,
      );
    }
    const definition = notificationSourceDefinition(occurrence.event_code);
    if (!definition) return false;
    const [source] = await this.sources.read(
      notification.company_id,
      occurrence.event_code,
      {
        sourceId: occurrence.source_id,
      },
    );
    if (!source || source.revision !== occurrence.source_revision) return false;
    if (
      definition.excludeOwner &&
      source.owner_id === notification.receiver_company_user_id
    )
      return false;
    const employee = await this.audiences.employee(
      notification.company_id,
      source.employee_id,
    );
    if (!employee && source.employee_id) return false;
    const allowed = await this.audiences.resolve(
      notification.company_id,
      audience,
      employee,
      source.owner_id,
      policy.settings.companyMemberIds ?? [],
      definition.permission,
    );
    return allowed.includes(notification.receiver_company_user_id);
  }

  private async currentLeaveReminder(
    notification: AppNotification,
    kind: string,
  ) {
    const date = notification.metadata?.leave_return_due;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
      return false;
    const [revision] = await this.database.query<{ id: number }[]>(
      `
      SELECT r.id FROM leave_requests r JOIN employees e ON e.company_id = r.company_id AND e.id = r.employee_id
      LEFT JOIN employees m ON m.company_id = e.company_id AND m.id = e.reports_to
        AND m.employment_status = 'active'
      WHERE r.company_id = $1 AND r.id::text = $2 AND r.status = 'approved'
        AND e.employment_status = 'active' AND (e.exit_date IS NULL OR e.exit_date >= workforce_company_today(r.company_id))
        AND r.actual_return_date IS NULL AND r.return_superseded_by_id IS NULL
        AND ($3 = m.company_user_id OR ($5 <> 'return_overdue' AND $3 = e.company_user_id))
        AND CASE $5::text
          WHEN 'upcoming_start' THEN r.start_date = $4::date
          WHEN 'upcoming_end' THEN r.end_date = $4::date
          WHEN 'return_due' THEN r.expected_return_date = $4::date
          WHEN 'return_overdue' THEN r.expected_return_date = $4::date AND ${potentialMissedLeaveReturnSql}
          ELSE false
        END
    `,
      [
        notification.company_id,
        notification.entity_id,
        notification.receiver_company_user_id,
        date,
        kind,
      ],
    );
    return !!revision;
  }
}
