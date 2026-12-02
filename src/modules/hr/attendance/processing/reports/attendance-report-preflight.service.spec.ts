import { AttendanceReportPreflightService } from './attendance-report-preflight.service';

describe('AttendanceReportPreflightService', () => {
  function buildService(overrides?: {
    processPendingMobilePunches?: jest.Mock;
    processRange?: jest.Mock;
  }) {
    const processPendingMobilePunches =
      overrides?.processPendingMobilePunches ??
      jest.fn().mockResolvedValue({ selected: 0, processed: 0, failed: 0 });
    const processRange =
      overrides?.processRange ?? jest.fn().mockResolvedValue({});

    const eventIngestionService = {
      processPendingMobilePunches,
    } as never;
    const attendanceProcessingService = {
      processRange,
    } as never;

    const service = new AttendanceReportPreflightService(
      eventIngestionService,
      attendanceProcessingService,
    );

    return { service, processPendingMobilePunches, processRange };
  }

  it('ingests pending mobile punches before rebuilding summaries from all device logs', async () => {
    const { service, processPendingMobilePunches, processRange } =
      buildService();

    await service.ensureFullyProcessed(7, '2026-08-19');

    expect(processPendingMobilePunches).toHaveBeenCalledTimes(1);
    expect(processPendingMobilePunches).toHaveBeenCalledWith(200, 7);
    expect(processRange).toHaveBeenCalledWith(7, {
      start_date: '2026-08-19',
      end_date: '2026-08-19',
      rebuild_summaries: true,
    });
  });

  it('drains company mobile punches across batches', async () => {
    const processPendingMobilePunches = jest
      .fn()
      .mockResolvedValueOnce({ selected: 200, processed: 200, failed: 0 })
      .mockResolvedValueOnce({ selected: 1, processed: 1, failed: 0 });
    const { service, processRange } = buildService({
      processPendingMobilePunches,
    });
    await service.ensureFullyProcessed(7, '2026-08-19');
    expect(processPendingMobilePunches).toHaveBeenCalledTimes(2);
    expect(processRange).toHaveBeenCalledTimes(1);
  });

  it('fails when individual mobile punches fail to process', async () => {
    const processPendingMobilePunches = jest
      .fn()
      .mockResolvedValue({ selected: 1, processed: 0, failed: 1 });
    const { service, processRange } = buildService({
      processPendingMobilePunches,
    });
    await expect(service.ensureFullyProcessed(7, '2026-08-19')).rejects.toThrow(
      'Mobile punch ingestion failed',
    );
    expect(processRange).not.toHaveBeenCalled();
  });

  it('fails the report when mobile punch ingestion fails', async () => {
    const processPendingMobilePunches = jest
      .fn()
      .mockRejectedValue(new Error('ingestion boom'));
    const { service, processRange } = buildService({
      processPendingMobilePunches,
    });

    await expect(service.ensureFullyProcessed(7, '2026-08-19')).rejects.toThrow(
      'ingestion boom',
    );
    expect(processRange).not.toHaveBeenCalled();
  });

  it('fails the report when the device log rebuild fails', async () => {
    const processRange = jest.fn().mockRejectedValue(new Error('range boom'));
    const { service } = buildService({ processRange });

    await expect(service.ensureFullyProcessed(7, '2026-08-19')).rejects.toThrow(
      'range boom',
    );
  });

  it('fails when device processing reports partial failure', async () => {
    const processRange = jest.fn().mockResolvedValue({ processedFailed: 1 });
    const { service } = buildService({ processRange });
    await expect(service.ensureFullyProcessed(7, '2026-08-19')).rejects.toThrow(
      'Device attendance processing was incomplete',
    );
  });
});
