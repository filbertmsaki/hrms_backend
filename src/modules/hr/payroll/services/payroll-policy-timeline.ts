import type { EntityManager } from 'typeorm';

export type DatedPayrollPolicy = {
  policyKey: string;
  effectiveFrom: string;
  treatment: string;
  parameters: Record<string, unknown> | null;
  isActive: boolean;
};

export async function loadPayrollPolicyTimeline(
  manager: EntityManager,
  companyId: number,
  keys: string[],
  through: string,
) {
  return manager.query<DatedPayrollPolicy[]>(
    `
    SELECT policy_key AS "policyKey",effective_from::text AS "effectiveFrom", treatment, parameters,is_active AS "isActive"
    FROM payroll_policy_revisions WHERE company_id=$1 AND policy_key=ANY($2::text[]) AND effective_from<=$3
    ORDER BY effective_from DESC,version DESC`,
    [companyId, keys, through],
  );
}

export function payrollPolicyOn(
  timeline: readonly DatedPayrollPolicy[],
  key: string,
  date: string,
) {
  const row = timeline.find(
    (item) => item.policyKey === key && item.effectiveFrom <= date,
  );
  return row?.isActive ? row : null;
}
