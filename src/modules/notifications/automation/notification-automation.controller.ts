import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';
import { DataSource } from 'typeorm';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { RequireCompanyWidePermissions } from '../../../common/authorization/company-action-policy';
import {
  EMPLOYEE_ATTACHMENT_PERMISSIONS,
  NotificationEmployeeAttachmentsService,
} from '../notification-employee-attachments.service';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { hasPermission } from '../../../common/utils/permission.util';
import { HrAccessService } from '../../hr/shared/hr-access.service';
import {
  TabularReportFormat,
  writeTabularReport,
} from '../../../common/utils/tabular-report';
import { NotificationsService } from '../notifications.service';
import {
  NotificationAutomationPolicyDto,
  UpdateNotificationAutomationPreferencesDto,
} from './notification-automation.dto';
import { NotificationAutomationSettingsService } from './notification-automation-settings.service';
import { NotificationBirthdaysService } from './notification-birthdays.service';
import { NotificationQueueMonitorService } from './notification-queue-monitor.service';
import {
  NotificationReportQuery,
  NotificationReportService,
} from './notification-report.service';

type CompanyRequest = Request & { user: AuthenticatedUser };
type HistoryRow = {
  occurrence_id: number;
  event_code: string;
  scheduled_at: Date;
  policy_version: number;
  state: string;
  channel: string | null;
  delivery_status: string | null;
  attempt_count: number | null;
  accepted_at: Date | null;
  delivered_at: Date | null;
};

@Controller('notifications/automation')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class NotificationAutomationController {
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    private readonly notifications: NotificationsService,
    private readonly settings: NotificationAutomationSettingsService,
    private readonly birthdays: NotificationBirthdaysService,
    private readonly reports: NotificationReportService,
    private readonly hrAccess: HrAccessService,
    private readonly queueMonitor: NotificationQueueMonitorService,
    private readonly employeeAttachments: NotificationEmployeeAttachmentsService,
  ) {}

  @Get('events')
  @Permissions('notifications:settings-read')
  events(@Req() req: CompanyRequest) {
    this.notifications.assertCompanyActor(req.user);
    return this.settings.listEvents();
  }

  @Get('policies')
  @Permissions('notifications:settings-read')
  policies(@Req() req: CompanyRequest) {
    const { companyId } = this.notifications.assertCompanyActor(req.user);
    return this.settings.list(companyId);
  }

  @Get('company-group/events')
  @Permissions('notifications:settings-read')
  groupEvents(@Req() req: CompanyRequest) {
    return this.settings.companyGroupEvents(
      this.notifications.assertCompanyActor(req.user).companyId,
    );
  }

  @Post('policies/:code/inherit')
  @Permissions('notifications:settings-update')
  inheritPolicy(
    @Req() req: CompanyRequest,
    @Param('code') code: string,
    @Body('version', ParseIntPipe) version: number,
  ) {
    return this.settings.inheritGroupPolicy(
      this.notifications.assertCompanyActor(req.user).companyId,
      code,
      version,
    );
  }

  @Get('group-report')
  groupReport(@Req() req: CompanyRequest) {
    const { companyId, companyMembershipId } =
      this.notifications.assertCompanyActor(req.user);
    return this.reports.groupSummary(companyId, companyMembershipId);
  }

  @Get('queue-health')
  @Permissions('notifications:delivery-logs-read')
  async queueHealth(@Req() req: CompanyRequest) {
    const actor = narrowActorToPermissions(req.user, [
      'notifications:delivery-logs-read',
    ]);
    const { companyId } = this.notifications.assertCompanyActor(actor);
    return this.hrAccess.hasCompanyScope(actor)
      ? this.queueMonitor.status(companyId)
      : null;
  }

  @Post('employee-documents/:employeeId/:documentId/email')
  @RequireCompanyWidePermissions()
  @Permissions(...EMPLOYEE_ATTACHMENT_PERMISSIONS)
  emailEmployeeDocument(
    @Req() req: CompanyRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('documentId', ParseIntPipe) documentId: number,
  ) {
    const { companyId, companyMembershipId } =
      this.notifications.assertCompanyActor(req.user);
    return this.employeeAttachments.queue(
      companyId,
      companyMembershipId,
      employeeId,
      documentId,
      (input) => this.notifications.createAndPush(input),
    );
  }

  @Patch('policies/:code')
  @Permissions('notifications:settings-update')
  updatePolicy(
    @Req() req: CompanyRequest,
    @Param('code') code: string,
    @Body() body: NotificationAutomationPolicyDto,
  ) {
    const { companyId, companyMembershipId } =
      this.notifications.assertCompanyActor(req.user);
    return this.settings.save(companyId, companyMembershipId, code, body);
  }

  @Get('policies/:code/versions')
  @Permissions('notifications:settings-read')
  versions(@Req() req: CompanyRequest, @Param('code') code: string) {
    const { companyId } = this.notifications.assertCompanyActor(req.user);
    return this.settings.history(companyId, code);
  }

  @Get('preferences')
  preferences(@Req() req: CompanyRequest) {
    const { companyId, companyMembershipId } =
      this.notifications.assertCompanyActor(req.user);
    return this.settings.preferences(companyId, companyMembershipId);
  }

  @Patch('preferences')
  updatePreferences(
    @Req() req: CompanyRequest,
    @Body() dto: UpdateNotificationAutomationPreferencesDto,
  ) {
    const { companyId, companyMembershipId } =
      this.notifications.assertCompanyActor(req.user);
    return this.settings.savePreferences(companyId, companyMembershipId, dto);
  }

  @Get('birthdays')
  calendar(@Req() req: CompanyRequest, @Query('days') rawDays?: string) {
    const { companyId, companyMembershipId } =
      this.notifications.assertCompanyActor(req.user);
    const days = Number(rawDays ?? 31);
    if (!Number.isInteger(days) || days < 1 || days > 62) {
      throw new BadRequestException(
        'Choose a calendar window from 1 to 62 days',
      );
    }
    return this.birthdays.calendar(companyId, companyMembershipId, days);
  }

  @Post('birthdays/:employeeId/greet')
  greet(
    @Req() req: CompanyRequest,
    @Param('employeeId', ParseIntPipe) employeeId: number,
  ) {
    const { companyId, companyMembershipId } =
      this.notifications.assertCompanyActor(req.user);
    return this.birthdays.greet(
      companyId,
      companyMembershipId,
      employeeId,
      (input, manager) => this.notifications.createAndPush(input, manager),
    );
  }

  @Get('birthdays/register')
  @Permissions('notifications:settings-read', 'employees:read')
  birthdayRegister(
    @Req() req: CompanyRequest,
    @Query('days') days?: string,
    @Query('department') department?: string,
  ) {
    return this.readBirthdayRegister(req.user, days, department);
  }

  @Get('birthdays/register/export')
  @Permissions(
    'notifications:settings-read',
    'employees:read',
    'reports:export',
  )
  async exportBirthdayRegister(
    @Req() req: CompanyRequest,
    @Res() response: Response,
    @Query('days') days?: string,
    @Query('department') department?: string,
    @Query('format') rawFormat?: string,
  ) {
    const format = rawFormat ?? 'csv';
    if (!['csv', 'xlsx', 'pdf'].includes(format))
      throw new BadRequestException('Choose CSV, Excel or PDF');
    const report = await this.readBirthdayRegister(
      req.user,
      days,
      department,
      true,
    );
    return writeTabularReport(
      response,
      {
        title: days ? 'Upcoming Birthdays' : 'Employee Birthday Register',
        columns: [
          { header: 'Employee', key: 'name', width: 34 },
          { header: 'Department', key: 'department', width: 28 },
          { header: 'Birthday (month-day)', key: 'month_day', width: 23 },
          { header: 'Next occurrence', key: 'upcoming', width: 22 },
        ],
        rows: report.employees,
      },
      format as TabularReportFormat,
      'birthday-register',
    );
  }

  private async readBirthdayRegister(
    actor: AuthenticatedUser,
    days?: string,
    department?: string,
    exporting = false,
  ) {
    const { companyId } = this.notifications.assertCompanyActor(actor);
    const daysValue = days === undefined ? null : Number(days);
    const departmentValue =
      department === undefined ? null : Number(department);
    if (
      (daysValue !== null &&
        (!Number.isInteger(daysValue) || daysValue < 1 || daysValue > 93)) ||
      (departmentValue !== null &&
        (!Number.isSafeInteger(departmentValue) || departmentValue < 1))
    ) {
      throw new BadRequestException(
        'Enter a valid department and a birthday window of 1 to 93 days',
      );
    }
    const permissions = ['notifications:settings-read', 'employees:read'];
    if (exporting) permissions.push('reports:export');
    const allowed = await this.hrAccess.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, permissions, true),
    );
    return this.birthdays.register(
      companyId,
      allowed,
      daysValue,
      departmentValue,
    );
  }

  @Get('history')
  @Permissions('notifications:delivery-logs-read')
  async history(
    @Req() req: CompanyRequest,
    @Query('event') event?: string,
    @Query('beforeId') beforeId?: string,
  ) {
    const { companyId } = this.notifications.assertCompanyActor(req.user);
    return this.listHistory(
      companyId,
      event,
      beforeId,
      await this.reportScope(req.user),
      100,
    );
  }

  @Get('summary')
  @Permissions('notifications:delivery-logs-read')
  async summary(@Req() req: CompanyRequest) {
    const { companyId } = this.notifications.assertCompanyActor(req.user);
    const allowed = await this.reportScope(req.user);
    const [occurrences, channels] = await Promise.all([
      this.database.query<{ state: string; count: number }[]>(
        `
        SELECT o.state, count(*)::int count FROM notification_occurrences o
        WHERE o.company_id = $1 AND ($2::int[] IS NULL OR EXISTS (
          SELECT 1 FROM employees e WHERE e.company_id = $1 AND o.recipient_company_id = $1
            AND e.company_user_id = o.member_id AND e.id = ANY($2::int[])
        )) GROUP BY o.state ORDER BY o.state
      `,
        [companyId, allowed],
      ),
      this.database.query<
        { channel: string; status: string; count: number; attempts: number }[]
      >(
        `
        SELECT d.channel, d.status, count(*)::int count, SUM(d.attempt_count)::int attempts
        FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
        WHERE n.company_id = $1 AND ($2::int[] IS NULL OR EXISTS (
          SELECT 1 FROM employees e WHERE e.company_id = $1 AND e.company_user_id = n.receiver_company_user_id
            AND e.id = ANY($2::int[])
        )) GROUP BY d.channel, d.status ORDER BY d.channel, d.status
      `,
        [companyId, allowed],
      ),
    ]);
    return { occurrences, channels };
  }

  @Get('history/export')
  @Permissions('notifications:delivery-logs-read', 'reports:export')
  async exportHistory(
    @Req() req: CompanyRequest,
    @Res() response: Response,
    @Query('event') event?: string,
    @Query('format') rawFormat?: string,
  ) {
    const { companyId } = this.notifications.assertCompanyActor(req.user);
    const format = rawFormat ?? 'csv';
    if (!['csv', 'xlsx', 'pdf'].includes(format))
      throw new BadRequestException('Choose CSV, Excel or PDF');
    const rows = await this.listHistory(
      companyId,
      event,
      undefined,
      await this.reportScope(req.user, true),
      format === 'pdf' ? 250 : 5000,
    );
    await writeTabularReport(
      response,
      {
        title: 'Notification Automation',
        columns: [
          { header: 'Occurrence', key: 'occurrence_id', width: 11 },
          { header: 'Event', key: 'event_code', width: 33 },
          { header: 'Scheduled (UTC)', key: 'scheduled_at', width: 26 },
          { header: 'Policy version', key: 'policy_version', width: 12 },
          { header: 'Occurrence status', key: 'state', width: 16 },
          { header: 'Channel', key: 'channel', width: 12 },
          { header: 'Delivery status', key: 'delivery_status', width: 20 },
          { header: 'Attempts', key: 'attempt_count', width: 8 },
          { header: 'Accepted (UTC)', key: 'accepted_at', width: 26 },
          { header: 'Delivered (UTC)', key: 'delivered_at', width: 26 },
        ],
        rows: rows.map((row) => ({
          ...row,
          scheduled_at: row.scheduled_at.toISOString(),
          accepted_at: row.accepted_at?.toISOString(),
          delivered_at: row.delivered_at?.toISOString(),
        })),
      },
      format as TabularReportFormat,
      'notification-automation',
    );
  }

  @Get('reports')
  @Permissions('notifications:delivery-logs-read')
  async report(
    @Req() req: CompanyRequest,
    @Query() query: NotificationReportQuery,
  ) {
    const { companyId } = this.notifications.assertCompanyActor(req.user);
    return this.reports.read(
      companyId,
      query,
      await this.reportScope(req.user),
      100,
      await this.smsLogReportScope(req.user),
    );
  }

  @Get('reports/export')
  @Permissions('notifications:delivery-logs-read', 'reports:export')
  async exportReport(
    @Req() req: CompanyRequest,
    @Res() response: Response,
    @Query() query: NotificationReportQuery,
  ) {
    const { companyId } = this.notifications.assertCompanyActor(req.user);
    const allowed = await this.reportScope(req.user, true);
    const format = query.format ?? 'csv';
    const limit = format === 'pdf' ? 1000 : 5000;
    const { rows, summary, smsCosts } = await this.reports.read(
      companyId,
      query,
      allowed,
      query.report === 'company-summary' ? 0 : limit,
      await this.smsLogReportScope(req.user, true),
    );
    if (query.report !== 'company-summary' && summary.rows > limit) {
      throw new BadRequestException(
        'Filter the notification report to narrow the export',
      );
    }
    await writeTabularReport(
      response,
      {
        title:
          query.report === 'company-summary'
            ? 'Company Notification Summary'
            : 'Notification Report',
        columns:
          query.report === 'company-summary'
            ? [
                { header: 'Measure', key: 'measure', width: 32 },
                { header: 'Count', key: 'count', width: 12 },
              ]
            : [
                { header: 'Notification', key: 'notification_id', width: 11 },
                { header: 'Occurrence', key: 'occurrence_id', width: 11 },
                { header: 'Recorded (UTC)', key: 'recorded_at', width: 25 },
                { header: 'Event', key: 'event', width: 30 },
                { header: 'Channel', key: 'channel', width: 10 },
                { header: 'Status', key: 'status', width: 16 },
                { header: 'Attempts', key: 'attempts', width: 8 },
                { header: 'Provider', key: 'provider', width: 12 },
                { header: 'SMS segments', key: 'sms_segments', width: 9 },
                {
                  header: 'Estimated SMS cost',
                  key: 'sms_estimated_cost',
                  width: 14,
                },
                { header: 'Currency', key: 'sms_cost_currency', width: 8 },
              ],
        rows:
          query.report === 'company-summary'
            ? [
                ...Object.entries(summary).map(([key, count]) => ({
                  measure: key.replace(/_/g, ' '),
                  count,
                })),
                ...smsCosts.map((cost) => ({
                  measure: `Estimated SMS cost (${cost.currency})`,
                  count: cost.estimated,
                })),
              ]
            : rows.map((row) => ({
                ...row,
                recorded_at: row.recorded_at.toISOString(),
              })),
      },
      format,
      'notification-report',
    );
  }

  @Post('occurrences/:id/cancel')
  @Permissions('notifications:settings-update')
  async cancel(
    @Req() req: CompanyRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const { companyId, companyMembershipId } =
      this.notifications.assertCompanyActor(req.user);
    const [row] = await this.database.query<{ id: number }[]>(
      `
      WITH changed AS (
        UPDATE notification_occurrences SET state = 'CANCELLED', cancelled_at = now(),
          cancellation_reason = 'Cancelled by an authorized company operator', cancelled_by = $3
        WHERE id = $1 AND company_id = $2 AND state IN ('PENDING', 'QUEUED')
          AND NOT EXISTS (
            SELECT 1 FROM notification_deliveries d WHERE d.notification_id = notification_occurrences.notification_id
              AND d.status IN ('SENDING', 'ACCEPTED', 'DELIVERED', 'UNKNOWN')
          )
        RETURNING id
      ) SELECT id FROM changed
    `,
      [id, companyId, companyMembershipId],
    );
    return { cancelled: !!row };
  }

  private reportScope(actor: AuthenticatedUser, exporting = false) {
    const permissions = ['notifications:delivery-logs-read'];
    if (exporting) permissions.push('reports:export');
    return this.hrAccess.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, permissions, true),
    );
  }

  private smsLogReportScope(actor: AuthenticatedUser, exporting = false) {
    if (!hasPermission(actor.permissions, 'sms:logs-read')) return undefined;
    const permissions = ['notifications:delivery-logs-read', 'sms:logs-read'];
    if (exporting) permissions.push('reports:export');
    return this.hrAccess.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, permissions, true),
    );
  }

  private listHistory(
    companyId: number,
    event: string | undefined,
    before: string | undefined,
    allowed: number[] | null,
    limit: number,
  ) {
    const beforeId = before === undefined ? null : Number(before);
    if (
      beforeId !== null &&
      (!Number.isSafeInteger(beforeId) || beforeId < 1)
    ) {
      throw new BadRequestException('Invalid history cursor');
    }
    return this.database.query<HistoryRow[]>(
      `
      WITH page AS (
        SELECT o.* FROM notification_occurrences o
        WHERE o.company_id = $1 AND ($2::varchar IS NULL OR o.event_code = $2)
          AND ($3::int IS NULL OR o.id < $3)
          AND ($4::int[] IS NULL OR EXISTS (
            SELECT 1 FROM employees e WHERE e.company_id = $1 AND o.recipient_company_id = $1
              AND e.company_user_id = o.member_id AND e.id = ANY($4::int[])
          )) ORDER BY o.id DESC LIMIT $5
      )
      SELECT p.id occurrence_id, p.event_code, p.scheduled_at, p.policy_version, p.state,
        d.channel, d.status delivery_status, d.attempt_count, d.accepted_at, d.delivered_at
      FROM page p LEFT JOIN notification_deliveries d ON d.notification_id = p.notification_id
      ORDER BY p.id DESC, d.channel
    `,
      [companyId, event ?? null, beforeId, allowed, limit],
    );
  }
}
