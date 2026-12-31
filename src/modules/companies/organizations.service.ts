import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../common/utils/permission.util';
import { SecurityEventsService } from '../security/security-events.service';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import type { GrantOrganizationAppointmentDto } from './dtos/organization-appointment.dto';
import type {
  OrganizationCompanyDto,
  UpdateOrganizationProfileDto,
  UpdateOrganizationWorkforceDto,
} from './dtos/organization-management.dto';
import { CompaniesService } from './companies.service';
import {
  OrganizationRole,
  type OrganizationAction,
} from './organization-access.policy';

const activeAppointment = `
  appointment.revoked_at IS NULL
  AND appointment.valid_from <= timezone('UTC', now())::date
  AND (appointment.valid_to IS NULL OR appointment.valid_to >= timezone('UTC', now())::date)
`;
const workforceReportingEnabled =
  "COALESCE(organization.metadata->'workforceReportingEnabled' = 'true'::jsonb, false)";

const eligibleOrganizationMember = `
  account.status = 'active' AND account.user_type = 'COMPANY_USER'
  AND EXISTS (
    SELECT 1 FROM company_users membership JOIN companies company ON company.id = membership.company_id
    WHERE membership.user_id = account.id AND membership.status = 'active'
      AND company.organization_id = $1 AND company.status = 'active'
  )
`;

type OrganizationProfile = Omit<UpdateOrganizationProfileDto, 'version'> & {
  id: number;
  slug: string;
  status: string;
  version: string;
  workforce_reporting_enabled: boolean;
};

type DiscoverableOrganization = {
  id: number;
  name: string;
  canManageAppointments: boolean;
  canUseCentralHr: boolean;
  canViewWorkforceReport: boolean;
};

type DirectoryCompany = {
  id: number;
  name: string;
  slug: string;
  canEnter: boolean;
};

type Appointment = {
  id: number;
  organization_id: number;
  user_id: number;
  role: OrganizationRole;
  all_companies: boolean;
  valid_from: string;
  valid_to: string | null;
  granted_at: Date;
  revoked_at: Date | null;
};

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly securityEvents: SecurityEventsService,
    private readonly companies: CompaniesService,
  ) {}

  async discover(actor: AuthenticatedUser) {
    if (actor.scope === 'platform') {
      this.requirePlatformAccess(actor);
      return this.dataSource.query<DiscoverableOrganization[]>(
        'SELECT id, name, true AS "canManageAppointments", false AS "canUseCentralHr", false AS "canViewWorkforceReport" FROM organizations ORDER BY name, id',
      );
    }
    return this.dataSource.query<DiscoverableOrganization[]>(
      `
        SELECT organization.id, organization.name,
          bool_or(appointment.role = 'ORGANIZATION_ADMIN' AND appointment.all_companies) AS "canManageAppointments",
          bool_or(appointment.role = 'CENTRAL_HR') AS "canUseCentralHr",
          (bool_or(appointment.role = 'CENTRAL_HR') AND ${workforceReportingEnabled}) AS "canViewWorkforceReport"
        FROM organization_appointments appointment
        JOIN organizations organization ON organization.id = appointment.organization_id
        WHERE appointment.user_id = $1 AND organization.status = 'active' AND ${activeAppointment}
        GROUP BY organization.id ORDER BY organization.name, organization.id
      `,
      [actor.id],
    );
  }

  async authorize(
    actor: AuthenticatedUser,
    organizationId: number,
    action: Exclude<OrganizationAction, 'discover'>,
    manager = this.dataSource.manager,
  ) {
    if (actor.scope === 'platform') {
      if (action === 'workforce-reporting' || action === 'central-hr')
        throw new ForbiddenException('A Central HR appointment is required');
      this.requirePlatformAccess(actor);
      const [organization] = await manager.query<{ id: number }[]>(
        'SELECT id FROM organizations WHERE id = $1',
        [organizationId],
      );
      if (!organization) throw new NotFoundException('Organization not found');
      return;
    }
    const [access] = await manager.query<{ permitted: boolean }[]>(
      `
        SELECT EXISTS (
          SELECT 1 FROM organization_appointments appointment
          JOIN organizations organization ON organization.id = appointment.organization_id
          WHERE appointment.user_id = $1 AND organization.id = $2
            AND organization.status = 'active' AND ${activeAppointment}
            AND (
              $3 = 'directory'
              OR ($3 = 'management' AND appointment.role = 'ORGANIZATION_ADMIN' AND appointment.all_companies)
              OR ($3 = 'central-hr' AND appointment.role = 'CENTRAL_HR')
              OR ($3 = 'workforce-reporting' AND appointment.role = 'CENTRAL_HR' AND ${workforceReportingEnabled})
            )
        ) AS permitted
      `,
      [actor.id, organizationId, action],
    );
    if (!access.permitted) {
      throw new ForbiddenException('Organization access is required');
    }
  }

  async getProfile(organizationId: number, actor: AuthenticatedUser) {
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      await this.authorize(actor, organizationId, 'management', manager);
      return this.readProfile(manager, organizationId);
    });
  }

  async updateProfile(
    organizationId: number,
    dto: UpdateOrganizationProfileDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    return this.dataSource.transaction(async (manager) => {
      await this.lockOrganization(manager, organizationId);
      await this.authorize(actor, organizationId, 'management', manager);
      const current = await this.readProfile(manager, organizationId);
      const { version, name } = dto;
      const details = {
        legal_name: dto.legal_name,
        registration_number: dto.registration_number,
        contact_email: dto.contact_email,
        contact_phone: dto.contact_phone,
        address: dto.address,
      };
      if (version !== current.version) {
        throw new ConflictException(
          'The organization profile has changed. Reload it before saving.',
        );
      }
      const changes = { name, ...details };
      const changedFields = (
        Object.keys(changes) as (keyof typeof changes)[]
      ).filter((field) => changes[field] !== current[field]);
      if (!changedFields.length) return current;

      await manager.query(
        `UPDATE organizations SET name = $2, updated_at = clock_timestamp(),
          metadata = (CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END)
            || jsonb_build_object('profile',
              (CASE WHEN jsonb_typeof(metadata->'profile') = 'object' THEN metadata->'profile' ELSE '{}'::jsonb END)
              || $3::jsonb)
          WHERE id = $1`,
        [organizationId, name, JSON.stringify(details)],
      );
      await this.securityEvents.log(
        {
          eventType: SecurityEventType.ORGANIZATION_PROFILE_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          companyId: null,
          resourceType: 'organization',
          resourceId: organizationId,
          metadata: { changedFields },
          context,
        },
        manager,
      );
      return this.readProfile(manager, organizationId);
    });
  }

  async updateWorkforce(
    id: number,
    dto: UpdateOrganizationWorkforceDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const status = await this.lockOrganization(manager, id);
      await this.authorize(actor, id, 'management', manager);
      const profile = await this.readProfile(manager, id);
      if (dto.version !== profile.version) {
        throw new ConflictException(
          'The organization has changed. Reload it before saving.',
        );
      }
      if (dto.enabled && status !== 'active') {
        throw new ForbiddenException(
          'Only an active organization can enable workforce reporting.',
        );
      }
      if (profile.workforce_reporting_enabled === dto.enabled) return profile;
      await manager.query(
        `UPDATE organizations SET updated_at = clock_timestamp(),
          metadata = (CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END)
            || jsonb_build_object('workforceReportingEnabled', $2::boolean) WHERE id = $1`,
        [id, dto.enabled],
      );
      await this.securityEvents.log(
        {
          eventType: SecurityEventType.ORGANIZATION_WORKFORCE_REPORTING_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          companyId: null,
          resourceType: 'organization',
          resourceId: id,
          oldValues: {
            workforce_reporting_enabled: profile.workforce_reporting_enabled,
          },
          newValues: { workforce_reporting_enabled: dto.enabled },
          metadata: { reason: dto.reason },
          context,
        },
        manager,
      );
      return this.readProfile(manager, id);
    });
  }

  async provisionCompany(
    organizationId: number,
    dto: OrganizationCompanyDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    try {
      return await this.dataSource.transaction(async (manager) => {
        if (
          (await this.lockOrganization(manager, organizationId)) !== 'active'
        ) {
          throw new ForbiddenException(
            'Organization must be active to provision a company.',
          );
        }
        await this.authorize(actor, organizationId, 'management', manager);
        const {
          data: { company, administrator },
        } = await this.companies.createCompanyWithAdministrator(
          dto,
          manager,
          organizationId,
        );
        await this.securityEvents.log(
          {
            eventType: SecurityEventType.ORGANIZATION_COMPANY_PROVISIONED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor: {
              ...actor,
              companyId: undefined,
              companyMembershipId: undefined,
            },
            companyId: company.id,
            targetUserId: administrator.id,
            resourceType: 'company',
            resourceId: company.id,
            newValues: {
              organization_id: organizationId,
              slug: company.slug,
              status: company.status,
            },
            context,
          },
          manager,
        );
        return { id: company.id, name: company.name, slug: company.slug };
      });
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string }).code === '23505'
      ) {
        throw new ConflictException(
          'The company slug or administrator sign-in details are already in use.',
        );
      }
      throw error;
    }
  }

  async searchAppointmentCandidates(
    organizationId: number,
    actor: AuthenticatedUser,
    search: string,
  ) {
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      await this.authorize(actor, organizationId, 'management', manager);
      return manager.query<{ id: number; name: string; email: string }[]>(
        `SELECT account.id, concat_ws(' ', account.first_name, account.last_name) AS name, account.email
          FROM users account
          WHERE ${eligibleOrganizationMember} AND account.id <> $3
            AND strpos(lower(concat_ws(' ', account.first_name, account.last_name, account.email)), lower($2)) > 0
          ORDER BY name, account.id LIMIT 25`,
        [organizationId, search, actor.id],
      );
    });
  }

  listCompanies(
    actor: AuthenticatedUser,
    organizationId: number,
    manager = this.dataSource.manager,
    purpose: 'directory' | 'central-hr' | 'workforce-reporting' = 'directory',
  ) {
    // Check each row in the query, so a restricted appointment cannot widen a
    // company filter or rely on a roster loaded before a grant was revoked.
    return manager.query<DirectoryCompany[]>(
      `
        SELECT company.id, company.name, company.slug,
          EXISTS (
            SELECT 1 FROM company_users member WHERE member.company_id = company.id
              AND member.user_id = $2 AND member.status = 'active'
          ) AS "canEnter"
        FROM companies company
        JOIN organizations organization ON organization.id = company.organization_id
        WHERE organization.id = $1 AND company.status = 'active'
          AND (NOT $4::boolean OR ${workforceReportingEnabled}) AND (
          $3::boolean OR (
            organization.status = 'active' AND EXISTS (
              SELECT 1 FROM organization_appointments appointment
              WHERE appointment.organization_id = organization.id AND appointment.user_id = $2
                AND ${activeAppointment}
                AND (NOT $5::boolean OR appointment.role = 'CENTRAL_HR')
                AND (appointment.all_companies OR EXISTS (
                  SELECT 1 FROM organization_appointment_companies scope
                  WHERE scope.appointment_id = appointment.id AND scope.organization_id = organization.id
                    AND scope.company_id = company.id
                ))
            )
          )
        )
        ORDER BY company.name, company.id
      `,
      [
        organizationId,
        actor.id,
        purpose === 'directory' &&
          actor.scope === 'platform' &&
          hasPermission(actor.permissions, 'organizations:manage-access'),
        purpose === 'workforce-reporting',
        purpose !== 'directory',
      ],
    );
  }

  async listAppointments(organizationId: number, actor: AuthenticatedUser) {
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      await this.authorize(actor, organizationId, 'management', manager);
      return manager.query<
        (Omit<Appointment, 'organization_id'> & { company_ids: number[] })[]
      >(
        `
          SELECT appointment.id, appointment.user_id,
            concat_ws(' ', account.first_name, account.last_name) AS user_name,
            appointment.role, appointment.all_companies,
            appointment.valid_from::text, appointment.valid_to::text, appointment.granted_at,
            appointment.revoked_at, ARRAY(
              SELECT scope.company_id FROM organization_appointment_companies scope
              WHERE scope.appointment_id = appointment.id AND scope.organization_id = $1 ORDER BY scope.company_id
            ) AS company_ids
          FROM organization_appointments appointment
          LEFT JOIN users account ON account.id = appointment.user_id
          WHERE appointment.organization_id = $1 ORDER BY appointment.id DESC
        `,
        [organizationId],
      );
    });
  }

  async grant(
    organizationId: number,
    dto: GrantOrganizationAppointmentDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    this.assertCanManageRole(actor, dto.role);
    const companyIds = dto.company_ids ?? [];
    if (dto.all_companies ? companyIds.length > 0 : companyIds.length === 0) {
      throw new BadRequestException(
        'Select all companies or specify the allowed company IDs.',
      );
    }
    if (dto.role === OrganizationRole.ADMIN && !dto.all_companies) {
      throw new BadRequestException(
        'Organization administrators require an organization-wide appointment.',
      );
    }
    if (dto.user_id === actor.id) {
      throw new ForbiddenException('You cannot appoint yourself.');
    }
    return this.dataSource.transaction(async (manager) => {
      if ((await this.lockOrganization(manager, organizationId)) !== 'active') {
        throw new ForbiddenException(
          'Organization must be active to grant an appointment.',
        );
      }
      await this.authorize(actor, organizationId, 'management', manager);
      const [eligible] = await manager.query<{ id: number }[]>(
        `
          SELECT account.id FROM users account
          WHERE account.id = $2 AND ${eligibleOrganizationMember}
          FOR SHARE OF account
        `,
        [organizationId, dto.user_id],
      );
      if (!eligible)
        throw new NotFoundException(
          'Active organization company member not found',
        );

      if (companyIds.length) {
        const companies = await manager.query<{ id: number }[]>(
          'SELECT id FROM companies WHERE organization_id = $1 AND id = ANY($2::int[]) AND status = $3 ORDER BY id FOR SHARE',
          [organizationId, companyIds, 'active'],
        );
        if (companies.length !== companyIds.length) {
          throw new BadRequestException(
            'Every company must be active and belong to this organization.',
          );
        }
      }

      const [{ today }] = await manager.query<{ today: string }[]>(
        "SELECT timezone('UTC', now())::date::text AS today",
      );
      const validFrom = dto.valid_from ?? today;
      const validTo = dto.valid_to ?? null;
      if (validTo && (validTo < validFrom || validTo < today)) {
        throw new BadRequestException(
          'The appointment end date must be on or after the start date and today.',
        );
      }
      const [overlap] = await manager.query<{ id: number }[]>(
        `
          SELECT id FROM organization_appointments
          WHERE organization_id = $1 AND user_id = $2 AND role = $3 AND revoked_at IS NULL
            AND valid_from <= COALESCE($5::date, 'infinity'::date)
            AND COALESCE(valid_to, 'infinity'::date) >= $4::date
          LIMIT 1
        `,
        [organizationId, dto.user_id, dto.role, validFrom, validTo],
      );
      if (overlap)
        throw new ConflictException(
          'An appointment for this role overlaps the requested dates.',
        );

      const [appointment] = await manager.query<Appointment[]>(
        `
          INSERT INTO organization_appointments
            (organization_id, user_id, role, all_companies, valid_from, valid_to, reason, granted_by_user_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          RETURNING id, organization_id, user_id, role, all_companies,
            valid_from::text, valid_to::text, granted_at, revoked_at
        `,
        [
          organizationId,
          dto.user_id,
          dto.role,
          dto.all_companies,
          validFrom,
          validTo,
          dto.reason,
          actor.id,
        ],
      );
      if (companyIds.length) {
        await manager.query(
          'INSERT INTO organization_appointment_companies (organization_id, appointment_id, company_id) SELECT $1, $2, company_id FROM unnest($3::int[]) AS company_id',
          [organizationId, appointment.id, companyIds],
        );
      }
      const assigned = { ...appointment, company_ids: companyIds };
      await this.securityEvents.log(
        {
          eventType: SecurityEventType.ORGANIZATION_APPOINTMENT_GRANTED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          companyId: null,
          targetUserId: dto.user_id,
          resourceType: 'organization_appointment',
          resourceId: appointment.id,
          reason: dto.reason,
          newValues: assigned,
          context,
        },
        manager,
      );
      return assigned;
    });
  }

  async revoke(
    organizationId: number,
    appointmentId: number,
    actor: AuthenticatedUser,
    reason: string,
    context: AuditRequestContext,
  ) {
    if (appointmentId < 1 || appointmentId > 2_147_483_647) {
      throw new BadRequestException('Invalid organization appointment ID.');
    }
    return this.dataSource.transaction(async (manager) => {
      await this.lockOrganization(manager, organizationId);
      await this.authorize(actor, organizationId, 'management', manager);
      const [appointment] = await manager.query<Appointment[]>(
        'SELECT id, user_id, role, revoked_at FROM organization_appointments WHERE organization_id = $1 AND id = $2 FOR UPDATE',
        [organizationId, appointmentId],
      );
      if (!appointment) throw new NotFoundException('Appointment not found');
      this.assertCanManageRole(actor, appointment.role);
      if (appointment.revoked_at)
        return { id: appointment.id, revoked_at: appointment.revoked_at };

      const [revoked] = await manager.query<{ revoked_at: Date }[]>(
        `
          WITH revoked AS (
            UPDATE organization_appointments
            SET revoked_at = now(), revoked_by_user_id = $3, revocation_reason = $4
            WHERE organization_id = $1 AND id = $2 RETURNING revoked_at
          ) SELECT revoked_at FROM revoked
        `,
        [organizationId, appointmentId, actor.id, reason],
      );
      await this.securityEvents.log(
        {
          eventType: SecurityEventType.ORGANIZATION_APPOINTMENT_REVOKED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          companyId: null,
          targetUserId: appointment.user_id,
          resourceType: 'organization_appointment',
          resourceId: appointment.id,
          reason,
          newValues: {
            organization_id: organizationId,
            role: appointment.role,
            revoked_at: revoked.revoked_at,
          },
          context,
        },
        manager,
      );
      return { id: appointment.id, revoked_at: revoked.revoked_at };
    });
  }

  private requirePlatformAccess(actor: AuthenticatedUser) {
    if (!hasPermission(actor.permissions, 'organizations:manage-access')) {
      throw new ForbiddenException('Platform organization access is required');
    }
  }

  private async readProfile(manager: EntityManager, id: number) {
    const [profile] = await manager.query<OrganizationProfile[]>(
      `SELECT id, name, slug, status, EXTRACT(EPOCH FROM updated_at)::text AS version,
        COALESCE(metadata->'profile'->>'legal_name', '') AS legal_name,
        COALESCE(metadata->'profile'->>'registration_number', '') AS registration_number,
        COALESCE(metadata->'profile'->>'contact_email', '') AS contact_email,
        COALESCE(metadata->'profile'->>'contact_phone', '') AS contact_phone,
        COALESCE(metadata->'profile'->>'address', '') AS address,
        ${workforceReportingEnabled} AS workforce_reporting_enabled
      FROM organizations organization WHERE id = $1`,
      [id],
    );
    if (!profile) throw new NotFoundException('Organization not found');
    return profile;
  }

  private assertCanManageRole(
    actor: AuthenticatedUser,
    role: OrganizationRole,
  ) {
    if (role === OrganizationRole.ADMIN && actor.scope !== 'platform') {
      throw new ForbiddenException(
        'Only an authorized platform administrator may manage organization administrators.',
      );
    }
  }

  private async lockOrganization(manager: EntityManager, id: number) {
    const [organization] = await manager.query<{ status: string }[]>(
      'SELECT status FROM organizations WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (!organization) throw new NotFoundException('Organization not found');
    return organization.status;
  }
}
