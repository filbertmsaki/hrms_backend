import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Employee } from '../employees/entities/employee.entity';
import { NotificationCategoryEnum } from '../../notifications/enums/notification-category.enum';
import { NotificationChannelEnum } from '../../notifications/enums/notification-channel.enum';
import { NotificationTypeEnum } from '../../notifications/enums/notification-type.enum';
import { NotificationsService } from '../../notifications/notifications.service';
import {
  KpiAssignment,
  KpiDefinitionVersion,
  KpiPeriod,
  KpiTargetRevision,
} from './kpi.entities';

const allChannels = [
  NotificationChannelEnum.IN_APP,
  NotificationChannelEnum.EMAIL,
  NotificationChannelEnum.SMS,
  NotificationChannelEnum.PUSH,
];

@Injectable()
export class KpiAssignmentNotificationService {
  private readonly logger = new Logger(KpiAssignmentNotificationService.name);

  constructor(
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    private readonly notifications: NotificationsService,
  ) {}

  async notifyProposal(assignment: KpiAssignment, name: string): Promise<void> {
    if (!assignment.managerEmployeeId) return;
    await this.notifyEmployee(
      assignment,
      assignment.managerEmployeeId,
      'KPI approval requested',
      `${name} was proposed by your employee. Review the target before making it active.`,
      '/dashboard/kpi/assignments',
      'kpi.proposal.created',
    );
  }

  async notifyProposalDecision(
    assignment: KpiAssignment,
    name: string,
    approved: boolean,
  ): Promise<void> {
    await this.notifyEmployee(
      assignment,
      assignment.subjectId,
      approved ? 'Your KPI was approved' : 'Your KPI was not approved',
      approved
        ? `${name} is now active for your reporting period.`
        : `${name} was not approved. Open My KPIs to see the reason and resubmit if appropriate.`,
      '/dashboard/me/kpi',
      approved ? 'kpi.proposal.approved' : 'kpi.proposal.rejected',
    );
  }

  async notifyAssignmentUpdated(
    assignment: KpiAssignment,
    statusChanged: boolean,
    managerChanged: boolean,
  ): Promise<void> {
    if (assignment.subjectType !== 'employee') return;
    if (statusChanged)
      await this.notifyEmployee(
        assignment,
        assignment.subjectId,
        'KPI assignment changed',
        `Your KPI assignment is now ${assignment.status}. Open My KPIs to review it.`,
        '/dashboard/me/kpi',
        `kpi.assignment.status.${assignment.status}`,
      );
    if (managerChanged && assignment.managerEmployeeId)
      await this.notifyEmployee(
        assignment,
        assignment.managerEmployeeId,
        'KPI review responsibility changed',
        'You are now responsible for reviewing an employee KPI assignment.',
        '/dashboard/kpi/assignments',
        'kpi.assignment.manager.changed',
      );
  }

  async notifyDefinitionPublished(
    companyId: number,
    versionId: number,
    name: string,
    employeeIds: number[],
  ): Promise<void> {
    await Promise.all(
      [...new Set(employeeIds)].map((employeeId) =>
        this.notifyEmployee(
          { id: versionId, companyId } as KpiAssignment,
          employeeId,
          'KPI definition published',
          `${name} has a published definition. Review your assigned KPI.`,
          '/dashboard/me/kpi',
          'kpi.definition.published',
        ),
      ),
    );
  }

  async notifyDefinitionArchived(
    companyId: number,
    definitionId: number,
    name: string,
    employeeIds: number[],
  ): Promise<void> {
    await Promise.all(
      [...new Set(employeeIds)].map((employeeId) =>
        this.notifyEmployee(
          { id: definitionId, companyId } as KpiAssignment,
          employeeId,
          'KPI definition archived',
          `${name} was archived. Your historical results remain available.`,
          '/dashboard/me/kpi',
          'kpi.definition.archived',
        ),
      ),
    );
  }

  private async notifyEmployee(
    assignment: KpiAssignment,
    employeeId: number,
    title: string,
    message: string,
    actionUrl: string,
    eventKey: string,
  ): Promise<void> {
    try {
      const employee = await this.employees.findOne({
        where: {
          id: employeeId,
          company_id: assignment.companyId,
          company_user: { status: 'active', company_id: assignment.companyId },
        },
      });
      if (!employee?.company_user_id) return;
      await this.notifications.createAndPush({
        company_id: assignment.companyId,
        receiver_company_user_id: employee.company_user_id,
        type: NotificationTypeEnum.GENERAL,
        category: NotificationCategoryEnum.HR,
        title,
        message,
        related_module: 'kpi',
        entity_type: 'kpi_assignment',
        entity_id: assignment.id,
        action_url: actionUrl,
        event_key: eventKey,
        dedupe_key: `${eventKey}:${assignment.id}:${employee.company_user_id}${
          eventKey.startsWith('kpi.proposal.')
            ? `:${assignment.proposalRevision ?? 1}`
            : ''
        }`,
        channels: allChannels,
      });
    } catch (error) {
      this.logger.error(
        `${eventKey} notification failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  async notify(
    assignment: KpiAssignment & {
      definitionVersion: KpiDefinitionVersion;
      period: KpiPeriod;
    },
  ): Promise<void> {
    if (assignment.subjectType !== 'employee') return;
    const recipients = [
      { employeeId: assignment.subjectId, manager: false },
      ...(assignment.managerEmployeeId &&
      assignment.managerEmployeeId !== assignment.subjectId
        ? [{ employeeId: assignment.managerEmployeeId, manager: true }]
        : []),
    ];
    await Promise.all(
      recipients.map(async ({ employeeId, manager }) => {
        try {
          const employee = await this.employees.findOne({
            where: {
              id: employeeId,
              company_id: assignment.companyId,
              company_user: {
                status: 'active',
                company_id: assignment.companyId,
              },
            },
          });
          if (!employee?.company_user_id) return;
          await this.notifications.createAndPush({
            company_id: assignment.companyId,
            receiver_company_user_id: employee.company_user_id,
            type: NotificationTypeEnum.KPI_ASSIGNED,
            category: NotificationCategoryEnum.HR,
            title: manager
              ? 'KPI assigned to your employee'
              : 'KPI assigned to you',
            message: manager
              ? `${assignment.definitionVersion.name} was assigned to your employee for ${assignment.period.label}. You are responsible for reviewing the submitted result.`
              : `${assignment.definitionVersion.name} has been assigned to you for ${assignment.period.label} (${assignment.period.startDate} to ${assignment.period.endDate}).`,
            related_module: 'kpi',
            entity_type: 'kpi_assignment',
            entity_id: assignment.id,
            action_url: manager
              ? '/dashboard/kpi/assignments'
              : `/dashboard/me/kpi/${assignment.id}`,
            event_key: 'kpi.assignment.created',
            dedupe_key: `kpi:assignment:created:${assignment.id}:${employee.company_user_id}`,
            channels: allChannels,
          });
        } catch (error) {
          // The assignment has committed. A notification outage must not make
          // the client retry a successful assignment and create a conflict.
          this.logger.error(
            `Assignment ${assignment.id} notification failed for employee ${employeeId}: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        }
      }),
    );
  }

  async notifyTargetRevision(
    assignment: KpiAssignment,
    revision: KpiTargetRevision,
  ): Promise<void> {
    if (assignment.subjectType !== 'employee') return;
    try {
      const employee = await this.employees.findOne({
        where: {
          id: assignment.subjectId,
          company_id: assignment.companyId,
          company_user: { status: 'active', company_id: assignment.companyId },
        },
      });
      if (!employee?.company_user_id) return;
      await this.notifications.createAndPush({
        company_id: assignment.companyId,
        receiver_company_user_id: employee.company_user_id,
        type: NotificationTypeEnum.KPI_TARGET_CHANGED,
        category: NotificationCategoryEnum.HR,
        title: 'Your KPI target changed',
        message: `Your KPI target was updated. Reason: ${revision.reason}. Open the assignment to review the new target.`,
        related_module: 'kpi',
        entity_type: 'kpi_assignment',
        entity_id: assignment.id,
        action_url: `/dashboard/me/kpi/${assignment.id}`,
        event_key: 'kpi.target.revised',
        dedupe_key: `kpi:target:revised:${assignment.id}:${revision.revision}:${employee.company_user_id}`,
        channels: allChannels,
      });
    } catch (error) {
      this.logger.error(
        `Target revision ${revision.id} notification failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
