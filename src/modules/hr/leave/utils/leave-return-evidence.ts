// "r" is an approved leave_requests row with an expected return date.
export const potentialMissedLeaveReturnSql = `
  EXISTS (
    SELECT 1 FROM attendance_daily_summaries s
    WHERE s.company_id = r.company_id AND s.employee_id = r.employee_id
      AND s.attendance_date = r.expected_return_date AND NOT s.is_provisional
      AND s.schedule_start_at IS NOT NULL AND s.schedule_end_at IS NOT NULL
      AND COALESCE(s.primary_status, s.attendance_status) = 'ABSENT'
  )
  AND NOT EXISTS (
    SELECT 1 FROM attendance_daily_summaries s
    WHERE s.company_id = r.company_id AND s.employee_id = r.employee_id
      AND s.attendance_date >= r.expected_return_date
      AND (s.check_in_at IS NOT NULL OR s.check_out_at IS NOT NULL
        OR COALESCE(s.primary_status, s.attendance_status) IN ('PRESENT', 'HALF_DAY', 'OFFICIAL_DUTY'))
  )
  AND NOT EXISTS (
    SELECT 1 FROM leave_requests other WHERE other.company_id = r.company_id
      AND other.employee_id = r.employee_id AND other.id <> r.id AND other.status = 'approved'
      AND r.expected_return_date BETWEEN other.start_date AND other.end_date
  )
  AND NOT EXISTS (
    SELECT 1 FROM attendance_business_trips duty WHERE duty.company_id = r.company_id
      AND duty.employee_id = r.employee_id AND lower(duty.status) = 'approved'
      AND r.expected_return_date BETWEEN duty.start_date AND duty.end_date
  )
`;
