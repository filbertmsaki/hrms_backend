import { EmployeeStatutoryMembership } from '../entities/employee-payroll-enrollment.entities';
import {
  StatutoryApplicabilityEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  StatutoryEmployeeContext,
  StatutorySchemeInput,
  pensionFundJurisdiction,
  selectPensionScheme,
  statutorySkipReason,
} from './statutory-calculator';

export function employeeStatutoryReadiness(
  schemes: StatutorySchemeInput[],
  memberships: EmployeeStatutoryMembership[],
  context: StatutoryEmployeeContext,
) {
  const pension = selectPensionScheme(schemes, {
    ...context,
    pensionMemberships: memberships,
  });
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
  const healthMemberships = matches(health);
  const loanMemberships = memberships.filter(
    (item) =>
      item.schemeCode === 'HESLB' ||
      loans.some((scheme) => scheme.schemeCode === item.schemeCode),
  );
  const healthIssues = [
    ...healthMemberships
      .filter((item) => {
        const scheme = health.find(
          ({ schemeCode }) => schemeCode === item.schemeCode,
        );
        return (
          !scheme?.eligibilityRules?.employer_exemption_reference &&
          (!verified(item) ||
            (scheme?.membershipNumberRequired && !item.membershipNumber))
        );
      })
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
    .filter(({ schemeCode }) => {
      const fundJurisdiction = pensionFundJurisdiction(schemeCode);
      if (
        fundJurisdiction &&
        context.pensionJurisdiction &&
        fundJurisdiction !== context.pensionJurisdiction
      )
        return false;
      return !schemes.some((scheme) => scheme.schemeCode === schemeCode);
    })
    .map((item) => item.schemeCode);
  return {
    pensionProblem: pension.problem,
    missingPensionCodes: pension.missingCodes ?? [],
    healthIssues,
    studentLoanIssues,
    unavailableSchemes,
    pensionReady: !pension.problem,
    healthReady: !healthIssues.length,
    studentLoanReady: !studentLoanIssues.length,
    schemesReady: !unavailableSchemes.length,
  };
}
