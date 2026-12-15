import { Repository } from 'typeorm';
import {
  OfficialDutyAssignment,
  OfficialDutyType,
} from './entities/official-duty-assignment.entity';

export function findApprovedFullDayDuty(
  repository: Repository<OfficialDutyAssignment>,
  companyId: number,
  employeeId: number,
  date: string,
  activityType?: string,
) {
  const query = repository
    .createQueryBuilder('duty')
    .where('duty.company_id = :companyId', { companyId })
    .andWhere('duty.employee_id = :employeeId', { employeeId })
    .andWhere('LOWER(duty.status) = :status', { status: 'approved' })
    .andWhere('duty.start_date <= :date', { date })
    .andWhere('duty.end_date >= :date', { date })
    .andWhere('duty.activity_type != :fieldVisit', {
      fieldVisit: OfficialDutyType.FIELD_VISIT,
    })
    .andWhere(
      "COALESCE(duty.metadata->>'training_partial', 'false') != 'true'",
    )
    .andWhere('(duty.field_start_at IS NULL OR duty.field_end_at IS NULL)');

  if (activityType) {
    query.andWhere('duty.activity_type = :activityType', { activityType });
  }

  return query.getOne();
}
