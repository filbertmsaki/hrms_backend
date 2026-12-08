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
  const conflictingPension =
    pensionMemberships.filter(
      (item) => !item.verifiedAt || !item.exceptionReference,
    ).length > 1;
  return {
    conflictingPension,
    pensionReady:
      !conflictingPension &&
      requiredPensions.every((scheme) =>
        pensionMemberships.some(
          (item) =>
            item.schemeCode === scheme.schemeCode &&
            item.membershipNumber &&
            verified(item),
        ),
      ),
    healthReady:
      healthMemberships.every(
        (item) =>
          verified(item) &&
          (!health.find((scheme) => scheme.schemeCode === item.schemeCode)
            ?.membershipNumberRequired ||
            !!item.membershipNumber),
      ) &&
      health.every(
        (scheme) =>
          !scheme.membershipNumberRequired ||
          !!statutorySkipReason(scheme, context) ||
          healthMemberships.some(
            (item) => item.schemeCode === scheme.schemeCode,
          ),
      ),
    studentLoanReady: loanMemberships.every(
      (item) => item.membershipNumber && verified(item),
    ),
    schemesReady: memberships.every((item) =>
      schemes.some((scheme) => scheme.schemeCode === item.schemeCode),
    ),
  };
}
