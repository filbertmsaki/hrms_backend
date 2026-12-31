import { permissionNotBlockedSql } from '../../../common/utils/permission.util';
import { Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import {
  activeRoleAssignmentSql,
  companyWideRoleAssignmentSql,
} from '../../../common/utils/access-grants.util';
import { ActionItemsService } from '../action-inbox/action-items.service';
import { ActionItemTypeEnum } from '../action-inbox/enums/action-item-type.enum';

const TRAINING_ACTIONS = {
  REQUESTED: {
    title: 'Training participant approval required',
    permission: 'training:approve',
    type: ActionItemTypeEnum.APPROVAL,
  },
  WAITLISTED: {
    title: 'Training waitlist approval required',
    permission: 'training:approve',
    type: ActionItemTypeEnum.APPROVAL,
  },
  ATTENDED: {
    title: 'Training assessment required',
    permission: 'training:verify',
    type: ActionItemTypeEnum.TASK,
  },
  PENDING_COMPLETION: {
    title: 'Training completion approval required',
    permission: 'training:approve',
    type: ActionItemTypeEnum.APPROVAL,
  },
} as const;

@Injectable()
export class TrainingActionQueueService {
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly locks: PostgresAdvisoryLockService,
    private readonly actions: ActionItemsService,
  ) {}

  @Interval(60_000)
  async reconcile() {
    await this.locks.runWithLock('training-action-queue', async () => {
      for (let after = 0; ; ) {
        const page = await this.database.query<
          { id: number; company_id: number }[]
        >(
          `SELECT p.id, p.company_id FROM training_participants p
          WHERE p.id > $1 AND (p.status = ANY($2::varchar[]) OR EXISTS (SELECT 1 FROM action_items a
            WHERE a.company_id = p.company_id AND a.source_module = 'training' AND a.source_entity_type = 'TRAINING_PARTICIPANT'
              AND a.source_entity_id = p.id::text AND a.status IN ('OPEN', 'IN_PROGRESS')))
          ORDER BY p.id LIMIT 200`,
          [after, Object.keys(TRAINING_ACTIONS)],
        );
        for (const row of page)
          await this.database.transaction((manager) =>
            this.sync(manager, row.company_id, row.id),
          );
        if (page.length < 200) break;
        after = page[page.length - 1].id;
      }
    });
  }

  async sync(manager: EntityManager, companyId: number, participantId: number) {
    await manager.query('SELECT pg_advisory_xact_lock(41952, $1::int)', [
      participantId,
    ]);
    const [row] = await manager.query<
      {
        status: keyof typeof TRAINING_ACTIONS;
        session_id: number;
        session_status: string;
        due_at: Date;
        ends_at: Date;
        on_date: string;
        employee_id: number;
        requested_by: number;
        author: number | null;
      }[]
    >(
      `
      SELECT p.status, s.id session_id, s.status session_status, COALESCE(s.registration_deadline, s.starts_at) due_at,
        s.ends_at, to_char(s.starts_at AT TIME ZONE 'Africa/Dar_es_Salaam', 'YYYY-MM-DD') on_date,
        p.employee_id, p.requested_by, outcome.actor_id author
      FROM training_participants p JOIN training_sessions s ON s.company_id = p.company_id AND s.id = p.session_id
      LEFT JOIN LATERAL (SELECT actor_id FROM training_events ev WHERE ev.company_id = p.company_id
        AND ev.participant_id = p.id AND ev.action IN ('ATTENDANCE','ASSESS') ORDER BY ev.id DESC LIMIT 1) outcome ON true
      WHERE p.company_id = $1 AND p.id = $2`,
      [companyId, participantId],
    );
    const source = {
      companyId,
      sourceModule: 'training',
      sourceEntityType: 'TRAINING_PARTICIPANT',
      sourceEntityId: participantId,
    };
    if (
      !row ||
      !Object.hasOwn(TRAINING_ACTIONS, row.status) ||
      row.session_status !== 'SCHEDULED'
    ) {
      await this.actions.syncWorkflowActions(manager, source, []);
      return;
    }
    const action = TRAINING_ACTIONS[row.status];
    const booking = row.status === 'REQUESTED' || row.status === 'WAITLISTED';
    const exclusion = booking
      ? row.requested_by
      : row.status === 'PENDING_COMPLETION'
        ? row.author
        : null;
    const recipients =
      booking && row.ends_at <= new Date()
        ? []
        : await manager.query<{ id: number; employee_id: number | null }[]>(
            `
      SELECT DISTINCT cu.id, worker.id employee_id FROM employees subject
      JOIN company_users cu ON cu.company_id = subject.company_id AND cu.status = 'active'
      JOIN users u ON u.id = cu.user_id AND u.status = 'active'
      JOIN company_user_roles ar ON ar.company_user_id = cu.id JOIN roles r ON r.id = ar.role_id
      JOIN permission_role link ON link."rolesId" = r.id JOIN permissions permission ON permission.id = link."permissionsId"
      LEFT JOIN employees worker ON worker.company_id = cu.company_id AND worker.company_user_id = cu.id
      WHERE subject.company_id = $1 AND subject.id = $2 AND subject.employment_status = 'active'
        AND cu.id IS DISTINCT FROM subject.company_user_id AND cu.id IS DISTINCT FROM $3::int AND permission.name = $4
        AND ${permissionNotBlockedSql('cu.id', 'permission.name')}
        AND ${activeRoleAssignmentSql('ar')} AND (${companyWideRoleAssignmentSql('ar', 'r')}
          OR (ar.scope_type = 'branch' AND subject.primary_branch_id = ANY(ar.scope_ids))
          OR (ar.scope_type = 'department' AND subject.primary_department_id = ANY(ar.scope_ids))
          OR (COALESCE(ar.scope_type, r.default_scope_type) = 'team' AND subject.reports_to = worker.id))`,
            [companyId, row.employee_id, exclusion, action.permission],
          );
    await this.actions.syncWorkflowActions(
      manager,
      source,
      recipients.map((recipient) => ({
        ...source,
        assigneeCompanyUserId: recipient.id,
        assigneeEmployeeId: recipient.employee_id,
        sourceKey: `training:participant:${participantId}:${row.status}`,
        actionType: action.type,
        title: action.title,
        actionUrl: `/dashboard/training?sessionId=${row.session_id}&participantId=${participantId}&on=${row.on_date}`,
        dueAt: booking ? row.due_at : null,
        metadata: {
          workflow_state: row.status,
          workflow_permission: action.permission,
        },
      })),
    );
  }
}
