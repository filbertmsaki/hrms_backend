import { DataSource, QueryRunner } from 'typeorm';
import { ForbiddenException } from '@nestjs/common';
import { createAppDataSourceOptions } from '../../../database/typeorm-options';
import { loadCommandEnv } from '../../../database/load-command-env';
import { AchievementService } from './achievement.service';
import {
  KpiAchievement,
  KpiAchievementRevision,
  KpiAchievementEvidence,
  KpiAchievementEvent,
  KpiAchievementActivity,
  KpiAchievementActivityEvidence,
  KpiEvidenceRule,
} from './achievement.entities';
import {
  KpiAssignment,
  KpiDefinitionVersion,
  KpiPeriod,
  KpiTargetRevision,
} from './kpi.entities';
import {
  Scorecard,
  ScorecardTemplate,
  ScorecardVersion,
  ScoringPolicy,
  ScoringPolicyVersion,
} from './scorecard.entities';
import { ScorecardService } from './scorecard.service';
import { EvaluationService } from './evaluation.service';
import type { HrAccessService } from '../shared/hr-access.service';
import { KpiService } from './kpi.service';
import type { ActionItemsService } from '../action-inbox/action-items.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import { DEFAULT_SCORING_CONFIG, scoreMetric } from './scorecard-scoring';
import { kpiRolePermissions } from './kpi-test-grants';

const disposable =
  process.env.DB_NAME === 'hrms_kpi_dev_test' &&
  ['localhost', '127.0.0.1', '::1'].includes(
    process.env.DB_HOST ?? 'localhost',
  );
(disposable ? describe : describe.skip)(
  'achievement review cycle on disposable PostgreSQL',
  () => {
    let db: DataSource;
    let runner: QueryRunner;
    let companyId: number;
    let service: AchievementService;
    let assignmentId: number;
    let employee: any, manager: any, otherManager: any, hr: any;
    const marker = `kpi_cycle_${Date.now()}`;

    beforeAll(async () => {
      db = new DataSource({
        ...createAppDataSourceOptions(loadCommandEnv(process.env)),
        migrations: [],
      });
      await db.initialize();
      runner = db.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      db.query = runner.query.bind(runner) as typeof db.query;
      db.getRepository = runner.manager.getRepository.bind(
        runner.manager,
      ) as typeof db.getRepository;
      db.transaction = (async (callback: any) =>
        callback(runner.manager)) as typeof db.transaction;
      const [company] = await db.query(
        'INSERT INTO companies(name,slug) VALUES($1,$2) RETURNING id',
        ['KPI cycle test', marker],
      );
      companyId = Number(company.id);
      const [person] = await db.query(
        "INSERT INTO employees(company_id,employee_no,first_name,last_name,gender,version) VALUES($1,$2,'Test','Employee','other',1) RETURNING id",
        [companyId, marker],
      );
      const employeeId = Number(person.id);
      const [managerPerson] = await db.query(
        "INSERT INTO employees(company_id,employee_no,first_name,last_name,gender,version) VALUES($1,$2,'Test','Manager','other',1) RETURNING id",
        [companyId, `${marker}_manager`],
      );
      const [period] = await db.query(
        "INSERT INTO phase1a_kpi_periods(company_id,frequency,label,start_date,end_date,created_by) VALUES($1,'monthly','Test','2028-01-01','2028-01-31',1) RETURNING id",
        [companyId],
      );
      const [definition] = await db.query(
        "INSERT INTO phase1a_kpi_definitions(company_id,code,status,created_by) VALUES($1,$2,'published',1) RETURNING id",
        [companyId, marker.toUpperCase()],
      );
      const [version] = await db.query(
        "INSERT INTO phase1a_kpi_definition_versions(company_id,definition_id,version,name,category,measurement_type,direction,frequency,activity_aggregation,published_at,created_by) VALUES($1,$2,1,'Test KPI','Test','numeric','higher','monthly','sum',now(),1) RETURNING id",
        [companyId, definition.id],
      );
      const [assignment] = await db.query(
        "INSERT INTO phase1a_kpi_assignments(company_id,definition_version_id,period_id,subject_type,subject_id,organization_snapshot,status,created_by) VALUES($1,$2,$3,'employee',$4,'{}','active',1) RETURNING id",
        [companyId, version.id, period.id, employeeId],
      );
      assignmentId = Number(assignment.id);
      await db.query(
        "INSERT INTO phase1a_kpi_target_revisions(company_id,assignment_id,revision,target,reason,changed_by) VALUES($1,$2,1,$3,'Initial',1)",
        [companyId, assignmentId, JSON.stringify({ value: 20 })],
      );
      const base = {
        scope: 'company',
        userType: 'COMPANY_USER',
        companyId,
        companyMembershipId: 1,
        permissions: ['data_scope:company'],
      };
      employee = {
        ...base,
        id: 101,
        employeeId,
        roles: ['EMPLOYEE'],
        permissions: [
          ...kpiRolePermissions(['EMPLOYEE']),
          ...(base.permissions ?? []),
        ],
      };
      manager = {
        ...base,
        id: 102,
        employeeId: Number(managerPerson.id),
        roles: ['MANAGER'],
        permissions: [
          ...kpiRolePermissions(['MANAGER']),
          ...(base.permissions ?? []),
        ],
      };
      otherManager = { ...manager, id: 103, employeeId: employeeId + 1000001 };
      hr = {
        ...base,
        id: 104,
        employeeId: employeeId + 1000002,
        roles: ['HR_ADMIN'],
        permissions: [
          ...kpiRolePermissions(['HR_ADMIN']),
          ...(base.permissions ?? []),
        ],
      };
      await db
        .getRepository(KpiAssignment)
        .update(assignmentId, { managerEmployeeId: manager.employeeId });
      const kpi = {
        getAssignment: async () =>
          db.getRepository(KpiAssignment).findOneByOrFail({ id: assignmentId }),
        personalAssignments: async () => [
          await db
            .getRepository(KpiAssignment)
            .findOneByOrFail({ id: assignmentId }),
        ],
      };
      const access = {
        ensureActorCompanyId: (actor: any) => actor.companyId,
        hasCompanyScope: (actor: any) =>
          actor.permissions.includes('data_scope:company'),
      };
      service = new AchievementService(
        db,
        db.getRepository(KpiAchievement),
        db.getRepository(KpiAchievementRevision),
        db.getRepository(KpiAchievementEvidence),
        db.getRepository(KpiAchievementEvent),
        db.getRepository(KpiAchievementActivity),
        db.getRepository(KpiAchievementActivityEvidence),
        db.getRepository(KpiEvidenceRule),
        db.getRepository(KpiAssignment),
        db.getRepository(KpiDefinitionVersion),
        db.getRepository(KpiTargetRevision),
        db.getRepository(ScorecardVersion),
        db.getRepository(ScoringPolicyVersion),
        kpi as any,
        access as any,
        {} as any,
        { completeAllOpenForEntity: async () => undefined } as any,
        {} as any,
      );
    });

    afterAll(async () => {
      if (!db?.isInitialized) return;
      try {
        if (runner?.isTransactionActive) await runner.rollbackTransaction();
      } finally {
        await runner?.release();
        await db.destroy();
      }
    });

    it('takes approved activity measurements through achievement review and a frozen appraisal', async () => {
      const [category] = await db.query(
        "INSERT INTO activity_categories(company_id,code,name,version) VALUES($1,$2,'Client work',1) RETURNING id",
        [companyId, marker],
      );
      const [report] = await db.query(
        "INSERT INTO daily_activity_reports(company_id,employee_id,activity_date,status,employee_snapshot,policy_snapshot,version) VALUES($1,$2,'2028-01-10','APPROVED','{}','{}',1) RETURNING id",
        [companyId, employee.employeeId],
      );
      await db.query(
        "INSERT INTO daily_activity_entries(company_id,daily_activity_report_id,kpi_assignment_id,activity_category_id,title,description,status,review_status,kpi_measurement,version) VALUES($1,$2,$3,$4,'Completed work','Verified progress','COMPLETED','APPROVED',$5,1)",
        [
          companyId,
          report.id,
          assignmentId,
          category.id,
          JSON.stringify({ value: 10 }),
        ],
      );
      const kpi = Object.assign(Object.create(KpiService.prototype), {
        db,
        access: { ensureActorCompanyId: () => companyId },
        assignments: db.getRepository(KpiAssignment),
        versions: db.getRepository(KpiDefinitionVersion),
        periods: db.getRepository(KpiPeriod),
      }) as KpiService;
      const suggestion = await kpi.activityResultPreview(
        employee,
        assignmentId,
      );
      expect(suggestion).toMatchObject({ available: true, value: 10 });
      let result = await service.create(employee, {
        assignmentId,
        actual: suggestion.value,
      });
      result = await service.addActivity(employee, result.id, {
        activityDate: '2028-01-10',
        title: 'Work',
        details: 'Completed',
        measurableResult: 10,
      });
      result = await service.submit(
        employee,
        result.id,
        result.current!.rowVersion,
      );
      await expect(
        service.decide(otherManager, result.id, 'approved', {
          rowVersion: result.current!.rowVersion,
        }),
      ).rejects.toThrow(ForbiddenException);
      result = await service.decide(manager, result.id, 'returned', {
        rowVersion: result.current!.rowVersion,
        comments: 'Please correct the result',
      });
      expect(result.current?.status).toBe('returned');
      result = await service.create(employee, { assignmentId, actual: 15 });
      expect(result.current?.revision).toBe(2);
      expect(result.current?.activities).toHaveLength(1);
      result = await service.submit(
        employee,
        result.id,
        result.current!.rowVersion,
      );
      result = await service.decide(hr, result.id, 'approved', {
        rowVersion: result.current!.rowVersion,
      });
      expect(result.approvedRevisionId).toBe(result.current?.id);
      expect(result.current?.actual).toBe(15);
      expect(
        scoreMetric(
          {
            entryId: 1,
            weight: '100',
            required: true,
            type: 'numeric',
            direction: 'higher',
            target: { value: 20 },
            actual: result.current?.actual,
          },
          DEFAULT_SCORING_CONFIG,
        ).scoredAchievement,
      ).toBe('75');

      await db.query('UPDATE employees SET reports_to=$1 WHERE id=$2', [
        manager.employeeId,
        employee.employeeId,
      ]);
      const assignment = await db
        .getRepository(KpiAssignment)
        .findOneByOrFail({ id: assignmentId });
      const target = await db
        .getRepository(KpiTargetRevision)
        .findOneByOrFail({ assignmentId });
      const access = {
        ensureActorCompanyId: (actor: { companyId: number }) => actor.companyId,
        hasCompanyScope: (actor: { permissions: string[] }) =>
          actor.permissions.includes('data_scope:company'),
        assertCanAccessEmployee: jest.fn(),
      } as unknown as HrAccessService;
      const cards = new ScorecardService(
        db,
        db.getRepository(Scorecard),
        db.getRepository(ScorecardVersion),
        db.getRepository(ScoringPolicy),
        db.getRepository(ScoringPolicyVersion),
        db.getRepository(ScorecardTemplate),
        db.getRepository(KpiAssignment),
        db.getRepository(KpiDefinitionVersion),
        db.getRepository(KpiTargetRevision),
        db.getRepository(KpiPeriod),
        {} as KpiService,
        access,
      );
      const evaluations = new EvaluationService(
        db,
        access,
        cards,
        {
          completeAllOpenForEntity: jest.fn(),
        } as unknown as ActionItemsService,
        {} as NotificationsService,
      );
      const finalizer = {
        ...hr,
        id: 105,
        permissions: ['kpi:administer', 'data_scope:company'],
      };
      const reviewer = {
        ...hr,
        permissions: ['kpi_evaluations:hr-review', 'data_scope:company'],
      };
      const finalIds: number[] = [];
      for (const mode of ['weighted', 'strategic'] as const) {
        const [card] = await db.query(
          "INSERT INTO phase2_scorecards(company_id,code,subject_type,subject_id,period_id,organization_snapshot,status,created_by) VALUES($1,$2,'employee',$3,$4,'{}','published',1) RETURNING id",
          [
            companyId,
            `${marker}_${mode}`,
            employee.employeeId,
            assignment.periodId,
          ],
        );
        const entries = [
          {
            assignmentId,
            definitionVersionId: assignment.definitionVersionId,
            targetRevisionId: target.id,
            required: true,
            weight: mode === 'weighted' ? '100' : '0',
          },
        ];
        await db.query(
          "INSERT INTO phase2_scorecard_versions(company_id,scorecard_id,version,name,mode,entries,published_at,created_by) VALUES($1,$2,1,'Review scorecard',$3,$4,now(),1)",
          [companyId, card.id, mode, JSON.stringify(entries)],
        );
        const [template] = await db.query(
          'INSERT INTO phase4_evaluation_templates(company_id,code,created_by) VALUES($1,$2,1) RETURNING id',
          [companyId, `${marker}_${mode}`],
        );
        const [version] = await db.query(
          "INSERT INTO phase4_evaluation_template_versions(company_id,template_id,version,name,config,published_at,created_by) VALUES($1,$2,1,'Review template',$3,now(),1) RETURNING id",
          [
            companyId,
            template.id,
            JSON.stringify({
              competencies: [],
              scale: [
                { value: 1, label: 'Low' },
                { value: 2, label: 'High' },
              ],
              requireHrReview: false,
            }),
          ],
        );
        const [cycle] = await db.query(
          "INSERT INTO phase4_evaluation_cycles(company_id,code,name,frequency,period_id,template_version_id,start_date,end_date,status,created_by) VALUES($1,$2,'Review cycle','monthly',$3,$4,'2028-01-01','2028-01-31','open',1) RETURNING id",
          [companyId, `${marker}_${mode}`, assignment.periodId, version.id],
        );
        const row = await evaluations.enroll(finalizer, Number(cycle.id), {
          employeeId: employee.employeeId,
          managerEmployeeId: manager.employeeId,
          scorecardId: Number(card.id),
        });
        const savedSelf = await evaluations.saveSelf(employee, row.id, {
          rowVersion: row.rowVersion,
          achievements: 'Resolved requests',
          challenges: '',
          observations: '',
          developmentNeeds: '',
          futureGoals: '',
          comments: '',
        });
        const submitted = await evaluations.submitSelf(employee, row.id, {
          rowVersion: savedSelf.rowVersion,
        });
        const savedManager = await evaluations.saveManager(manager, row.id, {
          rowVersion: submitted.rowVersion,
          competencyRatings: {},
          strengths: '',
          developmentNeeds: '',
          feedback: '',
          recommendations: '',
        });
        const reviewed = await evaluations.managerAction(
          manager,
          row.id,
          'submit',
          { rowVersion: savedManager.rowVersion },
        );
        const approved = await evaluations.hrAction(
          reviewer,
          row.id,
          'approve',
          { rowVersion: reviewed.rowVersion },
        );
        expect(approved).toMatchObject({
          status: 'approved',
          canReviewAsHr: true,
          canAdminister: false,
        });
        await expect(
          evaluations.finalize(reviewer, row.id, {
            rowVersion: approved.rowVersion,
          }),
        ).rejects.toThrow(ForbiddenException);
        expect(await evaluations.get(finalizer, row.id)).toMatchObject({
          scorecardReadyForFinalization: true,
          canReviewAsHr: false,
          canAdminister: true,
        });
        const finished = await evaluations.finalize(finalizer, row.id, {
          rowVersion: approved.rowVersion,
        });
        expect(finished).toMatchObject({
          status: 'finalized',
          finalSnapshot: {
            scorecard: {
              overallScore: mode === 'weighted' ? '75' : null,
              entries: [{ actual: 15 }],
            },
          },
        });
        const acknowledged = await evaluations.acknowledge(employee, row.id, {
          status: 'acknowledged',
        });
        expect(acknowledged.ackStatus).toBe('acknowledged');
        finalIds.push(row.id);
      }
      const correction = await service.correction(hr, result.id);
      const updated = await service.update(employee, result.id, {
        rowVersion: correction.current!.rowVersion,
        actual: 18,
      });
      const submitted = await service.submit(
        employee,
        result.id,
        updated.current!.rowVersion,
      );
      await service.decide(hr, result.id, 'approved', {
        rowVersion: submitted.current!.rowVersion,
      });
      for (const id of finalIds) {
        expect(await evaluations.get(employee, id)).toMatchObject({
          scorecard: { entries: [{ actual: 15 }] },
        });
      }
    });
  },
);
