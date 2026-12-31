-- Run with psql -v ON_ERROR_STOP=1 -v company_ids=1,2 -v window_minutes=60.
-- This view of the release returns company IDs and aggregates only.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = public;

SELECT company_id, count(*) AS authorization_denials
FROM security_events
WHERE company_id = ANY(string_to_array(:'company_ids', ',')::int[])
  AND event_type = 'ACCESS_DENIED'
  AND occurred_at >= now() - make_interval(mins => :'window_minutes'::int)
GROUP BY company_id
ORDER BY company_id;

SELECT company_id, status, count(*) AS executions,
  min(created_at) AS oldest_execution, min(started_at) AS oldest_started
FROM report_executions
WHERE company_id = ANY(string_to_array(:'company_ids', ',')::int[])
  AND (
    status IN ('PENDING', 'QUEUED', 'GENERATING', 'SENDING')
    OR (status = 'GENERATED' AND source = 'SCHEDULER' AND email_delivery_status = 'PENDING')
    OR (status IN ('FAILED', 'PARTIALLY_SENT')
      AND updated_at >= now() - make_interval(mins => :'window_minutes'::int))
  )
GROUP BY company_id, status
ORDER BY company_id, status;

SELECT company_id, job, max(business_date) AS latest_business_date,
  max(completed_at) AS latest_completion
FROM company_operations_runs
WHERE company_id = ANY(string_to_array(:'company_ids', ',')::int[])
GROUP BY company_id, job
ORDER BY company_id, job;
COMMIT;
