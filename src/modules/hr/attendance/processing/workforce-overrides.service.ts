import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

export type WorkforceOverride = {
  id: string;
  origin: 'SHIFT_SCHEDULE' | 'PUBLISHED_EMPLOYEE_SCHEDULE';
  effective_from: string;
  effective_to: string | null;
  shift_id: number | null;
  work_schedule_id: number | null;
  holiday_id: number | null;
  is_off_day: boolean;
  remarks: string | null;
};

@Injectable()
export class WorkforceOverridesService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async listForRange(
    companyId: number,
    employeeId: number,
    dateFrom: string,
    dateTo: string,
  ): Promise<WorkforceOverride[]> {
    return this.dataSource.query<WorkforceOverride[]>(
      `SELECT id::text, origin, effective_from::text, effective_to::text, shift_id,
              work_schedule_id, holiday_id, is_off_day, remarks
       FROM workforce_schedule_overrides
       WHERE company_id = $1 AND employee_id = $2 AND revoked_at IS NULL
         AND effective_from <= $4::date AND (effective_to IS NULL OR effective_to >= $3::date)
       ORDER BY precedence ASC, effective_from DESC, schedule_date DESC, recorded_at DESC, workforce_schedule_overrides.id DESC`,
      [companyId, employeeId, dateFrom, dateTo],
    );
  }
}
