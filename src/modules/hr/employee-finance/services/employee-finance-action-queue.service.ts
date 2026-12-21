import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PostgresAdvisoryLockService } from '../../../../common/database/postgres-advisory-lock.service';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import {
  ActionItemsService,
  UpsertActionItemInput,
} from '../../action-inbox/action-items.service';
import { ActionItemTypeEnum } from '../../action-inbox/enums/action-item-type.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  EmployeeFinanceApplication,
  EmployeeFinanceApplicationApproval,
} from '../entities/employee-finance-application.entities';
import { recordValue } from '../employee-finance.utils';
import { EmployeeFinanceApprovalStageEnum } from '../employee-finance.enums';
import {
  approvalTimingPolicy,
  EMPLOYEE_FINANCE_STAGE_PERMISSION,
  EmployeeFinanceDelegationService,
  EmployeeFinanceNotifierService,
  EmployeeFinancePermissionDirectoryService,
  stageForStatus,
} from './employee-finance-policy.services';

@Injectable()
export class EmployeeFinanceActionQueueService {
  private readonly logger = new Logger(EmployeeFinanceActionQueueService.name);

  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly locks: PostgresAdvisoryLockService,
    private readonly config: ConfigService,
    private readonly inbox: ActionItemsService,
    private readonly access: HrAccessService,
    private readonly notifier: EmployeeFinanceNotifierService,
    private readonly directory: EmployeeFinancePermissionDirectoryService,
    private readonly delegations: EmployeeFinanceDelegationService,
  ) {}

  @Interval(60_000)
  async reconcile() {
    await this.locks.runWithLock('employee-finance-action-queue', async () => {
      for (let after = 0; ; ) {
        const page = await this.database.query<
          { id: number; company_id: number }[]
        >(
          `SELECT a.id, a.company_id
          FROM employee_finance_applications a WHERE a.id > $1 AND (a.status::text IN (
            'PENDING_MANAGER_RECOMMENDATION', 'PENDING_HR_APPROVAL', 'PENDING_FINANCE_APPROVAL', 'PENDING_MANAGEMENT_APPROVAL')
          OR EXISTS (SELECT 1 FROM action_items item WHERE item.company_id = a.company_id AND item.source_module = 'employee-finance'
            AND item.source_entity_type = 'EMPLOYEE_FINANCE_APPLICATION' AND item.source_entity_id = a.id::text
            AND item.status IN ('OPEN', 'IN_PROGRESS'))) ORDER BY a.id LIMIT 200`,
          [after],
        );
        for (const { id, company_id } of page)
          await this.refresh(company_id, id);
        if (page.length < 200) break;
        after = page[page.length - 1].id;
      }
    });
  }

  async refresh(companyId: number, id: number) {
    try {
      await this.sync(companyId, id);
    } catch {
      this.logger.warn(
        `Could not refresh action items for finance application ${id}`,
      );
    }
  }

  async sync(companyId: number, id: number) {
    await this.database.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(518134032, $1::int)', [
        id,
      ]);
      const application = await manager.findOne(EmployeeFinanceApplication, {
        where: { companyId, id },
        lock: { mode: 'pessimistic_read' },
      });
      if (!application) return;
      const source = {
        companyId,
        sourceModule: 'employee-finance',
        sourceEntityType: 'EMPLOYEE_FINANCE_APPLICATION',
        sourceEntityId: id,
      };
      const stage = stageForStatus(application.status);
      const desired: UpsertActionItemInput[] = [];
      if (stage) {
        const cycle = application.approvalCycle ?? 1;
        const prior = this.config.get<boolean>(
          'EMPLOYEE_FINANCE_REQUIRE_DISTINCT_APPROVERS',
          true,
        )
          ? await manager.findBy(EmployeeFinanceApplicationApproval, {
              companyId,
              applicationId: id,
              approvalCycle: cycle,
            })
          : [];
        const alreadyDecided = new Set(
          prior.flatMap((row) => [
            row.createdByCompanyUserId,
            row.onBehalfOfCompanyUserId,
          ]),
        );
        const direct: number[] = [];
        for (const member of await this.notifier.approverMembershipIds(
          application,
          stage,
        )) {
          if (alreadyDecided.has(member)) continue;
          const summary = await this.directory.membershipSummary(
            companyId,
            member,
          );
          const permissions = await this.directory.permissionNamesFor(
            companyId,
            member,
          );
          if (
            !summary ||
            summary.employee_id === application.employeeId ||
            !hasPermission(
              permissions,
              EMPLOYEE_FINANCE_STAGE_PERMISSION[stage],
            )
          )
            continue;
          if (stage === EmployeeFinanceApprovalStageEnum.MANAGER) {
            const actor: AuthenticatedUser = {
              companyId,
              companyMembershipId: member,
              id: summary.user_id,
              employeeId: summary.employee_id ?? undefined,
              scope: 'company',
              userType: 'COMPANY_USER',
              email: '',
              roles: [],
              permissions,
            };
            const accessible =
              await this.access.getAccessibleEmployeeIds(actor);
            if (accessible && !accessible.includes(application.employeeId))
              continue;
          }
          direct.push(member);
        }
        const delegates = await this.delegations.activeDelegatesFor(
          companyId,
          direct,
          stage,
        );
        const policy = approvalTimingPolicy(
          recordValue(application.productSnapshot),
          this.config,
        );
        const entered =
          application.stageEnteredAt ??
          application.submittedAt ??
          application.updatedAt;
        const dueAt = entered
          ? new Date(entered.getTime() + policy.reminderHours * 3_600_000)
          : null;
        for (const member of new Set([...direct, ...delegates])) {
          if (alreadyDecided.has(member)) continue;
          const summary = await this.directory.membershipSummary(
            companyId,
            member,
          );
          if (!summary || summary.employee_id === application.employeeId)
            continue;
          desired.push({
            ...source,
            assigneeCompanyUserId: member,
            assigneeEmployeeId: summary.employee_id,
            sourceKey: `finance:approval:${id}:${cycle}:${stage}`,
            actionType: ActionItemTypeEnum.APPROVAL,
            title: 'Employee finance approval required',
            actionUrl: `/dashboard/finance/applications?applicationId=${id}`,
            dueAt,
            metadata: {
              workflow_state: application.status,
              workflow_cycle: cycle,
              workflow_stage: stage,
              workflow_delegate: !direct.includes(member),
              workflow_permission: EMPLOYEE_FINANCE_STAGE_PERMISSION[stage],
            },
          });
        }
      }
      await this.inbox.syncWorkflowActions(manager, source, desired);
    });
  }
}
