import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailerService } from '@nestjs-modules/mailer';
import type { ISendMailOptions } from '@nestjs-modules/mailer';
import {
  LeaveCancelledEvent,
  LeaveApprovalRequiredEvent,
  LeaveApprovedEvent,
  LeaveRejectedEvent,
  LeaveReturnedForCorrectionEvent,
  LeaveSubmittedEvent,
  OffboardingApprovalReminderEvent,
  OffboardingApprovalRequiredEvent,
  OffboardingApprovedEvent,
  OffboardingRejectedEvent,
  OffboardingAssetOverdueEvent,
  OffboardingClearanceOverdueEvent,
  OffboardingClearanceRequiredEvent,
  OffboardingCompletedEvent,
  OffboardingSettlementOverdueEvent,
  OffboardingSubmittedEvent,
  OffboardingTaskAssignedEvent,
  OffboardingTaskOverdueEvent,
  OnboardingApprovalRequiredEvent,
  OnboardingApprovedEvent,
  OnboardingCompletedEvent,
  OnboardingRejectedEvent,
  OnboardingSubmittedEvent,
  OnboardingTaskAssignedEvent,
  EmployeeMovementApprovalRequiredEvent,
  EmployeeMovementApprovedEvent,
  EmployeeMovementRejectedEvent,
  EmployeeMovementAppliedEvent,
} from '../hr/notifications/events';
import type { SafeSendMailOptions } from './mail-recipient-safety.util';
import type { MailSendResult } from './mail-send-result.interface';
import { isEmployeeImportPlaceholderEmail } from '../users/employee-import-placeholder-email.util';
import { DataSource } from 'typeorm';
import { Company } from '../companies/entities/company.entity';
import { companyIssuer } from '../companies/company-issuer';
import { APP_NAME, APP_NAME_HTML } from '../../config/app-brand';

type MailRecipients = ISendMailOptions['to'];
type MailRecipient = string | { name?: string; address: string };

/**
 * Drops the placeholder addresses given to employees imported without an
 * email; undefined when no recipient is left.
 */
export function withoutPlaceholderRecipients(
  value: MailRecipients,
): MailRecipients {
  if (value === undefined || value === null) return undefined;
  const items: MailRecipient[] = Array.isArray(value) ? value : [value];
  const list = items.flatMap((item): MailRecipient[] =>
    typeof item === 'string'
      ? item
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
      : [item],
  );
  const kept = list.filter(
    (item) =>
      !isEmployeeImportPlaceholderEmail(
        typeof item === 'string'
          ? item.replace(/^.*<([^>]+)>\s*$/, '$1')
          : item.address,
      ),
  );
  if (!kept.length) return undefined;
  return kept.length === list.length ? value : (kept as MailRecipients);
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    private readonly mailerService: MailerService,
    private readonly configService: ConfigService,
    @Optional() private readonly dataSource?: DataSource,
  ) {}

  async sendPasswordResetEmail(
    to: string,
    name: string,
    resetLink: string,
    companyId?: number | null,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Reset your password',
        template: 'forgot-password',
        context: {
          name: name || 'User',
          resetLink,
          companyId,
          appName: APP_NAME,
          year: new Date().getFullYear(),
        },
      },
      'Auth.sendPasswordResetEmail',
    );
  }

  async sendPasswordChangedSuccessEmail(
    to: string,
    name: string,
    companyId?: number | null,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Your password was changed',
        template: 'password-changed',
        context: {
          name: name || 'User',
          changedAt: new Date().toLocaleString(),
          companyId,
          appName: APP_NAME,
          year: new Date().getFullYear(),
        },
      },
      'Auth.sendPasswordChangedSuccessEmail',
    );
  }

  async sendEmailVerification(
    to: string,
    name: string,
    verificationLink: string,
    companyId?: number | null,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Verify Your Email Address',
        template: 'verification-email',
        context: {
          name: name || 'User',
          verificationLink,
          companyId,
          appName: APP_NAME,
          supportEmail:
            this.configService.get<string>('SUPPORT_EMAIL') ??
            'support@yourapp.co.tz',
          year: new Date().getFullYear(),
        },
      },
      'Auth.sendEmailVerification',
    );
  }

  async sendWelcomeEmailAfterVerification(
    to: string,
    name: string,
    companyId?: number | null,
  ): Promise<MailSendResult> {
    try {
      return await this.sendMail(
        {
          to,
          subject: `Welcome to ${APP_NAME}`,
          template: 'welcome-after-verification',
          context: {
            name: name || 'User',
            companyId,
            appName: APP_NAME,
            year: new Date().getFullYear(),
            loginUrl: `${this.configService.get<string>(
              'APP_FRONTEND_URL',
            )!}/login`,
            supportEmail:
              this.configService.get<string>('SUPPORT_EMAIL') ??
              'support@yourdomain.com',
          },
        },
        'Auth.sendWelcomeEmailAfterVerification',
      );
    } catch (error) {
      this.logger.error(
        'Failed to send welcome email after verification',
        error instanceof Error ? error.stack : String(error),
      );
      throw error;
    }
  }

  async sendLeaveSubmittedNotification(
    to: string,
    approverName: string,
    event: LeaveSubmittedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Leave Request Pending Your Approval - ${event.employeeName}`,
        template: 'hr-leave-submitted',
        context: {
          ...this.baseCtx(),
          approverName,
          recipientEmail: to,
          ...event,
        },
      },
      'HrNotificationListener.sendLeaveSubmittedNotification',
    );
  }

  async sendLeaveApprovalRequiredNotification(
    to: string,
    approverName: string,
    event: LeaveApprovalRequiredEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Action Required: Leave Approval for ${event.employeeName}`,
        template: 'hr-leave-approval-required',
        context: {
          ...this.baseCtx(),
          approverName,
          recipientEmail: to,
          ...event,
        },
      },
      'HrNotificationListener.sendLeaveApprovalRequiredNotification',
    );
  }

  async sendLeaveApprovedNotification(
    to: string,
    event: LeaveApprovedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Your Leave Request Has Been Approved',
        template: 'hr-leave-approved',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendLeaveApprovedNotification',
    );
  }

  async sendLeaveRejectedNotification(
    to: string,
    event: LeaveRejectedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Your Leave Request Was Not Approved',
        template: 'hr-leave-rejected',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendLeaveRejectedNotification',
    );
  }

  async sendLeaveReturnedForCorrectionNotification(
    to: string,
    event: LeaveReturnedForCorrectionEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Your Leave Request Needs Correction',
        template: 'hr-leave-returned-for-correction',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendLeaveReturnedForCorrectionNotification',
    );
  }

  async sendLeaveCancelledNotification(
    to: string,
    approverName: string,
    event: LeaveCancelledEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Leave Request Cancelled - ${event.employeeName}`,
        template: 'hr-leave-cancelled',
        context: { ...this.baseCtx(), approverName, ...event },
      },
      'HrNotificationListener.sendLeaveCancelledNotification',
    );
  }

  /** Employment contract notices (signature requests, signing codes, reminders). */
  async sendContractNotice(
    to: string,
    notice: {
      subject: string;
      heading: string;
      recipientName: string;
      lines: string[];
      code?: string | null;
      actionPath?: string | null;
    },
  ): Promise<MailSendResult> {
    const ctx = this.baseCtx();
    const base = (
      this.configService.get<string>('APP_FRONTEND_URL') ?? ''
    ).replace(/\/$/, '');
    return this.sendMail(
      {
        to,
        subject: notice.subject,
        template: 'hr-contract-notice',
        context: {
          ...ctx,
          heading: notice.heading,
          recipientName: notice.recipientName,
          lines: notice.lines,
          code: notice.code ?? null,
          actionUrl: notice.actionPath ? `${base}${notice.actionPath}` : null,
        },
      },
      'EmploymentContracts.sendContractNotice',
    );
  }

  async sendEmployeeMovementApprovalRequiredNotification(
    to: string,
    approverName: string,
    event: EmployeeMovementApprovalRequiredEvent,
  ): Promise<MailSendResult> {
    const step = event.salaryApproval?.step.toLowerCase();
    let subject = `Action Required: Movement Approval for ${event.employeeName}`;
    if (event.salaryApproval?.escalatedToHr) {
      subject = `Blocked ${step} salary approval for ${event.employeeName} needs HR action`;
    } else if (step) {
      subject = `Salary adjustment awaiting ${step} approval for ${event.employeeName}`;
    }
    return this.sendMail(
      {
        to,
        subject,
        template: 'hr-employee-movement-approval-required',
        context: { ...this.baseCtx(), approverName, ...event },
      },
      'HrNotificationListener.sendEmployeeMovementApprovalRequiredNotification',
    );
  }

  async sendEmployeeMovementApprovedNotification(
    to: string,
    event: EmployeeMovementApprovedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Your Movement Request Has Been Approved - ${event.movementNo}`,
        template: 'hr-employee-movement-approved',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendEmployeeMovementApprovedNotification',
    );
  }

  async sendEmployeeMovementRejectedNotification(
    to: string,
    event: EmployeeMovementRejectedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Your Movement Request Was Not Approved - ${event.movementNo}`,
        template: 'hr-employee-movement-rejected',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendEmployeeMovementRejectedNotification',
    );
  }

  async sendEmployeeMovementAppliedNotification(
    to: string,
    event: EmployeeMovementAppliedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Your Movement Has Taken Effect - ${event.movementNo}`,
        template: 'hr-employee-movement-applied',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendEmployeeMovementAppliedNotification',
    );
  }

  async sendOnboardingSubmittedToEmployee(
    to: string,
    event: OnboardingSubmittedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Your Onboarding Has Started',
        template: 'hr-onboarding-submitted-employee',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOnboardingSubmittedToEmployee',
    );
  }

  async sendOnboardingSubmittedToApprover(
    to: string,
    approverName: string,
    event: OnboardingSubmittedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Onboarding Approval Required - ${event.employeeName}`,
        template: 'hr-onboarding-submitted-approver',
        context: { ...this.baseCtx(), approverName, ...event },
      },
      'HrNotificationListener.sendOnboardingSubmittedToApprover',
    );
  }

  async sendOnboardingApprovalRequiredNotification(
    to: string,
    approverName: string,
    event: OnboardingApprovalRequiredEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Action Required: Onboarding Approval for ${event.employeeName}`,
        template: 'hr-onboarding-approval-required',
        context: { ...this.baseCtx(), approverName, ...event },
      },
      'HrNotificationListener.sendOnboardingApprovalRequiredNotification',
    );
  }

  async sendOnboardingApprovedNotification(
    to: string,
    recipientName: string,
    event: OnboardingApprovedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Onboarding Approved - ${event.employeeName}`,
        template: 'hr-onboarding-approved',
        context: { ...this.baseCtx(), recipientName, ...event },
      },
      'HrNotificationListener.sendOnboardingApprovedNotification',
    );
  }

  async sendOnboardingRejectedNotification(
    to: string,
    event: OnboardingRejectedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Your Onboarding Request Was Not Approved',
        template: 'hr-onboarding-rejected',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOnboardingRejectedNotification',
    );
  }

  async sendOnboardingTaskAssignedNotification(
    to: string,
    event: OnboardingTaskAssignedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `New Onboarding Task Assigned - ${event.taskTitle}`,
        template: 'hr-onboarding-task-assigned',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOnboardingTaskAssignedNotification',
    );
  }

  async sendOnboardingCompletedNotification(
    to: string,
    recipientName: string,
    event: OnboardingCompletedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Onboarding Complete - ${event.employeeName}`,
        template: 'hr-onboarding-completed',
        context: { ...this.baseCtx(), recipientName, ...event },
      },
      'HrNotificationListener.sendOnboardingCompletedNotification',
    );
  }

  async sendOffboardingSubmittedToEmployee(
    to: string,
    event: OffboardingSubmittedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: 'Your Offboarding Process Has Started',
        template: 'hr-offboarding-submitted-employee',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOffboardingSubmittedToEmployee',
    );
  }

  async sendOffboardingSubmittedToApprover(
    to: string,
    approverName: string,
    event: OffboardingSubmittedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Offboarding Approval Required - ${event.employeeName}`,
        template: 'hr-offboarding-submitted-approver',
        context: { ...this.baseCtx(), approverName, ...event },
      },
      'HrNotificationListener.sendOffboardingSubmittedToApprover',
    );
  }

  async sendOffboardingApprovalRequiredNotification(
    to: string,
    approverName: string,
    event: OffboardingApprovalRequiredEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Action Required: Offboarding Approval for ${event.employeeName}`,
        template: 'hr-offboarding-approval-required',
        context: { ...this.baseCtx(), approverName, ...event },
      },
      'HrNotificationListener.sendOffboardingApprovalRequiredNotification',
    );
  }

  async sendOffboardingApprovedNotification(
    to: string,
    recipientName: string,
    event: OffboardingApprovedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Offboarding Approved - ${event.employeeName}`,
        template: 'hr-offboarding-approved',
        context: { ...this.baseCtx(), recipientName, ...event },
      },
      'HrNotificationListener.sendOffboardingApprovedNotification',
    );
  }

  async sendOffboardingRejectedNotification(
    to: string,
    recipientName: string,
    event: OffboardingRejectedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Offboarding Request Update - ${event.employeeName}`,
        template: 'hr-offboarding-rejected',
        context: { ...this.baseCtx(), recipientName, ...event },
      },
      'HrNotificationListener.sendOffboardingRejectedNotification',
    );
  }

  async sendOffboardingTaskAssignedNotification(
    to: string,
    event: OffboardingTaskAssignedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `New Offboarding Task Assigned - ${event.taskTitle}`,
        template: 'hr-offboarding-task-assigned',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOffboardingTaskAssignedNotification',
    );
  }

  async sendOffboardingTaskOverdueNotification(
    to: string,
    event: OffboardingTaskOverdueEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Overdue Offboarding Task - ${event.taskTitle}`,
        template: 'hr-offboarding-task-overdue',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOffboardingTaskOverdueNotification',
    );
  }

  async sendOffboardingApprovalReminderNotification(
    to: string,
    event: OffboardingApprovalReminderEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Offboarding Approval Reminder - ${event.employeeName}`,
        template: 'hr-offboarding-approval-reminder',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOffboardingApprovalReminderNotification',
    );
  }

  async sendOffboardingClearanceRequiredNotification(
    to: string,
    event: OffboardingClearanceRequiredEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Clearance Required: ${event.clearanceType} - ${event.employeeName}`,
        template: 'hr-offboarding-clearance-required',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOffboardingClearanceRequiredNotification',
    );
  }

  async sendOffboardingClearanceOverdueNotification(
    to: string,
    event: OffboardingClearanceOverdueEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Overdue Offboarding Clearance - ${event.clearanceType}`,
        template: 'hr-offboarding-clearance-overdue',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOffboardingClearanceOverdueNotification',
    );
  }

  async sendOffboardingAssetOverdueNotification(
    to: string,
    event: OffboardingAssetOverdueEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Overdue Offboarding Asset Return - ${event.assetLabel}`,
        template: 'hr-offboarding-asset-overdue',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOffboardingAssetOverdueNotification',
    );
  }

  async sendOffboardingSettlementOverdueNotification(
    to: string,
    event: OffboardingSettlementOverdueEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Overdue Offboarding Settlement - ${event.settlementTitle}`,
        template: 'hr-offboarding-settlement-overdue',
        context: { ...this.baseCtx(), ...event },
      },
      'HrNotificationListener.sendOffboardingSettlementOverdueNotification',
    );
  }

  async sendOffboardingCompletedNotification(
    to: string,
    recipientName: string,
    event: OffboardingCompletedEvent,
  ): Promise<MailSendResult> {
    return this.sendMail(
      {
        to,
        subject: `Offboarding Completed - ${event.employeeName}`,
        template: 'hr-offboarding-completed',
        context: { ...this.baseCtx(), recipientName, ...event },
      },
      'HrNotificationListener.sendOffboardingCompletedNotification',
    );
  }

  /**
   * Verifies the system-wide SMTP transport configured via MAIL_* env vars,
   * used as a fallback for companies that have not configured their own
   * scheduled-reporting SMTP profile.
   */
  async verifySystemSmtpConnection(): Promise<boolean> {
    return this.mailerService.verifyAllTransporters();
  }

  async sendSystemSmtpTestEmail(
    to: string,
    testedByLabel: string,
  ): Promise<MailSendResult & { accepted: string[]; rejected: string[] }> {
    const testedAt = new Date();
    const textBody = [
      'System SMTP Configuration Test Successful',
      '',
      `Application: ${APP_NAME}`,
      `Environment: ${this.configService.get<string>('APP_ENV') ?? this.configService.get<string>('NODE_ENV') ?? 'unknown'}`,
      `Tested By: ${testedByLabel}`,
      `Tested At: ${testedAt.toISOString()}`,
      `SMTP Host: ${this.configService.get<string>('MAIL_HOST') ?? 'unknown'}`,
    ].join('\n');
    const safeOptions: SafeSendMailOptions = {
      to,
      subject: 'System SMTP Test',
      text: textBody,
      // MailerService's template-compile plugin only skips itself when
      // `html` is present; without it, it tries (and fails) to resolve a Pug
      // template for a mail with no `template` option.
      html: textBody.replace(/\n/g, '<br/>'),
      mailSafetyContext: {
        sourceModule: 'MailService.sendSystemSmtpTestEmail',
      },
    };

    const result = (await this.mailerService.sendMail(safeOptions)) as
      | {
          messageId?: string;
          response?: string;
          accepted?: string[];
          rejected?: string[];
        }
      | undefined;

    return {
      messageId: result?.messageId ?? null,
      response: result?.response ?? null,
      accepted: result?.accepted ?? [],
      rejected: result?.rejected ?? [],
    };
  }

  /**
   * Sends a scheduled-report attachment through the system-wide SMTP
   * transport. Used when a company has not configured its own SMTP profile
   * for scheduled reporting.
   */
  async sendScheduledReportEmailViaSystemSmtp(options: {
    to: string;
    subject: string;
    html: string;
    attachmentFilename: string;
    attachmentBuffer: Buffer;
    attachmentMimeType: string;
  }): Promise<MailSendResult & { accepted: string[]; rejected: string[] }> {
    const safeOptions: SafeSendMailOptions = {
      to: options.to,
      subject: options.subject,
      html: options.html,
      attachments: [
        {
          filename: options.attachmentFilename,
          content: options.attachmentBuffer,
          contentType: options.attachmentMimeType,
        },
      ],
      mailSafetyContext: {
        sourceModule: 'ReportExecutionWorkerService.deliverByEmail.systemSmtp',
      },
    };

    const result = (await this.mailerService.sendMail(safeOptions)) as
      | {
          messageId?: string;
          response?: string;
          accepted?: string[];
          rejected?: string[];
        }
      | undefined;

    return {
      messageId: result?.messageId ?? null,
      response: result?.response ?? null,
      accepted: result?.accepted ?? [],
      rejected: result?.rejected ?? [],
    };
  }

  /**
   * Generic email channel for the notification-delivery pipeline. Unlike the
   * templated senders above, this has no fixed HR event shape — callers
   * supply their own subject/message/action link.
   */
  async sendSupportEscalationEmail(options: {
    to: string[];
    ticketId: string;
    summary: string;
    transcript: string;
    requesterEmail?: string | null;
    requesterName?: string | null;
  }): Promise<MailSendResult> {
    const requester =
      options.requesterName || options.requesterEmail || `${APP_NAME} user`;
    const subject = `${APP_NAME} support ticket ${options.ticketId}`;
    const text = [
      `Ticket: ${options.ticketId}`,
      `From: ${requester}${options.requesterEmail ? ` <${options.requesterEmail}>` : ''}`,
      '',
      'Summary',
      options.summary || '(no extra note)',
      '',
      'Chat',
      options.transcript || '(empty)',
    ].join('\n');
    const html = [
      `<p><strong>Ticket:</strong> ${options.ticketId}</p>`,
      `<p><strong>From:</strong> ${this.escapeHtml(requester)}${options.requesterEmail ? ` (${this.escapeHtml(options.requesterEmail)})` : ''}</p>`,
      `<p><strong>Summary</strong></p><p>${this.escapeHtml(options.summary || '(no extra note)')}</p>`,
      `<p><strong>Chat</strong></p><pre style="white-space:pre-wrap;font-family:inherit">${this.escapeHtml(options.transcript || '(empty)')}</pre>`,
    ].join('');

    return this.sendMail(
      {
        to: options.to.join(', '),
        subject,
        text,
        html,
      },
      'Support.escalate',
    );
  }

  /** Issued employee letter with its PDF attached (Employee Letters module). */
  async sendEmployeeLetterEmail(
    to: string,
    recipientName: string,
    companyName: string,
    referenceNo: string,
    letterLabel: string,
    pdfBuffer: Buffer,
  ): Promise<MailSendResult> {
    const name = this.escapeHtml(recipientName || 'Colleague');
    const company = this.escapeHtml(companyName);
    const label = this.escapeHtml(letterLabel);
    const reference = this.escapeHtml(referenceNo);
    const subject = `${letterLabel} (${referenceNo}) – ${companyName}`;
    return this.sendMail(
      {
        to,
        subject,
        text: [
          `Dear ${recipientName || 'Colleague'},`,
          '',
          `Please find attached your ${letterLabel.toLowerCase()} from ${companyName} (reference ${referenceNo}).`,
          'The QR code on the letter can be scanned to confirm it is genuine.',
          '',
          `Regards,`,
          `${companyName} Human Resources`,
        ].join('\n'),
        html: [
          `<p>Dear ${name},</p>`,
          `<p>Please find attached your ${label.toLowerCase()} from ${company} (reference <strong>${reference}</strong>).</p>`,
          '<p>The QR code on the letter can be scanned to confirm it is genuine.</p>',
          `<p>Regards,<br>${company} Human Resources</p>`,
        ].join(''),
        attachments: [
          {
            filename: `${referenceNo}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf',
          },
        ],
      },
      'EmployeeLetters.sendEmployeeLetterEmail',
    );
  }

  async sendGenericNotificationEmail(
    to: string,
    subject: string,
    message: string,
    actionUrl?: string | null,
    actionLabel = 'View details',
  ): Promise<MailSendResult> {
    const mail = this.renderGenericNotificationEmail(
      message,
      actionUrl,
      actionLabel,
    );
    const safeOptions: SafeSendMailOptions = {
      to,
      subject,
      ...mail,
      mailSafetyContext: {
        sourceModule: 'Notifications.sendGenericNotificationEmail',
      },
    };
    const result = (await this.mailerService.sendMail(safeOptions)) as
      | { messageId?: string; response?: string }
      | undefined;
    return {
      messageId: result?.messageId ?? null,
      response: result?.response ?? null,
    };
  }

  renderGenericNotificationEmail(
    message: string,
    actionUrl?: string | null,
    actionLabel = 'View details',
  ) {
    const resolvedActionUrl = this.resolveNotificationActionUrl(actionUrl);
    const safeMessage = this.escapeHtml(message).replace(/\r?\n/g, '<br>');
    const safeActionLabel = this.escapeHtml(actionLabel);
    return {
      html: `<p>${safeMessage}</p>${
        resolvedActionUrl
          ? `<p><a href="${this.escapeHtml(resolvedActionUrl)}">${safeActionLabel}</a></p>`
          : ''
      }`,
      text: resolvedActionUrl
        ? `${message}\n\n${actionLabel}: ${resolvedActionUrl}`
        : message,
    };
  }

  private resolveNotificationActionUrl(
    actionUrl?: string | null,
  ): string | null {
    const value = actionUrl?.trim();
    if (!value) return null;

    const frontendUrl = this.configService
      .get<string>('APP_FRONTEND_URL')
      ?.trim();
    if (!frontendUrl) return null;

    try {
      const resolved = /^https?:\/\//i.test(value)
        ? new URL(value)
        : new URL(
            `${frontendUrl.replace(/\/+$/, '')}/${value.replace(/^\/+/, '')}`,
          );
      return ['http:', 'https:'].includes(resolved.protocol)
        ? resolved.toString()
        : null;
    } catch {
      return null;
    }
  }

  private escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => {
      const entities: Record<string, string> = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      };
      return entities[character];
    });
  }

  private async sendMail(
    options: ISendMailOptions,
    sourceModule: string,
  ): Promise<MailSendResult> {
    const recipients = {
      to: withoutPlaceholderRecipients(options.to),
      cc: withoutPlaceholderRecipients(options.cc),
      bcc: withoutPlaceholderRecipients(options.bcc),
    };
    if (options.to && !recipients.to) {
      // Imported employees without an email have an unroutable placeholder.
      this.logger.log(
        `Email via ${sourceModule} skipped: the recipient has no email address yet.`,
      );
      return { messageId: null, response: null };
    }
    const context: Record<string, unknown> | undefined = options.context;
    const companyId = context?.companyId;
    const company =
      typeof companyId === 'number' && this.dataSource && options.template
        ? await this.dataSource
            .getRepository(Company)
            .findOneBy({ id: companyId })
        : null;
    const issuer = company
      ? companyIssuer(company.name, company.metadata)
      : null;
    const safeOptions: SafeSendMailOptions = {
      ...(options as SafeSendMailOptions),
      ...recipients,
      ...(context && {
        context: {
          ...context,
          issuerName: issuer?.legalName ?? APP_NAME,
          appName: APP_NAME,
          appNameHtml: APP_NAME_HTML,
          ...(issuer?.email && { supportEmail: issuer.email }),
        },
      }),
      mailSafetyContext: {
        sourceModule,
      },
    };

    const result = (await this.mailerService.sendMail(safeOptions)) as
      | { messageId?: string; response?: string }
      | undefined;

    if (result?.messageId || result?.response) {
      this.logger.log(
        `Email sent via ${sourceModule}. Message ID: ${result.messageId ?? 'n/a'}. Provider response: ${result.response ?? 'n/a'}.`,
      );
    }

    return {
      messageId: result?.messageId ?? null,
      response: result?.response ?? null,
    };
  }

  private baseCtx() {
    return {
      appName: APP_NAME,
      supportEmail:
        this.configService.get<string>('SUPPORT_EMAIL') ??
        'support@alliance.co.tz',
      year: new Date().getFullYear(),
    };
  }
}
