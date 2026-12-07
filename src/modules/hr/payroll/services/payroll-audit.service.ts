import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { getRequestAuditContext } from '../../../../common/request-context/request-context';
import { HrAccessService } from '../../shared/hr-access.service';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';

const SETUP_AUDIT_ENTITIES = [
  'JOB_POSITION',
  'PAYROLL_ACCOUNTING_MAPPING',
  'PAYROLL_APPROVAL_WORKFLOW',
  'PAYROLL_CALENDAR',
  'PAYROLL_GL_ACCOUNT',
  'PAYROLL_PERIOD',
  'PAYROLL_POLICY',
  'PAYROLL_SETTINGS',
  'SALARY_COMPONENT',
  'SALARY_GRADE',
  'SALARY_STRUCTURE',
  'STATUTORY_SCHEME',
  'STATUTORY_SCHEME_VERSION',
];

@Injectable()
export class PayrollAuditService {
  constructor(
    @InjectRepository(PayrollAuditLog)
    private readonly repository: Repository<PayrollAuditLog>,
    private readonly hrAccessService: HrAccessService,
  ) {}

  async log(
    args: {
      actor?: AuthenticatedUser;
      companyId?: number;
      action: string;
      entityType: string;
      entityId: string | number;
      summary?: Record<string, unknown> | null;
      beforeValues?: Record<string, unknown> | null;
      afterValues?: Record<string, unknown> | null;
    },
    manager?: EntityManager,
  ) {
    const companyId =
      args.companyId ?? this.hrAccessService.ensureActorCompanyId(args.actor!);
    const repository =
      manager?.getRepository(PayrollAuditLog) ?? this.repository;
    return repository.save(
      repository.create({
        companyId,
        actorCompanyUserId: args.actor?.companyMembershipId ?? null,
        action: args.action,
        entityType: args.entityType,
        entityId: String(args.entityId),
        summary: args.summary ?? null,
        beforeValues: args.beforeValues ?? null,
        afterValues: args.afterValues ?? args.summary ?? null,
        ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
      }),
    );
  }

  async list(
    actor: AuthenticatedUser,
    filter: { entityType?: string; entityId?: string; limit?: number },
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (filter.entityType && !SETUP_AUDIT_ENTITIES.includes(filter.entityType))
      return [];
    return this.repository.find({
      where: {
        companyId,
        entityType: filter.entityType ?? In(SETUP_AUDIT_ENTITIES),
        ...(filter.entityId ? { entityId: filter.entityId } : {}),
      },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: Math.min(Math.max(filter.limit ?? 100, 1), 200),
    });
  }
}
