import { EmploymentContractStatus as Status } from '../../contracts/entities/employment-contract.entity';
import {
  contractCheck,
  payrollContractWarning,
  payrollContractWindow,
  refreshStoredContractCheck,
} from './payroll-contract-warning';

describe('payroll employment contract checks', () => {
  const january = { startDate: '2027-01-01', endDate: '2027-01-31' };
  const signed = {
    id: 1,
    employeeId: 42,
    status: Status.SIGNED,
    ...january,
    amendmentReason: null as string | null,
  };
  const warning = (contracts: Parameters<typeof payrollContractWarning>[0]) =>
    payrollContractWarning(contracts, january, 'TZ/42');

  it('distinguishes missing, expired, and partial coverage', () => {
    expect(contractCheck(warning([]))).toMatchObject({
      severity: 'WARNING',
      passed: false,
      contractWarning: {
        status: 'MISSING',
        fixHref: '/dashboard/employees/profile/TZ%2F42?missing=contracts',
      },
    });
    expect(
      warning([{ ...signed, startDate: '2026-12-01', endDate: '2026-12-31' }])
        ?.status,
    ).toBe('EXPIRED');
    expect(warning([{ ...signed, endDate: '2027-01-30' }])?.status).toBe(
      'COVERAGE',
    );
    expect(
      warning([{ ...signed, startDate: '2027-02-01', endDate: null }])?.status,
    ).toBe('COVERAGE');
  });

  it.each([
    { status: Status.PENDING_VERIFICATION, amendmentReason: null },
    { status: Status.PENDING_EMPLOYEE_SIGNATURE, amendmentReason: null },
    { status: Status.DRAFT, amendmentReason: 'Renewal: fixed term extension' },
  ])(
    'keeps $status pending until a signed contract covers the window',
    (pending) => {
      expect(warning([{ ...signed, ...pending }])?.status).toBe('PENDING');
      expect(
        warning([
          { ...signed, ...pending },
          { ...signed, id: 2 },
        ]),
      ).toBeNull();
    },
  );

  it('limits coverage to the dates for which the enrollment applies', () => {
    const window = payrollContractWindow(
      { effectiveFrom: '2027-01-04', effectiveTo: '2027-01-25' },
      '2027-01-20',
      january,
    );
    expect(window).toEqual({ startDate: '2027-01-04', endDate: '2027-01-25' });
    expect(
      payrollContractWarning([{ ...signed, ...window }], window, '42'),
    ).toBeNull();
  });

  it('updates old contract errors while preserving other failures in the stored report', () => {
    const summary = {
      ready: false,
      checkedAt: '2027-01-01T00:00:00Z',
      errorCount: 2,
      warningCount: 0,
      checks: [
        {
          code: 'BANK_VERIFIED',
          severity: 'ERROR' as const,
          passed: false,
          message: 'Bank verification required',
        },
        {
          code: 'EMPLOYMENT_CONTRACT',
          severity: 'ERROR' as const,
          passed: false,
          message: 'Contract required',
        },
      ],
    };
    expect(refreshStoredContractCheck(summary, warning([]))).toMatchObject({
      ready: false,
      errorCount: 1,
      warningCount: 1,
    });
    expect(refreshStoredContractCheck(summary, null)).toMatchObject({
      ready: false,
      errorCount: 1,
      warningCount: 0,
    });
  });
});
