import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollPeriodStatusEnum,
} from '../payroll.enums';
import { payrollBusinessDate } from './payroll-setup.helpers';

export const STARTED_PAYROLL_PERIODS = [
  PayrollPeriodStatusEnum.OPEN,
  PayrollPeriodStatusEnum.PROCESSING,
  PayrollPeriodStatusEnum.LOCKED,
  PayrollPeriodStatusEnum.CLOSED,
];

export async function lockPayrollLifecycle(
  manager: EntityManager,
  companyId: number,
  wait = true,
) {
  if (!wait) {
    // A repeatable-read transaction takes its snapshot before waiting on a
    // lock. Retry instead of calculating or finalizing against that snapshot.
    const [{ acquired }] = await manager.query<{ acquired: boolean }[]>(
      'SELECT pg_try_advisory_xact_lock(hashtext($1), $2::int) AS acquired',
      ['payroll-enrollment-lifecycle', companyId],
    );
    if (!acquired)
      throw new ConflictException(
        'Payroll is being updated. Retry this action.',
      );
    return;
  }
  await manager.query('SELECT pg_advisory_xact_lock(hashtext($1), $2::int)', [
    'payroll-enrollment-lifecycle',
    companyId,
  ]);
}

export async function assertSalaryChangeWindow(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
  effectiveFrom: string,
  approvedAt = new Date(),
) {
  const conflict = await manager
    .getRepository(PayrollPeriod)
    .createQueryBuilder('period')
    .innerJoin(
      EmployeePayrollEnrollment,
      'enrollment',
      'enrollment.companyId = period.companyId AND enrollment.calendarId = period.calendarId',
    )
    .where(
      'period.companyId = :companyId AND enrollment.employeeId = :employeeId',
      { companyId, employeeId },
    )
    .andWhere('enrollment.status IN (:...enrollmentStatuses)', {
      enrollmentStatuses: [
        EmployeePayrollEnrollmentStatusEnum.ACTIVE,
        EmployeePayrollEnrollmentStatusEnum.ENDED,
        EmployeePayrollEnrollmentStatusEnum.SCHEDULED,
        EmployeePayrollEnrollmentStatusEnum.APPROVED,
      ],
    })
    .andWhere(
      'enrollment.effectiveFrom <= period.endDate AND (enrollment.effectiveTo IS NULL OR enrollment.effectiveTo >= period.startDate)',
    )
    .andWhere('period.endDate >= :effectiveFrom', { effectiveFrom })
    .andWhere(
      '(period.status IN (:...started) OR period.cutoffDate < :approvalDate)',
      {
        started: STARTED_PAYROLL_PERIODS,
        approvalDate: payrollBusinessDate(approvedAt),
      },
    )
    .orderBy('period.startDate', 'ASC')
    .getOne();
  if (conflict)
    throw new ConflictException(
      `The effective date affects ${conflict.name}, which has opened or passed its cutoff. Use an eligible effective date or a payroll correction.`,
    );
}
