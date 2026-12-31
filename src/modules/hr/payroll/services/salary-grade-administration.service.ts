import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeMovementStatusEnum } from '../../employee-movements/enums/employee-movement-status.enum';
import { EmployeeGrade } from '../../grades/entities/employee-grade.entity';
import { Position } from '../../positions/entities/position.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import {
  MapEmploymentSalaryGradeDto,
  MapPositionSalaryGradeDto,
  ReviewGradeChangeDto,
  SaveSalaryGradeDto,
} from '../dto/payroll-setup.dto';
import { SalaryGrade } from '../entities/salary-grade.entity';
import { SalaryStructure } from '../entities/salary-structure.entities';
import {
  PayrollRecordStatusEnum,
  SalaryStructureStatusEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import {
  assertPayrollSetupReviewPermission,
  payrollSetupSelfApprovalAllowed,
} from './payroll-self-approval';
import {
  GradeBand,
  GradeCatalog,
  GradeMapping,
  GradeRevision,
  INITIAL_GRADE_DATE,
  PlannedGradeAssignment,
  gradeBand,
  gradeMappingColumns,
  gradeMappingOn,
  gradeOn,
  gradeRevisionColumns,
  gradeSalaryProblem,
  loadEmployeeGradeContext,
  loadGradeCatalog,
} from './payroll-grade-timeline';
import {
  assertExpectedVersion,
  cleanText,
  compareMoney,
  money,
  payrollBusinessDate,
} from './payroll-setup.helpers';

type GradeChange = Pick<GradeRevision, 'gradeId' | 'effectiveFrom' | 'band'>;
type MappingChange = Pick<
  GradeMapping,
  'targetType' | 'targetId' | 'gradeId' | 'effectiveFrom'
>;
type ImpactedEmployee = {
  employeeId: number;
  employeeNumber: string;
  date: string;
  problem: string | null;
  issues: { date: string; problem: string }[];
};

function newBand(dto: SaveSalaryGradeDto, current?: GradeBand): GradeBand {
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
  const steps =
    dto.steps?.map((amount, index) => money(amount, `Step ${index + 1}`)!) ??
    current?.steps ??
    [];
  for (const [index, amount] of steps.entries()) {
    if (
      !amount ||
      compareMoney(amount, '0') <= 0 ||
      compareMoney(amount, minimumAmount) < 0 ||
      compareMoney(amount, maximumAmount) > 0 ||
      (index > 0 && compareMoney(amount, steps[index - 1]) <= 0)
    )
      throw new BadRequestException(
        'Step salaries must be positive, strictly increasing and within the grade band.',
      );
  }
  const progressionMonths =
    dto.progression_months !== undefined
      ? dto.progression_months
      : (current?.progressionMonths ?? null);
  if (progressionMonths && steps.length < 2)
    throw new BadRequestException('Progression requires at least two steps.');
  return {
    minimumAmount,
    midpointAmount,
    maximumAmount,
    steps,
    progressionMonths,
    name: dto.name.trim(),
    currency: (dto.currency ?? current?.currency ?? 'TZS').toUpperCase(),
    sortOrder: dto.sort_order ?? current?.sortOrder ?? 100,
    status: current?.status ?? PayrollRecordStatusEnum.ACTIVE,
    description: cleanText(dto.description),
  };
}

@Injectable()
export class SalaryGradeAdministrationService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
  ) {}

  async listGrades(actor: AuthenticatedUser, date = payrollBusinessDate()) {
    const catalog = await loadGradeCatalog(
      this.db.manager,
      this.access.ensureActorCompanyId(actor),
    );
    return catalog.grades
      .map(
        (grade) =>
          gradeOn(catalog, grade.id, date) ?? {
            ...grade,
            status: PayrollRecordStatusEnum.INACTIVE,
          },
      )
      .sort(
        (a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code),
      );
  }

  async history(actor: AuthenticatedUser, id: number) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const grade = await this.db
      .getRepository(SalaryGrade)
      .findOneBy({ id, companyId });
    if (!grade) throw new NotFoundException('Salary grade not found.');
    const versions = await this.gradeHistory(this.db.manager, grade);
    return versions.length
      ? versions
      : [
          {
            id: null,
            gradeId: id,
            versionNumber: 1,
            effectiveFrom: INITIAL_GRADE_DATE,
            state: 'APPROVED',
            band: gradeBand(grade),
            reason: null,
            reviewerNote: null,
            preparedBy: null,
          },
        ];
  }

  async listTargets(
    actor: AuthenticatedUser,
    targetType: GradeMapping['targetType'],
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const targetsQuery: Promise<(Position | EmployeeGrade)[]> =
      targetType === 'POSITION'
        ? this.db.getRepository(Position).find({
            where: { company_id: companyId, is_active: true },
            order: { name: 'ASC', id: 'ASC' },
          })
        : this.db.getRepository(EmployeeGrade).find({
            where: { company_id: companyId, status: 'active' },
            order: { name: 'ASC', id: 'ASC' },
          });
    const [catalog, targets, history] = await Promise.all([
      loadGradeCatalog(this.db.manager, companyId),
      targetsQuery,
      this.db.query<GradeMapping[]>(
        `SELECT ${gradeMappingColumns} FROM payroll_grade_mappings
        WHERE company_id = $1 AND target_type = $2 ORDER BY effective_from DESC, id DESC`,
        [companyId, targetType],
      ),
    ]);
    return targets.map((item) => {
      const effective = gradeMappingOn(
        catalog,
        targetType,
        item.id,
        payrollBusinessDate(),
      );
      return {
        id: item.id,
        code: item.code,
        name: item.name,
        updatedAt: item.updated_at,
        salaryGradeId: effective
          ? effective.gradeId
          : 'payroll_salary_grade_id' in item
            ? item.payroll_salary_grade_id
            : null,
        pending:
          history.find(
            (mapping) =>
              mapping.targetId === item.id && mapping.state === 'PENDING',
          ) ?? null,
        history: history.filter((mapping) => mapping.targetId === item.id),
      };
    });
  }

  async createGrade(actor: AuthenticatedUser, dto: SaveSalaryGradeDto) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const band = newBand(dto);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(SalaryGrade);
      if (await repository.existsBy({ companyId, code: dto.code }))
        throw new ConflictException(
          `A salary grade with code ${dto.code} already exists.`,
        );
      const { steps, progressionMonths, ...values } = band;
      const member = actor.companyMembershipId ?? null;
      const grade = await repository.save(
        repository.create({
          ...values,
          companyId,
          code: dto.code,
          createdByCompanyUserId: member,
          updatedByCompanyUserId: member,
        }),
      );
      const date = dto.effective_from ?? INITIAL_GRADE_DATE;
      if (dto.effective_from) this.assertEffectiveDate(dto.effective_from);
      await this.insertGradeRevision(
        manager,
        grade,
        date,
        1,
        'APPROVED',
        band,
        member,
        cleanText(dto.reason),
      );
      await this.log(
        actor,
        manager,
        companyId,
        'grade.created',
        'SALARY_GRADE',
        grade.id,
        { band, effective_from: date },
      );
      return {
        ...grade,
        steps,
        progressionMonths,
        effectiveFrom: date,
        versionNumber: 1,
      };
    });
  }

  async updateGrade(
    actor: AuthenticatedUser,
    id: number,
    dto: SaveSalaryGradeDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const date = dto.effective_from ?? payrollBusinessDate();
    this.assertEffectiveDate(date);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const grade = await this.lockGrade(manager, companyId, id);
      assertExpectedVersion(grade, dto.expected_version, 'The grade');
      if (dto.code !== grade.code)
        throw new BadRequestException('A grade code cannot change.');
      const history = await this.ensureBaseline(manager, grade);
      this.assertAvailableDate(history, date);
      const approved = history.find(
        (version) =>
          version.state === 'APPROVED' && version.effectiveFrom <= date,
      );
      const band = newBand(dto, approved?.band ?? gradeBand(grade));
      await this.assertLinkedStructures(manager, companyId, id, band, date);
      const revision = await this.insertGradeRevision(
        manager,
        grade,
        date,
        history[0].versionNumber + 1,
        'PENDING',
        band,
        actor.companyMembershipId ?? null,
        cleanText(dto.reason),
      );
      await this.log(
        actor,
        manager,
        companyId,
        'grade.submitted',
        'SALARY_GRADE',
        id,
        { revision_id: revision.id, band },
      );
      return revision;
    });
  }

  async mapTarget(
    actor: AuthenticatedUser,
    targetType: GradeMapping['targetType'],
    id: number,
    dto: MapPositionSalaryGradeDto | MapEmploymentSalaryGradeDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const date = dto.effective_from ?? payrollBusinessDate();
    this.assertEffectiveDate(date);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const target = await this.target(manager, companyId, targetType, id);
      if (
        'expected_updated_at' in dto &&
        target.updated_at.toISOString() !== dto.expected_updated_at
      )
        throw new ConflictException(
          'The position changed. Reload before assigning its salary grade.',
        );
      const catalog = await loadGradeCatalog(manager, companyId);
      if (
        dto.salary_grade_id !== null &&
        gradeOn(catalog, dto.salary_grade_id, date)?.status !==
          PayrollRecordStatusEnum.ACTIVE
      )
        throw new BadRequestException(
          'Choose an active salary grade effective on the mapping date.',
        );
      const history = await manager.query<GradeMapping[]>(
        `SELECT ${gradeMappingColumns} FROM payroll_grade_mappings
        WHERE company_id = $1 AND target_type = $2 AND target_id = $3 ORDER BY effective_from DESC, id DESC`,
        [companyId, targetType, id],
      );
      this.assertAvailableDate(history, date);
      const change = {
        targetType,
        targetId: id,
        gradeId: dto.salary_grade_id,
        effectiveFrom: date,
      };
      const legacyGrade =
        'payroll_salary_grade_id' in target
          ? target.payroll_salary_grade_id
          : null;
      // Initial mappings of unused job positions remain compatible with existing setup clients.
      const initial =
        !dto.effective_from &&
        targetType === 'POSITION' &&
        !history.length &&
        !legacyGrade &&
        !(await this.impact(manager, companyId, change)).length;
      if (legacyGrade && !history.length)
        await manager.query(
          `INSERT INTO payroll_grade_mappings (company_id, target_type, target_id, grade_id, effective_from, state)
          VALUES ($1, $2, $3, $4, $5, 'APPROVED')`,
          [companyId, targetType, id, legacyGrade, INITIAL_GRADE_DATE],
        );
      const [mapping] = await manager.query<GradeMapping[]>(
        `
        INSERT INTO payroll_grade_mappings (company_id, target_type, target_id, grade_id, effective_from, state, reason, prepared_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${gradeMappingColumns}`,
        [
          companyId,
          targetType,
          id,
          dto.salary_grade_id,
          initial ? INITIAL_GRADE_DATE : date,
          initial ? 'APPROVED' : 'PENDING',
          cleanText(dto.reason),
          actor.companyMembershipId ?? null,
        ],
      );
      if (initial && 'payroll_salary_grade_id' in target) {
        target.payroll_salary_grade_id = dto.salary_grade_id;
        await manager.getRepository(Position).save(target);
      }
      await this.log(
        actor,
        manager,
        companyId,
        initial ? 'grade.position_mapped' : 'grade.mapping_submitted',
        targetType,
        id,
        { mapping },
      );
      return {
        ...mapping,
        ...(initial && { salaryGradeId: dto.salary_grade_id }),
      };
    });
  }

  async previewGrade(
    actor: AuthenticatedUser,
    id: number,
    dto: SaveSalaryGradeDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const date = dto.effective_from ?? payrollBusinessDate();
    this.assertEffectiveDate(date);
    const catalog = await loadGradeCatalog(this.db.manager, companyId);
    const grade = gradeOn(catalog, id, date);
    if (!grade)
      throw new NotFoundException(
        'Salary grade not found for the selected date.',
      );
    const band = newBand(dto, grade);
    const structures = await this.linkedConflicts(
      this.db.manager,
      companyId,
      id,
      band,
      date,
    );
    return this.impactResult(
      actor,
      { gradeId: id, effectiveFrom: date, band },
      structures,
    );
  }

  async previewMapping(
    actor: AuthenticatedUser,
    targetType: GradeMapping['targetType'],
    id: number,
    dto: MapEmploymentSalaryGradeDto,
  ) {
    this.assertEffectiveDate(dto.effective_from);
    const companyId = this.access.ensureActorCompanyId(actor);
    await this.target(this.db.manager, companyId, targetType, id);
    return this.impactResult(
      actor,
      {
        targetType,
        targetId: id,
        gradeId: dto.salary_grade_id,
        effectiveFrom: dto.effective_from,
      },
      [],
    );
  }

  async reviewGrade(
    actor: AuthenticatedUser,
    revisionId: number,
    dto: ReviewGradeChangeDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    assertPayrollSetupReviewPermission(actor, 'payroll:structure-approve');
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [revision] = await manager.query<GradeRevision[]>(
        `SELECT ${gradeRevisionColumns} FROM payroll_grade_revisions
        WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, revisionId],
      );
      this.assertReview(
        actor,
        revision,
        dto,
        await payrollSetupSelfApprovalAllowed(manager, companyId, actor),
      );
      if (dto.approve) {
        this.assertEffectiveDate(revision.effectiveFrom);
        await this.assertLinkedStructures(
          manager,
          companyId,
          revision.gradeId,
          revision.band,
          revision.effectiveFrom,
        );
        await this.assertAcknowledgedImpact(manager, companyId, revision, dto);
      }
      const [saved] = await manager.query<GradeRevision[]>(
        `
        UPDATE payroll_grade_revisions SET state = $2, reviewed_by = $3, reviewed_at = now(), reviewer_note = $4
        WHERE id = $1 RETURNING ${gradeRevisionColumns}`,
        [
          revision.id,
          dto.approve ? 'APPROVED' : 'REJECTED',
          actor.companyMembershipId,
          cleanText(dto.reason),
        ],
      );
      // Keep the optimistic-lock token current. Consumers resolve the dated band.
      await manager
        .getRepository(SalaryGrade)
        .increment({ id: revision.gradeId, companyId }, 'version', 1);
      await this.log(
        actor,
        manager,
        companyId,
        dto.approve ? 'grade.approved' : 'grade.rejected',
        'SALARY_GRADE',
        revision.gradeId,
        { revision: saved, acknowledged_impact: !!dto.acknowledge_impact },
      );
      return saved;
    });
  }

  async reviewMapping(
    actor: AuthenticatedUser,
    mappingId: number,
    dto: ReviewGradeChangeDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    assertPayrollSetupReviewPermission(actor, 'payroll:structure-approve');
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const [mapping] = await manager.query<GradeMapping[]>(
        `SELECT ${gradeMappingColumns} FROM payroll_grade_mappings
        WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, mappingId],
      );
      this.assertReview(
        actor,
        mapping,
        dto,
        await payrollSetupSelfApprovalAllowed(manager, companyId, actor),
      );
      if (dto.approve) {
        this.assertEffectiveDate(mapping.effectiveFrom);
        await this.target(
          manager,
          companyId,
          mapping.targetType,
          mapping.targetId,
        );
        const catalog = await loadGradeCatalog(manager, companyId);
        if (
          mapping.gradeId !== null &&
          gradeOn(catalog, mapping.gradeId, mapping.effectiveFrom)?.status !==
            PayrollRecordStatusEnum.ACTIVE
        )
          throw new BadRequestException(
            'The selected salary grade is no longer active on the mapping date.',
          );
        await this.assertAcknowledgedImpact(manager, companyId, mapping, dto);
      }
      const [saved] = await manager.query<GradeMapping[]>(
        `
        UPDATE payroll_grade_mappings SET state = $2, reviewed_by = $3, reviewed_at = now(), reviewer_note = $4
        WHERE id = $1 RETURNING ${gradeMappingColumns}`,
        [
          mapping.id,
          dto.approve ? 'APPROVED' : 'REJECTED',
          actor.companyMembershipId,
          cleanText(dto.reason),
        ],
      );
      await this.log(
        actor,
        manager,
        companyId,
        dto.approve ? 'grade.mapping_approved' : 'grade.mapping_rejected',
        mapping.targetType,
        mapping.targetId,
        { mapping: saved, acknowledged_impact: !!dto.acknowledge_impact },
      );
      return saved;
    });
  }

  async setGradeStatus(
    actor: AuthenticatedUser,
    id: number,
    status: PayrollRecordStatusEnum,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const grade = await this.lockGrade(manager, companyId, id);
      const history = await this.ensureBaseline(manager, grade);
      if (history.some((version) => version.state === 'PENDING'))
        throw new ConflictException(
          'Decide the pending grade version before changing its status.',
        );
      const latest = history.find((version) => version.state === 'APPROVED')!;
      if (latest.band.status === status) return grade;
      const date = [
        payrollBusinessDate(),
        addDaysToDateOnly(latest.effectiveFrom, 1),
      ].sort()[1];
      if (status === PayrollRecordStatusEnum.INACTIVE) {
        const catalog = await loadGradeCatalog(manager, companyId);
        const targets = catalog.mappings.filter(
          (mapping) =>
            mapping.gradeId === id &&
            (mapping.effectiveFrom >= date ||
              gradeMappingOn(
                catalog,
                mapping.targetType,
                mapping.targetId,
                date,
              )?.gradeId === id),
        );
        const legacy = await manager.getRepository(Position).findBy({
          company_id: companyId,
          payroll_salary_grade_id: id,
          is_active: true,
        });
        const positions = targets
          .filter(({ targetType }) => targetType === 'POSITION')
          .map(({ targetId }) => targetId);
        const employmentGrades = targets
          .filter(({ targetType }) => targetType === 'EMPLOYMENT_GRADE')
          .map(({ targetId }) => targetId);
        const [positionInUse, employmentGradeInUse] = await Promise.all([
          positions.length > 0 &&
            manager.getRepository(Position).existsBy({
              company_id: companyId,
              is_active: true,
              id: In(positions),
            }),
          employmentGrades.length > 0 &&
            manager.getRepository(EmployeeGrade).existsBy({
              company_id: companyId,
              status: 'active',
              id: In(employmentGrades),
            }),
        ]);
        if (
          positionInUse ||
          employmentGradeInUse ||
          legacy.some(
            (position) =>
              !gradeMappingOn(catalog, 'POSITION', position.id, date),
          )
        )
          throw new ConflictException(
            'Reassign positions and employment grades before retiring this salary grade.',
          );
        const linked = await this.linkedConflicts(
          manager,
          companyId,
          id,
          { ...latest.band, status },
          date,
        );
        if (linked.length)
          throw new ConflictException(
            `Reassign salary structures ${linked.join(', ')} first.`,
          );
        if (
          (
            await this.impact(manager, companyId, {
              gradeId: id,
              effectiveFrom: date,
              band: { ...latest.band, status },
            })
          ).length
        )
          throw new ConflictException(
            'Reassign the employees affected by this salary grade before retiring it.',
          );
      }
      await this.insertGradeRevision(
        manager,
        grade,
        date,
        history[0].versionNumber + 1,
        'APPROVED',
        { ...latest.band, status },
        actor.companyMembershipId ?? null,
        null,
      );
      await manager
        .getRepository(SalaryGrade)
        .increment({ id, companyId }, 'version', 1);
      await this.log(
        actor,
        manager,
        companyId,
        status === PayrollRecordStatusEnum.ACTIVE
          ? 'grade.activated'
          : 'grade.deactivated',
        'SALARY_GRADE',
        id,
        { effective_from: date },
      );
      return { ...grade, status, effectiveFrom: date };
    });
  }

  private async impactResult(
    actor: AuthenticatedUser,
    change: GradeChange | MappingChange,
    structures: string[],
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const affected = await this.impact(this.db.manager, companyId, change);
    const scoped = await this.access.getAccessibleEmployeeIds(actor);
    return {
      affectedCount: affected.length,
      structures,
      employees:
        scoped === null
          ? affected
          : affected.filter(({ employeeId }) => scoped.includes(employeeId)),
      requiresReview: affected.some(({ problem }) => Boolean(problem)),
    };
  }

  private async assertAcknowledgedImpact(
    manager: EntityManager,
    companyId: number,
    change: GradeChange | MappingChange,
    dto: ReviewGradeChangeDto,
  ) {
    const affected = await this.impact(manager, companyId, change);
    if (affected.some(({ problem }) => problem) && !dto.acknowledge_impact)
      throw new ConflictException(
        'Review and acknowledge the affected salaries or grade assignments before approving.',
      );
  }

  private async impact(
    manager: EntityManager,
    companyId: number,
    change: GradeChange | MappingChange,
  ) {
    const catalog = await loadGradeCatalog(manager, companyId);
    const revised: GradeCatalog = {
      ...catalog,
      revisions: [...catalog.revisions],
      mappings: [...catalog.mappings],
    };
    if ('band' in change)
      revised.revisions.push({
        ...change,
        id: -1,
        versionNumber: 0,
        state: 'APPROVED',
        reason: null,
        reviewerNote: null,
        preparedBy: null,
      });
    else
      revised.mappings.push({
        ...change,
        id: -1,
        state: 'APPROVED',
        reason: null,
        reviewerNote: null,
        preparedBy: null,
      });
    revised.revisions.sort((a, b) =>
      a.effectiveFrom.localeCompare(b.effectiveFrom),
    );
    revised.mappings.sort((a, b) =>
      a.effectiveFrom.localeCompare(b.effectiveFrom),
    );
    const salaries = await manager
      .getRepository(EmployeeCompensationVersion)
      .createQueryBuilder('salary')
      .innerJoinAndSelect('salary.employee', 'employee')
      .where('salary.companyId = :companyId', { companyId })
      .andWhere('salary.status IN (:...statuses)', {
        statuses: [
          EmployeeCompensationVersionStatusEnum.ACTIVE,
          EmployeeCompensationVersionStatusEnum.SCHEDULED,
          EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        ],
      })
      .andWhere(
        '(salary.effectiveTo IS NULL OR salary.effectiveTo >= :date) AND (employee.exit_date IS NULL OR employee.exit_date >= :date)',
        { date: change.effectiveFrom },
      )
      .orderBy('salary.effectiveFrom', 'ASC')
      .getMany();
    if (!salaries.length) return [];
    const employeeIds = [
      ...new Set(salaries.map(({ employeeId }) => employeeId)),
    ];
    const codes = [
      ...new Set(
        salaries.flatMap(({ salaryStructureCode }) =>
          salaryStructureCode ? [salaryStructureCode.trim().toUpperCase()] : [],
        ),
      ),
    ];
    const moves = await manager.query<
      (PlannedGradeAssignment & { employeeId: number })[]
    >(
      `
        SELECT movement.employee_id AS "employeeId", movement.effective_date::text AS "from",
          movement.temporary_end_date::text AS "to", change.field, change.new_reference_id AS "targetId"
        FROM employee_movements movement
        JOIN employee_movement_changes change ON change.movement_id = movement.id
        WHERE movement.company_id = $1 AND movement.employee_id = ANY($2::int[])
          AND movement.status = ANY($3::text[]) AND change.field IN ('POSITION', 'GRADE')
          AND (movement.temporary_end_date IS NULL OR movement.temporary_end_date >= $4)
        ORDER BY movement.effective_date, movement.id`,
      [
        companyId,
        employeeIds,
        [
          EmployeeMovementStatusEnum.APPROVED,
          EmployeeMovementStatusEnum.SCHEDULED,
          EmployeeMovementStatusEnum.APPLYING,
        ],
        change.effectiveFrom,
      ],
    );
    const structures = codes.length
      ? await manager.getRepository(SalaryStructure).find({
          select: {
            code: true,
            salaryGradeId: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
          where: {
            companyId,
            code: In(codes),
            status: In([
              SalaryStructureStatusEnum.ACTIVE,
              SalaryStructureStatusEnum.RETIRED,
            ]),
          },
          order: { effectiveFrom: 'DESC', versionNumber: 'DESC' },
        })
      : [];
    const plannedByEmployee = new Map<number, PlannedGradeAssignment[]>();
    for (const move of moves) {
      const employeeMoves = plannedByEmployee.get(move.employeeId) ?? [];
      employeeMoves.push(move);
      plannedByEmployee.set(move.employeeId, employeeMoves);
    }
    const structuresByCode = new Map<string, SalaryStructure[]>();
    for (const structure of structures) {
      const versions = structuresByCode.get(structure.code) ?? [];
      versions.push(structure);
      structuresByCode.set(structure.code, versions);
    }
    const byEmployee = new Map<number, ImpactedEmployee>();
    type GradeContext = Awaited<ReturnType<typeof loadEmployeeGradeContext>>;
    const contexts = new Map<
      number,
      { before: GradeContext; after: ReturnType<GradeContext['withCatalog']> }
    >();
    for (const salary of salaries) {
      const from =
        salary.effectiveFrom > change.effectiveFrom
          ? salary.effectiveFrom
          : change.effectiveFrom;
      const through = [
        salary.effectiveTo,
        salary.employee.exit_date,
        '9999-12-31',
      ]
        .filter((date): date is string => !!date)
        .sort()[0];
      if (from > through) continue;
      const planned = plannedByEmployee.get(salary.employeeId);
      let employeeContexts = contexts.get(salary.employeeId);
      if (!employeeContexts) {
        const before = await loadEmployeeGradeContext(
          manager,
          salary.employee,
          catalog,
          planned,
        );
        employeeContexts = { before, after: before.withCatalog(revised) };
        contexts.set(salary.employeeId, employeeContexts);
      }
      const { before, after } = employeeContexts;
      const versions =
        structuresByCode.get(
          salary.salaryStructureCode?.trim().toUpperCase() ?? '',
        ) ?? [];
      const structureDates = versions.flatMap(
        ({ effectiveFrom, effectiveTo }) => [
          effectiveFrom,
          ...(effectiveTo ? [addDaysToDateOnly(effectiveTo, 1)] : []),
        ],
      );
      const dates = new Set([
        from,
        ...after.dates(from, through),
        ...structureDates.filter((date) => date > from && date <= through),
      ]);
      for (const date of [...dates].sort()) {
        const structureGrade = versions.find(
          ({ effectiveFrom, effectiveTo }) =>
            effectiveFrom <= date && (!effectiveTo || effectiveTo >= date),
        )?.salaryGradeId;
        const current = before.on(date, structureGrade);
        const candidate = after.on(date, structureGrade);
        const affected =
          'band' in change
            ? candidate.grade?.revisionId === -1
            : current.grade?.id !== candidate.grade?.id ||
              current.conflict !== candidate.conflict ||
              current.positionGradeId !== candidate.positionGradeId ||
              current.employmentGradeId !== candidate.employmentGradeId;
        if (!affected) continue;
        const { grade } = candidate;
        const step = salary.salaryStepNumber;
        const stepRate = step ? grade?.steps[step - 1] : null;
        const stepProblem = !step
          ? null
          : !stepRate || grade?.id !== salary.salaryStepGradeId
            ? 'The existing salary step needs reassignment.'
            : compareMoney(salary.baseSalary, stepRate) !== 0
              ? 'The approved basic salary differs from the revised step rate. Prepare a salary revision to apply the new rate.'
              : null;
        const problem = candidate.conflict
          ? 'The position, employment grade and salary structure must use the same payroll grade.'
          : !grade
            ? 'The employee would have no payroll grade.'
            : (gradeSalaryProblem(grade, {
                amount: salary.baseSalary,
                currency: salary.currency,
              }) ?? stepProblem);
        let employee = byEmployee.get(salary.employeeId);
        if (!employee) {
          employee = {
            employeeId: salary.employeeId,
            employeeNumber: salary.employee.employee_no,
            date,
            problem: null,
            issues: [],
          };
          byEmployee.set(salary.employeeId, employee);
        }
        if (
          problem &&
          !employee.issues.some(
            (issue) => issue.problem === problem && issue.date <= date,
          )
        ) {
          employee.issues = employee.issues.filter(
            (issue) => issue.problem !== problem,
          );
          employee.issues.push({ date, problem });
        }
        if (problem && (!employee.problem || date < employee.date)) {
          employee.problem = problem;
          employee.date = date;
        }
      }
    }
    for (const employee of byEmployee.values())
      employee.issues.sort((a, b) => a.date.localeCompare(b.date));
    return [...byEmployee.values()];
  }

  private async linkedConflicts(
    manager: EntityManager,
    companyId: number,
    gradeId: number,
    band: GradeBand,
    date: string,
  ) {
    const structures = await manager
      .getRepository(SalaryStructure)
      .createQueryBuilder('structure')
      .where({
        companyId,
        salaryGradeId: gradeId,
        status: In([
          SalaryStructureStatusEnum.DRAFT,
          SalaryStructureStatusEnum.PENDING_APPROVAL,
          SalaryStructureStatusEnum.ACTIVE,
          SalaryStructureStatusEnum.RETIRED,
        ]),
      })
      .andWhere(
        '(structure.effectiveTo IS NULL OR structure.effectiveTo >= :date)',
        { date },
      )
      .getMany();
    return structures
      .filter(
        (structure) =>
          band.status !== PayrollRecordStatusEnum.ACTIVE ||
          structure.currency !== band.currency ||
          (structure.minimumBasic &&
            compareMoney(structure.minimumBasic, band.minimumAmount) < 0) ||
          (structure.maximumBasic &&
            compareMoney(structure.maximumBasic, band.maximumAmount) > 0),
      )
      .map(({ code, versionNumber }) => `${code} v${versionNumber}`);
  }

  private async assertLinkedStructures(
    manager: EntityManager,
    companyId: number,
    gradeId: number,
    band: GradeBand,
    date: string,
  ) {
    const conflicts = await this.linkedConflicts(
      manager,
      companyId,
      gradeId,
      band,
      date,
    );
    if (conflicts.length)
      throw new BadRequestException(
        `Check the currency and range of linked structures ${conflicts.join(', ')} before changing this grade.`,
      );
  }

  private async target(
    manager: EntityManager,
    companyId: number,
    type: GradeMapping['targetType'],
    id: number,
  ) {
    const target =
      type === 'POSITION'
        ? await manager
            .getRepository(Position)
            .findOneBy({ id, company_id: companyId, is_active: true })
        : await manager
            .getRepository(EmployeeGrade)
            .findOneBy({ id, company_id: companyId, status: 'active' });
    if (!target)
      throw new NotFoundException(
        'Active position or employment grade not found.',
      );
    return target;
  }

  private async lockGrade(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const grade = await manager.getRepository(SalaryGrade).findOne({
      where: { id, companyId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!grade) throw new NotFoundException('Salary grade not found.');
    return grade;
  }

  private assertEffectiveDate(date: string) {
    if (date < payrollBusinessDate())
      throw new BadRequestException('Choose today or a future effective date.');
  }

  private assertAvailableDate(
    history: Array<GradeRevision | GradeMapping>,
    date: string,
  ) {
    if (history.some(({ state }) => state === 'PENDING'))
      throw new ConflictException('A change is already waiting for approval.');
    const previous = history.find(({ state }) => state === 'APPROVED');
    if (previous && date <= previous.effectiveFrom)
      throw new ConflictException(
        `Choose an effective date after ${previous.effectiveFrom}.`,
      );
  }

  private assertReview(
    actor: AuthenticatedUser,
    item: GradeRevision | GradeMapping | undefined,
    dto: ReviewGradeChangeDto,
    allowSelfApproval: boolean,
  ) {
    if (!item) throw new NotFoundException('Payroll grade change not found.');
    if (item.state !== 'PENDING')
      throw new ConflictException('This change has already been reviewed.');
    if (
      !actor.companyMembershipId ||
      (!allowSelfApproval && item.preparedBy === actor.companyMembershipId)
    )
      throw new ForbiddenException(
        'A different payroll approver must review this change.',
      );
    if (!dto.approve && !cleanText(dto.reason))
      throw new BadRequestException('Give a reason for rejecting the change.');
  }

  private gradeHistory(manager: EntityManager, grade: SalaryGrade) {
    return manager.query<GradeRevision[]>(
      `SELECT ${gradeRevisionColumns} FROM payroll_grade_revisions
      WHERE company_id = $1 AND grade_id = $2 ORDER BY version_number DESC`,
      [grade.companyId, grade.id],
    );
  }

  private async ensureBaseline(manager: EntityManager, grade: SalaryGrade) {
    const history = await this.gradeHistory(manager, grade);
    return history.length
      ? history
      : [
          await this.insertGradeRevision(
            manager,
            grade,
            INITIAL_GRADE_DATE,
            1,
            'APPROVED',
            gradeBand(grade),
            null,
            null,
          ),
        ];
  }

  private async insertGradeRevision(
    manager: EntityManager,
    grade: SalaryGrade,
    date: string,
    version: number,
    state: GradeRevision['state'],
    band: GradeBand,
    member: number | null,
    reason: string | null,
  ) {
    const [revision] = await manager.query<GradeRevision[]>(
      `
      INSERT INTO payroll_grade_revisions (company_id, grade_id, version_number, effective_from, state, band, prepared_by, reason)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING ${gradeRevisionColumns}`,
      [
        grade.companyId,
        grade.id,
        version,
        date,
        state,
        JSON.stringify(band),
        member,
        reason,
      ],
    );
    return revision;
  }

  private log(
    actor: AuthenticatedUser,
    manager: EntityManager,
    companyId: number,
    action: string,
    entityType: string,
    entityId: number,
    afterValues: Record<string, unknown>,
  ) {
    return this.audit.log(
      {
        actor,
        companyId,
        action: `payroll.${action}`,
        entityType,
        entityId,
        afterValues,
      },
      manager,
    );
  }
}
