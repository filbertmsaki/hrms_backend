import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { CompaniesService } from '../../companies/companies.service';
import type { CompanySummary } from '../../companies/interfaces/company-membership-context.interface';
import {
  EvaluationTemplate,
  EvaluationTemplateVersion,
} from '../kpi/evaluation.entities';
import { KpiTemplate } from '../kpi/kpi.entities';
import { HrEvidenceService } from '../shared/hr-evidence.service';

type Kind = 'KPI' | 'APPRAISAL';
type KpiCopy = Pick<
  KpiTemplate,
  | 'description'
  | 'category'
  | 'departmentClassification'
  | 'strategicObjective'
  | 'measurementType'
  | 'measurementUnit'
  | 'direction'
  | 'frequency'
>;
type GroupTemplate = {
  id: number;
  kind: Kind;
  code: string;
  name: string;
  payload: KpiCopy | EvaluationTemplateVersion['config'];
  withdrawn_at: string | null;
};

export class ShareHrTemplateDto {
  @IsIn(['KPI', 'APPRAISAL']) kind: Kind;
  @IsInt() @Min(1) templateId: number;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  companyIds: number[];
}

export class AdoptHrTemplateDto {
  @Matches(/^[A-Z0-9][A-Z0-9_-]{1,79}$/) code: string;
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(160) name?: string;
}

export function actorForCompany(
  actor: AuthenticatedUser,
  company: CompanySummary,
): AuthenticatedUser {
  return {
    ...actor,
    companyId: company.companyId,
    companyName: company.companyName,
    companySlug: company.companySlug,
    companyMembershipId: company.membershipId,
    employeeId: company.employeeId ?? undefined,
    employeeNo: company.employeeNo ?? undefined,
    companyModules: company.modules,
    roles: company.roles,
    permissions: company.permissions,
    grants: company.grants,
    systemRoles: company.systemRoles,
    scopeOverrides: undefined,
    narrowedFor: undefined,
    permissionScopeGroups: undefined,
  };
}

@Injectable()
export class GroupTemplatesService {
  constructor(
    private readonly db: DataSource,
    private readonly companies: CompaniesService,
    private readonly access: HrEvidenceService,
  ) {}

  private admin(actor: AuthenticatedUser) {
    return this.access.companyPermission(actor, 'kpi:administer').companyId;
  }

  async library(actor: AuthenticatedUser) {
    const companyId = this.admin(actor);
    const [companies, kpis, appraisals, templates] = await Promise.all([
      this.companies.listUserCompanies(actor.id),
      this.db.query<
        Array<{ id: number; code: string; name: string; kind: 'KPI' }>
      >(
        `SELECT id, code, name, 'KPI' AS kind FROM phase1a_kpi_templates WHERE company_id = $1 AND status = 'published' ORDER BY name`,
        [companyId],
      ),
      this.db.query<
        Array<{ id: number; code: string; name: string; kind: 'APPRAISAL' }>
      >(
        `SELECT DISTINCT ON (template.id) template.id, template.code, version.name, 'APPRAISAL' AS kind
        FROM phase4_evaluation_templates template JOIN phase4_evaluation_template_versions version
          ON version.company_id = template.company_id AND version.template_id = template.id AND version.published_at IS NOT NULL
        WHERE template.company_id = $1 ORDER BY template.id, version.version DESC`,
        [companyId],
      ),
      this.db.query<
        Array<{
          id: number;
          kind: 'KPI' | 'APPRAISAL';
          code: string;
          name: string;
          version: number;
          sourceCompany: string;
          canWithdraw: boolean;
          withdrawnAt: Date | null;
          adoptedCode: string | null;
        }>
      >(
        `SELECT item.id, item.kind, item.code, item.name, item.version, company.name AS "sourceCompany",
          item.source_company_id = $1 AS "canWithdraw", item.withdrawn_at AS "withdrawnAt", adoption.code AS "adoptedCode"
        FROM hr_group_template_versions item JOIN companies company ON company.id = item.source_company_id AND company.status = 'active'
        LEFT JOIN hr_group_template_audiences audience ON audience.group_template_id = item.id AND audience.company_id = $1
        LEFT JOIN hr_group_template_adoptions adoption ON adoption.group_template_id = item.id AND adoption.company_id = $1
        WHERE item.source_company_id = $1 OR (audience.company_id = $1 AND (item.withdrawn_at IS NULL OR adoption.template_id IS NOT NULL))
        ORDER BY item.published_at DESC, item.id DESC`,
        [companyId],
      ),
    ]);
    const destinations = companies
      .filter((company) => {
        if (company.companyId === companyId) return false;
        try {
          this.admin(actorForCompany(actor, company));
          return true;
        } catch (error) {
          if (error instanceof ForbiddenException) return false;
          throw error;
        }
      })
      .map(({ companyId, companyName }) => ({ companyId, companyName }));
    return { sources: [...kpis, ...appraisals], destinations, templates };
  }

  share(actor: AuthenticatedUser, dto: ShareHrTemplateDto) {
    const companyId = this.admin(actor);
    if (dto.companyIds.includes(companyId))
      throw new BadRequestException('Choose destination companies.');
    return this.db.transaction(async (manager) => {
      const memberships = await this.companies.listUserCompanies(
        actor.id,
        manager,
      );
      for (const target of dto.companyIds) {
        const membership = memberships.find(
          (item) => item.companyId === target,
        );
        if (!membership)
          throw new ForbiddenException(
            'A destination company is outside your active memberships.',
          );
        this.admin(actorForCompany(actor, membership));
      }
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`hr-template:${companyId}:${dto.kind}:${dto.templateId}`],
      );
      let template: {
        code: string;
        name: string;
        payload: GroupTemplate['payload'];
      };
      if (dto.kind === 'KPI') {
        const source = await manager.findOneBy(KpiTemplate, {
          companyId,
          id: dto.templateId,
          status: 'published',
        });
        if (!source)
          throw new NotFoundException('Published KPI template not found.');
        const {
          code,
          name,
          description,
          category,
          departmentClassification,
          strategicObjective,
          measurementType,
          measurementUnit,
          direction,
          frequency,
        } = source;
        template = {
          code,
          name,
          payload: {
            description,
            category,
            departmentClassification,
            strategicObjective,
            measurementType,
            measurementUnit,
            direction,
            frequency,
          },
        };
      } else {
        const source = await manager.findOneBy(EvaluationTemplate, {
          companyId,
          id: dto.templateId,
        });
        const [published] = await manager.query<
          Array<{ name: string; config: EvaluationTemplateVersion['config'] }>
        >(
          `SELECT name, config
          FROM phase4_evaluation_template_versions WHERE company_id = $1 AND template_id = $2 AND published_at IS NOT NULL
          ORDER BY version DESC LIMIT 1`,
          [companyId, dto.templateId],
        );
        if (!source || !published)
          throw new NotFoundException(
            'Published appraisal template not found.',
          );
        template = {
          code: source.code,
          name: published.name,
          payload: published.config,
        };
      }
      const [version] = await manager.query<
        Array<{ id: number; version: number }>
      >(
        `INSERT INTO hr_group_template_versions
        (source_company_id, kind, source_template_id, version, code, name, payload, published_by)
        SELECT $1::int, $2::varchar, $3::int, COALESCE(MAX(version), 0) + 1, $4::varchar, $5::varchar, $6::jsonb, $7::int
        FROM hr_group_template_versions
        WHERE source_company_id = $1 AND kind = $2 AND source_template_id = $3 RETURNING id, version`,
        [
          companyId,
          dto.kind,
          dto.templateId,
          template.code,
          template.name,
          JSON.stringify(template.payload),
          actor.id,
        ],
      );
      await manager.query(
        `INSERT INTO hr_group_template_audiences (group_template_id, company_id)
        SELECT $1, UNNEST($2::int[])`,
        [version.id, dto.companyIds],
      );
      return version;
    });
  }

  async adopt(actor: AuthenticatedUser, id: number, dto: AdoptHrTemplateDto) {
    const companyId = this.admin(actor);
    try {
      return await this.db.transaction(async (manager) => {
        const [template] = await manager.query<GroupTemplate[]>(
          `SELECT item.* FROM hr_group_template_versions item
          JOIN companies company ON company.id = item.source_company_id AND company.status = 'active'
          JOIN hr_group_template_audiences audience ON audience.group_template_id = item.id AND audience.company_id = $2
          WHERE item.id = $1 FOR UPDATE OF item`,
          [id, companyId],
        );
        if (!template)
          throw new NotFoundException(
            'Shared template not available in this company.',
          );
        const [prior] = await manager.query<
          Array<{ templateId: number; code: string }>
        >(
          `SELECT template_id AS "templateId", code
          FROM hr_group_template_adoptions WHERE group_template_id = $1 AND company_id = $2`,
          [id, companyId],
        );
        if (prior) {
          if (prior.code !== dto.code)
            throw new ConflictException(
              `This version was already adopted as ${prior.code}.`,
            );
          return prior;
        }
        if (template.withdrawn_at)
          throw new NotFoundException('Shared template was withdrawn.');
        const { code } = dto;
        const name = dto.name?.trim() || template.name;
        const createdBy = actor.id;
        let templateId: number;
        if (template.kind === 'KPI') {
          const local = await manager.save(KpiTemplate, {
            ...(template.payload as KpiCopy),
            companyId,
            code,
            name,
            status: 'draft',
            createdBy,
          });
          templateId = local.id;
        } else {
          const local = await manager.save(EvaluationTemplate, {
            companyId,
            code,
            createdBy,
          });
          await manager.save(EvaluationTemplateVersion, {
            companyId,
            templateId: local.id,
            version: 1,
            name,
            createdBy,
            config: template.payload as EvaluationTemplateVersion['config'],
            publishedAt: null,
          });
          templateId = local.id;
        }
        await manager.query(
          `INSERT INTO hr_group_template_adoptions (group_template_id, company_id, template_id, code, adopted_by)
          VALUES ($1,$2,$3,$4,$5)`,
          [id, companyId, templateId, code, createdBy],
        );
        return { templateId, code };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('A local template already uses this code.');
      throw error;
    }
  }

  async withdraw(actor: AuthenticatedUser, id: number) {
    const companyId = this.admin(actor);
    const rows = await this.db.query<Array<{ id: number }>>(
      `WITH withdrawn AS (
      UPDATE hr_group_template_versions SET withdrawn_at = COALESCE(withdrawn_at, now()), withdrawn_by = COALESCE(withdrawn_by, $3)
      WHERE id = $1 AND source_company_id = $2 RETURNING id
    ) SELECT id FROM withdrawn`,
      [id, companyId, actor.id],
    );
    if (!rows.length)
      throw new NotFoundException('Published group template not found.');
    return { id };
  }
}
