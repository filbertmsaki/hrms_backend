import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { getRequestAuditContext } from '../../../../common/request-context/request-context';
import { HrAccessService } from '../../shared/hr-access.service';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';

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
    return this.repository.find({
      where: {
        companyId,
        ...(filter.entityType ? { entityType: filter.entityType } : {}),
        ...(filter.entityId ? { entityId: filter.entityId } : {}),
      },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: Math.min(Math.max(filter.limit ?? 100, 1), 200),
    });
  }
}
