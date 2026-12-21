import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { EmployeeIdentification } from '../employees/entities/employee-identification.entity';
import { IdentificationTypeEnum } from '../employees/enums/identification-type.enum';
import {
  classifyNationality,
  NationalityClassification,
} from '../shared/employment-classification';
import {
  EmploymentContract,
  EmploymentContractType,
} from './entities/employment-contract.entity';
import { FixedTermReason } from './fixed-term-reason';

type ContractTerms = Pick<
  EmploymentContract,
  'contractType' | 'startDate' | 'endDate' | 'particulars'
>;

const BASIS_END_REASONS = new Set<FixedTermReason>([
  FixedTermReason.SPECIFIC_PROJECT,
  FixedTermReason.SEASONAL_WORK,
  FixedTermReason.PUBLIC_WORKS_PROGRAMME,
  FixedTermReason.EXTERNAL_FUNDING,
]);

function isoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

/** Inclusive end date, with a short last month clamped to its last day. */
function endOfTerm(start: string, months: number): string {
  const date = new Date(`${start}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months + 1);
  date.setUTCDate(0);
  if (day <= date.getUTCDate()) date.setUTCDate(day - 1);
  return date.toISOString().slice(0, 10);
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function contractClassificationErrors(
  contract: ContractTerms,
  requireComplete: boolean,
): Record<string, string> {
  const { contractType, startDate, endDate, particulars = {} } = contract;
  const errors: Record<string, string> = {};
  if (!isoDate(startDate))
    errors.start_date = 'Enter a valid contract start date.';
  if (endDate !== null && !isoDate(endDate))
    errors.end_date = 'Enter a valid contract end date.';
  else if (endDate && endDate < startDate)
    errors.end_date =
      'The contract end date must be on or after the start date.';

  if (contractType === EmploymentContractType.PERMANENT && endDate)
    errors.end_date = 'Permanent contracts have no predetermined end date.';
  if (
    contractType === EmploymentContractType.SPECIFIC_TASK &&
    requireComplete
  ) {
    if (!hasText(particulars.task_description))
      errors.task_description = 'Describe the task covered by the contract.';
    if (!hasText(particulars.task_completion_conditions))
      errors.task_completion_conditions =
        'Describe how completion of the task will be determined.';
  }
  const reason = particulars.fixed_term_reason as FixedTermReason | undefined;
  if (contractType !== EmploymentContractType.FIXED_TERM) {
    if (
      reason ||
      particulars.fixed_term_details ||
      particulars.fixed_term_basis_end_date
    )
      errors.fixed_term_reason =
        'Fixed-term grounds apply only to a fixed-term contract.';
    return errors;
  }
  if (!endDate) errors.end_date = 'Fixed-term contracts require an end date.';
  if (!reason || !Object.values(FixedTermReason).includes(reason)) {
    if (reason || requireComplete)
      errors.fixed_term_reason = 'Select a permitted fixed-term reason.';
    return errors;
  }
  if (requireComplete && !hasText(particulars.fixed_term_details))
    errors.fixed_term_details =
      'Record the facts and supporting reference for this ground.';
  const months =
    reason === FixedTermReason.TEMPORARY_WORKLOAD
      ? 12
      : reason === FixedTermReason.GRADUATE_TRAINING
        ? 24
        : null;
  const basisEnd = particulars.fixed_term_basis_end_date;
  if (BASIS_END_REASONS.has(reason) && requireComplete && !basisEnd)
    errors.fixed_term_basis_end_date =
      'Enter the last day of the project, season, programme or funding.';
  if (basisEnd && (!isoDate(basisEnd) || basisEnd < startDate))
    errors.fixed_term_basis_end_date =
      'Enter a valid basis end date on or after the contract starts.';
  if (!errors.end_date && endDate) {
    const basisStart = particulars.fixed_term_basis_start_date;
    const durationStart =
      isoDate(basisStart) && basisStart < startDate ? basisStart : startDate;
    if (
      months &&
      isoDate(durationStart) &&
      endDate > endOfTerm(durationStart, months)
    )
      errors.end_date = `This fixed-term reason is limited to ${months} months.`;
    if (isoDate(basisEnd) && endDate > basisEnd)
      errors.end_date =
        'The contract cannot run beyond the recorded basis end date.';
  }
  return errors;
}

export function assertContractDates(contract: ContractTerms): void {
  assertContractClassification(contractClassificationErrors(contract, false));
}

export function assertContractClassification(
  errors: Record<string, string>,
): void {
  if (Object.keys(errors).length)
    throw new BadRequestException({
      message: 'Review the employment contract terms',
      field_errors: errors,
    });
}

export async function contractWorkAuthorizationErrors(
  manager: EntityManager,
  contract: ContractTerms & Pick<EmploymentContract, 'employeeId'>,
  nationality: string | null | undefined,
): Promise<Record<string, string>> {
  const classification = classifyNationality(nationality);
  const requiresWorkPermit =
    contract.particulars?.fixed_term_reason ===
    FixedTermReason.NON_CITIZEN_EMPLOYMENT;
  if (
    requiresWorkPermit &&
    classification !== NationalityClassification.EXPATRIATE
  )
    return {
      fixed_term_reason:
        'Record the employee’s non-Tanzanian citizenship before using this ground.',
    };
  if (classification !== NationalityClassification.EXPATRIATE) return {};

  const documents = await manager.getRepository(EmployeeIdentification).findBy({
    employee_id: contract.employeeId,
    is_verified: true,
  });
  const valid = documents.filter(
    (document) =>
      document.issue_date &&
      document.issue_date <= contract.startDate &&
      (!document.expiry_date ||
        document.expiry_date >= (contract.endDate ?? contract.startDate)),
  );
  if (
    valid.some(
      (document) =>
        (document.identification_type === IdentificationTypeEnum.WORK_PERMIT &&
          document.expiry_date) ||
        (!requiresWorkPermit &&
          document.identification_type ===
            IdentificationTypeEnum.WORK_PERMIT_EXEMPTION),
    )
  )
    return {};
  return {
    work_permit: requiresWorkPermit
      ? 'Verify a dated work permit covering the contract period on the employee profile.'
      : 'Verify a work permit or exemption covering the applicable contract dates on the employee profile.',
  };
}
