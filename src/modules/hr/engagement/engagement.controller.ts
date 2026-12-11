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
import { hasPermission } from '../../../common/utils/permission.util';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { reportCsv, reportPdf, reportXlsx } from '../kpi/kpi-report-export';
import type { KpiReportDocument } from '../kpi/kpi-report.service';
import { PayrollMoney } from '../payroll/services/payroll-money.util';
import {
  AwardCampaignDto,
  EngagementCaseDto,
  EngagementCategoryDto,
  EngagementDecisionDto,
  EngagementRegisterDto,
  RewardBudgetDto,
  RewardRecoveryDto,
  RewardPaymentExceptionDto,
  ScheduleRewardsDto,
} from './engagement.dto';
import { EngagementService } from './engagement.service';

type Authed = { user: AuthenticatedUser };

@Controller('hr/engagement')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class EngagementController {
  constructor(private readonly service: EngagementService) {}

  @Get('categories')
  @PermissionsAny(
    'engagement:nominate',
    'engagement:configure',
    'engagement:read',
    'engagement:finance',
    'engagement:schedule',
  )
  categories(@Req() req: Authed) {
    return this.service.categories(req.user);
  }

  @Post('categories')
  @Permissions('engagement:configure')
  createCategory(@Req() req: Authed, @Body() dto: EngagementCategoryDto) {
    return this.service.createCategory(req.user, dto);
  }

  @Get('campaigns')
  @PermissionsAny(
    'engagement:nominate',
    'engagement:configure',
    'engagement:read',
  )
  campaigns(@Req() req: Authed) {
    return this.service.campaigns(req.user);
  }

  @Post('campaigns')
  @Permissions('engagement:configure')
  createCampaign(@Req() req: Authed, @Body() dto: AwardCampaignDto) {
    return this.service.createCampaign(req.user, dto);
  }

  @Get('budgets')
  @Permissions('engagement:finance')
  budgets(@Req() req: Authed) {
    return this.service.budgets(req.user);
  }

  @Get('budget-options')
  @Permissions('engagement:nominate')
  budgetOptions(@Req() req: Authed) {
    return this.service.budgetOptions(req.user);
  }

  @Post('budgets')
  @Permissions('engagement:finance')
  createBudget(@Req() req: Authed, @Body() dto: RewardBudgetDto) {
    return this.service.createBudget(req.user, dto);
  }

  @Get('cases')
  @PermissionsAny(
    'engagement:read',
    'engagement:finance',
    'engagement:schedule',
  )
  list(@Req() req: Authed, @Query() filters: EngagementRegisterDto) {
    const access = hasPermission(req.user.permissions, 'engagement:read')
      ? 'engagement:read'
      : hasPermission(req.user.permissions, 'engagement:finance')
        ? 'engagement:finance'
        : 'engagement:schedule';
    return this.service.list(
      req.user,
      true,
      filters.kind,
      access,
      filters.page ?? 1,
      filters,
    );
  }

  @Get('my-cases')
  @Permissions('engagement:own')
  mine(@Req() req: Authed, @Query() filters: EngagementRegisterDto) {
    return this.service.list(
      req.user,
      false,
      filters.kind,
      undefined,
      filters.page ?? 1,
      filters,
    );
  }

  @Get('cases.csv')
  @Permissions('engagement:read', 'engagement:export')
  async exportRegister(
    @Req() req: Authed,
    @Res() response: Response,
    @Query() filters: EngagementRegisterDto,
  ) {
    return this.sendRegister(req.user, response, 'csv', filters);
  }

  @Get('reports/:format')
  @Permissions('engagement:read', 'engagement:export')
  async exportReport(
    @Req() req: Authed,
    @Res() response: Response,
    @Param('format') format: string,
    @Query() filters: EngagementRegisterDto,
  ) {
    return this.sendRegister(req.user, response, format, filters);
  }

  private async sendRegister(
    actor: AuthenticatedUser,
    response: Response,
    format: string,
    filters: EngagementRegisterDto,
  ) {
    if (!['json', 'csv', 'xlsx', 'pdf'].includes(format))
      throw new NotFoundException('Engagement report format not found.');
    const register = await this.service.list(
      actor,
      true,
      filters.kind,
      'engagement:export',
      filters.report === 'trend' ? 0 : (filters.page ?? 1),
      filters,
    );
    const rows = register.rows.map((row) => ({
      Reference: `ENG-${row.id}`,
      Type: row.kind,
      Title: row.title,
      Status: row.status,
      Date: row.effectiveDate,
      Recipients: row.recipients
        .map(({ employeeName }: { employeeName: string }) => employeeName)
        .join(', '),
    }));
    response.setHeader('Cache-Control', 'private, no-store');
    const report: KpiReportDocument = {
      kind: 'hr',
      title: 'Employee engagement register',
      company: String(actor.companyId),
      generatedAt: new Date().toISOString(),
      period:
        [filters.from, filters.to].filter(Boolean).join(' to ') || 'All dates',
      filters: { ...filters },
      page: register.page,
      pageSize: 50,
      summary: [`${register.total} matching cases`],
      sections: [
        {
          title: 'Cases',
          columns: [
            'Reference',
            'Type',
            'Title',
            'Status',
            'Date',
            'Recipients',
          ],
          rows,
        },
      ],
      limitations: [],
    };
    if (filters.report === 'trend') {
      const trend = new Map<
        string,
        { Month: string; Type: string; Status: string; Cases: number }
      >();
      for (const row of register.rows) {
        if (row.kind === 'REWARD') continue;
        const month = row.effectiveDate.slice(0, 7);
        const key = [month, row.kind, row.status].join(':');
        const group = trend.get(key) ?? {
          Month: month,
          Type: row.kind,
          Status: row.status,
          Cases: 0,
        };
        group.Cases += 1;
        trend.set(key, group);
      }
      report.title = 'Recognition and award trends';
      report.page = 1;
      report.pageSize = trend.size;
      report.summary = [
        register.rows.filter((row) => row.kind !== 'REWARD').length +
          ' recognition and award cases',
      ];
      report.sections = [
        {
          title: 'Cases by effective month',
          columns: ['Month', 'Type', 'Status', 'Cases'],
          rows: [...trend.values()],
        },
      ];
    }
    if (format === 'json') {
      response.json(report);
      return;
    }
    const data =
      format === 'csv'
        ? reportCsv(report)
        : format === 'xlsx'
          ? await reportXlsx(report)
          : await reportPdf(report);
    response.attachment(`engagement-register.${format}`).send(data);
  }

  @Get('rewards/reconciliation/:format')
  @Permissions('engagement:finance', 'engagement:reward-export')
  async reconcile(
    @Req() req: Authed,
    @Res() response: Response,
    @Param('format') format: string,
    @Query() filters: EngagementRegisterDto,
  ) {
    if (!['json', 'csv', 'xlsx', 'pdf'].includes(format))
      throw new NotFoundException('Reward report format not found.');
    const actor = narrowActorToPermissions(
      req.user,
      ['engagement:finance', 'engagement:reward-export'],
      true,
    );
    const result = await this.service.list(
      actor,
      true,
      'REWARD',
      'engagement:finance',
      filters.report === 'department' ? 0 : (filters.page ?? 1),
      filters,
    );
    const rows = result.rows.flatMap((reward) =>
      reward.recipients.map(
        (item: {
          employeeName: string;
          amount?: string | null;
          payrollPeriodId?: number;
          paymentStatus?: string;
          confirmedReference?: string | null;
          recoveryAuthorized?: string;
          recoveredAmount?: string;
          paymentException?: string;
          recoveryStatus?: string;
        }) => ({
          Case: `ENG-${reward.id}`,
          Employee: item.employeeName,
          Date: reward.effectiveDate,
          Amount: item.amount ?? null,
          Period: item.payrollPeriodId ?? null,
          Status: item.paymentStatus ?? reward.status,
          Reference: item.confirmedReference ?? null,
          AuthorizedRecovery: item.recoveryAuthorized ?? null,
          CollectedRecovery: item.recoveredAmount ?? null,
          PaymentException: item.paymentException ?? null,
          RecoveryStatus: item.recoveryStatus ?? null,
        }),
      ),
    );
    const report: KpiReportDocument = {
      kind: 'hr',
      title: 'Employee reward reconciliation',
      company: String(req.user.companyId),
      generatedAt: new Date().toISOString(),
      period:
        [filters.from, filters.to].filter(Boolean).join(' to ') || 'All dates',
      filters: { ...filters },
      page: result.page,
      pageSize: 50,
      summary: [`${result.total} matching reward cases`],
      limitations: [],
      sections: [
        {
          title: 'Payroll and recovery evidence',
          columns: [
            'Case',
            'Employee',
            'Date',
            'Amount',
            'Period',
            'Status',
            'Reference',
            'AuthorizedRecovery',
            'CollectedRecovery',
            'PaymentException',
            'RecoveryStatus',
          ],
          rows,
        },
      ],
    };
    if (filters.report === 'department') {
      const categories = await this.service.categories(actor, 'REWARD', true);
      const currencies = new Map(
        categories.map((category) => [
          category.id,
          'currency' in category.policy ? category.policy.currency : null,
        ]),
      );
      const spend = new Map<
        string,
        {
          departmentId: number | null;
          currency: string;
          approved: bigint;
          paid: bigint;
          recovered: bigint;
          noncash: bigint;
        }
      >();
      for (const reward of result.rows) {
        const currency =
          'categoryId' in reward ? currencies.get(reward.categoryId) : null;
        if (
          !currency ||
          !['APPROVED', 'SCHEDULED', 'DELIVERED'].includes(reward.status)
        )
          continue;
        for (const recipient of reward.recipients) {
          const person = recipient as typeof recipient & {
            departmentId?: number | null;
            amount?: string;
            paymentStatus?: string;
            recoveredAmount?: string;
          };
          if (!person.amount) continue;
          const departmentId = person.departmentId ?? null;
          const key = [departmentId ?? 'unassigned', currency].join(':');
          const group = spend.get(key) ?? {
            departmentId,
            currency,
            approved: 0n,
            paid: 0n,
            recovered: 0n,
            noncash: 0n,
          };
          const amount = PayrollMoney.toCents(person.amount);
          group.approved += amount;
          if (person.paymentStatus === 'PAID') group.paid += amount;
          if (reward.status === 'DELIVERED') group.noncash += amount;
          if (person.recoveredAmount)
            group.recovered += PayrollMoney.toCents(person.recoveredAmount);
          spend.set(key, group);
        }
      }
      const totals = [...spend.values()];
      const departmentNames = await this.service.departmentTitles(
        actor,
        totals.flatMap(({ departmentId }) => departmentId ?? []),
      );
      report.title = 'Reward expenditure by department';
      report.page = 1;
      report.pageSize = totals.length;
      report.summary = [totals.length + ' department and currency groups'];
      report.limitations = [
        'Date filters apply to the effective date of the reward. Payments reflect confirmed payroll settlement.',
      ];
      report.sections = [
        {
          title: 'Reward expenditure',
          columns: [
            'Department',
            'Currency',
            'Approved',
            'Confirmed cash',
            'Delivered noncash',
            'Recovered',
          ],
          rows: totals.map((item) => ({
            Department: item.departmentId
              ? (departmentNames.get(item.departmentId) ??
                String(item.departmentId))
              : 'Unassigned',
            Currency: item.currency,
            Approved: PayrollMoney.fromCents(item.approved),
            'Confirmed cash': PayrollMoney.fromCents(item.paid),
            'Delivered noncash': PayrollMoney.fromCents(item.noncash),
            Recovered: PayrollMoney.fromCents(item.recovered),
          })),
        },
      ];
    }
    response.setHeader('Cache-Control', 'private, no-store');
    if (format === 'json') {
      response.json(report);
      return;
    }
    const data =
      format === 'csv'
        ? reportCsv(report)
        : format === 'xlsx'
          ? await reportXlsx(report)
          : await reportPdf(report);
    response.attachment(`reward-reconciliation.${format}`).send(data);
  }

  @Post('cases')
  @Permissions('engagement:nominate')
  createCase(@Req() req: Authed, @Body() dto: EngagementCaseDto) {
    return this.service.createCase(req.user, dto);
  }

  @Post('cases/:id/decisions')
  @PermissionsAny(
    'engagement:nominate',
    'engagement:review',
    'engagement:approve',
    'engagement:publish',
    'engagement:finance',
    'engagement:own',
  )
  decide(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EngagementDecisionDto,
  ) {
    return this.service.decide(req.user, id, dto);
  }

  @Post('rewards/schedule')
  @Permissions('engagement:schedule', 'payroll:inputs')
  schedule(@Req() req: Authed, @Body() dto: ScheduleRewardsDto) {
    return this.service.scheduleRewards(req.user, dto);
  }

  @Post('rewards/:id/release')
  @Permissions('engagement:schedule')
  release(@Req() req: Authed, @Param('id', ParseIntPipe) id: number) {
    return this.service.releaseCancelledInputs(req.user, id);
  }

  @Post('rewards/:id/recoveries')
  @Permissions('engagement:finance', 'payroll:deductions-read')
  recover(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RewardRecoveryDto,
  ) {
    return this.service.linkRewardRecovery(req.user, id, dto);
  }

  @Post('rewards/:id/payment-exceptions')
  @Permissions('engagement:finance')
  paymentException(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RewardPaymentExceptionDto,
  ) {
    return this.service.recordPaymentException(req.user, id, dto);
  }

  @Get('cases/:id/certificate.pdf')
  @PermissionsAny('engagement:own', 'engagement:read')
  async certificate(
    @Req() req: Authed,
    @Param('id', ParseIntPipe) id: number,
    @Res() response: Response,
  ) {
    const record = await this.service.certificate(req.user, id);
    response.setHeader('Cache-Control', 'private, no-store');
    response.attachment(`ENG-${id}-certificate.pdf`).type('application/pdf');
    const document = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 75,
    });
    document.pipe(response);
    document
      .font('Helvetica-Bold')
      .fontSize(32)
      .fillColor('#153c52')
      .text(record.title, { align: 'center' });
    document
      .moveDown()
      .fontSize(21)
      .text(record.names.join(', '), { align: 'center' });
    document
      .moveDown()
      .font('Helvetica')
      .fontSize(14)
      .fillColor('#263543')
      .text(record.text, { align: 'center' });
    document
      .moveDown(2)
      .fontSize(11)
      .text(`${record.date}   ·   ENG-${id}`, { align: 'center' });
    document.end();
  }
}
