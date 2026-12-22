import { activeRoleAssignmentSql } from '../../../common/utils/access-grants.util';
import { permissionNotBlockedSql } from '../../../common/utils/permission.util';

function currentStagePermission(member: string, permission: string) {
  return `(${permissionNotBlockedSql(member, permission)} AND (EXISTS (SELECT 1 FROM company_user_permissions direct
    JOIN permissions p ON p.id = direct.permission_id WHERE direct.company_user_id = ${member} AND p.name = ${permission}
      AND ${activeRoleAssignmentSql('direct')})
    OR EXISTS (SELECT 1 FROM company_user_roles assignment JOIN permission_role link ON link."rolesId" = assignment.role_id
      JOIN permissions p ON p.id = link."permissionsId" WHERE assignment.company_user_id = ${member}
        AND ${activeRoleAssignmentSql('assignment')} AND p.name = ${permission})))`;
}

/** Projects can lag between a source update and the next reconciliation. */
export function workflowActionVisibilitySql(item = 'item') {
  const role = `${item}.metadata->>'workflow_permission'`;
  return `(
    (${item}.source_module <> 'employee-finance' OR ${item}.source_entity_type <> 'EMPLOYEE_FINANCE_APPLICATION' OR EXISTS (
      SELECT 1 FROM employee_finance_applications source WHERE source.company_id = ${item}.company_id
        AND source.id::text = ${item}.source_entity_id AND source.status::text = ${item}.metadata->>'workflow_state'
        AND source.approval_cycle::text = ${item}.metadata->>'workflow_cycle'
        AND (CASE WHEN ${item}.metadata->>'workflow_delegate' = 'true' THEN EXISTS (
          SELECT 1 FROM employee_finance_approval_delegations d
          WHERE d.company_id = ${item}.company_id AND d.delegate_company_user_id = ${item}.assignee_company_user_id
            AND d.status = 'ACTIVE' AND d.revoked_at IS NULL AND (now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date BETWEEN d.starts_on AND d.ends_on
            AND d.stages ? (${item}.metadata->>'workflow_stage')
            AND ${permissionNotBlockedSql(`${item}.assignee_company_user_id`, role)}
            AND ${currentStagePermission('d.delegator_company_user_id', role)}
        ) ELSE ${currentStagePermission(`${item}.assignee_company_user_id`, role)} END)
    )) AND
    (${item}.source_module <> 'training' OR ${item}.source_entity_type <> 'TRAINING_PARTICIPANT' OR EXISTS (
      SELECT 1 FROM training_participants source JOIN training_sessions s ON s.company_id = source.company_id AND s.id = source.session_id
      WHERE source.company_id = ${item}.company_id AND source.id::text = ${item}.source_entity_id
        AND source.status = ${item}.metadata->>'workflow_state' AND s.status = 'SCHEDULED'
        AND (source.status NOT IN ('REQUESTED', 'WAITLISTED') OR s.ends_at > now())
        AND ${currentStagePermission(`${item}.assignee_company_user_id`, role)}
    )) AND
    (${item}.source_entity_type <> 'PAYROLL_HOLD_REVIEW' OR EXISTS (
      SELECT 1 FROM employee_payroll_profiles source WHERE source.company_id = ${item}.company_id
        AND source.id::text = ${item}.source_entity_id AND source.payroll_hold = true
        AND ${currentStagePermission(`${item}.assignee_company_user_id`, role)}
    ))
  )`;
}
