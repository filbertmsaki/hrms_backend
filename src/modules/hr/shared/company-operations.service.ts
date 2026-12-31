import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';

export type CompanyBusinessClock = {
  companyId: number;
  date: string;
  time: string;
  timezone: string;
};

@Injectable()
export class CompanyOperationsService {
  private readonly logger = new Logger(CompanyOperationsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly locks: PostgresAdvisoryLockService,
  ) {}

  private readClocks(now: Date, companyId: number | null) {
    // Keep the same validated timezone and UTC fallback as workforce_company_today.
    return this.db.query<CompanyBusinessClock[]>(
      `SELECT company.id AS "companyId", local.at::date::text AS date,
              to_char(local.at, 'HH24:MI') AS time, COALESCE(zone.name, 'UTC') AS timezone
       FROM companies company
       LEFT JOIN pg_timezone_names zone ON zone.name = company.metadata->>'timezone'
       CROSS JOIN LATERAL (SELECT timezone(COALESCE(zone.name, 'UTC'), $1::timestamptz) AS at) local
       WHERE ($2::int IS NULL AND company.status = 'active') OR company.id = $2
       ORDER BY company.id`,
      [now, companyId],
    );
  }

  async companyDate(companyId: number, now = new Date()) {
    const [clock] = await this.readClocks(now, companyId);
    return clock?.date ?? now.toISOString().slice(0, 10);
  }

  activeClocks(now = new Date()) {
    return this.readClocks(now, null);
  }

  async runDaily(
    job: string,
    earliestTime: string,
    work: (clock: CompanyBusinessClock) => Promise<unknown>,
    now = new Date(),
  ) {
    const clocks = await this.activeClocks(now);
    for (const clock of clocks) {
      if (clock.time < earliestTime) continue;
      const { companyId, date } = clock;
      try {
        await this.locks.runWithLock(
          `company-operations:${companyId}:${job}:${date}`,
          async () => {
            const [due] = await this.db.query<{ id: number }[]>(
              `SELECT id FROM companies WHERE id = $1 AND status = 'active'
             AND NOT EXISTS (SELECT 1 FROM company_operations_runs
               WHERE company_id = $1 AND job = $2 AND business_date = $3::date)`,
              [companyId, job, date],
            );
            if (!due) return;
            await work(clock);
            await this.db.query(
              `INSERT INTO company_operations_runs (company_id, job, business_date)
             VALUES ($1, $2, $3::date) ON CONFLICT DO NOTHING`,
              [companyId, job, date],
            );
          },
        );
      } catch (error) {
        this.logger.error(
          `Company ${companyId} ${job} failed for ${date}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }
  }
}
