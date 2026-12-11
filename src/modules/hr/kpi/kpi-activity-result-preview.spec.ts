import { KpiService } from './kpi.service';

describe('KPI approved daily activity result preview', () => {
  function setup(mode: 'sum' | 'ratio', rows: Array<Record<string, unknown>>) {
    const query = {
      innerJoin: jest.fn(),
      select: jest.fn(),
      addSelect: jest.fn(),
      where: jest.fn(),
      andWhere: jest.fn(),
      orderBy: jest.fn(),
      addOrderBy: jest.fn(),
      getRawMany: jest.fn().mockResolvedValue(rows),
    };
    for (const key of [
      'innerJoin',
      'select',
      'addSelect',
      'where',
      'andWhere',
      'orderBy',
      'addOrderBy',
    ] as const)
      query[key].mockReturnValue(query);
    const service = Object.create(KpiService.prototype) as KpiService;
    const internal = service as unknown as Record<string, unknown>;
    internal.access = { ensureActorCompanyId: () => 4 };
    internal.assignments = {
      findOneBy: jest
        .fn()
        .mockResolvedValue({
          id: 10,
          companyId: 4,
          subjectType: 'employee',
          subjectId: 7,
          definitionVersionId: 2,
          periodId: 3,
        }),
    };
    internal.versions = {
      findOneBy: jest
        .fn()
        .mockResolvedValue({
          id: 2,
          activityAggregation: mode,
          measurementUnit: mode === 'sum' ? 'tickets' : '%',
        }),
    };
    internal.periods = {
      findOneBy: jest
        .fn()
        .mockResolvedValue({
          id: 3,
          startDate: '2026-12-01',
          endDate: '2026-12-31',
        }),
    };
    internal.db = {
      getRepository: () => ({ createQueryBuilder: () => query }),
    };
    return {
      service,
      actor: { employeeId: 7 } as Parameters<
        KpiService['activityResultPreview']
      >[0],
      query,
    };
  }

  it('sums only completed measurements on manager-approved reports', async () => {
    const { service, actor, query } = setup('sum', [
      {
        id: 1,
        title: 'Resolved tickets',
        activityDate: '2026-12-02',
        measurement: { value: 3 },
        entryStatus: 'COMPLETED',
        reviewStatus: 'APPROVED',
        reportStatus: 'APPROVED',
      },
      {
        id: 2,
        title: 'More tickets',
        activityDate: '2026-12-03',
        measurement: { value: 0 },
        entryStatus: 'COMPLETED',
        reviewStatus: 'APPROVED',
        reportStatus: 'APPROVED',
      },
      {
        id: 3,
        title: 'Awaiting review',
        activityDate: '2026-12-04',
        measurement: { value: 100 },
        entryStatus: 'COMPLETED',
        reviewStatus: 'PENDING',
        reportStatus: 'MANAGER_REVIEW_PENDING',
      },
    ]);
    const result = await service.activityResultPreview(actor, 10);
    expect(result.value).toBe(3);
    expect(result.sources).toHaveLength(2);
    expect(result.excluded).toEqual([
      {
        id: 3,
        title: 'Awaiting review',
        reason: 'Awaiting or missing manager approval',
      },
    ]);
    expect(query.andWhere).toHaveBeenCalledWith(
      'report.employeeId = :employeeId',
      { employeeId: 7 },
    );
  });

  it('calculates a ratio from totals and keeps zero denominators unavailable', async () => {
    const approved = {
      entryStatus: 'COMPLETED',
      reviewStatus: 'APPROVED',
      reportStatus: 'APPROVED',
      activityDate: '2026-12-02',
    };
    const first = setup('ratio', [
      {
        ...approved,
        id: 1,
        title: 'Week one',
        measurement: { numerator: 2, denominator: 4 },
      },
      {
        ...approved,
        id: 2,
        title: 'Week two',
        measurement: { numerator: 1, denominator: 2 },
      },
    ]);
    const result = await first.service.activityResultPreview(first.actor, 10);
    expect(result.value).toBe(50);
    expect(result).toMatchObject({
      numerator: 3,
      denominator: 6,
      available: true,
    });
    const second = setup('ratio', [
      {
        ...approved,
        id: 3,
        title: 'No eligible items',
        measurement: { numerator: 0, denominator: 0 },
      },
    ]);
    const empty = await second.service.activityResultPreview(second.actor, 10);
    expect(empty).toMatchObject({
      value: null,
      available: false,
      reason: 'The approved denominator is zero.',
    });
  });

  it('rejects a request for another employee assignment', async () => {
    const { service, actor } = setup('sum', []);
    (
      service as unknown as { assignments: { findOneBy: jest.Mock } }
    ).assignments.findOneBy.mockResolvedValue(null);
    await expect(service.activityResultPreview(actor, 10)).rejects.toThrow(
      'KPI assignment not found.',
    );
  });

  it('requires an employee identity before querying assignments', async () => {
    const { service, query } = setup('sum', []);
    await expect(
      service.activityResultPreview(
        { employeeId: null } as Parameters<
          KpiService['activityResultPreview']
        >[0],
        10,
      ),
    ).rejects.toThrow('Employee profile is required.');
    expect(query.getRawMany).not.toHaveBeenCalled();
  });
});
