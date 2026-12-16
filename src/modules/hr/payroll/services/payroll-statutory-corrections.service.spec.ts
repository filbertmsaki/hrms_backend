import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { Employee } from '../../employees/entities/employee.entity';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollRun } from '../entities/payroll-run.entity';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
} from '../entities/statutory.entities';
import {
  PayrollFrequencyEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';
import { PayrollStatutoryCorrectionsService } from './payroll-statutory-corrections.service';
import type { StatutoryLine } from './statutory-calculator';

const actor = {
  companyId: 1,
  companyMembershipId: 8,
  permissions: ['payroll:arrears-prepare', 'payroll:arrears-approve'],
} as AuthenticatedUser;
const approver = { ...actor, companyMembershipId: 9 };
const source = { employee_id: 17, original_period_id: 31 };
const details = {
  ...source,
  reference: 'PAYE-31-17',
  authority_reference: 'Reviewed fixture',
  reason: 'Check original PAYE',
};
const lockedAt = new Date('2027-01-25T09:00:00Z');
const period = {
  id: 31,
  companyId: 1,
  startDate: '2027-01-18',
  endDate: '2027-01-24',
  paymentDate: '2027-01-25',
};

function setup(payCycle?: StatutoryLine['pay_cycle']) {
  const line: StatutoryLine = {
    scheme_code: 'TZ-PAYE',
    scheme_name: 'Historical PAYE',
    scheme_type: StatutorySchemeTypeEnum.INCOME_TAX,
    version_id: 71,
    version_number: 4,
    calculation_base: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
    base_amount: '1500.00',
    employee_amount: '300.00',
    employer_amount: '0.00',
    employee_component_code: 'PAYE',
    employer_component_code: null,
    deduct_before_paye: false,
    generates_liability: true,
    pay_cycle: payCycle,
  };
  const band = {
    sequence: 1,
    lowerBound: '0',
    upperBound: null,
    fixedAmount: '0',
    rate: '10',
  };
  const version = {
    id: 71,
    versionNumber: 4,
    companyId: 1,
    schemeId: 51,
    legalReference: 'Rule in force when locked',
    status: StatutoryVersionStatusEnum.APPROVED,
    requiresVerification: false,
    approvedAt: new Date('2026-12-01'),
    calculationMethod: StatutoryCalculationMethodEnum.PROGRESSIVE,
    calculationBase: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
    taxBands: [band],
    baseCeiling: null,
    applicability: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
    payCycleRules: [
      {
        frequency: PayrollFrequencyEnum.WEEKLY,
        method: 'MONTH_TO_DATE',
        baseCeiling: null,
        bands: [],
      },
      {
        frequency: PayrollFrequencyEnum.FORTNIGHTLY,
        method: 'PER_PAY_RUN',
        baseCeiling: '300',
        bands: [{ ...band, rate: '8' }],
      },
    ],
  };
  const run = {
    id: 67,
    companyId: 1,
    periodId: 31,
    status: 'LOCKED',
    updatedAt: new Date('2027-02-04T08:00:00Z'),
    reportContext: { period },
    results: [
      {
        employeeId: 17,
        currency: 'TZS',
        report: { taxableIncome: '1500', statutory: [line] },
      },
    ],
  };
  const scheme = {
    id: 51,
    companyId: 1,
    code: 'TZ-PAYE',
    schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
    jurisdictionCode: 'TZ_ZANZIBAR',
    isActive: false,
  };
  const lookup = {
    run: jest.fn().mockResolvedValue(run),
    version: jest.fn().mockResolvedValue(version),
  };
  const repositories = new Map([
    [PayrollRun, { findOneBy: lookup.run }],
    [PayrollPeriod, { findOneBy: jest.fn().mockResolvedValue(period) }],
    [
      Employee,
      { findOneBy: jest.fn().mockResolvedValue({ company_user_id: 91 }) },
    ],
    [StatutoryScheme, { findOneBy: jest.fn().mockResolvedValue(scheme) }],
    [StatutorySchemeVersion, { findOne: lookup.version }],
    [
      PayrollAuditLog,
      { findOne: jest.fn().mockResolvedValue({ createdAt: lockedAt }) },
    ],
  ] as [unknown, unknown][]);
  const data = {
    reconciled: null as {
      id: number;
      corrected_employee: string;
      corrected_employer: string;
    } | null,
    prior: [] as Record<string, unknown>[],
    draft: null as Record<string, unknown> | null,
  };
  const query = jest.fn((sql: string, parameters: unknown[]) => {
    if (sql.includes("status = 'RECONCILED' ORDER BY id DESC"))
      return data.reconciled ? [data.reconciled] : [];
    if (sql.includes('false AS independent_settlement')) return data.prior;
    if (sql.includes('INSERT INTO payroll_statutory_corrections')) {
      data.draft = {
        id: 12,
        company_id: parameters[0],
        employee_id: parameters[1],
        source_run_id: parameters[2],
        scheme_code: parameters[3],
        prior_employee: parameters[6],
        corrected_employee: parameters[8],
        prepared_by: parameters[13],
        paye_calculation: parameters[14],
        status: 'DRAFT',
        version: 1,
      };
      return [data.draft];
    }
    if (sql.includes('FOR UPDATE')) return data.draft ? [data.draft] : [];
    if (sql.includes('UPDATE payroll_statutory_corrections'))
      return [{ ...data.draft, status: parameters[2], version: 2 }];
    return [];
  });
  const manager = {
    query,
    getRepository: (entity: unknown) => repositories.get(entity),
  };
  const db = {
    manager,
    transaction: (action: (tx: typeof manager) => Promise<unknown>) =>
      action(manager),
  };
  const access = {
    ensureActorCompanyId: (user: AuthenticatedUser) => user.companyId,
    ensureActorMembershipId: (user: AuthenticatedUser) =>
      user.companyMembershipId,
    assertCanAccessEmployee: jest.fn(),
  };
  const service = new PayrollStatutoryCorrectionsService(
    db as never,
    access as never,
    { log: jest.fn() } as never,
  );
  return { service, line, lookup, query, data, run, version };
}

describe('Historical PAYE corrections', () => {
  it('replays the original relief cap and recalculates corrected separate-rate earnings', async () => {
    const { service, line, version, lookup, run } = setup();
    lookup.version.mockResolvedValue({
      ...version,
      payeEarningTreatments: [
        {
          source: 'BONUS',
          componentCode: 'PERFORMANCE',
          method: 'SEPARATE_RATE',
          taxablePercent: '50',
          withholdingRate: '20',
          authorityReference: 'Original authority',
        },
      ],
    });
    line.paye_ordinary_before_reliefs = '1600';
    line.paye_reliefs = [
      { id: 2, relief_code: 'SAMPLE', amount: '100', approved_limit: '100' },
    ];
    line.paye_special = {
      taxable_base: '200',
      withholding: '40',
      earnings: [
        { source: 'BONUS', component_code: 'PERFORMANCE', gross: '400' },
      ],
    };
    Object.assign(run.results[0], {
      basicSalary: '1600',
      grossSalary: '2000',
      lines: [],
    });
    run.results[0].report.taxableIncome = '1700';
    const preview = await service.previewPaye(actor, {
      ...source,
      adjustments: [
        {
          kind: 'TAXABLE_EARNING',
          amount: '100',
          evidence_reference: 'Ordinary earnings evidence',
        },
        {
          kind: 'SEPARATELY_ASSESSED_EARNING',
          earning_source: 'BONUS',
          component_code: 'PERFORMANCE',
          amount: '200',
          evidence_reference: 'Bonus evidence',
        },
      ],
    });
    expect(preview.paye_calculation).toMatchObject({
      eligible_base: '1600.00',
      gross_pay_delta: '300.00',
      recalculated_paye: '220.00',
      separate_assessment: { taxable_base: '300.00', withholding: '60.00' },
    });
  });
  it('uses the exact version in locked payroll, even when that scheme is inactive now', async () => {
    const { service, lookup, query } = setup();
    const preview = await service.previewPaye(actor, source);
    expect(preview).toMatchObject({
      scheme_code: 'TZ-PAYE',
      current_paye: '300.00',
      employee_difference: '-150.00',
      paye_calculation: {
        version_id: 71,
        version_number: 4,
        assessed_base: '1500.00',
        recalculated_paye: '150.00',
      },
    });
    expect(lookup.run).toHaveBeenCalledWith({
      companyId: 1,
      periodId: 31,
      status: 'LOCKED',
    });
    expect(lookup.version).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyId: 1, schemeId: 51, id: 71 },
      }),
    );
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(
      false,
    );
  });

  it('submits an audited difference against the last reconciled PAYE and requires a separate approver', async () => {
    const { service, data, run } = setup();
    data.reconciled = {
      id: 11,
      corrected_employee: '250.00',
      corrected_employer: '0.00',
    };
    const snapshot = structuredClone(run.results);
    const preview = await service.previewPaye(actor, source);
    expect(preview.employee_difference).toBe('-100.00');
    const created = await service.submitPaye(actor, {
      ...details,
      calculation_fingerprint: preview.calculation_fingerprint,
    });
    expect(created).toMatchObject({
      status: 'DRAFT',
      prior_employee: '250.00',
      corrected_employee: '150.00',
      paye_calculation: {
        locked_paye: '300.00',
        recalculated_paye: '150.00',
        version_id: 71,
      },
    });
    const approval = {
      action: 'APPROVE' as const,
      expected_version: 1,
      reason: 'Verified',
    };
    await expect(service.decide(actor, created.id, approval)).rejects.toThrow(
      'An independent payroll approver',
    );
    await expect(
      service.decide(approver, created.id, approval),
    ).resolves.toMatchObject({ status: 'APPROVED' });
    expect(run.results).toEqual(snapshot);
  });

  it('reruns a fortnightly per-pay-run rule from the original uncapped base', async () => {
    const { service, line } = setup({
      frequency: PayrollFrequencyEnum.FORTNIGHTLY,
      method: 'PER_PAY_RUN',
      contribution_month: '2027-01',
      eligible_base: '400.00',
    });
    line.base_amount = '400.00';
    await expect(service.previewPaye(actor, source)).resolves.toMatchObject({
      paye_calculation: {
        method: 'PER_PAY_RUN',
        eligible_base: '400.00',
        assessed_base: '300.00',
        recalculated_paye: '24.00',
      },
    });
  });

  it('rebuilds the weekly month-to-date calculation from evidence available at the payroll lock', async () => {
    const { service, line, data, query } = setup({
      frequency: PayrollFrequencyEnum.WEEKLY,
      method: 'MONTH_TO_DATE',
      contribution_month: '2027-01',
      eligible_base: '500.00',
    });
    data.prior = [
      {
        id: 30,
        start_date: '2027-01-11',
        end_date: '2027-01-17',
        payment_date: '2027-01-18',
        frequency: PayrollFrequencyEnum.WEEKLY,
        independent_settlement: false,
        late_payment: false,
        reviewed: null,
        corrected: null,
        statutory: [
          {
            ...line,
            employee_amount: '45.00',
            pay_cycle: { ...line.pay_cycle, eligible_base: '600.00' },
          },
        ],
      },
    ];
    await expect(service.previewPaye(actor, source)).resolves.toMatchObject({
      paye_calculation: {
        earlier_eligible_base: '600.00',
        earlier_paye_withheld: '45.00',
        recalculated_paye: '65.00',
      },
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('review.reviewed_at <= $8::timestamptz'),
      [
        1,
        31,
        17,
        '2027-01-01',
        '2027-01-18',
        '2027-01-24',
        PayrollFrequencyEnum.WEEKLY,
        lockedAt,
      ],
    );
  });

  it('rejects a stale preview when the reconciled amount changes', async () => {
    const { service, data, query } = setup();
    const preview = await service.previewPaye(actor, source);
    data.reconciled = {
      id: 11,
      corrected_employee: '250.00',
      corrected_employer: '0.00',
    };
    await expect(
      service.submitPaye(actor, {
        ...details,
        calculation_fingerprint: preview.calculation_fingerprint,
      }),
    ).rejects.toThrow('Recalculate and review the new difference');
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(
      false,
    );
  });

  it('reports a zero difference and does not create a draft', async () => {
    const { service, line, query } = setup();
    line.employee_amount = '150.00';
    const preview = await service.previewPaye(actor, source);
    expect(preview).toMatchObject({
      has_difference: false,
      employee_difference: '0.00',
    });
    await expect(
      service.submitPaye(actor, {
        ...details,
        calculation_fingerprint: preview.calculation_fingerprint,
      }),
    ).rejects.toThrow('match the current reconciled amounts');
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(
      false,
    );
  });

  it('does not substitute a modern table when the locked PAYE version is unavailable', async () => {
    const { service, lookup } = setup();
    lookup.version.mockResolvedValueOnce(null);
    await expect(service.previewPaye(actor, source)).rejects.toThrow(
      'approved PAYE version recorded by this payroll could not be verified',
    );
  });
});
