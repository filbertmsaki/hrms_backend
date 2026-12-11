import type { EntityManager } from 'typeorm';
import {
  DEFAULT_SCORING_CONFIG,
  scoreMetric,
  type PreviewInput,
  type ScoringConfig,
} from '../kpi/scorecard-scoring';

export async function trainingKpiResults(
  manager: EntityManager,
  companyId: number,
  employees: number[] | null,
  date: string,
) {
  const rows = await manager.query<
    Array<
      Pick<PreviewInput, 'type' | 'direction' | 'target' | 'actual'> & {
        employee_id: number;
        code: string;
        revision_id: number;
        observed_at: string;
        policy: ScoringConfig | null;
      }
    >
  >(
    `SELECT DISTINCT ON (assignment.subject_id, definition.code)
      assignment.subject_id AS employee_id, definition.code, revision.id AS revision_id,
      COALESCE(revision.reviewed_at, revision.updated_at)::text AS observed_at,
      version.measurement_type AS type, version.direction, target.target, revision.actual, configured.config AS policy
    FROM phase3_kpi_achievements achievement
    JOIN phase1a_kpi_assignments assignment ON assignment.company_id = achievement.company_id AND assignment.id = achievement.assignment_id
    JOIN phase3_kpi_achievement_revisions revision ON revision.company_id = achievement.company_id AND revision.id = achievement.approved_revision_id
      AND revision.achievement_id = achievement.id AND revision.status = 'approved' AND revision.period_id = assignment.period_id
    JOIN phase1a_kpi_definition_versions version ON version.company_id = revision.company_id AND version.id = revision.definition_version_id
    JOIN phase1a_kpi_definitions definition ON definition.company_id = version.company_id AND definition.id = version.definition_id
    JOIN phase1a_kpi_target_revisions target ON target.company_id = revision.company_id AND target.id = revision.target_revision_id AND target.assignment_id = assignment.id
    LEFT JOIN LATERAL (SELECT policy.config FROM phase2_scorecards card
      JOIN phase2_scorecard_versions card_version ON card_version.company_id = card.company_id AND card_version.scorecard_id = card.id
      JOIN phase2_scoring_policy_versions policy ON policy.company_id = card_version.company_id AND policy.id = card_version.policy_version_id
      WHERE card.company_id = assignment.company_id AND card.period_id = assignment.period_id
        AND card.subject_type = 'employee' AND card.subject_id = assignment.subject_id AND card_version.published_at IS NOT NULL
        AND card_version.entries @> jsonb_build_array(jsonb_build_object('assignmentId', assignment.id, 'targetRevisionId', target.id))
      ORDER BY card_version.published_at DESC, card_version.id DESC LIMIT 1) configured ON true
    WHERE achievement.company_id = $1 AND assignment.subject_type = 'employee' AND assignment.status IN ('active', 'inactive')
      AND ($2::int[] IS NULL OR assignment.subject_id = ANY($2))
      AND EXISTS (SELECT 1 FROM training_program_versions program, LATERAL jsonb_array_elements(program.gap_rules) rule
        WHERE program.company_id = $1 AND program.effective_from <= $3::date AND rule->>'type' = 'KPI' AND rule->>'code' = definition.code)
    ORDER BY assignment.subject_id, definition.code, COALESCE(revision.reviewed_at, revision.updated_at) DESC, revision.id DESC`,
    [companyId, employees, date],
  );
  return rows.map(
    ({ employee_id, code, revision_id, observed_at, policy, ...metric }) => ({
      employee_id,
      code,
      revision_id,
      observed_at,
      score: scoreMetric(
        { ...metric, entryId: revision_id, weight: '100', required: true },
        policy ?? DEFAULT_SCORING_CONFIG,
      ).scoredAchievement,
    }),
  );
}

export const trainingGapQuery = `
  WITH latest_program AS (
    SELECT DISTINCT ON (code) id, code, title, gap_rules, target_position_id
    FROM training_program_versions WHERE company_id = $1 AND effective_from <= $3::date
    ORDER BY code, effective_from DESC, revision DESC
  ), latest_appraisal AS (
    SELECT DISTINCT ON (employee_id) id, employee_id, finalized_at, final_snapshot
    FROM phase4_evaluations
    WHERE company_id = $1 AND status = 'finalized' AND finalized_at IS NOT NULL
      AND ($2::int[] IS NULL OR employee_id = ANY($2))
    ORDER BY employee_id, finalized_at DESC, id DESC
  ), frozen_kpi AS (
    SELECT DISTINCT ON (appraisal.employee_id, definition.code)
      appraisal.employee_id, definition.code, appraisal.id AS appraisal_id, appraisal.finalized_at,
      entry->>'approvedRevisionId' AS revision_id,
      (entry->>'achievement')::numeric AS score
    FROM latest_appraisal appraisal
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(appraisal.final_snapshot #> '{scorecard,entries}', '[]')) entry
    JOIN phase1a_kpi_definitions definition ON definition.company_id = $1 AND definition.id::text = entry->>'definitionId'
    WHERE entry->>'approvedRevisionId' IS NOT NULL AND entry->>'achievement' ~ '^-?[0-9]+(\\.[0-9]+)?$'
    ORDER BY appraisal.employee_id, definition.code, entry->>'approvedRevisionId' DESC
  ), approved_kpi AS (
    SELECT * FROM jsonb_to_recordset($7::jsonb) AS k(employee_id int, code text, revision_id int, observed_at timestamptz, score numeric)
  ), gaps AS (
    SELECT e.id AS employee_id, CONCAT(e.first_name, ' ', e.last_name) AS employee_name,
      program.id AS program_id, program.title, rule->>'type' AS source_type,
      rule->>'code' AS source_code,
      CASE WHEN use_approved THEN CONCAT('ACHIEVEMENT:', approved.revision_id, ':', rule->>'code')
        WHEN frozen.revision_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM training_gap_reviews prior WHERE prior.company_id = $1 AND prior.employee_id = e.id AND prior.program_id = program.id
            AND prior.source_key = CONCAT(appraisal.id, ':KPI:', rule->>'code')
        ) THEN CONCAT('ACHIEVEMENT:', frozen.revision_id, ':', rule->>'code')
        ELSE CONCAT(appraisal.id, ':', rule->>'type', ':', rule->>'code') END AS source_key
    FROM employees e
    LEFT JOIN latest_appraisal appraisal ON e.id = appraisal.employee_id
    JOIN latest_program program ON program.target_position_id IS NULL OR program.target_position_id = e.primary_position_id
    CROSS JOIN LATERAL jsonb_array_elements(program.gap_rules) rule
    LEFT JOIN frozen_kpi frozen ON rule->>'type' = 'KPI' AND frozen.employee_id = e.id AND frozen.code = rule->>'code'
    LEFT JOIN approved_kpi approved ON rule->>'type' = 'KPI' AND approved.employee_id = e.id AND approved.code = rule->>'code'
    CROSS JOIN LATERAL (SELECT approved.revision_id IS NOT NULL AND (frozen.revision_id IS NULL OR
      (approved.revision_id::text <> frozen.revision_id AND approved.observed_at > frozen.finalized_at)) AS use_approved) source
    WHERE e.company_id = $1 AND ($2::int[] IS NULL OR e.id = ANY($2))
      AND e.employment_status = 'active' AND (e.exit_date IS NULL OR e.exit_date >= $3::date)
      AND (
        (rule->>'type' = 'KPI' AND CASE WHEN use_approved THEN approved.score ELSE frozen.score END < (rule->>'minimumPercent')::numeric)
        OR (rule->>'type' = 'COMPETENCY' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(appraisal.final_snapshot #> '{composite,criteria}', '[]')) criterion
          WHERE criterion->>'code' = rule->>'code'
            AND (criterion->>'rating')::numeric * 100 /
                NULLIF((appraisal.final_snapshot #>> '{composite,competencyScaleMaximum}')::numeric, 0)
              < (rule->>'minimumPercent')::numeric
        ))
      )
      AND NOT EXISTS (
        SELECT 1 FROM training_participants participant
        JOIN training_sessions session ON session.company_id = $1 AND session.id = participant.session_id
        JOIN training_program_versions trained ON trained.company_id = $1 AND trained.id = session.program_id
        WHERE participant.company_id = $1 AND participant.employee_id = e.id AND trained.code = program.code
          AND ((participant.status = 'COMPLETED' AND participant.completion_at >= CASE
            WHEN use_approved OR approved.revision_id::text = frozen.revision_id THEN approved.observed_at ELSE appraisal.finalized_at END)
            OR (participant.status IN ('REQUESTED', 'WAITLISTED', 'CONFIRMED') AND session.status = 'SCHEDULED' AND session.ends_at > now()))
      )
  )
  SELECT gap.employee_id AS "employeeId", gap.employee_name AS "employeeName", gap.program_id AS "programId",
    gap.title AS program, COALESCE(review.decision, 'GAP_REVIEW') AS status, NULL::text AS "dueOn",
    gap.source_type AS "sourceType", gap.source_code AS "sourceCode", gap.source_key AS "sourceKey"
  FROM gaps gap LEFT JOIN training_gap_reviews review ON review.company_id = $1
    AND review.employee_id = gap.employee_id AND review.program_id = gap.program_id AND review.source_key = gap.source_key
  WHERE ($4::boolean = false OR review.decision = 'APPROVED')
    AND (review.decision IS NULL OR review.decision <> 'DISMISSED')
    AND ($5::int IS NULL OR (gap.program_id = $5 AND gap.source_key = $6))
  ORDER BY gap.employee_name, gap.program_id, gap.source_key
`;
