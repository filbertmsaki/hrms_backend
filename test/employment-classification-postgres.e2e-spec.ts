import { DataSource, type EntityManager } from 'typeorm';
import type { ConfigService } from '@nestjs/config';
import type { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { createAppDataSourceOptions } from '../src/database/typeorm-options';
import { EmploymentClassificationCronService } from '../src/modules/hr/employees/employment-classification-cron.service';
import { EmploymentClassificationReportService } from '../src/modules/hr/employees/employment-classification-report.service';
import type { HrAccessService } from '../src/modules/hr/shared/hr-access.service';

describe('employment classification reporting (PostgreSQL)', () => {
  const dataSource = new DataSource(createAppDataSourceOptions());

  beforeAll(async () => {
    await dataSource.initialize();
  });

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  it('uses the employee scope and dated arrangement and branch assignments', async () => {
    const transaction = dataSource.createQueryRunner();
    await transaction.startTransaction();
    try {
      const [{ id: companyId }] = await transaction.query<{ id: number }[]>(
        `INSERT INTO companies (name, slug)
         VALUES ('Classification report fixture', $1) RETURNING id`,
        [`employment-classification-e2e-${Date.now()}`],
      );
      const [{ id: oldBranch }, { id: currentBranch }] =
        await transaction.query<{ id: number }[]>(
          `INSERT INTO branches (company_id, name)
           VALUES ($1, 'Old assignment'), ($1, 'Current assignment') RETURNING id`,
          [companyId],
        );
      const [{ id: employeeId }] = await transaction.query<{ id: number }[]>(
        `INSERT INTO employees (
          company_id, employee_no, first_name, last_name, gender, nationality,
          employment_status, employee_category, working_arrangement,
          hire_date, primary_branch_id, version
        ) VALUES
          ($1, 'C001', 'Scoped', 'Employee', 'female', 'TZ', 'active', 'INTERN',
            'PART_TIME', '2026-01-01', $2, 1),
          ($1, 'C002', 'Excluded', 'Employee', 'male', 'TZ', 'active', 'REGULAR',
            'FULL_TIME', '2026-01-01', $2, 1)
        RETURNING id`,
        [companyId, currentBranch],
      );
      await transaction.query(
        `INSERT INTO employee_branch_assignments
          (company_id, employee_id, branch_id, effective_from, effective_to, status)
         VALUES ($1, $2, $3, '2026-01-01', '2026-01-31', 'ENDED')`,
        [companyId, employeeId, oldBranch],
      );
      await transaction.query(
        `INSERT INTO employee_employment_events
          (company_id, employee_id, event_type, effective_date, title, new_values)
         VALUES
          ($1, $2, 'CLASSIFICATION_CHANGED', '2026-01-01', 'Classification recorded',
            '{"employee_category":"INTERN","working_arrangement":"FULL_TIME"}'),
          ($1, $2, 'ACTIVATED', '2026-01-01', 'Employment started', '{"employment_status":"active"}')`,
        [companyId, employeeId],
      );
      const service = new EmploymentClassificationReportService(
        { query: transaction.query.bind(transaction) } as DataSource,
        {
          ensureActorCompanyId: () => companyId,
          getAccessibleEmployeeIds: () => Promise.resolve([employeeId]),
        } as HrAccessService,
      );
      const actor = {} as AuthenticatedUser;
      const past = await service.summarize(actor, {
        as_of: '2026-01-31',
        branch_id: oldBranch,
      });
      expect(past.groups.working_arrangement).toEqual({ FULL_TIME: 1 });
      expect(past.counts).toMatchObject({ employed: 1, permit_expiring: null });

      const current = await service.summarize(actor, {
        branch_id: currentBranch,
      });
      expect(current.groups.working_arrangement).toEqual({ PART_TIME: 1 });
      expect(current.groups.nationality_classification).toEqual({ LOCAL: 1 });
      expect(current.counts.records).toBe(1);
      await expect(
        service.summarize(actor, {
          as_of: '2026-01-31',
          branch_id: currentBranch,
        }),
      ).resolves.toMatchObject({ counts: { records: 0 } });
    } finally {
      await transaction.rollbackTransaction();
      await transaction.release();
    }
  });

  it('applies a due classification once and records its processing history', async () => {
    const transaction = dataSource.createQueryRunner();
    await transaction.startTransaction();
    try {
      const [{ id: companyId }] = await transaction.query<{ id: number }[]>(
        `INSERT INTO companies (name, slug)
         VALUES ('Classification scheduler fixture', $1) RETURNING id`,
        [`employment-scheduler-e2e-${Date.now()}`],
      );
      const [{ id: employeeId }] = await transaction.query<{ id: number }[]>(
        `INSERT INTO employees (company_id, employee_no, first_name, last_name, gender,
           employment_status, employee_category, working_arrangement, version)
         VALUES ($1, 'SCH001', 'Scheduled', 'Employee', 'female',
           'active', 'REGULAR', 'FULL_TIME', 1) RETURNING id`,
        [companyId],
      );
      const [{ id: eventId }] = await transaction.query<{ id: number }[]>(
        `INSERT INTO employee_employment_events (
           company_id, employee_id, event_type, effective_date, title, old_values, new_values
         ) VALUES ($1, $2, 'CLASSIFICATION_SCHEDULED', '2026-02-01', 'Approved schedule',
           '{"employee_category":"REGULAR","working_arrangement":"FULL_TIME"}',
           '{"employee_category":"REGULAR","working_arrangement":"PART_TIME"}')
         RETURNING id`,
        [companyId, employeeId],
      );
      const service = new EmploymentClassificationCronService(
        {
          transaction: <T>(run: (manager: EntityManager) => Promise<T>) =>
            run(transaction.manager),
        } as DataSource,
        {} as ConfigService,
      );

      await expect(service.applyDueChanges('2026-02-01')).resolves.toBe(1);
      await expect(service.applyDueChanges('2026-02-01')).resolves.toBe(0);
      const [employee] = await transaction.query<
        { working_arrangement: string }[]
      >(
        'SELECT working_arrangement FROM employees WHERE company_id = $1 AND id = $2',
        [companyId, employeeId],
      );
      expect(employee.working_arrangement).toBe('PART_TIME');
      const events = await transaction.query<
        { event_type: string; source_entity_id: number }[]
      >(
        `SELECT event_type, source_entity_id FROM employee_employment_events
         WHERE company_id = $1 AND employee_id = $2 AND event_type = 'CLASSIFICATION_CHANGED'`,
        [companyId, employeeId],
      );
      expect(events).toEqual([
        { event_type: 'CLASSIFICATION_CHANGED', source_entity_id: eventId },
      ]);
    } finally {
      await transaction.rollbackTransaction();
      await transaction.release();
    }
  });
});
