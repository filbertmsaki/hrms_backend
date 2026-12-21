import { NotificationsService } from '../../notifications/notifications.service';
import { Repository } from 'typeorm';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { NotificationQueueService } from '../../notifications/notification-queue.service';
import { SmsNotificationManagementService } from '../../sms/sms-notification-management.service';
import { HrInAppNotificationListener } from './hr-in-app-notification.listener';
import { ConfigService } from '@nestjs/config';
import { ActionItemIssueReportedEvent } from './events/action-item.events';
import {
  EmployeeInvitationAcceptedEvent,
  LeaveSubmittedEvent,
  OffboardingAssetOverdueEvent,
  OffboardingSettlementOverdueEvent,
  OffboardingTaskAssignedEvent,
  OnboardingApprovalReminderEvent,
  OnboardingCancelledEvent,
  OnboardingDocumentReminderEvent,
  OnboardingTaskAssignedEvent,
  OnboardingTaskCompletedEvent,
  OnboardingActivationReadyEvent,
  OnboardingWorkspaceNoteEvent,
  OffboardingTaskCompletedEvent,
} from './events';
import type { ActionItemsService } from '../action-inbox/action-items.service';

describe('HrInAppNotificationListener', () => {
  let listener: HrInAppNotificationListener;
  let companyUserRepository: { manager: { query: jest.Mock } };
  let notificationsService: {
    createAndPush: jest.Mock;
    createAndPushMany: jest.Mock;
  };
  let actionItemsService: {
    upsertOpen: jest.Mock;
    completeAllOpenForEntity: jest.Mock;
  };
  let smsNotificationManagementService: {
    sendConfiguredNotification: jest.Mock;
  };
  let notificationQueueService: {
    enqueueSmsConfiguredNotification: jest.Mock;
  };

  beforeEach(() => {
    companyUserRepository = {
      manager: { query: jest.fn().mockResolvedValue([]) },
    };
    notificationsService = {
      createAndPush: jest.fn().mockResolvedValue(undefined),
      createAndPushMany: jest.fn().mockResolvedValue(undefined),
    };
    actionItemsService = {
      upsertOpen: jest.fn().mockResolvedValue(undefined),
      completeAllOpenForEntity: jest.fn().mockResolvedValue(undefined),
    };
    smsNotificationManagementService = {
      sendConfiguredNotification: jest.fn(),
    };
    notificationQueueService = {
      enqueueSmsConfiguredNotification: jest.fn().mockResolvedValue(undefined),
    };

    listener = new HrInAppNotificationListener(
      notificationsService as unknown as NotificationsService,
      actionItemsService as unknown as ActionItemsService,
      smsNotificationManagementService as unknown as SmsNotificationManagementService,
      notificationQueueService as unknown as NotificationQueueService,
      companyUserRepository as unknown as Repository<CompanyUser>,
      new ConfigService({ APP_FRONTEND_URL: 'http://localhost:5173' }),
    );
  });

  it.each([false, true])(
    'scopes handoff notifications to HR and employee visibility %s',
    async (employeeVisible) => {
      companyUserRepository.manager.query.mockResolvedValue([
        { id: 40 },
        { id: 40 },
        { id: 41 },
      ]);
      await listener.onOnboardingWorkspaceNote(
        new OnboardingWorkspaceNoteEvent(
          3,
          7,
          12,
          'signed employment contract',
          41,
          50,
          employeeVisible,
        ),
      );
      const recipients = notificationsService.createAndPush.mock.calls.map(
        ([notification]) => notification.receiver_company_user_id,
      );
      expect(recipients).toEqual(employeeVisible ? [40, 50] : [40]);
      expect(notificationsService.createAndPush).toHaveBeenCalledWith(
        expect.objectContaining({
          receiver_company_user_id: 40,
          dedupe_key: 'onboarding:workspace-note:12:40',
          action_url:
            '/dashboard/employees/onboarding?request_id=7&handoff=signed%20employment%20contract',
        }),
      );
      if (employeeVisible)
        expect(notificationsService.createAndPush).toHaveBeenCalledWith(
          expect.objectContaining({
            receiver_company_user_id: 50,
            action_url: '/dashboard/me/onboarding',
          }),
        );
    },
  );

  it('sends HR a stable deduplicated readiness alert with a link to the employee workflow', async () => {
    companyUserRepository.manager.query.mockResolvedValue([
      { id: 40 },
      { id: 40 },
      { id: 41 },
    ]);
    await listener.onOnboardingActivationReady(
      new OnboardingActivationReadyEvent(3, 7, 'ONB-7', 'Amina Ali'),
    );
    expect(companyUserRepository.manager.query).toHaveBeenCalledWith(
      expect.stringContaining("membership.status='active'"),
      [3, 'hr_notifications:receive'],
    );
    expect(notificationsService.createAndPush).toHaveBeenCalledTimes(2);
    expect(notificationsService.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 3,
        receiver_company_user_id: 40,
        dedupe_key: 'onboarding:activation-ready:7:40',
        action_url: '/dashboard/employees/onboarding?tab=requests&request_id=7',
      }),
    );
  });

  it('propagates readiness delivery failures so the scheduled check retries', async () => {
    companyUserRepository.manager.query.mockResolvedValue([{ id: 40 }]);
    notificationsService.createAndPush.mockRejectedValueOnce(
      new Error('Delivery unavailable'),
    );
    await expect(
      listener.onOnboardingActivationReady(
        new OnboardingActivationReadyEvent(3, 7, 'ONB-7', 'Amina Ali'),
      ),
    ).rejects.toThrow('Delivery unavailable');
  });

  it('notifies company HR on onboarding completion without duplicating the creator or employee', async () => {
    companyUserRepository.manager.query.mockResolvedValue([
      { id: 44 },
      { id: 55 },
      { id: 66 },
    ]);
    await listener.onOnboardingTaskCompleted(
      new OnboardingTaskCompletedEvent(
        10,
        100,
        200,
        'Issue laptop',
        'Amina John',
        77,
        'IT officer',
        55,
        44,
      ),
    );
    expect(companyUserRepository.manager.query).toHaveBeenCalledWith(
      expect.stringContaining("assignment.scope_type = 'company'"),
      [10, 'hr_notifications:receive'],
    );
    expect(notificationsService.createAndPush).toHaveBeenCalledTimes(3);
    for (const recipient of [44, 55, 66]) {
      expect(notificationsService.createAndPush).toHaveBeenCalledWith(
        expect.objectContaining({
          receiver_company_user_id: recipient,
          message: 'IT officer completed "Issue laptop" for Amina John.',
          dedupe_key: `onboarding:task-completed:200:${recipient}`,
        }),
      );
    }
  });

  it('notifies pending participants and closes request and task actions on cancellation', async () => {
    await listener.onOnboardingCancelled(
      new OnboardingCancelledEvent(
        10,
        55,
        'ONB-1',
        'Asha Juma',
        'Role closed',
        90,
        [21, 33],
        [301, 302],
        'https://app/dashboard/employees/onboarding?request_id=55',
      ),
    );
    expect(notificationsService.createAndPush).toHaveBeenCalledTimes(2);
    for (const recipient of [21, 33]) {
      expect(notificationsService.createAndPush).toHaveBeenCalledWith(
        expect.objectContaining({
          receiver_company_user_id: recipient,
          type: 'ONBOARDING_CANCELLED',
          message: "Asha Juma's onboarding was cancelled: Role closed",
          dedupe_key: `onboarding:cancelled:55:${recipient}`,
        }),
      );
    }
    expect(actionItemsService.completeAllOpenForEntity).toHaveBeenCalledWith(
      10,
      'onboarding',
      'ONBOARDING_REQUEST',
      55,
    );
    for (const taskId of [301, 302]) {
      expect(actionItemsService.completeAllOpenForEntity).toHaveBeenCalledWith(
        10,
        'onboarding',
        'ONBOARDING_TASK',
        taskId,
      );
    }
  });

  it('notifies each HR recipient and closes assigned actions after offboarding completion', async () => {
    companyUserRepository.manager.query.mockResolvedValue([
      { id: 44 },
      { id: 44 },
      { id: 66 },
    ]);
    await listener.onOffboardingTaskCompleted(
      new OffboardingTaskCompletedEvent(
        10,
        100,
        200,
        'Return laptop',
        'Amina John',
        77,
        'IT officer',
      ),
    );
    expect(actionItemsService.completeAllOpenForEntity).toHaveBeenCalledWith(
      10,
      'offboarding',
      'OFFBOARDING_TASK',
      200,
    );
    expect(notificationsService.createAndPush).toHaveBeenCalledTimes(2);
    for (const recipient of [44, 66]) {
      expect(notificationsService.createAndPush).toHaveBeenCalledWith(
        expect.objectContaining({
          company_id: 10,
          receiver_company_user_id: recipient,
          type: 'OFFBOARDING_TASK_COMPLETED',
          message: 'IT officer completed "Return laptop" for Amina John.',
          dedupe_key: `offboarding:task-completed:200:${recipient}`,
        }),
      );
    }
  });

  it('does not notify unrelated users when no HR memberships exist', async () => {
    await listener.onOffboardingTaskCompleted(
      new OffboardingTaskCompletedEvent(
        10,
        100,
        200,
        'Return laptop',
        'Amina John',
        77,
        'IT officer',
      ),
    );
    expect(notificationsService.createAndPush).not.toHaveBeenCalled();
  });

  it('creates approver and employee in-app notifications for leave submission', async () => {
    const event = new LeaveSubmittedEvent(
      10,
      'Amina John',
      'amina@example.com',
      'Annual Leave',
      '2026-07-20',
      '2026-07-24',
      5,
      'Family travel',
      [{ companyUserId: 44, name: 'Manager', email: 'manager@example.com' }],
      'http://localhost:5173/dashboard/leave-management/requests?highlight=99',
      99,
      33,
      55,
    );

    await listener.onLeaveSubmitted(event);

    expect(notificationsService.createAndPush).toHaveBeenCalledTimes(2);
    expect(notificationsService.createAndPush).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        company_id: 10,
        sender_company_user_id: 33,
        receiver_company_user_id: 44,
        entity_id: 99,
        action_url: '/dashboard/leave-management/requests?highlight=99',
        dedupe_key: 'leave:submitted:approver:99:1:44',
      }),
    );
    expect(notificationsService.createAndPush).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        company_id: 10,
        sender_company_user_id: 33,
        receiver_company_user_id: 55,
        entity_id: 99,
        dedupe_key: 'leave:submitted:employee:99:1:55',
      }),
    );
  });

  it('alerts company HR about a reported issue without closing the assigned action', async () => {
    companyUserRepository.manager.query.mockResolvedValue([
      { id: 44 },
      { id: 66 },
    ]);
    await listener.onActionItemIssueReported(
      new ActionItemIssueReportedEvent(
        10,
        1,
        'Provide laptop',
        'No laptops in stock',
        90,
        'IT officer',
        'onboarding',
        'ONBOARDING_TASK',
        '20',
        '/dashboard/employees/onboarding?tab=requests&request_id=55',
        'comment-1',
      ),
    );
    expect(notificationsService.createAndPush).toHaveBeenCalledTimes(2);
    expect(notificationsService.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({
        receiver_company_user_id: 44,
        message:
          'IT officer reported an issue with "Provide laptop": No laptops in stock',
        dedupe_key: 'action-item:issue:comment-1:44',
      }),
    );
    expect(actionItemsService.completeAllOpenForEntity).not.toHaveBeenCalled();
  });

  it('creates reminder notifications for each stale onboarding approver', async () => {
    const event = new OnboardingApprovalReminderEvent(
      22,
      301,
      401,
      2,
      'Neema David',
      [91, 92],
    );

    await listener.onOnboardingApprovalReminder(event);

    expect(notificationsService.createAndPush).toHaveBeenCalledTimes(2);
    expect(notificationsService.createAndPush).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        company_id: 22,
        receiver_company_user_id: 91,
        entity_id: 401,
      }),
    );
    expect(notificationsService.createAndPush).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        company_id: 22,
        receiver_company_user_id: 92,
        entity_id: 401,
      }),
    );
  });

  it('delivers candidate document reminders in app and by email with a dedupe key', async () => {
    await listener.onOnboardingDocumentReminder(
      new OnboardingDocumentReminderEvent(
        22,
        301,
        'ONB-301',
        'Neema David',
        91,
        ['identity_document'],
      ),
    );

    expect(notificationsService.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 22,
        receiver_company_user_id: 91,
        type: 'ONBOARDING_DOCUMENT_REMINDER',
        channels: ['IN_APP', 'EMAIL'],
        entity_type: 'ONBOARDING_REQUEST',
        entity_id: 301,
        dedupe_key: expect.stringMatching(
          /^onboarding:document-reminder:301:91:/,
        ),
      }),
    );
  });

  it('creates in-app notifications for overdue offboarding asset returns', async () => {
    const event = new OffboardingAssetOverdueEvent(
      10,
      99,
      501,
      'Dell Latitude 5440',
      'Amina John',
      44,
      'John HR',
      'john@example.com',
      new Date('2026-08-01T09:00:00.000Z'),
      '2026-08-05',
      '/offboarding/99/assets',
    );

    await listener.onOffboardingAssetOverdue(event);

    expect(notificationsService.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 10,
        receiver_company_user_id: 44,
        type: 'OFFBOARDING_ASSET_OVERDUE',
        entity_type: 'OFFBOARDING_ASSET_RETURN',
        entity_id: 501,
        action_url: '/offboarding/99/assets',
      }),
    );
  });

  it('creates in-app notifications for overdue offboarding settlement items', async () => {
    const event = new OffboardingSettlementOverdueEvent(
      10,
      99,
      601,
      'Laptop replacement deduction',
      'Amina John',
      55,
      'Jane Finance',
      'finance@example.com',
      new Date('2026-08-02T09:00:00.000Z'),
      '2026-08-05',
      '/offboarding/99/settlements',
    );

    await listener.onOffboardingSettlementOverdue(event);

    expect(notificationsService.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 10,
        receiver_company_user_id: 55,
        type: 'OFFBOARDING_SETTLEMENT_OVERDUE',
        entity_type: 'OFFBOARDING_SETTLEMENT_ITEM',
        entity_id: 601,
        action_url: '/offboarding/99/settlements',
      }),
    );
  });

  it('creates an action item and sends onboarding assignments through every supported channel', async () => {
    const event = new OnboardingTaskAssignedEvent(
      'Neema Manager',
      'neema@example.com',
      'Amina John',
      'Prepare laptop',
      'Install required tools',
      new Date('2026-06-25T09:00:00.000Z'),
      'http://localhost:5173/dashboard/me/requests/actions',
      1,
      15,
      20,
      30,
      40,
      'ONB-TASK-001',
    );

    await listener.onOnboardingTaskAssigned(event);

    expect(actionItemsService.upsertOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        assigneeCompanyUserId: 30,
        sourceEntityType: 'ONBOARDING_TASK',
        sourceEntityId: 20,
        title: 'Prepare laptop',
      }),
    );
    expect(notificationsService.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({
        receiver_company_user_id: 30,
        type: 'ONBOARDING_TASK_ASSIGNED',
        action_url: '/dashboard/me/requests/actions',
        channels: ['IN_APP', 'EMAIL', 'SMS', 'PUSH'],
      }),
    );
  });

  it('notifies an individual offboarding task assignee through every enabled channel', async () => {
    await listener.onOffboardingTaskAssigned(
      new OffboardingTaskAssignedEvent(
        'Amina John',
        'amina@example.com',
        'Bosco Richard',
        'Return company laptop',
        'Return the laptop and charger',
        new Date('2026-10-31T09:00:00.000Z'),
        '2026-10-31',
        'https://hrms.example.com/offboarding/15/tasks',
        1,
        15,
        20,
        30,
        40,
      ),
    );

    expect(notificationsService.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({
        receiver_company_user_id: 30,
        type: 'OFFBOARDING_TASK_ASSIGNED',
        channels: ['IN_APP', 'EMAIL', 'SMS', 'PUSH'],
      }),
    );
  });

  it('notifies the invitation owner in-app and by email when an invitee accepts', async () => {
    await listener.onEmployeeInvitationAccepted(
      new EmployeeInvitationAcceptedEvent(
        10,
        44,
        91,
        'AICL/091',
        'Amina Moshi',
        20,
        'http://localhost:5173/dashboard/employees/profile/AICL%2F091',
      ),
    );

    expect(notificationsService.createAndPush).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 10,
        receiver_company_user_id: 20,
        type: 'EMPLOYEE_INVITATION_ACCEPTED',
        title: 'Invitation Accepted',
        message:
          'Amina Moshi accepted your invitation and has started onboarding.',
        entity_type: 'EMPLOYEE',
        entity_id: 91,
        action_url: '/dashboard/employees/profile/AICL%2F091',
        dedupe_key: 'employee-invitation:accepted:44:20',
        channels: ['IN_APP', 'EMAIL'],
      }),
    );
  });

  it('skips the acceptance notification when the invitation has no owner', async () => {
    await listener.onEmployeeInvitationAccepted(
      new EmployeeInvitationAcceptedEvent(10, 44, 91, null, 'A B', null, null),
    );
    expect(notificationsService.createAndPush).not.toHaveBeenCalled();
  });
});
