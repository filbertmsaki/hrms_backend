import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../common/database/postgres-advisory-lock.service';
import { LeaveRequestApproval } from '../leave/entities/leave-request-approval.entity';
import { LeaveApprovalStatusEnum } from '../leave/enums/leave-approval-status.enum';
import { OnboardingApproval } from '../onboarding/entities/onboarding-approval.entity';
import { OnboardingApprovalStatusEnum } from '../onboarding/enums/onboarding-approval-status.enum';
import { OnboardingTask } from '../onboarding/entities/onboarding-task.entity';
import { OnboardingTaskStatusEnum } from '../onboarding/enums/onboarding-task-status.enum';
import {
  isOnboardingStepReady,
  isOnboardingTaskReady,
} from '../onboarding/utils/workflow-readiness';
import { OffboardingApproval } from '../offboarding/entities/offboarding-approval.entity';
import { OffboardingApprovalStatusEnum } from '../offboarding/enums/offboarding-approval-status.enum';
import { ActionItemsService } from './action-items.service';
import { ActionItemTypeEnum } from './enums/action-item-type.enum';

const RECONCILIATION_LOCK_KEY = 'action-inbox:reconcile';

@Injectable()
export class ActionItemReconciliationService {
  private readonly logger = new Logger(ActionItemReconciliationService.name);

  constructor(
    private readonly advisoryLockService: PostgresAdvisoryLockService,
    private readonly actionItemsService: ActionItemsService,
    @InjectRepository(LeaveRequestApproval)
    private readonly leaveApprovalRepository: Repository<LeaveRequestApproval>,
    @InjectRepository(OnboardingApproval)
    private readonly onboardingApprovalRepository: Repository<OnboardingApproval>,
    @InjectRepository(OnboardingTask)
    private readonly onboardingTaskRepository: Repository<OnboardingTask>,
    @InjectRepository(OffboardingApproval)
    private readonly offboardingApprovalRepository: Repository<OffboardingApproval>,
  ) {}

  @Cron(process.env.ACTION_INBOX_RECONCILIATION_CRON || '0 */15 * * * *')
  async reconcile(): Promise<void> {
    const { acquired } = await this.advisoryLockService.runWithLock(
      RECONCILIATION_LOCK_KEY,
      async () => {
        await Promise.allSettled([
          this.reconcileLeaveApprovals(),
          this.reconcileOnboardingApprovals(),
          this.reconcileOnboardingTasks(),
          this.reconcileOffboardingApprovals(),
          this.reconcileProfileChangeReviews(),
        ]);
      },
    );

    if (!acquired) {
      this.logger.log(
        'Skipped action-inbox reconciliation: another worker holds the lock',
      );
    }
  }

  private async reconcileProfileChangeReviews() {
    await this.leaveApprovalRepository.manager.query(`
      UPDATE action_items item
      SET status = CASE WHEN request.status IN ('APPROVED', 'REJECTED') THEN 'COMPLETED' ELSE 'CANCELLED' END,
        completed_at = now(), updated_at = now(), version = version + 1
      FROM profile_change_requests request
      WHERE item.source_module = 'profile_change_requests' AND item.source_entity_type = 'PROFILE_CHANGE_REQUEST'
        AND item.company_id = request.company_id AND item.source_entity_id = request.id::text
        AND item.status IN ('OPEN', 'IN_PROGRESS') AND request.status NOT IN ('PENDING_REVIEW', 'UNDER_REVIEW')
    `);
  }

  private async reconcileLeaveApprovals(): Promise<void> {
    const approvals = await this.leaveApprovalRepository.find({
      where: { status: LeaveApprovalStatusEnum.PENDING },
      relations: { leave_request: { employee: true } },
      take: 500,
    });

    for (const approval of approvals) {
      if (!approval.approver_company_user_id || !approval.leave_request) {
        continue;
      }

      await this.actionItemsService.upsertOpen({
        companyId: approval.leave_request.company_id,
        assigneeCompanyUserId: approval.approver_company_user_id,
        actionType: ActionItemTypeEnum.APPROVAL,
        sourceModule: 'leave',
        sourceEntityType: 'LEAVE_REQUEST',
        sourceEntityId: approval.leave_request_id,
        sourceKey: `leave:approval:${approval.leave_request_id}:${approval.approver_company_user_id}`,
        title: 'Leave approval required',
        actionUrl: `/leave/requests/${approval.leave_request_id}`,
      });
    }
  }

  private async reconcileOnboardingApprovals(): Promise<void> {
    const approvals = await this.onboardingApprovalRepository.find({
      where: { status: OnboardingApprovalStatusEnum.PENDING },
      relations: {
        onboarding_request: { tasks: { workflow_step: true }, approvals: true },
      },
      take: 500,
    });

    for (const approval of approvals) {
      if (!approval.approver_company_user_id || !approval.onboarding_request) {
        continue;
      }

      const sourceKey = `onboarding:approval:${approval.onboarding_request_id}:${approval.approver_company_user_id}`;
      if (
        approval.approval_level !==
          approval.onboarding_request.current_approval_level ||
        !isOnboardingStepReady(
          approval.onboarding_request,
          approval.approval_level,
        )
      ) {
        // A future assignment is waiting, not completed. Reads hide old rows.
        continue;
      }

      await this.actionItemsService.upsertOpen({
        companyId: approval.onboarding_request.company_id,
        assigneeCompanyUserId: approval.approver_company_user_id,
        actionType: ActionItemTypeEnum.APPROVAL,
        sourceModule: 'onboarding',
        sourceEntityType: 'ONBOARDING_REQUEST',
        sourceEntityId: approval.onboarding_request_id,
        sourceKey,
        title: 'Onboarding approval required',
        actionUrl: `/dashboard/employees/onboarding?tab=requests&request_id=${approval.onboarding_request_id}`,
      });
    }
  }

  /**
   * Task assignment notifications are deliberately best-effort. Reconcile
   * direct task assignments as well so an event delivery failure can never
   * leave an assignee without the My Requests action used to complete work.
   */
  private async reconcileOnboardingTasks(): Promise<void> {
    const tasks = await this.onboardingTaskRepository.find({
      where: { status: OnboardingTaskStatusEnum.PENDING },
      relations: {
        workflow_step: true,
        onboarding_request: { tasks: { workflow_step: true }, approvals: true },
      },
      take: 500,
    });

    for (const task of tasks) {
      if (
        !task.assigned_company_user_id ||
        !task.onboarding_request ||
        !isOnboardingTaskReady(task.onboarding_request, task)
      ) {
        continue;
      }

      const companyId = task.onboarding_request.company_id;
      const sourceKey = `onboarding:task:${task.id}:${task.assigned_company_user_id}`;
      await this.actionItemsService.upsertOpen({
        companyId,
        assigneeCompanyUserId: task.assigned_company_user_id,
        actionType: ActionItemTypeEnum.TASK,
        sourceModule: 'onboarding',
        sourceEntityType: 'ONBOARDING_TASK',
        sourceEntityId: task.id,
        sourceKey,
        title: task.title,
        description: task.description,
        priority: 'HIGH',
        actionUrl: '/dashboard/me/requests/actions',
        dueAt: task.due_date,
        metadata: {
          onboarding_request_id: task.onboarding_request_id,
        },
      });
    }
  }

  private async reconcileOffboardingApprovals(): Promise<void> {
    const approvals = await this.offboardingApprovalRepository.find({
      where: { status: OffboardingApprovalStatusEnum.PENDING },
      relations: { offboarding_request: true },
      take: 500,
    });

    for (const approval of approvals) {
      if (!approval.approver_company_user_id || !approval.offboarding_request) {
        continue;
      }

      await this.actionItemsService.upsertOpen({
        companyId: approval.offboarding_request.company_id,
        assigneeCompanyUserId: approval.approver_company_user_id,
        actionType: ActionItemTypeEnum.APPROVAL,
        sourceModule: 'offboarding',
        sourceEntityType: 'OFFBOARDING_REQUEST',
        sourceEntityId: approval.offboarding_request_id,
        sourceKey: `offboarding:approval:${approval.offboarding_request_id}:${approval.approver_company_user_id}`,
        title: 'Offboarding approval required',
        actionUrl: `/offboarding/${approval.offboarding_request_id}/review`,
      });
    }
  }
}
