import { Injectable } from '@nestjs/common';
import {
  DataSource,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
} from 'typeorm';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import type { FinanceSalaryLine } from '../entities/published-payslip.entity';
import { EmployeePayrollEnrollmentStatusEnum } from '../payroll.enums';
import { EnrollmentReadinessService } from './enrollment-readiness.service';
import { PayrollMoney } from './payroll-money.util';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { earningsRounding, payrollYear } from './payroll-period-settings';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import {
  employeePayslipLines,
  PublishedPayslipService,
} from './published-payslip.service';
import { buildSalaryBreakdown } from './salary-breakdown';
import { SalaryStructureResolver } from './salary-structures.service';
import { getYtd, openingBalanceV2 } from '../opening-balances/payroll-ytd';

const approvedStatuses = [
  EmployeeCompensationVersionStatusEnum.ACTIVE,
  EmployeeCompensationVersionStatusEnum.SUPERSEDED,
];

const estimateCategories: Partial<
  Record<string, FinanceSalaryLine['category']>
> = {
  BASIC: 'BASIC',
  BASIC_SALARY: 'BASIC',
  HOUSE: 'ALLOWANCE',
  HOUSING: 'ALLOWANCE',
  TRANSPORT: 'ALLOWANCE',
  MEAL: 'ALLOWANCE',
  PHONE: 'ALLOWANCE',
  RESPONSIBILITY: 'ALLOWANCE',
  ACTING: 'ALLOWANCE',
  PER_DIEM: 'ALLOWANCE',
  LEAVE_ALLOWANCE: 'ALLOWANCE',
  BONUS: 'BONUS',
  COMMISSION: 'BONUS',
  INCENTIVE: 'BONUS',
  OVERTIME: 'OVERTIME',
  ARREARS: 'ARREARS',
  PAYE: 'PAYE',
  NSSF: 'PENSION',
  NSSF_EE: 'PENSION',
  PSSSF: 'PENSION',
  PSSSF_EE: 'PENSION',
  NHIF: 'HEALTH_INSURANCE',
  NHIF_EE: 'HEALTH_INSURANCE',
  HESLB: 'OTHER_STATUTORY',
  STAFF_LOAN: 'LOAN',
  ADVANCE: 'SALARY_ADVANCE',
  SALARY_ADVANCE: 'SALARY_ADVANCE',
};

function payrollLine(
  code: string,
  label: string,
  amount: string,
  kind: string,
  nonCash?: true,
): FinanceSalaryLine {
  const category = nonCash
    ? 'NON_CASH_BENEFIT'
    : kind === 'EMPLOYER_CONTRIBUTION'
      ? 'EMPLOYER_CONTRIBUTION'
      : (estimateCategories[code] ??
        (kind === 'EARNING' ? 'OTHER_EARNING' : 'OTHER_DEDUCTION'));
  return { code, label, amount, category };
}

type SalaryEstimate = {
  period: string;
  currency: string;
  basicSalary: string;
  grossSalary: string | null;
  netSalary: string | null;
  totalDeductions: string | null;
  employerContributions: string | null;
  lines: FinanceSalaryLine[];
};

@Injectable()
export class MyFinanceOverviewService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly payslips: PublishedPayslipService,
    private readonly readiness: EnrollmentReadinessService,
    private readonly structures: SalaryStructureResolver,
  ) {}

  async overview(companyId: number, employeeId: number) {
    const day = payrollBusinessDate();
    const month = day.slice(0, 7);
    const payslip = await this.payslips.currentForEmployee(
      companyId,
      employeeId,
      month,
    );
    return {
      month,
      payslip,
      estimate: payslip
        ? null
        : await this.estimate(companyId, employeeId, day),
    };
  }

  async history(
    companyId: number,
    employeeId: number,
    requestedYear?: number | string,
    basis: 'calendar' | 'financial' = 'calendar',
  ) {
    const today = payrollBusinessDate();
    const settings =
      basis === 'financial'
        ? await this.dataSource
            .getRepository(PayrollSettings)
            .findOneBy({ companyId })
        : null;
    const month = settings?.financialYearStartMonth ?? 1;
    const year =
      requestedYear === undefined
        ? payrollYear(today, month).year
        : Number(requestedYear);
    const window = payrollYear(
      `${year}-${String(month).padStart(2, '0')}-01`,
      month,
    );
    const enabled = await openingBalanceV2(this.dataSource, companyId);
    const [statements, compensation, opening, totals] = await Promise.all([
      this.payslips.employeeHistory(
        companyId,
        employeeId,
        window.from,
        window.to,
      ),
      this.dataSource
        .getRepository(EmployeeCompensationVersion)
        .createQueryBuilder('compensation')
        .select([
          'compensation.id',
          'compensation.effectiveFrom',
          'compensation.baseSalary',
          'compensation.currency',
        ])
        .where(
          'compensation.companyId = :companyId AND compensation.employeeId = :employeeId',
          { companyId, employeeId },
        )
        .andWhere('compensation.status IN (:...approvedStatuses)', {
          approvedStatuses,
        })
        .andWhere('compensation.effectiveFrom BETWEEN :first AND :last', {
          first: window.from,
          last: window.to < today ? window.to : today,
        })
        .orderBy('compensation.effectiveFrom', 'DESC')
        .addOrderBy('compensation.id', 'DESC')
        .getMany(),
      enabled
        ? []
        : this.dataSource.query<
            {
              currency: string;
              entries: number;
              gross: string;
              net: string;
              deductions: string;
              employerContributions: string;
            }[]
          >(
            `
        SELECT l.currency,COUNT(*)::int AS entries,SUM(l.amount)::text AS gross,
          SUM((l.detail#>>'{ytd,net}')::numeric)::text AS net,SUM((l.detail#>>'{ytd,deductions}')::numeric)::text AS deductions,
          SUM((l.detail#>>'{ytd,employer_contributions}')::numeric)::text AS "employerContributions"
        FROM payroll_opening_obligation_lines l JOIN payroll_opening_obligation_batches b ON (b.company_id,b.id)=(l.company_id,l.batch_id)
        WHERE (l.company_id,l.employee_id)=($1,$2) AND l.kind='YTD' AND b.status='POSTED' AND l.source_on BETWEEN $3 AND $4
        GROUP BY l.currency ORDER BY l.currency`,
            [
              companyId,
              employeeId,
              window.from,
              window.to < today ? window.to : today,
            ],
          ),
      enabled
        ? getYtd(
            this.dataSource,
            companyId,
            employeeId,
            year,
            window.to < today ? window.to : today,
            { from: window.from },
          )
        : undefined,
    ]);
    return {
      year,
      statements,
      ...(opening.length > 0 && { opening }),
      ...(totals && { totals }),
      ...(basis === 'financial' && { from: window.from, to: window.to }),
      adjustments: compensation.map((row) => ({
        effectiveFrom: row.effectiveFrom,
        basicSalary: row.baseSalary,
        currency: row.currency,
      })),
    };
  }

  private async estimate(
    companyId: number,
    employeeId: number,
    date: string,
  ): Promise<SalaryEstimate | null> {
    const manager = this.dataSource.manager;
    const dates = [IsNull(), MoreThanOrEqual(date)];
    const [compensation, enrollment] = await Promise.all([
      manager.getRepository(EmployeeCompensationVersion).findOne({
        where: dates.map((effectiveTo) => ({
          companyId,
          employeeId,
          effectiveTo,
          effectiveFrom: LessThanOrEqual(date),
          status: In(approvedStatuses),
        })),
        order: { effectiveFrom: 'DESC', id: 'DESC' },
      }),
      manager.getRepository(EmployeePayrollEnrollment).findOneBy(
        dates.map((effectiveTo) => ({
          companyId,
          employeeId,
          effectiveTo,
          effectiveFrom: LessThanOrEqual(date),
          status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
        })),
      ),
    ]);
    if (!compensation) return null;

    const basicSalary = PayrollMoney.add(compensation.baseSalary);
    const estimate: SalaryEstimate = {
      period: date.slice(0, 7),
      currency: compensation.currency,
      basicSalary,
      grossSalary: null,
      netSalary: null,
      totalDeductions: null,
      employerContributions: null,
      lines: [
        {
          code: 'BASIC',
          label: 'Basic salary',
          amount: basicSalary,
          category: 'BASIC',
        },
      ],
    };

    // The enrollment preview reads due installments and applicable schemes, but posts nothing.
    // Only offer its net estimate for an active assignment matching the effective salary.
    if (enrollment && enrollment.compensationVersionId === compensation.id) {
      const { validation } = await this.readiness.evaluate(
        undefined,
        manager,
        enrollment,
        date,
      );
      if (validation.ready && validation.firstPeriod && validation.preview) {
        const { preview } = validation;
        return {
          ...estimate,
          grossSalary: preview.grossPay,
          netSalary: preview.netPay,
          totalDeductions: preview.totalDeductions,
          employerContributions: PayrollMoney.add(
            ...preview.lines
              .filter((line) => line.category === 'EMPLOYER_CONTRIBUTION')
              .map((line) => line.amount),
          ),
          lines: employeePayslipLines(
            preview.lines.map((line) => ({
              ...payrollLine(
                line.code,
                line.name,
                line.amount,
                line.category,
                line.nonCash,
              ),
              hiddenOnPayslip: line.hiddenOnPayslip,
            })),
          ),
        };
      }
    }

    if (!compensation.salaryStructureCode) return estimate;
    const resolved = await this.structures.resolve(
      companyId,
      compensation.salaryStructureCode,
      date,
      manager,
    );
    if (!resolved?.lines.length) return estimate;
    // Without verified period context, show only contractual earnings. No statutory or net amounts are inferred.
    const breakdown = buildSalaryBreakdown({
      lines: resolved.lines,
      baseSalary: compensation.baseSalary,
      overrides: compensation.componentOverrides,
      earningRounding: earningsRounding(
        await manager.getRepository(PayrollSettings).findOneBy({ companyId }),
      ),
      statutorySchemes: [],
      statutoryContext: { memberships: [], loanBeneficiary: false },
    });
    return {
      ...estimate,
      grossSalary: breakdown.earnings.length ? breakdown.gross_pay : null,
      lines: employeePayslipLines(
        breakdown.earnings.map((line) => ({
          ...payrollLine(
            line.component_code,
            line.component_name,
            line.amount,
            line.category,
            line.non_cash,
          ),
          ...(!line.show_on_payslip ? { hiddenOnPayslip: true as const } : {}),
        })),
      ),
    };
  }
}
