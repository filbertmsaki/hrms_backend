import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { resolveEmployeePayrollAssignment } from '../../employees/employee-payroll-source';
import { Position } from '../../positions/entities/position.entity';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  EmployeeCategory,
  matchesEmploymentPolicyType,
  WorkingArrangement,
} from '../../shared/employment-classification';
import {
  NewSalaryStructureVersionDto,
  RetireSalaryStructureDto,
  SalaryStructureLineDto,
  SalaryStructurePreviewQueryDto,
  SaveSalaryStructureDto,
} from '../dto/payroll-setup.dto';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import { gradeOn, loadGradeCatalog } from './payroll-grade-timeline';
import {
  SalaryStructure,
  SalaryStructureLine,
} from '../entities/salary-structure.entities';
import { StatutoryScheme } from '../entities/statutory.entities';
import {
  PayrollRecordStatusEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryStructureStatusEnum,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import {
  buildSalaryBreakdown,
  hasStructureLineApplicabilityRule,
} from './salary-breakdown';
import { resolveEarningRules } from './payroll-earning-rules';
import { earningAttendanceMetric } from '../earning-attendance-source';
import { earningsRounding } from './payroll-period-settings';
import { lockPayrollLifecycle } from './payroll-change-window';
import {
  assertPayrollSetupReviewPermission,
  hasPayrollSetupApproval,
  payrollSetupSelfApprovalAllowed,
} from './payroll-self-approval';
import {
  assertExpectedVersion,
  cleanText,
  compareMoney,
  dayBefore,
  money,
  normalizeCode,
  payrollBusinessDate,
  percent,
} from './payroll-setup.helpers';
import { StatutoryConfigurationService } from './statutory-configuration.service';

const EDITABLE = [
  SalaryStructureStatusEnum.DRAFT,
  SalaryStructureStatusEnum.REJECTED,
];
const OPEN = [...EDITABLE, SalaryStructureStatusEnum.PENDING_APPROVAL];

/** Line methods a component may be configured with in a structure. */
function allowedLineMethods(component: SalaryComponent) {
  const fixedOrPercent = [
    SalaryComponentCalculationEnum.FIXED_AMOUNT,
    SalaryComponentCalculationEnum.PERCENTAGE,
  ];
  return fixedOrPercent.includes(component.calculationMethod)
    ? fixedOrPercent
    : [component.calculationMethod];
}

export type ResolvedSalaryStructure = {
  structure: SalaryStructure;
  lines: (SalaryStructureLine & { component: SalaryComponent })[];
  /** Components of the structure keyed by code. */
  components: Map<string, SalaryComponent>;
};

export type PayrollStructureWindow = {
  from: string;
  to: string;
  resolved: ResolvedSalaryStructure;
  salary: EmployeeCompensationVersion;
};

export function structureEligibilityProblem(
  structure: SalaryStructure,
  employmentType: Employee['employment_type'],
  positionId: number | null,
  matchesClassification?: boolean,
) {
  if (
    structure.eligibleEmploymentType &&
    !(
      matchesClassification ??
      structure.eligibleEmploymentType === employmentType
    )
  )
    return `Salary structure ${structure.code} is restricted to ${structure.eligibleEmploymentType.replace(/_/g, ' ')} employees.`;
  if (
    structure.eligiblePositionId &&
    structure.eligiblePositionId !== positionId
  )
    return `The employee's position is not eligible for salary structure ${structure.code}.`;
  return null;
}

export async function assertStructureEligibility(
  manager: EntityManager,
  structure: SalaryStructure,
  employee: Employee,
  date: string,
  proposedPositionId?: number | null,
) {
  const positionId =
    proposedPositionId !== undefined
      ? proposedPositionId
      : structure.eligiblePositionId
        ? ((await resolveEmployeePayrollAssignment(manager, employee, date))
            .position?.id ?? null)
        : null;
  const employmentTypes = structure.eligibleEmploymentType
    ? await loadSalaryStructureEmploymentTypes(manager, employee)
    : null;
  const problem = structureEligibilityProblem(
    structure,
    employmentTypes?.on(date) ?? employee.employment_type,
    positionId,
    employmentTypes?.matches(date, structure.eligibleEmploymentType),
  );
  if (problem) throw new BadRequestException(problem);
}

export async function loadSalaryStructureEmploymentTypes(
  manager: EntityManager,
  employee: Employee,
) {
  const changes = await manager.query<
    {
      date: string;
      prior_type: Employee['employment_type'] | null;
      new_type: Employee['employment_type'] | null;
      employee_category: EmployeeCategory | null;
      working_arrangement: WorkingArrangement | null;
      source: 'movement' | 'classification';
    }[]
  >(
    `SELECT movement.effective_date::text AS date, change.old_value->>'value' AS prior_type,
        change.new_value->>'value' AS new_type, NULL AS employee_category,
        NULL AS working_arrangement, 'movement' AS source, movement.id
      FROM employee_movements movement JOIN employee_movement_changes change ON change.movement_id = movement.id
      WHERE movement.company_id = $1 AND movement.employee_id = $2 AND movement.status = 'APPLIED'
        AND change.field = 'EMPLOYMENT_TYPE' AND change.new_value->>'value' IS NOT NULL
      UNION ALL
      SELECT event.effective_date::text, NULL, NULL, event.new_values->>'employee_category',
        event.new_values->>'working_arrangement', 'classification', event.id
      FROM employee_employment_events event
      WHERE event.company_id = $1 AND event.employee_id = $2 AND event.event_type = 'CLASSIFICATION_CHANGED'
      ORDER BY date, id`,
    [employee.company_id, employee.id],
  );
  const movements = changes.filter(({ source }) => source !== 'classification');
  const classifications = changes.filter(
    ({ source }) => source === 'classification',
  );
  const on = (date: string) =>
    movements.findLast((change) => change.date <= date)?.new_type ??
    movements[0]?.prior_type ??
    employee.employment_type;
  return {
    on,
    matches: (date: string, selector?: string | null) => {
      const classification = classifications.findLast(
        (change) => change.date <= date,
      );
      return matchesEmploymentPolicyType(selector, {
        employment_type: on(date),
        employee_category:
          classification?.employee_category ??
          (classifications.length ? null : employee.employee_category),
        working_arrangement:
          classification?.working_arrangement ??
          (classifications.length ? null : employee.working_arrangement),
      });
    },
    during: (from: string, to: string) => [
      ...new Set(
        changes
          .filter((change) => change.date > from && change.date <= to)
          .map(({ date }) => date),
      ),
    ],
  };
}

/**
 * Finds the structure version that applies on a date. Employees are linked
 * to structures by code, so a new approved version takes effect for everyone
 * on that code without touching their compensation records.
 */
@Injectable()
export class SalaryStructureResolver {
  constructor(
    @InjectRepository(SalaryStructure)
    private readonly structureRepository: Repository<SalaryStructure>,
  ) {}

  async resolve(
    companyId: number,
    code: string,
    onDate: string,
    manager?: EntityManager,
    earningRuleDate = onDate,
  ): Promise<ResolvedSalaryStructure | null> {
    const structure = await (
      manager?.getRepository(SalaryStructure) ?? this.structureRepository
    )
      .createQueryBuilder('structure')
      .leftJoinAndSelect('structure.salaryGrade', 'salaryGrade')
      .where('structure.companyId = :companyId', { companyId })
      .andWhere('structure.code = :code', { code: code.trim().toUpperCase() })
      .andWhere('structure.status IN (:...statuses)', {
        statuses: [
          SalaryStructureStatusEnum.ACTIVE,
          SalaryStructureStatusEnum.RETIRED,
        ],
      })
      .andWhere('structure.effectiveFrom <= :onDate', { onDate })
      .andWhere(
        '(structure.effectiveTo IS NULL OR structure.effectiveTo >= :onDate)',
        { onDate },
      )
      .orderBy('structure.effectiveFrom', 'DESC')
      .addOrderBy('structure.versionNumber', 'DESC')
      .getOne();
    return structure ? this.load(structure, manager, earningRuleDate) : null;
  }

  async load(
    structure: SalaryStructure,
    manager?: EntityManager,
    earningRuleDate = structure.effectiveFrom,
  ): Promise<ResolvedSalaryStructure> {
    const source = manager ?? this.structureRepository.manager;
    const lines = (await source.getRepository(SalaryStructureLine).find({
      where: { structureId: structure.id, companyId: structure.companyId },
      relations: { component: true },
      order: { displayOrder: 'ASC', id: 'ASC' },
    })) as ResolvedSalaryStructure['lines'];
    const resolved = await resolveEarningRules(
      source,
      lines.map(({ component }) => component),
      earningRuleDate,
    );
    const components = new Map(
      resolved.map((component) => [component.code, component]),
    );
    return {
      structure,
      lines: lines.map((line) => ({
        ...line,
        component: components.get(line.component.code) ?? line.component,
      })),
      components,
    };
  }

  async payrollWindows(
    manager: EntityManager,
    companyId: number,
    enrollmentCode: string,
    salary: EmployeeCompensationVersion[],
    from: string,
    to: string,
    earningRuleDate: string,
    current?: ResolvedSalaryStructure | null,
  ): Promise<PayrollStructureWindow[]> {
    const windows: PayrollStructureWindow[] = [];
    for (const version of salary) {
      const code = version.salaryStructureCode ?? enrollmentCode;
      let cursor = version.effectiveFrom > from ? version.effectiveFrom : from;
      const end =
        version.effectiveTo && version.effectiveTo < to
          ? version.effectiveTo
          : to;
      while (cursor <= end) {
        const active =
          current?.structure.code === code &&
          current.structure.effectiveFrom <= cursor &&
          (!current.structure.effectiveTo ||
            current.structure.effectiveTo >= cursor)
            ? current
            : await this.resolve(
                companyId,
                code,
                cursor,
                manager,
                earningRuleDate,
              );
        if (!active)
          throw new ConflictException(
            `Salary structure ${code} has no approved version on ${cursor}.`,
          );
        const through =
          active.structure.effectiveTo && active.structure.effectiveTo < end
            ? active.structure.effectiveTo
            : end;
        windows.push({
          from: cursor,
          to: through,
          resolved: active,
          salary: version,
        });
        cursor = addDaysToDateOnly(through, 1);
      }
    }
    return windows;
  }
}

@Injectable()
export class SalaryStructuresService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    private readonly resolver: SalaryStructureResolver,
    private readonly statutoryService: StatutoryConfigurationService,
    @InjectRepository(SalaryStructure)
    private readonly structureRepository: Repository<SalaryStructure>,
  ) {}

  async list(actor: AuthenticatedUser, versions: 'latest' | 'all' = 'latest') {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const rows = await this.structureRepository.find({
      where: { companyId },
      relations: { salaryGrade: true },
      order: { code: 'ASC', versionNumber: 'DESC' },
    });
    const lineCounts: { structure_id: number; count: string }[] = rows.length
      ? await this.dataSource
          .getRepository(SalaryStructureLine)
          .createQueryBuilder('line')
          .select('line.structureId', 'structure_id')
          .addSelect('COUNT(*)', 'count')
          .where('line.companyId = :companyId', { companyId })
          .groupBy('line.structureId')
          .getRawMany()
      : [];
    const counts = new Map(
      lineCounts.map((row) => [Number(row.structure_id), Number(row.count)]),
    );
    const today = payrollBusinessDate();
    const result = rows.map((row) => ({
      ...row,
      component_count: counts.get(row.id) ?? 0,
      is_current:
        [
          SalaryStructureStatusEnum.ACTIVE,
          SalaryStructureStatusEnum.RETIRED,
        ].includes(row.status) &&
        row.effectiveFrom <= today &&
        (!row.effectiveTo || row.effectiveTo >= today),
    }));
    if (versions === 'all') return result;
    const seen = new Set<string>();
    return result.filter((row) => {
      if (seen.has(row.code)) return false;
      seen.add(row.code);
      return true;
    });
  }

  async get(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.structureRepository.findOne({
      where: { id, companyId },
      relations: { salaryGrade: true },
    });
    if (!structure) throw new NotFoundException('Salary structure not found.');
    const resolved = await this.resolver.load(structure);
    const versions = await this.structureRepository.find({
      where: { companyId, code: structure.code },
      order: { versionNumber: 'DESC' },
      select: [
        'id',
        'versionNumber',
        'status',
        'effectiveFrom',
        'effectiveTo',
        'changeReason',
        'approvedAt',
      ],
    });
    const employees = await this.dataSource
      .getRepository(EmployeeCompensationVersion)
      .createQueryBuilder('compensation')
      .select('COUNT(DISTINCT compensation.employeeId)', 'count')
      .where('compensation.companyId = :companyId', { companyId })
      .andWhere('compensation.salaryStructureCode = :code', {
        code: structure.code,
      })
      .getRawOne<{ count: string }>();
    return {
      ...structure,
      salaryGrade: structure.salaryGradeId
        ? gradeOn(
            await loadGradeCatalog(this.dataSource.manager, companyId),
            structure.salaryGradeId,
            structure.effectiveFrom,
          )
        : null,
      can_approve: canApproveStructure(
        actor,
        structure,
        await payrollSetupSelfApprovalAllowed(
          this.dataSource.manager,
          companyId,
          actor,
        ),
      ),
      lines: resolved.lines,
      versions,
      employee_count: Number(employees?.count ?? 0),
    };
  }

  /** Salary breakdown of a structure version for a sample basic salary. */
  async preview(
    actor: AuthenticatedUser,
    id: number,
    query: SalaryStructurePreviewQueryDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const selected = await this.structureRepository.findOneBy({
      id,
      companyId,
    });
    if (!selected) throw new NotFoundException('Salary structure not found.');
    const today = payrollBusinessDate();
    const onDate =
      query.as_of ??
      (selected.effectiveFrom > today
        ? selected.effectiveFrom
        : selected.effectiveTo && selected.effectiveTo < today
          ? selected.effectiveTo
          : today);
    const resolved =
      selected.effectiveFrom <= onDate &&
      (!selected.effectiveTo || selected.effectiveTo >= onDate)
        ? await this.resolver.load(selected, undefined, onDate)
        : await this.resolver.resolve(companyId, selected.code, onDate);
    if (!resolved)
      throw new BadRequestException(
        `No approved version of ${selected.code} is effective on ${onDate}.`,
      );
    const baseSalary =
      money(query.basic, 'Basic salary') ??
      resolved.structure.minimumBasic ??
      '0.00';
    return {
      basic_salary: baseSalary,
      as_of: onDate,
      structure_version_number: resolved.structure.versionNumber,
      ...buildSalaryBreakdown({
        lines: resolved.lines,
        baseSalary,
        earningRounding: earningsRounding(
          await this.dataSource
            .getRepository(PayrollSettings)
            .findOneBy({ companyId }),
        ),
        overrides: null,
        statutorySchemes: await this.statutoryService.effectiveSchemeInputs(
          companyId,
          onDate,
        ),
        statutoryContext: {
          memberships: defaultMemberships(resolved),
          employmentType:
            query.employment_type ?? resolved.structure.eligibleEmploymentType,
          loanBeneficiary: false,
        },
      }),
    };
  }

  async create(actor: AuthenticatedUser, dto: SaveSalaryStructureDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(SalaryStructure);
      if (await repository.existsBy({ companyId, code: dto.code }))
        throw new ConflictException(
          `Salary structure ${dto.code} already exists; create a new version of it instead.`,
        );
      const { values, lines } = await this.prepare(manager, companyId, dto);
      const structure = await repository.save(
        repository.create({
          ...values,
          companyId,
          code: dto.code,
          versionNumber: 1,
          status: SalaryStructureStatusEnum.DRAFT,
          createdByCompanyUserId: actor.companyMembershipId ?? null,
        }),
      );
      await this.saveLines(manager, structure, lines);
      await this.audit(manager, actor, structure, 'created', null);
      return structure;
    });
  }

  async update(
    actor: AuthenticatedUser,
    id: number,
    dto: SaveSalaryStructureDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const structure = await this.lock(manager, companyId, id);
      assertExpectedVersion(structure, dto.expected_version, 'The structure');
      if (!EDITABLE.includes(structure.status))
        throw new BadRequestException(
          'Only draft or rejected structure versions can be edited. Create a new version to change an active structure.',
        );
      if (dto.code !== structure.code)
        throw new BadRequestException('A structure code cannot change.');
      const before = { ...structure };
      const { values, lines } = await this.prepare(manager, companyId, dto);
      Object.assign(structure, values, {
        status: SalaryStructureStatusEnum.DRAFT,
        rejectionReason: null,
      });
      const saved = await manager
        .getRepository(SalaryStructure)
        .save(structure);
      await manager
        .getRepository(SalaryStructureLine)
        .delete({ structureId: saved.id });
      await this.saveLines(manager, saved, lines);
      await this.audit(manager, actor, saved, 'updated', before);
      return saved;
    });
  }

  async remove(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const structure = await this.lock(manager, companyId, id);
      if (
        ![...EDITABLE, SalaryStructureStatusEnum.PENDING_APPROVAL].includes(
          structure.status,
        )
      )
        throw new BadRequestException(
          'Only draft, rejected or pending structure versions can be deleted.',
        );
      const references = await manager.query<{ used: boolean }[]>(
        `SELECT EXISTS (SELECT 1 FROM employee_payroll_enrollments WHERE company_id = $1 AND salary_structure_code = $2)
             OR EXISTS (SELECT 1 FROM employee_compensation_versions WHERE company_id = $1 AND UPPER(TRIM(salary_structure_code)) = $2) AS used`,
        [companyId, structure.code],
      );
      if (references[0]?.used)
        throw new BadRequestException(
          'This salary structure is referenced by an employee enrollment or compensation record and cannot be deleted.',
        );
      await manager.getRepository(SalaryStructure).delete({ id: structure.id });
      await this.audit(manager, actor, structure, 'deleted', { ...structure });
      return { deleted: true };
    });
  }

  async newVersion(
    actor: AuthenticatedUser,
    id: number,
    dto: NewSalaryStructureVersionDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const source = await this.lock(manager, companyId, id);
      if (
        ![
          SalaryStructureStatusEnum.ACTIVE,
          SalaryStructureStatusEnum.RETIRED,
        ].includes(source.status)
      )
        throw new BadRequestException(
          'A new version is created from an approved structure version.',
        );
      const repository = manager.getRepository(SalaryStructure);
      const open = await repository.findOne({
        where: { companyId, code: source.code, status: In(OPEN) },
      });
      if (open)
        throw new ConflictException(
          `Version ${open.versionNumber} of ${source.code} is still open; finish or delete it first.`,
        );
      if (dto.effective_from <= source.effectiveFrom)
        throw new BadRequestException(
          `The new version must start after ${source.effectiveFrom}.`,
        );
      const last = await repository.findOne({
        where: { companyId, code: source.code },
        order: { versionNumber: 'DESC' },
      });
      const next = await repository.save(
        repository.create({
          companyId: source.companyId,
          code: source.code,
          name: source.name,
          salaryGradeId: source.salaryGradeId,
          targetEmployees: source.targetEmployees,
          eligibleEmploymentType: source.eligibleEmploymentType,
          eligiblePositionId: source.eligiblePositionId,
          frequency: source.frequency,
          currency: source.currency,
          minimumBasic: source.minimumBasic,
          maximumBasic: source.maximumBasic,
          description: source.description,
          versionNumber: (last?.versionNumber ?? source.versionNumber) + 1,
          status: SalaryStructureStatusEnum.DRAFT,
          effectiveFrom: dto.effective_from,
          effectiveTo: null,
          changeReason: dto.change_reason.trim(),
          createdByCompanyUserId: actor.companyMembershipId ?? null,
          submittedByCompanyUserId: null,
          submittedAt: null,
          approvedByCompanyUserId: null,
          approvedAt: null,
          rejectionReason: null,
        }),
      );
      const lines = await manager
        .getRepository(SalaryStructureLine)
        .find({ where: { structureId: source.id } });
      await manager.getRepository(SalaryStructureLine).save(
        lines.map((line) =>
          manager.getRepository(SalaryStructureLine).create({
            companyId: line.companyId,
            structureId: next.id,
            componentId: line.componentId,
            calculationMethod: line.calculationMethod,
            calculationBase: line.calculationBase,
            amount: line.amount,
            percentage: line.percentage,
            applicability: line.applicability,
            applicableEmploymentType: line.applicableEmploymentType,
            displayOrder: line.displayOrder,
          }),
        ),
      );
      await this.audit(manager, actor, next, 'version_created', null, {
        source_version: source.versionNumber,
      });
      return next;
    });
  }

  async submit(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const structure = await this.lock(manager, companyId, id);
      if (structure.status !== SalaryStructureStatusEnum.DRAFT)
        throw new BadRequestException('Only a draft can be submitted.');
      const resolved = await this.resolver.load(structure, manager);
      const problems = await this.readinessProblems(manager, resolved);
      if (problems.length) throw new BadRequestException(problems.join(' '));
      await this.assertAfterActive(manager, structure);
      structure.submittedByCompanyUserId = actor.companyMembershipId ?? null;
      structure.submittedAt = new Date();
      const settings = await manager
        .getRepository(PayrollSettings)
        .findOneBy({ companyId });
      if (settings && !settings.salaryStructureApprovalRequired) {
        return this.activate(manager, actor, structure, 'activated');
      }
      structure.status = SalaryStructureStatusEnum.PENDING_APPROVAL;
      const saved = await manager
        .getRepository(SalaryStructure)
        .save(structure);
      await this.audit(manager, actor, saved, 'submitted', null);
      return saved;
    });
  }

  /** Returns a pending structure to draft so the maker can keep editing. */
  async withdraw(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const structure = await this.lock(manager, companyId, id);
      if (structure.status !== SalaryStructureStatusEnum.PENDING_APPROVAL)
        throw new BadRequestException(
          'Only a structure pending approval can be withdrawn.',
        );
      const before = { ...structure };
      structure.status = SalaryStructureStatusEnum.DRAFT;
      structure.submittedByCompanyUserId = null;
      structure.submittedAt = null;
      const saved = await manager
        .getRepository(SalaryStructure)
        .save(structure);
      await this.audit(manager, actor, saved, 'withdrawn', before);
      return saved;
    });
  }

  async approve(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const structure = await this.lock(manager, companyId, id);
      if (structure.status !== SalaryStructureStatusEnum.PENDING_APPROVAL)
        throw new BadRequestException(
          'Only a structure pending approval can be approved.',
        );
      assertCompanyApprover(actor);
      if (
        !canApproveStructure(
          actor,
          structure,
          await payrollSetupSelfApprovalAllowed(manager, companyId, actor),
        )
      )
        throw new ForbiddenException(
          'An authorized reviewer who did not create or submit this version must approve it.',
        );
      const problems = await this.readinessProblems(
        manager,
        await this.resolver.load(structure, manager),
      );
      if (problems.length) throw new BadRequestException(problems.join(' '));
      await this.assertAfterActive(manager, structure);
      return this.activate(manager, actor, structure, 'approved');
    });
  }

  async reject(actor: AuthenticatedUser, id: number, reason: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    assertPayrollSetupReviewPermission(actor, 'payroll:structure-approve');
    return this.dataSource.transaction(async (manager) => {
      const structure = await this.lock(manager, companyId, id);
      if (structure.status !== SalaryStructureStatusEnum.PENDING_APPROVAL)
        throw new BadRequestException(
          'Only a structure pending approval can be rejected.',
        );
      assertCompanyApprover(actor);
      structure.status = SalaryStructureStatusEnum.REJECTED;
      structure.rejectionReason = reason.trim();
      const saved = await manager
        .getRepository(SalaryStructure)
        .save(structure);
      await this.audit(manager, actor, saved, 'rejected', null, {
        reason: saved.rejectionReason,
      });
      return saved;
    });
  }

  async retirementImpact(
    actor: AuthenticatedUser,
    id: number,
    lastActiveDate?: string,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.structureRepository.findOneBy({
      companyId,
      id,
    });
    if (!structure) throw new NotFoundException('Salary structure not found.');
    return this.checkRetirement(
      this.dataSource.manager,
      structure,
      lastActiveDate,
    );
  }

  async retire(
    actor: AuthenticatedUser,
    id: number,
    dto: RetireSalaryStructureDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const structure = await this.lock(manager, companyId, id);
      if (structure.status !== SalaryStructureStatusEnum.ACTIVE)
        throw new BadRequestException(
          'Only an active structure can be retired.',
        );
      const impact = await this.checkRetirement(
        manager,
        structure,
        dto.last_active_date,
      );
      if (impact.employees_requiring_reassignment.length)
        throw new ConflictException(
          `Approve a successor or reassign ${impact.employees_requiring_reassignment.length} affected employee(s) before retiring this structure.`,
        );
      structure.status = SalaryStructureStatusEnum.RETIRED;
      structure.effectiveTo = impact.last_active_date;
      const saved = await manager
        .getRepository(SalaryStructure)
        .save(structure);
      await this.audit(manager, actor, saved, 'retired', null, {
        reason: cleanText(dto.reason),
        last_active_date: impact.last_active_date,
        affected_employee_ids: impact.affected_employee_ids,
      });
      return saved;
    });
  }

  private async checkRetirement(
    manager: EntityManager,
    structure: SalaryStructure,
    requestedDate?: string,
  ) {
    const today = payrollBusinessDate();
    const earliest =
      structure.effectiveFrom > today ? structure.effectiveFrom : today;
    if (
      requestedDate &&
      requestedDate !== structure.effectiveTo &&
      (requestedDate < earliest ||
        (structure.effectiveTo && requestedDate > structure.effectiveTo))
    )
      throw new BadRequestException(
        'The last active date must be within the current or future effective dates of this version.',
      );
    const lastActiveDate =
      requestedDate ??
      (structure.effectiveTo && structure.effectiveTo < earliest
        ? structure.effectiveTo
        : earliest);
    const affected = await manager
      .getRepository(EmployeeCompensationVersion)
      .createQueryBuilder('salary')
      .innerJoin(
        Employee,
        'employee',
        'employee.id = salary.employee_id AND employee.company_id = salary.company_id',
      )
      .select('salary.employee_id', 'employee_id')
      .addSelect('salary.effective_from::text', 'effective_from')
      .addSelect(
        'LEAST(salary.effective_to, employee.exit_date)::text',
        'effective_to',
      )
      .addSelect('salary.base_salary::text', 'base_salary')
      .addSelect('salary.currency', 'currency')
      .where({
        companyId: structure.companyId,
        salaryStructureCode: structure.code,
        status: In([
          EmployeeCompensationVersionStatusEnum.ACTIVE,
          EmployeeCompensationVersionStatusEnum.SCHEDULED,
          EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        ]),
      })
      .andWhere(
        '(LEAST(salary.effective_to, employee.exit_date) IS NULL OR LEAST(salary.effective_to, employee.exit_date) > :lastActiveDate)',
        { lastActiveDate },
      )
      .getRawMany<{
        employee_id: number;
        effective_from: string;
        effective_to: string | null;
        base_salary: string;
        currency: string;
      }>();
    const successors = await manager.getRepository(SalaryStructure).find({
      where: {
        companyId: structure.companyId,
        code: structure.code,
        status: In([
          SalaryStructureStatusEnum.ACTIVE,
          SalaryStructureStatusEnum.RETIRED,
        ]),
      },
      order: { effectiveFrom: 'ASC' },
    });
    const uncovered = new Set<number>();
    for (const salary of affected) {
      let cursor: string | null = [
        addDaysToDateOnly(lastActiveDate, 1),
        salary.effective_from,
      ].sort()[1];
      for (const version of successors) {
        if (
          version.id === structure.id ||
          version.effectiveFrom > cursor ||
          (version.effectiveTo && version.effectiveTo < cursor)
        )
          continue;
        if (
          version.currency !== salary.currency ||
          (version.minimumBasic &&
            compareMoney(salary.base_salary, version.minimumBasic) < 0) ||
          (version.maximumBasic &&
            compareMoney(salary.base_salary, version.maximumBasic) > 0)
        )
          break;
        if (version.eligiblePositionId || version.eligibleEmploymentType) {
          const employee = await manager
            .getRepository(Employee)
            .findOneByOrFail({
              id: salary.employee_id,
              company_id: structure.companyId,
            });
          const employmentTypes = version.eligibleEmploymentType
            ? await loadSalaryStructureEmploymentTypes(manager, employee)
            : null;
          const positionId = version.eligiblePositionId
            ? ((
                await resolveEmployeePayrollAssignment(
                  manager,
                  employee,
                  cursor,
                )
              ).position?.id ?? null)
            : null;
          if (
            structureEligibilityProblem(
              version,
              employmentTypes?.on(cursor) ?? employee.employment_type,
              positionId,
              employmentTypes?.matches(cursor, version.eligibleEmploymentType),
            )
          )
            break;
        }
        if (
          !version.effectiveTo ||
          (salary.effective_to && version.effectiveTo >= salary.effective_to)
        ) {
          cursor = null;
          break;
        }
        if (version.effectiveTo >= cursor)
          cursor = addDaysToDateOnly(version.effectiveTo, 1);
      }
      if (cursor && (!salary.effective_to || cursor <= salary.effective_to))
        uncovered.add(salary.employee_id);
    }
    return {
      last_active_date: lastActiveDate,
      affected_employee_ids: [
        ...new Set(affected.map(({ employee_id }) => employee_id)),
      ],
      employees_requiring_reassignment: [...uncovered],
    };
  }

  private async activate(
    manager: EntityManager,
    actor: AuthenticatedUser,
    structure: SalaryStructure,
    action: 'approved' | 'activated',
  ) {
    const repository = manager.getRepository(SalaryStructure);
    // Earlier active versions end the day before this one starts.
    const previous = await repository
      .createQueryBuilder('structure')
      .setLock('pessimistic_write')
      .where('structure.companyId = :companyId', {
        companyId: structure.companyId,
      })
      .andWhere('structure.code = :code', { code: structure.code })
      .andWhere('structure.id <> :id', { id: structure.id })
      .andWhere('structure.status IN (:...statuses)', {
        statuses: [
          SalaryStructureStatusEnum.ACTIVE,
          SalaryStructureStatusEnum.RETIRED,
        ],
      })
      .andWhere(
        '(structure.effectiveTo IS NULL OR structure.effectiveTo >= :from)',
        { from: structure.effectiveFrom },
      )
      .getMany();
    for (const item of previous) {
      item.effectiveTo = dayBefore(structure.effectiveFrom);
      await repository.save(item);
    }
    structure.status = SalaryStructureStatusEnum.ACTIVE;
    structure.approvedByCompanyUserId = actor.companyMembershipId ?? null;
    structure.approvedAt = new Date();
    const saved = await repository.save(structure);
    await this.audit(manager, actor, saved, action, null, {
      ended_version_ids: previous.map((item) => item.id),
    });
    return saved;
  }

  private async prepare(
    manager: EntityManager,
    companyId: number,
    dto: SaveSalaryStructureDto,
  ) {
    const gradeCode = normalizeCode(dto.salary_grade_code);
    const catalog = gradeCode
      ? await loadGradeCatalog(manager, companyId)
      : null;
    const grade = catalog
      ? gradeOn(
          catalog,
          catalog.grades.find(({ code }) => code === gradeCode)?.id,
          dto.effective_from,
        )
      : null;
    if (gradeCode && !grade)
      throw new BadRequestException(
        `Salary grade ${gradeCode} does not exist.`,
      );
    if (grade && grade.status !== PayrollRecordStatusEnum.ACTIVE)
      throw new BadRequestException(`Salary grade ${grade.code} is inactive.`);
    const currency = (dto.currency ?? grade?.currency ?? 'TZS').toUpperCase();
    if (grade && grade.currency !== currency)
      throw new BadRequestException(
        `The structure currency must match grade ${grade.code} (${grade.currency}).`,
      );
    const minimumBasic =
      money(dto.minimum_basic, 'Minimum basic') ?? grade?.minimumAmount ?? null;
    const maximumBasic =
      money(dto.maximum_basic, 'Maximum basic') ?? grade?.maximumAmount ?? null;
    if (
      minimumBasic &&
      maximumBasic &&
      compareMoney(minimumBasic, maximumBasic) > 0
    )
      throw new BadRequestException(
        'Minimum basic salary cannot exceed the maximum.',
      );
    if (grade) {
      if (minimumBasic && compareMoney(minimumBasic, grade.minimumAmount) < 0)
        throw new BadRequestException(
          `Minimum basic is below grade ${grade.code}'s minimum (${grade.minimumAmount}).`,
        );
      if (maximumBasic && compareMoney(maximumBasic, grade.maximumAmount) > 0)
        throw new BadRequestException(
          `Maximum basic is above grade ${grade.code}'s maximum (${grade.maximumAmount}).`,
        );
    }
    const lines = await this.prepareLines(
      manager,
      companyId,
      dto.lines,
      dto.effective_from,
    );
    if (
      dto.eligible_position_id &&
      !(await manager.getRepository(Position).existsBy({
        id: dto.eligible_position_id,
        company_id: companyId,
        is_active: true,
      }))
    )
      throw new BadRequestException(
        'Choose an active position in this company.',
      );
    return {
      values: {
        name: dto.name.trim(),
        salaryGradeId: grade?.id ?? null,
        targetEmployees: cleanText(dto.target_employees),
        eligibleEmploymentType: dto.eligible_employment_type ?? null,
        eligiblePositionId: dto.eligible_position_id ?? null,
        frequency: dto.frequency,
        currency,
        minimumBasic,
        maximumBasic,
        effectiveFrom: dto.effective_from,
        description: cleanText(dto.description),
        changeReason: cleanText(dto.change_reason),
      },
      lines,
    };
  }

  private async prepareLines(
    manager: EntityManager,
    companyId: number,
    input: SalaryStructureLineDto[],
    effectiveDate: string,
  ) {
    const codes = input.map((line) => line.component_code.trim().toUpperCase());
    const duplicates = codes.filter(
      (code, index) => codes.indexOf(code) !== index,
    );
    if (duplicates.length)
      throw new BadRequestException(
        `Components appear more than once: ${[...new Set(duplicates)].join(', ')}.`,
      );
    const components = codes.length
      ? await manager
          .getRepository(SalaryComponent)
          .find({ where: { companyId, code: In(codes) } })
      : [];
    const byCode = new Map(
      (await resolveEarningRules(manager, components, effectiveDate)).map(
        (item) => [item.code, item],
      ),
    );
    const problems: string[] = [];
    const attendanceSources = new Set<string>();
    const lines = input.map((line, index) => {
      const code = codes[index];
      const component = byCode.get(code);
      if (!component) {
        problems.push(`Component ${code} does not exist.`);
        return null;
      }
      if (component.status !== PayrollRecordStatusEnum.ACTIVE)
        problems.push(`Component ${code} is inactive.`);
      const attendanceSource = earningAttendanceMetric(component);
      if (attendanceSource) {
        if (attendanceSources.has(attendanceSource))
          problems.push(`${code} duplicates an attendance earning source.`);
        attendanceSources.add(attendanceSource);
      }
      const method = line.calculation_method ?? component.calculationMethod;
      if (!allowedLineMethods(component).includes(method))
        problems.push(
          `${code} is calculated as ${component.calculationMethod.toLowerCase().replace(/_/g, ' ')} and cannot use ${method.toLowerCase().replace(/_/g, ' ')}.`,
        );
      const base =
        line.calculation_base ??
        (method === SalaryComponentCalculationEnum.PERCENTAGE
          ? (component.calculationBase ?? SalaryComponentBaseEnum.BASIC)
          : null);
      if (
        method === SalaryComponentCalculationEnum.PERCENTAGE &&
        base === SalaryComponentBaseEnum.GROSS &&
        component.category === SalaryComponentCategoryEnum.EARNING
      )
        problems.push(`${code}: an earning cannot be a percentage of gross.`);
      const amount = money(line.amount, `${code} amount`);
      const pct = percent(line.percentage, `${code} percentage`, 1000);
      const applicability =
        line.applicability ?? StructureLineApplicabilityEnum.ALWAYS;
      const applicableEmploymentType =
        applicability === StructureLineApplicabilityEnum.IF_APPLICABLE
          ? (line.applicable_employment_type ?? null)
          : null;
      if (
        applicability === StructureLineApplicabilityEnum.IF_APPLICABLE &&
        !hasStructureLineApplicabilityRule(method, applicableEmploymentType)
      )
        problems.push(
          `${code}: choose an employment type for this conditional line or set it to Always.`,
        );
      return {
        componentId: component.id,
        calculationMethod: method,
        calculationBase: base,
        amount:
          method === SalaryComponentCalculationEnum.FIXED_AMOUNT
            ? amount
            : null,
        percentage:
          method === SalaryComponentCalculationEnum.PERCENTAGE ? pct : null,
        applicability,
        applicableEmploymentType,
        displayOrder: line.display_order ?? (index + 1) * 10,
      };
    });
    if (problems.length) throw new BadRequestException(problems.join(' '));
    return lines as NonNullable<(typeof lines)[number]>[];
  }

  /** Checks before a structure can be submitted or activated. */
  private async readinessProblems(
    manager: EntityManager,
    resolved: ResolvedSalaryStructure,
  ) {
    const problems: string[] = [];
    const structure = resolved.structure;
    if (structure.salaryGradeId) {
      const grade = gradeOn(
        await loadGradeCatalog(manager, structure.companyId),
        structure.salaryGradeId,
        structure.effectiveFrom,
      );
      if (
        !grade ||
        grade.status !== PayrollRecordStatusEnum.ACTIVE ||
        grade.currency !== structure.currency ||
        (structure.minimumBasic &&
          compareMoney(structure.minimumBasic, grade.minimumAmount) < 0) ||
        (structure.maximumBasic &&
          compareMoney(structure.maximumBasic, grade.maximumAmount) > 0)
      )
        problems.push(
          'The salary grade is inactive or the structure currency or basic range no longer matches it.',
        );
    }
    if (
      structure.eligiblePositionId &&
      !(await manager.getRepository(Position).existsBy({
        id: structure.eligiblePositionId,
        company_id: structure.companyId,
        is_active: true,
      }))
    )
      problems.push('The eligible position is no longer active.');
    const attendanceSources = new Set<string>();
    const basicLines = resolved.lines.filter(
      (line) =>
        line.calculationMethod ===
        SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC,
    );
    if (
      basicLines.length !== 1 ||
      basicLines[0].component.code !== 'BASIC' ||
      basicLines[0].applicability !== StructureLineApplicabilityEnum.ALWAYS
    )
      problems.push(
        'A structure needs exactly one employee-specific earning (Basic Salary).',
      );
    for (const line of resolved.lines) {
      const component = line.component;
      if (!allowedLineMethods(component).includes(line.calculationMethod))
        problems.push(
          `${component.code} no longer supports the selected calculation method.`,
        );
      const source = earningAttendanceMetric(component);
      if (source) {
        if (attendanceSources.has(source))
          problems.push(
            `${component.code} duplicates an attendance earning source.`,
          );
        attendanceSources.add(source);
      }
      if (
        line.applicability === StructureLineApplicabilityEnum.IF_APPLICABLE &&
        !hasStructureLineApplicabilityRule(
          line.calculationMethod,
          line.applicableEmploymentType,
        )
      )
        problems.push(
          `${component.code}: choose an employment type for this conditional line or set it to Always.`,
        );
      if (component.status !== PayrollRecordStatusEnum.ACTIVE)
        problems.push(`Component ${component.code} is inactive.`);
      if (
        line.calculationMethod ===
          SalaryComponentCalculationEnum.FIXED_AMOUNT &&
        line.amount === null &&
        component.defaultAmount === null
      )
        problems.push(`${component.code} needs an amount.`);
      if (
        line.calculationMethod === SalaryComponentCalculationEnum.PERCENTAGE &&
        line.percentage === null &&
        component.defaultPercentage === null
      )
        problems.push(`${component.code} needs a percentage.`);
    }
    const schemeCodes = [
      ...new Set(
        resolved.lines
          .map((line) => line.component.statutorySchemeCode)
          .filter((code): code is string => Boolean(code)),
      ),
    ];
    if (schemeCodes.length) {
      const schemes = await manager.getRepository(StatutoryScheme).find({
        where: {
          companyId: resolved.structure.companyId,
          code: In(schemeCodes),
        },
      });
      for (const code of schemeCodes)
        if (!schemes.some((scheme) => scheme.code === code))
          problems.push(`Statutory scheme ${code} does not exist.`);
    }
    return problems;
  }

  private async assertAfterActive(
    manager: EntityManager,
    structure: SalaryStructure,
  ) {
    const latest = await manager.getRepository(SalaryStructure).findOne({
      where: {
        companyId: structure.companyId,
        code: structure.code,
        status: In([
          SalaryStructureStatusEnum.ACTIVE,
          SalaryStructureStatusEnum.RETIRED,
        ]),
      },
      order: { effectiveFrom: 'DESC' },
    });
    if (
      latest &&
      latest.id !== structure.id &&
      structure.effectiveFrom <= latest.effectiveFrom
    )
      throw new BadRequestException(
        `The effective date must be after ${latest.effectiveFrom}, when active version ${latest.versionNumber} starts.`,
      );
  }

  private async saveLines(
    manager: EntityManager,
    structure: SalaryStructure,
    lines: Awaited<ReturnType<SalaryStructuresService['prepareLines']>>,
  ) {
    if (!lines.length) return;
    const repository = manager.getRepository(SalaryStructureLine);
    await repository.save(
      lines.map((line) =>
        repository.create({
          ...line,
          companyId: structure.companyId,
          structureId: structure.id,
        }),
      ),
    );
  }

  private async lock(manager: EntityManager, companyId: number, id: number) {
    const structure = await manager.getRepository(SalaryStructure).findOne({
      where: { id, companyId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!structure) throw new NotFoundException('Salary structure not found.');
    return structure;
  }

  private audit(
    manager: EntityManager,
    actor: AuthenticatedUser,
    structure: SalaryStructure,
    action: string,
    before: Record<string, unknown> | null,
    summary?: Record<string, unknown>,
  ) {
    return this.auditService.log(
      {
        actor,
        companyId: structure.companyId,
        action: `payroll.salary_structure.${action}`,
        entityType: 'SALARY_STRUCTURE',
        entityId: structure.id,
        summary: {
          code: structure.code,
          version_number: structure.versionNumber,
          ...summary,
        },
        beforeValues: before,
        afterValues: { ...structure },
      },
      manager,
    );
  }
}

function assertCompanyApprover(actor: AuthenticatedUser) {
  const me = actor.companyMembershipId;
  if (!me)
    throw new ForbiddenException(
      'Only a member of this company can approve salary structures.',
    );
}

/**
 * The approver needs the permission and, unless allowed to self-approve,
 * must not have created or submitted the version.
 */
function canApproveStructure(
  actor: AuthenticatedUser,
  structure: SalaryStructure,
  allowSelfApproval: boolean,
) {
  const membershipId = actor.companyMembershipId;
  return (
    !!membershipId &&
    (hasPayrollSetupApproval(actor) ||
      hasPermission(actor.permissions, 'payroll:structure-approve')) &&
    (allowSelfApproval ||
      (membershipId !== structure.createdByCompanyUserId &&
        membershipId !== structure.submittedByCompanyUserId))
  );
}

/** For previews: assume membership of every scheme the structure lists. */
function defaultMemberships(resolved: ResolvedSalaryStructure) {
  return [
    ...new Set(
      resolved.lines
        .map((line) => line.component.statutorySchemeCode)
        .filter((code): code is string => Boolean(code)),
    ),
  ];
}
