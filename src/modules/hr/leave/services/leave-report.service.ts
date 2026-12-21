import { BadRequestException, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { writeTabularReport } from '../../../../common/utils/tabular-report';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { HrAccessService } from '../../shared/hr-access.service';
import { LeaveBalanceTransaction } from '../entities/leave-balance-transaction.entity';
import { LeaveBalance } from '../entities/leave-balance.entity';
import { LeaveEncashmentRequest } from '../entities/leave-encashment-request.entity';
import { LeaveRequestApproval } from '../entities/leave-request-approval.entity';
import { LeaveRequest } from '../entities/leave-request.entity';
import { LeaveBalanceTransactionTypeEnum } from '../enums/leave-balance-transaction-type.enum';
import { LeaveStatusEnum } from '../enums/leave-status.enum';
import {
  openingOrCarriedDays,
  calculateAvailableLeaveDays,
} from '../utils/leave-balance-rules.util';
import { leaveBusinessDate } from '../utils/leave-request-execution.util';
import { potentialMissedLeaveReturnSql } from '../utils/leave-return-evidence';

export type LeaveReportType =
  | 'balances'
  | 'taken'
  | 'pending'
  | 'by-department'
  | 'by-company'
  | 'utilization'
  | 'unpaid'
  | 'approval-history'
  | 'return-monitoring'
  | 'adjustments'
  | 'encashments';
export type LeaveReportFormat = 'xlsx' | 'csv' | 'pdf';

export type LeaveReportQuery = {
  fiscal_year?: string;
  from_date?: string;
  to_date?: string;
  department_id?: number;
  leave_type_id?: number;
};

type Column = { header: string; key: string; width: number };
type ReportData = {
  title: string;
  columns: Column[];
  rows: Record<string, unknown>[];
};

const PENDING = [
  LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER,
  LeaveStatusEnum.PENDING_HR,
  LeaveStatusEnum.IN_REVIEW,
];

const STATUS_LABELS: Record<string, string> = {
  pending_department_manager: 'Pending manager',
  pending_hr: 'Pending HR',
  in_review: 'Pending management',
};

const MAX_ROWS = 50_000;
const EMPLOYEE_COLUMNS: Column[] = [
  { header: 'Employee No', key: 'employee_no', width: 14 },
  { header: 'Employee', key: 'employee', width: 24 },
  { header: 'Leave Type', key: 'leave_type', width: 18 },
];

/** Server-side leave reports, scoped to what the actor may see. */
@Injectable()
export class LeaveReportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
  ) {}

  async build(
    companyId: number,
    type: LeaveReportType,
    query: LeaveReportQuery,
    actor: AuthenticatedUser,
  ): Promise<ReportData> {
    const year = /^\d{4}$/.test(query.fiscal_year ?? '')
      ? query.fiscal_year!
      : leaveBusinessDate().slice(0, 4);
    const from = query.from_date?.slice(0, 10) ?? `${year}-01-01`;
    const to = query.to_date?.slice(0, 10) ?? `${year}-12-31`;
    for (const date of [from, to]) {
      const parsed = new Date(`${date}T00:00:00.000Z`);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== date
      ) {
        throw new BadRequestException('Use valid YYYY-MM-DD report dates');
      }
    }
    if (from > to) throw new BadRequestException('from_date is after to_date');
    const allowed = await this.hrAccessService.getAccessibleEmployeeIds(actor);

    if (type === 'balances' || type === 'utilization') {
      return this.balances(
        companyId,
        year,
        query,
        allowed,
        type === 'utilization',
      );
    }
    if (type === 'by-department' || type === 'by-company') {
      return this.organizationSummary(
        companyId,
        from,
        to,
        query,
        allowed,
        type === 'by-department',
      );
    }
    if (type === 'approval-history')
      return this.approvalHistory(companyId, from, to, query, allowed);
    if (type === 'adjustments')
      return this.adjustments(companyId, from, to, query, allowed);
    if (type === 'return-monitoring')
      return this.returnMonitoring(companyId, from, to, query, allowed);
    if (type === 'encashments') {
      const permission = 'leave_encashment:finance_confirm';
      const financialScope = hasPermission(actor.permissions, permission)
        ? await this.hrAccessService.getAccessibleEmployeeIds(
            narrowActorToPermissions(actor, [permission]),
          )
        : undefined;
      return this.encashments(
        companyId,
        year,
        from,
        to,
        query,
        allowed,
        financialScope,
      );
    }
    return this.requests(companyId, type, from, to, query, allowed);
  }

  async send(
    response: Response,
    report: ReportData,
    format: LeaveReportFormat,
    filenameBase: string,
  ): Promise<void> {
    await writeTabularReport(response, report, format, filenameBase);
  }

  private async returnMonitoring(
    companyId: number,
    from: string,
    to: string,
    query: LeaveReportQuery,
    allowed: number[] | null,
  ): Promise<ReportData> {
    const builder = this.dataSource
      .getRepository(LeaveRequest)
      .createQueryBuilder('r')
      .innerJoin('r.employee', 'employee')
      .leftJoin('employee.primary_department', 'department')
      .select('r.leave_no', 'reference')
      .addSelect('employee.employee_no', 'employee_no')
      .addSelect(
        "concat_ws(' ', employee.first_name, employee.last_name)",
        'employee',
      )
      .addSelect('department.name', 'department')
      .addSelect('r.end_date::text', 'leave_end')
      .addSelect('r.expected_return_date::text', 'expected')
      .addSelect('r.actual_return_date::text', 'confirmed')
      .addSelect(
        `(SELECT MIN(s.attendance_date)::text FROM attendance_daily_summaries s
        WHERE s.company_id = r.company_id AND s.employee_id = r.employee_id
          AND s.attendance_date > r.end_date AND s.attendance_date <= :today
          AND (s.check_in_at IS NOT NULL OR s.check_out_at IS NOT NULL
            OR COALESCE(s.primary_status, s.attendance_status) IN ('PRESENT','HALF_DAY')))`,
        'attendance_observed',
      )
      .addSelect(
        `r.expected_return_date < :today AND ${potentialMissedLeaveReturnSql}`,
        'needs_review',
      )
      .where('r.company_id = :companyId', { companyId })
      .andWhere("r.status = 'approved' AND r.return_superseded_by_id IS NULL")
      .andWhere(
        'COALESCE(r.expected_return_date, r.end_date) BETWEEN :from AND :to',
        { from, to },
      )
      .setParameter('today', leaveBusinessDate())
      .orderBy('r.expected_return_date', 'ASC', 'NULLS LAST')
      .addOrderBy('r.id', 'ASC')
      .limit(MAX_ROWS);
    if (query.leave_type_id)
      builder.andWhere('r.leave_type_id = :leaveType', {
        leaveType: query.leave_type_id,
      });
    const rows = await this.scope(
      builder,
      'employee',
      query,
      allowed,
    ).getRawMany<Record<string, string | boolean | null>>();
    const today = leaveBusinessDate();
    return {
      title: 'Leave return monitoring',
      columns: [
        { header: 'Leave No', key: 'reference', width: 18 },
        { header: 'Employee No', key: 'employee_no', width: 16 },
        { header: 'Employee', key: 'employee', width: 28 },
        { header: 'Department', key: 'department', width: 23 },
        { header: 'Leave end', key: 'leave_end', width: 14 },
        { header: 'Expected return', key: 'expected', width: 17 },
        {
          header: 'Attendance observed',
          key: 'attendance_observed',
          width: 22,
        },
        { header: 'Confirmed return', key: 'confirmed', width: 20 },
        { header: 'Review status', key: 'review_status', width: 27 },
      ],
      rows: rows.map((row) => ({
        ...row,
        review_status: row.confirmed
          ? 'Confirmed'
          : row.attendance_observed
            ? 'Attendance observed'
            : row.needs_review
              ? 'Review needed'
              : row.expected === today
                ? 'Expected today'
                : typeof row.expected === 'string' && row.expected > today
                  ? 'Expected'
                  : 'Unconfirmed',
      })),
    };
  }

  private scope<T extends object>(
    qb: SelectQueryBuilder<T>,
    employeeAlias: string,
    query: LeaveReportQuery,
    allowed: number[] | null,
  ) {
    if (allowed !== null) {
      qb.andWhere(`${employeeAlias}.id IN (:...allowedIds)`, {
        allowedIds: allowed.length ? allowed : [0],
      });
    }
    if (query.department_id) {
      qb.andWhere(`${employeeAlias}.primary_department_id = :departmentId`, {
        departmentId: query.department_id,
      });
    }
    return qb;
  }

  private employeeColumns(row: Pick<LeaveRequest, 'employee' | 'leave_type'>) {
    return {
      employee_no: row.employee.employee_no,
      employee: `${row.employee.first_name} ${row.employee.last_name}`,
      leave_type: row.leave_type.name,
    };
  }

  private async approvalHistory(
    companyId: number,
    from: string,
    to: string,
    query: LeaveReportQuery,
    allowed: number[] | null,
  ): Promise<ReportData> {
    const qb = this.dataSource
      .getRepository(LeaveRequestApproval)
      .createQueryBuilder('approval')
      .innerJoinAndSelect('approval.leave_request', 'request')
      .innerJoinAndSelect('request.employee', 'employee')
      .innerJoinAndSelect('request.leave_type', 'leaveType')
      .where('request.company_id = :companyId', { companyId })
      .andWhere('request.start_date <= :to AND request.end_date >= :from', {
        from,
        to,
      })
      .andWhere('approval.acted_at IS NOT NULL');
    if (query.leave_type_id)
      qb.andWhere('request.leave_type_id = :leaveTypeId', {
        leaveTypeId: query.leave_type_id,
      });
    const decisions = await this.scope(qb, 'employee', query, allowed)
      .orderBy('approval.acted_at', 'DESC')
      .addOrderBy('approval.id', 'DESC')
      .take(MAX_ROWS)
      .getMany();
    return {
      title: 'Leave approval history',
      columns: [
        { header: 'Request', key: 'reference', width: 16 },
        ...EMPLOYEE_COLUMNS,
        { header: 'Cycle', key: 'cycle', width: 7 },
        { header: 'Stage', key: 'stage', width: 7 },
        { header: 'Approver ID', key: 'approver', width: 12 },
        { header: 'Decision', key: 'decision', width: 18 },
        { header: 'Decided at (UTC)', key: 'decided_at', width: 24 },
      ],
      rows: decisions.map((approval) => ({
        ...this.employeeColumns(approval.leave_request),
        reference: approval.leave_request.leave_no,
        cycle: approval.approval_cycle,
        stage: approval.approval_level,
        approver: approval.approver_company_user_id,
        decision: approval.action ?? approval.status,
        decided_at: approval.acted_at?.toISOString(),
      })),
    };
  }

  private async adjustments(
    companyId: number,
    from: string,
    to: string,
    query: LeaveReportQuery,
    allowed: number[] | null,
  ): Promise<ReportData> {
    const qb = this.dataSource
      .getRepository(LeaveBalanceTransaction)
      .createQueryBuilder('entry')
      .innerJoinAndSelect('entry.employee', 'employee')
      .innerJoinAndSelect('entry.leave_type', 'leaveType')
      .where('entry.company_id = :companyId', { companyId })
      .andWhere('entry.effective_date BETWEEN :from AND :to', { from, to })
      .andWhere('entry.transaction_type IN (:...types)', {
        types: [
          LeaveBalanceTransactionTypeEnum.ADJUSTMENT,
          LeaveBalanceTransactionTypeEnum.MANUAL_CORRECTION,
        ],
      });
    if (query.leave_type_id)
      qb.andWhere('entry.leave_type_id = :leaveTypeId', {
        leaveTypeId: query.leave_type_id,
      });
    const entries = await this.scope(qb, 'employee', query, allowed)
      .orderBy('entry.effective_date', 'DESC')
      .addOrderBy('entry.id', 'DESC')
      .take(MAX_ROWS)
      .getMany();
    return {
      title: 'Leave balance adjustments',
      columns: [
        { header: 'Ledger ID', key: 'id', width: 11 },
        ...EMPLOYEE_COLUMNS,
        { header: 'Effective', key: 'effective', width: 12 },
        { header: 'Type', key: 'type', width: 20 },
        { header: 'Before', key: 'before', width: 10 },
        { header: 'Change', key: 'change', width: 10 },
        { header: 'After', key: 'after', width: 10 },
        { header: 'Reverses ledger ID', key: 'reversed', width: 17 },
      ],
      rows: entries.map((entry) => ({
        ...this.employeeColumns(entry),
        id: entry.id,
        effective: entry.effective_date,
        type: entry.transaction_type,
        before: Number(entry.previous_balance_days),
        change: Number(entry.amount_days),
        after: Number(entry.new_balance_days),
        reversed: entry.reversed_transaction_id,
      })),
    };
  }

  private async encashments(
    companyId: number,
    year: string,
    from: string,
    to: string,
    query: LeaveReportQuery,
    allowed: number[] | null,
    financialScope: number[] | null | undefined,
  ): Promise<ReportData> {
    const qb = this.dataSource
      .getRepository(LeaveEncashmentRequest)
      .createQueryBuilder('entry')
      .innerJoinAndSelect('entry.employee', 'employee')
      .innerJoinAndSelect('entry.leave_type', 'leaveType')
      .where('entry.company_id = :companyId', { companyId })
      .andWhere('entry.fiscal_year = :year', { year });
    if (query.from_date)
      qb.andWhere('entry.created_at >= CAST(:from AS date)', { from });
    if (query.to_date)
      qb.andWhere("entry.created_at < CAST(:to AS date) + INTERVAL '1 day'", {
        to,
      });
    if (query.leave_type_id)
      qb.andWhere('entry.leave_type_id = :leaveTypeId', {
        leaveTypeId: query.leave_type_id,
      });
    const entries = await this.scope(qb, 'employee', query, allowed)
      .orderBy('entry.created_at', 'DESC')
      .addOrderBy('entry.id', 'DESC')
      .take(MAX_ROWS)
      .getMany();
    const financialEmployeeIds = new Set(financialScope ?? []);
    return {
      title: 'Leave encashment requests',
      columns: [
        { header: 'Request ID', key: 'id', width: 11 },
        ...EMPLOYEE_COLUMNS,
        { header: 'Requested days', key: 'requested', width: 14 },
        { header: 'Approved days', key: 'approved', width: 14 },
        { header: 'Decision', key: 'status', width: 13 },
        { header: 'Payment state', key: 'payment_status', width: 16 },
        { header: 'Payroll period', key: 'period', width: 14 },
        { header: 'Paid date', key: 'paid', width: 12 },
        ...(financialScope === undefined
          ? []
          : [
              { header: 'Currency', key: 'currency', width: 8 },
              { header: 'Payable amount', key: 'payable', width: 14 },
              { header: 'Payment reference', key: 'payment_ref', width: 18 },
            ]),
      ],
      rows: entries.map((entry) => ({
        ...this.employeeColumns(entry),
        id: entry.id,
        requested: Number(entry.requested_days),
        approved:
          entry.approved_days === null ? null : Number(entry.approved_days),
        status: entry.status,
        payment_status: entry.payment_status,
        period: entry.payroll_period_code,
        paid: entry.paid_at?.toISOString().slice(0, 10),
        ...(financialScope === null ||
        financialEmployeeIds.has(entry.employee_id)
          ? {
              currency: entry.currency,
              payable:
                entry.payable_amount === null
                  ? null
                  : Number(entry.payable_amount),
              payment_ref: entry.payment_reference,
            }
          : {}),
      })),
    };
  }

  private async balances(
    companyId: number,
    year: string,
    query: LeaveReportQuery,
    allowed: number[] | null,
    utilization: boolean,
  ): Promise<ReportData> {
    const qb = this.dataSource
      .getRepository(LeaveBalance)
      .createQueryBuilder('balance')
      .innerJoinAndSelect('balance.employee', 'employee')
      .leftJoinAndSelect('employee.primary_department', 'department')
      .innerJoinAndSelect('balance.leave_type', 'leaveType')
      .where('balance.company_id = :companyId', { companyId })
      .andWhere('balance.fiscal_year = :year', { year });
    if (query.leave_type_id) {
      qb.andWhere('balance.leave_type_id = :leaveTypeId', {
        leaveTypeId: query.leave_type_id,
      });
    }
    const rows = await this.scope(qb, 'employee', query, allowed)
      .orderBy('employee.first_name', 'ASC')
      .take(MAX_ROWS)
      .getMany();
    const n = (value: string | null | undefined) => Number(value ?? 0);
    return {
      title: `${utilization ? 'Leave utilization' : 'Leave balances'} ${year}`,
      columns: [
        { header: 'Employee No', key: 'employee_no', width: 14 },
        { header: 'Employee', key: 'employee', width: 28 },
        { header: 'Department', key: 'department', width: 22 },
        { header: 'Leave Type', key: 'leave_type', width: 20 },
        { header: 'Entitlement', key: 'entitlement', width: 12 },
        { header: 'Accrued', key: 'accrued', width: 10 },
        { header: 'Carried Forward', key: 'carried', width: 15 },
        { header: 'Adjusted', key: 'adjusted', width: 10 },
        { header: 'Used', key: 'used', width: 8 },
        { header: 'Pending', key: 'pending', width: 9 },
        { header: 'Expired', key: 'expired', width: 9 },
        { header: 'Available', key: 'available', width: 10 },
        ...(utilization
          ? [{ header: 'Used (%)', key: 'used_percent', width: 11 }]
          : []),
      ],
      rows: rows.map((balance) => {
        const available = calculateAvailableLeaveDays(balance);
        const used = n(balance.used_days);
        const total =
          available +
          used +
          n(balance.pending_days) +
          n(balance.approved_future_days);
        return {
          employee_no: balance.employee.employee_no,
          employee: `${balance.employee.first_name} ${balance.employee.last_name}`,
          department: balance.employee.primary_department?.name ?? '',
          leave_type: balance.leave_type.name,
          entitlement: n(balance.entitlement_days),
          accrued: n(balance.accrued_days),
          carried: openingOrCarriedDays(balance),
          adjusted: n(balance.adjusted_days),
          used,
          pending: n(balance.pending_days),
          expired: n(balance.expired_days),
          available: Math.round(available * 100) / 100,
          ...(utilization
            ? {
                used_percent:
                  total > 0 ? Math.round((used / total) * 10_000) / 100 : null,
              }
            : {}),
        };
      }),
    };
  }

  private async requests(
    companyId: number,
    type: 'taken' | 'pending' | 'unpaid',
    from: string,
    to: string,
    query: LeaveReportQuery,
    allowed: number[] | null,
  ): Promise<ReportData> {
    const qb = this.dataSource
      .getRepository(LeaveRequest)
      .createQueryBuilder('request')
      .innerJoinAndSelect('request.employee', 'employee')
      .leftJoinAndSelect('employee.primary_department', 'department')
      .innerJoinAndSelect('request.leave_type', 'leaveType')
      .where('request.company_id = :companyId', { companyId })
      .andWhere('request.start_date <= :to', { to })
      .andWhere('request.end_date >= :from', { from })
      .andWhere('request.status IN (:...statuses)', {
        statuses: type === 'pending' ? PENDING : [LeaveStatusEnum.APPROVED],
      });
    if (type === 'unpaid') qb.andWhere('leaveType.is_paid = false');
    if (query.leave_type_id) {
      qb.andWhere('request.leave_type_id = :leaveTypeId', {
        leaveTypeId: query.leave_type_id,
      });
    }
    const rows = await this.scope(qb, 'employee', query, allowed)
      .orderBy('request.start_date', 'ASC')
      .take(MAX_ROWS)
      .getMany();
    const now = Date.now();
    return {
      title: {
        taken: 'Leave taken',
        pending: 'Pending leave approvals',
        unpaid: 'Approved unpaid leave',
      }[type],
      columns: [
        { header: 'Leave No', key: 'leave_no', width: 16 },
        { header: 'Employee No', key: 'employee_no', width: 14 },
        { header: 'Employee', key: 'employee', width: 28 },
        { header: 'Department', key: 'department', width: 22 },
        { header: 'Leave Type', key: 'leave_type', width: 20 },
        { header: 'Start', key: 'start_date', width: 12 },
        { header: 'End', key: 'end_date', width: 12 },
        { header: 'Days', key: 'days', width: 8 },
        ...(type === 'pending'
          ? [
              { header: 'Stage', key: 'stage', width: 18 },
              { header: 'Days Waiting', key: 'waiting', width: 13 },
            ]
          : [{ header: 'Approved On', key: 'approved_at', width: 14 }]),
      ],
      rows: rows.map((request) => ({
        leave_no: request.leave_no,
        employee_no: request.employee.employee_no,
        employee: `${request.employee.first_name} ${request.employee.last_name}`,
        department: request.employee.primary_department?.name ?? '',
        leave_type: request.leave_type.name,
        start_date: request.start_date,
        end_date: request.end_date,
        days: Number(request.total_days),
        stage: STATUS_LABELS[request.status] ?? request.status,
        waiting: Math.floor(
          (now -
            new Date(
              request.stage_entered_at ?? request.applied_at ?? now,
            ).getTime()) /
            86_400_000,
        ),
        approved_at: request.approved_at
          ? request.approved_at.toISOString().slice(0, 10)
          : '',
      })),
    };
  }

  private async organizationSummary(
    companyId: number,
    from: string,
    to: string,
    query: LeaveReportQuery,
    allowed: number[] | null,
    byDepartment: boolean,
  ): Promise<ReportData> {
    const group = byDepartment
      ? "COALESCE(department.name, 'No department')"
      : 'company.name';
    const groupKey = byDepartment ? 'department' : 'company';
    const qb = this.dataSource
      .getRepository(LeaveRequest)
      .createQueryBuilder('request')
      .innerJoin('request.employee', 'employee')
      .leftJoin('employee.primary_department', 'department')
      .innerJoin('request.company', 'company')
      .innerJoin('request.leave_type', 'leaveType')
      .select(group, 'organization')
      .addSelect('leaveType.name', 'leave_type')
      .addSelect('COUNT(DISTINCT request.employee_id)', 'employees')
      .addSelect(
        `SUM(CASE WHEN request.status = :approved THEN 1 ELSE 0 END)`,
        'approved_requests',
      )
      .addSelect(
        `SUM(CASE WHEN request.status = :approved THEN request.total_days ELSE 0 END)`,
        'approved_days',
      )
      .addSelect(
        `SUM(CASE WHEN request.status IN (:...pending) THEN 1 ELSE 0 END)`,
        'pending_requests',
      )
      .where('request.company_id = :companyId', { companyId })
      .andWhere('request.start_date <= :to', { to })
      .andWhere('request.end_date >= :from', { from })
      .setParameters({ approved: LeaveStatusEnum.APPROVED, pending: PENDING })
      .groupBy(group)
      .addGroupBy(byDepartment ? 'department.id' : 'company.id')
      .addGroupBy('leaveType.name')
      .orderBy('organization', 'ASC');
    if (query.leave_type_id) {
      qb.andWhere('request.leave_type_id = :leaveTypeId', {
        leaveTypeId: query.leave_type_id,
      });
    }
    const rows = await this.scope(qb, 'employee', query, allowed).getRawMany<
      Record<string, string>
    >();
    return {
      title: byDepartment ? 'Leave by department' : 'Leave by company',
      columns: [
        {
          header: byDepartment ? 'Department' : 'Company',
          key: groupKey,
          width: 26,
        },
        { header: 'Leave Type', key: 'leave_type', width: 22 },
        { header: 'Employees', key: 'employees', width: 11 },
        { header: 'Approved Requests', key: 'approved_requests', width: 17 },
        { header: 'Approved Days', key: 'approved_days', width: 14 },
        { header: 'Pending Requests', key: 'pending_requests', width: 16 },
      ],
      rows: rows.map((row) => ({
        [groupKey]: row.organization,
        leave_type: row.leave_type,
        employees: Number(row.employees),
        approved_requests: Number(row.approved_requests),
        approved_days: Number(row.approved_days),
        pending_requests: Number(row.pending_requests),
      })),
    };
  }
}
