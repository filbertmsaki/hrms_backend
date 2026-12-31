import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventsService } from '../security/security-events.service';
import {
  CentralHrService,
  centralHrTemplatePermission,
  hasCompanyWidePermission,
} from './central-hr.service';
import {
  centralHrAreas,
  type AdoptCentralHrTemplateDto,
  type CentralHrArea,
  type PublishCentralHrTemplateDto,
} from './dtos/central-hr.dto';
import { OrganizationsService } from './organizations.service';

type Template = {
  id: number;
  area: CentralHrArea;
  code: string;
  version: number;
  title: string;
  content: string;
  approval_reference: string;
};

type Adoption = Template & {
  revision: number;
  title_override: string | null;
  content_override: string | null;
};

@Injectable()
export class CentralHrTemplatesService {
  constructor(
    private readonly database: DataSource,
    private readonly centralHr: CentralHrService,
    private readonly organizations: OrganizationsService,
    private readonly events: SecurityEventsService,
  ) {}

  catalog(
    organizationId: number,
    actor: AuthenticatedUser,
    companyId?: number,
  ) {
    return this.database.transaction('REPEATABLE READ', async (manager) => {
      const { localActors } = await this.centralHr.scope(
        manager,
        actor,
        organizationId,
        companyId,
      );
      const local =
        companyId === undefined
          ? undefined
          : localActors.find((candidate) => candidate.companyId === companyId);
      const canAdopt = local
        ? centralHrAreas.filter((area) =>
            hasCompanyWidePermission(local, [
              centralHrTemplatePermission[area],
            ]),
          )
        : [];
      const templates = await this.latest(manager, organizationId);
      const adoptions =
        companyId === undefined
          ? []
          : await manager.query<Adoption[]>(
              `SELECT version.id, version.area, version.code, version.version, version.title, version.content,
          adoption.approval_reference, adoption.title_override, adoption.content_override, adoption.revision
        FROM company_hr_template_adoptions adoption JOIN organization_hr_template_versions version
          ON (version.organization_id, version.id) = (adoption.organization_id, adoption.version_id)
        WHERE adoption.organization_id = $1 AND adoption.company_id = $2 AND adoption.area = ANY($3::text[])
        ORDER BY version.area, version.code`,
              [organizationId, companyId, canAdopt],
            );
      return { templates, adoptions, canAdopt };
    });
  }

  published(organizationId: number, actor: AuthenticatedUser) {
    return this.database.transaction('REPEATABLE READ', async (manager) => {
      await this.organizations.authorize(
        actor,
        organizationId,
        'management',
        manager,
      );
      return this.latest(manager, organizationId);
    });
  }

  publish(
    organizationId: number,
    actor: AuthenticatedUser,
    dto: PublishCentralHrTemplateDto,
    context: AuditRequestContext,
  ) {
    return this.database.transaction(async (manager) => {
      await this.lockActiveOrganization(manager, organizationId);
      await this.organizations.authorize(
        actor,
        organizationId,
        'management',
        manager,
      );
      const [published] = await manager.query<Template[]>(
        `INSERT INTO organization_hr_template_versions
          (organization_id, area, code, version, title, content, approval_reference, published_by)
        VALUES ($1::int, $2::varchar, $3::varchar, (
          SELECT COALESCE(MAX(version), 0) + 1 FROM organization_hr_template_versions
          WHERE organization_id = $1 AND area = $2 AND code = $3
        ), $4, $5, $6, $7)
        RETURNING id, area, code, version, title, content, approval_reference`,
        [
          organizationId,
          dto.area,
          dto.code,
          dto.title,
          dto.content,
          dto.approval_reference,
          actor.id,
        ],
      );
      await this.events.log(
        {
          eventType: SecurityEventType.ORGANIZATION_HR_TEMPLATE_PUBLISHED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          companyId: null,
          resourceType: 'hr_template_version',
          resourceId: published.id,
          reason: dto.approval_reference,
          newValues: {
            organizationId,
            area: dto.area,
            code: dto.code,
            version: published.version,
          },
          context,
        },
        manager,
      );
      return published;
    });
  }

  adopt(
    organizationId: number,
    companyId: number,
    actor: AuthenticatedUser,
    dto: AdoptCentralHrTemplateDto,
    context: AuditRequestContext,
  ) {
    if (companyId < 1 || companyId > 2_147_483_647)
      throw new BadRequestException('Invalid company ID.');
    return this.database.transaction(async (manager) => {
      await this.lockActiveOrganization(manager, organizationId);
      const [target] = await manager.query<{ id: number }[]>(
        `SELECT id FROM companies WHERE id = $1 AND organization_id = $2 AND status = 'active' FOR UPDATE`,
        [companyId, organizationId],
      );
      if (!target)
        throw new ForbiddenException(
          'This company is outside your Central HR appointment.',
        );
      const { localActors } = await this.centralHr.scope(
        manager,
        actor,
        organizationId,
        companyId,
      );
      const local = localActors.find(
        (candidate) => candidate.companyId === companyId,
      );
      if (!local)
        throw new ForbiddenException(
          'An active company membership is required.',
        );
      const [version] = await manager.query<Template[]>(
        `SELECT id, area, code, version FROM organization_hr_template_versions
         WHERE id = $1 AND organization_id = $2`,
        [dto.version_id, organizationId],
      );
      if (!version)
        throw new NotFoundException(
          'Published template version was not found.',
        );
      if (
        !hasCompanyWidePermission(local, [
          centralHrTemplatePermission[version.area],
        ])
      ) {
        throw new ForbiddenException(
          'The company template permission is required.',
        );
      }
      const [current] = await manager.query<
        { revision: number; version_id: number }[]
      >(
        `SELECT revision, version_id FROM company_hr_template_adoptions
         WHERE organization_id = $1 AND company_id = $2 AND area = $3 AND code = $4`,
        [organizationId, companyId, version.area, version.code],
      );
      if ((current?.revision ?? 0) !== dto.revision) {
        throw new ConflictException(
          'The company template changed. Reload it before saving.',
        );
      }
      if (current?.version_id !== version.id) {
        const [latest] = await manager.query<{ id: number }[]>(
          `SELECT id FROM organization_hr_template_versions WHERE organization_id = $1 AND area = $2 AND code = $3
           ORDER BY version DESC LIMIT 1`,
          [organizationId, version.area, version.code],
        );
        if (latest.id !== version.id)
          throw new ConflictException(
            'A newer template version is available. Reload the catalog.',
          );
      }
      const [result] = await manager.query<{ revision: number }[]>(
        `INSERT INTO company_hr_template_adoptions
           (organization_id, company_id, area, code, version_id, title_override, content_override, approval_reference, adopted_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (company_id, area, code) DO UPDATE SET version_id = EXCLUDED.version_id,
           revision = company_hr_template_adoptions.revision + 1, title_override = EXCLUDED.title_override,
           content_override = EXCLUDED.content_override, approval_reference = EXCLUDED.approval_reference,
           adopted_by = EXCLUDED.adopted_by, updated_at = now() RETURNING revision`,
        [
          organizationId,
          companyId,
          version.area,
          version.code,
          version.id,
          dto.title_override ?? null,
          dto.content_override ?? null,
          dto.approval_reference,
          actor.id,
        ],
      );
      await this.events.log(
        {
          eventType: SecurityEventType.COMPANY_HR_TEMPLATE_ADOPTED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: local,
          companyId,
          resourceType: 'company_hr_template',
          resourceId: version.id,
          reason: dto.approval_reference,
          oldValues: current ?? null,
          newValues: {
            organizationId,
            area: version.area,
            code: version.code,
            version: version.version,
            revision: result.revision,
            hasOverride: Boolean(dto.title_override || dto.content_override),
          },
          context,
        },
        manager,
      );
      return { version_id: version.id, revision: result.revision };
    });
  }

  private latest(manager: EntityManager, organizationId: number) {
    return manager.query<Template[]>(
      `SELECT DISTINCT ON (area, code) id, area, code, version, title, content, approval_reference
       FROM organization_hr_template_versions WHERE organization_id = $1 ORDER BY area, code, version DESC`,
      [organizationId],
    );
  }

  private async lockActiveOrganization(manager: EntityManager, id: number) {
    const [organization] = await manager.query<{ status: string }[]>(
      'SELECT status FROM organizations WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (organization?.status !== 'active')
      throw new ForbiddenException('An active organization is required.');
  }
}
