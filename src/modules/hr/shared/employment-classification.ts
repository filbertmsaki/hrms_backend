export enum EmployeeCategory {
  REGULAR = 'REGULAR',
  TEMPORARY = 'TEMPORARY',
  CASUAL = 'CASUAL',
  SEASONAL = 'SEASONAL',
  INTERN = 'INTERN',
  GRADUATE_TRAINEE = 'GRADUATE_TRAINEE',
  APPRENTICE = 'APPRENTICE',
  PROJECT_BASED = 'PROJECT_BASED',
  RE_EMPLOYED_RETIREE = 'RE_EMPLOYED_RETIREE',
  EXTERNALLY_FUNDED = 'EXTERNALLY_FUNDED',
  TENDER_BASED = 'TENDER_BASED',
  PUBLIC_WORKS = 'PUBLIC_WORKS',
}

export enum WorkingArrangement {
  FULL_TIME = 'FULL_TIME',
  PART_TIME = 'PART_TIME',
}

export enum NationalityClassification {
  LOCAL = 'LOCAL',
  EXPATRIATE = 'EXPATRIATE',
}

export function legacyEmploymentClassification(legacyType?: string | null) {
  const code = legacyType?.toUpperCase();
  return {
    employee_category:
      code === 'INTERN'
        ? EmployeeCategory.INTERN
        : code === 'TEMPORARY'
          ? EmployeeCategory.TEMPORARY
          : null,
    working_arrangement:
      code === 'PART_TIME'
        ? WorkingArrangement.PART_TIME
        : code === 'FULL_TIME'
          ? WorkingArrangement.FULL_TIME
          : null,
  };
}

/** The profile's nationality is the citizenship source. Missing data stays unknown. */
export function classifyNationality(
  nationality: string | null | undefined,
): NationalityClassification | null {
  const value = nationality?.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!value || /^(unknown|other|n\/?a|stateless|unspecified|-)$/.test(value))
    return null;
  return /^(tz|tza|tanzania|tanzanian|(the )?united republic of tanzania|tanzania, (the )?united republic of)$/.test(
    value,
  )
    ? NationalityClassification.LOCAL
    : NationalityClassification.EXPATRIATE;
}

export function classifyProbation(
  confirmationStatus: string | null | undefined,
) {
  switch (confirmationStatus) {
    case 'NOT_APPLICABLE':
    case 'PROBATION_EXTENDED':
    case 'CONFIRMED':
      return confirmationStatus;
    case 'PROBATION':
    case 'CONFIRMATION_DUE':
      return 'ON_PROBATION';
    case 'NOT_CONFIRMED':
    case 'TERMINATION_RECOMMENDED':
      return 'FAILED_PROBATION';
    default:
      return null;
  }
}

/** Policy selectors written before classification was split keep their original meaning. */
export function matchesEmploymentPolicyType(
  selector: string | null | undefined,
  employee: {
    employment_type?: string | null;
    employee_category?: EmployeeCategory | null;
    working_arrangement?: WorkingArrangement | null;
  },
): boolean {
  if (!selector) return true;
  const code = selector.toUpperCase();
  if (Object.values(WorkingArrangement).includes(code as WorkingArrangement))
    return (
      (employee.working_arrangement ??
        employee.employment_type?.toUpperCase()) === code
    );
  if (Object.values(EmployeeCategory).includes(code as EmployeeCategory))
    return (
      (employee.employee_category ??
        employee.employment_type?.toUpperCase()) === code
    );
  return employee.employment_type?.toUpperCase() === code;
}
