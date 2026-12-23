import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import type { StatutoryPreviewDto } from '../dto/payroll-setup.dto';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
  StatutoryTaxBand,
  type StatutoryEligibilityRules,
} from '../entities/statutory.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { statutoryReadiness } from './payroll-setup-status.service';
import {
  PayrollFrequencyEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';
import {
  loadEffectiveStatutorySchemes,
  StatutoryConfigurationService,
} from './statutory-configuration.service';

const actor = {
  companyId: 9,
  companyMembershipId: 19,
  permissions: ['payroll:statutory-approve'],
} as AuthenticatedUser;
const validBands = [
  {
    sequence: 1,
    lowerBound: '0',
    upperBound: '100.25',
    fixedAmount: '0',
    rate: '2',
  },
  {
    sequence: 2,
    lowerBound: '100.25',
    upperBound: null,
    fixedAmount: '2.01',
    rate: '5',
  },
];
const invalidBands = [validBands[0], { ...validBands[1], fixedAmount: '2.00' }];
const mismatch =
  'Band 2 expects accumulated tax of 2.01 from band 1. Entered amount is 2.00.';

function setup({
  bands = validBands,
  frequency,
  status = StatutoryVersionStatusEnum.PENDING_APPROVAL,
  eligibilityRules = null,
}: {
  bands?: typeof validBands;
  frequency?: PayrollFrequencyEnum.WEEKLY | PayrollFrequencyEnum.FORTNIGHTLY;
  status?: StatutoryVersionStatusEnum;
  eligibilityRules?: StatutoryEligibilityRules | null;
} = {}) {
  const previous = {
    id: 20,
    versionNumber: 1,
    effectiveFrom: '2027-01-01',
    effectiveTo: null,
  };
  const pending = {
    id: 21,
    companyId: 9,
    schemeId: 8,
    versionNumber: 2,
    status,
    createdByCompanyUserId: 11,
    submittedByCompanyUserId: 11,
    calculationMethod: StatutoryCalculationMethodEnum.PROGRESSIVE,
    calculationBase: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
    applicability: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
    eligibilityRules,
    employeeRate: null,
    employerRate: null,
    effectiveFrom: '2027-02-01',
    legalReference: 'Example policy reference',
    payCycleRules: frequency
      ? [{ frequency, method: 'PER_PAY_RUN', bands: invalidBands }]
      : [],
    taxBands: bands,
  };
  const scheme = {
    id: 8,
    companyId: 9,
    jurisdictionCode: 'TZ_ZANZIBAR',
    isActive: true,
    schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
    versions: [pending],
  };
  const approvedVersions = {
    setLock: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([previous]),
  };
  const versionRepo = {
    findOne: jest
      .fn()
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(previous),
    save: jest.fn((version: unknown) => Promise.resolve(version)),
    createQueryBuilder: jest.fn().mockReturnValue(approvedVersions),
  };
  const schemeRepo = {
    findOneBy: jest.fn().mockResolvedValue(scheme),
    find: jest
      .fn()
      .mockImplementation((options: { where: { id?: unknown } }) =>
        Promise.resolve(options.where.id ? [] : [scheme]),
      ),
    update: jest.fn(),
  };
  const bandRepo = { find: jest.fn().mockResolvedValue(bands) };
  const repositories = new Map<unknown, unknown>([
    [StatutoryScheme, schemeRepo],
    [StatutorySchemeVersion, versionRepo],
    [StatutoryTaxBand, bandRepo],
    [PayrollSettings, { findOne: jest.fn().mockResolvedValue(null) }],
  ]);
  const manager = {
    query: jest.fn().mockResolvedValue([]),
    getRepository: (entity: unknown) => repositories.get(entity),
  };
  const dataSource = {
    manager,
    getRepository: manager.getRepository,
    transaction: (action: (tx: typeof manager) => Promise<unknown>) =>
      action(manager),
  };
  const audit = { log: jest.fn() };
  const service = new StatutoryConfigurationService(
    dataSource as never,
    { ensureActorCompanyId: () => actor.companyId } as never,
    audit as never,
    schemeRepo as never,
    versionRepo as never,
  );
  return { service, pending, previous, versionRepo, schemeRepo, audit };
}

describe('PAYE pay-cycle preview', () => {
  function previewSetup() {
    const { service, pending, schemeRepo } = setup();
    const version = {
      ...pending,
      baseCeiling: null,
      status: StatutoryVersionStatusEnum.APPROVED,
      taxBands: validBands,
      effectiveFrom: '2027-01-01',
      effectiveTo: '2027-01-31',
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
          baseCeiling: null,
          bands: [
            { lowerBound: '0', upperBound: null, fixedAmount: '0', rate: '9' },
          ],
        },
      ],
    };
    const february = {
      ...version,
      id: 22,
      effectiveFrom: '2027-02-01',
      effectiveTo: null,
      taxBands: [
        {
          sequence: 1,
          lowerBound: '0',
          upperBound: null,
          fixedAmount: '0',
          rate: '20',
        },
      ],
    };
    schemeRepo.find.mockResolvedValue([
      {
        code: 'PAYE',
        schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
        versions: [version, february],
      },
    ]);
    const input: StatutoryPreviewDto = {
      jurisdiction_code: 'TZ_ZANZIBAR',
      employer_headcount: 1,
      paye_earnings: '180',
      paye_pay_cycle: {
        frequency: PayrollFrequencyEnum.WEEKLY,
        scheduled_payment_date: '2027-01-29',
        pre_tax_deductions: '30',
      },
    };
    return {
      service,
      input,
      cycle: input.paye_pay_cycle!,
      schemeRepo,
      version,
      february,
    };
  }

  it('uses earlier weekly taxable income and subtracts the PAYE already withheld', async () => {
    const { service, input, cycle } = previewSetup();
    cycle.earlier_payments = [
      {
        payment_date: '2027-01-15',
        taxable_income: '80',
        paye_withheld: '1.25',
      },
      {
        payment_date: '2027-01-22',
        taxable_income: '70',
        paye_withheld: '3.25',
      },
    ];
    await expect(service.preview(actor, input)).resolves.toMatchObject({
      taxable_income: '150.00',
      pre_tax_deductions: '30.00',
      problems: [],
      paye_pay_cycle: {
        withholding_month: '2027-01',
        prior_taxable_income: '150.00',
        prior_paye_withheld: '4.50',
        method: 'MONTH_TO_DATE',
        paye_due: '7.50',
      },
    });
  });

  it('uses approved fortnightly per-run bands without deducting earlier withholding', async () => {
    const { service, input, cycle } = previewSetup();
    cycle.frequency = PayrollFrequencyEnum.FORTNIGHTLY;
    cycle.earlier_payments = [
      {
        payment_date: '2027-01-15',
        taxable_income: '200',
        paye_withheld: '18',
      },
    ];
    await expect(service.preview(actor, input)).resolves.toMatchObject({
      problems: [],
      paye_pay_cycle: {
        method: 'PER_PAY_RUN',
        prior_paye_withheld: '18.00',
        paye_due: '13.50',
      },
    });
  });

  it('uses the next month’s approved table and excludes earlier payments from the scheduled month', async () => {
    const { service, input, cycle } = previewSetup();
    cycle.scheduled_payment_date = '2027-01-29';
    cycle.actual_payment_date = '2027-02-08';
    cycle.earlier_payments = [
      { payment_date: '2027-01-22', taxable_income: '100', paye_withheld: '5' },
      {
        payment_date: '2027-02-01',
        taxable_income: '100',
        paye_withheld: '19',
      },
    ];
    await expect(service.preview(actor, input)).resolves.toMatchObject({
      as_of: '2027-02-08',
      lines: [
        { scheme_code: 'PAYE', version_id: 22, employee_amount: '31.00' },
      ],
      paye_pay_cycle: {
        scheduled_payment_date: '2027-01-29',
        payment_date: '2027-02-08',
        withholding_month: '2027-02',
        requires_payment_month_review: true,
        other_month_payments: 1,
        prior_taxable_income: '100.00',
        prior_paye_withheld: '19.00',
        paye_due: '31.00',
      },
    });
  });

  it('preserves the live reconciliation block for a month-to-date rate change', async () => {
    const { service, input, cycle, schemeRepo, version, february } =
      previewSetup();
    schemeRepo.find.mockResolvedValue([
      {
        code: 'PAYE',
        schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
        versions: [
          { ...version, effectiveTo: '2027-01-20' },
          { ...february, effectiveFrom: '2027-01-21' },
        ],
      },
    ]);
    cycle.earlier_payments = [
      { payment_date: '2027-01-15', taxable_income: '100', paye_withheld: '2' },
    ];
    await expect(service.preview(actor, input)).resolves.toMatchObject({
      problems: [
        expect.stringContaining(
          'Reconcile the previously posted statutory amounts',
        ),
      ],
      paye_pay_cycle: { paye_due: null },
    });
  });

  it('rejects earlier payments dated after the payment being tested', async () => {
    const { service, input, cycle } = previewSetup();
    cycle.earlier_payments = [
      { payment_date: '2027-01-30', taxable_income: '100', paye_withheld: '0' },
    ];
    await expect(service.preview(actor, input)).rejects.toThrow(
      'cannot be dated after',
    );
  });

  it('still calculates a monthly preview with no pay-cycle input', async () => {
    const { service } = previewSetup();
    await expect(
      service.preview(actor, {
        gross: '250',
        paye_earnings: '180',
        as_of: '2027-02-08',
        employer_headcount: 1,
      }),
    ).resolves.toMatchObject({
      taxable_income: '180.00',
      lines: [{ scheme_code: 'PAYE', employee_amount: '36.00' }],
    });
  });
});

describe('PAYE band approval', () => {
  it('blocks approval of a bonus treatment with no earning component', async () => {
    const { service, pending, schemeRepo } = setup();
    Object.assign(pending, {
      payeEarningTreatments: [
        {
          source: 'BONUS',
          componentCode: null,
          taxablePercent: '50',
          authorityReference: 'Example approval',
        },
      ],
    });
    await expect(
      service.approveVersion(actor, 21, { rates_verified: true }),
    ).rejects.toThrow('Select an earning component for each bonus treatment');
    expect(schemeRepo.update).not.toHaveBeenCalled();
  });

  it('blocks a previously submitted mismatch, and returns the same expected amount in setup', async () => {
    const { service, pending, previous, versionRepo, schemeRepo, audit } =
      setup({ bands: invalidBands });
    const [scheme] = await service.listSchemes(actor, '2027-02-01');
    expect(scheme.versions[0].paye_band_approval_errors).toEqual([mismatch]);
    await expect(
      service.approveVersion(actor, 21, { rates_verified: true }),
    ).rejects.toThrow(mismatch);
    expect(pending.status).toBe(StatutoryVersionStatusEnum.PENDING_APPROVAL);
    expect(previous.effectiveTo).toBeNull();
    expect(versionRepo.save).not.toHaveBeenCalled();
    expect(schemeRepo.update).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([
    PayrollFrequencyEnum.WEEKLY,
    PayrollFrequencyEnum.FORTNIGHTLY,
  ] as const)(
    'checks the %s per-run table before approval',
    async (frequency) => {
      const { service, versionRepo } = setup({ frequency });
      await expect(
        service.approveVersion(actor, 21, { rates_verified: true }),
      ).rejects.toThrow(`${frequency}: ${mismatch}`);
      expect(versionRepo.save).not.toHaveBeenCalled();
    },
  );

  it('approves a matching table and ends the previous version', async () => {
    const { service, previous, schemeRepo } = setup();
    await expect(
      service.approveVersion(actor, 21, { rates_verified: true }),
    ).resolves.toMatchObject({
      status: StatutoryVersionStatusEnum.APPROVED,
    });
    expect(previous.effectiveTo).toBe('2027-01-31');
    expect(schemeRepo.update).toHaveBeenCalledWith(
      { id: 8, companyId: 9 },
      { isActive: true },
    );
  });

  it('leaves a draft with a mismatch available for submission and review', async () => {
    const { service, schemeRepo } = setup({
      bands: invalidBands,
      status: StatutoryVersionStatusEnum.DRAFT,
    });
    await expect(service.submitVersion(actor, 21)).resolves.toMatchObject({
      status: StatutoryVersionStatusEnum.PENDING_APPROVAL,
    });
    expect(schemeRepo.update).not.toHaveBeenCalled();
  });
});

describe('PAYE coverage', () => {
  it('keeps payroll setup ready while a separate Zanzibar PAYE rule is a draft', () => {
    const { pending } = setup();
    const baseScheme = {
      companyId: 9,
      jurisdictionCode: 'TZ_ZANZIBAR',
      isActive: true,
    };
    const zssf = {
      ...baseScheme,
      id: 4,
      code: 'ZSSF',
      schemeType: StatutorySchemeTypeEnum.PENSION,
    };
    const resident = {
      ...baseScheme,
      id: 8,
      code: 'ZNZ_RESIDENT',
      schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
    };
    const nonResident = {
      ...resident,
      id: 9,
      code: 'ZNZ_NON_RESIDENT',
      isActive: false,
    };
    const approved = {
      ...pending,
      status: StatutoryVersionStatusEnum.APPROVED,
    };
    const zhsf = {
      ...baseScheme,
      id: 10,
      code: 'ZHSF',
      schemeType: StatutorySchemeTypeEnum.HEALTH_INSURANCE,
    };
    const sdl = {
      ...baseScheme,
      id: 11,
      code: 'SDL_ZNZ',
      schemeType: StatutorySchemeTypeEnum.EMPLOYER_LEVY,
    };
    const settings = { jurisdictionCode: 'TZ_ZANZIBAR' } as PayrollSettings;
    const missing = statutoryReadiness(
      settings,
      [zssf, resident] as StatutoryScheme[],
      [
        { ...approved, schemeId: zssf.id },
        approved,
      ] as StatutorySchemeVersion[],
      '2027-02-01',
    );
    expect(missing.issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining('ZHSF'),
        expect.stringContaining('SDL_ZNZ'),
      ]),
    );
    const result = statutoryReadiness(
      settings,
      [zssf, resident, nonResident, zhsf, sdl] as StatutoryScheme[],
      [
        { ...approved, schemeId: zssf.id },
        approved,
        {
          ...pending,
          schemeId: nonResident.id,
          status: StatutoryVersionStatusEnum.DRAFT,
        },
        { ...approved, schemeId: zhsf.id },
        { ...approved, schemeId: sdl.id },
      ] as StatutorySchemeVersion[],
      '2027-02-01',
    );
    expect(result.issues).toEqual([]);
    expect(result.warnings).toContain('ZNZ_NON_RESIDENT is inactive.');
    expect(result.readyVersions.map(({ scheme }) => scheme.code)).toEqual([
      'ZSSF',
      'ZNZ_RESIDENT',
      'ZHSF',
      'SDL_ZNZ',
    ]);
  });

  it('blocks an overlapping approved rule in the same jurisdiction before modifying either version', async () => {
    const { service, pending, previous, schemeRepo, versionRepo } = setup({
      eligibilityRules: { tax_residency_codes: ['NON_RESIDENT'] },
    });
    schemeRepo.find.mockResolvedValueOnce([
      {
        code: 'ZNZ_EXISTING',
        versions: [
          {
            ...pending,
            versionNumber: 5,
            status: StatutoryVersionStatusEnum.APPROVED,
            effectiveFrom: '2027-01-01',
            effectiveTo: '2027-02-01',
            eligibilityRules: null,
          },
        ],
      },
    ]);
    await expect(
      service.approveVersion(actor, 21, { rates_verified: true }),
    ).rejects.toThrow('PAYE coverage overlaps ZNZ_EXISTING version 5');
    expect(schemeRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 9,
          jurisdictionCode: 'TZ_ZANZIBAR',
          isActive: true,
        }),
      }),
    );
    expect(previous.effectiveTo).toBeNull();
    expect(versionRepo.save).not.toHaveBeenCalled();
  });

  it('allows a secondary-employment rule alongside a legacy primary-employment rule', async () => {
    const { service, pending, schemeRepo } = setup({
      eligibilityRules: { employment_tax_categories: ['SECONDARY_EMPLOYMENT'] },
    });
    schemeRepo.find.mockResolvedValueOnce([
      {
        code: 'ZNZ_PRIMARY',
        versions: [
          {
            ...pending,
            status: StatutoryVersionStatusEnum.APPROVED,
            eligibilityRules: null,
          },
        ],
      },
    ]);
    await expect(
      service.approveVersion(actor, 21, { rates_verified: true }),
    ).resolves.toMatchObject({ status: StatutoryVersionStatusEnum.APPROVED });
  });

  it('loads only active approved rates in the company jurisdiction on the effective date', async () => {
    const { pending } = setup();
    const schemeRepo = {
      find: jest.fn().mockResolvedValue([
        {
          code: 'ZNZ_PAYE',
          schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
          versions: [
            {
              ...pending,
              id: 18,
              status: StatutoryVersionStatusEnum.APPROVED,
              effectiveFrom: '2026-01-01',
              effectiveTo: '2027-01-31',
            },
            { ...pending, id: 19, status: StatutoryVersionStatusEnum.DRAFT },
            {
              ...pending,
              id: 20,
              status: StatutoryVersionStatusEnum.APPROVED,
              requiresVerification: true,
            },
            { ...pending, id: 21, status: StatutoryVersionStatusEnum.APPROVED },
          ],
        },
      ]),
    };
    const manager = {
      getRepository: (entity: unknown) =>
        entity === PayrollSettings
          ? {
              findOne: jest
                .fn()
                .mockResolvedValue({ jurisdictionCode: 'TZ_ZANZIBAR' }),
            }
          : schemeRepo,
    };
    await expect(
      loadEffectiveStatutorySchemes(manager as never, 9, '2027-02-01'),
    ).resolves.toEqual([
      expect.objectContaining({ schemeCode: 'ZNZ_PAYE', versionId: 21 }),
    ]);
    expect(schemeRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          companyId: 9,
          jurisdictionCode: 'TZ_ZANZIBAR',
          isActive: true,
        },
      }),
    );
  });
});
