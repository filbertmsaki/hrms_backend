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
import { EmployeeCompensationVersion } from '../../employee-movements/entities/employee-compensation-version.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  NewSalaryStructureVersionDto,
  SalaryStructureLineDto,
  SaveSalaryStructureDto,
} from '../dto/payroll-setup.dto';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import { SalaryGrade } from '../entities/salary-grade.entity';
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
import { buildSalaryBreakdown } from './salary-breakdown';
import { earningsRounding } from './payroll-period-settings';
import {
  assertExpectedVersion,
  cleanText,
  compareMoney,
  dayBefore,
  isoDay,
  money,
  normalizeCode,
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
    return structure ? this.load(structure, manager) : null;
  }

  async load(
    structure: SalaryStructure,
    manager?: EntityManager,
  ): Promise<ResolvedSalaryStructure> {
    const lines = (await (manager ?? this.structureRepository.manager)
      .getRepository(SalaryStructureLine)
      .find({
        where: { structureId: structure.id, companyId: structure.companyId },
        relations: { component: true },
        order: { displayOrder: 'ASC', id: 'ASC' },
      })) as ResolvedSalaryStructure['lines'];
    return {
      structure,
      lines,
      components: new Map(
        lines.map((line) => [line.component.code, line.component]),
      ),
    };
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
    const today = isoDay(new Date());
    const result = rows.map((row) => ({
      ...row,
      component_count: counts.get(row.id) ?? 0,
      is_current:
        row.status === SalaryStructureStatusEnum.ACTIVE &&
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
      can_approve: canApproveStructure(actor, structure),
      lines: resolved.lines,
      versions,
      employee_count: Number(employees?.count ?? 0),
    };
  }

  /** Salary breakdown of a structure version for a sample basic salary. */
  async preview(
    actor: AuthenticatedUser,
    id: number,
    basic?: string,
    memberships?: string[],
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.structureRepository.findOneBy({
      id,
      companyId,
    });
    if (!structure) throw new NotFoundException('Salary structure not found.');
    const resolved = await this.resolver.load(structure);
    const baseSalary =
      money(basic, 'Basic salary') ?? structure.minimumBasic ?? '0.00';
    const onDate =
      structure.effectiveFrom > isoDay(new Date())
        ? structure.effectiveFrom
        : isoDay(new Date());
    return {
      basic_salary: baseSalary,
      as_of: onDate,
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
          memberships: memberships ?? defaultMemberships(resolved),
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
      if (source.status !== SalaryStructureStatusEnum.ACTIVE)
        throw new BadRequestException(
          'A new version is created from an active structure version.',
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
      const structure = await this.lock(manager, companyId, id);
      if (structure.status !== SalaryStructureStatusEnum.PENDING_APPROVAL)
        throw new BadRequestException(
          'Only a structure pending approval can be approved.',
        );
      assertCompanyApprover(actor);
      if (!canApproveStructure(actor, structure))
        throw new ForbiddenException(
          'You can only approve a salary structure you prepared or submitted.',
        );
      await this.assertAfterActive(manager, structure);
      return this.activate(manager, actor, structure, 'approved');
    });
  }

  async reject(actor: AuthenticatedUser, id: number, reason: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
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

  async retire(actor: AuthenticatedUser, id: number, reason?: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const structure = await this.lock(manager, companyId, id);
      if (structure.status !== SalaryStructureStatusEnum.ACTIVE)
        throw new BadRequestException(
          'Only an active structure can be retired.',
        );
      const today = isoDay(new Date());
      structure.status = SalaryStructureStatusEnum.RETIRED;
      if (!structure.effectiveTo || structure.effectiveTo > today)
        structure.effectiveTo =
          structure.effectiveFrom > today ? structure.effectiveFrom : today;
      const saved = await manager
        .getRepository(SalaryStructure)
        .save(structure);
      await this.audit(manager, actor, saved, 'retired', null, {
        reason: cleanText(reason),
      });
      return saved;
    });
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
      .andWhere('structure.status = :status', {
        status: SalaryStructureStatusEnum.ACTIVE,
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
    const grade = gradeCode
      ? await manager
          .getRepository(SalaryGrade)
          .findOneBy({ companyId, code: gradeCode })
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
    const lines = await this.prepareLines(manager, companyId, dto.lines);
    return {
      values: {
        name: dto.name.trim(),
        salaryGradeId: grade?.id ?? null,
        targetEmployees: cleanText(dto.target_employees),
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
    const byCode = new Map(components.map((item) => [item.code, item]));
    const problems: string[] = [];
    const lines = input.map((line, index) => {
      const code = codes[index];
      const component = byCode.get(code);
      if (!component) {
        problems.push(`Component ${code} does not exist.`);
        return null;
      }
      if (component.status !== PayrollRecordStatusEnum.ACTIVE)
        problems.push(`Component ${code} is inactive.`);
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
        applicability:
          line.applicability ?? StructureLineApplicabilityEnum.ALWAYS,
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
    const basicLines = resolved.lines.filter(
      (line) =>
        line.calculationMethod ===
        SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC,
    );
    if (basicLines.length !== 1)
      problems.push(
        'A structure needs exactly one employee-specific earning (Basic Salary).',
      );
    for (const line of resolved.lines) {
      const component = line.component;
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
        status: SalaryStructureStatusEnum.ACTIVE,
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

function canApproveStructure(
  actor: AuthenticatedUser,
  structure: SalaryStructure,
) {
  const membershipId = actor.companyMembershipId;
  return (
    !!membershipId &&
    (hasPermission(actor.permissions, 'payroll:structure-approve') ||
      (hasPermission(actor.permissions, 'payroll:config') &&
        (membershipId === structure.createdByCompanyUserId ||
          membershipId === structure.submittedByCompanyUserId)))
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
