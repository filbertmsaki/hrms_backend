import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Response } from 'express';
import PDFDocument from 'pdfkit';
import {
  Permissions,
  PermissionsAny,
} from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { reportCsv, reportPdf, reportXlsx } from '../kpi/kpi-report-export';
import type { KpiReportDocument } from '../kpi/kpi-report.service';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import {
  TrainingAssignmentDto,
  TrainingBudgetDto,
  TrainingCalendarDto,
  TrainingCertificateDto,
  TrainingCredentialReviewDto,
  TrainingGapDecisionDto,
  TrainingParticipantDecisionDto,
  TrainingProgramDto,
  TrainingProviderDto,
  TrainingSessionDecisionDto,
  TrainingSessionDto,
} from './training.dto';
import { TrainingService } from './training.service';

type Authed = { user: AuthenticatedUser };
const management = [
  'training:manage',
  'training:approve',
  'training:verify',
  'training:read-feedback',
  'training:certify',
  'training:budget',
  'training:export',
];

@Controller('hr/training')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class TrainingController {
  constructor(private readonly service: TrainingService) {}

  @Get('configuration')
  @PermissionsAny(...management, 'training:configure')
  configuration(@Req() req: Authed) {
    return this.service.configuration(req.user);
  }

  @Post('providers')
  @Permissions('training:configure')
  createProvider(@Req() req: Authed, @Body() dto: TrainingProviderDto) {
    return this.service.createProvider(req.user, dto);
  }

  @Post('programs')
  @Permissions('training:configure')
  createProgram(@Req() req: Authed, @Body() dto: TrainingProgramDto) {
    return this.service.createProgram(req.user, dto);
  }

  @Post('budgets')
  @Permissions('training:budget')
  createBudget(@Req() req: Authed, @Body() dto: TrainingBudgetDto) {
    return this.service.createBudget(req.user, dto);
  }

  @Get('calendar')
  @PermissionsAny(...management)
  calendar(@Req() req: Authed, @Query() filters: TrainingCalendarDto) {
    if (filters.page !== undefined || filters.pageSize !== undefined)
      return this.service.calendarPage(req.user, true, filters);
    return this.service.calendar(
      req.user,
      true,
      filters.from,
      filters.to,
      filters,
    );
  }

  @Get('my-calendar')
  @Permissions('training:own')
  mine(@Req() req: Authed, @Query() filters: TrainingCalendarDto) {
    if (filters.page !== undefined || filters.pageSize !== undefined)
      return this.service.calendarPage(req.user, false, filters);
    return this.service.calendar(
      req.user,
      false,
      filters.from,
      filters.to,
      filters,
    );
  }
  @Get('needs')
  @Permissions('training:manage')
  needs(@Req() req: Authed) {
    return this.service.needs(req.user, false);
  }

  @Post('needs/decisions')
  @Permissions('training:manage')
  decideGap(@Req() req: Authed, @Body() dto: TrainingGapDecisionDto) {
    return this.service.decideGap(req.user, dto);
  }

  @Get('my-needs')
  @Permissions('training:own')
  myNeeds(@Req() req: Authed) {
    return this.service.needs(req.user, true);
  }

  @Get('my-history')
  @Permissions('training:own')
  myHistory(@Req() req: Authed) {
    return this.service.employeeHistory(req.user);
  }

  @Get('employees/:id/history')
  @Permissions('training:manage')
  employeeHistory(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.service.employeeHistory(req.user, id);
  }

  @Get('my-credentials')
  @Permissions('training:own')
  myCredentials(@Req() req: Authed) {
    return this.service.credentials(req.user);
  }

  @Get('employees/:id/credentials')
  @Permissions('training:certify')
  employeeCredentials(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.service.credentials(req.user, id);
  }

  @Post('employees/:id/credentials/:qualificationId/reviews')
  @Permissions('training:certify')
  reviewCredential(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Param('qualificationId', ParseIntPipe) qualificationId: number,
    @Body() dto: TrainingCredentialReviewDto,
  ) {
    return this.service.reviewCredential(req.user, id, qualificationId, dto);
  }

  @Get('report/:format')
  @Permissions('training:export')
  async report(
    @Req() req: Authed,
    @Query() filters: TrainingCalendarDto,
    @Param('format') format: string,
    @Res() res: Response,
  ) {
    if (!['json', 'csv', 'xlsx', 'pdf'].includes(format))
      throw new NotFoundException('Report format not found.');
    const variant = filters.report ?? 'register';
    const rows =
      variant === 'compliance'
        ? []
        : await this.service.calendar(
            req.user,
            true,
            filters.from,
            filters.to,
            filters,
            true,
          );
    const report: KpiReportDocument = {
      kind: 'hr',
      title: 'Training and certification register',
      company: String(req.user.companyId),
      generatedAt: new Date().toISOString(),
      period: `${filters.from} to ${filters.to}`,
      filters: { ...filters },
      page: 1,
      pageSize: rows.length,
      summary: [`${rows.length} training sessions`],
      limitations: [],
      sections: [
        {
          title: 'Training sessions',
          columns: [
            'Session',
            'Program',
            'Date',
            'Status',
            'Capacity',
            'Participants',
            'Completed',
          ],
          rows: rows.map((row) => ({
            Session: row.id,
            Program: row.program?.title ?? null,
            Date: payrollBusinessDate(row.startsAt),
            Status: row.status,
            Capacity: row.capacity,
            Participants: row.metrics.participants,
            Completed: row.metrics.completed,
          })),
        },
        {
          title: 'Participants and certificates',
          columns: [
            'Session',
            'Employee',
            'Outcome',
            'Certificate',
            'Expiry',
            'Revoked',
          ],
          rows: rows.flatMap((row) =>
            row.participants.flatMap((person) => {
              const base = {
                Session: row.id,
                Employee: person.employeeName,
                Outcome: person.status,
              };
              return person.certificates.length
                ? person.certificates.map((certificate) => ({
                    ...base,
                    Certificate: certificate.id,
                    Expiry: certificate.expiresOn,
                    Revoked: certificate.revokedAt
                      ? payrollBusinessDate(certificate.revokedAt)
                      : null,
                  }))
                : [base];
            }),
          ),
        },
      ],
    };
    if (variant === 'compliance') {
      const compliance = await this.service.mandatoryCompliance(
        req.user,
        filters,
      );
      const compliant = compliance.filter(
        ({ status }) => status === 'COMPLIANT',
      ).length;
      report.title = 'Mandatory training compliance';
      report.period = filters.to;
      report.summary = [
        compliant + ' of ' + compliance.length + ' employee requirements met',
      ];
      report.sections = [
        {
          title: 'Mandatory requirements',
          columns: ['Employee', 'Department', 'Program', 'Status'],
          rows: compliance.map((item) => ({
            Employee: item.employee,
            Department: item.department,
            Program: item.program,
            Status: item.status,
          })),
        },
      ];
    } else if (variant === 'hours') {
      const employeeTotals = new Map<
        number,
        { Employee: string; Sessions: number; Minutes: number }
      >();
      for (const session of rows) {
        for (const entry of session.participants) {
          if (!entry.verifiedMinutes) continue;
          const total = employeeTotals.get(entry.employeeId) ?? {
            Employee: entry.employeeName,
            Sessions: 0,
            Minutes: 0,
          };
          total.Sessions++;
          total.Minutes += entry.verifiedMinutes;
          employeeTotals.set(entry.employeeId, total);
        }
      }
      const totals = [...employeeTotals.values()];
      report.title = 'Verified training hours';
      report.summary = [
        totals.length + ' employees with verified training time',
      ];
      report.sections = [
        {
          title: 'Training hours by employee',
          columns: ['Employee', 'Sessions', 'Hours'],
          rows: totals
            .sort((a, b) => a.Employee.localeCompare(b.Employee))
            .map((item) => ({
              Employee: item.Employee,
              Sessions: item.Sessions,
              Hours: Math.round(item.Minutes / 0.6) / 100,
            })),
        },
      ];
    } else if (variant === 'effectiveness') {
      const groups = new Map<
        number,
        { program: string; ratings: number[]; changes: number[] }
      >();
      for (const session of rows) {
        const group = groups.get(session.programId) ?? {
          program: session.program?.title ?? '',
          ratings: [],
          changes: [],
        };
        for (const entry of session.participants) {
          if (entry.learnerSatisfaction != null)
            group.ratings.push(entry.learnerSatisfaction);
          if (entry.baselineScore != null && entry.followupScore != null)
            group.changes.push(
              Number(entry.followupScore) - Number(entry.baselineScore),
            );
        }
        groups.set(session.programId, group);
      }
      const mean = (values: number[]) =>
        values.length
          ? Math.round(
              (values.reduce((total, value) => total + value, 0) /
                values.length) *
                100,
            ) / 100
          : null;
      report.title = 'Training effectiveness';
      report.summary = [groups.size + ' program versions in scope'];
      report.limitations = [
        'The before-and-after difference describes recorded changes. Other factors may contribute.',
      ];
      report.sections = [
        {
          title: 'Training outcomes',
          columns: [
            'Program',
            'Learner responses',
            'Mean satisfaction (1–5)',
            'Paired reviews',
            'Mean change (percentage points)',
          ],
          rows: [...groups.values()].map((group) => ({
            Program: group.program,
            'Learner responses': group.ratings.length,
            'Mean satisfaction (1–5)': mean(group.ratings),
            'Paired reviews': group.changes.length,
            'Mean change (percentage points)': mean(group.changes),
          })),
        },
      ];
    }
    res.setHeader('Cache-Control', 'private, no-store');
    if (format === 'json') {
      res.json(report);
      return;
    }
    const data =
      format === 'csv'
        ? reportCsv(report)
        : format === 'xlsx'
          ? await reportXlsx(report)
          : await reportPdf(report);
    res.attachment(`training-${variant}.${format}`).send(data);
  }

  @Post('sessions')
  @Permissions('training:manage')
  createSessions(@Req() req: Authed, @Body() dto: TrainingSessionDto) {
    return this.service.createSessions(req.user, dto);
  }

  @Post('sessions/:id/decisions')
  @PermissionsAny('training:manage', 'training:approve')
  decideSession(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TrainingSessionDecisionDto,
  ) {
    return this.service.decideSession(req.user, id, dto);
  }

  @Post('sessions/:id/assignments')
  @Permissions('training:manage')
  assign(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TrainingAssignmentDto,
  ) {
    return this.service.enroll(req.user, id, dto);
  }

  @Post('sessions/:id/request')
  @Permissions('training:own')
  request(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.service.enroll(req.user, id);
  }

  @Post('participants/:id/decisions')
  @PermissionsAny('training:own', 'training:approve', 'training:verify')
  decideParticipant(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TrainingParticipantDecisionDto,
  ) {
    return this.service.decideParticipant(req.user, id, dto);
  }

  @Post('participants/:id/certificates')
  @Permissions('training:certify')
  issue(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TrainingCertificateDto,
  ) {
    return this.service.issueCertificate(req.user, id, dto);
  }

  @Post('certificates/:id/revoke')
  @Permissions('training:certify')
  revoke(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TrainingCertificateDto,
  ) {
    return this.service.certificate(req.user, id, dto);
  }

  @Get('certificates/:id/download')
  @PermissionsAny('training:own', 'training:certify')
  async download(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Res() res: Response,
  ) {
    const { certificate, person, program } = await this.service.certificate(
      req.user,
      id,
    );
    if (certificate.revokedAt)
      throw new NotFoundException(
        'A revoked certificate is unavailable for download.',
      );
    res.setHeader('Cache-Control', 'private, no-store');
    res.attachment(`TRN-${id}.pdf`).type('application/pdf');
    const document = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 75,
    });
    document.pipe(res);
    document
      .font('Helvetica-Bold')
      .fontSize(30)
      .fillColor('#153c52')
      .text('Training completion certificate', { align: 'center' });
    document
      .moveDown()
      .fontSize(24)
      .text(person.employeeName, { align: 'center' });
    document
      .moveDown()
      .font('Helvetica')
      .fontSize(18)
      .text(program.title, { align: 'center' });
    document
      .moveDown()
      .fontSize(12)
      .text(
        `TRN-${id} | Issued ${certificate.issuedOn}${certificate.expiresOn ? ` | Expires ${certificate.expiresOn}` : ''}`,
        { align: 'center' },
      );
    document.end();
  }
}
