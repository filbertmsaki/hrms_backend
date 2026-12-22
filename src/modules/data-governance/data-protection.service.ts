import { permissionNotBlockedSql } from '../../common/utils/permission.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import {
  activeRoleAssignmentSql,
  companyWideRoleAssignmentSql,
} from '../../common/utils/access-grants.util';
import {
  AssignDataRequestDto,
  CreateDataRequestDto,
  LogDataRequestDto,
  ResolveDataRequestDto,
  VerifyDataRequestDto,
} from './data-protection.dto';

type CaseRow = {
  id: number;
  request_type: string;
  status: string;
  requester_company_user_id: number | null;
  assigned_company_user_id: number | null;
  due_on: string | null;
  verified_at: Date | null;
};

type CaseDetail = CaseRow & {
  description: string;
  requester_name: string | null;
  requester_contact: string | null;
  requester_message: string | null;
  created_at: Date;
  closed_at: Date | null;
};

type CaseEvent = {
  id: number;
  action: string;
  details: Record<string, unknown>;
  created_at: Date;
  actor_name: string | null;
};

@Injectable()
export class DataProtectionService {
  constructor(private readonly db: DataSource) {}

  private membership(actor: AuthenticatedUser) {
    if (
      actor.scope !== 'company' ||
      !actor.companyId ||
      !actor.companyMembershipId
    ) {
      throw new ForbiddenException('An active company membership is required.');
    }
    return {
      companyId: actor.companyId,
      membershipId: actor.companyMembershipId,
    };
  }

  private companyStaff(actor: AuthenticatedUser) {
    const membership = this.membership(actor);
    const canManage = actor.grants?.length
      ? actor.grants.some(
          (grant) =>
            grant.permissions.includes('privacy_requests:manage') &&
            grant.scopes.includes('company'),
        )
      : actor.permissions.includes('privacy_requests:manage') &&
        actor.permissions.includes('data_scope:company');
    if (!canManage)
      throw new ForbiddenException(
        'Data protection case management requires company reach.',
      );
    return membership;
  }

  listMine(actor: AuthenticatedUser) {
    const { companyId, membershipId } = this.membership(actor);
    return this.db.query(
      `SELECT id, request_type, status, description, due_on::text, requester_message, created_at, closed_at
       FROM data_protection_requests WHERE company_id=$1 AND requester_company_user_id=$2
       ORDER BY created_at DESC, id DESC`,
      [companyId, membershipId],
    );
  }

  openMine(actor: AuthenticatedUser, dto: CreateDataRequestDto) {
    return this.create(this.membership(actor), dto);
  }

  logExternal(actor: AuthenticatedUser, dto: LogDataRequestDto) {
    return this.create(this.companyStaff(actor), dto, {
      name: dto.requester_name.trim(),
      contact: dto.requester_contact.trim(),
    });
  }

  private async create(
    membership: { companyId: number; membershipId: number },
    dto: CreateDataRequestDto,
    external?: { name: string; contact: string },
  ) {
    return this.db.transaction(async (manager) => {
      const [record]: CaseRow[] = await manager.query(
        `INSERT INTO data_protection_requests
           (company_id, requester_company_user_id, requester_name, requester_contact, request_type, description)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, request_type, status, created_at`,
        [
          membership.companyId,
          external ? null : membership.membershipId,
          external?.name,
          external?.contact,
          dto.request_type,
          dto.description.trim(),
        ],
      );
      await this.addEvent(
        manager,
        record.id,
        membership.membershipId,
        external ? 'LOGGED_EXTERNAL' : 'REQUESTED',
        {},
      );
      return record;
    });
  }

  listCases(actor: AuthenticatedUser, page: number) {
    const { companyId } = this.companyStaff(actor);
    return this.db.query(
      `SELECT request.id, request.request_type, request.status, request.due_on::text, request.verified_at, request.created_at,
         coalesce(request.requester_name, nullif(concat_ws(' ', requester.first_name, requester.last_name), '')) AS requester_name,
         nullif(concat_ws(' ', assignee.first_name, assignee.last_name), '') AS assignee_name
       FROM data_protection_requests request
       LEFT JOIN company_users requester_membership ON requester_membership.id=request.requester_company_user_id AND requester_membership.company_id=request.company_id
       LEFT JOIN users requester ON requester.id=requester_membership.user_id
       LEFT JOIN company_users assignee_membership ON assignee_membership.id=request.assigned_company_user_id AND assignee_membership.company_id=request.company_id
       LEFT JOIN users assignee ON assignee.id=assignee_membership.user_id
       WHERE request.company_id=$1
       ORDER BY (request.closed_at IS NOT NULL), request.due_on NULLS LAST, request.id DESC OFFSET $2 LIMIT 25`,
      [companyId, (page - 1) * 25],
    );
  }

  async getCase(actor: AuthenticatedUser, id: number) {
    const { companyId, membershipId } = this.companyStaff(actor);
    const [record] = await this.db.query<CaseDetail[]>(
      `SELECT request.*, request.due_on::text,
         coalesce(request.requester_name, nullif(concat_ws(' ', requester.first_name, requester.last_name), '')) AS requester_name,
         coalesce(request.requester_contact, requester.email) AS requester_contact
       FROM data_protection_requests request
       LEFT JOIN company_users membership ON membership.id=request.requester_company_user_id AND membership.company_id=request.company_id
       LEFT JOIN users requester ON requester.id=membership.user_id
       WHERE request.company_id=$1 AND request.id=$2`,
      [companyId, id],
    );
    if (!record)
      throw new NotFoundException('Data protection request not found.');
    const history = await this.db.query<CaseEvent[]>(
      `SELECT event.id, event.action, event.details, event.created_at,
         nullif(concat_ws(' ', actor.first_name, actor.last_name), '') AS actor_name
       FROM data_protection_request_events event
       LEFT JOIN company_users membership ON membership.id=event.actor_company_user_id AND membership.company_id=$2
       LEFT JOIN users actor ON actor.id=membership.user_id
       WHERE event.request_id=$1 ORDER BY event.id`,
      [id, companyId],
    );
    return {
      ...record,
      history,
      can_assign: record.requester_company_user_id !== membershipId,
      can_decide:
        record.assigned_company_user_id === membershipId &&
        record.requester_company_user_id !== membershipId &&
        record.status === 'IN_REVIEW',
    };
  }

  listOfficers(actor: AuthenticatedUser) {
    return this.officers(this.db.manager, this.companyStaff(actor).companyId);
  }

  private officers(manager: EntityManager, companyId: number, id?: number) {
    return manager.query<{ id: number; label: string }[]>(
      `SELECT DISTINCT membership.id, concat_ws(' ', employee.first_name, employee.last_name) AS label
       FROM company_users membership JOIN users employee ON employee.id=membership.user_id AND employee.status='active'
       JOIN company_user_roles assignment ON assignment.company_user_id=membership.id
       JOIN roles role ON role.id=assignment.role_id AND role.company_id=membership.company_id
       JOIN permission_role link ON link."rolesId"=role.id
       JOIN permissions permission ON permission.id=link."permissionsId" AND permission.name='privacy_requests:manage'
       WHERE membership.company_id=$1 AND membership.status='active' AND ($2::integer IS NULL OR membership.id=$2)
         AND ${permissionNotBlockedSql('membership.id', 'permission.name')}
         AND ${activeRoleAssignmentSql('assignment')}
         AND ${companyWideRoleAssignmentSql('assignment', 'role')}
       ORDER BY label, membership.id`,
      [companyId, id ?? null],
    );
  }

  async assign(
    actor: AuthenticatedUser,
    id: number,
    dto: AssignDataRequestDto,
  ) {
    const { companyId, membershipId } = this.companyStaff(actor);
    await this.db.transaction(async (manager) => {
      const record = await this.lockOpen(manager, companyId, id);
      if (record.requester_company_user_id === membershipId) {
        throw new ForbiddenException(
          'A different case officer must assign your request.',
        );
      }
      const [officer] = await this.officers(
        manager,
        companyId,
        dto.assigned_company_user_id,
      );
      if (!officer || officer.id === record.requester_company_user_id) {
        throw new BadRequestException(
          'Choose another active data protection case officer.',
        );
      }
      await manager.query(
        `UPDATE data_protection_requests SET assigned_company_user_id=$3, due_on=$4,
         status='IN_REVIEW', updated_at=now() WHERE id=$1 AND company_id=$2`,
        [id, companyId, officer.id, dto.due_on],
      );
      await this.addEvent(manager, id, membershipId, 'ASSIGNED', {
        previous_officer_id: record.assigned_company_user_id,
        officer_id: officer.id,
        officer_name: officer.label,
        previous_due_on: record.due_on,
        due_on: dto.due_on,
      });
    });
    return this.getCase(actor, id);
  }

  async verify(
    actor: AuthenticatedUser,
    id: number,
    dto: VerifyDataRequestDto,
  ) {
    const { companyId, membershipId } = this.companyStaff(actor);
    await this.db.transaction(async (manager) => {
      const record = await this.lockOpen(manager, companyId, id);
      this.requireAssignedOfficer(record, membershipId);
      if (record.verified_at)
        throw new ConflictException('Identity has already been verified.');
      await manager.query(
        'UPDATE data_protection_requests SET verified_at=now(), updated_at=now() WHERE id=$1 AND company_id=$2',
        [id, companyId],
      );
      await this.addEvent(manager, id, membershipId, 'IDENTITY_VERIFIED', {
        reference: dto.verification_reference.trim(),
      });
    });
    return this.getCase(actor, id);
  }

  async resolve(
    actor: AuthenticatedUser,
    id: number,
    dto: ResolveDataRequestDto,
  ) {
    const { companyId, membershipId } = this.companyStaff(actor);
    await this.db.transaction(async (manager) => {
      const record = await this.lockOpen(manager, companyId, id);
      this.requireAssignedOfficer(record, membershipId);
      if (dto.status === 'FULFILLED' && !record.verified_at) {
        throw new ConflictException(
          'Verify the requester’s identity before recording fulfillment.',
        );
      }
      const decision = dto.decision_reference?.trim();
      if (record.request_type === 'ERASURE' && !decision) {
        throw new BadRequestException(
          'Record the approved retention or erasure decision reference.',
        );
      }
      await manager.query(
        `UPDATE data_protection_requests SET status=$3, requester_message=$4, closed_at=now(), updated_at=now()
         WHERE id=$1 AND company_id=$2`,
        [id, companyId, dto.status, dto.requester_message.trim()],
      );
      await this.addEvent(manager, id, membershipId, dto.status, {
        decision_reference: decision ?? null,
      });
    });
    return this.getCase(actor, id);
  }

  private async lockOpen(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const [record]: CaseRow[] = await manager.query(
      `SELECT id, request_type, status, requester_company_user_id, assigned_company_user_id, due_on::text, verified_at
       FROM data_protection_requests WHERE company_id=$1 AND id=$2 FOR UPDATE`,
      [companyId, id],
    );
    if (!record)
      throw new NotFoundException('Data protection request not found.');
    if (record.status === 'FULFILLED' || record.status === 'DECLINED')
      throw new ConflictException('This request is already closed.');
    return record;
  }

  private requireAssignedOfficer(record: CaseRow, membershipId: number) {
    if (
      record.assigned_company_user_id !== membershipId ||
      record.requester_company_user_id === membershipId
    ) {
      throw new ForbiddenException(
        'Only the assigned case officer can make this decision.',
      );
    }
  }

  private async addEvent(
    manager: EntityManager,
    id: number,
    actor: number,
    action: string,
    details: object,
  ) {
    await manager.query(
      `INSERT INTO data_protection_request_events (request_id, actor_company_user_id, action, details)
       VALUES ($1,$2,$3,$4)`,
      [id, actor, action, JSON.stringify(details)],
    );
  }
}
