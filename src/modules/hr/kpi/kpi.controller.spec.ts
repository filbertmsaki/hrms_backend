import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthGuard } from '@nestjs/passport';
import request from 'supertest';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { KpiController } from './kpi.controller';
import { KpiRolesGuard } from './kpi-roles.guard';
import { KpiService } from './kpi.service';
import { KpiWorkflowService } from './kpi-workflow.service';
import { kpiRolePermissions } from './kpi-test-grants';

describe('KPI HTTP authorization and personal identity', () => {
  let app: INestApplication;
  let actor: AuthenticatedUser | undefined;
  const service = {
    createDefinition: jest.fn(async () => ({ id: 10 })),
    publishDefinition: jest.fn(async () => ({ id: 10, status: 'published' })),
    createAssignment: jest.fn(async () => ({ id: 11 })),
    createEmployeeProposal: jest.fn(async () => ({
      id: 12,
      status: 'pending_approval',
    })),
    reviewEmployeeProposal: jest.fn(async () => ({ id: 12, status: 'active' })),
    personalAssignments: jest.fn(async () => [{ id: 8 }]),
    listPeriods: jest.fn(async () => [{ id: 9, label: 'November 2026' }]),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [KpiController],
      providers: [
        { provide: KpiService, useValue: service },
        {
          provide: KpiWorkflowService,
          useValue: { resolveIssue: jest.fn().mockResolvedValue(undefined) },
        },
        KpiRolesGuard,
      ],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue({
        canActivate: () => {
          if (!actor) throw new UnauthorizedException();
          return true;
        },
      })
      .overrideGuard(TenantGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.use((req, _res, next) => {
      req.user = actor;
      next();
    });
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    service.createDefinition.mockClear();
    service.publishDefinition.mockClear();
    service.createAssignment.mockClear();
    service.createEmployeeProposal.mockClear();
    service.reviewEmployeeProposal.mockClear();
    service.personalAssignments.mockClear();
    service.listPeriods.mockClear();
  });
  const base = {
    id: 1,
    email: 'test@example.invalid',
    scope: 'company' as const,
    userType: 'COMPANY_USER' as const,
    companyId: 3,
    companyMembershipId: 4,
    permissions: ['data_scope:company'],
  };

  it('accepts an authorized definition and validates its payload', async () => {
    actor = {
      ...base,
      roles: ['COMPANY_ADMIN'],
      permissions: [
        ...kpiRolePermissions(['COMPANY_ADMIN']),
        ...(base.permissions ?? []),
      ],
      systemRoles: ['COMPANY_ADMIN'],
    };
    await request(app.getHttpServer())
      .post('/api/hr/kpi/definitions')
      .send({
        code: 'LOSS',
        name: 'Loss',
        category: 'Finance',
        measurementType: 'percentage',
        measurementUnit: '%',
        direction: 'lower',
        frequency: 'monthly',
      })
      .expect(201);
    expect(service.createDefinition).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: 3 }),
      expect.objectContaining({ code: 'LOSS' }),
    );
    await request(app.getHttpServer())
      .post('/api/hr/kpi/definitions')
      .send({ code: 'LOSS' })
      .expect(400);
  });
  it('allows a department manager and an explicitly permitted role to create a KPI', async () => {
    const definition = {
      code: 'KPI_TEST',
      name: 'Test KPI',
      category: 'Sales',
      measurementType: 'numeric',
      direction: 'higher',
      frequency: 'monthly',
    };
    actor = {
      ...base,
      roles: ['MANAGER'],
      permissions: [
        ...kpiRolePermissions(['MANAGER']),
        ...(base.permissions ?? []),
      ],
      systemRoles: ['MANAGER'],
    };
    await request(app.getHttpServer())
      .post('/api/hr/kpi/definitions')
      .send(definition)
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/hr/kpi/definitions/10/publish')
      .expect(201);
    actor = {
      ...base,
      roles: ['CUSTOM_KPI_CREATOR'],
      permissions: [
        ...kpiRolePermissions(['CUSTOM_KPI_CREATOR']),
        ...['data_scope:department', 'kpi_definitions:create'],
      ],
    };
    await request(app.getHttpServer())
      .post('/api/hr/kpi/definitions')
      .send(definition)
      .expect(201);
    expect(service.createDefinition).toHaveBeenCalledTimes(2);
    expect(service.publishDefinition).toHaveBeenCalledTimes(1);
  });
  it('denies unauthorized writes and unauthenticated reads', async () => {
    actor = {
      ...base,
      roles: ['EMPLOYEE'],
      permissions: [
        ...kpiRolePermissions(['EMPLOYEE']),
        ...(base.permissions ?? []),
      ],
      systemRoles: ['EMPLOYEE'],
      employeeId: 12,
    };
    await request(app.getHttpServer())
      .post('/api/hr/kpi/definitions')
      .send({})
      .expect(403);
    actor = undefined;
    await request(app.getHttpServer())
      .get('/api/hr/kpi/me/assignments')
      .expect(401);
  });
  it('lets a custom role with explicit assignment permission reach the assignment API', async () => {
    actor = {
      ...base,
      roles: ['TEST'],
      permissions: [
        ...kpiRolePermissions(['TEST']),
        ...['data_scope:department', 'kpi_assignments:create'],
      ],
    };
    await request(app.getHttpServer())
      .post('/api/hr/kpi/assignments')
      .send({
        definitionId: 4,
        periodId: 5,
        subjectType: 'employee',
        subjectId: 12,
        target: { value: 20 },
      })
      .expect(201);
    expect(service.createAssignment).toHaveBeenCalled();
    actor = {
      ...base,
      roles: ['TEST'],
      permissions: [
        ...kpiRolePermissions(['TEST']),
        ...['data_scope:department'],
      ],
    };
    await request(app.getHttpServer())
      .post('/api/hr/kpi/assignments')
      .send({
        definitionId: 4,
        periodId: 5,
        subjectType: 'employee',
        subjectId: 12,
        target: { value: 20 },
      })
      .expect(403);
  });
  it('derives personal access from the authenticated actor', async () => {
    actor = {
      ...base,
      roles: ['EMPLOYEE'],
      permissions: [
        ...kpiRolePermissions(['EMPLOYEE']),
        ...(base.permissions ?? []),
      ],
      systemRoles: ['EMPLOYEE'],
      employeeId: 12,
    };
    await request(app.getHttpServer())
      .get('/api/hr/kpi/me/assignments?employeeId=999')
      .expect(200);
    expect(service.personalAssignments).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: 12 }),
    );
  });
  it('allows an employee to read reporting periods for a KPI proposal', async () => {
    actor = {
      ...base,
      roles: ['EMPLOYEE'],
      permissions: [
        ...kpiRolePermissions(['EMPLOYEE']),
        ...(base.permissions ?? []),
      ],
      systemRoles: ['EMPLOYEE'],
      employeeId: 12,
    };
    await request(app.getHttpServer()).get('/api/hr/kpi/periods').expect(200);
    expect(service.listPeriods).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: 12, companyId: 3 }),
    );
  });
  it('accepts a self KPI proposal only through the employee route and restricts review to managers', async () => {
    const payload = {
      code: '12345',
      name: 'IT tickets resolved',
      category: 'IT',
      measurementType: 'numeric',
      measurementUnit: 'tickets',
      direction: 'higher',
      frequency: 'monthly',
      periodId: 8,
      target: { value: 20 },
    };
    actor = {
      ...base,
      roles: ['EMPLOYEE'],
      permissions: [
        ...kpiRolePermissions(['EMPLOYEE']),
        ...(base.permissions ?? []),
      ],
      systemRoles: ['EMPLOYEE'],
      employeeId: 12,
    };
    await request(app.getHttpServer())
      .post('/api/hr/kpi/me/proposals')
      .send(payload)
      .expect(201);
    expect(service.createEmployeeProposal).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: 12 }),
      expect.objectContaining({ code: '12345' }),
    );
    await request(app.getHttpServer())
      .post('/api/hr/kpi/proposals/12/approve')
      .send({ expectedRevision: 2 })
      .expect(403);
    actor = {
      ...base,
      roles: ['MANAGER'],
      permissions: [
        ...kpiRolePermissions(['MANAGER']),
        ...(base.permissions ?? []),
      ],
      systemRoles: ['MANAGER'],
      employeeId: 5,
    };
    await request(app.getHttpServer())
      .post('/api/hr/kpi/proposals/12/approve')
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/hr/kpi/proposals/12/approve')
      .send({ expectedRevision: 2 })
      .expect(201);
    expect(service.reviewEmployeeProposal).toHaveBeenCalledWith(
      expect.objectContaining({ employeeId: 5 }),
      12,
      true,
      2,
      undefined,
      undefined,
    );
  });
});
