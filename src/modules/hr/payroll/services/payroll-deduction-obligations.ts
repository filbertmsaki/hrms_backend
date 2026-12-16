import type { EntityManager } from 'typeorm';
import type { DeductionObligationSourceDto } from '../dto/employee-deduction.dto';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import { PayrollEnrollmentInputs } from '../entities/payroll-enrollment-inputs.entity';
import { EmployeePayrollEnrollmentStatusEnum } from '../payroll.enums';

export type DeductionSource = DeductionObligationSourceDto & {
  reference: string | null;
  component_code: string;
};

export function obligationReference(value: string | null | undefined) {
  return value?.trim().replace(/\s+/g, ' ').toUpperCase() || null;
}

export function obligationSourceKey(source: DeductionObligationSourceDto) {
  return `${source.source_type}:${source.source_key}`;
}

export async function deductionObligationSources(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
) {
  const rows = await manager.query<DeductionSource[]>(
    `
    SELECT 'CASE' AS source_type, d.id::text AS source_key, d.reference, c.component_code
    FROM payroll_employee_deductions d JOIN payroll_deduction_categories c ON (c.company_id,c.id)=(d.company_id,d.category_id)
    WHERE d.company_id=$1 AND d.employee_id=$2 AND d.status IN ('DRAFT','SUBMITTED','APPROVED','SUSPENDED','DISPUTED')
    UNION ALL
    SELECT 'ASSIGNMENT', a.component_code, a.reference, a.component_code FROM (
      SELECT DISTINCT ON (component_code) component_code, reference, stopped, effective_to
      FROM employee_payroll_component_changes WHERE company_id=$1 AND employee_id=$2 AND status='APPROVED'
        AND section IN ('DEDUCTION','EXTERNAL_LOAN') ORDER BY component_code,effective_from DESC,id DESC
    ) a WHERE NOT a.stopped AND (a.effective_to IS NULL OR a.effective_to >= (now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date)
    UNION ALL
    SELECT 'INPUT', i.id::text, i.reference, i.component_code
    FROM employee_payroll_period_inputs i JOIN salary_components c ON (c.company_id,c.code)=(i.company_id,i.component_code)
    JOIN payroll_periods p ON (p.company_id,p.id)=(i.company_id,i.period_id)
    WHERE i.company_id=$1 AND i.employee_id=$2 AND i.status IN ('DRAFT','APPROVED') AND c.category='DEDUCTION'
      AND p.status IN ('SCHEDULED','OPEN','PROCESSING')
    UNION ALL
    SELECT 'STAFF_FINANCE', a.id::text, a.account_no, CASE WHEN a.product_type='STAFF_LOAN' THEN 'STAFF_LOAN' ELSE 'ADVANCE' END
    FROM employee_finance_accounts a WHERE a.company_id=$1 AND a.employee_id=$2
      AND a.status IN ('ACTIVE','IN_ARREARS','RESTRUCTURED')
  `,
    [companyId, employeeId],
  );
  const enrollments = await manager
    .getRepository(EmployeePayrollEnrollment)
    .findBy({
      companyId,
      employeeId,
      status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
    });
  for (const enrollment of enrollments) {
    const staged = await manager
      .getRepository(PayrollEnrollmentInputs)
      .findOneBy({ enrollmentId: enrollment.id });
    for (const item of staged?.payload.deductions ?? []) {
      rows.push({
        source_type: 'ENROLLMENT',
        source_key: `${enrollment.id}:${item.componentCode}`,
        reference: item.authorizationReference,
        component_code: item.componentCode,
      });
    }
  }
  return rows;
}

export async function deductionObligationLinks(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
) {
  const rows = await manager.query<
    (DeductionObligationSourceDto & { obligation_reference: string })[]
  >(
    `
    SELECT source_type,source_key,obligation_reference FROM payroll_deduction_obligation_links WHERE company_id=$1 AND employee_id=$2
  `,
    [companyId, employeeId],
  );
  return new Map(
    rows.map((row) => [obligationSourceKey(row), row.obligation_reference]),
  );
}

export async function deductionObligationOwners(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
) {
  const rows = await manager.query<
    (DeductionObligationSourceDto & { obligation_reference: string })[]
  >(
    `
    SELECT source_type,source_key,obligation_reference FROM payroll_deduction_obligation_owners WHERE company_id=$1 AND employee_id=$2
  `,
    [companyId, employeeId],
  );
  return new Map(
    rows.map((row) => [row.obligation_reference, obligationSourceKey(row)]),
  );
}

export function overlappingDeductionObligations(
  sources: DeductionSource[],
  links: Map<string, string>,
  collectingSources = new Map<string, string>(),
) {
  const owners = new Map<string, DeductionSource>();
  const clashes = new Map<string, Set<string>>();
  for (const source of sources) {
    const key = obligationSourceKey(source);
    const reference = links.get(key) ?? obligationReference(source.reference);
    if (!reference) continue;
    const collectingSource = collectingSources.get(reference);
    if (collectingSource && collectingSource !== key) {
      const codes = clashes.get(reference) ?? new Set<string>();
      codes.add(source.component_code);
      clashes.set(reference, codes);
    }
    const owner = owners.get(reference);
    if (!owner) owners.set(reference, source);
    else if (obligationSourceKey(owner) !== key) {
      const codes = clashes.get(reference) ?? new Set([owner.component_code]);
      codes.add(source.component_code);
      clashes.set(reference, codes);
    }
  }
  return [...clashes].map(
    ([reference, codes]) => `${reference} (${[...codes].join(', ')})`,
  );
}
