import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { NotificationAudience } from './notification-automation.dto';
import { potentialMissedLeaveReturnSql } from '../../hr/leave/utils/leave-return-evidence';
import { workflowActionVisibilitySql } from '../../hr/action-inbox/workflow-action-visibility';

const DATE_ONLY = 'DATE';
const INSTANT = 'INSTANT';
export const STALE_NOTIFICATION_SOURCE =
  'The source changed or is no longer eligible';

type SourceDefinition = {
  name: string;
  module: string;
  entityType: string;
  route: string | ((sourceId: string) => string);
  employeeRoute?: string;
  allowedAudiences: ReadonlyArray<NotificationAudience>;
  permission?: string;
  excludeOwner?: boolean;
  dateKind: typeof DATE_ONLY | typeof INSTANT;
  select: string;
};

const ASSIGNED = ['OWNER', 'MANAGER'] as const;
const EMPLOYMENT = [
  'EMPLOYEE',
  'OWNER',
  'MANAGER',
  'HR',
  'EMPLOYEE_AND_HR',
  'EMPLOYEE_HR_AND_MANAGER',
  'CUSTOM',
] as const;
const FINANCE = ['CUSTOM'] as const;

export const NOTIFICATION_SOURCES = {
  'hr.task.pending': {
    name: 'Pending task or approval',
    module: 'action-inbox',
    entityType: 'ACTION_ITEM',
    route: '/dashboard',
    allowedAudiences: ASSIGNED,
    dateKind: INSTANT,
    select: actionSource('opened_at'),
  },
  'hr.task.overdue': {
    name: 'Overdue task or approval',
    module: 'action-inbox',
    entityType: 'ACTION_ITEM',
    route: '/dashboard',
    allowedAudiences: ASSIGNED,
    dateKind: INSTANT,
    select: actionSource('due_at'),
  },
  'hr.contract.expiring': {
    name: 'Employment contract expiry',
    module: 'contracts',
    entityType: 'EMPLOYMENT_CONTRACT',
    route: '/dashboard/employees/contracts',
    employeeRoute: '/dashboard/me/contracts',
    allowedAudiences: EMPLOYMENT,
    permission: 'employment_contracts:read',
    dateKind: DATE_ONLY,
    select: `SELECT c.id::text source_id, c.end_date::text due, e.id employee_id,
      c.issued_by_company_user_id owner_id, c.version::text || ':' || c.end_date::text revision
      FROM employment_contracts c
      JOIN employees e ON e.company_id = c.company_id AND e.id = c.employee_id
      WHERE c.company_id = $1 AND c.status = 'SIGNED' AND c.ended_at IS NULL
        AND e.employment_status = 'active'`,
  },
  'hr.probation.confirmation_due': {
    name: 'Probation confirmation due',
    module: 'probation',
    entityType: 'PROBATION_CASE',
    route: '/dashboard/probation/team',
    employeeRoute: '/dashboard/me/probation',
    allowedAudiences: EMPLOYMENT,
    permission: 'probation_cases:read',
    dateKind: DATE_ONLY,
    select: `SELECT p.id::text source_id, p.current_due_date::text due, p.employee_id,
      p.manager_company_user_id owner_id, p.current_cycle_number::text || ':' || p.current_due_date::text revision
      FROM probation_cases p WHERE p.company_id = $1
        AND p.status IN ('ACTIVE', 'OBJECTIVES_PENDING', 'SELF_ASSESSMENT_PENDING', 'MANAGER_REVIEW_PENDING', 'HR_REVIEW_PENDING', 'EXTENDED')`,
  },
  'hr.kpi.period_ending': {
    name: 'Assigned KPI reporting period ends',
    module: 'kpi',
    entityType: 'KPI_PERIOD',
    route: '/dashboard/me/kpi',
    employeeRoute: '/dashboard/me/kpi',
    allowedAudiences: ['EMPLOYEE'],
    dateKind: DATE_ONLY,
    select: `SELECT DISTINCT p.id::text || ':' || e.id::text source_id, p.end_date::text due, e.id employee_id,
      NULL::int owner_id, concat_ws(':', p.id, p.end_date) revision
      FROM phase1a_kpi_assignments a JOIN phase1a_kpi_periods p ON p.company_id = a.company_id AND p.id = a.period_id
      JOIN employees e ON e.company_id = a.company_id AND e.id = a.subject_id
      WHERE a.company_id = $1 AND a.subject_type = 'employee' AND a.status = 'active'
        AND e.employment_status = 'active' AND (e.exit_date IS NULL OR e.exit_date >= p.end_date)`,
  },
  'hr.payroll.cutoff': {
    name: 'Payroll input cutoff',
    module: 'payroll',
    entityType: 'PAYROLL_PERIOD',
    route: payrollPeriodRoute,
    allowedAudiences: FINANCE,
    permission: 'payroll:periods-read',
    dateKind: DATE_ONLY,
    select: payrollSource('cutoff_date'),
  },
  'hr.payroll.payment_due': {
    name: 'Payroll payment deadline',
    module: 'payroll',
    entityType: 'PAYROLL_PERIOD',
    route: payrollPeriodRoute,
    allowedAudiences: FINANCE,
    permission: 'payroll:periods-read',
    dateKind: DATE_ONLY,
    select: payrollSource('payment_date'),
  },
  'hr.payroll.processing_due': {
    name: 'Payroll processing date',
    module: 'payroll',
    entityType: 'PAYROLL_PERIOD',
    route: payrollPeriodRoute,
    allowedAudiences: FINANCE,
    permission: 'payroll:periods-read',
    dateKind: DATE_ONLY,
    select: `SELECT p.id::text source_id, dates.due::text due, NULL::int employee_id,
      NULL::int owner_id, dates.due::text revision
      FROM payroll_periods p JOIN payroll_settings s ON s.company_id=p.company_id
      CROSS JOIN LATERAL (SELECT COALESCE(p.processing_date_override,
        GREATEST(p.cutoff_date,p.payment_date-s.processing_lead_days)) AS due) dates
      WHERE p.company_id=$1 AND p.status IN ('SCHEDULED','OPEN','PROCESSING')
        AND (s.opening_period_start IS NULL OR p.start_date>=s.opening_period_start)
        AND NOT EXISTS (SELECT 1 FROM payroll_runs r WHERE (r.company_id,r.period_id)=(p.company_id,p.id)
          AND r.status IN ('APPROVED','LOCKED'))`,
  },
  'hr.payroll.bank_rejected': {
    name: 'Salary transfer rejected by bank',
    module: 'payroll',
    entityType: 'PAYROLL_PAYMENT_EVENT',
    route: payrollPeriodRoute,
    allowedAudiences: FINANCE,
    permission: 'payroll:payments-confirm',
    dateKind: INSTANT,
    select: payrollBankException('REJECTED'),
  },
  'hr.payroll.bank_returned': {
    name: 'Salary transfer returned by bank',
    module: 'payroll',
    entityType: 'PAYROLL_PAYMENT_EVENT',
    route: payrollPeriodRoute,
    allowedAudiences: FINANCE,
    permission: 'payroll:payments-confirm',
    dateKind: INSTANT,
    select: payrollBankException('RETURNED'),
  },
  'hr.payroll.statutory_remittance_due': {
    name: 'Statutory payroll remittance deadline',
    module: 'payroll',
    entityType: 'PAYROLL_REMITTANCE',
    route: (id) =>
      id.startsWith('OPENING:')
        ? '/dashboard/payroll/opening-balances/obligations?batch=' +
          encodeURIComponent(id.split(':')[1])
        : payrollPeriodRoute(id),
    allowedAudiences: FINANCE,
    permission: 'payroll:payments-confirm',
    dateKind: DATE_ONLY,
    // Use the locked run snapshot and the same signed settlement ledger as payroll reconciliation.
    select: `WITH liabilities AS (
      SELECT run.company_id, run.id, run.period_id, obligation.target, result->>'currency' currency,
        sum(COALESCE(NULLIF(line->>'employee_amount', '')::numeric, 0) +
            COALESCE(NULLIF(line->>'employer_amount', '')::numeric, 0)) gross_due,
        min(CASE rule.value->>'type'
          WHEN 'NEXT_MONTH_END' THEN (date_trunc('month', dates.basis_date::timestamp) + interval '2 months' - interval '1 day')::date
          WHEN 'DAYS_AFTER' THEN dates.basis_date + COALESCE((rule.value->>'days')::int, 0)
        END) remittance_date
      FROM payroll_runs run
      CROSS JOIN LATERAL jsonb_array_elements(run.results) result
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(result #> '{report,statutory}') = 'array'
        THEN result #> '{report,statutory}' ELSE '[]'::jsonb END) line
      CROSS JOIN LATERAL (SELECT line->'remittance_due_rule' AS value) rule
      CROSS JOIN LATERAL (SELECT concat('statutory:', line->>'scheme_code', ':', COALESCE(line->>'version_id', '0')) target) obligation
      CROSS JOIN LATERAL (SELECT (CASE rule.value->>'basis'
        WHEN 'PAYMENT_DATE' THEN run.report_context #>> '{period,paymentDate}'
        WHEN 'PERIOD_END' THEN run.report_context #>> '{period,endDate}' END)::date basis_date) dates
      WHERE run.company_id = $1 AND run.status = 'LOCKED' AND line->>'generates_liability' = 'true'
      GROUP BY run.company_id, run.id, run.period_id, obligation.target, result->>'currency'
    )
    SELECT concat_ws(':', liability.period_id, liability.target, liability.currency) source_id, liability.remittance_date::text due,
      NULL::int employee_id, NULL::int owner_id, liability.remittance_date::text revision
    FROM liabilities liability WHERE liability.remittance_date IS NOT NULL AND liability.gross_due > COALESCE((
      SELECT sum(entry.amount) FROM payroll_settlement_entries entry
      WHERE entry.company_id = liability.company_id AND entry.run_id = liability.id
        AND entry.target = liability.target AND entry.currency = liability.currency
    ), 0)
    UNION ALL
    SELECT concat_ws(':','OPENING',b.id,l.id),l.detail->>'due_on',NULL::int,NULL::int,l.detail->>'due_on'
    FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
    WHERE l.company_id=$1 AND b.status='POSTED' AND l.kind='STATUTORY' AND l.amount>COALESCE((
      SELECT SUM(CASE WHEN r.reverses_id IS NULL THEN r.amount ELSE -r.amount END) FROM payroll_opening_obligation_remittances r
      WHERE (r.company_id,r.liability_id)=(l.company_id,l.id)),0)`,
  },
  'hr.performance.self_assessment_due': {
    name: 'Performance self-assessment deadline',
    module: 'kpi',
    entityType: 'PERFORMANCE_EVALUATION',
    route: '/dashboard/kpi',
    employeeRoute: '/dashboard/me/evaluations',
    allowedAudiences: ['EMPLOYEE'],
    dateKind: DATE_ONLY,
    select: evaluationSource('self_deadline', ['self_draft', 'self_returned']),
  },
  'hr.performance.manager_review_due': {
    name: 'Manager evaluation deadline',
    module: 'kpi',
    entityType: 'PERFORMANCE_EVALUATION',
    route: '/dashboard/kpi',
    allowedAudiences: ['OWNER'],
    dateKind: DATE_ONLY,
    select: evaluationSource('manager_deadline', [
      'self_submitted',
      'manager_draft',
      'manager_returned',
    ]),
  },
  'hr.performance.hr_review_due': {
    name: 'HR performance review deadline',
    module: 'kpi',
    entityType: 'PERFORMANCE_EVALUATION',
    route: '/dashboard/kpi',
    allowedAudiences: ['OWNER'],
    dateKind: DATE_ONLY,
    select: evaluationSource('hr_deadline', ['manager_submitted']),
  },
  'hr.training.session_upcoming': {
    name: 'Upcoming training session',
    module: 'training',
    entityType: 'TRAINING_PARTICIPANT',
    route: '/dashboard/training',
    employeeRoute: '/dashboard/me/training',
    allowedAudiences: ['EMPLOYEE'],
    dateKind: INSTANT,
    select: `SELECT p.id::text source_id, to_char(s.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') due,
      p.employee_id, NULL::int owner_id, s.starts_at::text revision
      FROM training_participants p JOIN training_sessions s
        ON s.company_id = p.company_id AND s.id = p.session_id
      JOIN employees e ON e.company_id = p.company_id AND e.id = p.employee_id
      WHERE p.company_id = $1 AND s.status = 'SCHEDULED' AND p.status = 'CONFIRMED'
        AND e.employment_status = 'active' AND (e.exit_date IS NULL OR e.exit_date >= s.starts_at::date)`,
  },
  'hr.training.registration_due': {
    name: 'Training registration deadline',
    module: 'training',
    entityType: 'TRAINING_SESSION',
    route: '/dashboard/training',
    allowedAudiences: ['CUSTOM'],
    permission: 'training:manage',
    dateKind: INSTANT,
    select: `SELECT s.id::text source_id,
      to_char(s.registration_deadline AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') due,
      NULL::int employee_id, NULL::int owner_id, s.registration_deadline::text revision
      FROM training_sessions s WHERE s.company_id = $1 AND s.status = 'SCHEDULED'`,
  },
  'hr.training.session_approval_pending': {
    name: 'Training session approval pending',
    module: 'training',
    entityType: 'TRAINING_SESSION',
    route: '/dashboard/training',
    allowedAudiences: ['CUSTOM'],
    permission: 'training:approve',
    excludeOwner: true,
    dateKind: INSTANT,
    select: `SELECT s.id::text source_id,
      to_char(submission.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') due,
      NULL::int employee_id, s.requested_by owner_id, submission.id::text revision
      FROM training_sessions s
      JOIN LATERAL (SELECT id, created_at FROM training_events
        WHERE company_id = s.company_id AND session_id = s.id AND action = 'SUBMIT'
        ORDER BY id DESC LIMIT 1) submission ON true
      WHERE s.company_id = $1 AND s.status = 'PENDING_APPROVAL'`,
  },
  'hr.training.certificate_expiring': {
    name: 'Training certificate expiry',
    module: 'training',
    entityType: 'TRAINING_CERTIFICATE',
    route: '/dashboard/training',
    employeeRoute: '/dashboard/me/training',
    allowedAudiences: ['EMPLOYEE'],
    dateKind: DATE_ONLY,
    select: `SELECT c.id::text source_id, c.expires_on::text due, p.employee_id,
      NULL::int owner_id, c.expires_on::text revision
      FROM training_certificates c JOIN training_participants p
        ON p.company_id = c.company_id AND p.id = c.participant_id
      WHERE c.company_id = $1 AND c.revoked_at IS NULL`,
  },
  'hr.employee_movement.temporary_expiry': {
    name: 'Temporary assignment expiry',
    module: 'employee_movements',
    entityType: 'EMPLOYEE_MOVEMENT',
    route: '/dashboard/movements/cases',
    employeeRoute: '/dashboard/me/employment',
    allowedAudiences: ['EMPLOYEE', 'OWNER', 'HR'],
    permission: 'employee_movements:read',
    dateKind: DATE_ONLY,
    select: `SELECT m.id::text source_id, m.temporary_end_date::text due, m.employee_id,
      m.requested_by_company_user_id AS owner_id, m.temporary_end_date::text revision
      FROM employee_movements m WHERE m.company_id = $1 AND m.status = 'APPLIED'
        AND NOT EXISTS (SELECT 1 FROM employee_movements child WHERE child.company_id = m.company_id
          AND child.reverses_movement_id = m.id AND child.status IN ('APPROVED','SCHEDULED','APPLYING','APPLIED'))`,
  },
  'hr.offboarding.retirement_due': {
    name: 'Retirement planning deadline',
    module: 'offboarding',
    entityType: 'RETIREMENT_PLAN',
    route: '/dashboard/employees/offboarding',
    employeeRoute: '/dashboard/me/employment',
    allowedAudiences: ['EMPLOYEE', 'HR', 'EMPLOYEE_AND_HR'],
    permission: 'offboarding_retirement:policy',
    dateKind: DATE_ONLY,
    select: `SELECT DISTINCT ON (e.id) e.id::text source_id, dates.retirement_date::text due, e.id employee_id,
      NULL::int owner_id, p.id::text || ':' || dates.retirement_date::text revision
      FROM employees e JOIN offboarding_retirement_policies p ON p.company_id = e.company_id
      CROSS JOIN LATERAL (SELECT (e.date_of_birth + make_interval(years => p.normal_age_years))::date retirement_date) dates
      WHERE e.company_id = $1 AND e.employment_status IN ('active', 'suspended') AND e.exit_date IS NULL AND p.approved_at IS NOT NULL
        AND dates.retirement_date >= p.effective_from
        AND (p.effective_to IS NULL OR dates.retirement_date <= p.effective_to)
        AND NOT EXISTS (SELECT 1 FROM offboarding_requests r WHERE r.company_id = e.company_id
          AND r.employee_id = e.id AND r.offboarding_type = 'retirement'
          AND r.status NOT IN ('rejected', 'cancelled', 'completed'))
      ORDER BY e.id, dates.retirement_date, p.id`,
  },
  'hr.offboarding.last_working_day': {
    name: 'Scheduled last working day',
    module: 'offboarding',
    entityType: 'OFFBOARDING_REQUEST',
    route: '/dashboard/employees/offboarding',
    allowedAudiences: ['HR'],
    permission: 'offboarding_requests:read',
    dateKind: DATE_ONLY,
    select: `SELECT r.id::text source_id, r.last_working_date::text due, r.employee_id,
      NULL::int owner_id, r.last_working_date::text revision
      FROM offboarding_requests r WHERE r.company_id = $1 AND r.status IN
        ('approved','in_progress','ready_for_finalization')`,
  },
  'hr.offboarding.clearance_due': {
    name: 'Employee clearance deadline',
    module: 'offboarding',
    entityType: 'OFFBOARDING_CLEARANCE',
    route: '/dashboard/employees/offboarding',
    allowedAudiences: ['OWNER', 'HR', 'CUSTOM'],
    permission: 'offboarding_clearances:read',
    dateKind: DATE_ONLY,
    select: `SELECT c.id::text source_id, c.due_date::date::text due, r.employee_id,
      c.owner_company_user_id owner_id, concat_ws(':', c.due_date::date, c.owner_company_user_id) revision
      FROM offboarding_clearances c JOIN offboarding_requests r ON r.id = c.offboarding_request_id
      WHERE r.company_id = $1 AND c.status = 'pending'
        AND r.status IN ('approved', 'in_progress', 'ready_for_finalization')`,
  },
  'hr.finance.installment_due': {
    name: 'Employee finance installment due',
    module: 'employee_finance',
    entityType: 'EMPLOYEE_FINANCE_INSTALLMENT',
    route: '/dashboard/me/finance',
    employeeRoute: '/dashboard/me/finance',
    allowedAudiences: ['EMPLOYEE'],
    dateKind: DATE_ONLY,
    select: `SELECT i.id::text source_id, i.due_date::text due, i.employee_id, NULL::int owner_id,
      i.schedule_version::text || ':' || i.due_date::text revision
      FROM employee_finance_installments i WHERE i.company_id = $1
        AND i.status IN ('SCHEDULED','PARTIALLY_PAID','OVERDUE')`,
  },
  'hr.forms.deadline_due': {
    name: 'Employee form or survey closes',
    module: 'forms_feedback',
    entityType: 'FEEDBACK_PARTICIPATION',
    route: '/dashboard/forms-feedback',
    employeeRoute: '/dashboard/forms-feedback',
    allowedAudiences: ['EMPLOYEE'],
    dateKind: INSTANT,
    select: `SELECT p.id::text source_id, to_char(r.closes_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') due,
      p.employee_id, NULL::int owner_id, r.closes_at::text revision
      FROM feedback_participation p JOIN feedback_rounds r ON r.id = p.round_id AND r.company_id = p.company_id
      JOIN feedback_forms f ON f.id = r.form_id AND f.company_id = r.company_id
      WHERE p.company_id = $1 AND NOT p.submitted AND f.status = 'scheduled' AND r.opens_at <= now()`,
  },
  'hr.training.credential_expiring': {
    name: 'Professional credential expiry',
    module: 'training',
    entityType: 'TRAINING_CREDENTIAL_REVIEW',
    route: '/dashboard/training',
    employeeRoute: '/dashboard/me/profile',
    allowedAudiences: ['EMPLOYEE'],
    dateKind: DATE_ONLY,
    select: `SELECT review.id::text source_id, qualification.expiry_date::text due,
      review.employee_id, NULL::int owner_id, qualification.expiry_date::text revision
      FROM training_credential_reviews review
      JOIN employees employee ON employee.company_id = review.company_id AND employee.id = review.employee_id
      JOIN employee_professional_qualifications qualification ON qualification.employee_id = employee.id
        AND qualification.id = review.qualification_id AND qualification.updated_at = review.qualification_revision
      WHERE review.company_id = $1 AND review.action = 'VERIFY' AND employee.employment_status = 'active'
        AND qualification.expiry_date IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM training_credential_reviews later WHERE later.company_id = review.company_id
          AND later.employee_id = review.employee_id AND later.qualification_id = review.qualification_id AND later.id > review.id)`,
  },
  'hr.engagement.review_pending': {
    name: 'Recognition or award review pending',
    module: 'engagement',
    entityType: 'ENGAGEMENT_CASE',
    route: '/dashboard/engagement',
    allowedAudiences: ['CUSTOM'],
    permission: 'engagement:review',
    dateKind: INSTANT,
    select: `SELECT record.id::text source_id,
      to_char(MAX(event.created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') due,
      NULL::int employee_id, NULL::int owner_id, record.version::text revision
      FROM engagement_cases record
      JOIN engagement_case_events event ON event.company_id = record.company_id AND event.case_id = record.id AND event.action = 'SUBMIT'
      WHERE record.company_id = $1 AND record.kind IN ('AWARD', 'RECOGNITION') AND record.status = 'SUBMITTED'
      GROUP BY record.id`,
  },
  'hr.engagement.reward_approval_pending': {
    name: 'Reward approval pending',
    module: 'engagement',
    entityType: 'ENGAGEMENT_CASE',
    route: '/dashboard/engagement',
    allowedAudiences: ['CUSTOM'],
    permission: 'engagement:finance',
    dateKind: INSTANT,
    select: `SELECT record.id::text source_id,
      to_char(MAX(event.created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') due,
      NULL::int employee_id, NULL::int owner_id, record.version::text revision
      FROM engagement_cases record
      JOIN engagement_case_events event ON event.company_id = record.company_id AND event.case_id = record.id AND event.action = 'REVIEW'
      WHERE record.company_id = $1 AND record.kind = 'REWARD' AND record.status = 'REVIEWED'
      GROUP BY record.id`,
  },
  'hr.engagement.reward_payment_exception': {
    name: 'Reward payment exception',
    module: 'engagement',
    entityType: 'ENGAGEMENT_RECIPIENT',
    route: '/dashboard/engagement',
    allowedAudiences: ['CUSTOM'],
    permission: 'engagement:finance',
    dateKind: INSTANT,
    select: `SELECT recipient.id::text source_id, to_char(event.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') due,
      recipient.employee_id, NULL::int owner_id, event.id::text revision
      FROM engagement_recipients recipient
      JOIN LATERAL (SELECT id, created_at, action FROM engagement_case_events
        WHERE company_id = recipient.company_id AND case_id = recipient.case_id
          AND details->>'recipientId' = recipient.id::text AND action IN ('PAYMENT_EXCEPTION_OPEN', 'PAYMENT_EXCEPTION_RESOLVED')
        ORDER BY id DESC LIMIT 1) event ON event.action = 'PAYMENT_EXCEPTION_OPEN'
      WHERE recipient.company_id = $1`,
  },
  'hr.documents.expiring': {
    name: 'Employee document expiry',
    module: 'documents',
    entityType: 'DOCUMENT',
    route: '/dashboard/employees',
    employeeRoute: '/dashboard/me/profile',
    allowedAudiences: ['EMPLOYEE', 'HR'],
    permission: 'employees:read',
    dateKind: DATE_ONLY,
    select: `SELECT d.id::text source_id, d.expiry_date::date::text due, d.entity_id employee_id,
      NULL::int owner_id, d.expiry_date::date::text revision
      FROM documents d WHERE d.company_id = $1 AND upper(d.entity_type::text) = 'EMPLOYEE'`,
  },
  'hr.leave.end_approaching': {
    name: 'Approved leave ending',
    module: 'leave',
    entityType: 'LEAVE_REQUEST',
    route: '/dashboard/leave-management/requests',
    employeeRoute: '/dashboard/me/leave/requests',
    allowedAudiences: [
      'EMPLOYEE',
      'MANAGER',
      'HR',
      'EMPLOYEE_AND_HR',
      'EMPLOYEE_HR_AND_MANAGER',
    ],
    permission: 'leave_requests:read',
    dateKind: DATE_ONLY,
    select: leaveSource('end_date'),
  },
  'hr.leave.start_approaching': {
    name: 'Approved leave starting',
    module: 'leave',
    entityType: 'LEAVE_REQUEST',
    route: '/dashboard/leave-management/requests',
    employeeRoute: '/dashboard/me/leave/requests',
    allowedAudiences: [
      'EMPLOYEE',
      'MANAGER',
      'HR',
      'EMPLOYEE_AND_HR',
      'EMPLOYEE_HR_AND_MANAGER',
    ],
    permission: 'leave_requests:read',
    dateKind: DATE_ONLY,
    select: leaveSource('start_date'),
  },
  'hr.leave.return_expected': {
    name: 'Expected return from leave',
    module: 'leave',
    entityType: 'LEAVE_REQUEST',
    route: '/dashboard/leave-management/requests',
    employeeRoute: '/dashboard/me/leave/requests',
    allowedAudiences: [
      'EMPLOYEE',
      'MANAGER',
      'HR',
      'EMPLOYEE_AND_HR',
      'EMPLOYEE_HR_AND_MANAGER',
    ],
    permission: 'leave_requests:read',
    dateKind: DATE_ONLY,
    select: leaveSource('expected_return_date'),
  },
  'hr.leave.return_review_required': {
    name: 'Return-to-work review requested',
    module: 'leave',
    entityType: 'LEAVE_REQUEST',
    route: '/dashboard/leave-management/requests',
    allowedAudiences: ['MANAGER', 'HR'],
    permission: 'leave_requests:record-return',
    dateKind: DATE_ONLY,
    select:
      leaveSource('expected_return_date') +
      `
      AND r.expected_return_date < CURRENT_DATE AND ${potentialMissedLeaveReturnSql}
    `,
  },
} satisfies Record<string, SourceDefinition>;

export type NotificationSourceCode = keyof typeof NOTIFICATION_SOURCES;

export type NotificationSource = {
  source_id: string;
  due: string;
  employee_id: number | null;
  owner_id: number | null;
  revision: string;
  action_url: string | null;
  source_module: string | null;
  reference: string | null;
  inferred_due?: boolean;
};

function actionSource(column: 'opened_at' | 'due_at'): string {
  const date =
    column === 'due_at' ? 'COALESCE(a.due_at, a.opened_at)' : 'a.opened_at';
  return `SELECT a.id::text source_id, to_char(${date} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') due,
    a.assignee_employee_id employee_id, a.assignee_company_user_id owner_id,
    concat_ws(':', a.assignee_company_user_id, extract(epoch FROM a.opened_at), extract(epoch FROM ${date})) revision,
    a.action_url, a.source_module, a.source_entity_id::text reference, a.due_at IS NULL inferred_due
    FROM action_items a WHERE a.company_id = $1 AND a.status IN ('OPEN', 'IN_PROGRESS')
      AND ${workflowActionVisibilitySql('a')}`;
}

function payrollSource(column: 'cutoff_date' | 'payment_date'): string {
  return `SELECT p.id::text source_id, p.${column}::text due, NULL::int employee_id,
    NULL::int owner_id, p.${column}::text revision
    FROM payroll_periods p WHERE p.company_id = $1 AND p.status NOT IN ('CANCELLED', 'CLOSED')
    AND NOT EXISTS (SELECT 1 FROM payroll_settings s WHERE s.company_id=p.company_id AND s.opening_period_start>p.start_date)
    ${column === 'cutoff_date' ? "AND p.status<>'LOCKED'" : ''}`;
}

function payrollPeriodRoute(sourceId: string): string {
  return (
    '/dashboard/payroll/activation?tab=periods&period=' +
    encodeURIComponent(sourceId.split(':', 1)[0])
  );
}

function payrollBankException(kind: 'REJECTED' | 'RETURNED'): string {
  return `SELECT concat_ws(':',r.period_id,b.id) source_id,
    to_char(e.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') due,
    NULL::int employee_id,NULL::int owner_id,b.id::text revision,p.code::text reference
    FROM payroll_payment_batch_events b
    JOIN payroll_settlement_entries e ON (e.company_id,e.id)=(b.company_id,b.settlement_id)
    JOIN payroll_runs r ON (r.company_id,r.id)=(e.company_id,e.run_id)
    JOIN payroll_periods p ON (p.company_id,p.id)=(r.company_id,r.period_id)
    WHERE b.company_id=$1 AND b.kind='${kind}'`;
}

function evaluationSource(
  column: 'self_deadline' | 'manager_deadline' | 'hr_deadline',
  statuses: string[],
): string {
  const owner =
    column === 'hr_deadline'
      ? 'e.hr_reviewer_company_user_id'
      : 'm.company_user_id';
  return `SELECT e.id::text source_id, c.${column}::text due, e.employee_id,
    ${owner} owner_id, e.row_version::text || ':' || c.${column}::text revision
    FROM phase4_evaluations e JOIN phase4_evaluation_cycles c ON c.company_id = e.company_id AND c.id = e.cycle_id
    LEFT JOIN employees m ON m.company_id = e.company_id AND m.id = e.manager_employee_id
    WHERE e.company_id = $1 AND e.status IN (${statuses.map((status) => "'" + status + "'").join(', ')})`;
}

function leaveSource(
  column: 'start_date' | 'end_date' | 'expected_return_date',
): string {
  return `SELECT r.id::text source_id, r.${column}::text due, r.employee_id,
    NULL::int owner_id, r.${column}::text revision, r.leave_no::text reference
    FROM leave_requests r WHERE r.company_id = $1 AND r.status = 'approved'
      AND r.actual_return_date IS NULL AND r.return_superseded_by_id IS NULL`;
}

export function notificationSourceDefinition(
  code: string,
): SourceDefinition | undefined {
  return Object.hasOwn(NOTIFICATION_SOURCES, code)
    ? NOTIFICATION_SOURCES[code as NotificationSourceCode]
    : undefined;
}

@Injectable()
export class NotificationSourcesService {
  constructor(@InjectDataSource() private readonly database: DataSource) {}

  async cancelStaleOccurrences(companyId: number, code: string, now: Date) {
    const definition = notificationSourceDefinition(code);
    if (!definition) return;
    await this.database.query(
      `UPDATE notification_occurrences o
       SET state = 'CANCELLED', cancelled_at = $3, cancellation_reason = $4
       WHERE o.company_id = $1 AND o.event_code = $2 AND o.state = 'PENDING'
         AND NOT EXISTS (
           SELECT 1 FROM (${definition.select}) source
           WHERE source.source_id = o.source_id AND source.revision = o.source_revision AND source.due IS NOT NULL
         )`,
      [companyId, code, now, STALE_NOTIFICATION_SOURCE],
    );
  }

  async read(
    companyId: number,
    code: string,
    options: {
      firstDate?: string;
      lastDate?: string;
      sourceId?: string;
      afterId?: string;
    },
  ): Promise<NotificationSource[]> {
    const definition = notificationSourceDefinition(code);
    if (!definition) return [];
    const source = definition.select;
    const columns = source.includes(' a.action_url')
      ? ''
      : ', NULL::text action_url, NULL::text source_module' +
        (source.includes(' r.leave_no') ? '' : ', NULL::text reference');
    return this.database.query<NotificationSource[]>(
      `
      SELECT source.* ${columns} FROM (${source}) source
      WHERE due IS NOT NULL AND revision IS NOT NULL
        AND ($2::text IS NULL OR source_id = $2)
        AND ($3::text IS NULL OR left(due, 10) >= $3)
        AND ($4::text IS NULL OR left(due, 10) <= $4)
        AND source_id > $5
      ORDER BY source_id LIMIT 500
    `,
      [
        companyId,
        options.sourceId ?? null,
        options.firstDate ?? null,
        options.lastDate ?? null,
        options.afterId ?? '',
      ],
    );
  }
}
