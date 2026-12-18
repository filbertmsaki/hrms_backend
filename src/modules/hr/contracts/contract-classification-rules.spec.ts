import {
  contractClassificationErrors,
  contractWorkAuthorizationErrors,
} from './contract-classification-rules';
import { deriveValidity } from './contract-lifecycle';
import {
  EmploymentContractStatus,
  EmploymentContractType,
} from './entities/employment-contract.entity';
import { FixedTermReason } from './fixed-term-reason';
import { IdentificationTypeEnum } from '../employees/enums/identification-type.enum';
import type { EntityManager } from 'typeorm';

const fixedTerm = {
  contractType: EmploymentContractType.FIXED_TERM,
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  particulars: {
    fixed_term_reason: FixedTermReason.TEMPORARY_WORKLOAD,
    fixed_term_details: 'Warehouse inventory balancing, HR reference 123',
  },
};

describe('employment contract classification', () => {
  it('allows a draft to be completed over time and requires a ground at issuance', () => {
    const incomplete = { ...fixedTerm, particulars: {} };
    expect(contractClassificationErrors(incomplete, false)).toEqual({});
    expect(contractClassificationErrors(incomplete, true)).toHaveProperty(
      'fixed_term_reason',
    );
  });

  it('uses calendar duration for temporary workload and graduate training', () => {
    expect(contractClassificationErrors(fixedTerm, true)).toEqual({});
    expect(
      contractClassificationErrors(
        { ...fixedTerm, endDate: '2027-01-01' },
        true,
      ),
    ).toHaveProperty('end_date');
    const training = {
      ...fixedTerm,
      startDate: '2024-02-29',
      endDate: '2026-02-28',
      particulars: {
        ...fixedTerm.particulars,
        fixed_term_reason: FixedTermReason.GRADUATE_TRAINING,
      },
    };
    expect(contractClassificationErrors(training, true)).toEqual({});
    expect(
      contractClassificationErrors(
        { ...training, endDate: '2026-03-01' },
        true,
      ),
    ).toHaveProperty('end_date');
  });

  it('validates date-only input and supporting dates', () => {
    const project = {
      ...fixedTerm,
      particulars: {
        ...fixedTerm.particulars,
        fixed_term_reason: FixedTermReason.SPECIFIC_PROJECT,
        fixed_term_basis_end_date: '2026-07-01',
      },
    };
    expect(contractClassificationErrors(project, true)).toHaveProperty(
      'end_date',
    );
    expect(
      contractClassificationErrors(
        { ...project, startDate: '2026-02-30' },
        true,
      ),
    ).toHaveProperty('start_date');
  });

  it('applies separate permanent and task requirements', () => {
    expect(
      contractClassificationErrors(
        {
          ...fixedTerm,
          contractType: EmploymentContractType.PERMANENT,
          particulars: {},
        },
        true,
      ),
    ).toHaveProperty('end_date');
    expect(
      contractClassificationErrors(
        {
          ...fixedTerm,
          contractType: EmploymentContractType.SPECIFIC_TASK,
          endDate: null,
          particulars: { task_description: 'Complete the inventory' },
        },
        true,
      ),
    ).toHaveProperty('task_completion_conditions');
  });

  it('retains the predecessor until the effective date of a signed replacement', () => {
    const contract = {
      ...fixedTerm,
      status: EmploymentContractStatus.SUPERSEDED,
      supersededEffectiveDate: '2026-08-01',
    };
    expect(deriveValidity(contract, '2026-07-31')).toBe('ACTIVE');
    expect(deriveValidity(contract, '2026-08-01')).toBe('SUPERSEDED');
  });

  it('checks work permit duration for the non-citizen ground', async () => {
    const findBy = jest.fn().mockResolvedValue([
      {
        identification_type: IdentificationTypeEnum.WORK_PERMIT,
        issue_date: '2025-12-01',
        expiry_date: '2026-10-31',
      },
    ]);
    const manager = {
      getRepository: () => ({ findBy }),
    } as unknown as EntityManager;
    const contract = {
      ...fixedTerm,
      employeeId: 7,
      particulars: {
        fixed_term_reason: FixedTermReason.NON_CITIZEN_EMPLOYMENT,
      },
    };
    expect(
      await contractWorkAuthorizationErrors(manager, contract, 'Tanzania'),
    ).toHaveProperty('fixed_term_reason');
    expect(
      await contractWorkAuthorizationErrors(manager, contract, 'Kenya'),
    ).toHaveProperty('work_permit');
    expect(
      await contractWorkAuthorizationErrors(
        manager,
        { ...contract, endDate: '2026-10-31' },
        'Kenya',
      ),
    ).toEqual({});
  });
});
