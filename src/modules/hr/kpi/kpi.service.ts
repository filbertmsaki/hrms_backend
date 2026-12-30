import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import Decimal from 'decimal.js';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { Company } from '../../companies/entities/company.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Department } from '../departments/entities/department.entity';
import { Employee } from '../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import {
  DailyActivityEntry,
  DailyActivityReport,
} from '../work-activities/entities/daily-activity.entities';
import { User } from '../../users/entities/user.entity';
import { HrAccessService } from '../shared/hr-access.service';
import { normalizeDateInput } from '../shared/hr.utils';
import { Position } from '../positions/entities/position.entity';
import { KpiPeriodNotificationService } from './kpi-period-notification.service';
import { KpiAssignmentNotificationService } from './kpi-assignment-notification.service';
import { ScorecardTemplate } from './scorecard.entities';
import {
  draftScorecardReplacements,
  lockScorecardPeriod,
} from './scorecard-replacement';
import {
  AssignmentDto,
  AssignmentUpdateDto,
  DefinitionDto,
  EmployeeKpiProposalDto,
  GeneratePositionKpisDto,
  KpiInitiativeDto,
  PeriodDto,
  PeriodTimezoneDto,
  PositionKpiMappingDto,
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
    if (
      !proposal ||
      proposal.proposalRevision == null ||
      proposal.organizationSnapshot?.generation ||
      proposal.organizationSnapshot?.assignmentProposal
    )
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
        const employee =
          row.subjectType === 'employee'
            ? await this.employees.findOne({
                where: { id: row.subjectId, company_id: row.companyId },
                relations: { company_user: { user: true } },
              })
            : null;
        const subjectName = row.organizationSnapshot.subjectName;
        const name = employee
          ? `${employee.first_name} ${employee.last_name}`.trim()
          : typeof subjectName === 'string'
            ? subjectName
            : `${row.subjectType.replaceAll('_', ' ')} #${row.subjectId}`;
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
    replacementTarget?: Record<string, unknown>,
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
      (proposal.subjectType === 'employee' &&
        proposal.subjectId === actor.employeeId) ||
      proposal.createdBy === actor.id
    ) {
      throw new ForbiddenException('You cannot review your own KPI proposal.');
    }
    if (
      (!actor.employeeId || proposal.managerEmployeeId !== actor.employeeId) &&
      !(
        hasAnyPermission(actor.permissions, administrators) &&
        this.access.hasCompanyScope(actor)
      )
    )
      throw new ForbiddenException(
        'Only the responsible manager or a company KPI administrator may review this proposal.',
      );
    const version = await this.versions.findOneBy({
      id: proposal.definitionVersionId,
      companyId,
    });
    const usesPublishedDefinition = Boolean(
      proposal.organizationSnapshot?.generation ||
      proposal.organizationSnapshot?.assignmentProposal,
    );
    if (
      !version ||
      (usesPublishedDefinition
        ? !version.publishedAt
        : Boolean(version.publishedAt))
    )
      throw new ConflictException('KPI proposal has already changed');
    if (replacementTarget) {
      if (!usesPublishedDefinition || !approve)
        throw new BadRequestException(
          'Only a proposed assignment of a published KPI can have its target adjusted during approval.',
        );
      validateTarget(
        version.measurementType,
        version.direction,
        replacementTarget,
      );
    }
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
    const replacesId = proposal.organizationSnapshot?.replacesAssignmentId as
      | number
      | undefined;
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
      if (usesPublishedDefinition && approve) {
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `kpi:${companyId}:${version.definitionId}:${proposal.subjectType}:${proposal.subjectId}`,
        ]);
        const period = await manager.findOneByOrFail(KpiPeriod, {
          companyId,
          id: proposal.periodId,
        });
        const overlaps = await manager
          .getRepository(KpiAssignment)
          .createQueryBuilder('a')
          .innerJoin(
            KpiPeriod,
            'p',
            'p.id = a.periodId AND p.companyId = a.companyId',
          )
          .innerJoin(
            KpiDefinitionVersion,
            'v',
            'v.id = a.definitionVersionId AND v.companyId = a.companyId',
          )
          .where(
            `a.companyId = :companyId AND a.subjectType = :subjectType AND a.subjectId = :subjectId
            AND a.status = 'active' AND v.definitionId = :definitionId AND p.startDate <= :end AND p.endDate >= :start`,
            {
              companyId,
              subjectType: proposal.subjectType,
              subjectId: proposal.subjectId,
              definitionId: version.definitionId,
              start: period.startDate,
              end: period.endDate,
            },
          )
          .getMany();
        if (replacesId) {
          await lockScorecardPeriod(manager, companyId, proposal.periodId);
          if (
            overlaps.length !== 1 ||
            overlaps[0].id !== replacesId ||
            overlaps[0].periodId !== proposal.periodId
          )
            throw new ConflictException(
              'The original assignment changed. Generate a new replacement proposal.',
            );
          const retired = await manager.update(
            KpiAssignment,
            { id: replacesId, companyId, status: 'active' },
            { status: 'inactive' },
          );
          if (!retired.affected)
            throw new ConflictException(
              'The original assignment changed while reviewing the proposal.',
            );
        } else if (overlaps.length) {
          throw new ConflictException(
            'An active assignment already covers this KPI and period.',
          );
        }
        if (
          !(await manager.existsBy(KpiDefinition, {
            companyId,
            id: version.definitionId,
            status: 'published',
          }))
        ) {
          throw new ConflictException(
            'The source definition is no longer available for activation.',
          );
        }
        if (replacementTarget)
          await manager.save(KpiTargetRevision, {
            companyId,
            assignmentId: id,
            revision: 2,
            target: replacementTarget,
            reason: 'Target set at assignment approval',
            changedBy: actor.id,
          });
      }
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
      if (approve && replacesId)
        await draftScorecardReplacements(
          manager,
          replacesId,
          proposal,
          actor.id,
        );
      if (approve && !usesPublishedDefinition) {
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
    if (proposal.subjectType === 'employee')
      void this.assignmentNotifications.notifyProposalDecision(
        reviewed,
        version.name,
        approve,
      );
    return this.decorateAssignment(reviewed);
  }

  async createPositionMapping(
    actor: AuthenticatedUser,
    dto: PositionKpiMappingDto,
  ) {
    const companyId = this.company(actor);
    if (!kpiCan(actor, P.administer) || !this.access.hasCompanyScope(actor))
      throw new ForbiddenException('Company KPI administration is required.');
    const effectiveFrom = normalizeDateInput(
      dto.effectiveFrom,
      'effectiveFrom',
    );
    return this.db.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `position-kpi:${companyId}:${dto.positionId}`,
      ]);
      const position = await manager.findOneBy(Position, {
        company_id: companyId,
        id: dto.positionId,
      });
      const template = await manager.findOneBy(ScorecardTemplate, {
        companyId,
        id: dto.templateId,
        status: 'published',
      });
      if (!position || !template)
        throw new NotFoundException(
          'Choose a company position and published scorecard template.',
        );
      const definitions = new Set(
        dto.responsibilities.map(({ definitionId }) => definitionId),
      );
      if (
        definitions.size !== dto.responsibilities.length ||
        definitions.size !== template.items.length ||
        template.items.some(
          ({ definitionId }) => !definitions.has(definitionId),
        )
      )
        throw new BadRequestException(
          'Map each template KPI to one responsibility and deliverable.',
        );
      const existing = await manager.query<{ effective_from: string }[]>(
        'SELECT effective_from::text FROM position_kpi_mapping_versions WHERE company_id = $1 AND position_id = $2 ORDER BY effective_from DESC LIMIT 1',
        [companyId, dto.positionId],
      );
      if (existing[0]?.effective_from >= effectiveFrom)
        throw new ConflictException(
          'Use an effective date after the existing job mapping.',
        );
      for (const item of dto.responsibilities) {
        const version = await manager.findOne(KpiDefinitionVersion, {
          where: { companyId, definitionId: item.definitionId },
          order: { version: 'DESC' },
        });
        if (
          !version?.publishedAt ||
          !(await manager.existsBy(KpiDefinition, {
            companyId,
            id: item.definitionId,
            status: 'published',
          }))
        ) {
          throw new BadRequestException(
            'All mapped definitions must be published.',
          );
        }
        validateTarget(version.measurementType, version.direction, item.target);
        if (item.operationalSource) {
          if (item.trainingProgramCode || version.measurementType !== 'numeric')
            throw new BadRequestException(
              'Use one verified source per numeric KPI.',
            );
          const source = item.operationalSource;
          if (source.type === 'EXTERNAL_DAILY_METRIC') {
            const [provider] = await manager.query<unknown[]>(
              "SELECT 1 FROM hr_evidence_providers WHERE company_id = $1 AND purpose = 'KPI' AND code = $2 AND active",
              [companyId, source.providerCode ?? null],
            );
            if (!provider || !source.metricCode)
              throw new BadRequestException(
                'Select an active KPI provider and metric code.',
              );
          }
        }
        if (item.trainingProgramCode) {
          const [program] = await manager.query<{ id: number }[]>(
            'SELECT id FROM training_program_versions WHERE company_id = $1 AND code = $2 AND effective_from <= $3 ORDER BY effective_from DESC LIMIT 1',
            [companyId, item.trainingProgramCode, effectiveFrom],
          );
          if (version.measurementType !== 'numeric' || !program)
            throw new BadRequestException(
              'A training completion count requires a numeric KPI and a program effective on the mapping date.',
            );
        }
      }
      const responsibilities = dto.responsibilities.map((item) => ({
        ...item,
        responsibility: item.responsibility.trim(),
        deliverable: item.deliverable.trim(),
        weight: template.items.find(
          ({ definitionId }) => definitionId === item.definitionId,
        )!.weight,
      }));
      const [row] = await manager.query<Array<{ id: number }>>(
        `INSERT INTO position_kpi_mapping_versions
        (company_id,position_id,template_id,effective_from,job_purpose,responsibilities,created_by) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING id`,
        [
          companyId,
          position.id,
          template.id,
          effectiveFrom,
          dto.jobPurpose.trim(),
          JSON.stringify(responsibilities),
          actor.id,
        ],
      );
      return { ...row, effectiveFrom, responsibilities };
    });
  }

  async generatePositionAssignments(
    actor: AuthenticatedUser,
    dto: GeneratePositionKpisDto,
    preview: boolean,
  ) {
    this.requireAssignmentPermission(actor, 'kpi_assignments:create');
    const companyId = this.company(actor);
    const period = await this.periods.findOneBy({
      companyId,
      id: dto.periodId,
    });
    if (!period) throw new NotFoundException('KPI reporting period not found.');
    const rows = await this.db.transaction(async (manager) => {
      const result: Array<{
        employeeId: number;
        status: string;
        reason?: string;
        assignmentId?: number;
        source?: Record<string, unknown>;
      }> = [];
      for (const employeeId of [...dto.employeeIds].sort(
        (left, right) => left - right,
      )) {
        await this.subject(actor, 'employee', employeeId);
        const employee = await manager.findOneBy(Employee, {
          company_id: companyId,
          id: employeeId,
        });
        if (
          !employee ||
          employee.employment_status !== EmploymentStatusEnum.ACTIVE ||
          (employee.exit_date && employee.exit_date < period.startDate)
        ) {
          throw new BadRequestException(
            'All selected employees must be eligible for the period.',
          );
        }
        const [role] = await manager.query<
          Array<{ position_id: number | null }>
        >(
          `
          SELECT COALESCE(
            (SELECT history.position_id FROM employee_positions history
              WHERE history.company_id = $1 AND history.employee_id = $2 AND history.assignment_type = 'PRIMARY'
                AND history.start_date <= $3 AND (history.end_date IS NULL OR history.end_date >= $3)
                AND history.status IN ('ACTIVE','COMPLETED')
              ORDER BY history.start_date DESC,history.id DESC LIMIT 1),
            CASE WHEN NOT EXISTS (SELECT 1 FROM employee_positions WHERE company_id = $1 AND employee_id = $2 AND assignment_type = 'PRIMARY')
            THEN $4::int ELSE NULL END
          ) AS position_id
        `,
          [companyId, employeeId, period.endDate, employee.primary_position_id],
        );
        const [mapping] = await manager.query<
          Array<{
            id: number;
            template_id: number;
            effective_from: string;
            job_purpose: string;
            responsibilities: Array<{
              definitionId: number;
              weight: string;
              responsibility: string;
              deliverable: string;
              target: Record<string, unknown>;
              trainingProgramCode?: string;
              operationalSource?: unknown;
            }>;
          }>
        >(
          `SELECT id, template_id, effective_from::text, job_purpose, responsibilities FROM position_kpi_mapping_versions
            WHERE company_id = $1 AND position_id = $2 AND effective_from <= $3 ORDER BY effective_from DESC LIMIT 1`,
          [companyId, role.position_id, period.endDate],
        );
        if (!mapping) {
          result.push({
            employeeId,
            status: 'MAPPING_REQUIRED',
            reason: role.position_id
              ? 'The position has no published KPI mapping effective for this period.'
              : 'The employee has no primary position effective at the end of this period.',
          });
          continue;
        }
        const needsReview: typeof result = [];
        for (const item of mapping.responsibilities) {
          const version = await this.assignmentDefinitionVersion(
            manager,
            companyId,
            item.definitionId,
          );
          let reason: string | undefined;
          if (!version || version.frequency !== period.frequency) {
            reason =
              'The mapped KPI has no published version for this reporting frequency.';
          } else {
            try {
              validateTarget(
                version.measurementType,
                version.direction,
                item.target,
              );
            } catch (error) {
              if (!(error instanceof BadRequestException)) throw error;
              reason =
                'The mapped target is incompatible with the current published KPI version.';
            }
          }
          if (reason)
            needsReview.push({
              employeeId,
              status: 'MAPPING_REVIEW_REQUIRED',
              reason,
              source: item,
            });
        }
        if (needsReview.length) {
          result.push(...needsReview);
          continue;
        }
        for (const item of [...mapping.responsibilities].sort(
          (left, right) => left.definitionId - right.definitionId,
        )) {
          if (!preview)
            await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
              `kpi:${companyId}:${item.definitionId}:employee:${employeeId}`,
            ]);
          const existing = await manager
            .getRepository(KpiAssignment)
            .createQueryBuilder('a')
            .innerJoin(
              KpiDefinitionVersion,
              'v',
              'v.id = a.definitionVersionId AND v.companyId = a.companyId',
            )
            .where(
              `a.companyId = :companyId AND a.subjectType = 'employee' AND a.subjectId = :employeeId AND a.periodId = :periodId
              AND v.definitionId = :definitionId AND a.status IN ('pending_approval','active')`,
              {
                companyId,
                employeeId,
                periodId: period.id,
                definitionId: item.definitionId,
              },
            )
            .getMany();
          const source = {
            ...item,
            mappingId: mapping.id,
            templateId: mapping.template_id,
            positionId: role.position_id,
            effectiveFrom: mapping.effective_from,
            jobPurpose: mapping.job_purpose,
          };
          const original =
            existing.length === 1 && existing[0].status === 'active'
              ? existing[0]
              : undefined;
          const replacement = original && dto.replacementReason?.trim();
          if (existing.length && !replacement) {
            result.push({ employeeId, status: 'EXISTS', source });
            continue;
          }
          if (preview) {
            result.push({
              employeeId,
              status: replacement ? 'REPLACEMENT_SUGGESTED' : 'SUGGESTED',
              source: {
                ...source,
                replacesAssignmentId: replacement ? original?.id : undefined,
              },
            });
            continue;
          }
          const assignment = await this.createAssignment(
            actor,
            {
              definitionId: item.definitionId,
              periodId: period.id,
              subjectType: 'employee',
              subjectId: employeeId,
              target: item.target,
            },
            {
              manager,
              source,
              replacement:
                replacement && original
                  ? { id: original.id, reason: replacement }
                  : undefined,
            },
          );
          result.push({
            employeeId,
            status: assignment.status,
            assignmentId: assignment.id,
            source,
          });
        }
      }
      return result;
    });
    for (const row of rows) {
      if (!row.assignmentId) continue;
      const result = await this.decorateAssignment(
        await this.assignments.findOneByOrFail({
          companyId,
          id: row.assignmentId,
        }),
      );
      void this.assignmentNotifications.notifyProposal(
        result,
        result.definitionVersion?.name ?? 'Position KPI',
      );
    }
    return rows;
  }

  async positionMovementReviews(actor: AuthenticatedUser) {
    this.requireAssignmentPermission(actor, 'kpi_assignments:create');
    const companyId = this.company(actor);
    const scope = await this.access.getAccessibleEmployeeIds(actor);
    return this.db.query<
      Array<{
        employeeId: number | null;
        employeeName: string;
        movementId: number | null;
        effectiveOn: string;
        mappingId: number | null;
        sourceType: string;
        sourceId: number;
      }>
    >(
      `
      WITH scoped_employee AS (
        SELECT id, primary_position_id, CONCAT(first_name, ' ', last_name) AS name FROM employees
        WHERE company_id = $1 AND ($2::int[] IS NULL OR id = ANY($2::int[]))
      ), review AS (
        SELECT employee.id AS employee_id, employee.name, movement.effective_on,
          movement.mapping_id, movement.movement_id, 'MOVEMENT' AS source_type, movement.movement_id AS source_id
        FROM position_kpi_movement_reviews movement
        JOIN scoped_employee employee ON employee.id = movement.employee_id
        WHERE movement.company_id = $1
        UNION ALL
        SELECT employee.id, employee.name, event.effective_on,
          mapping.id, NULL, event.source_type, event.source_id
        FROM position_kpi_employment_reviews event
        JOIN scoped_employee employee ON employee.id = event.employee_id
        LEFT JOIN LATERAL (SELECT id FROM position_kpi_mapping_versions WHERE company_id = $1
          AND position_id = employee.primary_position_id AND effective_from <= event.effective_on
          ORDER BY effective_from DESC LIMIT 1) mapping ON true
        WHERE event.company_id = $1
        UNION ALL
        SELECT employee.id, employee.name, mapping.effective_from, mapping.id, NULL, 'MAPPING', mapping.id
        FROM position_kpi_mapping_versions mapping
        JOIN scoped_employee employee ON employee.primary_position_id = mapping.position_id
        WHERE mapping.company_id = $1
        UNION ALL
        SELECT NULL, label, start_date, NULL, NULL, 'PERIOD', id FROM phase1a_kpi_periods
        WHERE company_id = $1 AND $2::int[] IS NULL
        UNION ALL
        SELECT NULL, name, start_date, NULL, NULL, 'OBJECTIVE', id FROM kpi_initiatives
        WHERE company_id = $1 AND type = 'objective' AND $2::int[] IS NULL
      )
      SELECT employee_id AS "employeeId", name AS "employeeName", effective_on::text AS "effectiveOn",
        mapping_id AS "mappingId", movement_id AS "movementId", source_type AS "sourceType", source_id AS "sourceId"
      FROM review ORDER BY effective_on DESC, source_id DESC, employee_id LIMIT 100
    `,
      [companyId, scope],
    );
  }

  async initiativeSubjects(actor: AuthenticatedUser) {
    const companyId = this.company(actor);
    if (!kpiCan(actor, P.administer) || !this.access.hasCompanyScope(actor))
      throw new ForbiddenException('Company KPI administration is required.');
    const company = await this.companies.findOneByOrFail({ id: companyId });
    const initiatives = await this.db.query<
      Array<{
        id: number;
        type: 'project' | 'objective';
        name: string;
        code: string;
      }>
    >(
      'SELECT id,type,name,code FROM kpi_initiatives WHERE company_id = $1 ORDER BY name LIMIT 500',
      [companyId],
    );
    return [
      {
        id: companyId,
        name: company.name,
        type: 'company',
        code: company.slug,
      },
      ...initiatives,
    ];
  }

  async createInitiative(actor: AuthenticatedUser, dto: KpiInitiativeDto) {
    const companyId = this.company(actor);
    if (!kpiCan(actor, P.administer) || !this.access.hasCompanyScope(actor))
      throw new ForbiddenException('Company KPI administration is required.');
    const start = normalizeDateInput(dto.startDate, 'startDate');
    const end = dto.endDate ? normalizeDateInput(dto.endDate, 'endDate') : null;
    if (end && end < start)
      throw new BadRequestException(
        'The initiative must end on or after its start.',
      );
    const [row] = await this.db.query<Array<{ id: number }>>(
      `INSERT INTO kpi_initiatives (company_id,type,code,name,description,start_date,end_date,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (company_id,type,code) DO NOTHING RETURNING id`,
      [
        companyId,
        dto.type,
        dto.code,
        dto.name.trim(),
        dto.description.trim(),
        start,
        end,
        actor.id,
      ],
    );
    if (!row)
      throw new ConflictException('This KPI initiative code already exists.');
    return row;
  }

  async acknowledgeAssignment(actor: AuthenticatedUser, id: number) {
    const companyId = this.company(actor);
    if (!kpiCan(actor, P.selfService) || !actor.employeeId)
      throw new ForbiddenException('Employee KPI access is required.');
    return this.db.transaction(async (manager) => {
      const row = await manager.findOne(KpiAssignment, {
        where: {
          companyId,
          id,
          subjectType: 'employee',
          subjectId: actor.employeeId!,
          status: 'active',
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row)
        throw new NotFoundException('Active personal assignment not found.');
      if (!row.acknowledgedAt) {
        row.acknowledgedAt = new Date();
        await manager.save(row);
      }
      return { id, acknowledgedAt: row.acknowledgedAt };
    });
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
    if (type === 'company' || type === 'project' || type === 'objective') {
      if (!companyWriter || !this.access.hasCompanyScope(actor))
        throw new ForbiddenException('Company KPI administration is required.');
      if (type === 'company') {
        if (id !== companyId)
          throw new NotFoundException('Company KPI subject not found.');
        const company = await this.companies.findOneByOrFail({ id: companyId });
        return { companyId, subjectName: company.name };
      }
      const [initiative] = await this.db.query<
        Array<{ name: string; code: string; start: string; end: string | null }>
      >(
        `
        SELECT name,code,start_date::text AS start,end_date::text AS end FROM kpi_initiatives WHERE company_id = $1 AND id = $2 AND type = $3
      `,
        [companyId, id, type],
      );
      if (!initiative) throw new NotFoundException('KPI initiative not found.');
      return {
        companyId,
        subjectName: initiative.name,
        initiativeCode: initiative.code,
        initiativeStart: initiative.start,
        initiativeEnd: initiative.end,
      };
    }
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
  private assignmentDefinitionVersion(
    manager: EntityManager,
    companyId: number,
    definitionId: number,
  ) {
    return manager
      .getRepository(KpiDefinitionVersion)
      .createQueryBuilder('v')
      .innerJoin(
        KpiDefinition,
        'd',
        'd.id = v.definitionId AND d.companyId = v.companyId',
      )
      .where(
        `v.companyId = :companyId AND v.definitionId = :definitionId
        AND d.status = 'published' AND v.publishedAt IS NOT NULL`,
        { companyId, definitionId },
      )
      .orderBy('v.version', 'DESC')
      .getOne();
  }

  async createAssignment(
    actor: AuthenticatedUser,
    dto: AssignmentDto,
    generation?: {
      manager: EntityManager;
      source: Record<string, unknown>;
      replacement?: { id: number; reason: string };
    },
  ) {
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
    const published = await this.assignmentDefinitionVersion(
      generation?.manager ?? this.db.manager,
      companyId,
      dto.definitionId,
    );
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
    if (
      'initiativeStart' in snapshot &&
      snapshot.initiativeStart &&
      (snapshot.initiativeStart > period.endDate ||
        (snapshot.initiativeEnd && snapshot.initiativeEnd < period.startDate))
    ) {
      throw new BadRequestException(
        'The reporting period does not overlap the initiative dates.',
      );
    }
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
    const save = async (manager: EntityManager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `kpi:${companyId}:${dto.definitionId}:${dto.subjectType}:${dto.subjectId}`,
      ]);
      const overlaps = await manager
        .getRepository(KpiAssignment)
        .createQueryBuilder('a')
        .innerJoin(KpiPeriod, 'p', 'p.id = a.periodId')
        .innerJoin(KpiDefinitionVersion, 'v', 'v.id = a.definitionVersionId')
        .where(
          'a.companyId = :companyId AND v.definition_id = :definitionId AND a.subjectType = :subjectType AND a.subjectId = :subjectId AND a.status IN (:...statuses)',
          {
            companyId,
            definitionId: dto.definitionId,
            subjectType: dto.subjectType,
            subjectId: dto.subjectId,
            statuses: ['active', 'pending_approval'],
          },
        )
        .andWhere('p.start_date <= :endDate AND p.end_date >= :startDate', {
          startDate: period.startDate,
          endDate: period.endDate,
        })
        .getMany();
      const original = generation?.replacement;
      if (
        original
          ? overlaps.length !== 1 ||
            overlaps[0].id !== original.id ||
            overlaps[0].status !== 'active' ||
            overlaps[0].periodId !== period.id
          : overlaps.length > 0
      )
        throw new ConflictException(
          'A pending or active KPI assignment overlaps this period',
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
          organizationSnapshot: generation
            ? {
                ...snapshot,
                generation: generation.source,
                ...(original
                  ? {
                      replacesAssignmentId: original.id,
                      replacementReason: original.reason,
                    }
                  : {}),
              }
            : { ...snapshot, assignmentProposal: true },
          status: 'pending_approval',
          proposalRevision: 1,
          proposalHistory: [
            this.proposalEvent(
              actor,
              'submitted',
              published.id,
              original?.reason,
            ),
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
          reason: generation
            ? 'Position responsibility proposal'
            : 'Initial target',
          changedBy: actor.id,
        }),
      );
      return {
        ...assignment,
        definitionVersion: published,
        period,
        currentTarget: target,
      };
    };
    const result = generation
      ? await save(generation.manager)
      : await this.db.transaction(save);
    if (!generation && result.managerEmployeeId)
      void this.assignmentNotifications.notifyProposal(result, published.name);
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
        row.reportStatus === 'APPROVED' && row.reviewStatus === 'NOT_REQUIRED'
          ? 'Automatically approved without manager review; enter the KPI result and attach supporting evidence separately.'
          : row.reportStatus !== 'APPROVED' || row.reviewStatus !== 'APPROVED'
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
