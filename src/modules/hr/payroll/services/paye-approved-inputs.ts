import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { StatutorySchemeTypeEnum } from '../payroll.enums';
import type { StatutoryPayCycleContext } from './statutory-calculator';

export type ApprovedPayeTransfer = {
  id: number;
  method: 'KEEP_SEPARATE' | 'CARRY_FORWARD';
};
export type ApprovedPayeRelief = {
  id: number;
  relief_code: string;
  amount: string;
  maximum_per_payment: string;
};

export function payeTransferFingerprint(
  cycle: StatutoryPayCycleContext,
  receivingScheme: string,
  receivingVersion: number,
) {
  const prior = cycle.prior
    .filter(
      ({ scheme_type, scheme_code }) =>
        scheme_type === StatutorySchemeTypeEnum.INCOME_TAX &&
        scheme_code !== receivingScheme,
    )
    .map(
      ({ scheme_code, version_id, employee_amount, pay_cycle, paye_special }) =>
        JSON.stringify([
          scheme_code,
          version_id,
          employee_amount,
          pay_cycle,
          paye_special ?? null,
        ]),
    );
  return createHash('sha256')
    .update(
      JSON.stringify([
        receivingScheme,
        receivingVersion,
        cycle.frequency,
        cycle.contributionMonth,
        prior.sort(),
      ]),
    )
    .digest('hex');
}

export async function loadApprovedPayeTransfer(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
  periodId: number,
  schemeCode: string,
  versionId: number,
  cycle: StatutoryPayCycleContext,
  reviewId?: number,
) {
  if (
    !cycle.prior.some(
      ({ scheme_type, scheme_code }) =>
        scheme_type === StatutorySchemeTypeEnum.INCOME_TAX &&
        scheme_code !== schemeCode,
    )
  )
    return undefined;
  const [review] = await manager.query<ApprovedPayeTransfer[]>(
    `SELECT approval.id,approval.method FROM payroll_paye_transfer_reviews approval
    JOIN payroll_periods prior ON (prior.company_id,prior.id)=(approval.company_id,approval.period_id)
    JOIN payroll_periods target ON (target.company_id,target.id)=(approval.company_id,$3::int)
    WHERE approval.company_id=$1 AND approval.employee_id=$2 AND approval.scheme_code=$4
      AND approval.prior_fingerprint=$5 AND approval.status='APPROVED' AND ($6::int IS NULL OR approval.id=$6)
      AND date_trunc('month',prior.payment_date)=date_trunc('month',target.payment_date)
      AND (prior.payment_date,prior.start_date)<=(target.payment_date,target.start_date)
    ORDER BY prior.payment_date DESC,approval.id DESC LIMIT 1`,
    [
      companyId,
      employeeId,
      periodId,
      schemeCode,
      payeTransferFingerprint(cycle, schemeCode, versionId),
      reviewId ?? null,
    ],
  );
  return review;
}

export function loadApprovedPayeReliefs(
  manager: EntityManager,
  input: {
    companyId: number;
    employeeId: number;
    jurisdiction?: string;
    date: string;
    currency?: string;
    residency?: string | null;
    employmentCategory?: string | null;
  },
) {
  if (
    !input.jurisdiction ||
    !input.currency ||
    !input.residency ||
    !input.employmentCategory
  )
    return Promise.resolve([] as ApprovedPayeRelief[]);
  return manager.query<ApprovedPayeRelief[]>(
    `SELECT id,relief_code,amount::text,maximum_per_payment::text FROM payroll_paye_relief_assignments
    WHERE company_id=$1 AND employee_id=$2 AND jurisdiction=$3 AND currency=$4 AND tax_residency=$5
      AND employment_tax_category=$6 AND $7::date BETWEEN effective_from AND effective_to AND status='APPROVED'
    ORDER BY relief_code,id`,
    [
      input.companyId,
      input.employeeId,
      input.jurisdiction,
      input.currency,
      input.residency,
      input.employmentCategory,
      input.date,
    ],
  );
}
