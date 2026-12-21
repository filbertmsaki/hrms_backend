import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { EmployeeDailySchedule } from './entities/employee-daily-schedule.type';

export type WorkforceDayAssignment = {
  id: number;
  date: string;
  kind: 'SHIFT' | 'ON_CALL' | 'STANDBY';
  shift_id: number | null;
  starts_at: Date | null;
  ends_at: Date | null;
  reason: string;
};

@Injectable()
export class WorkforceOrganizationService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async dayAssignments(
    companyId: number,
    employeeId: number,
    from: string,
    through = from,
  ) {
    return this.dataSource.query<WorkforceDayAssignment[]>(
      `SELECT id,attendance_date::text AS date,kind,shift_id,starts_at,ends_at,reason
        FROM workforce_day_assignments WHERE company_id=$1 AND employee_id=$2 AND attendance_date BETWEEN $3 AND $4
          AND cancelled_at IS NULL
        ORDER BY attendance_date,id`,
      [companyId, employeeId, from, through],
    );
  }

  dailyPlans(
    companyId: number,
    employeeId: number,
    from: string,
    through: string,
  ) {
    return this.dataSource.query<
      { date: string; snapshot: EmployeeDailySchedule }[]
    >(
      `SELECT attendance_date::text AS date,schedule_snapshot AS snapshot FROM workforce_daily_plans
       WHERE company_id=$1 AND employee_id=$2 AND attendance_date BETWEEN $3 AND $4 AND NOT stale`,
      [companyId, employeeId, from, through],
    );
  }

  async employmentAt(companyId: number, employeeId: number, date: string) {
    const [state] = await this.dataSource.query<
      {
        hire_date: string | null;
        exit_date: string | null;
        employment_status: string;
      }[]
    >(
      'SELECT hire_date::text,exit_date::text,employment_status FROM workforce_employment_on($1,$2,$3::date)',
      [companyId, employeeId, date],
    );
    return state;
  }

  async find(
    companyId: number,
    employeeId: number,
    date: string,
  ): Promise<
    { branch_id: number | null; department_id: number | null } | undefined
  > {
    const [location] = await this.dataSource.query<
      {
        branch_id: number | null;
        department_id: number | null;
      }[]
    >(
      'SELECT branch_id, department_id FROM workforce_employee_organization_on($1, $2, $3::date)',
      [companyId, employeeId, date],
    );
    return location;
  }
}
