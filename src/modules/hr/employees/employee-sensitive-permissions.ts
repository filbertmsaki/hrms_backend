export const EMPLOYEE_SENSITIVE_PERMISSIONS = {
  bankNumber: 'employee_bank_accounts:read-full',
  identificationNumber: 'employee_identifications:read-full',
  identificationCopy: 'employee_identifications:download-copy',
} as const;

const { bankNumber, identificationNumber, identificationCopy } =
  EMPLOYEE_SENSITIVE_PERMISSIONS;

export const EMPLOYEE_SENSITIVE_ROLE_GRANTS: Record<string, string[]> = {
  COMPANY_ADMIN: [bankNumber, identificationNumber, identificationCopy],
  HR_ADMIN: [bankNumber, identificationNumber, identificationCopy],
  HR_OFFICER: [identificationNumber, identificationCopy],
  PAYROLL_OFFICER: [bankNumber],
};
