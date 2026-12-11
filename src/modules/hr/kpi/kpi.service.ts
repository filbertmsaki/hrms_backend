import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, IsNull, Repository } from 'typeorm';
import Decimal from 'decimal.js';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { Company } from '../../companies/entities/company.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Department } from '../departments/entities/department.entity';
import { Employee } from '../employees/entities/employee.entity';
import {
  DailyActivityEntry,
  DailyActivityReport,
} from '../work-activities/entities/daily-activity.entities';
import { User } from '../../users/entities/user.entity';
import { HrAccessService } from '../shared/hr-access.service';
import { KpiPeriodNotificationService } from './kpi-period-notification.service';
import { KpiAssignmentNotificationService } from './kpi-assignment-notification.service';
import { ScorecardTemplate } from './scorecard.entities';
import {
  AssignmentDto,
  AssignmentUpdateDto,
  DefinitionDto,
  EmployeeKpiProposalDto,
  PeriodDto,
  PeriodTimezoneDto,
  ReviseKpiProposalDto,
  TargetRevisionDto,
  TemplateDto,
} from './dto/kpi.dto';
import {
  KpiAssignment,
  KpiDefinition,
  KpiDefinitionVersion,
  KpiPeriod,
  KpiTargetRevision,
  KpiTemplate,
  KpiSubject,
} from './kpi.entities';
import {
  validateMeasurement,
  validatePeriod,
  validateTarget,
} from './kpi-policy';
import { KPI_PERMISSIONS as P, kpiCan } from './kpi-permissions';
import {
  hasAnyPermission,
  hasPermission,
} from '../../../common/utils/permission.util';

const administrators = [P.administer];
const assigners = [P.manage];
const readers = [P.read];
function validateActivityAggregation(
  dto: Pick<DefinitionDto, 'activityAggregation' | 'measurementType'>,
) {
  if (dto.activityAggregation === 'sum' && dto.measurementType !== 'numeric')
    throw new BadRequestException('Activity sums require a numeric KPI.');
  if (
    dto.activityAggregation === 'ratio' &&
    dto.measurementType !== 'percentage'
  )
    throw new BadRequestException('Activity ratios require a percentage KPI.');
}
const unavailableSubjectMessages = new Set([
  'Employee does not belong to active company',
  'Department does not belong to active company',
  'Branch does not belong to active company',
]);

@Injectable()
export class KpiService {
  private readonly logger = new Logger(KpiService.name);
  private readonly unavailableAssignmentIds = new Set<number>();
  constructor(
    private readonly db: DataSource,
    @InjectRepository(KpiDefinition)
    private readonly definitions: Repository<KpiDefinition>,
    @InjectRepository(KpiDefinitionVersion)
    private readonly versions: Repository<KpiDefinitionVersion>,
    @InjectRepository(KpiTemplate)
    private readonly templates: Repository<KpiTemplate>,
    @InjectRepository(KpiPeriod)
    private readonly periods: Repository<KpiPeriod>,
    @InjectRepository(KpiAssignment)
    private readonly assignments: Repository<KpiAssignment>,
    @InjectRepository(KpiTargetRevision)
    private readonly targets: Repository<KpiTargetRevision>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(Department)
    private readonly departments: Repository<Department>,
    @InjectRepository(Branch) private readonly branches: Repository<Branch>,
    @InjectRepository(Company) private readonly companies: Repository<Company>,
    private readonly access: HrAccessService,
    private readonly periodNotifications: KpiPeriodNotificationService,
    private readonly assignmentNotifications: KpiAssignmentNotificationService,
  ) {}

  private company(actor: AuthenticatedUser): number {
    return this.access.ensureActorCompanyId(actor);
  }
  private requireRole(actor: AuthenticatedUser, roles: string[]): void {
    if (!hasAnyPermission(actor.permissions, roles))
      throw new ForbiddenException('KPI access denied');
    if (
      kpiCan(actor, P.read) &&
      !hasAnyPermission(actor.permissions, assigners) &&
      !this.access.hasCompanyScope(actor)
    )
      throw new ForbiddenException('Company KPI scope is required');
  }
  private requireAssignmentPermission(
    actor: AuthenticatedUser,
    permission: string,
  ): void {
    if (hasAnyPermission(actor.permissions, assigners)) return;
    if (
      hasPermission(actor.permissions, permission) &&
      (this.access.hasCompanyScope(actor) ||
        this.access.hasBranchScope(actor) ||
        this.access.hasDepartmentScope(actor) ||
        this.access.hasTeamScope(actor))
    )
      return;
    throw new ForbiddenException('KPI assignment permission required');
  }
  private requireAssignmentRead(actor: AuthenticatedUser): void {
    if (
      hasAnyPermission(actor.permissions, readers) ||
      [
        'kpi_assignments:read',
        'kpi_assignments:create',
        'kpi_assignments:update',
        'kpi_targets:revise',
      ].some((permission) => hasPermission(actor.permissions, permission))
    )
      return;
    throw new ForbiddenException('KPI assignment read permission required');
  }
  private requireCompanyWrite(actor: AuthenticatedUser): void {
    this.requireRole(actor, administrators);
    if (!this.access.hasCompanyScope(actor))
      throw new ForbiddenException('Company KPI scope is required');
  }
  private canManageDefinitions(actor: AuthenticatedUser): boolean {
    return (
      hasAnyPermission(actor.permissions, assigners) ||
      hasPermission(actor.permissions, 'kpi_definitions:create')
    );
  }
  private requireDefinitionWrite(actor: AuthenticatedUser): void {
    this.company(actor);
    if (!this.canManageDefinitions(actor))
      throw new ForbiddenException('KPI creation access is required');
  }
  private requireDefinitionRead(actor: AuthenticatedUser): void {
    if (this.canManageDefinitions(actor)) return;
    this.requireAssignmentRead(actor);
  }
  private async owner(
    companyId: number,
    employeeId?: number,
  ): Promise<number | null> {
    if (!employeeId) return null;
    const employee = await this.employees.findOneBy({
      id: employeeId,
      company_id: companyId,
    });
    if (!employee)
      throw new BadRequestException('Owner does not belong to active company');
    return employeeId;
  }
  private normalizeCode(code: string): string {
    const normalized = code?.trim().toUpperCase();
    if (
      !normalized ||
      !(
        /^[A-Z][A-Z0-9_-]{1,79}$/.test(normalized) || /^\d{5}$/.test(normalized)
      )
    )
      throw new BadRequestException(
        'KPI identifier must be five digits or use 2–80 letters, digits, _ or -',
      );
    return normalized;
  }
  private versionPayload(
    dto: DefinitionDto,
    ownerEmployeeId: number | null,
    includePreferredPeriod = true,
  ) {
    return {
      name: dto.name.trim(),
      description: dto.description?.trim() || null,
      category: dto.category.trim(),
      strategicObjective: dto.strategicObjective?.trim() || null,
      measurementType: dto.measurementType,
      measurementUnit: dto.measurementUnit?.trim() || null,
      direction: dto.direction,
      frequency: dto.frequency,
      activityAggregation: dto.activityAggregation ?? 'manual',
      ...(includePreferredPeriod
        ? { preferredPeriodId: dto.preferredPeriodId ?? null }
        : {}),
      ownerEmployeeId,
    };
  }
  private async validatePreferredPeriod(
    companyId: number,
    dto: Pick<DefinitionDto, 'frequency' | 'preferredPeriodId'>,
  ) {
    if (!dto.preferredPeriodId) return;
    const period = await this.periods.findOneBy({
      id: dto.preferredPeriodId,
      companyId,
    });
    if (!period || period.frequency !== dto.frequency)
      throw new BadRequestException(
        'Select a reporting period matching the KPI frequency',
      );
  }
  async createDefinition(actor: AuthenticatedUser, dto: DefinitionDto) {
    this.requireDefinitionWrite(actor);
    const companyId = this.company(actor);
    await this.validatePreferredPeriod(companyId, dto);
    validateMeasurement(
      dto.measurementType,
      dto.measurementUnit,
      dto.direction,
    );
    validateActivityAggregation(dto);
    const ownerEmployeeId = await this.owner(companyId, dto.ownerEmployeeId);
    const code = this.normalizeCode(dto.code);
    try {
      return await this.db.transaction(async (manager) => {
        const definition = await manager.save(
          KpiDefinition,
          manager.create(KpiDefinition, {
            companyId,
            code,
            status: 'draft',
            createdBy: actor.id,
          }),
        );
        const version = await manager.save(
          KpiDefinitionVersion,
          manager.create(KpiDefinitionVersion, {
            ...this.versionPayload(dto, ownerEmployeeId),
            companyId,
            definitionId: definition.id,
            version: 1,
            createdBy: actor.id,
          }),
        );
        return { ...definition, currentVersion: version };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('KPI identifier already exists');
      throw error;
    }
  }

  async createEmployeeProposal(
    actor: AuthenticatedUser,
    dto: EmployeeKpiProposalDto,
  ) {
    const { companyId, employee, period } = await this.proposalInputs(
      actor,
      dto,
    );
    const code = this.normalizeCode(dto.code);
    try {
      const proposal = await this.db.transaction(async (manager) => {
        const definition = await manager.save(
          KpiDefinition,
          manager.create(KpiDefinition, {
            companyId,
            code,
            status: 'draft',
            createdBy: actor.id,
          }),
        );
        const version = await manager.save(
          KpiDefinitionVersion,
          manager.create(KpiDefinitionVersion, {
            ...this.versionPayload(
              { ...dto, preferredPeriodId: period.id },
              employee.id,
            ),
            companyId,
            definitionId: definition.id,
            version: 1,
            createdBy: actor.id,
          }),
        );
        const assignment = await manager.save(
          KpiAssignment,
          manager.create(KpiAssignment, {
            companyId,
            definitionVersionId: version.id,
            periodId: period.id,
            subjectType: 'employee',
            subjectId: employee.id,
            managerEmployeeId: employee.reports_to,
            organizationSnapshot: this.proposalOrganization(employee),
            status: 'pending_approval',
            proposalRevision: 1,
            proposalHistory: [
              this.proposalEvent(actor, 'submitted', version.id),
            ],
            createdBy: actor.id,
          }),
        );
        const target = await manager.save(
          KpiTargetRevision,
          manager.create(KpiTargetRevision, {
            companyId,
            assignmentId: assignment.id,
            revision: 1,
            target: dto.target,
            reason: 'Employee proposal',
            changedBy: actor.id,
          }),
        );
        return {
          ...assignment,
          definitionCode: code,
          definitionVersion: version,
          period,
          currentTarget: target,
        };
      });
      void this.assignmentNotifications.notifyProposal(proposal, dto.name);
      return proposal;
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException(
          'KPI code already exists. Change the code and try again.',
        );
      throw error;
    }
  }

  private async proposalInputs(
    actor: AuthenticatedUser,
    dto: EmployeeKpiProposalDto,
  ) {
    const companyId = this.company(actor);
    if (!actor.employeeId)
      throw new ForbiddenException('Employee identity required');
    const employee = await this.employees.findOneBy({
      id: actor.employeeId,
      company_id: companyId,
    });
    if (!employee?.reports_to)
      throw new BadRequestException(
        'A reporting manager is required before proposing a KPI',
      );
    const period = await this.periods.findOneBy({
      id: dto.periodId,
      companyId,
    });
    if (!period || period.frequency !== dto.frequency)
      throw new BadRequestException('Choose a matching reporting period');
    validateMeasurement(
      dto.measurementType,
      dto.measurementUnit,
      dto.direction,
    );
    validateTarget(dto.measurementType, dto.direction, dto.target);
    validateActivityAggregation(dto);
    return { companyId, employee, period };
  }

  private proposalOrganization(employee: Employee) {
    return {
      employeeId: employee.id,
      departmentId: employee.primary_department_id,
      branchId: employee.primary_branch_id,
      managerEmployeeId: employee.reports_to,
    };
  }

  private proposalEvent(
    actor: AuthenticatedUser,
    action: KpiAssignment['proposalHistory'][number]['action'],
    definitionVersionId: number,
    reason?: string,
  ): KpiAssignment['proposalHistory'][number] {
    return {
      action,
      definitionVersionId,
      actorId: actor.id,
      at: new Date().toISOString(),
      ...(reason ? { reason } : {}),
    };
  }

  private ownProposalWhere(actor: AuthenticatedUser, id: number) {
    if (!actor.employeeId)
      throw new ForbiddenException('Employee identity required');
    return {
      id,
      companyId: this.company(actor),
      subjectId: actor.employeeId,
      subjectType: 'employee' as const,
      createdBy: actor.id,
    };
  }

  async reviseEmployeeProposal(
    actor: AuthenticatedUser,
    id: number,
    dto: ReviseKpiProposalDto,
    resubmit: boolean,
  ) {
    const where = this.ownProposalWhere(actor, id);
    const { companyId, employee, period } = await this.proposalInputs(
      actor,
      dto,
    );
    const proposal = await this.db.transaction(async (manager) => {
      const assignment = await manager.findOne(KpiAssignment, {
        where,
        lock: { mode: 'pessimistic_write' },
      });
      if (!assignment || assignment.proposalRevision == null)
        throw new NotFoundException('KPI proposal not found');
      if (
        assignment.proposalRevision !== dto.expectedRevision ||
        assignment.status !== (resubmit ? 'rejected' : 'pending_approval')
      ) {
        throw new ConflictException(
          'This proposal changed. Refresh before trying again.',
        );
      }
      const previous = await manager.findOneByOrFail(KpiDefinitionVersion, {
        id: assignment.definitionVersionId,
        companyId,
      });
      const definition = await manager.findOneByOrFail(KpiDefinition, {
        id: previous.definitionId,
        companyId,
      });
      if (previous.publishedAt || definition.status !== 'draft')
        throw new ConflictException('KPI proposal is no longer editable');
      if (definition.code !== this.normalizeCode(dto.code))
        throw new BadRequestException('The KPI code cannot change.');
      const version = await manager.save(
        KpiDefinitionVersion,
        manager.create(KpiDefinitionVersion, {
          ...this.versionPayload(
            { ...dto, preferredPeriodId: period.id },
            employee.id,
          ),
          companyId,
          definitionId: definition.id,
          version: previous.version + 1,
          createdBy: actor.id,
        }),
      );
      const priorTarget = await manager.findOne(KpiTargetRevision, {
        where: { companyId, assignmentId: id },
        order: { revision: 'DESC' },
      });
      const target = await manager.save(
        KpiTargetRevision,
        manager.create(KpiTargetRevision, {
          companyId,
          assignmentId: id,
          revision: (priorTarget?.revision ?? 0) + 1,
          target: dto.target,
          reason: resubmit
            ? 'Employee resubmitted proposal'
            : 'Employee edited proposal',
          changedBy: actor.id,
        }),
      );
      const update = {
        definitionVersionId: version.id,
        periodId: period.id,
        status: 'pending_approval',
        managerEmployeeId: employee.reports_to,
        organizationSnapshot: this.proposalOrganization(employee),
        proposalRevision: assignment.proposalRevision + 1,
        proposalHistory: [
          ...assignment.proposalHistory,
          this.proposalEvent(
            actor,
            resubmit ? 'resubmitted' : 'edited',
            version.id,
          ),
        ],
      } satisfies Partial<KpiAssignment>;
      await manager.save(KpiAssignment, { ...assignment, ...update });
      return {
        ...assignment,
        ...update,
        definitionCode: definition.code,
        definitionVersion: version,
        period,
        currentTarget: target,
      };
    });
    void this.assignmentNotifications.notifyProposal(proposal, dto.name);
    return proposal;
  }

  async withdrawEmployeeProposal(
    actor: AuthenticatedUser,
    id: number,
    expectedRevision: number,
  ) {
    const where = this.ownProposalWhere(actor, id);
    const proposal = await this.assignments.findOneBy(where);
    if (!proposal || proposal.proposalRevision == null)
      throw new NotFoundException('KPI proposal not found');
    const update = await this.assignments.update(
      {
        ...where,
        proposalRevision: expectedRevision,
        status: 'pending_approval',
      },
      {
        status: 'withdrawn',
        proposalRevision: expectedRevision + 1,
        proposalHistory: [
          ...proposal.proposalHistory,
          this.proposalEvent(actor, 'withdrawn', proposal.definitionVersionId),
        ],
      },
    );
    if (!update.affected)
      throw new ConflictException(
        'Only an unchanged proposal awaiting review can be withdrawn.',
      );
    return { id, status: 'withdrawn' };
  }

  async listEmployeeProposals(actor: AuthenticatedUser) {
    this.requireAssignmentPermission(actor, 'kpi_assignments:read');
    const companyWide =
      hasAnyPermission(actor.permissions, administrators) &&
      this.access.hasCompanyScope(actor);
    const rows = await this.assignments.find({
      where: {
        companyId: this.company(actor),
        status: 'pending_approval',
        ...(companyWide ? {} : { managerEmployeeId: actor.employeeId ?? -1 }),
      },
      order: { createdAt: 'DESC' },
      take: 200,
    });
    return Promise.all(
      rows.map(async (row) => {
        const employee = await this.employees.findOne({
          where: { id: row.subjectId, company_id: row.companyId },
          relations: { company_user: { user: true } },
        });
        const name = employee
          ? `${employee.first_name} ${employee.last_name}`.trim()
          : `Employee #${row.subjectId}`;
        const email = employee?.company_user?.user?.email;
        return {
          ...(await this.decorateAssignment(row)),
          employeeName: email ? `${name} (${email})` : name,
        };
      }),
    );
  }

  async reviewEmployeeProposal(
    actor: AuthenticatedUser,
    id: number,
    approve: boolean,
    expectedRevision?: number,
    reason?: string,
  ) {
    this.requireAssignmentPermission(actor, 'kpi_assignments:update');
    const companyId = this.company(actor);
    const proposal = await this.assignments.findOneBy({
      id,
      companyId,
      status: 'pending_approval',
    });
    if (!proposal)
      throw new NotFoundException('Pending KPI proposal not found');
    if (
      proposal.subjectId === actor.employeeId ||
      proposal.createdBy === actor.id
    ) {
      throw new ForbiddenException('You cannot review your own KPI proposal.');
    }
    if (
      proposal.managerEmployeeId !== actor.employeeId &&
      !(
        hasAnyPermission(actor.permissions, administrators) &&
        this.access.hasCompanyScope(actor)
      )
    )
      throw new ForbiddenException(
        'Only the responsible manager may review this KPI proposal',
      );
    const version = await this.versions.findOneBy({
      id: proposal.definitionVersionId,
      companyId,
    });
    if (!version || version.publishedAt)
      throw new ConflictException('KPI proposal has already changed');
    const explanation = reason?.trim();
    if (!approve && (!explanation || explanation.length > 2000)) {
      throw new BadRequestException(
        'Enter a rejection reason of up to 2000 characters.',
      );
    }
    const revision = proposal.proposalRevision ?? 1;
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      throw new ConflictException(
        'This proposal has changed. Open it again before deciding.',
      );
    }
    const status = approve ? 'active' : 'rejected';
    const proposalHistory = [
      ...(proposal.proposalHistory ?? []),
      this.proposalEvent(
        actor,
        approve ? 'approved' : 'rejected',
        version.id,
        explanation,
      ),
    ];
    await this.db.transaction(async (manager) => {
      const update = await manager.update(
        KpiAssignment,
        {
          id,
          companyId,
          status: 'pending_approval',
          proposalRevision: revision,
        },
        { status, proposalRevision: revision + 1, proposalHistory },
      );
      if (!update.affected)
        throw new ConflictException(
          'KPI proposal was reviewed by someone else',
        );
      if (approve) {
        const published = await manager.update(
          KpiDefinitionVersion,
          { id: version.id, companyId, publishedAt: IsNull() },
          { publishedAt: new Date() },
        );
        const definitionPublished = await manager.update(
          KpiDefinition,
          { id: version.definitionId, companyId, status: 'draft' },
          { status: 'published' },
        );
        if (!published.affected || !definitionPublished.affected) {
          throw new ConflictException('KPI proposal has already changed');
        }
      }
    });
    const reviewed = {
      ...proposal,
      status: status as KpiAssignment['status'],
      proposalRevision: revision + 1,
      proposalHistory,
    };
    void this.assignmentNotifications.notifyProposalDecision(
      reviewed,
      version.name,
      approve,
    );
    return this.decorateAssignment(reviewed);
  }
  async listDefinitions(
    actor: AuthenticatedUser,
    search?: string,
    scope?: string,
  ) {
    this.requireDefinitionRead(actor);
    const companyId = this.company(actor);
    const qb = this.definitions
      .createQueryBuilder('d')
      .where('d.companyId = :companyId', { companyId })
      .orderBy('d.updatedAt', 'DESC')
      .take(100);
    const canSeeAll =
      kpiCan(actor, P.definitionsReadAll) && this.access.hasCompanyScope(actor);
    if (
      scope === 'assignment' &&
      hasAnyPermission(actor.permissions, assigners)
    ) {
      qb.andWhere("d.status = 'published'");
    } else if (!canSeeAll) {
      qb.andWhere(
        `(d.createdBy = :creatorId OR EXISTS (
        SELECT 1 FROM phase1a_kpi_assignments a
        INNER JOIN phase1a_kpi_definition_versions v ON v.id = a.definition_version_id
        WHERE v.definition_id = d.id AND a.company_id = :companyId AND a.manager_employee_id = :managerEmployeeId
      ))`,
        { creatorId: actor.id, managerEmployeeId: actor.employeeId ?? -1 },
      );
    }
    if (
      !hasAnyPermission(actor.permissions, readers) &&
      !this.canManageDefinitions(actor)
    )
      qb.andWhere("d.status = 'published'");
    if (search)
      qb.andWhere(
        '(d.code ILIKE :term OR EXISTS (SELECT 1 FROM phase1a_kpi_definition_versions v WHERE v.definition_id = d.id AND v.name ILIKE :term))',
        { term: `%${search.slice(0, 80)}%` },
      );
    const rows = await qb.getMany();
    return Promise.all(
      rows.map(async (row) => {
        const history = await this.versions.find({
          where: { companyId, definitionId: row.id },
          order: { version: 'DESC' },
        });
        return {
          ...row,
          currentVersion:
            history.find((version) => version.publishedAt) ??
            history[0] ??
            null,
          draftVersion:
            (canSeeAll || row.createdBy === actor.id) &&
            (hasAnyPermission(actor.permissions, readers) ||
              this.canManageDefinitions(actor))
              ? (history.find((version) => !version.publishedAt) ?? null)
              : null,
        };
      }),
    );
  }
  async getDefinition(actor: AuthenticatedUser, id: number) {
    this.requireDefinitionRead(actor);
    const companyId = this.company(actor);
    const definition = await this.definitions.findOneBy({ id, companyId });
    const canSeeAll =
      kpiCan(actor, P.definitionsReadAll) && this.access.hasCompanyScope(actor);
    if (definition && !canSeeAll && definition.createdBy !== actor.id) {
      const managesAssignment = actor.employeeId
        ? await this.assignments
            .createQueryBuilder('a')
            .innerJoin(
              KpiDefinitionVersion,
              'v',
              'v.id = a.definitionVersionId',
            )
            .where(
              'a.companyId = :companyId AND a.managerEmployeeId = :managerId AND v.definitionId = :definitionId',
              { companyId, managerId: actor.employeeId, definitionId: id },
            )
            .getExists()
        : false;
      if (!managesAssignment)
        throw new ForbiddenException(
          'KPI definition belongs to another creator',
        );
    }
    if (
      definition &&
      !hasAnyPermission(actor.permissions, readers) &&
      !this.canManageDefinitions(actor) &&
      definition.status !== 'published'
    )
      throw new ForbiddenException('Published KPI required');
    if (!definition) throw new NotFoundException('KPI definition not found');
    return {
      ...definition,
      versions: (
        await this.versions.find({
          where: { companyId, definitionId: id },
          order: { version: 'DESC' },
        })
      ).filter(
        (version) =>
          hasAnyPermission(actor.permissions, readers) ||
          this.canManageDefinitions(actor) ||
          !!version.publishedAt,
      ),
    };
  }
  async updateDraft(actor: AuthenticatedUser, id: number, dto: DefinitionDto) {
    this.requireDefinitionWrite(actor);
    const definition = await this.getDefinition(actor, id);
    await this.assertNotProposalDefinition(definition);
    await this.validatePreferredPeriod(definition.companyId, dto);
    if (definition.status === 'archived')
      throw new ConflictException('Archived KPI cannot be edited');
    const draft = definition.versions[0];
    if (!draft || draft.publishedAt)
      throw new ConflictException(
        'Published version is immutable; create a new draft revision',
      );
    validateMeasurement(
      dto.measurementType,
      dto.measurementUnit,
      dto.direction,
    );
    const ownerEmployeeId = await this.owner(
      this.company(actor),
      dto.ownerEmployeeId,
    );
    validateActivityAggregation(dto);
    const code = this.normalizeCode(dto.code);
    if (code !== definition.code)
      throw new ConflictException(
        'KPI identifier cannot change after creation',
      );
    const result = await this.versions.update(
      { id: draft.id, companyId: definition.companyId, publishedAt: IsNull() },
      this.versionPayload(dto, ownerEmployeeId),
    );
    if (!result.affected)
      throw new ConflictException('Draft was published while being edited');
    return this.getDefinition(actor, id);
  }
  async createRevision(actor: AuthenticatedUser, id: number) {
    this.requireDefinitionWrite(actor);
    const definition = await this.getDefinition(actor, id);
    if (definition.status === 'archived')
      throw new ConflictException('Archived KPI cannot be revised');
    const latest = definition.versions[0];
    if (!latest?.publishedAt)
      throw new ConflictException('Current version is already a draft');
    const revision = await this.versions.save(
      this.versions.create({
        companyId: latest.companyId,
        definitionId: latest.definitionId,
        version: latest.version + 1,
        name: latest.name,
        description: latest.description,
        category: latest.category,
        strategicObjective: latest.strategicObjective,
        measurementType: latest.measurementType,
        measurementUnit: latest.measurementUnit,
        direction: latest.direction,
        frequency: latest.frequency,
        activityAggregation: latest.activityAggregation,
        preferredPeriodId: latest.preferredPeriodId,
        ownerEmployeeId: latest.ownerEmployeeId,
        publishedAt: null,
        createdBy: actor.id,
      }),
    );
    return revision;
  }
  async publishDefinition(actor: AuthenticatedUser, id: number) {
    this.requireDefinitionWrite(actor);
    const definition = await this.getDefinition(actor, id);
    await this.assertNotProposalDefinition(definition);
    if (definition.status === 'archived')
      throw new ConflictException('Archived KPI cannot be published');
    const draft = definition.versions[0];
    if (!draft || draft.publishedAt)
      throw new ConflictException('No draft version to publish');
    if (!draft.preferredPeriodId)
      throw new BadRequestException(
        'Select a reporting period in the draft before publishing',
      );
    await this.validatePreferredPeriod(definition.companyId, {
      frequency: draft.frequency,
      preferredPeriodId: draft.preferredPeriodId,
    });
    const result = await this.versions.update(
      { id: draft.id, publishedAt: IsNull() },
      { publishedAt: new Date() },
    );
    if (!result.affected)
      throw new ConflictException('Draft was already published');
    await this.definitions.update(
      { id, companyId: definition.companyId },
      { status: 'published' },
    );
    const assignedVersions = await this.versions.find({
      where: { companyId: definition.companyId, definitionId: id },
      select: ['id'],
    });
    const holders = assignedVersions.length
      ? await this.assignments.find({
          where: {
            companyId: definition.companyId,
            definitionVersionId: In(assignedVersions.map((row) => row.id)),
            subjectType: 'employee',
          },
          select: ['subjectId'],
        })
      : [];
    if (holders.length)
      void this.assignmentNotifications.notifyDefinitionPublished(
        definition.companyId,
        draft.id,
        draft.name,
        holders.map((row) => row.subjectId),
      );
    return this.getDefinition(actor, id);
  }
  async archiveDefinition(actor: AuthenticatedUser, id: number) {
    this.requireCompanyWrite(actor);
    const definition = await this.getDefinition(actor, id);
    await this.assertNotProposalDefinition(definition);
    if (definition.status === 'archived') return definition;
    await this.definitions.update(
      { id, companyId: definition.companyId },
      { status: 'archived' },
    );
    const versionIds = definition.versions.map((version) => version.id);
    const holders = versionIds.length
      ? await this.assignments.find({
          where: {
            companyId: definition.companyId,
            definitionVersionId: In(versionIds),
            subjectType: 'employee',
          },
          select: ['subjectId'],
        })
      : [];
    if (holders.length)
      void this.assignmentNotifications.notifyDefinitionArchived(
        definition.companyId,
        id,
        definition.versions[0]?.name ?? definition.code,
        holders.map((row) => row.subjectId),
      );
    return this.getDefinition(actor, id);
  }
  async deleteUnassignedDefinition(actor: AuthenticatedUser, id: number) {
    this.requireDefinitionWrite(actor);
    const definition = await this.getDefinition(actor, id);
    const versionIds = definition.versions.map((version) => version.id);
    if (
      versionIds.length &&
      (await this.assignments.count({
        where: {
          companyId: definition.companyId,
          definitionVersionId: In(versionIds),
        },
      }))
    )
      throw new ConflictException(
        'Assigned KPIs cannot be deleted; archive this definition instead',
      );
    const templateReference = await this.db
      .getRepository(ScorecardTemplate)
      .createQueryBuilder('template')
      .where('template.companyId = :companyId', {
        companyId: definition.companyId,
      })
      .andWhere('template.items @> :item::jsonb', {
        item: JSON.stringify([{ definitionId: id }]),
      })
      .getExists();
    if (templateReference)
      throw new ConflictException(
        'This KPI is used by a scorecard template; remove it from the template before deleting',
      );
    await this.db.transaction(async (manager) => {
      await manager.delete(KpiDefinitionVersion, {
        companyId: definition.companyId,
        definitionId: id,
      });
      await manager.delete(KpiDefinition, {
        companyId: definition.companyId,
        id,
      });
    });
    return { deleted: true, id };
  }
  async createTemplate(actor: AuthenticatedUser, dto: TemplateDto) {
    this.requireCompanyWrite(actor);
    validateActivityAggregation(dto);
    validateMeasurement(
      dto.measurementType,
      dto.measurementUnit,
      dto.direction,
    );
    try {
      return await this.templates.save(
        this.templates.create({
          ...this.versionPayload(dto, null, false),
          companyId: this.company(actor),
          code: this.normalizeCode(dto.code),
          departmentClassification:
            dto.departmentClassification?.trim() || null,
          status: 'draft',
          createdBy: actor.id,
        }),
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Template identifier already exists');
      throw error;
    }
  }
  async listTemplates(
    actor: AuthenticatedUser,
    search?: string,
    status?: 'draft' | 'published',
  ) {
    this.requireRole(actor, readers);
    const qb = this.templates
      .createQueryBuilder('t')
      .where('t.companyId = :companyId', { companyId: this.company(actor) })
      .orderBy('t.updatedAt', 'DESC')
      .take(100);
    if (search)
      qb.andWhere('(t.code ILIKE :term OR t.name ILIKE :term)', {
        term: `%${search.slice(0, 80)}%`,
      });
    if (status) qb.andWhere('t.status = :status', { status });
    return qb.getMany();
  }
  async updateTemplate(actor: AuthenticatedUser, id: number, dto: TemplateDto) {
    this.requireCompanyWrite(actor);
    const template = await this.templates.findOneBy({
      id,
      companyId: this.company(actor),
    });
    if (!template) throw new NotFoundException('KPI template not found');
    if (template.status !== 'draft')
      throw new ConflictException('Published template is immutable');
    validateActivityAggregation(dto);
    validateMeasurement(
      dto.measurementType,
      dto.measurementUnit,
      dto.direction,
    );
    try {
      const result = await this.templates.update(
        { id, companyId: template.companyId, status: 'draft' },
        {
          ...this.versionPayload(dto, null, false),
          code: this.normalizeCode(dto.code),
          departmentClassification:
            dto.departmentClassification?.trim() || null,
        },
      );
      if (!result.affected)
        throw new ConflictException(
          'Template was published while being edited',
        );
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Template identifier already exists');
      throw error;
    }
    return this.templates.findOneBy({ id, companyId: template.companyId });
  }
  async publishTemplate(actor: AuthenticatedUser, id: number) {
    this.requireCompanyWrite(actor);
    const result = await this.templates.update(
      { id, companyId: this.company(actor), status: 'draft' },
      { status: 'published' },
    );
    if (!result.affected)
      throw new ConflictException('Draft template not found');
    return this.templates.findOneBy({ id, companyId: this.company(actor) });
  }
  async createFromTemplate(
    actor: AuthenticatedUser,
    id: number,
    code: string,
    preferredPeriodId?: number,
  ) {
    this.requireCompanyWrite(actor);
    const template = await this.templates.findOneBy({
      id,
      companyId: this.company(actor),
      status: 'published',
    });
    if (!template) throw new NotFoundException('Published template not found');
    return this.createDefinition(actor, {
      code,
      name: template.name,
      description: template.description ?? undefined,
      category: template.category,
      strategicObjective: template.strategicObjective ?? undefined,
      measurementType: template.measurementType,
      measurementUnit: template.measurementUnit ?? undefined,
      direction: template.direction,
      frequency: template.frequency,
      activityAggregation: template.activityAggregation,
      preferredPeriodId,
    });
  }
  async createPeriod(actor: AuthenticatedUser, dto: PeriodDto) {
    this.requireCompanyWrite(actor);
    validatePeriod(dto.startDate, dto.endDate);
    const company = await this.companies.findOneBy({ id: this.company(actor) });
    const timezone = this.validateTimezone(
      dto.timezone ??
        (typeof company?.metadata?.timezone === 'string'
          ? company.metadata.timezone
          : process.env.APP_TIMEZONE || 'Africa/Dar_es_Salaam'),
    );
    try {
      const period = await this.periods.save(
        this.periods.create({
          ...dto,
          timezone,
          companyId: this.company(actor),
          createdBy: actor.id,
        }),
      );
      // The period is committed; do not hold the create response while every
      // employee notification is queued.
      void this.periodNotifications.broadcast(period).catch(() => undefined);
      return period;
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Reporting period already exists');
      throw error;
    }
  }
  async setPeriodTimezone(
    actor: AuthenticatedUser,
    id: number,
    dto: PeriodTimezoneDto,
  ) {
    this.requireCompanyWrite(actor);
    const period = await this.periods.findOneBy({
      id,
      companyId: this.company(actor),
    });
    if (!period) throw new NotFoundException('Reporting period not found');
    period.timezone = this.validateTimezone(dto.timezone);
    return this.periods.save(period);
  }
  private validateTimezone(value: string | undefined): string {
    const timezone = value?.trim();
    if (!timezone) throw new BadRequestException('Time zone is required');
    try {
      return new Intl.DateTimeFormat('en', {
        timeZone: timezone,
      }).resolvedOptions().timeZone;
    } catch {
      throw new BadRequestException('Enter a valid IANA time zone');
    }
  }
  async listPeriods(actor: AuthenticatedUser) {
    if (!kpiCan(actor, P.selfService)) this.requireDefinitionRead(actor);
    return this.periods.find({
      where: { companyId: this.company(actor) },
      order: { startDate: 'DESC' },
      take: 100,
    });
  }
  private async subject(
    actor: AuthenticatedUser,
    type: KpiSubject,
    id: number,
  ) {
    const companyId = this.company(actor);
    const companyWriter = hasAnyPermission(actor.permissions, administrators);
    const departmentManager =
      kpiCan(actor, P.manage) &&
      !companyWriter &&
      !this.access.hasBranchScope(actor);
    const branchManager =
      kpiCan(actor, P.manage) &&
      !companyWriter &&
      this.access.hasBranchScope(actor);
    if (type === 'employee' || type === 'manager_group') {
      const employee = await this.employees.findOneBy({
        id,
        company_id: companyId,
      });
      if (!employee)
        throw new BadRequestException(
          'Employee does not belong to active company',
        );
      if (type === 'manager_group' && !companyWriter && id !== actor.employeeId)
        throw new ForbiddenException(
          'Only your reporting group can be assigned',
        );
      if (type === 'employee') {
        const accessible = await this.access.getAccessibleEmployeeIds(actor);
        if (accessible !== null && !accessible.includes(id))
          throw new ForbiddenException('Employee outside authorized scope');
        if (departmentManager) {
          const departments =
            await this.access.getAccessibleDepartmentIds(actor);
          if (
            !employee.primary_department_id ||
            !departments?.includes(employee.primary_department_id)
          )
            throw new ForbiddenException(
              'Employee outside authorized department',
            );
        }
        if (branchManager) {
          const branches = await this.access.getAccessibleBranchIds(actor);
          if (
            !employee.primary_branch_id ||
            !branches?.includes(employee.primary_branch_id)
          )
            throw new ForbiddenException('Employee outside authorized branch');
        }
      }
      const reportingRows: Array<{ id: number | string }> =
        type === 'manager_group'
          ? await this.employees.manager.query(
              `WITH RECURSIVE reports(id) AS (
              SELECT id FROM employees WHERE company_id = $1 AND reports_to = $2
              UNION
              SELECT child.id FROM employees child JOIN reports parent ON child.reports_to = parent.id WHERE child.company_id = $1
            ) SELECT id FROM reports WHERE id <> $2`,
              [companyId, id],
            )
          : [];
      const reportingGroup =
        type === 'manager_group'
          ? reportingRows.map((row) => Number(row.id))
          : undefined;
      if (reportingGroup && !companyWriter) {
        const accessible = await this.access.getAccessibleEmployeeIds(actor);
        if (
          !accessible ||
          reportingGroup.some((reportId) => !accessible.includes(reportId))
        )
          throw new ForbiddenException(
            'Reporting group exceeds authorized scope',
          );
      }
      return {
        employeeId: employee.id,
        departmentId: employee.primary_department_id,
        branchId: employee.primary_branch_id,
        managerEmployeeId: employee.reports_to,
        ...(reportingGroup ? { reportingEmployeeIds: reportingGroup } : {}),
      };
    }
    if (type === 'department') {
      if (branchManager)
        throw new ForbiddenException(
          'Branch manager cannot manage department KPI',
        );
      const department = await this.departments.findOneBy({
        id,
        company_id: companyId,
      });
      if (!department)
        throw new BadRequestException(
          'Department does not belong to active company',
        );
      const allowed = await this.access.getAccessibleDepartmentIds(actor);
      if (!companyWriter && !allowed?.includes(id))
        throw new ForbiddenException('Department outside authorized scope');
      return {
        departmentId: id,
        branchId: department.branch_id,
        managerEmployeeId: department.manager_employee_id,
      };
    }
    if (departmentManager)
      throw new ForbiddenException(
        'Department manager cannot manage branch KPI',
      );
    const branch = await this.branches.findOneBy({ id, company_id: companyId });
    if (!branch)
      throw new BadRequestException('Branch does not belong to active company');
    const allowed = await this.access.getAccessibleBranchIds(actor);
    if (!companyWriter && !allowed?.includes(id))
      throw new ForbiddenException('Branch outside authorized scope');
    return { branchId: id };
  }
  // Reuse the Phase 1A organization and manager scope checks for scorecards.
  async scorecardSubject(
    actor: AuthenticatedUser,
    type: KpiSubject,
    id: number,
  ) {
    return this.subject(actor, type, id);
  }
  private async assertAssignmentScope(
    actor: AuthenticatedUser,
    assignment: KpiAssignment,
  ): Promise<void> {
    if (assignment.companyId !== this.company(actor))
      throw new NotFoundException('KPI assignment not found');
    if (kpiCan(actor, P.companyAnalytics) && this.access.hasCompanyScope(actor))
      return;
    const responsibleManagerId =
      assignment.managerEmployeeId ??
      Number(assignment.organizationSnapshot?.managerEmployeeId);
    if (
      assignment.subjectType === 'employee' &&
      actor.employeeId &&
      actor.employeeId === responsibleManagerId &&
      kpiCan(actor, P.manage)
    )
      return;
    try {
      await this.subject(actor, assignment.subjectType, assignment.subjectId);
    } catch (error) {
      if (
        error instanceof BadRequestException &&
        unavailableSubjectMessages.has(error.message)
      ) {
        // Creation requires a current subject. Historical reads must remain
        // company-scoped even if that subject was later removed or transferred.
        if (!this.unavailableAssignmentIds.has(assignment.id)) {
          this.unavailableAssignmentIds.add(assignment.id);
          this.logger.warn(
            `KPI assignment ${assignment.id} references unavailable ${assignment.subjectType} ${assignment.subjectId} in company ${assignment.companyId}`,
          );
        }
        throw new ForbiddenException('KPI assignment outside authorized scope');
      }
      throw error;
    }
  }
  async createAssignment(actor: AuthenticatedUser, dto: AssignmentDto) {
    this.requireAssignmentPermission(actor, 'kpi_assignments:create');
    const companyId = this.company(actor);
    if (
      hasAnyPermission(actor.permissions, administrators) &&
      !this.access.hasCompanyScope(actor)
    )
      throw new ForbiddenException('Company KPI scope is required');
    if (
      kpiCan(actor, P.manage) &&
      !hasAnyPermission(actor.permissions, administrators) &&
      !this.access.hasBranchScope(actor) &&
      dto.subjectType === 'branch'
    )
      throw new ForbiddenException(
        'Department manager cannot assign branch KPI',
      );
    if (
      kpiCan(actor, P.manage) &&
      !hasAnyPermission(actor.permissions, administrators) &&
      this.access.hasBranchScope(actor) &&
      dto.subjectType === 'department'
    )
      throw new ForbiddenException(
        'Branch manager cannot assign department KPI',
      );
    const definition = await this.definitions.findOneBy({
      id: dto.definitionId,
      companyId,
      status: 'published',
    });
    if (!definition)
      throw new BadRequestException('Published KPI definition required');
    const published = await this.versions
      .createQueryBuilder('v')
      .where(
        'v.companyId = :companyId AND v.definitionId = :definitionId AND v.publishedAt IS NOT NULL',
        { companyId, definitionId: definition.id },
      )
      .orderBy('v.version', 'DESC')
      .getOne();
    if (!published)
      throw new BadRequestException('Published KPI version required');
    const period = await this.periods.findOneBy({
      id: dto.periodId,
      companyId,
    });
    if (!period || period.frequency !== published.frequency)
      throw new BadRequestException(
        'Reporting period does not match KPI frequency',
      );
    if (
      !hasAnyPermission(actor.permissions, assigners) &&
      dto.subjectType === 'employee' &&
      dto.subjectId === actor.employeeId
    )
      throw new ForbiddenException('Cannot assign a KPI to yourself');
    const snapshot = await this.subject(actor, dto.subjectType, dto.subjectId);
    const reportingManagerId = (
      snapshot as { managerEmployeeId?: number | null }
    ).managerEmployeeId;
    const responsibleManagerId =
      dto.managerEmployeeId ??
      reportingManagerId ??
      (hasAnyPermission(actor.permissions, administrators)
        ? null
        : actor.employeeId);
    if (dto.subjectType === 'employee' && !responsibleManagerId)
      throw new BadRequestException(
        'Choose a responsible manager for this employee KPI',
      );
    if (responsibleManagerId) await this.owner(companyId, responsibleManagerId);
    validateTarget(published.measurementType, published.direction, dto.target);
    const result = await this.db.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `kpi:${companyId}:${definition.id}:${dto.subjectType}:${dto.subjectId}`,
      ]);
      const overlap = await manager
        .getRepository(KpiAssignment)
        .createQueryBuilder('a')
        .innerJoin(KpiPeriod, 'p', 'p.id = a.periodId')
        .innerJoin(KpiDefinitionVersion, 'v', 'v.id = a.definitionVersionId')
        .where(
          'a.companyId = :companyId AND v.definition_id = :definitionId AND a.subjectType = :subjectType AND a.subjectId = :subjectId AND a.status = :status',
          {
            companyId,
            definitionId: definition.id,
            subjectType: dto.subjectType,
            subjectId: dto.subjectId,
            status: 'active',
          },
        )
        .andWhere('p.start_date <= :endDate AND p.end_date >= :startDate', {
          startDate: period.startDate,
          endDate: period.endDate,
        })
        .getOne();
      if (overlap)
        throw new ConflictException(
          'Active KPI assignment overlaps this period',
        );
      const assignment = await manager.save(
        KpiAssignment,
        manager.create(KpiAssignment, {
          companyId,
          definitionVersionId: published.id,
          periodId: period.id,
          subjectType: dto.subjectType,
          subjectId: dto.subjectId,
          managerEmployeeId: responsibleManagerId ?? null,
          organizationSnapshot: snapshot,
          status: 'active',
          createdBy: actor.id,
        }),
      );
      const target = await manager.save(
        KpiTargetRevision,
        manager.create(KpiTargetRevision, {
          companyId,
          assignmentId: assignment.id,
          revision: 1,
          target: dto.target,
          reason: 'Initial target',
          changedBy: actor.id,
        }),
      );
      return {
        ...assignment,
        definitionVersion: published,
        period,
        currentTarget: target,
      };
    });
    if (dto.subjectType === 'employee')
      void this.assignmentNotifications.notify(result);
    return result;
  }
  async listAssignments(actor: AuthenticatedUser) {
    this.requireAssignmentRead(actor);
    const companyId = this.company(actor);
    const all = await this.assignments.find({
      where: { companyId },
      order: { createdAt: 'DESC' },
      take: 200,
    });
    const visible: KpiAssignment[] = [];
    for (const row of all) {
      try {
        await this.assertAssignmentScope(actor, row);
        visible.push(row);
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
      }
    }
    const creators = await this.creatorNames(
      visible.map((row) => row.createdBy),
    );
    return Promise.all(
      visible.map(async (row) => ({
        ...(await this.decorateAssignment(row)),
        creatorName: creators.get(row.createdBy) ?? `User #${row.createdBy}`,
      })),
    );
  }
  private async creatorNames(ids: number[]) {
    const uniqueIds = [
      ...new Set(ids.filter((id) => Number.isInteger(id) && id > 0)),
    ];
    if (!uniqueIds.length) return new Map<number, string>();
    try {
      const users = await this.db.getRepository(User).find({
        where: { id: In(uniqueIds) },
        select: { id: true, first_name: true, last_name: true },
      });
      return new Map(
        users.map((user) => [
          user.id,
          `${user.first_name} ${user.last_name}`.trim(),
        ]),
      );
    } catch {
      return new Map<number, string>();
    }
  }
  private async decorateAssignment(row: KpiAssignment) {
    const [definitionVersion, period, currentTarget] = await Promise.all([
      this.versions.findOneBy({
        id: row.definitionVersionId,
        companyId: row.companyId,
      }),
      this.periods.findOneBy({ id: row.periodId, companyId: row.companyId }),
      this.targets.findOne({
        where: { assignmentId: row.id, companyId: row.companyId },
        order: { revision: 'DESC' },
      }),
    ]);
    const definitionCode =
      row.proposalRevision && definitionVersion
        ? (
            await this.definitions.findOne({
              where: {
                id: definitionVersion.definitionId,
                companyId: row.companyId,
              },
              select: { code: true },
            })
          )?.code
        : undefined;
    const rejectionReason =
      row.status === 'rejected'
        ? [...(row.proposalHistory ?? [])]
            .reverse()
            .find((event) => event.action === 'rejected')?.reason
        : undefined;
    return {
      ...row,
      definitionVersion,
      definitionCode,
      rejectionReason,
      period,
      currentTarget,
    };
  }

  private async assertNotProposalDefinition(definition: {
    companyId: number;
    status: string;
    versions: KpiDefinitionVersion[];
  }) {
    if (definition.status !== 'draft' || !definition.versions.length) return;
    if (
      await this.assignments.existsBy({
        companyId: definition.companyId,
        definitionVersionId: In(
          definition.versions.map((version) => version.id),
        ),
        status: In(['pending_approval', 'rejected', 'withdrawn']),
      })
    ) {
      throw new ConflictException(
        'Use the employee proposal workflow for this KPI.',
      );
    }
  }
  async getAssignment(actor: AuthenticatedUser, id: number) {
    this.requireAssignmentRead(actor);
    const row = await this.assignments.findOneBy({
      id,
      companyId: this.company(actor),
    });
    if (!row) throw new NotFoundException('KPI assignment not found');
    await this.assertAssignmentScope(actor, row);
    const creators = await this.creatorNames([row.createdBy]);
    return {
      ...(await this.decorateAssignment(row)),
      creatorName: creators.get(row.createdBy) ?? `User #${row.createdBy}`,
      targetHistory: await this.targets.find({
        where: { assignmentId: id, companyId: row.companyId },
        order: { revision: 'DESC' },
      }),
    };
  }
  async dailyWorkSummary(actor: AuthenticatedUser, assignmentId: number) {
    const assignment = await this.getAssignment(actor, assignmentId);
    const base = () =>
      this.db
        .getRepository(DailyActivityEntry)
        .createQueryBuilder('entry')
        .innerJoin(
          DailyActivityReport,
          'report',
          'report.id = entry.dailyActivityReportId AND report.companyId = entry.companyId',
        )
        .where('entry.companyId = :companyId', {
          companyId: assignment.companyId,
        })
        .andWhere('entry.kpiAssignmentId = :assignmentId', { assignmentId })
        .andWhere('report.employeeId = :employeeId', {
          employeeId: assignment.subjectId,
        })
        .andWhere('report.status != :draft', { draft: 'DRAFT' });
    const [statusRows, recent] = await Promise.all([
      base()
        .select('report.status', 'status')
        .addSelect('COUNT(entry.id)', 'count')
        .groupBy('report.status')
        .getRawMany<{ status: string; count: string }>(),
      base()
        .select('entry.id', 'id')
        .addSelect('entry.title', 'title')
        .addSelect('report.id', 'reportId')
        .addSelect('report.activityDate', 'activityDate')
        .addSelect('report.status', 'reportStatus')
        .orderBy('report.activityDate', 'DESC')
        .addOrderBy('entry.id', 'DESC')
        .limit(5)
        .getRawMany<{
          id: number;
          title: string;
          reportId: number;
          activityDate: string;
          reportStatus: string;
        }>(),
    ]);
    return {
      assignmentId,
      total: statusRows.reduce((sum, row) => sum + Number(row.count), 0),
      byReportStatus: Object.fromEntries(
        statusRows.map((row) => [row.status, Number(row.count)]),
      ),
      recent,
    };
  }
  async activityResultPreview(actor: AuthenticatedUser, assignmentId: number) {
    if (!actor.employeeId)
      throw new ForbiddenException('Employee profile is required.');
    const assignment = await this.assignments.findOneBy({
      id: assignmentId,
      companyId: this.company(actor),
      subjectType: 'employee',
      subjectId: actor.employeeId,
    });
    if (!assignment) throw new NotFoundException('KPI assignment not found.');
    const [version, period] = await Promise.all([
      this.versions.findOneBy({
        id: assignment.definitionVersionId,
        companyId: assignment.companyId,
      }),
      this.periods.findOneBy({
        id: assignment.periodId,
        companyId: assignment.companyId,
      }),
    ]);
    const mode = version?.activityAggregation ?? 'manual';
    if (!period || !version)
      throw new NotFoundException('KPI configuration is unavailable.');
    if (mode === 'manual')
      return {
        assignmentId,
        mode,
        available: false,
        value: null,
        sources: [],
        excluded: [],
        reason: 'This KPI uses manual result entry.',
      };
    const rows = await this.db
      .getRepository(DailyActivityEntry)
      .createQueryBuilder('entry')
      .innerJoin(
        DailyActivityReport,
        'report',
        'report.id = entry.dailyActivityReportId AND report.companyId = entry.companyId',
      )
      .select('entry.id', 'id')
      .addSelect('entry.title', 'title')
      .addSelect('entry.kpiMeasurement', 'measurement')
      .addSelect('entry.status', 'entryStatus')
      .addSelect('entry.reviewStatus', 'reviewStatus')
      .addSelect('report.status', 'reportStatus')
      .addSelect('report.activityDate', 'activityDate')
      .where('entry.companyId = :companyId', {
        companyId: assignment.companyId,
      })
      .andWhere('entry.kpiAssignmentId = :assignmentId', { assignmentId })
      .andWhere('report.employeeId = :employeeId', {
        employeeId: assignment.subjectId,
      })
      .andWhere('report.activityDate BETWEEN :startDate AND :endDate', {
        startDate: period.startDate,
        endDate: period.endDate,
      })
      .orderBy('report.activityDate', 'ASC')
      .addOrderBy('entry.id', 'ASC')
      .getRawMany<{
        id: number;
        title: string;
        measurement: Record<string, unknown> | null;
        entryStatus: string;
        reviewStatus: string;
        reportStatus: string;
        activityDate: string;
      }>();
    const sources: Array<{
      id: number;
      title: string;
      activityDate: string;
      measurement: Record<string, unknown>;
    }> = [];
    const excluded: Array<{ id: number; title: string; reason: string }> = [];
    let total = new Decimal(0);
    let numerator = new Decimal(0);
    let denominator = new Decimal(0);
    for (const row of rows) {
      const reason =
        row.reportStatus !== 'APPROVED' || row.reviewStatus !== 'APPROVED'
          ? 'Awaiting or missing manager approval'
          : row.entryStatus !== 'COMPLETED'
            ? 'Activity is not completed'
            : null;
      const measure = row.measurement;
      const valid =
        mode === 'sum'
          ? measure &&
            typeof measure.value === 'number' &&
            Number.isFinite(measure.value)
          : measure &&
            typeof measure.numerator === 'number' &&
            Number.isFinite(measure.numerator) &&
            typeof measure.denominator === 'number' &&
            Number.isFinite(measure.denominator) &&
            measure.denominator >= 0 &&
            measure.numerator >= 0 &&
            measure.numerator <= measure.denominator;
      if (reason || !valid || !measure) {
        excluded.push({
          id: row.id,
          title: row.title,
          reason: reason ?? 'No valid KPI measurement recorded',
        });
        continue;
      }
      sources.push({
        id: row.id,
        title: row.title,
        activityDate: row.activityDate,
        measurement: measure,
      });
      if (mode === 'sum') total = total.plus(measure.value as number);
      else {
        numerator = numerator.plus(measure.numerator as number);
        denominator = denominator.plus(measure.denominator as number);
      }
    }
    const available =
      sources.length > 0 && (mode === 'sum' || denominator.greaterThan(0));
    const value = available
      ? mode === 'sum'
        ? total.toNumber()
        : numerator.div(denominator).mul(100).toNumber()
      : null;
    return {
      assignmentId,
      mode,
      available,
      value,
      unit: version.measurementUnit,
      ...(mode === 'ratio'
        ? {
            numerator: numerator.toNumber(),
            denominator: denominator.toNumber(),
          }
        : {}),
      sources,
      excluded,
      reason: available
        ? null
        : sources.length
          ? 'The approved denominator is zero.'
          : 'No approved activities with KPI measurements are available.',
    };
  }
  async updateAssignment(
    actor: AuthenticatedUser,
    id: number,
    dto: AssignmentUpdateDto,
  ) {
    this.requireAssignmentPermission(actor, 'kpi_assignments:update');
    const assignment = await this.getAssignment(actor, id);
    if (
      ['pending_approval', 'rejected', 'withdrawn'].includes(assignment.status)
    ) {
      throw new ConflictException(
        'Use the employee proposal workflow for this KPI.',
      );
    }
    if (dto.managerEmployeeId)
      await this.owner(this.company(actor), dto.managerEmployeeId);
    if (dto.status === 'active' && assignment.status === 'inactive')
      throw new ConflictException('Inactive assignments cannot be reactivated');
    await this.assignments.update(
      { id, companyId: this.company(actor) },
      {
        ...(dto.managerEmployeeId !== undefined
          ? { managerEmployeeId: dto.managerEmployeeId }
          : {}),
        ...(dto.status ? { status: dto.status } : {}),
      },
    );
    const updated = await this.getAssignment(actor, id);
    if (
      updated.status !== assignment.status ||
      updated.managerEmployeeId !== assignment.managerEmployeeId
    )
      void this.assignmentNotifications.notifyAssignmentUpdated(
        updated,
        updated.status !== assignment.status,
        updated.managerEmployeeId !== assignment.managerEmployeeId,
      );
    return updated;
  }
  async reviseTarget(
    actor: AuthenticatedUser,
    id: number,
    dto: TargetRevisionDto,
  ) {
    this.requireAssignmentPermission(actor, 'kpi_targets:revise');
    const assignment = await this.getAssignment(actor, id);
    if (assignment.status !== 'active' || !assignment.definitionVersion)
      throw new ConflictException('Active KPI assignment required');
    validateTarget(
      assignment.definitionVersion.measurementType,
      assignment.definitionVersion.direction,
      dto.target,
    );
    const revision = (assignment.currentTarget?.revision ?? 0) + 1;
    try {
      const saved = await this.targets.save(
        this.targets.create({
          companyId: this.company(actor),
          assignmentId: id,
          revision,
          target: dto.target,
          reason: dto.reason.trim(),
          changedBy: actor.id,
        }),
      );
      void this.assignmentNotifications.notifyTargetRevision(assignment, saved);
      return saved;
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException(
          'Concurrent target revision; reload and retry',
        );
      throw error;
    }
  }
  async personalAssignments(actor: AuthenticatedUser) {
    this.requireRole(actor, [P.selfService, ...readers]);
    if (!actor.employeeId)
      throw new ForbiddenException('Employee identity required');
    const rows = await this.assignments.find({
      where: {
        companyId: this.company(actor),
        subjectType: 'employee',
        subjectId: actor.employeeId,
      },
      order: { createdAt: 'DESC' },
    });
    return Promise.all(rows.map((row) => this.decorateAssignment(row)));
  }
}
