type EmployeeName = {
  first_name?: string | null;
  middle_name?: string | null;
  last_name?: string | null;
  preferred_name?: string | null;
};

export function formatEmployeeLegalName(employee: EmployeeName): string {
  return [employee.first_name, employee.middle_name, employee.last_name]
    .map((name) => name?.trim())
    .filter(Boolean)
    .join(' ');
}

export function getEmployeePreferredFirstName(employee: EmployeeName): string {
  const preferred = employee.preferred_name?.trim();
  return preferred && preferred !== formatEmployeeLegalName(employee)
    ? preferred
    : (employee.first_name?.trim() ?? '');
}

export function formatEmployeeDisplayName(
  employee: EmployeeName,
  includeMiddleName = true,
): string {
  const preferred = employee.preferred_name?.trim();
  if (preferred && preferred === formatEmployeeLegalName(employee)) {
    return preferred;
  }
  return [
    preferred || employee.first_name?.trim(),
    includeMiddleName ? employee.middle_name?.trim() : null,
    employee.last_name?.trim(),
  ]
    .filter(Boolean)
    .join(' ');
}
