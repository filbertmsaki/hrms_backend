import { permissionNotBlockedSql } from '../../../common/utils/permission.util';
import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import {
  activeRoleAssignmentSql,
  companyWideRoleAssignmentSql,
} from '../../../common/utils/access-grants.util';
import { NotificationChannelEnum } from '../enums/notification-channel.enum';
import { NotificationPriorityEnum } from '../enums/notification-priority.enum';
import { NotificationOrchestratorService } from '../notification-orchestrator.service';

type QueueIncident = {
  company_id: number;
  incident_number: number;
  pending_count: number;
  open_since: Date | null;
  oldest_pending_at: Date | null;
};

@Injectable()
export class NotificationQueueMonitorService {
  private readonly logger = new Logger(NotificationQueueMonitorService.name);

  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly locks: PostgresAdvisoryLockService,
    private readonly orchestrator: NotificationOrchestratorService,
  ) {}

  async status(companyId: number) {
    const [incident] = await this.database.query<QueueIncident[]>(
      'SELECT * FROM notification_queue_incidents WHERE company_id = $1',
      [companyId],
    );
    return incident ?? null;
  }

  @Interval(60_000)
  async check(now = new Date()) {
    await this.locks.runWithLock('notification-queue-monitor', async () => {
      const opened = await this.database.transaction(async (manager) => {
        const incidents = await manager.query<QueueIncident[]>(
          `WITH pending AS (
          SELECT n.company_id, o.id, COALESCE(o.next_attempt_at, o.created_at::timestamptz) ready_at
          FROM notification_outbox_events o JOIN notifications n ON n.id = o.notification_id
          WHERE o.status IN ('PENDING','FAILED','PROCESSING') AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= $1)
          UNION ALL
          SELECT n.company_id, d.id, COALESCE(d.next_retry_at, d.last_attempt_at, d.created_at::timestamptz)
          FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
          WHERE d.status IN ('RETRYING','SENDING') AND (d.next_retry_at IS NULL OR d.next_retry_at <= $1)
        ), totals AS (
          SELECT c.id company_id, min(q.ready_at) oldest, count(q.id)::int pending_count,
            min(q.ready_at) < $1::timestamptz - interval '15 minutes' breached,
            i.open_since previous_open, COALESCE(i.incident_number, 0) previous_number
          FROM companies c LEFT JOIN pending q ON q.company_id = c.id
          LEFT JOIN notification_queue_incidents i ON i.company_id = c.id
          WHERE q.id IS NOT NULL OR i.company_id IS NOT NULL
          GROUP BY c.id, i.open_since, i.incident_number
        ) INSERT INTO notification_queue_incidents AS incident
          (company_id, incident_number, open_since, last_checked_at, oldest_pending_at, pending_count)
        SELECT company_id, previous_number + CASE WHEN breached AND previous_open IS NULL THEN 1 ELSE 0 END,
          CASE WHEN breached THEN COALESCE(previous_open, $1) END, $1, oldest, pending_count FROM totals
        ON CONFLICT (company_id) DO UPDATE SET incident_number = EXCLUDED.incident_number,
          open_since = EXCLUDED.open_since, last_checked_at = EXCLUDED.last_checked_at,
          oldest_pending_at = EXCLUDED.oldest_pending_at, pending_count = EXCLUDED.pending_count
        RETURNING incident.*`,
          [now],
        );
        const newIncidents = incidents.filter(
          (incident) => incident.open_since?.getTime() === now.getTime(),
        );
        for (const incident of newIncidents) {
          const operators = await manager.query<{ id: number }[]>(
            `SELECT DISTINCT cu.id FROM company_users cu
            JOIN users u ON u.id = cu.user_id AND u.status = 'active'
            JOIN company_user_roles ar ON ar.company_user_id = cu.id JOIN roles r ON r.id = ar.role_id
            JOIN permission_role link ON link."rolesId" = r.id JOIN permissions p ON p.id = link."permissionsId"
            WHERE cu.company_id = $1 AND cu.status = 'active' AND p.name = 'notifications:delivery-logs-read'
              AND ${permissionNotBlockedSql('cu.id', 'p.name')}
              AND ${activeRoleAssignmentSql('ar')} AND ${companyWideRoleAssignmentSql('ar', 'r')}`,
            [incident.company_id],
          );
          for (const { id } of operators) {
            await this.orchestrator.create(
              {
                company_id: incident.company_id,
                receiver_company_user_id: id,
                event_key: 'system.notifications.queue_backlog',
                title: 'Notification queue backlog',
                message:
                  'The notification queue detected delayed work. Review the delivery queue for its current status.',
                action_url: '/dashboard/operations/notifications',
                channels: [NotificationChannelEnum.IN_APP],
                priority: NotificationPriorityEnum.HIGH,
                dedupe_key: `queue-backlog:${incident.incident_number}`,
              },
              manager,
            );
          }
        }
        return newIncidents;
      });
      for (const incident of opened)
        this.logger.warn(
          `Notification queue backlog for company ${incident.company_id} (${incident.pending_count} ready entries)`,
        );
    });
  }
}
