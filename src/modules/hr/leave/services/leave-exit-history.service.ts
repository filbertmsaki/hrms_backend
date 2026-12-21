import { Injectable } from '@nestjs/common';
import {
  Between,
  EntityManager,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
} from 'typeorm';
import { AttendanceDailySummary } from '../../attendance/processing/entities/attendance-daily-summary.entity';
import { AttendanceScheduleResolverService } from '../../attendance/processing/attendance-schedule-resolver.service';
import { AttendanceStatus } from '../../attendance/processing/enums/attendance-status-dimensions.enum';
import type { Employee } from '../../employees/entities/employee.entity';
import {
  buildDateOnlyRange,
  formatDateInTimeZone,
} from '../../shared/hr.utils';
import { LeaveBalance } from '../entities/leave-balance.entity';
import { LeaveBalanceAdjustment } from '../entities/leave-balance-adjustment.entity';
import { LeaveBalanceTransaction } from '../entities/leave-balance-transaction.entity';
import { LeaveEncashmentRequest } from '../entities/leave-encashment-request.entity';
import { LeaveRequest } from '../entities/leave-request.entity';
import { LeaveType } from '../entities/leave-type.entity';
import { LeaveBalanceTransactionTypeEnum as Movement } from '../enums/leave-balance-transaction-type.enum';
import { LeaveStatusEnum } from '../enums/leave-status.enum';
import { roundLeaveDays } from '../utils/leave-accrual.util';
import { openingOrCarriedDays } from '../utils/leave-balance-rules.util';
import { cycleAnniversary } from '../utils/leave-cycle.util';
import { LeaveBalanceService } from './leave-balance.service';
import { LeaveStatutoryService } from './leave-statutory.service';

function recordedWorkday(
  summary?: AttendanceDailySummary,
): boolean | undefined {
  if (!summary) return undefined;
  const status = (summary.primaryStatus ??
    summary.attendanceStatus) as AttendanceStatus;
  if (
    summary.workMinutes > 0 ||
    status === AttendanceStatus.OFFICIAL_DUTY ||
    (!summary.isProvisional &&
      [AttendanceStatus.PRESENT, AttendanceStatus.HALF_DAY].includes(status))
  )
    return true;
  if (
    summary.flags?.isHoliday ||
    summary.flags?.isOffDay ||
    status === AttendanceStatus.HOLIDAY ||
    status === AttendanceStatus.OFF_DAY
  )
    return false;
  if (summary.scheduleStartAt && summary.scheduleEndAt) return true;
  return undefined;
}

@Injectable()
export class LeaveExitHistoryService {
  constructor(
    private readonly balances: LeaveBalanceService,
    private readonly statutory: LeaveStatutoryService,
    private readonly schedules: AttendanceScheduleResolverService,
  ) {}

  async annualHistory(
    manager: EntityManager,
    employee: Employee,
    exitDate: string,
    reviewedType?: number,
  ) {
    const companyId = employee.company_id;
    const employeeId = employee.id;
    const types = await manager
      .getRepository(LeaveType)
      .findBy({ company_id: companyId, is_paid: true });
    const configured = await this.statutory.annualLeaveTypeFor(
      companyId,
      employee,
      exitDate,
      manager,
    );
    const type =
      types.find(({ id }) => id === (configured ?? reviewedType)) ??
      types.find(({ code }) => code.toUpperCase() === 'ANNUAL');
    if (!type || !employee.hire_date) return null;
    const eligible =
      exitDate >= cycleAnniversary(employee.hire_date, 6) ||
      Boolean(
        configured &&
        (await this.statutory.annualMinimum(
          companyId,
          employee,
          type.id,
          exitDate,
          manager,
        )),
      );
    if (!eligible && !reviewedType) return null;

    const assignment = this.balances.selectPolicyAssignment(
      await this.balances.findActivePolicies(companyId, manager, exitDate),
      employee,
      type.id,
    );
    const accrual = this.balances.effectiveAccrual(assignment);
    const previous = await manager.getRepository(LeaveBalance).find({
      where: [
        {
          company_id: companyId,
          employee_id: employeeId,
          leave_type_id: type.id,
        },
        {
          company_id: IsNull(),
          employee_id: employeeId,
          leave_type_id: type.id,
        },
      ],
      order: { fiscal_year: 'DESC', id: 'DESC' },
    });
    const cycle = this.balances.cycleForDate(accrual, exitDate, employee);
    const balance =
      previous.find(
        (row) =>
          row.leave_year_start_date &&
          row.leave_year_end_date &&
          exitDate >= row.leave_year_start_date &&
          exitDate <= row.leave_year_end_date,
      ) ?? previous.find((row) => row.fiscal_year === cycle.label);
    const cycleStart = balance?.leave_year_start_date ?? cycle.startDate;
    const cycleEnd = balance?.leave_year_end_date ?? cycle.endDate;
    const from =
      employee.hire_date > cycleStart ? employee.hire_date : cycleStart;
    const dates = buildDateOnlyRange(from, exitDate);
    const [
      requests,
      summaries,
      movements,
      encashments,
      unpaidTypes,
      legacyExitPaid,
      legacyAdjustments,
    ] = await Promise.all([
      manager.getRepository(LeaveRequest).find({
        where: {
          company_id: companyId,
          employee_id: employeeId,
          status: LeaveStatusEnum.APPROVED,
          start_date: LessThanOrEqual(exitDate),
          end_date: MoreThanOrEqual(from),
        },
        order: { id: 'ASC' },
      }),
      manager.getRepository(AttendanceDailySummary).findBy({
        companyId,
        employeeId,
        attendanceDate: Between(from, exitDate),
      }),
      manager.getRepository(LeaveBalanceTransaction).find({
        where: {
          company_id: companyId,
          employee_id: employeeId,
          leave_type_id: type.id,
          leave_year: balance?.fiscal_year ?? cycle.label,
        },
        order: { id: 'ASC' },
      }),
      manager.getRepository(LeaveEncashmentRequest).findBy({
        company_id: companyId,
        employee_id: employeeId,
        leave_type_id: type.id,
        fiscal_year: balance?.fiscal_year ?? cycle.label,
        status: 'approved',
      }),
      manager.getRepository(LeaveType).find({
        where: { company_id: companyId, is_paid: false },
        select: { id: true },
      }),
      balance
        ? manager.query<{ id: number; days: string | null }[]>(
            `SELECT i.id, i.calculation_snapshot ->> 'encashment_days' AS days
          FROM offboarding_settlement_items i JOIN offboarding_requests c ON c.company_id = i.company_id AND c.id = i.offboarding_request_id
         WHERE i.company_id = $1 AND c.employee_id = $2 AND i.item_type = 'leave_encashment'
           AND i.paid_at IS NOT NULL AND c.last_working_date <= $3::date
           AND (i.calculation_snapshot ->> 'leave_balance_id' = $4 OR i.source_reference = 'leave-balance:' || $4)
           AND NOT EXISTS (SELECT 1 FROM payroll_exit_settlements s WHERE s.company_id = i.company_id
             AND s.case_id = i.offboarding_request_id AND s.status = 'PAID'
             AND s.inputs -> 'lines' @> jsonb_build_array(jsonb_build_object('itemId', i.id)))
         ORDER BY i.id`,
            [companyId, employeeId, exitDate, String(balance.id)],
          )
        : Promise.resolve<Array<{ id: number; days: string | null }>>([]),
      balance
        ? manager.getRepository(LeaveBalanceAdjustment).find({
            where: {
              company_id: companyId,
              leave_balance_id: balance.id,
              leave_balance_transaction_id: IsNull(),
            },
            order: { id: 'ASC' },
          })
        : Promise.resolve<LeaveBalanceAdjustment[]>([]),
    ]);

    const annual = requests.filter((row) => row.leave_type_id === type.id);
    const legacySpanning = annual.filter(
      (row) =>
        !Array.isArray(row.calculation_snapshot?.included_dates) &&
        (row.start_date < from || row.end_date > exitDate),
    );
    const requestDays = annual.reduce(
      (sum, row) =>
        legacySpanning.includes(row)
          ? sum
          : sum + this.balances.getRequestDaysWithinRange(row, from, exitDate),
      0,
    );
    const throughExit = movements.filter(
      ({ effective_date }) => effective_date <= exitDate,
    );
    const documentedUsage =
      requestDays +
      throughExit
        .filter((row) => row.effective_date >= from && !row.leave_request_id)
        .reduce((sum, row) => sum + Number(row.used_delta_days), 0);
    const importedUsage = !movements.some(
      ({ used_delta_days }) => Number(used_delta_days) !== 0,
    )
      ? Number(balance?.used_days ?? 0)
      : 0;
    const takenDays = roundLeaveDays(
      Math.max(0, documentedUsage, importedUsage),
    );

    const carryMovements = movements.filter(
      ({ transaction_type }) => transaction_type === Movement.CARRY_FORWARD,
    );
    const carry = carryMovements.length
      ? throughExit
          .filter(
            ({ transaction_type }) =>
              transaction_type === Movement.CARRY_FORWARD,
          )
          .reduce((sum, row) => sum + Number(row.amount_days), 0)
      : balance
        ? openingOrCarriedDays(balance)
        : 0;
    const retained = Number(balance?.retained_days ?? 0);
    const expiredDays = movements.some(
      ({ transaction_type }) => transaction_type === Movement.EXPIRED,
    )
      ? Math.max(
          0,
          -throughExit
            .filter(
              ({ transaction_type }) => transaction_type === Movement.EXPIRED,
            )
            .reduce((sum, row) => sum + Number(row.amount_days), 0),
        )
      : Number(balance?.expired_days ?? 0);
    const encashMovement = (move: LeaveBalanceTransaction) =>
      move.transaction_type === Movement.ENCASHMENT ||
      (move.transaction_type === Movement.CANCELLED_REVERSAL &&
        Boolean(
          move.metadata?.encashment_request_id ||
          move.metadata?.exit_settlement_id,
        ));
    const encashMovements = movements.filter(encashMovement);
    // Payments recorded after the exit can still consume this cycle's entitlement.
    const ledgerEncashed = Math.max(
      0,
      -encashMovements.reduce((sum, row) => sum + Number(row.amount_days), 0),
    );
    const legacyEncashed = encashments.filter(
      (row) =>
        !row.ledger_transaction_id &&
        row.payment_status === 'PAID' &&
        row.paid_at,
    );
    const unresolvedEncashments = legacyExitPaid.filter(
      ({ days }) => !Number.isFinite(Number(days)) || Number(days) <= 0,
    );
    const unlinkedEncashed =
      legacyEncashed.reduce(
        (sum, row) => sum + Number(row.approved_days ?? row.requested_days),
        0,
      ) +
      legacyExitPaid
        .filter((row) => !unresolvedEncashments.includes(row))
        .reduce((sum, row) => sum + Number(row.days), 0);
    const encashedDays = roundLeaveDays(ledgerEncashed + unlinkedEncashed);
    const adjustmentMovements = movements.filter(({ transaction_type }) =>
      [Movement.ADJUSTMENT, Movement.MANUAL_CORRECTION].includes(
        transaction_type,
      ),
    );
    const datedAdjustments =
      adjustmentMovements
        .filter(({ effective_date }) => effective_date <= exitDate)
        .reduce((sum, row) => sum + Number(row.amount_days), 0) +
      legacyAdjustments
        .filter(
          ({ adjusted_at }) =>
            formatDateInTimeZone(adjusted_at, 'Africa/Dar_es_Salaam') <=
            exitDate,
        )
        .reduce((sum, row) => sum + Number(row.adjustment_amount_days), 0);
    const documentedAdjustments =
      adjustmentMovements.reduce(
        (sum, row) => sum + Number(row.amount_days),
        0,
      ) +
      legacyAdjustments.reduce(
        (sum, row) => sum + Number(row.adjustment_amount_days),
        0,
      );
    const unitemizedBalance =
      Number(balance?.adjusted_days ?? 0) -
      documentedAdjustments -
      encashMovements.reduce((sum, row) => sum + Number(row.amount_days), 0);
    // Before the ledger, paid encashment could be included in the imported net adjustment.
    const unitemizedAdjustments =
      unitemizedBalance +
      Math.min(unlinkedEncashed, Math.max(0, -unitemizedBalance));
    const companyEarned = balance
      ? this.balances.exitBalance(balance, accrual, employee, exitDate).earned
      : 0;
    const availableDays = balance
      ? roundLeaveDays(
          Math.max(
            0,
            companyEarned +
              carry +
              retained +
              datedAdjustments +
              unitemizedAdjustments -
              takenDays -
              encashedDays -
              expiredDays -
              Number(balance.attendance_deduction_days),
          ),
        )
      : null;

    const unpaid = requests.filter((row) =>
      unpaidTypes.some(({ id }) => id === row.leave_type_id),
    );
    const byDate = new Map(summaries.map((row) => [row.attendanceDate, row]));
    const unknown = dates.filter(
      (date) => recordedWorkday(byDate.get(date)) === undefined,
    );
    const scheduled = await this.schedules.resolveForDateRange(
      companyId,
      employeeId,
      unknown,
    );
    const bySchedule = new Map(scheduled.map((row) => [row.scheduleDate, row]));
    const eligibleDates: string[] = [];
    const missingDates: string[] = [];
    for (const date of dates) {
      const summary = byDate.get(date);
      if (
        !(summary && summary.workMinutes > 0) &&
        unpaid.some(
          (row) =>
            date >= row.start_date &&
            date <= row.end_date &&
            this.balances.getRequestDaysWithinRange(row, date, date) >= 1,
        )
      )
        continue;
      const historical = recordedWorkday(summary);
      const fallback = bySchedule.get(date);
      if (
        historical === true ||
        (historical === undefined &&
          fallback &&
          !fallback.isOffDay &&
          !fallback.isHoliday &&
          fallback.scheduleStartAt &&
          fallback.scheduleEndAt)
      )
        eligibleDates.push(date);
      if (
        historical === undefined &&
        !(
          fallback?.isOffDay ||
          fallback?.isHoliday ||
          (fallback?.scheduleStartAt && fallback.scheduleEndAt)
        )
      ) {
        missingDates.push(date);
      }
    }

    return {
      leave_type_id: type.id,
      balance_id: balance?.id ?? null,
      cycle: balance?.fiscal_year ?? cycle.label,
      cycle_start: cycleStart,
      cycle_end: cycleEnd,
      work_days: eligibleDates.length,
      eligible_dates: eligibleDates,
      missing_dates: missingDates,
      unresolved_requests: legacySpanning.map(({ id }) => id),
      taken_days: takenDays,
      unresolved_encashments: unresolvedEncashments.map(({ id }) => id),
      legacy_exit_encashment_ids: legacyExitPaid.map(({ id }) => id),
      carry_days: roundLeaveDays(carry + retained),
      encashed_days: encashedDays,
      expired_days: expiredDays,
      available_days: availableDays,
      request_ids: annual.map(({ id }) => id),
      ledger_ids: movements
        .filter((row) => row.effective_date <= exitDate || encashMovement(row))
        .map(({ id }) => id),
      legacy_encashment_ids: legacyEncashed
        .map(({ id }) => id)
        .sort((left, right) => left - right),
      last_day: exitDate,
    };
  }
}
