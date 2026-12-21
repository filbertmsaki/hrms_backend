import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import { DataSource, EntityManager } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import { normalizeDateInput } from '../../shared/hr.utils';

const directions = new Set(['IN', 'OUT', 'BREAK_IN', 'BREAK_OUT']);
const headers = ['employee_no', 'attendance_date', 'event_time', 'direction'];
export type AttendanceImportFile = { buffer: Buffer; originalname: string };

type ImportRow = {
  row: number;
  employeeNo: string;
  employeeId: number;
  branchId: number | null;
  attendanceDate: string;
  eventTime: string;
  direction: string;
  key: string;
};

@Injectable()
export class AttendancePunchImportService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
  ) {}

  async preview(actor: AuthenticatedUser, file?: AttendanceImportFile) {
    const companyId = await this.companyId(actor);
    const parsed = await this.parse(companyId, file, this.dataSource.manager);
    return {
      sha256: parsed.sha256,
      valid_rows: parsed.rows.length,
      errors: parsed.errors,
    };
  }

  async import(
    actor: AuthenticatedUser,
    file: AttendanceImportFile | undefined,
    sha256: string,
  ) {
    const companyId = await this.companyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock_shared(41951, $1)', [
        companyId,
      ]);
      const parsed = await this.parse(companyId, file, manager);
      if (parsed.sha256 !== sha256)
        throw new BadRequestException('Preview this file before importing it.');
      if (parsed.errors.length)
        throw new BadRequestException({
          message: 'Correct invalid attendance rows before importing.',
          errors: parsed.errors,
        });

      const [batch] = await manager.query<{ id: number }[]>(
        `INSERT INTO attendance_punch_imports (company_id, file_name, file_hash, imported_by)
         VALUES ($1, $2, $3, $4) ON CONFLICT (company_id, file_hash) DO NOTHING RETURNING id`,
        [
          companyId,
          file!.originalname.slice(0, 255),
          sha256,
          actor.companyMembershipId,
        ],
      );
      if (!batch) return { imported: 0, duplicates: parsed.rows.length };

      const [result] = await manager.query<{ count: number }[]>(
        `WITH raw AS (
           SELECT * FROM jsonb_to_recordset($1::jsonb) AS incoming(
             row integer, "employeeId" integer, "employeeNo" text, "branchId" integer,
             "attendanceDate" date, "eventTime" timestamptz, direction text, key text
           )
         ), inserted AS (
           INSERT INTO attendance_processed_events (
             company_id, employee_id, employee_no, branch_id, attendance_date, event_time, direction,
             source, source_id, source_key, raw_payload_snapshot, event_type
           ) SELECT $2, "employeeId", "employeeNo", "branchId", "attendanceDate", "eventTime" AT TIME ZONE 'UTC',
             direction::attendance_processed_events_direction_enum, 'MANUAL', $3, key,
             to_json(raw), 'HR_SPREADSHEET_IMPORT'
           FROM raw ON CONFLICT (source_key) DO NOTHING RETURNING employee_id, attendance_date
         ), queued AS (
           INSERT INTO attendance_recalculation_jobs
             (company_id, employee_id, date_from, date_to, requested_by_company_user_id, metadata)
           SELECT $2, employee_id, attendance_date, attendance_date, $4,
             json_build_object('source', 'PUNCH_IMPORT', 'import_id', $3::integer, 'refresh_mode', 'summaries_only')
           FROM (SELECT DISTINCT employee_id, attendance_date FROM inserted) targets
         ) SELECT count(*)::integer AS count FROM inserted`,
        [
          JSON.stringify(parsed.rows),
          companyId,
          batch.id,
          actor.companyMembershipId,
        ],
      );
      return {
        import_id: batch.id,
        imported: result.count,
        duplicates: parsed.rows.length - result.count,
      };
    });
  }

  private async parse(
    companyId: number,
    file: AttendanceImportFile | undefined,
    manager: EntityManager,
  ) {
    if (!file?.buffer.length || !/\.(csv|xlsx)$/i.test(file.originalname)) {
      throw new BadRequestException('Upload a CSV or XLSX attendance file.');
    }
    const workbook = new ExcelJS.Workbook();
    try {
      if (/\.csv$/i.test(file.originalname)) {
        await workbook.csv.read(Readable.from(file.buffer), {
          map: (value: string) => value,
        });
      } else {
        await workbook.xlsx.load(file.buffer as unknown as ExcelJS.Buffer);
      }
    } catch {
      throw new BadRequestException(
        'The attendance spreadsheet could not be read.',
      );
    }

    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount < 2 || sheet.rowCount > 2001) {
      throw new BadRequestException(
        'Include a header and up to 2,000 punch rows.',
      );
    }
    const columns = new Map<string, number>();
    sheet.getRow(1).eachCell((cell, column) =>
      columns.set(
        cell.text
          .trim()
          .replace(/^\uFEFF/, '')
          .toLowerCase(),
        column,
      ),
    );
    if (headers.some((header) => !columns.has(header))) {
      throw new BadRequestException(
        `Required columns are ${headers.join(', ')}.`,
      );
    }
    const entries: { row: number; values: string[] }[] = [];
    sheet.eachRow((row, number) => {
      if (number > 1)
        entries.push({
          row: number,
          values: headers.map((header) =>
            row.getCell(columns.get(header)!).text.trim(),
          ),
        });
    });
    if (!entries.length)
      throw new BadRequestException('The spreadsheet contains no punches.');
    const employees = await manager.query<
      {
        id: number;
        employee_no: string;
        primary_branch_id: number | null;
        hire_date: string | null;
        exit_date: string | null;
      }[]
    >(
      `SELECT id, employee_no, primary_branch_id, hire_date::text AS hire_date, exit_date::text AS exit_date
       FROM employees WHERE company_id = $1 AND employee_no = ANY($2)`,
      [companyId, [...new Set(entries.map((entry) => entry.values[0]))]],
    );
    const byNumber = new Map(
      employees.map((employee) => [employee.employee_no, employee]),
    );
    const locked = await manager.query<
      { start_date: string; end_date: string }[]
    >(
      `SELECT start_date::text AS start_date, end_date::text AS end_date FROM attendance_periods WHERE company_id = $1 AND status = 'LOCKED'`,
      [companyId],
    );
    const errors: { row: number; message: string }[] = [];
    const rows: ImportRow[] = [];
    for (const {
      row,
      values: [employeeNo, date, timestamp, punchType],
    } of entries) {
      try {
        const employee = byNumber.get(employeeNo);
        if (!employee)
          throw new Error(
            'Employee number was not found in the active company.',
          );
        const attendanceDate = normalizeDateInput(date, 'attendance_date');
        if (date !== attendanceDate)
          throw new Error('Use YYYY-MM-DD for attendance_date.');
        if (
          (employee.hire_date && date < employee.hire_date) ||
          (employee.exit_date && date > employee.exit_date)
        ) {
          throw new Error('Date is outside the employee’s employment dates.');
        }
        if (
          locked.some(
            (period) => date >= period.start_date && date <= period.end_date,
          )
        )
          throw new ConflictException('Attendance is locked for this date.');
        if (
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(
            timestamp,
          ) ||
          !Number.isFinite(Date.parse(timestamp))
        ) {
          throw new Error(
            'Use an ISO timestamp with an explicit timezone, such as 2026-12-10T08:15:00+03:00.',
          );
        }
        const direction = punchType.toUpperCase();
        if (!directions.has(direction))
          throw new Error('Direction must be IN, OUT, BREAK_IN, or BREAK_OUT.');
        const eventTime = new Date(timestamp).toISOString();
        if (
          Math.abs(
            Date.parse(eventTime.slice(0, 10)) - Date.parse(attendanceDate),
          ) > 86400000
        ) {
          throw new Error(
            'Punch time does not match the attendance date or an adjacent overnight date.',
          );
        }
        rows.push({
          row,
          employeeNo,
          employeeId: employee.id,
          branchId: employee.primary_branch_id,
          attendanceDate,
          eventTime,
          direction,
          key: `MANUAL:${companyId}:${employee.id}:${eventTime}:${direction}`,
        });
      } catch (error) {
        errors.push({
          row,
          message: error instanceof Error ? error.message : 'Invalid punch.',
        });
      }
    }
    return {
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
      rows,
      errors,
    };
  }

  private async companyId(actor: AuthenticatedUser) {
    if (
      !actor.companyId ||
      !actor.companyMembershipId ||
      (await this.access.getAccessibleEmployeeIds(actor)) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide attendance administration is required for punch imports.',
      );
    }
    return actor.companyId;
  }
}
