import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { DataSource, EntityManager, In, LessThanOrEqual } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeDocument } from '../../employees/entities/employee-document.entity';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import { PayrollEnrollmentInputs } from '../entities/payroll-enrollment-inputs.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import { EmployeePayrollComponentDto } from '../dto/employee-payroll-component.dto';
import {
  EmployeePayrollComponentChange,
  type EmployeePayrollComponentSection,
} from '../entities/employee-payroll-component.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollRecordStatusEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum as Method,
  SalaryComponentCategoryEnum as Category,
  SalaryComponentFrequencyEnum as Frequency,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import {
  assertSalaryChangeWindow,
  lockPayrollLifecycle,
} from './payroll-change-window';
import { PayrollMoney } from './payroll-money.util';
import type { PayrollPeriodCalculation } from './payroll-proration';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { earningAttendanceMetric } from '../earning-attendance-source';
import { quantifyMonthlyBenefit } from '../benefit-valuation';
import {
  loanBenefitMonthEnd,
  staffFinanceBenefit,
} from './staff-finance-benefit';
import {
  findSalaryComponentOn,
  resolveEarningRules,
} from './payroll-earning-rules';
import type { StructureLineWithComponent } from './salary-breakdown';
import { SalaryStructureResolver } from './salary-structures.service';

function manualComponent(component: SalaryComponent) {
  return (
    component.status === PayrollRecordStatusEnum.ACTIVE &&
    !component.statutorySchemeCode &&
    !['STAFF_LOAN', 'ADVANCE', 'OVERTIME'].includes(component.code) &&
    ![Method.STATUTORY, Method.INSTALMENT, Method.EMPLOYEE_SPECIFIC].includes(
      component.calculationMethod,
    ) &&
    !(
      component.category === Category.EARNING &&
      component.calculationMethod === Method.PERCENTAGE &&
      component.calculationBase === SalaryComponentBaseEnum.GROSS
    )
  );
}

/** Paid as days × a daily rate, e.g. per diem for an authorized trip. */
export function takesDailyInput(component: SalaryComponent) {
  return (
    component.calculationMethod === Method.DAILY_RATE &&
    component.category === Category.EARNING &&
    component.includeInGross &&
    !earningAttendanceMetric(component)
  );
}

/** A policy earning paid at intervals, e.g. the annual leave allowance. */
function takesPolicyInput(component: SalaryComponent) {
  return (
    component.calculationMethod === Method.POLICY_BASED &&
    component.category === Category.EARNING &&
    component.includeInGross &&
    !component.calculationConfig?.leave_type_code &&
    component.frequency !== Frequency.MONTHLY
  );
}

export function acceptsPeriodInput(component: SalaryComponent) {
  return (
    manualComponent(component) &&
    (takesDailyInput(component) ||
      takesPolicyInput(component) ||
      (component.code === 'ARREARS' &&
        component.category === Category.EARNING &&
        component.includeInGross) ||
      (component.code !== 'ARREARS' &&
        (component.calculationMethod === Method.VARIABLE ||
          (component.frequency === Frequency.ONE_OFF &&
            component.calculationMethod === Method.FIXED_AMOUNT)) &&
        (component.category !== Category.EMPLOYER_CONTRIBUTION ||
          component.allowEmployeeOverride)))
  );
}

/** The payable amount of a period input, from days × rate where that applies. */
export function periodInputAmount(
  component: SalaryComponent,
  input: { amount?: string; days?: string; daily_rate?: string },
): { amount: string; quantity: string | null; rate: string | null } {
  if (!takesDailyInput(component)) {
    if (input.days || input.daily_rate)
      throw new BadRequestException(
        'Days and a daily rate only apply to components paid per day.',
      );
    if (!input.amount || PayrollMoney.toCents(input.amount) <= 0n)
      throw new BadRequestException('Enter a positive amount.');
    return {
      amount: PayrollMoney.add(input.amount),
      quantity: null,
      rate: null,
    };
  }
  const configured = component.calculationConfig?.daily_rate || null;
  const rate = input.daily_rate || configured;
  if (!input.days || Number(input.days) <= 0 || !rate || Number(rate) <= 0)
    throw new BadRequestException(
      'Enter the number of days and the daily rate.',
    );
  if (
    configured &&
    !component.allowEmployeeOverride &&
    !new Decimal(rate).equals(configured)
  )
    throw new BadRequestException(
      `${component.name} is paid at the configured daily rate of ${configured}.`,
    );
  const amount = new Decimal(input.days)
    .times(rate)
    .toFixed(2, Decimal.ROUND_HALF_UP);
  if (input.amount && !new Decimal(input.amount).equals(amount))
    throw new BadRequestException(
      'The amount does not match the days and daily rate.',
    );
  if (PayrollMoney.toCents(amount) <= 0n)
    throw new BadRequestException('Enter a positive amount.');
  return { amount, quantity: input.days, rate: PayrollMoney.add(rate) };
}

export function componentSections(
  component: SalaryComponent,
): EmployeePayrollComponentSection[] {
  if (
    !manualComponent(component) ||
    !component.allowEmployeeOverride ||
    component.frequency !== Frequency.MONTHLY ||
    ![Method.FIXED_AMOUNT, Method.PERCENTAGE, Method.POLICY_BASED].includes(
      component.calculationMethod,
    )
  )
    return [];
  if (component.category === Category.EARNING)
    return component.includeInGross ? ['EARNING', 'BENEFIT'] : ['BENEFIT'];
  if (component.category === Category.EMPLOYER_CONTRIBUTION) return ['BENEFIT'];
  return ['DEDUCTION', 'BENEFIT', 'EXTERNAL_LOAN'];
}

export function replacesPlaceholder(line: StructureLineWithComponent) {
  return line.calculationMethod === Method.POLICY_BASED;
}

@Injectable()
export class EmployeePayrollComponentsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly resolver: SalaryStructureResolver,
    private readonly audit: PayrollAuditService,
  ) {}

  async workspace(actor: AuthenticatedUser, employeeId: number, page: number) {
    const companyId = await this.scope(actor, employeeId);
    const repository = this.dataSource.getRepository(
      EmployeePayrollComponentChange,
    );
    const where = { companyId, employeeId };
    const pageSize = 20;
    const [[history, total], drafts, approved, configured, settings] =
      await Promise.all([
        repository.findAndCount({
          where,
          order: { id: 'DESC' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        repository.find({
          where: { ...where, status: 'DRAFT' },
          order: { id: 'ASC' },
        }),
        repository.find({
          where: { ...where, status: 'APPROVED' },
          order: { effectiveFrom: 'DESC', id: 'DESC' },
        }),
        this.dataSource
          .getRepository(SalaryComponent)
          .find({ where: { companyId }, order: { name: 'ASC' } })
          .then((rows) =>
            resolveEarningRules(
              this.dataSource.manager,
              rows,
              payrollBusinessDate(),
            ),
          ),
        this.dataSource.getRepository(PayrollSettings).findOneBy({ companyId }),
      ]);
    const previousIds = history.flatMap((row) =>
      row.previousId ? [row.previousId] : [],
    );
    const [previous, members]: [
      EmployeePayrollComponentChange[],
      CompanyUser[],
    ] = await Promise.all([
      previousIds.length
        ? repository.findBy({ ...where, id: In(previousIds) })
        : [],
      history.length
        ? this.dataSource.getRepository(CompanyUser).find({
            where: {
              company_id: companyId,
              id: In(
                history.flatMap((row) =>
                  row.decidedBy
                    ? [row.requestedBy, row.decidedBy]
                    : [row.requestedBy],
                ),
              ),
            },
            relations: { user: true },
            select: { id: true, user: { first_name: true, last_name: true } },
          })
        : [],
    ]);
    const today = payrollBusinessDate();
    const latest = [
      ...new Map(
        approved.toReversed().map((row) => [row.componentCode, row]),
      ).values(),
    ];
    const current = [
      ...new Map(
        approved
          .toReversed()
          .filter((row) => row.effectiveFrom <= today)
          .map((row) => [row.componentCode, row]),
      ).values(),
    ].filter(
      (row) => !row.stopped && (!row.effectiveTo || row.effectiveTo >= today),
    );
    const scheduled = [
      ...new Map(
        approved
          .toReversed()
          .filter((row) => row.effectiveFrom > today)
          .map((row) => [`${row.componentCode}:${row.effectiveFrom}`, row]),
      ).values(),
    ];
    return {
      history,
      total,
      pageSize,
      drafts,
      current,
      scheduled,
      latest,
      previous,
      today,
      currency: settings?.currency,
      actors: Object.fromEntries(
        members.map(
          ({ id, user }) =>
            [
              id,
              [user?.first_name, user?.last_name].filter(Boolean).join(' '),
            ] as const,
        ),
      ),
      components: configured.map((component) => ({
        code: component.code,
        name: component.name,
        category: component.category,
        sections: componentSections(component),
        percentage: component.calculationMethod === Method.PERCENTAGE,
        base: component.calculationBase,
        taxable: component.includeInPaye,
        cash: component.includeInGross,
        prorate: component.prorate,
        benefitValuation: component.calculationConfig?.benefit_valuation,
      })),
    };
  }

  async create(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: EmployeePayrollComponentDto,
  ) {
    const companyId = await this.scope(actor, employeeId);
    const requestedBy = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(EmployeePayrollComponentChange);
      const row = repository.create({
        companyId,
        employeeId,
        requestedBy,
        status: 'DRAFT',
        componentCode: dto.component_code.trim().toUpperCase(),
        section: dto.section,
        effectiveFrom: dto.effective_from,
        effectiveTo: dto.effective_to ?? null,
        amount: dto.amount ?? null,
        valuationEvidence: dto.valuation_evidence ?? null,
        rate: dto.rate ?? null,
        stopped: dto.stopped ?? false,
        previousId: dto.previous_id ?? null,
        provider: dto.provider?.trim() || null,
        reference: dto.reference?.trim() || null,
        documentId: dto.document_id ?? null,
        reason: dto.reason.trim(),
      });
      await this.validate(manager, row);
      if (
        await repository.existsBy({
          companyId,
          employeeId,
          componentCode: row.componentCode,
          status: 'DRAFT',
        })
      )
        throw new ConflictException(
          'Review or cancel the outstanding draft for this component.',
        );
      const saved = await repository.save(row);
      await this.record(manager, actor, saved, null);
      return saved;
    });
  }

  async decide(
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
    version: number,
    status: 'APPROVED' | 'REJECTED' | 'CANCELLED',
    reason?: string,
  ) {
    const companyId = await this.scope(actor, employeeId);
    const memberId = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(EmployeePayrollComponentChange);
      const row = await repository.findOneBy({ companyId, employeeId, id });
      if (!row)
        throw new NotFoundException('Payroll component change not found.');
      if (row.status !== 'DRAFT' || row.version !== version)
        throw new ConflictException('Only the current draft can be reviewed.');
      const hrManaged = hasPermission(
        actor.permissions,
        'payroll:workflow-manage',
      );
      const selfPrepared = row.requestedBy === memberId;
      if (status === 'CANCELLED' ? !selfPrepared : selfPrepared && !hrManaged)
        throw new ForbiddenException(
          'The preparer may cancel the draft. A separate reviewer must decide it.',
        );
      if (status !== 'CANCELLED' && selfPrepared) {
        const employee = await manager
          .getRepository(Employee)
          .findOneByOrFail({ company_id: companyId, id: employeeId });
        await this.access.assertCanAccessEmployee(
          narrowActorToPermissions(actor, ['payroll:workflow-manage']),
          employee,
        );
        if (employee.company_user_id === memberId)
          throw new ForbiddenException(
            'You cannot approve a payroll component change you prepared for yourself.',
          );
      }
      if (status === 'REJECTED' && !reason?.trim())
        throw new BadRequestException('Enter a reason for rejection.');
      if (status === 'APPROVED') await this.validate(manager, row);
      const before = { ...row };
      row.status = status;
      row.decidedBy = memberId;
      row.decisionReason = reason?.trim() || null;
      const saved = await repository.save(row);
      await this.record(manager, actor, saved, before);
      return saved;
    });
  }

  private async validate(
    manager: EntityManager,
    row: EmployeePayrollComponentChange,
  ) {
    const { companyId, employeeId, componentCode } = row;
    const previous = await manager
      .getRepository(EmployeePayrollComponentChange)
      .findOne({
        where: { companyId, employeeId, componentCode, status: 'APPROVED' },
        order: { effectiveFrom: 'DESC', id: 'DESC' },
      });
    if (
      (previous?.id ?? null) !== row.previousId ||
      (previous && row.effectiveFrom < previous.effectiveFrom)
    )
      throw new ConflictException(
        'Reload the current assignment and use an effective date on or after its latest change.',
      );
    if (!row.reason || (row.effectiveTo && row.effectiveTo < row.effectiveFrom))
      throw new BadRequestException(
        'Enter a reason and an expiry on or after the effective date.',
      );
    await assertSalaryChangeWindow(
      manager,
      companyId,
      employeeId,
      row.effectiveFrom,
    );
    if (
      row.documentId &&
      !(await manager
        .getRepository(EmployeeDocument)
        .existsBy({ id: row.documentId, employee_id: employeeId }))
    )
      throw new BadRequestException(
        'Choose a supporting document belonging to this employee.',
      );
    if (row.stopped) {
      if (
        !previous ||
        previous.stopped ||
        row.amount ||
        row.rate ||
        row.valuationEvidence ||
        row.effectiveTo ||
        row.section !== previous.section
      )
        throw new BadRequestException(
          'Choose an existing assignment to stop and enter its stop date.',
        );
      return;
    }
    const component = await findSalaryComponentOn(
      manager,
      { companyId, code: componentCode },
      row.effectiveFrom,
    );
    if (!component || !componentSections(component).includes(row.section))
      throw new BadRequestException(
        'Choose a configured component that allows employee assignments in this section.',
      );
    const benefitValuation = component.calculationConfig?.benefit_valuation;
    if (
      benefitValuation &&
      (!row.valuationEvidence ||
        (row.id == null && row.amount !== null) ||
        row.rate)
    ) {
      throw new BadRequestException(
        'Enter the valuation evidence for this benefit. Payroll calculates the non-cash amount.',
      );
    }
    if (!benefitValuation && row.valuationEvidence) {
      throw new BadRequestException(
        'Valuation evidence applies to a configured non-cash benefit.',
      );
    }
    if (
      !benefitValuation &&
      (component.calculationMethod === Method.PERCENTAGE
        ? !row.rate ||
          Number(row.rate) <= 0 ||
          Number(row.rate) > 1000 ||
          Boolean(row.amount)
        : PayrollMoney.toCents(row.amount) <= 0n || Boolean(row.rate))
    )
      throw new BadRequestException(
        'Enter a positive amount or the configured percentage rate.',
      );
    if (
      (row.section !== 'EARNING' && !row.reference) ||
      (row.section === 'EXTERNAL_LOAN' && !row.provider)
    )
      throw new BadRequestException(
        'Enter the authorization reference and the provider for external loans.',
      );
    const salary = await manager
      .getRepository(EmployeeCompensationVersion)
      .findOne({
        where: {
          companyId,
          employeeId,
          effectiveFrom: LessThanOrEqual(row.effectiveFrom),
          status: In([
            EmployeeCompensationVersionStatusEnum.ACTIVE,
            EmployeeCompensationVersionStatusEnum.SCHEDULED,
          ]),
        },
        order: { effectiveFrom: 'DESC', id: 'DESC' },
      });
    if (benefitValuation && row.valuationEvidence) {
      const linkedLoan =
        benefitValuation === 'CONCESSIONAL_LOAN' &&
        row.valuationEvidence.staff_finance === '1';
      if (
        benefitValuation === 'VEHICLE' &&
        row.valuationEvidence.engine_cc != null &&
        salary?.currency !== 'TZS'
      ) {
        throw new BadRequestException(
          'Use the verified annual value in the payroll currency for this vehicle benefit.',
        );
      }
      if (benefitValuation === 'CONCESSIONAL_LOAN' && !salary) {
        throw new BadRequestException(
          'An approved basic salary is needed to value this loan benefit.',
        );
      }
      if (linkedLoan && salary?.currency !== 'TZS') {
        throw new BadRequestException(
          'Staff Finance loan valuation requires approved TZS payroll compensation.',
        );
      }
      const amount = linkedLoan
        ? await staffFinanceBenefit(
            manager,
            companyId,
            employeeId,
            row.effectiveFrom,
            loanBenefitMonthEnd(row.effectiveFrom),
            salary!.baseSalary,
            row.valuationEvidence,
          )
        : quantifyMonthlyBenefit(
            benefitValuation,
            row.valuationEvidence,
            salary?.baseSalary ?? '0',
          );
      if (
        !linkedLoan &&
        row.id != null &&
        PayrollMoney.toCents(row.amount) !== PayrollMoney.toCents(amount)
      ) {
        throw new ConflictException(
          'The benefit value changed after preparation. Cancel this draft and prepare it again.',
        );
      }
      row.amount = amount;
    }
    const structure = salary?.salaryStructureCode
      ? await this.resolver.resolve(
          companyId,
          salary.salaryStructureCode,
          row.effectiveFrom,
          manager,
        )
      : null;
    if (
      structure?.lines.some(
        (line) =>
          line.component.code === componentCode && !replacesPlaceholder(line),
      )
    )
      throw new BadRequestException(
        'This component is already in the salary structure. Change it through Salary Adjustments.',
      );
    const enrollments = await manager
      .getRepository(EmployeePayrollEnrollment)
      .find({
        select: { id: true },
        where: {
          companyId,
          employeeId,
          status: In([
            EmployeePayrollEnrollmentStatusEnum.ACTIVE,
            EmployeePayrollEnrollmentStatusEnum.APPROVED,
            EmployeePayrollEnrollmentStatusEnum.SCHEDULED,
          ]),
        },
      });
    const inputs = await manager.getRepository(PayrollEnrollmentInputs).findBy({
      enrollmentId: In(enrollments.map((enrollment) => enrollment.id)),
    });
    if (
      inputs.some(({ payload }) =>
        payload.deductions.some(
          (deduction) =>
            deduction.componentCode === componentCode &&
            (!row.effectiveTo || deduction.effectiveFrom <= row.effectiveTo) &&
            (!deduction.effectiveTo ||
              deduction.effectiveTo >= row.effectiveFrom),
        ),
      )
    )
      throw new BadRequestException(
        'This component overlaps a deduction authorized in payroll enrollment.',
      );
  }

  private async scope(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const employee = await this.dataSource
      .getRepository(Employee)
      .findOneBy({ company_id: companyId, id: employeeId });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.access.assertCanAccessEmployee(actor, employee);
    return companyId;
  }

  private record(
    manager: EntityManager,
    actor: AuthenticatedUser,
    row: EmployeePayrollComponentChange,
    before: EmployeePayrollComponentChange | null,
  ) {
    return this.audit.log(
      {
        actor,
        entityType: 'EMPLOYEE_PAYROLL_COMPONENT',
        entityId: row.id,
        action: `payroll.employee_component.${row.status.toLowerCase()}`,
        summary: {
          employeeId: row.employeeId,
          componentCode: row.componentCode,
          effectiveFrom: row.effectiveFrom,
        },
        beforeValues: before ? { ...before } : null,
        afterValues: { ...row },
      },
      manager,
    );
  }
}

export async function resolveEmployeePayrollComponents(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
  date: string,
  period?: PayrollPeriodCalculation,
) {
  const end = period?.snapshot.payableTo ?? date;
  const rows = await manager
    .getRepository(EmployeePayrollComponentChange)
    .find({
      where: {
        companyId,
        employeeId,
        effectiveFrom: LessThanOrEqual(end),
        status: 'APPROVED',
      },
      order: { effectiveFrom: 'ASC', id: 'ASC' },
    });
  const byCode = new Map<string, EmployeePayrollComponentChange[]>();
  for (const row of rows) {
    const list = byCode.get(row.componentCode) ?? [];
    list.push(row);
    byCode.set(row.componentCode, list);
  }
  const catalog = byCode.size
    ? await manager
        .getRepository(SalaryComponent)
        .findBy({ companyId, code: In([...byCode.keys()]) })
    : [];
  const components = await resolveEarningRules(
    manager,
    catalog,
    period?.snapshot.periodStart ?? date,
  );
  const lines: StructureLineWithComponent[] = [];
  const problems: string[] = [];
  const revisions: number[] = [];
  let linkedLoanCode: string | undefined;
  for (const [code, changes] of byCode) {
    const component = components.find((entry) => entry.code === code);
    const hasLinkedLoan =
      component?.calculationConfig?.benefit_valuation === 'CONCESSIONAL_LOAN' &&
      changes.some(
        ({ valuationEvidence }) => valuationEvidence?.staff_finance === '1',
      );
    const proration = component?.prorate ? period : undefined;
    const datedLines: StructureLineWithComponent[] = [];
    for (const [index, row] of changes.entries()) {
      const next = changes[index + 1];
      const linkedLoan =
        hasLinkedLoan && row.valuationEvidence?.staff_finance === '1';
      const start =
        (linkedLoan ? period : proration)?.snapshot.payableFrom ?? end;
      const from = row.effectiveFrom > start ? row.effectiveFrom : start;
      const to = [
        end,
        row.effectiveTo ?? end,
        next ? addDaysToDateOnly(next.effectiveFrom, -1) : end,
      ].sort()[0];
      if (row.stopped || from > to) continue;
      const days = proration?.count(from, to) ?? 0;
      if (!linkedLoan && proration && days === 0) continue;
      if (
        !component ||
        !componentSections(component).includes(row.section) ||
        (component.calculationMethod === Method.PERCENTAGE) !==
          (row.rate !== null)
      ) {
        problems.push(
          `${code} has an assignment whose payroll configuration changed.`,
        );
        continue;
      }
      if (linkedLoan && linkedLoanCode && linkedLoanCode !== code) {
        problems.push(
          'Use one Staff Finance benefit assignment for the employee’s combined loan balance.',
        );
        continue;
      }
      const amount =
        linkedLoan && period
          ? await staffFinanceBenefit(
              manager,
              companyId,
              employeeId,
              from,
              to,
              period.snapshot.monthlyBasicSalary,
              row.valuationEvidence!,
            )
          : row.amount;
      if (linkedLoan) linkedLoanCode = code;
      datedLines.push({
        component,
        amount,
        percentage: row.rate,
        calculationBase: component.calculationBase,
        calculationMethod:
          row.rate !== null ? Method.PERCENTAGE : Method.FIXED_AMOUNT,
        applicability: StructureLineApplicabilityEnum.ALWAYS,
        displayOrder: component.displayOrder,
        employeeAssignment: true,
        ...(linkedLoan && period ? { periodAmount: true as const } : {}),
        payableDates: proration && !linkedLoan ? { from, to, days } : undefined,
      });
      revisions.push(row.id);
    }
    const assignedDays = datedLines.reduce(
      (total, line) => total + (line.payableDates?.days ?? 0),
      0,
    );
    const totalDays = proration?.componentDivisor(assignedDays);
    for (const line of datedLines) {
      if (line.payableDates && totalDays !== undefined)
        line.payableDates.totalDays = totalDays;
      lines.push(line);
    }
  }
  return { lines, problems, revisions };
}
