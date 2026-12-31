import { ConflictException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { findCompanyPermissionRecipients } from '../../notifications/notification-recipient.util';
import { LeaveHrRecordingSettings } from '../entities/leave-hr-recording-settings.entity';
import { LeaveAuditService } from './leave-audit.service';

export const HR_RECORD_SETTINGS_PERMISSION =
  'leave_requests:hr_record_settings';

/** Company rules for HR-recorded leave. Everything is off by default. */
@Injectable()
export class LeaveHrRecordingSettingsService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly leaveAuditService: LeaveAuditService,
  ) {}

  async get(companyId: number) {
    const { manager } = this.dataSource;
    const [allowOwnLeave, reviewers] = await Promise.all([
      this.ownLeaveAllowed(manager, companyId),
      this.reviewers(companyId),
    ]);
    return {
      allow_own_leave: allowOwnLeave,
      reviewers: reviewers.map((reviewer) => ({
        company_user_id: reviewer.id,
        name:
          `${reviewer.first_name ?? ''} ${reviewer.last_name ?? ''}`.trim() ||
          (reviewer.email ?? ''),
      })),
    };
  }

  async update(
    companyId: number,
    allowOwnLeave: boolean,
    actor: AuthenticatedUser,
  ) {
    await this.dataSource.transaction((manager) =>
      this.updateInTransaction(manager, companyId, allowOwnLeave, actor),
    );
    return this.get(companyId);
  }

  async updateInTransaction(
    manager: EntityManager,
    companyId: number,
    allowOwnLeave: boolean,
    actor: AuthenticatedUser,
    expected?: boolean,
  ) {
    await manager.query('SELECT id FROM companies WHERE id = $1 FOR UPDATE', [
      companyId,
    ]);
    const before = await this.ownLeaveAllowed(manager, companyId);
    if (expected !== undefined && expected !== before) {
      throw new ConflictException(
        'The leave recording rule has changed. Preview the import again.',
      );
    }
    if (before === allowOwnLeave) return;
    await manager.getRepository(LeaveHrRecordingSettings).save({
      company_id: companyId,
      allow_own_leave: allowOwnLeave,
      updated_by_company_user_id: actor.companyMembershipId ?? null,
    });
    await this.leaveAuditService.log(
      {
        company_id: companyId,
        action: 'leave_settings.hr_own_leave_changed',
        entity_name: 'leave_hr_recording_settings',
        entity_id: companyId,
        actor,
        payload: {
          old_values: { allow_own_leave: before },
          new_values: { allow_own_leave: allowOwnLeave },
        },
      },
      manager,
    );
  }

  async ownLeaveAllowed(
    manager: EntityManager,
    companyId: number,
  ): Promise<boolean> {
    const settings = await manager
      .getRepository(LeaveHrRecordingSettings)
      .findOneBy({ company_id: companyId });
    return settings?.allow_own_leave === true;
  }

  /** Who is told when HR records their own leave: the owners of the switch. */
  reviewers(companyId: number) {
    return findCompanyPermissionRecipients(
      this.dataSource.manager,
      companyId,
      HR_RECORD_SETTINGS_PERMISSION,
    );
  }
}
