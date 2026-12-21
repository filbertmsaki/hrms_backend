import 'reflect-metadata';
import { DataSource, EntityManager, In } from 'typeorm';
import { applyCommandEnv } from './load-command-env';
import { createAppDataSourceOptions } from './typeorm-options';
import {
  coversEmployeeDate,
  resolveEmployeePayrollAssignment,
  selectEmployeePayrollBank,
} from '../modules/hr/employees/employee-payroll-source';
import { Employee } from '../modules/hr/employees/entities/employee.entity';
import { EmployeeBankAccount } from '../modules/hr/employees/entities/employee-bank-account.entity';
import {
  EmployeeTaxCategory,
  EmployeeTaxDetails,
  EmployeeTaxResidency,
} from '../modules/hr/employees/entities/employee-tax-details.entity';
import {
  EmployeePayrollEnrollment,
  EmployeeStatutoryMembership,
} from '../modules/hr/payroll/entities/employee-payroll-enrollment.entities';
import {
  EnrollmentInputMembership,
  PayrollEnrollmentInputs,
} from '../modules/hr/payroll/entities/payroll-enrollment-inputs.entity';
import { StatutoryScheme } from '../modules/hr/payroll/entities/statutory.entities';
import { EmployeePayrollEnrollmentStatusEnum as Status } from '../modules/hr/payroll/payroll.enums';
import { lockPayrollLifecycle } from '../modules/hr/payroll/services/payroll-change-window';
import { payrollBusinessDate } from '../modules/hr/payroll/services/payroll-setup.helpers';

type Item = {
  employeeId: number;
  field: string;
  state: 'matching' | 'legacy-only' | 'conflicting' | 'missing';
  applied?: true;
  reason?: string;
};
type LegacyProfile = {
  employee_id: number;
  payroll_number: string | null;
  tax_residency_code: string;
  employment_tax_category: string;
  social_security_scheme_code: string | null;
  social_security_number: string | null;
  health_insurance_scheme_code: string | null;
  health_insurance_number: string | null;
  primary_bank_account_id: number | null;
  currency: string;
  effective_from: string;
  effective_to: string | null;
};
type LegacyTax = { taxResidencyCode?: string; employmentTaxCategory?: string };
type LegacyInputs = {
  profile?: LegacyTax;
  memberships?: EnrollmentInputMembership[];
};
const publishedStatuses = [Status.ACTIVE, Status.ENDED];
const residencies = new Set<string>(Object.values(EmployeeTaxResidency));
const employmentCategories = new Set<string>(
  Object.values(EmployeeTaxCategory),
);

function overlaps(
  from: string,
  to: string | null,
  otherFrom: string,
  otherTo: string | null,
) {
  return (!to || otherFrom <= to) && (!otherTo || from <= otherTo);
}

async function reconcile(
  manager: EntityManager,
  companyId: number,
  date: string,
  apply: boolean,
) {
  const employees = await manager
    .getRepository(Employee)
    .findBy({ company_id: companyId });
  const profiles: LegacyProfile[] = await manager.query(
    `
    SELECT employee_id, payroll_number, tax_residency_code, employment_tax_category, social_security_scheme_code, social_security_number,
           health_insurance_scheme_code, health_insurance_number, primary_bank_account_id, currency,
           effective_from::text, effective_to::text
    FROM employee_payroll_profiles WHERE company_id = $1`,
    [companyId],
  );
  const enrollments = await manager
    .getRepository(EmployeePayrollEnrollment)
    .find({
      where: {
        companyId,
        status: In([
          ...publishedStatuses,
          Status.PENDING_APPROVAL,
          Status.APPROVED,
          Status.SCHEDULED,
          Status.DRAFT,
          Status.RETURNED,
          Status.REJECTED,
        ]),
      },
      order: { effectiveFrom: 'DESC', id: 'DESC' },
    });
  const payloads = enrollments.length
    ? await manager
        .getRepository(PayrollEnrollmentInputs)
        .findBy({ enrollmentId: In(enrollments.map((row) => row.id)) })
    : [];
  const payloadByEnrollment = new Map(
    payloads.map((row) => [row.enrollmentId, row.payload as LegacyInputs]),
  );
  const schemeCodes = new Set(
    (await manager.getRepository(StatutoryScheme).findBy({ companyId })).map(
      (row) => row.code,
    ),
  );
  const taxRepository = manager.getRepository(EmployeeTaxDetails);
  const membershipRepository = manager.getRepository(
    EmployeeStatutoryMembership,
  );
  const bankRepository = manager.getRepository(EmployeeBankAccount);
  const results: Item[] = [];
  for (const employee of employees) {
    const employeeId = employee.id;
    const scope = { companyId, employeeId };
    const legacy = profiles.find((row) => row.employee_id === employeeId);
    const related = enrollments.filter((row) => row.employeeId === employeeId);
    const published = related.filter((row) =>
      publishedStatuses.includes(row.status),
    );
    const active = published.find((row) =>
      coversEmployeeDate(row.effectiveFrom, row.effectiveTo, date),
    );
    const currentLegacy = active
      ? payloadByEnrollment.get(active.id)
      : undefined;
    const [taxRows, memberships, accounts] = await Promise.all([
      taxRepository.findBy(scope),
      membershipRepository.findBy(scope),
      bankRepository.find({
        where: { employee_id: employeeId },
        select: [
          'id',
          'account_currency',
          'verification_status',
          'is_primary',
          'effective_from',
          'effective_to',
        ],
      }),
    ]);
    const report = (
      field: string,
      state: Item['state'],
      reason?: string,
      applied?: boolean,
    ) =>
      results.push({
        employeeId,
        field,
        state,
        ...(reason ? { reason } : {}),
        ...(applied ? { applied: true } : {}),
      });

    if (
      legacy?.payroll_number &&
      legacy.payroll_number !== employee.employee_no
    ) {
      if (legacy.payroll_number === employee.payroll_external_number)
        report('payroll identifier', 'matching');
      else
        report(
          'payroll identifier',
          'conflicting',
          'Confirm the current employee number or set a required external identifier on the profile.',
        );
    }

    if (legacy) {
      const from = legacy.effective_from;
      const to = legacy.effective_to;
      const overlapsTax = taxRows.filter((row) =>
        overlaps(from, to, row.effectiveFrom, row.effectiveTo),
      );
      const sameTax = overlapsTax.find(
        (row) =>
          row.taxResidencyCode === legacy.tax_residency_code &&
          row.employmentTaxCategory === legacy.employment_tax_category &&
          coversEmployeeDate(row.effectiveFrom, row.effectiveTo, date),
      );
      const approvedTaxDiffers =
        !!currentLegacy?.profile?.taxResidencyCode &&
        (currentLegacy.profile.taxResidencyCode !== legacy.tax_residency_code ||
          currentLegacy.profile.employmentTaxCategory !==
            legacy.employment_tax_category);
      const supportedTax =
        residencies.has(legacy.tax_residency_code) &&
        employmentCategories.has(legacy.employment_tax_category);
      if (
        approvedTaxDiffers ||
        !supportedTax ||
        (overlapsTax.length && !sameTax)
      ) {
        report(
          'tax details',
          'conflicting',
          'Review the existing tax details and approved payroll values.',
        );
      } else if (sameTax) {
        report('tax details', 'matching');
      } else {
        if (apply)
          await taxRepository.save(
            taxRepository.create({
              ...scope,
              taxResidencyCode: legacy.tax_residency_code,
              employmentTaxCategory: legacy.employment_tax_category,
              effectiveFrom: from,
              effectiveTo: to,
            }),
          );
        report(
          'tax details',
          'legacy-only',
          !currentLegacy?.profile?.taxResidencyCode
            ? 'Confirm any default classifications on the employee profile.'
            : undefined,
          apply,
        );
      }
    } else if (active || related.length || taxRows.length) {
      report(
        'tax details',
        taxRows.some((row) =>
          coversEmployeeDate(row.effectiveFrom, row.effectiveTo, date),
        )
          ? 'matching'
          : 'missing',
      );
    }

    for (const membership of memberships) {
      if (membership.verifiedAt && membership.verificationReference) {
        report(membership.schemeCode, 'matching');
        continue;
      }
      const evidence = published.flatMap((row) =>
        (payloadByEnrollment.get(row.id)?.memberships ?? [])
          .filter(
            (item) =>
              item.schemeCode === membership.schemeCode &&
              item.membershipNumber === membership.membershipNumber &&
              !!item.verificationReference &&
              coversEmployeeDate(
                row.effectiveFrom,
                row.effectiveTo,
                membership.effectiveFrom,
              ) &&
              coversEmployeeDate(
                item.effectiveFrom,
                item.effectiveTo,
                membership.effectiveFrom,
              ),
          )
          .map((item) => ({
            reference: item.verificationReference!,
            exception: item.exceptionReference,
            date: row.activatedAt ?? row.approvedAt,
          })),
      );
      const source = evidence[0];
      if (
        !source?.date ||
        evidence.some(
          (item) =>
            item.reference !== source.reference ||
            item.exception !== source.exception,
        )
      ) {
        report(
          membership.schemeCode,
          'conflicting',
          'Verification requires review on the employee profile.',
        );
        continue;
      }
      if (apply)
        await membershipRepository.save({
          ...membership,
          verificationReference: source.reference,
          exceptionReference: source.exception,
          verifiedAt: source.date,
        });
      report(
        membership.schemeCode,
        'legacy-only',
        'Verification evidence from a published enrollment.',
        apply,
      );
    }

    if (legacy) {
      for (const [code, number] of [
        [legacy.social_security_scheme_code, legacy.social_security_number],
        [legacy.health_insurance_scheme_code, legacy.health_insurance_number],
      ]) {
        if (!code && !number) continue;
        if (!code || !number || !schemeCodes.has(code)) {
          report(
            code ?? 'statutory membership',
            'conflicting',
            'Review the legacy scheme and membership details.',
          );
          continue;
        }
        const sameScheme = memberships.filter(
          (item) =>
            item.schemeCode === code &&
            overlaps(
              legacy.effective_from,
              legacy.effective_to,
              item.effectiveFrom,
              item.effectiveTo,
            ),
        );
        if (sameScheme.some((item) => item.membershipNumber !== number)) {
          report(
            code,
            'conflicting',
            'The membership identifiers require review.',
          );
        } else if (!sameScheme.length) {
          if (apply)
            memberships.push(
              await membershipRepository.save(
                membershipRepository.create({
                  ...scope,
                  schemeCode: code,
                  membershipNumber: number,
                  effectiveFrom: legacy.effective_from,
                  effectiveTo: legacy.effective_to,
                }),
              ),
            );
          report(
            code,
            'legacy-only',
            'Verify this membership on the employee profile.',
            apply,
          );
        }
      }
    }

    const eligibleBanks = accounts.filter(
      (row) =>
        row.verification_status !== 'ARCHIVED' &&
        coversEmployeeDate(row.effective_from, row.effective_to, date),
    );
    const bank = selectEmployeePayrollBank(eligibleBanks, legacy?.currency);
    const oldBankIds = [
      ...new Set(
        [active?.bankAccountId, legacy?.primary_bank_account_id].filter(
          (id): id is number => !!id,
        ),
      ),
    ];
    if (active?.paymentMethod === 'BANK_TRANSFER' || oldBankIds.length) {
      const candidate = eligibleBanks.find(
        (row) =>
          row.id === oldBankIds[0] &&
          row.verification_status === 'VERIFIED' &&
          (!legacy || row.account_currency === legacy.currency),
      );
      if (
        oldBankIds.length > 1 ||
        (bank && oldBankIds.length && bank.id !== oldBankIds[0])
      ) {
        report(
          'bank account',
          'conflicting',
          'Confirm the preferred verified account on the employee profile.',
        );
      } else if (bank) {
        report('bank account', 'matching');
      } else if (
        candidate &&
        active?.bankAccountId === candidate.id &&
        !eligibleBanks.some(
          (row) =>
            row.is_primary &&
            row.account_currency === candidate.account_currency,
        )
      ) {
        if (apply)
          await bankRepository.update(candidate.id, { is_primary: true });
        report(
          'bank account',
          'legacy-only',
          'Preference from the active enrollment and verified profile account.',
          apply,
        );
      } else {
        report(
          'bank account',
          'missing',
          'Select an eligible verified preference.',
        );
      }
    }

    for (const enrollment of related) {
      const draft = payloadByEnrollment.get(enrollment.id);
      if (
        !publishedStatuses.includes(enrollment.status) &&
        (draft?.profile?.taxResidencyCode || draft?.memberships?.length)
      )
        report(
          'enrollment draft',
          'conflicting',
          'Review the employee source records and rerun enrollment approval if needed.',
        );
      if (
        enrollment.costCenter &&
        !enrollment.costCenterOverride &&
        enrollment.status !== Status.ENDED
      ) {
        const assignment = await resolveEmployeePayrollAssignment(
          manager,
          employee,
          enrollment.effectiveFrom,
        );
        if (assignment.costCenter !== enrollment.costCenter)
          report(
            'cost centre',
            'conflicting',
            'Review the difference and record an approved override if required.',
          );
      }
    }
  }
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const company = args.find((arg) => /^--company-id=\d+$/.test(arg));
  if (!company) throw new Error('Usage: --company-id=<id> [--apply]');
  const companyId = Number(company.split('=')[1]);
  const apply = args.includes('--apply');
  const source = new DataSource({
    ...createAppDataSourceOptions(applyCommandEnv()),
    logging: false,
  });
  await source.initialize();
  try {
    const date = payrollBusinessDate();
    const items = await source.transaction(async (manager) => {
      if (apply) await lockPayrollLifecycle(manager, companyId);
      else await manager.query('SET TRANSACTION READ ONLY');
      return reconcile(manager, companyId, date, apply);
    });
    console.log(
      JSON.stringify(
        { companyId, date, mode: apply ? 'apply' : 'dry-run', items },
        null,
        2,
      ),
    );
  } finally {
    await source.destroy();
  }
}

void main().catch((error: unknown) => {
  const message =
    error instanceof Error && error.message.startsWith('Usage:')
      ? error.message
      : 'Reconciliation failed. Check the database, migration and field-encryption configuration.';
  console.error(message);
  process.exitCode = 1;
});
