import { workflowActionVisibilitySql } from '../hr/action-inbox/workflow-action-visibility';
import { onboardingActionVisibilitySql } from '../hr/onboarding/utils/workflow-visibility';

export const centralHrReportSources = {
  kpi: `SELECT item.id, item.company_id, item.status, item.created_at, definition.name AS title
    FROM phase1a_kpi_assignments item
    JOIN phase1a_kpi_definition_versions definition
      ON (definition.company_id, definition.id) = (item.company_id, item.definition_version_id)
    WHERE item.company_id = ANY($1::int[])`,
  recruitment: `SELECT id, company_id, status::text, created_at, job_title AS title
    FROM recruitment_requests WHERE company_id = ANY($1::int[])`,
  training: `SELECT item.id, item.company_id, item.status, item.created_at, program.title
    FROM training_sessions item JOIN training_program_versions program
      ON (program.company_id, program.id) = (item.company_id, item.program_id)
    WHERE item.company_id = ANY($1::int[])`,
  recognition: `SELECT id, company_id, status, created_at, title
    FROM engagement_cases WHERE company_id = ANY($1::int[]) AND kind IN ('RECOGNITION', 'AWARD')`,
};

export const centralHrMetricsSql = `
  SELECT company_id AS "companyId", 'kpi' AS area, status, count(*)::int AS count
  FROM phase1a_kpi_assignments WHERE company_id = ANY($1::int[])
  GROUP BY company_id, status
  UNION ALL
  SELECT company_id, 'recruitment', status::text, count(*)::int
  FROM recruitment_requests WHERE company_id = ANY($2::int[])
  GROUP BY company_id, status
  UNION ALL
  SELECT company_id, 'training', status, count(*)::int
  FROM training_sessions WHERE company_id = ANY($3::int[])
  GROUP BY company_id, status
  UNION ALL
  SELECT company_id, 'recognition', status, count(*)::int
  FROM engagement_cases WHERE company_id = ANY($4::int[]) AND kind IN ('RECOGNITION', 'AWARD')
  GROUP BY company_id, status
  ORDER BY 1, 2, 3
`;

export const centralHrEmployeesSql = `
  SELECT e.id, e.company_id AS "companyId", e.employee_no AS "employeeNo",
    concat_ws(' ', e.first_name, e.last_name) AS name, e.employment_status AS status,
    branch.name AS branch, department.name AS department, position.name AS position
  FROM jsonb_to_recordset($1::jsonb) AS access(company_id int, employee_ids int[])
  JOIN employees e ON e.company_id = access.company_id
    AND (access.employee_ids IS NULL OR e.id = ANY(access.employee_ids))
  LEFT JOIN branches branch ON (branch.company_id, branch.id) = (e.company_id, e.primary_branch_id)
  LEFT JOIN departments department ON (department.company_id, department.id) = (e.company_id, e.primary_department_id)
  LEFT JOIN positions position ON (position.company_id, position.id) = (e.company_id, e.primary_position_id)
  WHERE $2 = '' OR strpos(lower(concat_ws(' ', e.first_name, e.last_name, e.employee_no)), lower($2)) > 0
  ORDER BY lower(e.last_name), lower(e.first_name), e.company_id, e.id
  LIMIT $3 OFFSET $4
`;

export const centralHrApprovalsSql = `
  WITH access AS (
    SELECT * FROM jsonb_to_recordset($1::jsonb) AS actor(company_id int, membership_id int,
      employee_id int, recruitment_hr boolean, recognition_approver boolean)
  ), pending AS (
    SELECT item.company_id, item.id, item.source_module AS area, item.source_entity_type AS kind,
      item.source_entity_id AS reference, item.priority, item.due_at, item.created_at
    FROM access actor JOIN action_items item
      ON (item.company_id, item.assignee_company_user_id) = (actor.company_id, actor.membership_id)
    WHERE item.status = 'OPEN' AND item.action_type = 'APPROVAL'
      AND item.source_module IN ('leave', 'onboarding', 'offboarding', 'training', 'kpi')
      AND ${onboardingActionVisibilitySql()} AND ${workflowActionVisibilitySql()}
      AND (item.source_module <> 'leave' OR EXISTS (
        SELECT 1 FROM leave_request_approvals approval
        JOIN leave_requests request ON request.id = approval.leave_request_id
        WHERE request.company_id = actor.company_id AND request.id::text = item.source_entity_id
          AND request.status IN ('submitted', 'in_review', 'pending_department_manager', 'pending_hr')
          AND approval.approver_company_user_id = actor.membership_id AND approval.status = 'pending'
          AND approval.approval_level = request.current_approval_level
      ))
      AND (item.source_module <> 'offboarding' OR EXISTS (
        SELECT 1 FROM offboarding_approvals approval
        JOIN offboarding_requests request ON request.id = approval.offboarding_request_id
        LEFT JOIN offboarding_workflow_steps step ON step.id = approval.workflow_step_id
        WHERE request.company_id = actor.company_id AND request.id::text = item.source_entity_id
          AND approval.approver_company_user_id = actor.membership_id AND approval.status = 'pending'
          AND request.status IN ('pending', 'in_progress', 'waiting_approval', 'pending_manager')
          AND NOT EXISTS (
            SELECT 1 FROM offboarding_approvals prior
            JOIN offboarding_workflow_steps prior_step ON prior_step.id = prior.workflow_step_id
            WHERE prior.offboarding_request_id = request.id AND prior.status = 'pending'
              AND (step.approval_level IS NULL OR prior_step.approval_level < step.approval_level)
          )
      ))
    UNION ALL
    SELECT request.company_id, request.id, 'recruitment', 'vacancy', request.id::text, 'MEDIUM', NULL, request.created_at
    FROM access actor JOIN recruitment_requests request ON request.company_id = actor.company_id
    WHERE actor.recruitment_hr AND request.status = 'PENDING_HR'
      AND request.manager_approved_by_company_user_id IS DISTINCT FROM actor.membership_id
    UNION ALL
    SELECT nomination.company_id, nomination.id, 'recognition', 'nomination', nomination.id::text, 'MEDIUM', NULL, nomination.created_at
    FROM access actor JOIN engagement_cases nomination ON nomination.company_id = actor.company_id
    WHERE actor.recognition_approver AND nomination.kind = 'RECOGNITION' AND nomination.status = 'REVIEWED'
      AND nomination.requested_by <> actor.membership_id AND nomination.reviewed_by IS DISTINCT FROM actor.membership_id
      AND NOT EXISTS (SELECT 1 FROM engagement_recipients recipient
        WHERE (recipient.company_id, recipient.case_id) = (nomination.company_id, nomination.id)
          AND recipient.employee_id = actor.employee_id)
  )
  SELECT company_id AS "companyId", id, area, kind, reference, priority, due_at AS "dueAt"
  FROM pending ORDER BY CASE priority WHEN 'URGENT' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 ELSE 4 END,
    due_at NULLS LAST, created_at DESC, company_id, area, id
  LIMIT $2 OFFSET $3
`;
