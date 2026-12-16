import { type EntityManager, type FindOperator, In } from 'typeorm';
import { Branch } from '../../branches/entities/branch.entity';
import { EmployeeBranchAssignment } from '../../employees/entities/employee-branch-assignment.entity';
import { EmployeeStatutoryMembership } from '../entities/employee-payroll-enrollment.entities';
import { StatutoryScheme } from '../entities/statutory.entities';
import {
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';
import { employeeBranchPayrollJurisdiction } from './payroll-paye-jurisdiction';
import { employeeStatutoryReadiness } from './employee-statutory-readiness';
import { calculateStatutoryObligations } from './statutory-calculator';
import { loadEffectiveStatutorySchemes } from './statutory-configuration.service';

const employee = { id: 40, company_id: 3, primary_branch_id: 12 };
const companyJurisdiction = 'TZ_MAINLAND';
const history = [
  { branch_id: 12, effective_from: '2027-02-01', effective_to: null },
  { branch_id: 11, effective_from: '2027-01-01', effective_to: '2027-01-31' },
];

function membership(schemeCode: string, verified = true) {
  return Object.assign(new EmployeeStatutoryMembership(), {
    schemeCode,
    membershipNumber: `${schemeCode}-TEST`,
    verifiedAt: verified ? new Date('2027-01-01') : null,
    verificationReference: verified ? 'DOCUMENT-1' : null,
  });
}

function schemes() {
  const paye = (
    code: string,
    jurisdictionCode: string,
    id: number,
    rate: string,
  ) => ({
    code,
    jurisdictionCode,
    schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
    employeeComponentCode: 'PAYE',
    versions: [
      {
        id,
        versionNumber: 1,
        status: StatutoryVersionStatusEnum.APPROVED,
        effectiveFrom: '2027-01-01',
        effectiveTo: null,
        applicability: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
        calculationBase: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
        calculationMethod: StatutoryCalculationMethodEnum.PROGRESSIVE,
        baseCeiling: null,
        taxBands: [
          {
            sequence: 1,
            lowerBound: '0',
            upperBound: null,
            fixedAmount: '0',
            rate,
          },
        ],
      },
    ],
  });
  const pension = (code: string, jurisdictionCode: string, id: number) => {
    const scheme = paye(code, jurisdictionCode, id, '0');
    return {
      ...scheme,
      schemeType: StatutorySchemeTypeEnum.PENSION,
      membershipNumberRequired: true,
      employeeComponentCode: `${code}_EE`,
      employerComponentCode: `${code}_ER`,
      versions: scheme.versions.map((version) => ({
        ...version,
        applicability: StatutoryApplicabilityEnum.ENROLLED_MEMBERS,
        calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
        calculationBase: StatutoryCalculationBaseEnum.PENSIONABLE,
        employeeRate: code === 'PSSSF' ? '5' : '10',
        employerRate: code === 'PSSSF' ? '15' : '10',
        taxBands: [],
      })),
    };
  };
  return [
    paye('MAIN_PAYE', companyJurisdiction, 81, '10'),
    paye('ZNZ_PAYE', 'TZ_ZANZIBAR', 82, '20'),
    pension('NSSF', companyJurisdiction, 83),
    pension('ZSSF', 'TZ_ZANZIBAR', 84),
    pension('PSSSF', companyJurisdiction, 85),
  ];
}

function setup() {
  const assignmentRepo = { find: jest.fn().mockResolvedValue(history) };
  const branchRepo = {
    findOne: jest.fn(
      ({
        where,
      }: {
        where: { id: number };
      }): Promise<
        Pick<Branch, 'id' | 'name' | 'statutory_jurisdiction_code'>
      > =>
        Promise.resolve({
          id: where.id,
          name: 'Example branch',
          statutory_jurisdiction_code:
            where.id === 12 ? 'TZ-ZANZIBAR' : 'TZ-MAINLAND',
        }),
    ),
  };
  const catalogue = schemes();
  const schemeRepo = {
    find: jest.fn(
      ({
        where,
      }: {
        where: { jurisdictionCode: string | FindOperator<string[]> };
      }) => {
        const jurisdiction = where.jurisdictionCode;
        const codes =
          typeof jurisdiction === 'string'
            ? [jurisdiction]
            : jurisdiction.value;
        return Promise.resolve(
          catalogue.filter(({ jurisdictionCode }) =>
            codes.includes(jurisdictionCode),
          ),
        );
      },
    ),
  };
  const repos = new Map<unknown, unknown>([
    [EmployeeBranchAssignment, assignmentRepo],
    [Branch, branchRepo],
    [StatutoryScheme, schemeRepo],
  ]);
  const manager = {
    getRepository: (entity: unknown) => repos.get(entity),
  } as unknown as EntityManager;
  async function calculate(
    date: string,
    memberships = [membership('NSSF'), membership('ZSSF')],
  ) {
    const branch = await employeeBranchPayrollJurisdiction(
      manager,
      employee,
      date,
    );
    const inputs = await loadEffectiveStatutorySchemes(
      manager,
      employee.company_id,
      date,
      companyJurisdiction,
      branch.jurisdiction,
    );
    const context = {
      memberships: memberships.map(({ schemeCode }) => schemeCode),
      pensionMemberships: memberships,
      pensionJurisdiction: branch.jurisdiction ?? companyJurisdiction,
      loanBeneficiary: false,
      requirePayeCoverage: true,
      taxResidencyCode: 'RESIDENT',
      employmentTaxCategory: 'PRIMARY_EMPLOYMENT',
      payeJurisdiction: branch.jurisdiction,
    };
    const result = calculateStatutoryObligations(
      inputs,
      {
        gross: '1000',
        basic: '1000',
        payeEarnings: '1000',
        pensionable: '1000',
        sdlBase: '1000',
        wcfBase: '1000',
      },
      context,
    );
    return {
      ...result,
      readiness: employeeStatutoryReadiness(inputs, memberships, context),
    };
  }
  return {
    manager,
    branchRepo,
    assignmentRepo,
    schemeRepo,
    catalogue,
    calculate,
  };
}

describe('Branch PAYE and pension jurisdiction', () => {
  it('uses the historical Mainland branch for earlier wages after the employee moves to Zanzibar', async () => {
    const { branchRepo, calculate } = setup();
    const earlier = await calculate('2027-01-31');
    expect(earlier.problems).toEqual([]);
    expect(earlier.lines.map(({ scheme_code }) => scheme_code)).toEqual([
      'NSSF',
      'MAIN_PAYE',
    ]);
    expect(earlier.lines[1]).toMatchObject({
      version_id: 81,
      employee_amount: '100.00',
    });
    expect(branchRepo.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { company_id: 3, id: 11 } }),
    );
  });

  it('selects Zanzibar PAYE and ZSSF, even with an effective Mainland enrollment', async () => {
    const { calculate, schemeRepo } = setup();
    const result = await calculate('2027-02-15');
    expect(result.problems).toEqual([]);
    expect(result.lines.map(({ scheme_code }) => scheme_code)).toEqual([
      'ZSSF',
      'ZNZ_PAYE',
    ]);
    expect(result.lines[0]).toMatchObject({
      version_id: 84,
      employee_component_code: 'ZSSF_EE',
      employer_component_code: 'ZSSF_ER',
      employee_amount: '100.00',
      employer_amount: '100.00',
    });
    expect(result.readiness).toMatchObject({
      pensionReady: true,
      schemesReady: true,
    });
    expect(result.lines[1]).toMatchObject({
      version_id: 82,
      employee_amount: '200.00',
    });
    expect(schemeRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          companyId: 3,
          jurisdictionCode: In(['TZ_MAINLAND', 'TZ_ZANZIBAR']),
          isActive: true,
        },
      }),
    );
  });

  it('uses the company PAYE only when the branch has no configured jurisdiction', async () => {
    const { branchRepo, calculate } = setup();
    branchRepo.findOne.mockResolvedValueOnce({
      id: 12,
      name: 'Branch',
      statutory_jurisdiction_code: null,
    });
    const result = await calculate('2027-02-15');
    expect(result.lines[1]).toMatchObject({
      scheme_code: 'MAIN_PAYE',
      version_id: 81,
    });
  });

  it('blocks missing branch coverage even when an approved company PAYE rule exists', async () => {
    const { catalogue, calculate } = setup();
    catalogue[1].versions[0].status = StatutoryVersionStatusEnum.DRAFT;
    const result = await calculate('2027-02-15');
    expect(result.lines.map(({ scheme_code }) => scheme_code)).toEqual([
      'ZSSF',
    ]);
    expect(result.problems).toEqual([
      expect.stringContaining('in TZ_ZANZIBAR'),
    ]);
  });

  it('uses the effective PSSSF enrollment to choose between approved Mainland funds', async () => {
    const { calculate } = setup();
    const result = await calculate('2027-01-31', [membership('PSSSF')]);
    expect(result.problems).toEqual([]);
    expect(result.readiness.pensionReady).toBe(true);
    expect(result.lines).toEqual([
      expect.objectContaining({
        scheme_code: 'PSSSF',
        employee_amount: '50.00',
        employer_amount: '150.00',
      }),
      expect.objectContaining({ scheme_code: 'MAIN_PAYE' }),
    ]);
  });

  it('blocks both pension shares when two local enrollments qualify, including one with an exception reference', async () => {
    const { calculate } = setup();
    const result = await calculate('2027-01-31', [
      membership('NSSF'),
      Object.assign(membership('PSSSF'), { exceptionReference: 'EXCEPTION-1' }),
    ]);
    expect(result.readiness.pensionReady).toBe(false);
    expect(result.problems).toEqual([
      expect.stringContaining('Multiple approved pension rules apply'),
    ]);
    expect(result.lines.map(({ scheme_code }) => scheme_code)).toEqual([
      'MAIN_PAYE',
    ]);
  });

  it('blocks multiple effective approved versions of the same fund', async () => {
    const { catalogue, calculate } = setup();
    const nssf = catalogue.find(({ code }) => code === 'NSSF')!;
    nssf.versions.push({ ...nssf.versions[0], id: 87, versionNumber: 2 });
    const result = await calculate('2027-01-31', [membership('NSSF')]);
    expect(result.problems).toEqual([
      expect.stringContaining('NSSF v1, NSSF v2'),
    ]);
    expect(result.lines.map(({ scheme_code }) => scheme_code)).toEqual([
      'MAIN_PAYE',
    ]);
  });

  it('does not fall back to a Mainland pension if the employee only has a Mainland enrollment', async () => {
    const { calculate } = setup();
    const result = await calculate('2027-02-15', [membership('NSSF')]);
    expect(result.problems).toEqual([
      expect.stringContaining('membership in TZ_ZANZIBAR for ZSSF'),
    ]);
    expect(result.lines.map(({ scheme_code }) => scheme_code)).toEqual([
      'ZNZ_PAYE',
    ]);
  });

  it('blocks pension until the matching enrollment and approved rule are verified', async () => {
    const { catalogue, calculate } = setup();
    const unverified = await calculate('2027-02-15', [
      membership('ZSSF', false),
    ]);
    expect(unverified.problems).toEqual([
      expect.stringContaining('Verify the effective ZSSF membership'),
    ]);
    const zssf = catalogue.find(({ code }) => code === 'ZSSF')!;
    zssf.versions[0].status = StatutoryVersionStatusEnum.DRAFT;
    const draft = await calculate('2027-02-15');
    expect(draft.problems).toEqual([
      expect.stringContaining('No approved pension rule applies'),
    ]);
    expect(draft.lines.map(({ scheme_code }) => scheme_code)).toEqual([
      'ZNZ_PAYE',
    ]);
  });

  it('does not project the current branch backwards across a period without a branch assignment', async () => {
    const { manager, branchRepo, assignmentRepo } = setup();
    await expect(
      employeeBranchPayrollJurisdiction(manager, employee, '2026-12-15'),
    ).resolves.toEqual({});
    expect(branchRepo.findOne).not.toHaveBeenCalled();
    assignmentRepo.find.mockResolvedValueOnce([]);
    await expect(
      employeeBranchPayrollJurisdiction(manager, employee, '2027-02-15'),
    ).resolves.toEqual({ jurisdiction: 'TZ_ZANZIBAR' });
  });

  it('returns a configuration problem for an explicitly unsupported branch jurisdiction', async () => {
    const { manager, branchRepo } = setup();
    branchRepo.findOne.mockResolvedValueOnce({
      id: 12,
      name: 'Branch',
      statutory_jurisdiction_code: 'OTHER',
    });
    await expect(
      employeeBranchPayrollJurisdiction(manager, employee, '2027-02-15'),
    ).resolves.toMatchObject({
      problem: expect.stringContaining('unsupported payroll jurisdiction'),
    });
  });
});
