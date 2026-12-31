import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { hasPermission } from '../../common/utils/permission.util';
import { companyMembershipAccess } from '../companies/company-membership-access';
import { CompanyUser } from '../companies/entities/company-user.entity';
import type { HikvisionSyncJobData } from './hikvision-sync-job.constants';

@Injectable()
export class HikvisionJobAccessService {
  constructor(
    @InjectRepository(CompanyUser)
    private readonly members: Repository<CompanyUser>,
  ) {}

  async requireRequester(
    request: Pick<
      HikvisionSyncJobData,
      'companyId' | 'requestedByCompanyUserId' | 'requestedByUserId'
    >,
    permission = 'access_control_sync:execute',
  ) {
    if (!request.requestedByCompanyUserId || !request.requestedByUserId)
      throw new ForbiddenException(
        'A current company requester is required for device work',
      );

    const member = await this.members.findOne({
      where: {
        id: request.requestedByCompanyUserId,
        user_id: request.requestedByUserId,
        company_id: request.companyId,
        status: 'active',
        company: { status: 'active' },
        user: { status: 'active' },
      },
      relations: {
        company: true,
        role_assignments: { role: { permissions: true } },
        permission_assignments: { permission: true },
        permission_denies: { permission: true },
      },
    });
    if (
      !member ||
      !hasPermission(companyMembershipAccess(member).permissions, permission)
    )
      throw new ForbiddenException(
        'The requester is no longer authorized for this company device job',
      );
  }
}
