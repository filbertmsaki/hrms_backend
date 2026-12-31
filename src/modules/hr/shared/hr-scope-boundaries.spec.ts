import { In } from 'typeorm';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { EmploymentContractsController } from '../contracts/employment-contracts.controller';
import { OffboardingController } from '../offboarding/offboarding.controller';
import { PayrollOvertimeRequestService } from '../payroll/services/payroll-overtime-request.service';

describe('HR endpoint write and list boundaries', () => {
  const actor: AuthenticatedUser = {
    id: 1,
    email: 'scope@example.test',
    companyId: 7,
    companyMembershipId: 8,
    scope: 'company',
    userType: 'COMPANY_USER',
    employeeId: 1,
    roles: [],
    permissions: [
      'employment_contracts:manage',
      'offboarding_requests:update',
      'payroll:inputs-read',
      'data_scope:direct_reports',
    ],
    grants: [
      {
        role: 'SCOPED_HR',
        permissions: [
          'employment_contracts:manage',
          'offboarding_requests:update',
          'payroll:inputs-read',
        ],
        scopes: ['direct_reports'],
        branchIds: null,
        departmentIds: null,
      },
    ],
  };

  it('applies employee reach to the approved payroll overtime list', async () => {
    const rows = { find: jest.fn().mockResolvedValue([]) };
    const access = {
      ensureActorCompanyId: jest.fn().mockReturnValue(7),
      getAccessibleEmployeeIds: jest.fn().mockResolvedValue([82]),
    };
    const service = new PayrollOvertimeRequestService(
      access as never,
      {} as never,
      rows as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await service.listPayroll(actor);
    expect(rows.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyId: 7, status: 'APPROVED', employeeId: In([82]) },
      }),
    );
  });

  it('requires company-wide reach to change contract legal configuration', async () => {
    const settings = { updateLegal: jest.fn().mockResolvedValue({}) };
    const controller = new EmploymentContractsController(
      {} as never,
      {} as never,
      {} as never,
      settings as never,
      {} as never,
    );
    await expect(
      Promise.resolve().then(() =>
        controller.updateLegal({ user: actor } as never, {}),
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(settings.updateLegal).not.toHaveBeenCalled();
  });

  it('requires company-wide reach to change an offboarding notice policy', async () => {
    const notice = { updatePolicy: jest.fn().mockResolvedValue({}) };
    const controller = new OffboardingController({} as never, notice as never);
    await expect(
      Promise.resolve().then(() =>
        controller.updateNoticePolicy({ user: actor } as never, 9, {} as never),
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(notice.updatePolicy).not.toHaveBeenCalled();
  });
});
