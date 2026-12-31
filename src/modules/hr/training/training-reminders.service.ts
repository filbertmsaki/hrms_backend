import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import { NotificationCategoryEnum } from '../../notifications/enums/notification-category.enum';
import { NotificationsService } from '../../notifications/notifications.service';
import {
  CompanyBusinessClock,
  CompanyOperationsService,
} from '../shared/company-operations.service';

@Injectable()
export class TrainingRemindersService {
  private readonly logger = new Logger(TrainingRemindersService.name);
  constructor(
    private readonly db: DataSource,
    private readonly notifications: NotificationsService,
    private readonly locks: PostgresAdvisoryLockService,
    private readonly operations: CompanyOperationsService,
  ) {}

  @Cron('15,45 * * * *', { waitForCompletion: true })
  async dispatch() {
    await this.run('07:15');
  }

  async run(earliestTime = '00:00') {
    for (const clock of await this.operations.activeClocks()) {
      if (clock.time < earliestTime) continue;
      await this.locks.runWithLock(
        `training:reminders:${clock.companyId}`,
        () => this.runForCompany(clock),
      );
    }
  }

  private async runForCompany({
    companyId,
    date,
    timezone,
  }: CompanyBusinessClock) {
    await this.db.transaction(async (manager) => {
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtext($1), $2::int)',
        ['hr-training-calendar', companyId],
      );
      await manager.query(
        `
            WITH cancelled AS (
              UPDATE training_participants participant SET status = 'CANCELLED', version = participant.version + 1
              FROM training_sessions session, employees employee, training_program_versions program
              WHERE participant.company_id = $1 AND session.company_id = participant.company_id AND session.id = participant.session_id
                AND employee.company_id = participant.company_id AND employee.id = participant.employee_id
                AND program.company_id = session.company_id AND program.id = session.program_id
                AND participant.status IN ('CONFIRMED','WAITLISTED','REQUESTED') AND session.status = 'SCHEDULED' AND session.ends_at > now()
                AND EXISTS (SELECT 1 FROM companies WHERE id = $1 AND status = 'active')
                AND (employee.employment_status <> 'active' OR employee.exit_date < (session.starts_at AT TIME ZONE $2)::date
                  OR (program.target_position_id IS NOT NULL AND employee.primary_position_id IS DISTINCT FROM program.target_position_id))
              RETURNING participant.company_id, participant.session_id, participant.id, session.requested_by
            )
            INSERT INTO training_events (company_id,session_id,participant_id,actor_id,action,details)
            SELECT company_id,session_id,id,requested_by,'ELIGIBILITY_CANCELLED','{"source":"employment status or position change"}'::jsonb FROM cancelled
          `,
        [companyId, timezone],
      );
    });
    const rows = await this.db.query<
      Array<{
        company_id: number;
        company_user_id: number;
        id: number;
        event: string;
        due: string;
      }>
    >(
      `
        WITH active_company AS (SELECT id FROM companies WHERE id = $2 AND status = 'active')
        SELECT attendee.company_id, member.id AS company_user_id, attendee.id, 'SESSION' AS event, session.starts_at::text AS due
        FROM training_participants attendee
        JOIN active_company tenant ON tenant.id = attendee.company_id
        JOIN training_sessions session ON session.company_id = attendee.company_id AND session.id = attendee.session_id
        JOIN employees employee ON employee.company_id = attendee.company_id AND employee.id = attendee.employee_id
        JOIN company_users member ON member.company_id = employee.company_id AND member.id = employee.company_user_id AND member.status = 'active'
        WHERE attendee.status = 'CONFIRMED' AND session.status = 'SCHEDULED'
          AND NOT EXISTS (SELECT 1 FROM notification_automation_policies policy
            WHERE policy.company_id = attendee.company_id AND policy.event_code = 'hr.training.session_upcoming')
          AND (session.starts_at AT TIME ZONE $3)::date = $1::date + 1
          AND employee.employment_status = 'active' AND (employee.exit_date IS NULL OR employee.exit_date >= $1::date + 1)
        UNION ALL
        SELECT certificate.company_id, member.id AS company_user_id, certificate.id, 'EXPIRY' AS event, certificate.expires_on::text AS due
        FROM training_certificates certificate
        JOIN active_company tenant ON tenant.id = certificate.company_id
        JOIN employees employee ON employee.company_id = certificate.company_id AND employee.id = certificate.employee_id
        JOIN company_users member ON member.company_id = employee.company_id AND member.id = employee.company_user_id AND member.status = 'active'
        WHERE certificate.revoked_at IS NULL AND certificate.expires_on - $1::date IN (0, 7, 30)
          AND NOT EXISTS (SELECT 1 FROM notification_automation_policies policy
            WHERE policy.company_id = certificate.company_id AND policy.event_code = 'hr.training.certificate_expiring')
          AND employee.employment_status = 'active' AND (employee.exit_date IS NULL OR employee.exit_date >= $1::date)
        UNION ALL
        SELECT credential.company_id, member.id, credential.id, 'CREDENTIAL', qualification.expiry_date::text
        FROM training_credential_reviews credential
        JOIN active_company tenant ON tenant.id = credential.company_id
        JOIN employees employee ON employee.company_id = credential.company_id AND employee.id = credential.employee_id
        JOIN employee_professional_qualifications qualification
          ON qualification.employee_id = employee.id AND qualification.id = credential.qualification_id
          AND qualification.updated_at = credential.qualification_revision
        JOIN company_users member ON member.company_id = employee.company_id AND member.id = employee.company_user_id AND member.status = 'active'
        WHERE credential.action = 'VERIFY' AND employee.employment_status = 'active'
          AND NOT EXISTS (SELECT 1 FROM notification_automation_policies policy
            WHERE policy.company_id = credential.company_id AND policy.event_code = 'hr.training.credential_expiring')
          AND (employee.exit_date IS NULL OR employee.exit_date >= $1::date)
          AND qualification.expiry_date - $1::date IN (0, COALESCE(credential.renewal_lead_days, 30))
          AND NOT EXISTS (SELECT 1 FROM training_credential_reviews later
            WHERE later.company_id = credential.company_id AND later.employee_id = credential.employee_id
              AND later.qualification_id = credential.qualification_id AND later.id > credential.id)
      `,
      [date, companyId, timezone],
    );
    for (const row of rows) {
      try {
        await this.notifications.createAndPush({
          company_id: row.company_id,
          receiver_company_user_id: row.company_user_id,
          type: 'GENERAL',
          category: NotificationCategoryEnum.HR,
          title:
            row.event === 'SESSION'
              ? 'Training session tomorrow'
              : row.event === 'CREDENTIAL'
                ? 'Professional credential renewal'
                : 'Training certificate renewal',
          message: 'Open My Training to review dates and required actions.',
          action_url:
            row.event === 'CREDENTIAL'
              ? '/dashboard/me/profile'
              : '/dashboard/me/training',
          related_module: 'training',
          entity_type:
            row.event === 'SESSION'
              ? 'training_participant'
              : row.event === 'CREDENTIAL'
                ? 'training_credential_review'
                : 'training_certificate',
          entity_id: row.id,
          dedupe_key: `training:${row.event}:${row.id}:${row.due}:${date}`,
        });
      } catch (error) {
        this.logger.warn(
          `Training reminder failed for ${row.event} ${row.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}
