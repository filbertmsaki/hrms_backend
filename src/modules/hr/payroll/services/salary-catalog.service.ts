import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import { Position } from '../../positions/entities/position.entity';
import {
  MapPositionSalaryGradeDto,
  SaveSalaryComponentDto,
  SaveSalaryGradeDto,
} from '../dto/payroll-setup.dto';
import { SalaryComponent } from '../entities/salary-component.entity';
import { SalaryGrade } from '../entities/salary-grade.entity';
import {
  SalaryStructure,
  SalaryStructureLine,
} from '../entities/salary-structure.entities';
import { StatutoryScheme } from '../entities/statutory.entities';
import {
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryStructureStatusEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import {
  assertExpectedVersion,
  cleanText,
  compareMoney,
  money,
  normalizeCode,
  percent,
} from './payroll-setup.helpers';

const LIVE_STRUCTURE_STATUSES = [
  SalaryStructureStatusEnum.DRAFT,
  SalaryStructureStatusEnum.PENDING_APPROVAL,
  SalaryStructureStatusEnum.ACTIVE,
];

type ComponentRuleInput = Pick<
  SaveSalaryComponentDto,
  | 'category'
  | 'calculation_method'
  | 'calculation_base'
  | 'default_amount'
  | 'default_percentage'
  | 'calculation_config'
  | 'statutory_scheme_code'
  | 'include_in_gross'
  | 'include_in_paye'
  | 'include_in_pension'
  | 'include_in_sdl'
  | 'include_in_wcf'
  | 'allow_employee_override'
  | 'statutory_treatment_note'
>;

/**
 * Rules that keep components consistent and statutory treatment lawful:
 * Cash earnings enter gross pay. Earnings use the statutory inclusion flags.
 */
export function salaryComponentProblems(input: ComponentRuleInput) {
  const problems: string[] = [];
  const earning = input.category === SalaryComponentCategoryEnum.EARNING;
  const statutoryFlags = [
    input.include_in_paye,
    input.include_in_pension,
    input.include_in_sdl,
    input.include_in_wcf,
  ];
  const method = input.calculation_method;
  if (earning) {
    if (
      statutoryFlags.some((flag) => !flag) &&
      !input.statutory_treatment_note?.trim()
    )
      problems.push(
        'Record the legal basis (statutory treatment note) for excluding this earning from PAYE, pension, SDL or WCF.',
      );
  } else if (input.include_in_gross || statutoryFlags.some(Boolean)) {
    problems.push(
      'Deductions and employer contributions are not part of gross salary or statutory bases.',
    );
  }
  if (method === SalaryComponentCalculationEnum.STATUTORY) {
    if (earning)
      problems.push(
        'Statutory components are deductions or employer contributions.',
      );
    if (!input.statutory_scheme_code?.trim())
      problems.push('Choose the statutory scheme this component carries.');
    if (input.allow_employee_override)
      problems.push('Statutory amounts cannot be overridden per employee.');
  } else if (input.statutory_scheme_code?.trim()) {
    problems.push('Only statutory components link to a statutory scheme.');
  }
  if (method === SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC && !earning)
    problems.push(
      'Employee-specific amounts are for earnings such as Basic Salary.',
    );
  if (
    (method === SalaryComponentCalculationEnum.PERCENTAGE ||
      method === SalaryComponentCalculationEnum.HOURLY_FORMULA) &&
    !input.calculation_base
  )
    problems.push(
      'Choose what the component is calculated from (basic or gross).',
    );
  if (
    method === SalaryComponentCalculationEnum.HOURLY_FORMULA &&
    !input.calculation_config?.hourly_multiplier
  )
    problems.push('Enter the hourly multiplier (e.g. 1.5).');
  if (
    input.default_percentage &&
    method !== SalaryComponentCalculationEnum.PERCENTAGE
  )
    problems.push(
      'A default percentage applies only to percentage components.',
    );
  if (
    input.default_amount &&
    method !== SalaryComponentCalculationEnum.FIXED_AMOUNT
  )
    problems.push('A default amount applies only to fixed-amount components.');
  return problems;
}

@Injectable()
export class SalaryCatalogService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(SalaryComponent)
    private readonly componentRepository: Repository<SalaryComponent>,
    @InjectRepository(SalaryGrade)
    private readonly gradeRepository: Repository<SalaryGrade>,
  ) {}

  /* ---------- Step 4: Salary components ---------- */

  listComponents(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.componentRepository.find({
      where: { companyId },
      order: { category: 'ASC', displayOrder: 'ASC', code: 'ASC' },
    });
  }

  async createComponent(actor: AuthenticatedUser, dto: SaveSalaryComponentDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(SalaryComponent);
      if (await repository.existsBy({ companyId, code: dto.code }))
        throw new ConflictException(
          `A salary component with code ${dto.code} already exists.`,
        );
      const values = await this.componentValues(manager, companyId, dto);
      const component = await repository.save(
        repository.create({
          ...values,
          companyId,
          code: dto.code,
          isSystem: false,
          status: PayrollRecordStatusEnum.ACTIVE,
          createdByCompanyUserId: actor.companyMembershipId ?? null,
          updatedByCompanyUserId: actor.companyMembershipId ?? null,
        }),
      );
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.component.created',
          entityType: 'SALARY_COMPONENT',
          entityId: component.id,
          afterValues: { ...component },
        },
        manager,
      );
      return component;
    });
  }

  async updateComponent(
    actor: AuthenticatedUser,
    id: number,
    dto: SaveSalaryComponentDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(SalaryComponent);
      const component = await repository.findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!component)
        throw new NotFoundException('Salary component not found.');
      assertExpectedVersion(component, dto.expected_version, 'The component');
      if (dto.code !== component.code)
        throw new BadRequestException(
          'A component code cannot change; it is referenced by salary structures and employee records.',
        );
      if (component.isSystem) {
        const locked: [string, unknown, unknown][] = [
          ['category', dto.category, component.category],
          [
            'calculation method',
            dto.calculation_method,
            component.calculationMethod,
          ],
          [
            'statutory scheme',
            normalizeCode(dto.statutory_scheme_code),
            component.statutorySchemeCode,
          ],
          ['gross inclusion', dto.include_in_gross, component.includeInGross],
          ['PAYE inclusion', dto.include_in_paye, component.includeInPaye],
          [
            'pension inclusion',
            dto.include_in_pension,
            component.includeInPension,
          ],
          ['SDL inclusion', dto.include_in_sdl, component.includeInSdl],
          ['WCF inclusion', dto.include_in_wcf, component.includeInWcf],
        ];
        const changed = locked.filter(([, next, current]) => next !== current);
        if (changed.length)
          throw new BadRequestException(
            `System component ${component.code}: ${changed.map(([label]) => label).join(', ')} cannot change.`,
          );
      }
      const before = { ...component };
      const values = await this.componentValues(manager, companyId, {
        ...dto,
        report_group:
          dto.report_group === undefined && dto.category === component.category
            ? component.reportGroup
            : dto.report_group,
      });
      Object.assign(component, values, {
        updatedByCompanyUserId: actor.companyMembershipId ?? null,
      });
      const saved = await repository.save(component);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.component.updated',
          entityType: 'SALARY_COMPONENT',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
        },
        manager,
      );
      return saved;
    });
  }

  async setComponentStatus(
    actor: AuthenticatedUser,
    id: number,
    status: PayrollRecordStatusEnum,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const component = await this.componentRepository.findOneBy({
      id,
      companyId,
    });
    if (!component) throw new NotFoundException('Salary component not found.');
    if (status === PayrollRecordStatusEnum.INACTIVE) {
      const users = await this.structuresUsing(companyId, {
        componentId: component.id,
      });
      if (users.length)
        throw new BadRequestException(
          `${component.code} is used by salary structures ${users.join(', ')}. Remove it from them first.`,
        );
    }
    component.status = status;
    component.updatedByCompanyUserId = actor.companyMembershipId ?? null;
    const saved = await this.componentRepository.save(component);
    await this.auditService.log({
      actor,
      companyId,
      action:
        status === PayrollRecordStatusEnum.ACTIVE
          ? 'payroll.component.activated'
          : 'payroll.component.deactivated',
      entityType: 'SALARY_COMPONENT',
      entityId: saved.id,
    });
    return saved;
  }

  private async componentValues(
    manager: EntityManager,
    companyId: number,
    dto: SaveSalaryComponentDto,
  ) {
    const problems = salaryComponentProblems(dto);
    if (problems.length) throw new BadRequestException(problems.join(' '));
    const statutorySchemeCode = normalizeCode(dto.statutory_scheme_code);
    if (
      statutorySchemeCode &&
      !(await manager
        .getRepository(StatutoryScheme)
        .existsBy({ companyId, code: statutorySchemeCode }))
    )
      throw new BadRequestException(
        `Statutory scheme ${statutorySchemeCode} does not exist.`,
      );
    const config = dto.calculation_config
      ? Object.fromEntries(
          Object.entries(dto.calculation_config).filter(
            ([, value]) =>
              value !== null && value !== undefined && value !== '',
          ),
        )
      : null;
    const reportGroup = dto.report_group ?? null;
    if (dto.code === 'BASIC' && !dto.include_in_gross)
      throw new BadRequestException(
        'Basic salary must be included in gross pay.',
      );
    if (
      reportGroup &&
      (['ARREARS', 'ACTING'].includes(reportGroup)
        ? dto.category !== SalaryComponentCategoryEnum.EARNING ||
          !dto.include_in_gross
        : dto.category !== SalaryComponentCategoryEnum.DEDUCTION)
    ) {
      throw new BadRequestException(
        'Arrears and acting allowance require cash earnings. Loan and advance groups require deductions.',
      );
    }
    return {
      name: dto.name.trim(),
      category: dto.category,
      reportGroup,
      calculationMethod: dto.calculation_method,
      calculationBase: dto.calculation_base ?? null,
      defaultAmount: money(dto.default_amount, 'Default amount'),
      defaultPercentage: percent(
        dto.default_percentage,
        'Default percentage',
        1000,
      ),
      calculationConfig: config && Object.keys(config).length ? config : null,
      frequency: dto.frequency,
      statutorySchemeCode,
      includeInGross: dto.include_in_gross,
      includeInPaye: dto.include_in_paye,
      includeInPension: dto.include_in_pension,
      includeInSdl: dto.include_in_sdl,
      includeInWcf: dto.include_in_wcf,
      allowEmployeeOverride: dto.allow_employee_override,
      prorate: dto.prorate,
      showOnPayslip: dto.show_on_payslip,
      statutoryTreatmentNote: cleanText(dto.statutory_treatment_note),
      displayOrder: dto.display_order ?? 100,
      description: cleanText(dto.description),
    };
  }

  /* ---------- Step 5: Salary grades ---------- */

  listGrades(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.gradeRepository.find({
      where: { companyId },
      order: { sortOrder: 'ASC', code: 'ASC' },
    });
  }

  async listPositionGrades(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const positions = await this.dataSource.getRepository(Position).find({
      where: { company_id: companyId, is_active: true },
      order: { name: 'ASC', id: 'ASC' },
    });
    return positions.map(positionGrade);
  }

  async mapPositionGrade(
    actor: AuthenticatedUser,
    id: number,
    dto: MapPositionSalaryGradeDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const positions = manager.getRepository(Position);
      const position = await positions.findOne({
        where: { id, company_id: companyId, is_active: true },
        lock: { mode: 'pessimistic_write' },
      });
      if (!position) throw new NotFoundException('Active position not found.');
      if (position.updated_at.toISOString() !== dto.expected_updated_at)
        throw new ConflictException(
          'The position changed. Reload before assigning its salary grade.',
        );
      if (dto.salary_grade_id !== null) {
        const grade = await manager.getRepository(SalaryGrade).findOne({
          where: {
            id: dto.salary_grade_id,
            companyId,
            status: PayrollRecordStatusEnum.ACTIVE,
          },
          lock: { mode: 'pessimistic_read' },
        });
        if (!grade)
          throw new BadRequestException(
            'Select an active salary grade from this company.',
          );
      }
      const before = positionGrade(position);
      position.payroll_salary_grade_id = dto.salary_grade_id;
      const saved = positionGrade(await positions.save(position));
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.grade.position_mapped',
          entityType: 'JOB_POSITION',
          entityId: id,
          beforeValues: before,
          afterValues: saved,
        },
        manager,
      );
      return saved;
    });
  }

  async createGrade(actor: AuthenticatedUser, dto: SaveSalaryGradeDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const values = gradeValues(dto);
    if (await this.gradeRepository.existsBy({ companyId, code: dto.code }))
      throw new ConflictException(
        `A salary grade with code ${dto.code} already exists.`,
      );
    const grade = await this.gradeRepository.save(
      this.gradeRepository.create({
        ...values,
        companyId,
        code: dto.code,
        status: PayrollRecordStatusEnum.ACTIVE,
        createdByCompanyUserId: actor.companyMembershipId ?? null,
        updatedByCompanyUserId: actor.companyMembershipId ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.grade.created',
      entityType: 'SALARY_GRADE',
      entityId: grade.id,
      afterValues: { ...grade },
    });
    return grade;
  }

  async updateGrade(
    actor: AuthenticatedUser,
    id: number,
    dto: SaveSalaryGradeDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const values = gradeValues(dto);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(SalaryGrade);
      const grade = await repository.findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!grade) throw new NotFoundException('Salary grade not found.');
      assertExpectedVersion(grade, dto.expected_version, 'The grade');
      if (dto.code !== grade.code)
        throw new BadRequestException('A grade code cannot change.');
      // Structures on this grade must still fit inside the new band.
      const structures = await manager.getRepository(SalaryStructure).find({
        where: {
          companyId,
          salaryGradeId: grade.id,
          status: In(LIVE_STRUCTURE_STATUSES),
        },
      });
      const outside = structures.filter(
        (structure) =>
          (structure.minimumBasic &&
            compareMoney(structure.minimumBasic, values.minimumAmount) < 0) ||
          (structure.maximumBasic &&
            compareMoney(structure.maximumBasic, values.maximumAmount) > 0),
      );
      if (outside.length)
        throw new BadRequestException(
          `Salary structures ${outside.map((item) => `${item.code} v${item.versionNumber}`).join(', ')} fall outside the new band.`,
        );
      const before = { ...grade };
      Object.assign(grade, values, {
        updatedByCompanyUserId: actor.companyMembershipId ?? null,
      });
      const saved = await repository.save(grade);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.grade.updated',
          entityType: 'SALARY_GRADE',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
        },
        manager,
      );
      return saved;
    });
  }

  async setGradeStatus(
    actor: AuthenticatedUser,
    id: number,
    status: PayrollRecordStatusEnum,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const grade = await this.gradeRepository.findOneBy({ id, companyId });
    if (!grade) throw new NotFoundException('Salary grade not found.');
    if (status === PayrollRecordStatusEnum.INACTIVE) {
      if (
        await this.dataSource.getRepository(Position).existsBy({
          company_id: companyId,
          payroll_salary_grade_id: grade.id,
          is_active: true,
        })
      )
        throw new BadRequestException(
          `${grade.code} is assigned to active job positions. Reassign those positions first.`,
        );
      const users = await this.structuresUsing(companyId, {
        gradeId: grade.id,
      });
      if (users.length)
        throw new BadRequestException(
          `${grade.code} is used by salary structures ${users.join(', ')}.`,
        );
    }
    grade.status = status;
    grade.updatedByCompanyUserId = actor.companyMembershipId ?? null;
    const saved = await this.gradeRepository.save(grade);
    await this.auditService.log({
      actor,
      companyId,
      action:
        status === PayrollRecordStatusEnum.ACTIVE
          ? 'payroll.grade.activated'
          : 'payroll.grade.deactivated',
      entityType: 'SALARY_GRADE',
      entityId: saved.id,
    });
    return saved;
  }

  /** Codes of draft/pending/active structure versions using a component or grade. */
  private async structuresUsing(
    companyId: number,
    filter: { componentId?: number; gradeId?: number },
  ) {
    const query = this.dataSource
      .getRepository(SalaryStructure)
      .createQueryBuilder('structure')
      .where('structure.companyId = :companyId', { companyId })
      .andWhere('structure.status IN (:...statuses)', {
        statuses: LIVE_STRUCTURE_STATUSES,
      });
    if (filter.gradeId)
      query.andWhere('structure.salaryGradeId = :gradeId', {
        gradeId: filter.gradeId,
      });
    if (filter.componentId)
      query.andWhere(
        (sub) =>
          `EXISTS ${sub
            .subQuery()
            .select('1')
            .from(SalaryStructureLine, 'line')
            .where('line.structureId = structure.id')
            .andWhere('line.componentId = :componentId')
            .getQuery()}`,
        { componentId: filter.componentId },
      );
    const rows = await query.getMany();
    return [...new Set(rows.map((row) => `${row.code} v${row.versionNumber}`))];
  }
}

function positionGrade(position: Position) {
  return {
    id: position.id,
    code: position.code,
    name: position.name,
    salaryGradeId: position.payroll_salary_grade_id,
    updatedAt: position.updated_at.toISOString(),
  };
}

function gradeValues(dto: SaveSalaryGradeDto) {
  const minimumAmount = money(dto.minimum_amount, 'Minimum')!;
  const midpointAmount = money(dto.midpoint_amount, 'Midpoint')!;
  const maximumAmount = money(dto.maximum_amount, 'Maximum')!;
  if (
    compareMoney(minimumAmount, midpointAmount) > 0 ||
    compareMoney(midpointAmount, maximumAmount) > 0
  )
    throw new BadRequestException(
      'The band must satisfy minimum ≤ midpoint ≤ maximum.',
    );
  return {
    name: dto.name.trim(),
    currency: (dto.currency ?? 'TZS').toUpperCase(),
    minimumAmount,
    midpointAmount,
    maximumAmount,
    sortOrder: dto.sort_order ?? 100,
    description: cleanText(dto.description),
  };
}
