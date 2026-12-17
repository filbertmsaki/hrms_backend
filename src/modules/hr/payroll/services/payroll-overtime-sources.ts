import type { EntityManager } from 'typeorm';
import type { PayrollOvertimeRequest } from '../entities/payroll-overtime-request.entity';

export type FrozenOvertimeSource<Metrics> = Pick<
  PayrollOvertimeRequest,
  'id' | 'workDate' | 'requestedMinutes' | 'payKind'
> & {
  awaitingHandoff: boolean;
  metrics: Metrics | null;
  sourcePeriodId: number;
  originalCodes: string[];
  originalPremiumsAreDated: boolean;
};

export async function loadPayrollOvertimeSources<Metrics>(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
  targetPeriodId: number,
  from: string,
  through: string,
) {
  return manager.query<FrozenOvertimeSource<Metrics>[]>(
    `
    WITH handed AS (
      SELECT i.attendance_date AS work_date,i.reference_data AS evidence,p.id AS period_id
      FROM attendance_payroll_inputs i JOIN payroll_periods p ON p.id=i.payroll_period_id AND p.company_id=$1
      JOIN attendance_periods a ON a.id=i.attendance_period_id AND a.company_id=$1 AND a.status='LOCKED'
      WHERE i.employee_id=$2 AND ((p.id=$3 AND i.attendance_date BETWEEN $4 AND $5)
        OR (p.status='CLOSED' AND i.attendance_date<$4
          AND (i.reference_data->>'approved_overtime_minutes')::int>0))
    ), older_requests AS (
      SELECT o.id,o.work_date,o.requested_minutes,o.pay_kind,origin.id AS period_id
      FROM payroll_overtime_requests o JOIN LATERAL (
        SELECT p.id FROM payroll_periods p JOIN employee_payroll_enrollments e
          ON e.company_id=p.company_id AND e.calendar_id=p.calendar_id AND e.employee_id=o.employee_id
        WHERE p.company_id=o.company_id AND p.status='CLOSED'
          AND o.work_date BETWEEN p.start_date AND p.end_date
          AND o.work_date BETWEEN e.effective_from AND COALESCE(e.effective_to,'infinity'::date)
          AND e.status IN ('ACTIVE','ENDED')
        ORDER BY e.effective_from DESC,e.id DESC,p.id DESC LIMIT 1
      ) origin ON true
      WHERE o.company_id=$1 AND o.employee_id=$2 AND o.status='APPROVED' AND o.work_date<$4
        AND o.historical_period_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM handed i WHERE i.work_date=o.work_date)
    ), recovered AS (
      SELECT DISTINCT ON (o.work_date) o.work_date,s.result AS evidence,o.period_id
      FROM older_requests o JOIN attendance_period_snapshots s ON s.employee_id=$2 AND s.attendance_date=o.work_date
      JOIN attendance_periods a ON a.id=s.period_id AND a.company_id=$1 AND a.status='LOCKED' AND a.snapshot_version=s.version
      WHERE (s.result->>'approved_overtime_minutes')::int>0
      ORDER BY o.work_date,a.locked_at DESC NULLS LAST,a.id DESC
    ), frozen AS (SELECT * FROM handed UNION ALL SELECT * FROM recovered), items AS (
      SELECT f.work_date,f.period_id,f.evidence,(item.value->>'id')::int AS request_id,
        LEAST((item.value->>'minutes')::int,GREATEST(0,(f.evidence->>'approved_overtime_minutes')::int - COALESCE((
          SELECT sum((prior.value->>'minutes')::int) FROM jsonb_array_elements(f.evidence->'overtime_requests') WITH ORDINALITY prior
          WHERE prior.ordinality < item.ordinality),0)))::int AS minutes,
        COALESCE(item.value->>'kind','ORDINARY') AS pay_kind,
        jsonb_set(COALESCE(f.evidence->'payroll_metrics','{}'::jsonb),'{approved_night_overtime_minutes}',
          COALESCE(item.value->'nightMinutes','null'::jsonb)) AS metrics
      FROM frozen f CROSS JOIN LATERAL jsonb_array_elements(COALESCE(f.evidence->'overtime_requests','[]'::jsonb)) WITH ORDINALITY item
      WHERE (f.evidence->>'approved_overtime_minutes')::int>0
      UNION ALL
      SELECT f.work_date,f.period_id,f.evidence,(f.evidence->>'overtime_request_id')::int,
        (f.evidence->>'approved_overtime_minutes')::int,COALESCE(f.evidence->>'overtime_pay_kind','ORDINARY'),f.evidence->'payroll_metrics'
      FROM frozen f WHERE COALESCE(jsonb_array_length(f.evidence->'overtime_requests'),0)=0
    ), payable AS (
      SELECT i.*,false AS awaiting FROM items i WHERE i.minutes>0
      UNION ALL
      SELECT o.work_date,$3,NULL,o.id,o.requested_minutes,o.pay_kind,NULL,true
      FROM payroll_overtime_requests o WHERE o.company_id=$1 AND o.employee_id=$2 AND o.status='APPROVED'
        AND o.historical_period_id IS NULL
        AND o.work_date BETWEEN $4 AND $5 AND NOT EXISTS (
          SELECT 1 FROM items i WHERE i.work_date=o.work_date AND (i.request_id=o.id OR i.request_id IS NULL))
      UNION ALL
      SELECT o.work_date,o.period_id,NULL,o.id,o.requested_minutes,o.pay_kind,NULL,true
      FROM older_requests o WHERE NOT EXISTS (
        SELECT 1 FROM items i WHERE i.work_date=o.work_date AND (i.request_id=o.id OR i.request_id IS NULL))
    )
    SELECT COALESCE(i.request_id,0) AS id,i.work_date::text AS "workDate",i.minutes AS "requestedMinutes",i.awaiting AS "awaitingHandoff",
      i.metrics,i.period_id AS "sourcePeriodId",i.pay_kind AS "payKind",
      COALESCE(ARRAY(SELECT line->>'code' FROM payroll_runs r CROSS JOIN LATERAL jsonb_array_elements(r.results) result
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(result->'attendancePremiumSources',result->'lines')) line
        WHERE r.company_id=$1 AND r.period_id=i.period_id AND r.status='LOCKED' AND result->>'employeeId'=($2::int)::text
          AND ((line->>'workDate') IS NULL OR line->>'workDate'=i.work_date::text)), ARRAY[]::text[]) AS "originalCodes",
      EXISTS (SELECT 1 FROM payroll_runs r CROSS JOIN LATERAL jsonb_array_elements(r.results) result
        WHERE r.company_id=$1 AND r.period_id=i.period_id AND r.status='LOCKED' AND result->>'employeeId'=($2::int)::text
          AND result ? 'attendancePremiumSources') AS "originalPremiumsAreDated"
    FROM payable i
    WHERE NOT EXISTS (
      SELECT 1 FROM payroll_runs r CROSS JOIN LATERAL jsonb_array_elements(r.results) result
      WHERE r.company_id=$1 AND r.status='LOCKED' AND result->>'employeeId'=($2::int)::text AND (
        (r.period_id=i.period_id AND (
          i.work_date::text < (result #>> '{proration,payableFrom}')
          OR i.work_date::text > (result #>> '{proration,payableTo}')))
        OR (r.period_id<>$3 AND (
          (i.request_id IS NOT NULL AND result->'overtimeSources' @> jsonb_build_array(jsonb_build_object('requestId',i.request_id)))
          OR (i.request_id IS NULL AND result->'overtimeSources' @> jsonb_build_array(jsonb_build_object('sourcePeriodId',i.period_id,'workDate',i.work_date::text)))
          OR (r.period_id=i.period_id AND NOT (result ? 'overtimeSources') AND (
            result->'lines' @> '[{"category":"OVERTIME"}]'::jsonb OR result->'lines' @> '[{"code":"OVERTIME"}]'::jsonb))))))
    ORDER BY i.work_date,i.request_id`,
    [companyId, employeeId, targetPeriodId, from, through],
  );
}
