import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  Not,
  Repository,
} from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  PayslipQueryDto,
  PublishPayslipDto,
  UpdatePayslipPaymentDto,
} from '../dto/published-payslip.dto';
import {
  FinanceSalaryLine,
  PublishedPayslip,
  PublishedPayslipLineCategory as LineCategory,
  PublishedPayslipPaymentStatus,
} from '../entities/published-payslip.entity';
import { PayrollAuditService } from './payroll-audit.service';
import { EmployeeFinanceRepaymentService } from '../../employee-finance/services/employee-finance-core.services';
import { PayrollRun } from '../entities/payroll-run.entity';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type { PayrollGradeVersionSnapshot } from './payroll-grade-timeline';
import { PayrollMoney } from './payroll-money.util';
import type { PayrollProration } from './payroll-proration';
import { stableStringify } from '../../shared/hr.utils';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { lockPayrollLifecycle } from './payroll-change-window';
import { assertNoPaymentBatchReservation } from './payroll-payment-reservation';
import { MyPayslipPdfService } from './my-payslip-pdf.service';
import { PayslipIssuanceService } from './payslip-issuance.service';
import type {
  PayslipRunFacts,
  PayslipTemplate,
  PayslipYtd,
} from './payslip-issuance.types';
import { payrollYear } from './payroll-period-settings';
import {
  getYtd,
  openingBalanceV2,
  overlapsNativeOpening,
} from '../opening-balances/payroll-ytd';
import { addDaysToDateOnly } from '../../shared/hr.utils';

export type { FinanceSalaryLine } from '../entities/published-payslip.entity';

export type FinancePayslip = {
  id: number;
  payrollRunId?: number;
  reference: string;
  period: string;
  currency: string;
  basicSalary: string;
  proration?: PayrollProration;
  gradeVersions?: Pick<
    PayrollGradeVersionSnapshot,
    'code' | 'versionNumber' | 'step' | 'from' | 'to'
  >[];
  grossSalary: string;
  netSalary: string;
  wageAdjustment?: NonNullable<PublishedPayslip['wageAdjustment']>;
  wagePayment?: {
    confirmedPayroll: string;
    heldBalance: string | null;
    confirmedReleases: Record<string, string>;
  };
  totalDeductions: string;
  employerContributions: string;
  lines: FinanceSalaryLine[];
  paymentStatus: PublishedPayslipPaymentStatus;
  paymentDate: string | null;
  publishedAt: string;
  statementStart?: string;
  statementEnd?: string;
  scheduledPaymentDate?: string;
  releasedAt?: string;
  issuanceRevision?: number;
  template?: PayslipTemplate;
  frozenPresentation?: boolean;
  employeeDisplay?: {
    name: string;
    department: string | null;
    branch: string | null;
  };
  ytd?: PayslipYtd[];
};

const DEDUCTION_CATEGORIES = new Set<LineCategory>([
  LineCategory.PAYE,
  LineCategory.PENSION,
  LineCategory.HEALTH_INSURANCE,
  LineCategory.OTHER_STATUTORY,
  LineCategory.LOAN,
  LineCategory.SALARY_ADVANCE,
  LineCategory.OTHER_DEDUCTION,
]);

type PublishedValues = Pick<
  PublishedPayslip,
  | 'reference'
  | 'period'
  | 'currency'
  | 'basicSalary'
  | 'proration'
  | 'grossSalary'
  | 'netSalary'
  | 'wageAdjustment'
  | 'totalDeductions'
  | 'employerContributions'
  | 'lines'
  | 'approvalReference'
  | 'paymentStatus'
  | 'paymentDate'
>;

@Injectable()
export class PublishedPayslipService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccess: HrAccessService,
    private readonly audit: PayrollAuditService,
    @InjectRepository(PublishedPayslip)
    private readonly payslips: Repository<PublishedPayslip>,
    private readonly repayments: EmployeeFinanceRepaymentService,
    private readonly issuance: PayslipIssuanceService,
    private readonly pdf: MyPayslipPdfService,
  ) {}

  async publish(
    actor: AuthenticatedUser,
    dto: PublishPayslipDto,
    transaction?: EntityManager,
    proration?: PayrollProration,
    wageAdjustment?: NonNullable<PublishedPayslip['wageAdjustment']>,
    payrollRunId?: number,
    facts?: PayslipRunFacts,
  ): Promise<FinancePayslip> {
    const companyId = this.hrAccess.ensureActorCompanyId(actor);
    const publishedByCompanyUserId =
      this.hrAccess.ensureActorMembershipId(actor);
    const employeeId = dto.employee_id;
    const values = finalizedValues(
      dto,
      proration ?? null,
      wageAdjustment ?? null,
      payrollRunId == null ? undefined : dto.lines,
    );
    const publish = async (manager: EntityManager) => {
      await this.assertEmployeeInScope(manager, actor, companyId, employeeId);
      const repository = manager.getRepository(PublishedPayslip);
      const paidMonths = [
        values.period,
        proration?.periodEnd.slice(0, 7) ?? values.period,
      ];
      const otherSource =
        payrollRunId == null
          ? await repository
              .createQueryBuilder('payslip')
              .where(
                'payslip.companyId = :companyId AND payslip.employeeId = :employeeId',
                { companyId, employeeId },
              )
              .andWhere('payslip.payrollRunId IS NOT NULL')
              .andWhere(
                "(payslip.period = :month OR LEFT(payslip.proration ->> 'periodEnd', 7) = :month)",
                { month: values.period },
              )
              .getExists()
          : await repository.existsBy({
              companyId,
              employeeId,
              period: In(paidMonths),
              payrollRunId: IsNull(),
            });
      if (otherSource)
        throw new ConflictException(
          'This employee already has a payslip from a different payroll source for this month.',
        );
      const sourceIdentity = {
        companyId,
        employeeId,
        ...(payrollRunId == null
          ? { period: values.period, payrollRunId: IsNull() }
          : { payrollRunId }),
      };
      const existing =
        payrollRunId == null
          ? await repository.findOneBy(sourceIdentity)
          : null;
      if (existing) {
        if (finalizedSignature(existing) !== finalizedSignature(values))
          throw new ConflictException(
            'This employee already has a different payslip for this payroll run or imported month.',
          );
        return financePayslip(existing);
      }
      const policy = await this.issuance.policy(manager, companyId);
      const now = new Date();
      const statementStart =
        facts?.start ?? proration?.periodStart ?? `${values.period}-01`;
      const statementEnd =
        facts?.end ?? proration?.periodEnd ?? this.monthEnd(values.period);
      const [{ overlap }] = await manager.query<{ overlap: boolean }[]>(
        `
        SELECT EXISTS(SELECT 1 FROM payroll_opening_obligation_lines l
          JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
          WHERE (l.company_id,l.employee_id,l.currency)=($1,$2,$3) AND l.kind='YTD' AND b.status='POSTED'
          AND l.source_on>=$4 AND (l.detail->>'coverage_from')::date<=$5
          AND NOT EXISTS (SELECT 1 FROM ob_legacy_ytd_sources s
            JOIN ob_batches reversal ON (reversal.company_id,reversal.reverses_batch_id)=(s.company_id,s.batch_id)
            JOIN ob_company_settings config ON config.company_id=s.company_id AND config.opening_balance_v2
            WHERE (s.company_id,s.legacy_line_id)=(l.company_id,l.id) AND reversal.status='LOCKED')) AS overlap`,
        [companyId, employeeId, values.currency, statementStart, statementEnd],
      );
      if (
        overlap ||
        (await overlapsNativeOpening(
          manager,
          companyId,
          employeeId,
          values.currency,
          statementStart,
          statementEnd,
        ))
      )
        throw new ConflictException(
          'This statement overlaps approved opening payroll balances.',
        );
      const presentation = await this.pdf.capture(
        manager,
        companyId,
        employeeId,
        values.period,
        policy,
        facts,
      );
      const [settings] = facts?.financialYearStartMonth
        ? []
        : await manager.query<{ month: number }[]>(
            'SELECT financial_year_start_month AS month FROM payroll_settings WHERE company_id=$1',
            [companyId],
          );
      const inserted = await repository
        .createQueryBuilder()
        .insert()
        .values({
          ...values,
          companyId,
          employeeId,
          payrollRunId: payrollRunId ?? null,
          publishedByCompanyUserId,
          statementStart,
          statementEnd,
          scheduledPaymentDate: facts?.scheduledPaymentDate ?? null,
          taxableSalary: facts?.result.report?.taxableIncome ?? null,
          financialYearStartMonth:
            facts?.financialYearStartMonth ?? settings?.month ?? 1,
          presentationSnapshot: presentation,
          releaseMode: policy.releaseMode,
          releaseAt: policy.releaseMode === 'ON_LOCK' ? now : null,
          releaseActorId:
            policy.releaseMode === 'ON_LOCK' ? publishedByCompanyUserId : null,
          releaseOn:
            policy.releaseMode === 'SCHEDULED'
              ? addDaysToDateOnly(
                  payrollBusinessDate(),
                  policy.releaseDelayDays,
                )
              : null,
        })
        .orIgnore()
        .returning(['id'])
        .execute();
      const row = await repository.findOneByOrFail(sourceIdentity);

      if ((inserted.raw as Array<{ id: number }>).length) {
        if (row.releaseAt)
          await this.issuance.queueNotice(
            manager,
            companyId,
            row.id,
            row.issuanceRevision,
            policy,
          );
        await this.audit.log(
          {
            actor,
            companyId,
            action: row.releaseAt
              ? 'payroll.payslip.published'
              : 'payroll.payslip.prepared',
            entityType: 'PUBLISHED_PAYSLIP',
            entityId: row.id,
            summary: {
              period: row.period,
              releaseMode: row.releaseMode,
              releaseOn: row.releaseOn,
            },
          },
          manager,
        );
      } else if (
        (payrollRunId ?? null) !== row.payrollRunId ||
        finalizedSignature(row) !== finalizedSignature(values)
      ) {
        throw new ConflictException(
          'This employee already has a different payslip for this payroll run or imported month.',
        );
      }
      return financePayslip(row);
    };
    return transaction
      ? publish(transaction)
      : this.dataSource.transaction(async (manager) => {
          await lockPayrollLifecycle(manager, companyId);
          return publish(manager);
        });
  }

  async updatePayment(
    actor: AuthenticatedUser,
    id: number,
    dto: UpdatePayslipPaymentDto,
  ): Promise<FinancePayslip> {
    const companyId = this.hrAccess.ensureActorCompanyId(actor);
    const date = paymentDate(dto.payment_status, dto.payment_date);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(PublishedPayslip);
      const row = await repository.findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new NotFoundException('Payslip not found.');
      const hrOnly =
        hasPermission(actor.permissions, 'payroll:workflow-manage') &&
        !hasPermission(actor.permissions, 'payroll:payments-confirm');
      const legacyRunId = /^RUN-(\d+)-\d+$/.exec(row.reference)?.[1];
      const runId =
        row.payrollRunId ?? (legacyRunId ? Number(legacyRunId) : null);
      const run = runId
        ? await manager.getRepository(PayrollRun).findOneBy({
            id: Number(runId),
            companyId,
            status: 'LOCKED',
          })
        : null;
      const result = run?.results.find(
        (item) =>
          item.publishedPayslipId === row.id &&
          item.employeeId === row.employeeId,
      );
      if (run?.reportContext?.source === 'CALCULATION' && result)
        throw new ConflictException(
          'Record and verify settlement evidence in the payroll period reconciliation.',
        );
      if (run && result)
        await assertNoPaymentBatchReservation(
          manager,
          companyId,
          run.id,
          row.employeeId,
        );
      if (hrOnly && !result)
        throw new ForbiddenException(
          'Payroll workflow management only covers payments from locked internal runs.',
        );
      await this.assertEmployeeInScope(
        manager,
        narrowActorToPermissions(
          actor,
          result
            ? ['payroll:payments-confirm', 'payroll:workflow-manage']
            : ['payroll:payments-confirm'],
        ),
        companyId,
        row.employeeId,
      );
      const [correction] = await manager.query<unknown[]>(
        `SELECT 1 FROM payroll_exit_settlements WHERE company_id = $1 AND employee_id = $2
          AND inputs #>> '{decision,prior_payroll,reference}' = $3 AND status IN ('APPROVED','IN_PAYMENT','PAID') LIMIT 1`,
        [companyId, row.employeeId, row.reference],
      );
      if (correction)
        throw new ConflictException(
          'Use the approved final settlement to reconcile the original payroll balance.',
        );
      if (
        row.paymentStatus === dto.payment_status &&
        row.paymentDate === date &&
        row.paymentReference === dto.payment_reference
      ) {
        return financePayslip(row);
      }
      if (row.paymentStatus === PublishedPayslipPaymentStatus.PAID) {
        throw new ConflictException(
          'Payment details are final once a payslip has been marked paid.',
        );
      }

      if (dto.payment_status === PublishedPayslipPaymentStatus.PAID && date) {
        if (run && result?.recoveries.length)
          await this.postInternalRunRecoveries(
            manager,
            actor,
            run,
            result,
            date,
          );
      }
      const before = paymentAuditValues(row);
      row.paymentStatus = dto.payment_status;
      row.paymentDate = date;
      row.paymentReference = dto.payment_reference;
      await repository.update(
        { companyId, id: row.id },
        {
          paymentStatus: row.paymentStatus,
          paymentDate: row.paymentDate,
          paymentReference: row.paymentReference,
        },
      );
      const saved = row;
      await this.audit.log(
        {
          actor,
          companyId,
          action: 'payroll.payslip.payment_status_updated',
          entityType: 'PUBLISHED_PAYSLIP',
          entityId: row.id,
          summary: { period: row.period },
          beforeValues: before,
          afterValues: paymentAuditValues(saved),
        },
        manager,
      );
      return financePayslip(saved);
    });
  }

  async applyInternalSettlement(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    result: PayrollRun['results'][number],
    status: PublishedPayslipPaymentStatus,
    date: string,
    reference: string,
  ) {
    if (result.publishedPayslipId == null)
      throw new ConflictException(
        'The payroll result has no published payslip.',
      );
    const row = await manager.getRepository(PublishedPayslip).findOneOrFail({
      where: {
        companyId: run.companyId,
        employeeId: result.employeeId,
        id: result.publishedPayslipId,
      },
      lock: { mode: 'pessimistic_write' },
    });
    if (row.payrollRunId !== null && row.payrollRunId !== run.id)
      throw new ConflictException(
        'The payslip belongs to a different payroll run.',
      );
    if (
      status === PublishedPayslipPaymentStatus.PAID &&
      row.paymentStatus !== status
    ) {
      await this.postInternalRunRecoveries(manager, actor, run, result, date);
    }
    row.paymentStatus = status;
    row.paymentDate =
      status === PublishedPayslipPaymentStatus.PAID ? date : null;
    row.paymentReference = reference;
    await manager.getRepository(PublishedPayslip).update(
      { companyId: run.companyId, id: row.id },
      {
        paymentStatus: row.paymentStatus,
        paymentDate: row.paymentDate,
        paymentReference: row.paymentReference,
      },
    );
  }

  async postInternalRunRecoveries(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    result: PayrollRun['results'][number],
    paymentDate: string,
  ) {
    const period = await manager.getRepository(PayrollPeriod).findOneByOrFail({
      id: run.periodId,
      companyId: run.companyId,
    });
    for (const recovery of [...result.recoveries].sort(
      (left, right) => left.accountId - right.accountId,
    )) {
      await this.repayments.recordPayrollRecovery(manager, {
        ...recovery,
        companyId: run.companyId,
        employeeId: result.employeeId,
        runId: run.id,
        paymentDate,
        scheduledPaymentDate: period.paymentDate,
        confirmedBy: this.hrAccess.ensureActorMembershipId(actor),
      });
    }
  }

  async currentForEmployee(
    companyId: number,
    employeeId: number,
    period: string,
  ): Promise<FinancePayslip | null> {
    const result = await this.listForEmployee(companyId, employeeId, {
      from: `${period}-01`,
      to: this.monthEnd(period),
      limit: 1,
    });
    return result.items[0] ?? null;
  }

  async listForEmployee(
    companyId: number,
    employeeId: number,
    query: PayslipQueryDto,
  ): Promise<{
    items: FinancePayslip[];
    page: number;
    limit: number;
    total: number;
  }> {
    const qb = this.employeeList(companyId, employeeId, query);
    const page = query.page ?? 1;
    const limit = query.limit ?? 12;
    const [rows, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { items: rows.map(employeePayslip), page, limit, total };
  }

  async employeeHistory(
    companyId: number,
    employeeId: number,
    from: string,
    to: string,
  ) {
    const rows = await this.employeeList(companyId, employeeId, {})
      .andWhere(
        "COALESCE(payslip.statementEnd,((payslip.period||'-01')::date+interval '1 month - 1 day')::date) BETWEEN :from AND :to",
        { from, to },
      )
      .getMany();
    return rows.map(employeePayslip);
  }

  private employeeList(
    companyId: number,
    employeeId: number,
    query: PayslipQueryDto,
  ) {
    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException(
        'The end date must be on or after the start date.',
      );
    }
    const qb = this.payslips
      .createQueryBuilder('payslip')
      .where('payslip.companyId = :companyId', { companyId })
      .andWhere('payslip.employeeId = :employeeId', { employeeId })
      .andWhere('payslip.releaseAt IS NOT NULL');
    const start =
      "COALESCE(payslip.statementStart,(payslip.period||'-01')::date)";
    const end =
      "COALESCE(payslip.statementEnd,((payslip.period||'-01')::date+interval '1 month - 1 day')::date)";

    if (query.year !== undefined) {
      qb.andWhere(`${end} BETWEEN :yearStart AND :yearEnd`, {
        yearStart: `${query.year}-01-01`,
        yearEnd: `${query.year}-12-31`,
      });
    }
    if (query.month !== undefined) {
      qb.andWhere(`EXTRACT(MONTH FROM ${end}) = :month`, {
        month: query.month,
      });
    }
    if (query.from) {
      qb.andWhere(`${end} >= :fromDate`, { fromDate: query.from });
    }
    if (query.to) {
      qb.andWhere(`${start} <= :toDate`, { toDate: query.to });
    }
    if (query.payment_status) {
      qb.andWhere('payslip.paymentStatus = :paymentStatus', {
        paymentStatus: query.payment_status,
      });
    }
    if (query.search) {
      qb.andWhere(
        "(payslip.reference ILIKE :search ESCAPE '!' OR payslip.period LIKE :search ESCAPE '!')",
        { search: `%${query.search.replace(/[!%_]/g, '!$&')}%` },
      );
    }

    return qb.orderBy(end, 'DESC').addOrderBy('payslip.id', 'DESC');
  }

  async findForEmployee(
    companyId: number,
    employeeId: number,
    id: number,
  ): Promise<FinancePayslip> {
    const row = await this.releasedRow(companyId, employeeId, id);
    return this.employeeDetail(row);
  }

  async downloadForEmployee(
    companyId: number,
    employeeId: number,
    id: number,
    password?: string,
  ) {
    const row = await this.releasedRow(companyId, employeeId, id);
    const protectedPdf =
      row.presentationSnapshot?.template.protectPdf ??
      (await this.issuance.policy(this.dataSource.manager, companyId))
        .protectPdf;
    if (protectedPdf && !password)
      throw new ConflictException('This payslip requires your PDF password.');
    if (protectedPdf && password)
      await this.issuance.verifyPassword(companyId, employeeId, password);
    const payslip = await this.employeeDetail(row);
    const [context, adjustments] = await Promise.all([
      row.presentationSnapshot
        ? this.pdf.frozenContext(companyId, row.presentationSnapshot)
        : this.pdf.context(companyId, employeeId, row.period),
      row.presentationSnapshot?.adjustments ??
        this.pdf.adjustments(companyId, employeeId, payslip),
    ]);
    return {
      payslip,
      buffer: await this.pdf.render(
        payslip,
        context,
        adjustments,
        protectedPdf ? password : undefined,
      ),
    };
  }

  private async releasedRow(companyId: number, employeeId: number, id: number) {
    const row = await this.payslips.findOneBy({
      companyId,
      employeeId,
      id,
      releaseAt: Not(IsNull()),
    });
    if (!row) throw new NotFoundException('Payslip not found.');
    return row;
  }

  private async employeeDetail(row: PublishedPayslip) {
    const { companyId, employeeId } = row;
    const payslip = employeePayslip(row);
    payslip.ytd = await this.yearToDate(row);
    if (!row.presentationSnapshot) {
      const policy = await this.issuance.policy(
        this.dataSource.manager,
        companyId,
      );
      payslip.template = {
        ...policy,
        title: 'Payslip',
        layout: 'DETAILED',
        footer: null,
      };
    }
    if (row.presentationSnapshot?.gradeVersions?.length) {
      payslip.gradeVersions = row.presentationSnapshot.gradeVersions.map(
        ({ code, versionNumber, step, from, to }) => ({
          code,
          versionNumber,
          step,
          from,
          to,
        }),
      );
    } else if (row.payrollRunId) {
      const [result] = await this.dataSource.query<
        { gradeVersions?: PayrollGradeVersionSnapshot[] }[]
      >(
        `
        SELECT result->'gradeVersions' AS "gradeVersions"
        FROM payroll_runs run CROSS JOIN LATERAL jsonb_array_elements(run.results) AS result
        WHERE run.id = $1 AND run.company_id = $2 AND run.status = 'LOCKED' AND result->>'employeeId' = $3::text
      `,
        [row.payrollRunId, companyId, employeeId],
      );
      if (result?.gradeVersions?.length) {
        payslip.gradeVersions = result.gradeVersions.map(
          ({ code, versionNumber, step, from, to }) => ({
            code,
            versionNumber,
            step,
            from,
            to,
          }),
        );
      }
    }
    if (!row.wageAdjustment) return payslip;
    const { hold, releases } = row.wageAdjustment;
    const ids = [...(hold ? [hold.id] : []), ...releases.map(({ id }) => id)];
    const [wagePayment] = await this.dataSource.query<
      NonNullable<FinancePayslip['wagePayment']>[]
    >(
      `WITH posted AS (
         SELECT id, run_id, source_hold_id, posted_amount, paid_amount
           FROM payroll_wage_adjustments
          WHERE company_id = $1 AND employee_id = $2 AND currency = $3
            AND id = ANY($4::int[]) AND run_id IS NOT NULL
       )
       SELECT COALESCE((SELECT SUM(s.amount) FROM payroll_settlement_entries s
                 WHERE s.company_id = $1 AND s.target = 'salary:' || $2::int::text AND s.currency = $3
                   AND s.run_id = (SELECT MIN(run_id) FROM posted)), 0)::text AS "confirmedPayroll",
              (SELECT (h.posted_amount - COALESCE(SUM(r.paid_amount), 0))::text
                 FROM posted h LEFT JOIN payroll_wage_adjustments r
                   ON r.company_id = $1 AND r.employee_id = $2 AND r.source_hold_id = h.id
                WHERE h.source_hold_id IS NULL
                GROUP BY h.id, h.posted_amount) AS "heldBalance",
              COALESCE((SELECT jsonb_object_agg(id, paid_amount::text) FROM posted
                         WHERE source_hold_id IS NOT NULL), '{}'::jsonb) AS "confirmedReleases"
        WHERE (SELECT COUNT(*) = cardinality($4::int[]) AND MIN(run_id) = MAX(run_id) FROM posted)`,
      [companyId, employeeId, row.currency, ids],
    );
    return wagePayment ? { ...payslip, wagePayment } : payslip;
  }

  async historyForEmployee(
    companyId: number,
    employeeId: number,
    year: number,
  ): Promise<FinancePayslip[]> {
    return this.employeeHistory(
      companyId,
      employeeId,
      `${year}-01-01`,
      `${year}-12-31`,
    );
  }

  private monthEnd(month: string) {
    const [year, number] = month.split('-').map(Number);
    return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  }

  private async yearToDate(row: PublishedPayslip): Promise<PayslipYtd[]> {
    const through = row.statementEnd ?? this.monthEnd(row.period);
    const calendar = payrollYear(through, 1);
    const financial = payrollYear(through, row.financialYearStartMonth ?? 1);
    if (await openingBalanceV2(this.dataSource, row.companyId)) {
      return Promise.all(
        (
          [
            ['CALENDAR', calendar],
            ['FINANCIAL', financial],
          ] as const
        ).map(async ([basis, window]) => {
          const [total] = await getYtd(
            this.dataSource,
            row.companyId,
            row.employeeId,
            window.year,
            through,
            { from: window.from, currency: row.currency },
          );
          return {
            basis,
            from: window.from,
            through,
            statements: total?.statements ?? 0,
            openingEntries: total?.openingEntries ?? 0,
            gross: total?.gross ?? '0.00',
            taxable: total?.taxable ?? null,
            paye: total?.paye ?? '0.00',
            employeeContributions: total?.employee_contributions ?? '0.00',
            net: total?.net ?? '0.00',
          };
        }),
      );
    }
    return this.dataSource.query<PayslipYtd[]>(
      `
      WITH windows(basis,starts) AS (VALUES ('CALENDAR',$4::date),('FINANCIAL',$5::date)), entries AS (
        SELECT id,COALESCE(statement_end,((period||'-01')::date+interval '1 month - 1 day')::date) AS ends,
          gross_salary,taxable_salary,net_salary,lines,false AS opening,NULL::numeric AS opening_paye,NULL::numeric AS opening_contributions
        FROM published_payslips
        WHERE (company_id,employee_id,currency)=($1,$2,$3) AND release_at IS NOT NULL
        UNION ALL
        SELECT l.id,l.source_on,l.amount,(l.detail#>>'{ytd,taxable}')::numeric,(l.detail#>>'{ytd,net}')::numeric,
          '[]'::jsonb,true,(l.detail#>>'{ytd,paye}')::numeric,(l.detail#>>'{ytd,employee_contributions}')::numeric
        FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
        WHERE (l.company_id,l.employee_id,l.currency)=($1,$2,$3) AND l.kind='YTD' AND b.status='POSTED' AND b.cutover_on<=$6
      )
      SELECT w.basis,w.starts::text AS "from",$6::date::text AS through,
        COUNT(e.id) FILTER(WHERE NOT opening)::int AS statements,COUNT(e.id) FILTER(WHERE opening)::int AS "openingEntries",
        COALESCE(SUM(e.gross_salary),0)::text AS gross,
        CASE WHEN COUNT(e.id)=COUNT(e.taxable_salary) THEN SUM(e.taxable_salary)::text END AS taxable,
        (COALESCE(SUM(t.paye),0)+COALESCE(SUM(e.opening_paye),0))::text AS paye,
        (COALESCE(SUM(t.contributions),0)+COALESCE(SUM(e.opening_contributions),0))::text AS "employeeContributions",
        COALESCE(SUM(e.net_salary),0)::text AS net
      FROM windows w LEFT JOIN entries e ON e.ends>=w.starts AND e.ends<=$6::date
      LEFT JOIN LATERAL (
        SELECT SUM((line->>'amount')::numeric) FILTER (WHERE line->>'category'='PAYE') AS paye,
          SUM((line->>'amount')::numeric) FILTER (WHERE line->>'category' IN ('PENSION','HEALTH_INSURANCE','OTHER_STATUTORY')) AS contributions
        FROM jsonb_array_elements(e.lines) line
      ) t ON true GROUP BY w.basis,w.starts ORDER BY w.basis
    `,
      [
        row.companyId,
        row.employeeId,
        row.currency,
        calendar.from,
        financial.from,
        through,
      ],
    );
  }

  private async assertEmployeeInScope(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    employeeId: number,
  ) {
    const employee = await manager.getRepository(Employee).findOneBy({
      id: employeeId,
      company_id: companyId,
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.hrAccess.assertCanAccessEmployee(actor, employee);
  }
}

function finalizedValues(
  dto: PublishPayslipDto,
  proration: PayrollProration | null,
  wageAdjustment: PublishedPayslip['wageAdjustment'],
  internalLines?: FinanceSalaryLine[],
): PublishedValues {
  if (dto.confirmed_approved !== true) {
    throw new BadRequestException(
      'Confirm that the external payroll was approved.',
    );
  }

  const values = {
    reference: dto.reference,
    period: dto.period,
    currency: dto.currency,
    basicSalary: PayrollMoney.add(dto.basic_salary),
    proration,
    grossSalary: PayrollMoney.add(dto.gross_salary),
    netSalary: PayrollMoney.add(dto.net_salary),
    wageAdjustment,
    totalDeductions: PayrollMoney.add(dto.total_deductions),
    employerContributions: PayrollMoney.add(dto.employer_contributions),
    lines: (internalLines ?? dto.lines).map((line) => ({
      category: line.category,
      code: line.code,
      label: line.label,
      amount: PayrollMoney.add(line.amount),
      ...(internalLines && 'hiddenOnPayslip' in line && line.hiddenOnPayslip
        ? { hiddenOnPayslip: true as const }
        : {}),
    })),
    approvalReference: dto.approval_reference,
    paymentStatus: dto.payment_status,
    paymentDate: paymentDate(dto.payment_status, dto.payment_date),
  };

  let basic = 0n;
  let gross = 0n;
  let deductions = 0n;
  let employer = 0n;
  let hasBasicLine = false;
  for (const line of values.lines) {
    const amount = PayrollMoney.toCents(line.amount);
    if (amount < 0n && line.category !== LineCategory.ADJUSTMENT) {
      throw new BadRequestException(
        'Only adjustment lines may have a negative amount.',
      );
    }
    if (line.category === LineCategory.NON_CASH_BENEFIT) continue;
    if (line.category === LineCategory.EMPLOYER_CONTRIBUTION) {
      employer += amount;
    } else if (DEDUCTION_CATEGORIES.has(line.category)) {
      deductions += amount;
    } else {
      gross += amount;
      if (line.category === LineCategory.BASIC) {
        hasBasicLine = true;
        basic += amount;
      }
    }
  }

  const releases = wageAdjustment?.releases ?? [];
  const releaseOnly =
    values.lines.length === 0 &&
    proration === null &&
    !wageAdjustment?.hold &&
    releases.length > 0 &&
    releases.every(({ amount }) => PayrollMoney.toCents(amount) > 0n) &&
    PayrollMoney.add(...releases.map(({ amount }) => amount)) ===
      wageAdjustment?.payable;
  if (!hasBasicLine && !releaseOnly) {
    throw new BadRequestException('A basic salary line is required.');
  }
  if (
    basic !== PayrollMoney.toCents(values.basicSalary) ||
    gross !== PayrollMoney.toCents(values.grossSalary) ||
    deductions !== PayrollMoney.toCents(values.totalDeductions) ||
    employer !== PayrollMoney.toCents(values.employerContributions) ||
    gross - deductions !== PayrollMoney.toCents(values.netSalary)
  ) {
    throw new BadRequestException(
      'The payslip totals do not match the earnings, deductions and employer contribution lines.',
    );
  }
  return values;
}

function finalizedSignature(values: PublishedValues) {
  // A publication retry must never roll back a later payment status update.
  return stableStringify([
    values.reference,
    values.currency,
    values.basicSalary,
    values.proration,
    values.grossSalary,
    values.netSalary,
    values.wageAdjustment ?? null,
    values.totalDeductions,
    values.employerContributions,
    values.lines.map(({ category, code, label, amount, hiddenOnPayslip }) => [
      category,
      code,
      label,
      amount,
      hiddenOnPayslip === true,
    ]),
    values.approvalReference,
  ]);
}

function paymentDate(
  status: PublishedPayslipPaymentStatus,
  date: string | null | undefined,
) {
  if (status === PublishedPayslipPaymentStatus.PAID) {
    if (!date) {
      throw new BadRequestException(
        'A payment date is required for a paid payslip.',
      );
    }
    if (date > payrollBusinessDate()) {
      throw new BadRequestException(
        'The payment date cannot be in the future.',
      );
    }
    return date;
  }
  if (date) {
    throw new BadRequestException(
      'A payment date can only be recorded for a paid payslip.',
    );
  }
  return null;
}

function paymentAuditValues(row: PublishedPayslip) {
  return {
    payment_status: row.paymentStatus,
    payment_date: row.paymentDate,
    payment_reference_sha256: row.paymentReference
      ? createHash('sha256').update(row.paymentReference).digest('hex')
      : null,
  };
}

function financePayslip(row: PublishedPayslip): FinancePayslip {
  return {
    id: row.id,
    ...(row.payrollRunId != null && { payrollRunId: row.payrollRunId }),
    reference: row.reference,
    period: row.period,
    currency: row.currency,
    basicSalary: row.basicSalary,
    ...(row.proration ? { proration: row.proration } : {}),
    statementStart: row.statementStart ?? undefined,
    statementEnd: row.statementEnd ?? undefined,
    scheduledPaymentDate: row.scheduledPaymentDate ?? undefined,
    releasedAt: row.releaseAt?.toISOString(),
    issuanceRevision: row.issuanceRevision,
    frozenPresentation: Boolean(row.presentationSnapshot),
    grossSalary: row.grossSalary,
    netSalary: row.netSalary,
    ...(row.wageAdjustment && { wageAdjustment: row.wageAdjustment }),
    totalDeductions: row.totalDeductions,
    employerContributions: row.employerContributions,
    lines: row.lines.map(({ category, code, label, amount }) => ({
      category,
      code,
      label,
      amount,
    })),
    paymentStatus: row.paymentStatus,
    paymentDate: row.paymentDate,
    publishedAt: row.publishedAt.toISOString(),
  };
}

function employeePayslip(row: PublishedPayslip): FinancePayslip {
  const snapshot = row.presentationSnapshot;
  return {
    ...financePayslip(row),
    lines: employeePayslipLines(row.lines),
    ...(snapshot && {
      template: {
        version: snapshot.template.version,
        title: snapshot.template.title,
        layout: snapshot.template.layout,
        footer: snapshot.template.footer,
        protectPdf: snapshot.template.protectPdf,
        showPaymentDetails: snapshot.template.showPaymentDetails,
      },
      employeeDisplay: {
        name: snapshot.employee.name,
        department: snapshot.employee.department,
        branch: snapshot.employee.branch,
      },
    }),
  };
}

/** Keep the published totals itemized without exposing hidden component names or codes. */
export function employeePayslipLines(
  lines: FinanceSalaryLine[],
): FinanceSalaryLine[] {
  const individual: FinanceSalaryLine[] = [];
  const other = new Map<string, FinanceSalaryLine>();
  for (const { category, code, label, amount, hiddenOnPayslip } of lines) {
    const bucket = hiddenOnPayslip ? hiddenPayslipBucket(category) : undefined;
    if (!bucket) {
      individual.push({ category, code, label, amount });
      continue;
    }
    other.set(bucket.code, {
      ...bucket,
      amount: PayrollMoney.add(other.get(bucket.code)?.amount, amount),
    });
  }
  return [...individual, ...other.values()];
}

function hiddenPayslipBucket(category: FinanceSalaryLine['category']) {
  switch (category) {
    case LineCategory.BONUS:
    case LineCategory.OVERTIME:
    case LineCategory.ALLOWANCE:
    case LineCategory.ARREARS:
    case LineCategory.OTHER_EARNING:
      return {
        category: LineCategory.OTHER_EARNING,
        code: '__OTHER_EARNINGS',
        label: 'Other earnings',
      };
    case LineCategory.NON_CASH_BENEFIT:
      return {
        category,
        code: '__OTHER_BENEFITS',
        label: 'Other non-cash benefits',
      };
    case LineCategory.EMPLOYER_CONTRIBUTION:
      return {
        category,
        code: '__OTHER_CONTRIBUTIONS',
        label: 'Other employer contributions',
      };
    default:
      return undefined;
  }
}
