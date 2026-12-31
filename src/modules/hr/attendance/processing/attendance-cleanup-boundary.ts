export function attendanceCleanupBoundary(scheduledDate?: string) {
  const date = scheduledDate
    ? 'CAST(:scheduledDate AS date)'
    : 'workforce_company_today(:companyId)';
  const timezone = `COALESCE((SELECT zone.name FROM companies tenant
      JOIN pg_timezone_names zone ON zone.name = tenant.metadata->>'timezone'
      WHERE tenant.id = :companyId), 'UTC')`;
  // Cleanup timestamps are conventionally stored in database session time.
  const timestamp = `((${date}::timestamp AT TIME ZONE ${timezone}) AT TIME ZONE current_setting('TimeZone'))`;
  return {
    date,
    timestamp,
    parameters: scheduledDate ? { scheduledDate } : {},
  };
}
