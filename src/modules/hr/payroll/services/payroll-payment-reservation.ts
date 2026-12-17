import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

export async function assertNoPaymentBatchReservation(
  manager: EntityManager,
  companyId: number,
  runId: number,
  employeeId: number,
  reversesId?: number,
) {
  const [active] = await manager.query<unknown[]>(
    `
    SELECT 1 FROM payroll_payment_batch_lines
    WHERE (company_id,run_id,employee_id)=($1,$2,$3) AND state IN ('RESERVED','PENDING','PARTIAL')
    UNION ALL SELECT 1 FROM payroll_payment_batch_events
    WHERE company_id=$1 AND settlement_id=$4 LIMIT 1
  `,
    [companyId, runId, employeeId, reversesId ?? null],
  );
  if (active)
    throw new ConflictException(
      'Reconcile this salary or its return through the existing payment batch.',
    );
}
