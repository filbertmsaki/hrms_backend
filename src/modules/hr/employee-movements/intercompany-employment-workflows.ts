import type { EntityManager } from 'typeorm';

export type WorkflowKind =
  | 'leave'
  | 'loan_advance'
  | 'wage_hold'
  | 'final_settlement'
  | 'payroll';
export type WorkflowStatus =
  | 'ACTION_REQUIRED'
  | 'LOCAL_WORKFLOW'
  | 'RETAINED'
  | 'RESOLVED'
  | 'NOT_APPLICABLE';

type RecordKind =
  | 'offboarding'
  | 'leave_exit'
  | 'leave_balance'
  | 'leave_item'
  | 'loan'
  | 'exit_recovery'
  | 'wage_hold'
  | 'wage_release'
  | 'payroll_profile'
  | 'final_settlement'
  | 'final_salary'
  | 'settlement_item'
  | 'enrollment';

type WorkflowRecord = {
  kind: RecordKind;
  id: number;
  status: string;
  effective_from: string | null;
  effective_to: string | null;
  parent_id: number | null;
};

type WorkflowEntry = {
  kind: WorkflowKind;
  status: WorkflowStatus;
  detail: string;
  records: WorkflowRecord[];
};

export type WorkflowSnapshot = {
  side: 'SOURCE' | 'RECEIVING';
  company_id: number;
  employee_id: number | null;
  recorded_at: string;
  items: WorkflowEntry[];
};

export type WorkflowCase = {
  mode: string;
  effective_date: string;
  end_date: string | null;
  source_company_id: number;
  source_employee_id: number;
  receiving_company_id: number;
  receiving_employee_id: number | null;
  source_offboarding_id: number | null;
};

export function changesLegalEmployer(mode: string) {
  return mode === 'EMPLOYER_CHANGE' || mode === 'SEPARATION_AND_REHIRE';
}

const workflowRecords = `
  WITH exit_case AS (
    SELECT o.id, o.last_working_date FROM offboarding_requests o
    WHERE o.company_id = $1 AND o.employee_id = $2 AND o.id = $4
      AND o.status = 'completed' AND o.deleted_at IS NULL AND o.last_working_date < $3::date
  ), current_final AS (
    SELECT s.* FROM payroll_exit_settlements s JOIN exit_case o ON o.id = s.case_id
    WHERE s.company_id = $1 AND s.employee_id = $2 AND s.exit_date = o.last_working_date
    ORDER BY (s.status IN ('DRAFT','SUBMITTED','APPROVED','IN_PAYMENT','PAID')) DESC, s.revision DESC LIMIT 1
  ), owned_wages AS (
    SELECT hold.id, hold.period_id, hold.status, hold.posted_amount, COALESCE(SUM(release.paid_amount),0) AS paid_amount
    FROM payroll_wage_adjustments hold
    LEFT JOIN payroll_wage_adjustments release
      ON (release.company_id, release.employee_id, release.source_hold_id) = (hold.company_id, hold.employee_id, hold.id)
    WHERE hold.company_id = $1 AND hold.employee_id = $2 AND hold.source_hold_id IS NULL AND hold.status <> 'CANCELLED'
    GROUP BY hold.id
  ), records AS (
    SELECT 'offboarding' AS kind, id, 'COMPLETED' AS status, last_working_date::text AS effective_from,
      NULL::text AS effective_to, NULL::integer AS parent_id FROM exit_case
    UNION ALL
    SELECT 'leave_exit', l.id, UPPER(l.status), l.exit_date::text, NULL, o.id
    FROM leave_exit_settlements l JOIN exit_case o ON l.exit_date = o.last_working_date
      AND (l.offboarding_request_id = o.id OR l.offboarding_request_id IS NULL)
    WHERE l.company_id = $1 AND l.employee_id = $2
    UNION ALL
    SELECT 'leave_balance', l.id, 'LOCAL_BALANCE', l.leave_year_start_date::text, l.leave_year_end_date::text, NULL
    FROM leave_balances l WHERE l.company_id = $1 AND l.employee_id = $2
      AND ($3::date BETWEEN l.leave_year_start_date AND l.leave_year_end_date
        OR (l.leave_year_start_date IS NULL AND l.fiscal_year = to_char($3::date, 'YYYY')))
      AND NOT EXISTS (SELECT 1 FROM exit_case)
    UNION ALL
    SELECT CASE i.item_type WHEN 'leave_encashment' THEN 'leave_item' WHEN 'final_salary' THEN 'final_salary' ELSE 'settlement_item' END, i.id,
      CASE WHEN i.paid_at IS NOT NULL THEN 'PAID' ELSE UPPER(i.status::text) END, NULL, NULL, o.id
    FROM offboarding_settlement_items i JOIN exit_case o ON o.id = i.offboarding_request_id
    WHERE i.company_id = $1 AND i.item_type IN ('leave_encashment','final_salary','severance','gratuity','tax_clearance')
    UNION ALL
    SELECT 'loan', a.id, a.status::text, NULL, NULL, NULL FROM employee_finance_accounts a
    WHERE a.company_id = $1 AND a.employee_id = $2 AND a.status <> 'CANCELLED'
    UNION ALL
    SELECT 'exit_recovery', r.id, r.status, NULL, NULL, r.account_id
    FROM employee_finance_exit_recoveries r JOIN exit_case o ON o.id = r.offboarding_request_id
    JOIN employee_finance_accounts a ON (a.company_id,a.employee_id,a.id) = (r.company_id,r.employee_id,r.account_id)
    WHERE r.company_id = $1 AND r.employee_id = $2
    UNION ALL
    SELECT 'wage_hold', id, CASE WHEN posted_amount IS NULL THEN status
      WHEN posted_amount > paid_amount THEN 'OUTSTANDING' ELSE 'RELEASED' END, NULL, NULL, period_id FROM owned_wages
    UNION ALL
    SELECT 'wage_release', r.id, CASE WHEN r.paid_amount >= r.posted_amount THEN 'PAID'
      WHEN r.paid_amount > 0 THEN 'PARTLY_PAID' ELSE r.status END, NULL, NULL, r.period_id
    FROM payroll_wage_adjustments r JOIN owned_wages h ON h.id = r.source_hold_id
    WHERE r.company_id = $1 AND r.employee_id = $2 AND r.status <> 'CANCELLED'
    UNION ALL
    SELECT 'payroll_profile', p.id, 'HOLD_ENABLED', NULL, NULL, NULL FROM employee_payroll_profiles p
    WHERE p.company_id = $1 AND p.employee_id = $2 AND p.payroll_hold = true
    UNION ALL
    SELECT 'final_settlement', id, status, exit_date::text, NULL, case_id FROM current_final
    UNION ALL
    SELECT 'enrollment', e.id, e.status::text, e.effective_from::text, e.effective_to::text, NULL
    FROM employee_payroll_enrollments e WHERE e.company_id = $1 AND e.employee_id = $2
      AND e.status IN ('ACTIVE','APPROVED','SCHEDULED','ENDED')
  ) SELECT * FROM records ORDER BY kind, id
`;

function underlyingWorkflows(
  row: WorkflowCase,
  source: boolean,
  records: WorkflowRecord[],
): WorkflowEntry[] {
  const group = (...kinds: RecordKind[]) =>
    records.filter(({ kind }) => kinds.includes(kind));
  const exit = group('offboarding')[0];
  const localExit =
    source &&
    (changesLegalEmployer(row.mode) || row.source_offboarding_id !== null);
  const leave = group('leave_exit', 'leave_balance', 'leave_item');
  const loans = group('loan', 'exit_recovery');
  const holds = group('wage_hold', 'wage_release', 'payroll_profile');
  const final = group('final_settlement', 'final_salary', 'settlement_item');
  const finalVersion = final.find(({ kind }) => kind === 'final_settlement');
  const enrollments = group('enrollment');
  const exitDate = exit?.effective_from;
  const activeAtExit =
    exitDate &&
    enrollments.some(
      ({ effective_from, effective_to }) =>
        effective_from !== null &&
        effective_from <= exitDate &&
        (!effective_to || effective_to >= exitDate),
    );

  const settledItem = ({ status }: WorkflowRecord) =>
    ['PAID', 'COMPLETED', 'WAIVED'].includes(status);
  const leaveDue = leave.some(
    ({ status, kind }) => kind === 'leave_exit' && status === 'DRAFT',
  );
  const finalApproved =
    finalVersion &&
    ['APPROVED', 'IN_PAYMENT', 'PAID'].includes(finalVersion.status);
  const legacyPaid =
    final.some(
      ({ kind, status }) =>
        kind === 'final_salary' && ['PAID', 'WAIVED'].includes(status),
    ) &&
    [...final, ...leave.filter(({ kind }) => kind === 'leave_item')].every(
      settledItem,
    );
  const needsFinal = Boolean(
    activeAtExit ||
    final.length ||
    leave.some(
      ({ status, kind }) =>
        (kind === 'leave_item' &&
          !['PAID', 'COMPLETED', 'WAIVED'].includes(status)) ||
        status === 'FINAL_SETTLEMENT',
    ),
  );

  let leaveStatus: WorkflowStatus = 'NOT_APPLICABLE';
  let leaveDetail = 'No related leave workflow records were found.';
  if (localExit && !exit) {
    leaveStatus = 'ACTION_REQUIRED';
    leaveDetail =
      'Link the completed source separation to review its leave settlement.';
  } else if (leaveDue) {
    leaveStatus = 'ACTION_REQUIRED';
    leaveDetail =
      'Have the source Leave team approve or resolve the draft exit leave settlement.';
  } else if (
    leave.some(({ status }) =>
      [
        'PENDING',
        'BLOCKED',
        'IN_PROGRESS',
        'APPROVED',
        'PENDING_PAYROLL',
        'FINAL_SETTLEMENT',
      ].includes(status),
    )
  ) {
    leaveStatus = 'LOCAL_WORKFLOW';
    leaveDetail =
      'Leave remains in this company’s existing settlement workflow.';
  } else if (leave.some(({ kind }) => kind === 'leave_balance')) {
    leaveStatus = 'RETAINED';
    leaveDetail =
      'Leave balances stay with this employee’s local company profile.';
  } else if (
    leave.some(({ status }) =>
      ['PAID', 'PROCESSED', 'COMPLETED', 'WAIVED'].includes(status),
    )
  ) {
    leaveStatus = 'RESOLVED';
    leaveDetail =
      'The related leave settlement was processed or closed locally.';
  }

  let finalStatus: WorkflowStatus = 'NOT_APPLICABLE';
  let finalDetail =
    'No separate final settlement applies to this side of the handoff.';
  if (
    localExit &&
    (!exit || (finalVersion ? !finalApproved : needsFinal && !legacyPaid))
  ) {
    finalStatus = 'ACTION_REQUIRED';
    finalDetail = exit
      ? 'Approve the source final settlement in its existing payroll workflow.'
      : 'Link the completed source separation.';
  } else if (localExit && finalVersion && finalVersion.status !== 'PAID') {
    finalStatus = 'LOCAL_WORKFLOW';
    finalDetail =
      'Final settlement is approved. Payment and reconciliation remain with the source company.';
  } else if (localExit && (finalVersion || legacyPaid)) {
    finalStatus = 'RESOLVED';
    finalDetail =
      'The source company has recorded the final settlement payment or closure.';
  }

  const unpaidLoan = loans.some(
    ({ kind, status }) =>
      kind === 'loan' && !['SETTLED', 'WRITTEN_OFF'].includes(status),
  );
  const openHold = holds.some(
    ({ kind, status }) =>
      kind === 'payroll_profile' ||
      (kind === 'wage_hold' && status !== 'RELEASED') ||
      (kind === 'wage_release' && status !== 'PAID'),
  );

  let payrollStatus: WorkflowStatus;
  let payrollDetail: string;
  const intersects = (record: WorkflowRecord, start: string, end: string) =>
    record.effective_from !== null &&
    record.effective_from <= end &&
    (!record.effective_to || record.effective_to >= start);
  if (row.mode === 'SECONDMENT') {
    const overlap =
      !source &&
      enrollments.some((item) =>
        intersects(
          item,
          row.effective_date,
          row.end_date ?? row.effective_date,
        ),
      );
    payrollStatus = overlap
      ? 'ACTION_REQUIRED'
      : source
        ? 'RETAINED'
        : 'NOT_APPLICABLE';
    payrollDetail = overlap
      ? 'End or reschedule host payroll enrollment outside the secondment window.'
      : source
        ? 'The source company remains the payroll employer during the secondment.'
        : 'No host payroll enrollment overlaps the secondment.';
  } else if (source) {
    const overlaps = enrollments.some(
      ({ effective_to }) => !effective_to || effective_to >= row.effective_date,
    );
    payrollStatus = overlaps
      ? 'ACTION_REQUIRED'
      : enrollments.length
        ? 'RESOLVED'
        : 'NOT_APPLICABLE';
    payrollDetail = overlaps
      ? 'Close or resolve the source enrollment before the receiving effective date.'
      : 'No source enrollment extends into the receiving employment.';
  } else {
    const incoming = enrollments.find(
      ({ status, effective_from }) =>
        status !== 'ENDED' && effective_from === row.effective_date,
    );
    const overlap =
      incoming &&
      enrollments.some(
        (item) =>
          item.id !== incoming.id &&
          intersects(
            item,
            row.effective_date,
            incoming.effective_to ?? '9999-12-31',
          ),
      );
    payrollStatus = incoming && !overlap ? 'LOCAL_WORKFLOW' : 'ACTION_REQUIRED';
    payrollDetail = overlap
      ? 'Resolve overlapping enrollments in the receiving company.'
      : incoming
        ? 'The receiving company has an approved enrollment for the effective date.'
        : 'Approve the receiving enrollment for the handoff effective date.';
  }

  return [
    {
      kind: 'leave',
      status: leaveStatus,
      detail: leaveDetail,
      records: [...group('offboarding'), ...leave],
    },
    {
      kind: 'loan_advance',
      status: unpaidLoan
        ? 'RETAINED'
        : loans.length
          ? 'RESOLVED'
          : 'NOT_APPLICABLE',
      detail: unpaidLoan
        ? 'Outstanding loans and advances remain with the issuing company for its recovery workflow.'
        : loans.length
          ? 'The related local accounts are closed.'
          : 'No related loan or advance accounts were found.',
      records: loans,
    },
    {
      kind: 'wage_hold',
      status: openHold
        ? 'RETAINED'
        : holds.length
          ? 'RESOLVED'
          : 'NOT_APPLICABLE',
      detail: openHold
        ? 'Holds and release payments remain with the company that recorded them.'
        : holds.length
          ? 'The related holds were released locally.'
          : 'No related wage holds were found.',
      records: holds,
    },
    {
      kind: 'final_settlement',
      status: finalStatus,
      detail: finalDetail,
      records: [...group('offboarding'), ...final],
    },
    {
      kind: 'payroll',
      status: payrollStatus,
      detail: payrollDetail,
      records: enrollments,
    },
  ];
}

export async function readWorkflowSnapshot(
  manager: EntityManager,
  row: WorkflowCase,
  side: WorkflowSnapshot['side'],
): Promise<WorkflowSnapshot> {
  const source = side === 'SOURCE';
  const companyId = source ? row.source_company_id : row.receiving_company_id;
  const employeeId = source
    ? row.source_employee_id
    : row.receiving_employee_id;
  const records =
    employeeId === null
      ? []
      : await manager.query<WorkflowRecord[]>(workflowRecords, [
          companyId,
          employeeId,
          row.effective_date,
          source ? row.source_offboarding_id : null,
        ]);
  return {
    side,
    company_id: companyId,
    employee_id: employeeId,
    recorded_at: new Date().toISOString(),
    items: employeeId === null ? [] : underlyingWorkflows(row, source, records),
  };
}
