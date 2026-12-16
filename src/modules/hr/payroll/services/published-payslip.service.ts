import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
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
  ) {}

  async publish(
    actor: AuthenticatedUser,
    dto: PublishPayslipDto,
    transaction?: EntityManager,
    proration?: PayrollProration,
    wageAdjustment?: NonNullable<PublishedPayslip['wageAdjustment']>,
    payrollRunId?: number,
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
      const inserted = await repository
        .createQueryBuilder()
        .insert()
        .values({
          ...values,
          companyId,
          employeeId,
          payrollRunId: payrollRunId ?? null,
          publishedByCompanyUserId,
        })
        .orIgnore()
        .returning(['id'])
        .execute();
      const row = await repository.findOneByOrFail({
        companyId,
        employeeId,
        ...(payrollRunId == null
          ? { period: values.period, payrollRunId: IsNull() }
          : { payrollRunId }),
      });

      if ((inserted.raw as Array<{ id: number }>).length) {
        await this.audit.log(
          {
            actor,
            companyId,
            action: 'payroll.payslip.published',
            entityType: 'PUBLISHED_PAYSLIP',
            entityId: row.id,
            summary: { period: row.period },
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
      const saved = await repository.save(row);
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
    await manager.getRepository(PublishedPayslip).save(row);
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
    const row = await this.payslips.findOne({
      where: { companyId, employeeId, period },
      order: { id: 'DESC' },
    });
    return row ? employeePayslip(row) : null;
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
    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException(
        'The end date must be on or after the start date.',
      );
    }
    const page = query.page ?? 1;
    const limit = query.limit ?? 12;
    const qb = this.payslips
      .createQueryBuilder('payslip')
      .where('payslip.companyId = :companyId', { companyId })
      .andWhere('payslip.employeeId = :employeeId', { employeeId });

    if (query.year !== undefined) {
      qb.andWhere('payslip.period BETWEEN :yearStart AND :yearEnd', {
        yearStart: `${query.year}-01`,
        yearEnd: `${query.year}-12`,
      });
    }
    if (query.month !== undefined) {
      qb.andWhere('SUBSTRING(payslip.period, 6, 2) = :month', {
        month: String(query.month).padStart(2, '0'),
      });
    }
    if (query.from) {
      qb.andWhere('payslip.period >= :fromPeriod', {
        fromPeriod: query.from.slice(0, 7),
      });
    }
    if (query.to) {
      qb.andWhere('payslip.period <= :toPeriod', {
        toPeriod: query.to.slice(0, 7),
      });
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

    const [rows, total] = await qb
      .orderBy('payslip.period', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return { items: rows.map(employeePayslip), page, limit, total };
  }

  async findForEmployee(
    companyId: number,
    employeeId: number,
    id: number,
  ): Promise<FinancePayslip> {
    const row = await this.payslips.findOneBy({ companyId, employeeId, id });
    if (!row) throw new NotFoundException('Payslip not found.');
    const payslip = employeePayslip(row);
    if (row.payrollRunId) {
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
    const result = await this.listForEmployee(companyId, employeeId, {
      year,
      limit: 60,
    });
    return result.items;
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
  return { ...financePayslip(row), lines: employeePayslipLines(row.lines) };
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
