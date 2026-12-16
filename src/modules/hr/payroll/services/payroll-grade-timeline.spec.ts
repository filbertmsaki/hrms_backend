import type { SalaryGrade } from '../entities/salary-grade.entity';
import { PayrollRecordStatusEnum } from '../payroll.enums';
import {
  assertSalaryStep,
  gradeBand,
  gradeMappingOn,
  gradeOn,
  gradeSalaryProblem,
  salaryStepDueDate,
} from './payroll-grade-timeline';

const grade = {
  id: 1,
  code: 'G04',
  currency: 'TZS',
  status: PayrollRecordStatusEnum.ACTIVE,
  minimumAmount: '1000000',
  midpointAmount: '1500000',
  maximumAmount: '2000000',
} as SalaryGrade;
const band = {
  ...gradeBand(grade),
  steps: ['1000000', '1250000'],
  progressionMonths: 12,
};

describe('salary grade scales', () => {
  it('resolves the dated grade band and position mapping', () => {
    const catalog = {
      grades: [grade],
      revisions: [
        {
          id: 2,
          gradeId: 1,
          versionNumber: 2,
          effectiveFrom: '2090-07-01',
          state: 'APPROVED' as const,
          band,
          reason: null,
          reviewerNote: null,
          preparedBy: 1,
        },
      ],
      mappings: [
        {
          id: 3,
          gradeId: 1,
          targetId: 4,
          targetType: 'POSITION' as const,
          effectiveFrom: '2090-07-01',
          state: 'APPROVED' as const,
          reason: null,
          reviewerNote: null,
          preparedBy: 1,
        },
      ],
    };
    expect(gradeOn(catalog, 1, '2090-06-30')).toBeNull();
    expect(gradeOn(catalog, 1, '2090-07-01')).toMatchObject({
      versionNumber: 2,
      progressionMonths: 12,
    });
    expect(
      gradeMappingOn(catalog, 'POSITION', 4, '2090-06-30'),
    ).toBeUndefined();
    expect(gradeMappingOn(catalog, 'POSITION', 4, '2090-07-01')).toMatchObject({
      gradeId: 1,
    });
  });

  it('checks step rates against the approved band and calculates month-end due dates', () => {
    const salaryGrade = {
      ...grade,
      ...band,
      effectiveFrom: '2090-01-01',
      revisionId: 2,
      versionNumber: 2,
    };
    expect(assertSalaryStep(salaryGrade, 2, '1250000.00')).toBe(1);
    expect(() => assertSalaryStep(salaryGrade, 2, '1500000')).toThrow(
      'approved basic salary',
    );
    expect(
      gradeSalaryProblem(salaryGrade, { amount: '1250000', currency: 'USD' }),
    ).toContain('TZS');
    expect(salaryStepDueDate('2028-01-31', 1)).toBe('2028-02-29');
    expect(salaryStepDueDate('2028-02-29', 12)).toBe('2029-02-28');
  });
});
