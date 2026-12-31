import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository, SelectQueryBuilder } from 'typeorm';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import { activeRoleAssignmentSql } from '../../common/utils/access-grants.util';
import { User } from '../users/entities/user.entity';
import { QuerySecurityEventsDto } from './dto/query-security-events.dto';
import { SecurityEvent } from './entities/security-event.entity';
import { SecurityEventOutcome } from './enums/security-event-outcome.enum';
import { SecurityEventType } from './enums/security-event-type.enum';

const SENSITIVE_METADATA_KEYS = new Set([
  'password',
  'old_password',
  'new_password',
  'token',
  'access_token',
  'refresh_token',
  'authorization',
  'cookie',
  'secret',
  'client_secret',
  'browser_key',
  'verifier',
  'secret_ciphertext',
  'two_factor_secret',
  'backup_codes',
  'code',
]);

export interface CreateSecurityEvent {
  eventType: SecurityEventType;
  outcome: SecurityEventOutcome;
  actor?: AuthenticatedUser | null;
  companyId?: number | null;
  targetUserId?: number | null;
  targetCompanyUserId?: number | null;
  roleId?: number | null;
  permissionId?: number | null;
  resourceType?: string | null;
  resourceId?: string | number | null;
  sessionId?: string | null;
  reason?: string | null;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  context?: AuditRequestContext | null;
}

@Injectable()
export class SecurityEventsService {
  private readonly logger = new Logger(SecurityEventsService.name);

  constructor(
    @InjectRepository(SecurityEvent)
    private readonly repository: Repository<SecurityEvent>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  private getRepository(manager?: EntityManager): Repository<SecurityEvent> {
    return manager?.getRepository(SecurityEvent) ?? this.repository;
  }

  private sanitizeValue(value: unknown, key?: string): unknown {
    if (key && SENSITIVE_METADATA_KEYS.has(key.toLowerCase())) {
      return '[REDACTED]';
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.sanitizeValue(item));
    }

    if (value && typeof value === 'object' && !(value instanceof Date)) {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(
          ([nestedKey, nestedValue]) => [
            nestedKey,
            this.sanitizeValue(nestedValue, nestedKey),
          ],
        ),
      );
    }

    return value;
  }

  private sanitizeRecord(
    value: Record<string, unknown> | null | undefined,
  ): Record<string, unknown> | null {
    if (!value) {
      return null;
    }

    return this.sanitizeValue(value) as Record<string, unknown>;
  }

  async log(
    entry: CreateSecurityEvent,
    manager?: EntityManager,
  ): Promise<SecurityEvent> {
    const repository = this.getRepository(manager);
    const event = repository.create({
      event_type: entry.eventType,
      outcome: entry.outcome,
      company_id: entry.companyId ?? entry.actor?.companyId ?? null,
      actor_user_id: entry.actor?.id ?? null,
      actor_company_user_id: entry.actor?.companyMembershipId ?? null,
      target_user_id: entry.targetUserId ?? null,
      target_company_user_id: entry.targetCompanyUserId ?? null,
      role_id: entry.roleId ?? null,
      permission_id: entry.permissionId ?? null,
      resource_type: entry.resourceType ?? null,
      resource_id:
        entry.resourceId === undefined || entry.resourceId === null
          ? null
          : String(entry.resourceId),
      request_id: entry.context?.requestId ?? null,
      session_id: entry.sessionId ?? entry.actor?.sessionId ?? null,
      ip_address: entry.context?.ipAddress ?? null,
      user_agent: entry.context?.userAgent ?? null,
      reason: entry.reason ?? null,
      old_values: this.sanitizeRecord(entry.oldValues),
      new_values: this.sanitizeRecord(entry.newValues),
      metadata: this.sanitizeRecord({
        ...(entry.metadata ?? {}),
        ...(entry.actor?.email ? { actor_email: entry.actor.email } : {}),
      }),
    });

    const saved = await repository.save(event);
    if (
      manager &&
      saved.company_id &&
      saved.role_id &&
      saved.outcome === SecurityEventOutcome.SUCCESS
    ) {
      const accessChanged =
        saved.event_type === SecurityEventType.ROLE_PERMISSION_ASSIGNED ||
        saved.event_type === SecurityEventType.ROLE_PERMISSION_REVOKED ||
        (saved.event_type === SecurityEventType.ROLE_UPDATED &&
          (saved.old_values?.default_scope_type !==
            saved.new_values?.default_scope_type ||
            JSON.stringify(saved.old_values?.permission_ids) !==
              JSON.stringify(saved.new_values?.permission_ids)));
      if (accessChanged)
        await manager.query(
          `
        INSERT INTO security_events (event_type, outcome, company_id, actor_user_id, actor_company_user_id,
          target_user_id, target_company_user_id, role_id, permission_id, resource_type, resource_id,
          request_id, session_id, reason, old_values, new_values, metadata, occurred_at)
        SELECT $1, event.outcome, event.company_id, event.actor_user_id, event.actor_company_user_id,
          member.user_id, member.id, event.role_id, event.permission_id, 'role', event.role_id::text,
          event.request_id, event.session_id, COALESCE(event.reason, 'Access changed on an assigned role'),
          CASE WHEN event.old_values IS NOT NULL THEN event.old_values || jsonb_build_object('role_id', event.role_id) END,
          CASE WHEN event.new_values IS NOT NULL THEN event.new_values || jsonb_build_object('role_id', event.role_id) END,
          jsonb_build_object('source_event_id', event.id, 'actor_email', event.metadata->>'actor_email'), event.occurred_at
        FROM security_events event
        JOIN company_user_roles assignment ON assignment.role_id = event.role_id
        JOIN company_users member ON member.id = assignment.company_user_id AND member.company_id = event.company_id
        WHERE event.id = $2 AND member.status = 'active' AND ${activeRoleAssignmentSql('assignment')}
      `,
          [SecurityEventType.MEMBERSHIP_ROLE_CHANGED, saved.id],
        );
    }
    return saved;
  }

  async logBestEffort(entry: CreateSecurityEvent): Promise<void> {
    try {
      await this.log(entry);
    } catch (error) {
      this.logger.error(
        `Failed to write security event ${entry.eventType}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  applyActorScope(
    qb: SelectQueryBuilder<SecurityEvent>,
    actor: AuthenticatedUser,
  ): void {
    if (actor.scope === 'platform') {
      return;
    }

    if (!actor.companyId) {
      qb.andWhere('1 = 0');
      return;
    }

    qb.andWhere('securityEvent.company_id = :securityCompanyId', {
      securityCompanyId: actor.companyId,
    });
  }

  async findMembershipAccessHistory(
    actor: AuthenticatedUser,
    membershipId: number,
    pagination: Pick<QuerySecurityEventsDto, 'page' | 'limit'>,
  ) {
    const result = await this.findAll(
      actor,
      { ...pagination, outcome: SecurityEventOutcome.SUCCESS },
      membershipId,
    );
    return {
      ...result,
      data: result.data.map((event) => ({
        id: event.id,
        occurred_at: event.occurred_at,
        event_type: event.event_type,
        actor_user_id: event.actor_user_id,
        actor_name: event.actor_name,
        target_company_user_id: event.target_company_user_id,
        reason:
          event.reason ??
          [event.new_values?.reason, event.old_values?.reason].find(
            (value) => typeof value === 'string' && value.trim(),
          ) ??
          null,
        old_values: event.old_values,
        new_values: event.new_values,
      })),
    };
  }

  async findAll(
    actor: AuthenticatedUser,
    query: QuerySecurityEventsDto,
    accessMembershipId?: number,
  ) {
    const {
      page = 1,
      limit = 20,
      event_type,
      outcome,
      target_user_id,
      request_id,
      date_from,
      date_to,
    } = query;

    const qb = this.repository.createQueryBuilder('securityEvent');
    this.applyActorScope(qb, actor);

    if (accessMembershipId !== undefined) {
      qb.andWhere(
        'securityEvent.target_company_user_id = :accessMembershipId',
        { accessMembershipId },
      );
      qb.andWhere(
        `(securityEvent.event_type IN (:...accessEventTypes) OR (
        securityEvent.event_type = :employeeUpdated AND "securityEvent"."metadata"->>'action' IN (:...employeeAccessActions)
      ))`,
        {
          accessEventTypes: [
            SecurityEventType.COMPANY_MEMBERSHIP_ADDED,
            SecurityEventType.COMPANY_MEMBERSHIP_REMOVED,
            SecurityEventType.ROLE_ASSIGNED,
            SecurityEventType.ROLE_REVOKED,
            SecurityEventType.DIRECT_PERMISSION_ASSIGNED,
            SecurityEventType.DIRECT_PERMISSION_REVOKED,
            SecurityEventType.MEMBERSHIP_PERMISSION_BLOCKED,
            SecurityEventType.MEMBERSHIP_PERMISSION_UNBLOCKED,
            SecurityEventType.MEMBERSHIP_ROLE_CHANGED,
            SecurityEventType.BRANCH_ACCESS_GRANTED,
            SecurityEventType.BRANCH_ACCESS_REVOKED,
            SecurityEventType.DEPARTMENT_ACCESS_GRANTED,
            SecurityEventType.DEPARTMENT_ACCESS_REVOKED,
            SecurityEventType.USER_STATUS_CHANGED,
            SecurityEventType.EMPLOYEE_PERMANENTLY_DELETED,
          ],
          employeeUpdated: SecurityEventType.EMPLOYEE_UPDATED,
          employeeAccessActions: [
            'employee_account_linked',
            'employee_account_unlinked',
            'employee_account_unlinked_and_deactivated',
          ],
        },
      );
    }

    if (query.category === 'authentication') {
      const types = Object.values(SecurityEventType).filter((type) =>
        /^(LOGIN|LOGOUT|SSO|SESSION|TWO_FACTOR|TOKEN_REFRESH|PASSWORD_|COMPANY_SWITCHED|EMAIL_VERIFIED)/.test(
          type,
        ),
      );
      qb.andWhere(
        '(securityEvent.event_type IN (:...types) OR securityEvent.resource_type IN (:...resources))',
        { types, resources: ['session_policy', 'oidc_provider'] },
      );
    }
    if (event_type) {
      qb.andWhere('securityEvent.event_type = :eventType', {
        eventType: event_type,
      });
    }

    if (outcome) {
      qb.andWhere('securityEvent.outcome = :outcome', {
        outcome,
      });
    }

    if (target_user_id) {
      qb.andWhere('securityEvent.target_user_id = :targetUserId', {
        targetUserId: target_user_id,
      });
    }

    if (request_id?.trim()) {
      qb.andWhere('securityEvent.request_id = :requestId', {
        requestId: request_id.trim(),
      });
    }

    if (date_from) {
      qb.andWhere('securityEvent.occurred_at >= :dateFrom', {
        dateFrom: new Date(date_from),
      });
    }

    if (date_to) {
      qb.andWhere('securityEvent.occurred_at <= :dateTo', {
        dateTo: new Date(date_to),
      });
    }

    const [data, total] = await qb
      .orderBy('securityEvent.occurred_at', 'DESC')
      .addOrderBy('securityEvent.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const actorUserIds = [
      ...new Set(
        data
          .map((event) => event.actor_user_id)
          .filter((id): id is number => typeof id === 'number' && id > 0),
      ),
    ];
    const actors = actorUserIds.length
      ? await this.userRepository.find({
          where: { id: In(actorUserIds) },
          select: ['id', 'first_name', 'last_name', 'email'],
        })
      : [];
    const actorById = new Map(actors.map((user) => [user.id, user]));

    return {
      data: data.map((event) => {
        const actor = event.actor_user_id
          ? actorById.get(event.actor_user_id)
          : undefined;
        const actorName = [actor?.first_name, actor?.last_name]
          .filter((part) => typeof part === 'string' && part.trim())
          .join(' ')
          .trim();
        return {
          ...event,
          actor_name:
            actorName ||
            actor?.email ||
            (typeof event.metadata?.actor_email === 'string'
              ? event.metadata.actor_email
              : null),
          actor_email: actor?.email ?? null,
        };
      }),
      meta: {
        totalItems: total,
        itemCount: data.length,
        itemsPerPage: limit,
        currentPage: page,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPreviousPage: page > 1,
      },
    };
  }
}
