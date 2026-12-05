import { AttendanceExemptionService } from './attendance-exemption.service';

describe('AttendanceExemptionService', () => {
  const setup = (
    employee = { id: 1, attendance_exempt_from: null as string | null },
  ) => {
    const employeeRepository = {
      find: jest.fn(async () => [employee]),
      update: jest.fn(async () => undefined),
    };
    const recalculationService = {
      refreshSummaries: jest.fn(async () => ({ job: { id: 99 } })),
    };
    const service = new AttendanceExemptionService(
      employeeRepository as never,
      recalculationService as never,
    );
    return { service, employeeRepository, recalculationService };
  };

  it('saves the exemption and recalculates from its start date', async () => {
    const { service, employeeRepository, recalculationService } = setup();

    await service.updateExemptions(10, 5, {
      employee_ids: [1],
      exempt_from: '2026-09-01',
    });

    expect(employeeRepository.update).toHaveBeenCalled();
    expect(recalculationService.refreshSummaries).toHaveBeenCalledWith(
      10,
      5,
      expect.objectContaining({ start_date: '2026-09-01', employee_id: 1 }),
    );
  });

  it('recalculates from the old exemption start when clearing it', async () => {
    const { service, recalculationService } = setup({
      id: 1,
      attendance_exempt_from: '2026-07-01',
    });

    await service.updateExemptions(10, 5, {
      employee_ids: [1],
      exempt_from: null,
    });

    expect(recalculationService.refreshSummaries).toHaveBeenCalledWith(
      10,
      5,
      expect.objectContaining({ start_date: '2026-07-01' }),
    );
  });
});
