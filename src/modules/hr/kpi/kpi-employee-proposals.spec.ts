import { ForbiddenException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import type { HrAccessService } from '../shared/hr-access.service';
import {
  KpiAssignment,
  KpiDefinition,
  KpiDefinitionVersion,
  KpiPeriod,
  KpiTargetRevision,
  KpiTemplate,
} from './kpi.entities';
import { KpiService } from './kpi.service';
import { kpiRolePermissions } from './kpi-test-grants';

const employeeActor: AuthenticatedUser = {
  id: 10,
  email: 'employee@example.invalid',
  scope: 'company',
  userType: 'COMPANY_USER',
  companyId: 3,
  employeeId: 20,
  roles: ['EMPLOYEE'],
  permissions: [...kpiRolePermissions(['EMPLOYEE']), ...[]],
};

describe('employee KPI proposals', () => {
  const employee = {
    id: 20,
    company_id: 3,
    reports_to: 30,
    primary_department_id: 4,
    primary_branch_id: 5,
  };
  const period = {
    id: 8,
    companyId: 3,
    frequency: 'monthly',
    label: 'November',
  };
  const notifications = {
    notifyProposal: jest.fn(),
    notifyProposalDecision: jest.fn(),
  };
  const saved: Array<{ entity: unknown; value: Record<string, unknown> }> = [];
  const manager = {
    create: (_entity: unknown, value: Record<string, unknown>) => value,
    save: async (entity: unknown, value: Record<string, unknown>) => {
      saved.push({ entity, value });
      return { ...value, id: saved.length };
    },
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const db = {
    transaction: jest.fn(
      async (task: (manager: typeof manager) => Promise<unknown>) =>
        task(manager),
    ),
  };
  const employees = { findOneBy: jest.fn(async () => employee) };
  const periods = { findOneBy: jest.fn(async () => period) };
  const assignments = { findOneBy: jest.fn() };
  const versions = { findOneBy: jest.fn() };
  let service: KpiService;

  beforeEach(() => {
    saved.length = 0;
    jest.clearAllMocks();
    service = new KpiService(
      db as unknown as DataSource,
      {} as Repository<KpiDefinition>,
      versions as unknown as Repository<KpiDefinitionVersion>,
      {} as Repository<KpiTemplate>,
      periods as unknown as Repository<KpiPeriod>,
      assignments as unknown as Repository<KpiAssignment>,
      {} as Repository<KpiTargetRevision>,
      employees as unknown as Repository<never>,
      {} as Repository<never>,
      {} as Repository<never>,
      {} as Repository<never>,
      {
        ensureActorCompanyId: () => 3,
        hasCompanyScope: () => false,
      } as unknown as HrAccessService,
      {} as never,
      notifications as never,
    );
  });

  it('creates a self assignment awaiting manager approval', async () => {
    const result = await service.createEmployeeProposal(employeeActor, {
      code: '12345',
      name: 'Tickets closed',
      category: 'IT',
      measurementType: 'numeric',
      direction: 'higher',
      frequency: 'monthly',
      periodId: 8,
      target: { value: 20 },
    });
    expect(result).toMatchObject({
      subjectId: 20,
      managerEmployeeId: 30,
      status: 'pending_approval',
    });
    expect(
      saved.find((entry) => entry.entity === KpiAssignment)?.value,
    ).toMatchObject({
      subjectId: 20,
      managerEmployeeId: 30,
      status: 'pending_approval',
    });
    expect(notifications.notifyProposal).toHaveBeenCalled();
  });

  it('refuses approval by a different manager', async () => {
    assignments.findOneBy.mockResolvedValueOnce({
      id: 12,
      companyId: 3,
      managerEmployeeId: 30,
      status: 'pending_approval',
    });
    await expect(
      service.reviewEmployeeProposal(
        {
          ...employeeActor,
          employeeId: 31,
          roles: ['MANAGER'],
          permissions: [
            ...kpiRolePermissions(['MANAGER']),
            ...(employeeActor.permissions ?? []),
          ],
        },
        12,
        true,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('publishes and activates only when the responsible manager approves', async () => {
    assignments.findOneBy.mockResolvedValueOnce({
      id: 12,
      companyId: 3,
      subjectId: 20,
      subjectType: 'employee',
      managerEmployeeId: 30,
      definitionVersionId: 6,
      status: 'pending_approval',
    });
    versions.findOneBy.mockResolvedValueOnce({
      id: 6,
      companyId: 3,
      definitionId: 4,
      name: 'Tickets closed',
      publishedAt: null,
    });
    Object.defineProperty(service, 'decorateAssignment', {
      value: jest.fn(async (row) => row),
    });
    const result = await service.reviewEmployeeProposal(
      {
        ...employeeActor,
        employeeId: 30,
        roles: ['MANAGER'],
        permissions: [
          ...kpiRolePermissions(['MANAGER']),
          ...(employeeActor.permissions ?? []),
        ],
      },
      12,
      true,
    );
    expect(result).toMatchObject({ status: 'active' });
    expect(manager.update).toHaveBeenCalledWith(
      KpiDefinitionVersion,
      expect.objectContaining({ id: 6 }),
      expect.objectContaining({ publishedAt: expect.any(Date) }),
    );
    expect(manager.update).toHaveBeenCalledWith(
      KpiDefinition,
      expect.objectContaining({ id: 4 }),
      expect.objectContaining({ status: 'published' }),
    );
    expect(notifications.notifyProposalDecision).toHaveBeenCalledWith(
      expect.anything(),
      'Tickets closed',
      true,
    );
  });
});
