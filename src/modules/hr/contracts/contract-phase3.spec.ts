import { EmployeeMovementTypeEnum } from '../employee-movements/enums/employee-movement-type.enum';
import { ContractMovementListener } from './contract-movement.listener';
import { expiryWindow } from './contract-reminders.service';
import {
  CONTRACT_TOKENS,
  defaultContractSections,
  renderSections,
  tokensIn,
} from './contract-templates.service';
import { EmploymentContractType } from './entities/employment-contract.entity';

describe('contract templates', () => {
  it.each(Object.values(EmploymentContractType))(
    'default %s clauses only use known fields',
    (type) => {
      for (const section of defaultContractSections(type)) {
        for (const token of tokensIn(section.body)) {
          expect(CONTRACT_TOKENS).toContain(token);
        }
      }
    },
  );

  it('fills fields and reports the missing ones', () => {
    const { sections, missing } = renderSections(
      [{ id: 'a', heading: 'Pay', body: '{{currency}} {{salary}}' }],
      { currency: 'TZS' },
    );
    expect(sections[0].body).toBe('TZS [salary]');
    expect(missing).toEqual(['salary']);
  });
});

describe('expiry alert windows', () => {
  it.each([
    [61, null],
    [60, 60],
    [31, 60],
    [30, 30],
    [8, 30],
    [7, 7],
    [1, 7],
    [0, 0],
    [-1, null],
  ])('%i days left → window %s', (days, window) => {
    expect(expiryWindow(days)).toBe(window);
  });
});

describe('ContractMovementListener', () => {
  function build(movementType: string, contract: unknown) {
    const repositories: Record<string, unknown> = {
      EmployeeMovement: {
        findOneBy: jest
          .fn()
          .mockResolvedValue({ id: 5, employeeId: 9, movementType }),
      },
      EmploymentContract: { findOne: jest.fn().mockResolvedValue(contract) },
    };
    const notifier = { notify: jest.fn().mockResolvedValue(true) };
    const listener = new ContractMovementListener(
      {
        getRepository: (entity: { name: string }) => repositories[entity.name],
      } as never,
      notifier as never,
    );
    return { listener, notifier };
  }

  it('suggests an amendment to HR after a promotion', async () => {
    const { listener, notifier } = build(EmployeeMovementTypeEnum.PROMOTION, {
      id: 30,
      referenceNo: 'EC-30',
      issuedByCompanyUserId: 4,
    });
    await expect(listener.suggestAmendment(10, 5)).resolves.toBe(true);
    expect(notifier.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        receiverCompanyUserId: 4,
        title: 'Contract amendment suggested',
        actionUrl: '/dashboard/employees/contracts/30?amend_movement=5',
      }),
    );
  });

  it('ignores movements that do not change contract terms', async () => {
    const { listener, notifier } = build(
      EmployeeMovementTypeEnum.COST_CENTER_CHANGE,
      { id: 30, issuedByCompanyUserId: 4 },
    );
    await expect(listener.suggestAmendment(10, 5)).resolves.toBe(false);
    expect(notifier.notify).not.toHaveBeenCalled();
  });
});
