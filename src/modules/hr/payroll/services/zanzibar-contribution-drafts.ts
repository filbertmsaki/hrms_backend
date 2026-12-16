import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  PayrollAccountingMapping,
  PayrollGlAccount,
} from '../entities/payroll-accounting.entities';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
} from '../entities/statutory.entities';
import {
  GlAccountTypeEnum,
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';
import { payrollBusinessDate } from './payroll-setup.helpers';

const drafts = [
  {
    code: 'ZSSF',
    name: 'Zanzibar Social Security Fund',
    type: StatutorySchemeTypeEnum.PENSION,
    base: StatutoryCalculationBaseEnum.BASIC,
    applies: StatutoryApplicabilityEnum.ENROLLED_MEMBERS,
    employee: '7',
    employer: '14',
    expense: 'PENSION_EXPENSE',
    membership: true,
    reference:
      'ZSSF Act No. 2 of 2005 as amended; ZSSF financial statements, Funding Policy (p. 40); https://www.zssf.or.tz/publication-media?download=1&id=35#page=46',
  },
  {
    code: 'ZHSF',
    name: 'Zanzibar Health Services Fund',
    type: StatutorySchemeTypeEnum.HEALTH_INSURANCE,
    base: StatutoryCalculationBaseEnum.CONSOLIDATED_SALARY,
    applies: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
    employee: '3.5',
    employer: '3.5',
    expense: 'HEALTH_EXPENSE',
    membership: true,
    reference:
      'Zanzibar Health Services Fund Act No. 1 of 2023, section 22 and Second Schedule; https://p4h.world/app/uploads/2023/06/ZHSF-ACT.x80726.pdf',
  },
  {
    code: 'SDL_ZNZ',
    name: 'Zanzibar Skills Development Levy',
    type: StatutorySchemeTypeEnum.EMPLOYER_LEVY,
    base: StatutoryCalculationBaseEnum.SDL_BASE,
    applies: StatutoryApplicabilityEnum.EMPLOYER,
    employee: null,
    employer: '3',
    expense: 'SDL_EXPENSE',
    membership: false,
    reference:
      'Zanzibar Finance Act 2026, amendment to Vocational Training Act s.27(3); https://www.zanrevenue.org/uploads/FINANCE_ACT_AND_ORDERS_2026.2027.pdf',
  },
] as const;

export async function createZanzibarContributionDrafts(
  manager: EntityManager,
  companyId: number,
  memberId: number,
) {
  const schemes = manager.getRepository(StatutoryScheme);
  const versions = manager.getRepository(StatutorySchemeVersion);
  const components = manager.getRepository(SalaryComponent);
  const accounts = manager.getRepository(PayrollGlAccount);
  const mappings = manager.getRepository(PayrollAccountingMapping);
  const ensureAccount = async (
    code: string,
    name: string,
    accountType: GlAccountTypeEnum,
  ) => {
    const existing = await accounts.findOneBy({ companyId, code });
    if (existing && existing.accountType !== accountType)
      throw new ConflictException(
        `Review the existing ${code} ledger account before adding Zanzibar drafts.`,
      );
    return (
      existing ??
      accounts.save(accounts.create({ companyId, code, name, accountType }))
    );
  };
  const created: string[] = [];
  for (const draft of drafts) {
    const existing = await schemes.findOneBy({ companyId, code: draft.code });
    if (existing) {
      if (
        existing.jurisdictionCode !== 'TZ_ZANZIBAR' ||
        existing.schemeType !== draft.type
      )
        throw new ConflictException(
          `Review the existing ${draft.code} scheme before adding Zanzibar drafts.`,
        );
      continue;
    }
    const employeeCode = draft.membership ? `${draft.code}_EE` : null;
    const employerCode = `${draft.code}_ER`;
    const scheme = await schemes.save(
      schemes.create({
        companyId,
        code: draft.code,
        name: draft.name,
        schemeType: draft.type,
        jurisdictionCode: 'TZ_ZANZIBAR',
        employeeComponentCode: employeeCode,
        employerComponentCode: employerCode,
        isActive: false,
        createdByCompanyUserId: memberId,
      }),
    );
    await versions.save(
      versions.create({
        companyId,
        schemeId: scheme.id,
        versionNumber: 1,
        status: StatutoryVersionStatusEnum.DRAFT,
        effectiveFrom: payrollBusinessDate(),
        calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
        calculationBase: draft.base,
        employeeRate: draft.employee,
        employerRate: draft.employer,
        applicability: draft.applies,
        membershipNumberRequired: draft.membership,
        legalReference: draft.reference,
        generatesLiability: true,
        requiresVerification: true,
        ...(draft.code === 'ZSSF'
          ? {
              remittanceDueRule: {
                type: 'NEXT_MONTH_DAY',
                basis: 'PAYMENT_DATE',
                days: 15,
              } as const,
            }
          : {}),
        ...(draft.code === 'ZHSF'
          ? {
              remittanceDueRule: {
                type: 'NEXT_MONTH_DAY',
                basis: 'PERIOD_END',
                days: 14,
              } as const,
            }
          : {}),
        changeReason:
          'Verify the rates, contribution base, coverage and deadline for this employer.',
        createdByCompanyUserId: memberId,
      }),
    );
    const liability = await ensureAccount(
      `${draft.code}_PAYABLE`,
      `${draft.name} payable`,
      GlAccountTypeEnum.LIABILITY,
    );
    for (const code of [employeeCode, employerCode]) {
      if (!code) continue;
      const employee = code === employeeCode;
      const category = employee
        ? SalaryComponentCategoryEnum.DEDUCTION
        : SalaryComponentCategoryEnum.EMPLOYER_CONTRIBUTION;
      const old = await components.findOneBy({ companyId, code });
      if (
        old &&
        (old.statutorySchemeCode !== draft.code ||
          old.category !== category ||
          old.calculationMethod !== SalaryComponentCalculationEnum.STATUTORY)
      )
        throw new ConflictException(
          `Review the existing ${code} component before adding Zanzibar drafts.`,
        );
      const component =
        old ??
        (await components.save(
          components.create({
            companyId,
            code,
            name: `${draft.name} (${employee ? 'employee' : 'employer'})`,
            category,
            calculationMethod: SalaryComponentCalculationEnum.STATUTORY,
            statutorySchemeCode: draft.code,
            isSystem: true,
            showOnPayslip: true,
            status: PayrollRecordStatusEnum.ACTIVE,
          }),
        ));
      if (await mappings.existsBy({ companyId, componentId: component.id }))
        continue;
      const debit = employee
        ? await ensureAccount(
            'SALARY_PAYABLE',
            'Salary payable',
            GlAccountTypeEnum.LIABILITY,
          )
        : await ensureAccount(
            draft.expense,
            `${draft.name} expense`,
            GlAccountTypeEnum.EXPENSE,
          );
      await mappings.save(
        mappings.create({
          companyId,
          componentId: component.id,
          debitAccountId: debit.id,
          creditAccountId: liability.id,
          updatedByCompanyUserId: memberId,
        }),
      );
    }
    created.push(draft.code);
  }
  return created;
}
