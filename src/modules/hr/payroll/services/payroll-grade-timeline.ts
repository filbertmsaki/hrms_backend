import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { Employee } from '../../employees/entities/employee.entity';
import {
  employeePayrollPositionOn,
  loadEmployeePayrollPositions,
} from '../../employees/employee-payroll-source';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import { SalaryGrade } from '../entities/salary-grade.entity';
import { PayrollRecordStatusEnum } from '../payroll.enums';
import { PayrollMoney } from './payroll-money.util';

export const INITIAL_GRADE_DATE = '0001-01-01';

export type GradeBand = Pick<
  SalaryGrade,
  | 'name'
  | 'currency'
  | 'minimumAmount'
  | 'midpointAmount'
  | 'maximumAmount'
  | 'sortOrder'
  | 'description'
  | 'status'
> & { steps: string[]; progressionMonths: number | null };

export type GradeRevision = {
  id: number;
  gradeId: number;
  versionNumber: number;
  effectiveFrom: string;
  state: 'PENDING' | 'APPROVED' | 'REJECTED';
  band: GradeBand;
  reason: string | null;
  reviewerNote: string | null;
  preparedBy: number | null;
};

export type GradeMapping = Omit<
  GradeRevision,
  'band' | 'versionNumber' | 'gradeId'
> & {
  gradeId: number | null;
  targetId: number;
  targetType: 'POSITION' | 'EMPLOYMENT_GRADE';
};

export type EffectiveGrade = SalaryGrade &
  GradeBand & {
    revisionId: number | null;
    versionNumber: number;
    effectiveFrom: string;
  };

export type PayrollGradeVersionSnapshot = {
  gradeId: number;
  revisionId: number | null;
  code: string;
  versionNumber: number;
  from: string;
  to: string;
  step: number | null;
  stepRate: string | null;
  currency: string;
};

export const gradeRevisionColumns = `id, grade_id AS "gradeId", version_number AS "versionNumber",
  effective_from::text AS "effectiveFrom", state, band, reason,
  reviewer_note AS "reviewerNote", prepared_by AS "preparedBy"`;

export const gradeMappingColumns = `id, grade_id AS "gradeId", target_id AS "targetId", target_type AS "targetType",
  effective_from::text AS "effectiveFrom", state, reason, reviewer_note AS "reviewerNote", prepared_by AS "preparedBy"`;

export function gradeBand(grade: SalaryGrade): GradeBand {
  const {
    name,
    currency,
    minimumAmount,
    midpointAmount,
    maximumAmount,
    sortOrder,
    description,
    status,
  } = grade;
  return {
    name,
    currency,
    minimumAmount,
    midpointAmount,
    maximumAmount,
    sortOrder,
    description,
    status,
    steps: [],
    progressionMonths: null,
  };
}

export async function loadGradeCatalog(
  manager: EntityManager,
  companyId: number,
) {
  const [grades, revisions, mappings] = await Promise.all([
    manager.getRepository(SalaryGrade).findBy({ companyId }),
    manager.query<GradeRevision[]>(
      `
      SELECT ${gradeRevisionColumns} FROM payroll_grade_revisions
      WHERE company_id = $1 AND state = 'APPROVED' ORDER BY effective_from, id`,
      [companyId],
    ),
    manager.query<GradeMapping[]>(
      `
      SELECT ${gradeMappingColumns} FROM payroll_grade_mappings
      WHERE company_id = $1 AND state = 'APPROVED' ORDER BY effective_from, id`,
      [companyId],
    ),
  ]);
  return { grades, revisions, mappings };
}

export type GradeCatalog = Awaited<ReturnType<typeof loadGradeCatalog>>;

export type PlannedGradeAssignment = {
  from: string;
  to: string | null;
  field: 'POSITION' | 'GRADE';
  targetId: number | null;
};

export function gradeOn(
  catalog: GradeCatalog,
  id: number | null | undefined,
  date: string,
): EffectiveGrade | null {
  const grade = catalog.grades.find((item) => item.id === id);
  if (!grade) return null;
  const revision = catalog.revisions.findLast(
    (item) => item.gradeId === id && item.effectiveFrom <= date,
  );
  if (!revision && catalog.revisions.some((item) => item.gradeId === id))
    return null;
  return {
    ...grade,
    ...(revision?.band ?? gradeBand(grade)),
    revisionId: revision?.id ?? null,
    versionNumber: revision?.versionNumber ?? 1,
    effectiveFrom: revision?.effectiveFrom ?? INITIAL_GRADE_DATE,
  };
}

export function gradeMappingOn(
  catalog: GradeCatalog,
  type: GradeMapping['targetType'],
  id: number | null,
  date: string,
) {
  return catalog.mappings.findLast(
    (mapping) =>
      mapping.targetType === type &&
      mapping.targetId === id &&
      mapping.effectiveFrom <= date,
  );
}

export async function loadEmployeeGradeContext(
  manager: EntityManager,
  employee: Employee,
  catalog: GradeCatalog,
  planned: readonly PlannedGradeAssignment[] = [],
) {
  const positions = await loadEmployeePayrollPositions(manager, employee);
  const history = await manager.query<
    { from: string; to: string | null; id: number; previousId: number | null }[]
  >(
    `
      SELECT h.effective_from::text AS "from", h.effective_to::text AS "to", h.grade_id AS id,
        change.old_reference_id AS "previousId"
      FROM employee_grade_histories h
      LEFT JOIN employee_movement_changes change ON change.movement_id = h.source_id
        AND h.source_type = 'EMPLOYEE_MOVEMENT' AND change.field = 'GRADE'
      WHERE h.company_id = $1 AND h.employee_id = $2 AND h.status <> 'CANCELLED'
      ORDER BY h.effective_from, h.id`,
    [employee.company_id, employee.id],
  );
  const positionIds = [
    ...new Set([
      employee.primary_position_id,
      ...positions.map(({ position_id }) => position_id),
      ...planned
        .filter(({ field }) => field === 'POSITION')
        .map(({ targetId }) => targetId),
    ]),
  ].filter((id): id is number => typeof id === 'number');
  const legacyPositions = positionIds.length
    ? await manager.query<{ id: number; gradeId: number | null }[]>(
        `
    SELECT id, payroll_salary_grade_id AS "gradeId" FROM positions WHERE company_id = $1 AND id = ANY($2::int[])`,
        [employee.company_id, positionIds],
      )
    : [];
  const employmentIds = new Set([
    employee.grade_id,
    ...history.flatMap(({ id, previousId }) => [id, previousId]),
    ...planned
      .filter(({ field }) => field === 'GRADE')
      .map(({ targetId }) => targetId),
  ]);
  const assignmentDates = [
    ...history.flatMap(({ from, to }) => [
      from,
      ...(to ? [addDaysToDateOnly(to, 1)] : []),
    ]),
    ...positions.flatMap(({ start_date, end_date }) => [
      start_date,
      ...(end_date ? [addDaysToDateOnly(end_date, 1)] : []),
    ]),
    ...planned.flatMap(({ from, to }) => [
      from,
      ...(to ? [addDaysToDateOnly(to, 1)] : []),
    ]),
  ];
  function withCatalog(activeCatalog: GradeCatalog) {
    const changeDates = [
      ...new Set([
        ...activeCatalog.revisions.map(({ effectiveFrom }) => effectiveFrom),
        ...activeCatalog.mappings
          .filter(({ targetType, targetId }) =>
            targetType === 'POSITION'
              ? positionIds.includes(targetId)
              : employmentIds.has(targetId),
          )
          .map(({ effectiveFrom }) => effectiveFrom),
        ...assignmentDates,
      ]),
    ].sort();
    return {
      dates: (from: string, to: string) =>
        changeDates.filter((date) => date > from && date <= to),
      on: (
        date: string,
        structureGradeId?: number | null,
        fallbackCode?: string | null,
        projected?: {
          positionId?: number | null;
          employmentGradeId?: number | null;
        },
      ) => {
        const covers = ({ from, to }: PlannedGradeAssignment) =>
          from <= date && (!to || to >= date);
        const positionMove = planned.findLast(
          (move) => move.field === 'POSITION' && covers(move),
        );
        const employmentMove = planned.findLast(
          (move) => move.field === 'GRADE' && covers(move),
        );
        const positionId =
          projected?.positionId !== undefined
            ? projected.positionId
            : positionMove
              ? positionMove.targetId
              : employeePayrollPositionOn(employee, positions, date);
        const employmentId =
          projected?.employmentGradeId !== undefined
            ? projected.employmentGradeId
            : employmentMove
              ? employmentMove.targetId
              : (history.findLast(
                  ({ from, to }) => from <= date && (!to || to >= date),
                )?.id ??
                (history.length && date < history[0].from
                  ? history[0].previousId
                  : employee.grade_id));
        const positionMapping = gradeMappingOn(
          activeCatalog,
          'POSITION',
          positionId,
          date,
        );
        const positionGradeId = positionMapping
          ? positionMapping.gradeId
          : legacyPositions.find(({ id }) => id === positionId)?.gradeId;
        const employmentMapping = gradeMappingOn(
          activeCatalog,
          'EMPLOYMENT_GRADE',
          employmentId,
          date,
        );
        const employmentGradeId = employmentMapping?.gradeId;
        const requirements = [
          positionGradeId,
          employmentGradeId,
          structureGradeId,
        ].filter((id): id is number => !!id);
        const fallback =
          positionMapping || employmentMapping
            ? null
            : activeCatalog.grades.find(({ code }) => code === fallbackCode)
                ?.id;
        const grade = gradeOn(activeCatalog, requirements[0] ?? fallback, date);
        return {
          grade,
          conflict: new Set(requirements).size > 1,
          positionGradeId,
          employmentGradeId,
        };
      },
    };
  }
  return { ...withCatalog(catalog), withCatalog };
}

export function gradeSalaryProblem(
  grade: EffectiveGrade,
  salary: { amount: string; currency: string },
): string | null {
  if (grade.status !== PayrollRecordStatusEnum.ACTIVE)
    return `Salary grade ${grade.code} is inactive.`;
  if (grade.currency !== salary.currency)
    return `Salary grade ${grade.code} uses ${grade.currency}.`;
  const amount = PayrollMoney.toCents(salary.amount);
  return amount < PayrollMoney.toCents(grade.minimumAmount) ||
    amount > PayrollMoney.toCents(grade.maximumAmount)
    ? `The basic salary is outside salary grade ${grade.code}.`
    : null;
}

export function assertSalaryStep(
  grade: EffectiveGrade | null,
  step: number,
  amount: string,
) {
  const rate = grade?.steps[step - 1];
  if (
    !grade ||
    grade.status !== PayrollRecordStatusEnum.ACTIVE ||
    !rate ||
    PayrollMoney.toCents(rate) !== PayrollMoney.toCents(amount)
  )
    throw new BadRequestException(
      'Choose a step in the effective payroll grade and use its approved basic salary.',
    );
  return grade.id;
}

export async function assertPayrollGradeSalary(
  manager: EntityManager,
  employee: Employee,
  date: string,
  structureGradeId: number | null,
  salary: { amount: string; currency: string; step?: number | null },
  projected?: { positionId?: number | null; employmentGradeId?: number | null },
) {
  const catalog = await loadGradeCatalog(manager, employee.company_id);
  const { grade, conflict } = (
    await loadEmployeeGradeContext(manager, employee, catalog)
  ).on(date, structureGradeId, null, projected);
  if (conflict)
    throw new BadRequestException(
      'The position, employment grade and salary structure must use the same payroll grade.',
    );
  const problem = grade && gradeSalaryProblem(grade, salary);
  if (problem) throw new BadRequestException(problem);
  if (salary.step) assertSalaryStep(grade, salary.step, salary.amount);
  return grade;
}

export function salaryStepDueDate(since: string, months: number) {
  const [year, month, day] = since.split('-').map(Number);
  const endOfMonth = new Date(Date.UTC(year, month + months, 0));
  endOfMonth.setUTCDate(Math.min(day, endOfMonth.getUTCDate()));
  return endOfMonth.toISOString().slice(0, 10);
}
