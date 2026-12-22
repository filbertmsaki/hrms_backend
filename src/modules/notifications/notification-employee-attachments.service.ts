import { permissionNotBlockedSql } from '../../common/utils/permission.util';
import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  activeRoleAssignmentSql,
  companyWideRoleAssignmentSql,
} from '../../common/utils/access-grants.util';
import { FilesService } from '../files/files.service';
import { resolveMailRecipientSafetyConfigFromConfigService } from '../mail/mail-recipient-safety.util';
import { AppNotification } from './entities/app-notification.entity';
import { NotificationChannelEnum } from './enums/notification-channel.enum';
import type { CreateNotificationInput } from './notification-orchestrator.service';

export const EMPLOYEE_ATTACHMENT_PERMISSIONS = [
  'employees:read',
  'employees:update',
  'notifications:settings-update',
];
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

type SendableDocument = {
  member_id: number;
  email: string;
  file_url: string;
  original_file_name: string | null;
};
const fingerprint = (email: string) =>
  createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

@Injectable()
export class NotificationEmployeeAttachmentsService {
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly files: FilesService,
    private readonly config: ConfigService,
  ) {}

  private permittedRoute() {
    const safety = resolveMailRecipientSafetyConfigFromConfigService(
      this.config,
    );
    return safety.environment === 'production' && !safety.overrideEnabled;
  }

  async queue(
    companyId: number,
    senderId: number,
    employeeId: number,
    documentId: number,
    publish: (input: CreateNotificationInput) => Promise<unknown>,
  ) {
    const document = await this.authorizedDocument(
      companyId,
      senderId,
      employeeId,
      documentId,
    );
    if (!document)
      throw new NotFoundException(
        'An eligible employee document and verified recipient are required',
      );
    if (!this.permittedRoute())
      throw new ServiceUnavailableException(
        'Employee attachments require production email routing without recipient redirection',
      );
    const saved = await publish({
      company_id: companyId,
      sender_company_user_id: senderId,
      receiver_company_user_id: document.member_id,
      event_key: 'hr.employee.authorized_document_email',
      related_module: 'employees',
      entity_type: 'EMPLOYEE_DOCUMENT',
      entity_id: documentId,
      title: 'Your HR document',
      message: 'HR sent the attached document to your verified account email.',
      channels: [NotificationChannelEnum.EMAIL],
      use_company_smtp: true,
      expires_at: new Date(Date.now() + 24 * 60 * 60_000),
      dedupe_key: `document-email:${documentId}:${senderId}:${Math.floor(Date.now() / 600_000)}`,
      metadata: {
        employee_attachment_id: documentId,
        employee_attachment_owner: employeeId,
        employee_attachment_address: fingerprint(document.email),
      },
    });
    return { queued: !!saved };
  }

  async prepare(notification: AppNotification) {
    const id = notification.metadata?.employee_attachment_id;
    const employee = notification.metadata?.employee_attachment_owner;
    if (
      typeof id !== 'number' ||
      typeof employee !== 'number' ||
      !notification.sender_company_user_id ||
      !this.permittedRoute()
    )
      return null;
    const document = await this.authorizedDocument(
      notification.company_id,
      notification.sender_company_user_id,
      employee,
      id,
    );
    if (
      !document ||
      document.member_id !== notification.receiver_company_user_id ||
      fingerprint(document.email) !==
        notification.metadata?.employee_attachment_address
    )
      return null;
    const content = await this.files.readManagedFile(document.file_url);
    if (
      !content ||
      content.length > MAX_ATTACHMENT_BYTES ||
      content.subarray(0, 5).toString('ascii') !== '%PDF-'
    )
      return null;
    const filename = (document.original_file_name || 'hr-document.pdf')
      .replace(/[^\w.() -]/g, '_')
      .slice(-160);
    return {
      email: document.email,
      attachment: { filename, content, contentType: 'application/pdf' },
    };
  }

  private async authorizedDocument(
    companyId: number,
    senderId: number,
    employeeId: number,
    documentId: number,
  ) {
    const [document] = await this.database.query<SendableDocument[]>(
      `SELECT recipient.id member_id, u.email,
      d.file_url, d.original_file_name FROM employee_documents d
      JOIN employees e ON e.id = d.employee_id AND e.company_id = $1 AND e.employment_status = 'active'
      JOIN company_users recipient ON recipient.id = e.company_user_id AND recipient.company_id = e.company_id AND recipient.status = 'active'
      JOIN users u ON u.id = recipient.user_id AND u.status = 'active' AND u.is_email_verified AND u.email IS NOT NULL
      WHERE e.id = $2 AND d.id = $3 AND d.classification = 'PRIVATE' AND d.mime_type = 'application/pdf'
        AND d.file_size BETWEEN 1 AND $5 AND d.type IS DISTINCT FROM 'family_contact_support'
        AND left(COALESCE(d.notes, ''), 19) <> '[ARCHIVED_DOCUMENT]'
        AND (d.retention_until IS NULL OR d.retention_until > now())
        AND (SELECT count(DISTINCT p.name) FROM company_users sender
          JOIN users author ON author.id = sender.user_id AND author.status = 'active'
          JOIN company_user_roles ar ON ar.company_user_id = sender.id JOIN roles r ON r.id = ar.role_id
          JOIN permission_role link ON link."rolesId" = r.id JOIN permissions p ON p.id = link."permissionsId"
          WHERE sender.id = $4 AND sender.company_id = $1 AND sender.status = 'active' AND p.name = ANY($6::varchar[])
            AND ${permissionNotBlockedSql('sender.id', 'p.name')}
            AND ${activeRoleAssignmentSql('ar')} AND ${companyWideRoleAssignmentSql('ar', 'r')}) = cardinality($6::varchar[])`,
      [
        companyId,
        employeeId,
        documentId,
        senderId,
        MAX_ATTACHMENT_BYTES,
        EMPLOYEE_ATTACHMENT_PERMISSIONS,
      ],
    );
    return document ?? null;
  }
}
