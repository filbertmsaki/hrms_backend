import { BadRequestException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../../../../common/interfaces/authenticated-user.interface';
import { DailyActivityService } from './daily-activity.service';
import { DailyActivityEntry } from '../entities/daily-activity.entities';

const actor = { employeeId: 12 } as AuthenticatedUser;
const report = { companyId: 7, employeeId: 12, activityDate: '2026-11-30' };
const assignment = {
  id: 31,
  companyId: 7,
  subjectType: 'employee',
  subjectId: 12,
  status: 'active',
  periodId: 9,
  definitionVersionId: 4,
};
const period = {
  id: 9,
  companyId: 7,
  label: 'November',
  startDate: '2026-11-01',
  endDate: '2026-11-30',
};

function createService() {
  const kpiAssignmentRepository = {
    find: jest.fn().mockResolvedValue([assignment]),
    findOne: jest.fn().mockResolvedValue(assignment),
  };
  const kpiPeriodRepository = {
    find: jest.fn().mockResolvedValue([period]),
    findOne: jest.fn().mockResolvedValue(period),
  };
  const kpiVersionRepository = {
    find: jest
      .fn()
      .mockResolvedValue([{ id: 4, companyId: 7, name: 'Resolved incidents' }]),
  };
  const service = Object.assign(Object.create(DailyActivityService.prototype), {
    hrAccessService: { ensureActorCompanyId: () => 7 },
    kpiAssignmentRepository,
    kpiPeriodRepository,
    kpiVersionRepository,
  }) as DailyActivityService;
  return { service, kpiAssignmentRepository, kpiPeriodRepository };
}

describe('daily activity KPI links', () => {
  it.each([
    [{ value: 0 }, 'MANAGER_REVIEW_PENDING', 'PENDING'],
    [{ numerator: 2, denominator: 3 }, 'MANAGER_REVIEW_PENDING', 'PENDING'],
    [null, 'APPROVED', 'NOT_REQUIRED'],
  ])(
    'routes a completed activity with measurement %j under auto-approval policy',
    async (kpiMeasurement, reportStatus, reviewStatus) => {
      const { service } = createService();
      const storedReport = {
        ...report,
        id: 4,
        status: 'RETURNED_FOR_CORRECTION',
        policySnapshot: { manager_review_required: false },
      };
      const entry = {
        status: 'COMPLETED',
        kpiAssignmentId: 31,
        kpiMeasurement,
      };
      const entryRepository = {
        find: jest.fn().mockResolvedValue([entry]),
        save: jest.fn(),
      };
      const reportRepository = {
        findOne: jest.fn().mockResolvedValue(storedReport),
        save: jest.fn().mockImplementation((value) => value),
      };
      const manager = {
        getRepository: (entity: unknown) =>
          entity === DailyActivityEntry ? entryRepository : reportRepository,
      };
      const createManagerActionItem = jest.fn();
      Object.assign(service, {
        dataSource: {
          transaction: (callback: (value: typeof manager) => unknown) =>
            callback(manager),
        },
        completedFieldVisits: jest.fn().mockResolvedValue([]),
        assertRequiredEvidence: jest.fn(),
        attendanceRepository: { findOne: jest.fn().mockResolvedValue(null) },
        configService: { get: (_name: string, fallback: string) => fallback },
        getEmployee: jest.fn(),
        createManagerActionItem,
        notifyManagerActivityCompleted: jest.fn(),
        exceptionService: { reconcileForEmployeeDate: jest.fn() },
        auditService: { log: jest.fn() },
        getReportResponse: (value: unknown) => value,
      });
      await expect(
        service.submitMyDailyReport(actor, 4, {
          employee_summary: 'Corrected work',
          client_request_id: '723c8e48-335b-468d-9d51-d1cf5676502e',
        }),
      ).resolves.toMatchObject({ status: reportStatus });
      expect(entryRepository.save).toHaveBeenCalledWith([
        expect.objectContaining({ reviewStatus }),
      ]);
      expect(createManagerActionItem).toHaveBeenCalledTimes(
        kpiMeasurement ? 1 : 0,
      );
    },
  );
  it('lists only assignments for the signed-in employee and activity date', async () => {
    const { service, kpiAssignmentRepository } = createService();
    expect(await service.listMyKpiAssignments(actor, '2026-11-30')).toEqual([
      {
        id: 31,
        name: 'Resolved incidents',
        periodId: 9,
        periodLabel: 'November',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      },
    ]);
    expect(kpiAssignmentRepository.find).toHaveBeenCalledWith({
      where: {
        companyId: 7,
        subjectType: 'employee',
        subjectId: 12,
        status: 'active',
      },
      order: { id: 'DESC' },
    });
    expect(await service.listMyKpiAssignments(actor, '2026-12-01')).toEqual([]);
  });

  it('rejects a KPI outside the employee scope or reporting period', async () => {
    const { service, kpiAssignmentRepository, kpiPeriodRepository } =
      createService();
    const validate = (
      service as unknown as {
        assertKpiAssignmentForReport: (
          report: typeof report,
          id: number,
        ) => Promise<void>;
      }
    ).assertKpiAssignmentForReport.bind(service);
    await expect(validate(report, 31)).resolves.toBeUndefined();
    kpiAssignmentRepository.findOne.mockResolvedValueOnce(null);
    await expect(validate(report, 31)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    kpiPeriodRepository.findOne.mockResolvedValueOnce({
      ...period,
      endDate: '2026-11-29',
    });
    await expect(validate(report, 31)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
