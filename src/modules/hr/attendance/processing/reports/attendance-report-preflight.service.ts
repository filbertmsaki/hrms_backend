import { Injectable, Logger } from '@nestjs/common';
import { AttendanceEventIngestionService } from '../attendance-event-ingestion.service';
import { AttendanceProcessingService } from '../attendance-processing.service';

/**
 * Ensures a company's attendance for a single date is fully processed -
 * every source (device/Hikvision raw logs, mobile/manual punches) ingested
 * into processed events, and daily summaries rebuilt from them - right
 * before a report is generated for that date. Scheduled/manual attendance
 * reports must never read a partially-processed day.
 *
 * Mirrors what `AttendanceProcessingCronService` already does on its
 * interval, just run synchronously and scoped to one company/date so a
 * report never has to wait for the next cron tick.
 */
@Injectable()
export class AttendanceReportPreflightService {
  private readonly logger = new Logger(AttendanceReportPreflightService.name);

  constructor(
    private readonly eventIngestionService: AttendanceEventIngestionService,
    private readonly attendanceProcessingService: AttendanceProcessingService,
  ) {}

  /**
   * Fail the report if processing fails, rather than silently producing a
   * report that appears current but may contain stale attendance data.
   */
  async ensureFullyProcessed(
    companyId: number,
    reportDate: string,
  ): Promise<void> {
    await this.processPendingMobilePunches(companyId);
    await this.rebuildFromAllDeviceLogs(companyId, reportDate);
  }

  private async processPendingMobilePunches(companyId: number): Promise<void> {
    try {
      const batchSize = Number(
        process.env.ATTENDANCE_MOBILE_EVENT_BATCH_SIZE ?? 200,
      );
      const limit =
        Number.isFinite(batchSize) && batchSize > 0
          ? Math.floor(batchSize)
          : 200;
      // Bound the work so a continuously growing queue cannot hold a report
      // worker indefinitely. Fail closed if the backlog cannot be drained.
      for (let batch = 0; batch < 1000; batch++) {
        const result =
          await this.eventIngestionService.processPendingMobilePunches(
            limit,
            companyId,
          );
        if (result.failed > 0) {
          throw new Error(
            'Mobile punch ingestion failed during report preflight',
          );
        }
        if (result.selected < limit) return;
      }
      throw new Error('Mobile punch backlog exceeds report preflight limit');
    } catch (error) {
      this.logger.warn(
        `Pre-report mobile punch ingestion failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }
  }

  private async rebuildFromAllDeviceLogs(
    companyId: number,
    reportDate: string,
  ): Promise<void> {
    try {
      // Unlike processIncrementalDate (which only touches PENDING/FAILED raw
      // logs), processRange reprocesses every raw log for the date - upserts
      // are keyed by source, so re-running it is safe - and always rebuilds
      // daily summaries for the whole date, catching drift from schedule or
      // policy changes that an incremental catch-up would miss.
      const result = await this.attendanceProcessingService.processRange(
        companyId,
        {
          start_date: reportDate,
          end_date: reportDate,
          rebuild_summaries: true,
        },
      );
      if (result.processedFailed > 0) {
        throw new Error('Device attendance processing was incomplete');
      }
    } catch (error) {
      this.logger.warn(
        `Pre-report attendance processing failed for company ${companyId} on ${reportDate}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }
  }
}
