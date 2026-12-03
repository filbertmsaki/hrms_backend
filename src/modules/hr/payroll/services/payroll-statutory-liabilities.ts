import { EntityManager } from 'typeorm';

export interface StatutoryLiability {
  payroll_run_id: number;
  component_code: string;
  liability_amount: string;
  remitted_amount: string;
  outstanding_amount: string;
}

export function statutoryLiabilities(
  manager: EntityManager,
  companyId: number,
  runIds: number[],
): Promise<StatutoryLiability[]> {
  if (!runIds.length) return Promise.resolve([]);
  return manager.query(
    `WITH liabilities AS (
    SELECT l.payroll_run_id,l.component_code,sum(CASE WHEN l.employer_amount <> 0 THEN l.employer_amount ELSE l.amount END) amount
    FROM employee_payroll_line_items l JOIN payroll_runs r ON r.id=l.payroll_run_id AND r.company_id=l.company_id
    WHERE l.company_id=$1 AND l.payroll_run_id=ANY($2::int[]) AND l.source_type='STATUTORY'
    AND r.run_type <> 'PARALLEL_TEST' GROUP BY l.payroll_run_id,l.component_code
  ), payments AS (
    SELECT payroll_run_id,component_code,sum(amount) amount FROM payroll_statutory_remittances
    WHERE company_id=$1 AND payroll_run_id=ANY($2::int[]) AND reversed_at IS NULL GROUP BY payroll_run_id,component_code
  )
  SELECT l.payroll_run_id,l.component_code,l.amount::numeric(20,2) AS liability_amount,
    coalesce(p.amount,0)::numeric(20,2) AS remitted_amount,(l.amount-coalesce(p.amount,0))::numeric(20,2) AS outstanding_amount
  FROM liabilities l LEFT JOIN payments p USING(payroll_run_id,component_code)
  ORDER BY l.payroll_run_id,l.component_code`,
    [companyId, runIds],
  );
}
