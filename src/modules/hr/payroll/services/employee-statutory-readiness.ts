import { EmployeeStatutoryMembership } from '../entities/employee-payroll-enrollment.entities';
import {
  StatutoryApplicabilityEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  StatutoryEmployeeContext,
  StatutorySchemeInput,
  statutorySkipReason,
} from './statutory-calculator';

type MembershipIssue = 'missing' | 'number_missing' | 'unverified';

export function employeeStatutoryReadiness(
  schemes: StatutorySchemeInput[],
  memberships: EmployeeStatutoryMembership[],
  context: StatutoryEmployeeContext,
) {
  const pension = schemes.filter(
    (item) => item.schemeType === StatutorySchemeTypeEnum.PENSION,
  );
  const health = schemes.filter(
    (item) => item.schemeType === StatutorySchemeTypeEnum.HEALTH_INSURANCE,
  );
  const loans = schemes.filter(
    (item) =>
      item.schemeType === StatutorySchemeTypeEnum.STUDENT_LOAN ||
      item.applicability === StatutoryApplicabilityEnum.LOAN_BENEFICIARIES,
  );
  const matches = (schemes: StatutorySchemeInput[]) =>
    memberships.filter((membership) =>
      schemes.some((item) => item.schemeCode === membership.schemeCode),
    );
  const verified = (membership: EmployeeStatutoryMembership) =>
    Boolean(membership.verifiedAt && membership.verificationReference);
  const pensionMemberships = matches(pension);
  const healthMemberships = matches(health);
  const loanMemberships = memberships.filter(
    (item) =>
      item.schemeCode === 'HESLB' ||
      loans.some((scheme) => scheme.schemeCode === item.schemeCode),
  );
  const requiredPensions = pension.filter(
    (scheme) =>
      scheme.membershipNumberRequired &&
      !statutorySkipReason(scheme, {
        ...context,
        memberships: [...context.memberships, scheme.schemeCode],
      }),
  );
  const pensionConflicts = pensionMemberships.filter(
    (item) => !item.verifiedAt || !item.exceptionReference,
  );
  const conflictingPension = pensionConflicts.length > 1;
  const pensionIssues = requiredPensions.flatMap(
    ({ schemeCode }): { schemeCode: string; reason: MembershipIssue }[] => {
      const records = pensionMemberships.filter(
        (item) => item.schemeCode === schemeCode,
      );
      const numbered = records.filter((item) => item.membershipNumber);
      if (numbered.some(verified)) return [];
      const reason = !records.length
        ? 'missing'
        : !numbered.length
          ? 'number_missing'
          : 'unverified';
      return [{ schemeCode, reason }];
    },
  );
  const healthIssues = [
    ...healthMemberships
      .filter(
        (item) =>
          !verified(item) ||
          (health.find((scheme) => scheme.schemeCode === item.schemeCode)
            ?.membershipNumberRequired &&
            !item.membershipNumber),
      )
      .map((item) => item.schemeCode),
    ...health
      .filter(
        (scheme) =>
          scheme.membershipNumberRequired &&
          !statutorySkipReason(scheme, context) &&
          !healthMemberships.some(
            (item) => item.schemeCode === scheme.schemeCode,
          ),
      )
      .map((item) => item.schemeCode),
  ];
  const studentLoanIssues = loanMemberships
    .filter((item) => !item.membershipNumber || !verified(item))
    .map((item) => item.schemeCode);
  const unavailableSchemes = memberships
    .filter(
      (item) =>
        !schemes.some((scheme) => scheme.schemeCode === item.schemeCode),
    )
    .map((item) => item.schemeCode);
  return {
    conflictingPension,
    pensionConflictCodes: pensionConflicts.map((item) => item.schemeCode),
    pensionIssues,
    healthIssues,
    studentLoanIssues,
    unavailableSchemes,
    pensionReady: !conflictingPension && !pensionIssues.length,
    healthReady: !healthIssues.length,
    studentLoanReady: !studentLoanIssues.length,
    schemesReady: !unavailableSchemes.length,
  };
}
