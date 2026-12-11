import { EntityManager, In } from 'typeorm';
import { OffboardingRequest } from '../../offboarding/entities/offboarding-request.entity';
import { OffboardingRequestStatusEnum as Status } from '../../offboarding/enums/offboarding-request-status.enum';

/** Scheduled access work may outlive the last payable day. */
export async function loadPayrollExitDates(
  manager: EntityManager,
  companyId: number,
  employeeIds: number[],
) {
  if (!employeeIds.length) return new Map<number, string>();
  const requests = await manager.getRepository(OffboardingRequest).find({
    where: {
      company_id: companyId,
      employee_id: In(employeeIds),
      status: In([
        Status.TERMINATION_SCHEDULED,
        Status.TERMINATING_ACCESS,
        Status.ACCESS_TERMINATION_FAILED,
        Status.READY_FOR_FINALIZATION,
      ]),
    },
    select: { employee_id: true, last_working_date: true },
    order: { last_working_date: 'DESC', id: 'DESC' },
  });
  // The earliest operative exit is the conservative boundary for legacy data
  // containing more than one open case for an employee.
  return new Map(
    requests.map((row) => [row.employee_id, row.last_working_date]),
  );
}
