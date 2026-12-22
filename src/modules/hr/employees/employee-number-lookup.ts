// Callers supply static SQL aliases and bind the submitted number as a parameter.
export function employeeNumberMatches(
  employee: string,
  parameter: string,
  allowAmbiguousHistory = false,
) {
  const preferCurrentNumber = allowAmbiguousHistory
    ? ''
    : `
      AND NOT EXISTS (
        SELECT 1 FROM employees current_owner WHERE current_owner.company_id=${employee}.company_id
          AND upper(btrim(current_owner.employee_no))=upper(${parameter})
      )`;
  return `(upper(btrim(${employee}.employee_no))=upper(${parameter}) OR EXISTS (
    SELECT 1 FROM employee_number_history history
    WHERE (history.company_id,history.employee_id)=(${employee}.company_id,${employee}.id)
      AND upper(btrim(history.previous_number))=upper(${parameter})
      ${preferCurrentNumber}
  ))`;
}
