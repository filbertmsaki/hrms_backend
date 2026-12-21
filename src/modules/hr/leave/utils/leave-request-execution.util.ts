import { formatDateInTimeZone } from '../../shared/hr.utils';
import type { LeaveExecutionState } from '../dtos/leave-request-query.dto';
import type { LeaveRequest } from '../entities/leave-request.entity';
import { LeaveStatusEnum } from '../enums/leave-status.enum';

export function leaveBusinessDate() {
  return formatDateInTimeZone(new Date(), 'Africa/Dar_es_Salaam');
}

export function leaveExecution(
  request: Pick<
    LeaveRequest,
    | 'status'
    | 'start_date'
    | 'end_date'
    | 'expected_return_date'
    | 'actual_return_date'
    | 'return_superseded_by_id'
  >,
  today = leaveBusinessDate(),
): LeaveExecutionState | null {
  if (request.status !== LeaveStatusEnum.APPROVED) return null;
  if (request.actual_return_date) return 'completed';
  if (request.start_date > today) return 'upcoming';
  if (request.end_date >= today) return 'ongoing';
  if (request.return_superseded_by_id) return 'completed';
  if (request.expected_return_date === today) return 'due_today';
  if (request.expected_return_date && request.expected_return_date < today)
    return 'overdue_return';
  return 'completed';
}

// Used by both the register and grouped summary on the same leave business date.
export const LEAVE_EXECUTION_SQL = `CASE
  WHEN leaveRequest.status <> 'approved' THEN NULL
  WHEN leaveRequest.actual_return_date IS NOT NULL THEN 'completed'
  WHEN leaveRequest.start_date > :leaveToday THEN 'upcoming'
  WHEN leaveRequest.end_date >= :leaveToday THEN 'ongoing'
  WHEN leaveRequest.return_superseded_by_id IS NOT NULL THEN 'completed'
  WHEN leaveRequest.expected_return_date = :leaveToday THEN 'due_today'
  WHEN leaveRequest.expected_return_date < :leaveToday THEN 'overdue_return'
  ELSE 'completed' END`;
