import { MigrationInterface, QueryRunner } from 'typeorm';

export class EvaluateWorkforceWorkingTime1799000041000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION workforce_working_time_issues(tenant integer, from_date date, through_date date)
      RETURNS TABLE(employee_id integer, attendance_date date, rule_id integer, reason text,
        measured_minutes integer, limit_minutes integer, block_period boolean)
      LANGUAGE sql STABLE AS $$
        WITH plans AS MATERIALIZED (
          SELECT p.employee_id,p.attendance_date,p.schedule_snapshot AS snapshot,
            COALESCE(NULLIF(p.schedule_snapshot->>'timezone',''),'UTC') AS timezone
          FROM workforce_daily_plans p
          WHERE p.company_id=tenant AND NOT p.stale
            AND p.attendance_date BETWEEN from_date-32 AND through_date
            AND EXISTS (SELECT 1 FROM workforce_working_time_rules WHERE company_id=tenant AND effective_on<=through_date)
        ), intervals AS MATERIALIZED (
          SELECT p.employee_id,p.attendance_date,span.kind,
            tstzrange((span.item->>'startsAt')::timestamptz,(span.item->>'endsAt')::timestamptz,'[)') AS times
          FROM plans p CROSS JOIN LATERAL (
            SELECT item,'WORK' AS kind FROM jsonb_array_elements(CASE
              WHEN p.snapshot->'plannedWork'->'intervals' IS NOT NULL THEN p.snapshot->'plannedWork'->'intervals'
              WHEN p.snapshot->'attendanceObligation'->'intervals' IS NOT NULL THEN p.snapshot->'attendanceObligation'->'intervals'
              WHEN (p.snapshot->'attendanceObligation'->>'workingMinutes')::integer>0
                THEN jsonb_build_array(p.snapshot->'attendanceObligation') ELSE '[]'::jsonb END) item
            UNION ALL SELECT item,item->>'kind' FROM jsonb_array_elements(COALESCE(p.snapshot->'availability','[]')) item
          ) span
          WHERE (span.item->>'endsAt')::timestamptz>(span.item->>'startsAt')::timestamptz
        ), unplaced_breaks AS MATERIALIZED (
          SELECT p.employee_id,p.attendance_date,GREATEST(0,
            FLOOR(SUM(EXTRACT(epoch FROM (upper(i.times)-lower(i.times)))/60))::integer
              -(p.snapshot#>>'{plannedWork,workingMinutes}')::integer) AS minutes
          FROM plans p JOIN intervals i USING (employee_id,attendance_date)
          WHERE i.kind='WORK' AND p.snapshot#>>'{plannedWork,workingMinutes}' IS NOT NULL
          GROUP BY p.employee_id,p.attendance_date,p.snapshot#>>'{plannedWork,workingMinutes}'
        ), evaluated AS (
          SELECT p.*,rule.*,date_trunc('week',p.attendance_date::timestamp)::date AS week_start
          FROM plans p CROSS JOIN LATERAL (
            SELECT r.* FROM workforce_working_time_rules r WHERE r.company_id=tenant AND r.effective_on<=p.attendance_date
            ORDER BY r.effective_on DESC,r.id DESC LIMIT 1
          ) rule WHERE p.attendance_date>=from_date
        )
        SELECT e.employee_id,e.attendance_date,e.id,v.reason,v.measured,v.threshold,e.block_period
        FROM evaluated e
        CROSS JOIN LATERAL (
          SELECT range_agg(i.times) FILTER (WHERE i.attendance_date=e.attendance_date AND counts_as_work) AS today,
            range_agg(i.times) FILTER (WHERE i.attendance_date=e.attendance_date AND i.kind<>'WORK') AS availability,
            range_agg(i.times) FILTER (WHERE i.attendance_date<e.attendance_date AND counts_as_work) AS previous,
            range_agg(i.times) FILTER (WHERE i.attendance_date>=e.week_start-1 AND counts_as_work) AS this_week
          FROM intervals i CROSS JOIN LATERAL (
            SELECT (i.kind='WORK' OR (i.kind='ON_CALL' AND e.on_call_counts_as_work)
              OR (i.kind='STANDBY' AND e.standby_counts_as_work)) counts_as_work
          ) flags
          WHERE i.employee_id=e.employee_id AND i.attendance_date BETWEEN e.attendance_date-31 AND e.attendance_date
        ) spans
        CROSS JOIN LATERAL (
          SELECT COALESCE(SUM(b.minutes) FILTER (WHERE b.attendance_date=e.attendance_date),0)::integer AS daily,
            COALESCE(SUM(b.minutes),0)::integer AS weekly
          FROM unplaced_breaks b WHERE b.employee_id=e.employee_id AND b.attendance_date BETWEEN e.week_start AND e.attendance_date
        ) breaks
        CROSS JOIN LATERAL (
          SELECT tstzrange(e.week_start::timestamp AT TIME ZONE e.timezone,
            (e.week_start+7)::timestamp AT TIME ZONE e.timezone,'[)') AS times
        ) week
        CROSS JOIN LATERAL (
          SELECT GREATEST(0,COALESCE((SELECT SUM(EXTRACT(epoch FROM (upper(t)-lower(t)))/60)::integer FROM unnest(spans.today) t),0)-breaks.daily) AS daily,
            COALESCE((SELECT SUM(EXTRACT(epoch FROM (upper(t)-lower(t)))/60)::integer FROM unnest(spans.availability) t),0) AS available,
            GREATEST(0,COALESCE((SELECT SUM(EXTRACT(epoch FROM (upper(t)-lower(t)))/60)::integer
              FROM unnest(tstzmultirange(week.times)*spans.this_week) t),0)-breaks.weekly) AS weekly,
            LEAST(
              (SELECT EXTRACT(epoch FROM (lower(spans.today)-upper(spans.previous)))/60
                WHERE spans.today IS NOT NULL AND spans.previous IS NOT NULL),
              (SELECT MIN(CASE WHEN start_at>previous_end_at THEN (
                SELECT COALESCE(MAX(EXTRACT(epoch FROM (upper(t)-lower(t)))/60),0)
                FROM unnest(tstzmultirange(tstzrange(previous_end_at,start_at,'[)'))-spans.today) t
              ) ELSE 0 END) FROM (
                SELECT start_at,LAG(end_at) OVER (ORDER BY start_at) previous_end_at
                FROM jsonb_to_recordset(COALESCE(e.snapshot->'shiftSessions','[]')) item("startsAt" timestamptz,"endsAt" timestamptz)
                CROSS JOIN LATERAL (SELECT item."startsAt" start_at,item."endsAt" end_at) parsed
                WHERE spans.today && tstzrange(start_at,end_at,'[)')
              ) shifts WHERE previous_end_at IS NOT NULL)
            )::integer AS shift_rest,
            CASE WHEN e.attendance_date=e.week_start+6 AND (SELECT count(*) FROM plans p
               WHERE p.employee_id=e.employee_id AND p.attendance_date BETWEEN e.week_start AND e.attendance_date)=7
              THEN (SELECT COALESCE(MAX(EXTRACT(epoch FROM (upper(t)-lower(t)))/60)::integer,0)
                FROM unnest(tstzmultirange(week.times)-COALESCE(spans.this_week,'{}'::tstzmultirange)) t)
            END AS weekly_rest,
            (SELECT count(DISTINCT i.attendance_date)::integer FROM intervals i
              WHERE i.employee_id=e.employee_id AND i.attendance_date BETWEEN e.attendance_date-e.max_consecutive_days AND e.attendance_date
                AND (i.kind='WORK' OR (i.kind='ON_CALL' AND e.on_call_counts_as_work)
                  OR (i.kind='STANDBY' AND e.standby_counts_as_work))) AS consecutive
        ) measures
        CROSS JOIN LATERAL (VALUES
          ('DAILY_WORK_MINUTES',measures.daily,e.max_daily_minutes,measures.daily>e.max_daily_minutes),
          ('WEEKLY_WORK_MINUTES',measures.weekly,e.max_weekly_minutes,measures.weekly>e.max_weekly_minutes),
          ('SHIFT_REST_MINUTES',measures.shift_rest,e.min_shift_rest_minutes,measures.shift_rest<e.min_shift_rest_minutes),
          ('WEEKLY_REST_MINUTES',measures.weekly_rest,e.min_weekly_rest_minutes,measures.weekly_rest<e.min_weekly_rest_minutes),
          ('CONSECUTIVE_WORK_DAYS',measures.consecutive,e.max_consecutive_days,measures.consecutive>e.max_consecutive_days),
          ('DAILY_AVAILABILITY_MINUTES',measures.available,e.max_daily_availability_minutes,measures.available>e.max_daily_availability_minutes)
        ) v(reason,measured,threshold,violated)
        WHERE v.violated
      $$;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP FUNCTION workforce_working_time_issues(integer,date,date)',
    );
  }
}
