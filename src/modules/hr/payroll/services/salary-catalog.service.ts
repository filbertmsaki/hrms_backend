import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import { LeaveType } from '../../leave/entities/leave-type.entity';
import { SaveSalaryComponentDto } from '../dto/payroll-setup.dto';
import { SalaryComponent } from '../entities/salary-component.entity';
import { PayrollEarningRule } from '../entities/payroll-earning-rule.entity';
import { PayrollAccountingMapping } from '../entities/payroll-accounting.entities';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import {
  SalaryStructure,
  SalaryStructureLine,
} from '../entities/salary-structure.entities';
import { StatutoryScheme } from '../entities/statutory.entities';
import {
  PayrollPeriodStatusEnum,
  PayrollRecordStatusEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryComponentFrequencyEnum,
  SalaryStructureStatusEnum,
} from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import {
  assertPayrollSetupReviewPermission,
  payrollSetupSelfApprovalAllowed,
} from './payroll-self-approval';
import {
  assertExpectedVersion,
  cleanText,
  money,
  normalizeCode,
  percent,
  payrollBusinessDate,
} from './payroll-setup.helpers';
import {
  ensureEarningRuleBaseline,
  resolveEarningRules,
} from './payroll-earning-rules';
import { earningFormulaOrder, parseEarningFormula } from './earning-formula';

const LIVE_STRUCTURE_STATUSES = [
  SalaryStructureStatusEnum.DRAFT,
  SalaryStructureStatusEnum.PENDING_APPROVAL,
  SalaryStructureStatusEnum.ACTIVE,
];

type ComponentRuleInput = Pick<
  SaveSalaryComponentDto,
  | 'category'
  | 'calculation_method'
  | 'calculation_base'
  | 'default_amount'
  | 'default_percentage'
  | 'calculation_config'
  | 'statutory_scheme_code'
  | 'include_in_gross'
  | 'include_in_paye'
  | 'include_in_pension'
  | 'include_in_sdl'
  | 'include_in_wcf'
  | 'include_in_consolidated_salary'
  | 'allow_employee_override'
  | 'statutory_treatment_note'
>;

/**
 * Rules that keep components consistent and statutory treatment lawful:
 * Cash earnings enter gross pay. Earnings use the statutory inclusion flags.
 */
export function salaryComponentProblems(input: ComponentRuleInput) {
  const problems: string[] = [];
  const earning = input.category === SalaryComponentCategoryEnum.EARNING;
  const statutoryFlags = [
    input.include_in_paye,
    input.include_in_pension,
    input.include_in_sdl,
    input.include_in_wcf,
  ];
  const method = input.calculation_method;
  const attendance = input.calculation_config?.attendance_metric;
  if (
    input.calculation_config?.period_input_source &&
    (!earning ||
      method !== SalaryComponentCalculationEnum.VARIABLE ||
      input.allow_employee_override)
  )
    problems.push(
      'A payroll input source requires a variable earning without employee overrides.',
    );
  if (
    attendance &&
    (!earning ||
      method !==
        (attendance === 'qualifying_shift_work'
          ? SalaryComponentCalculationEnum.DAILY_RATE
          : SalaryComponentCalculationEnum.HOURLY_FORMULA))
  ) {
    problems.push(
      'Shift allowance uses a daily rate. Other attendance earnings use an hourly calculation.',
    );
  }
  if (
    attendance === 'qualifying_shift_work' &&
    !(Number(input.calculation_config?.daily_rate) > 0)
  ) {
    problems.push('Enter the amount for each qualifying shift.');
  }
  if (method === SalaryComponentCalculationEnum.FORMULA) {
    if (!input.calculation_config?.formula?.trim())
      problems.push('Enter a payroll formula.');
    if (input.allow_employee_override)
      problems.push(
        'The formula calculates the amount. Employee overrides cannot replace it.',
      );
  } else if (input.calculation_config?.formula) {
    problems.push(
      'Choose Formula as the calculation method to use an expression.',
    );
  }
  if (earning) {
    if (
      statutoryFlags.some((flag) => !flag) &&
      !input.statutory_treatment_note?.trim()
    )
      problems.push(
        'Record the legal basis (statutory treatment note) for excluding this earning from PAYE, pension, SDL or WCF.',
      );
  } else if (
    input.include_in_gross ||
    input.include_in_consolidated_salary ||
    statutoryFlags.some(Boolean)
  ) {
    problems.push(
      'Deductions and employer contributions are not part of gross salary or statutory bases.',
    );
  }
  if (method === SalaryComponentCalculationEnum.STATUTORY) {
    if (earning)
      problems.push(
        'Statutory components are deductions or employer contributions.',
      );
    if (!input.statutory_scheme_code?.trim())
      problems.push('Choose the statutory scheme this component carries.');
    if (input.allow_employee_override)
      problems.push('Statutory amounts cannot be overridden per employee.');
  } else if (input.statutory_scheme_code?.trim()) {
    problems.push('Only statutory components link to a statutory scheme.');
  }
  if (method === SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC && !earning)
    problems.push(
      'Employee-specific amounts are for earnings such as Basic Salary.',
    );
  if (
    (method === SalaryComponentCalculationEnum.PERCENTAGE ||
      method === SalaryComponentCalculationEnum.HOURLY_FORMULA) &&
    !input.calculation_base
  )
    problems.push(
      'Choose what the component is calculated from (basic or gross).',
    );
  if (
    method === SalaryComponentCalculationEnum.HOURLY_FORMULA &&
    !(
      Number(input.calculation_config?.hourly_multiplier) > 0 &&
      Number(input.calculation_config?.monthly_hours_divisor) > 0
    )
  )
    problems.push(
      'Enter a positive hourly multiplier and monthly hours divisor.',
    );
  if (
    method === SalaryComponentCalculationEnum.HOURLY_FORMULA &&
    input.calculation_base !== SalaryComponentBaseEnum.BASIC
  )
    problems.push('Hourly attendance earnings use basic salary.');
  if (
    input.default_percentage &&
    method !== SalaryComponentCalculationEnum.PERCENTAGE
  )
    problems.push(
      'A default percentage applies only to percentage components.',
    );
  if (
    input.default_amount &&
    method !== SalaryComponentCalculationEnum.FIXED_AMOUNT
  )
    problems.push('A default amount applies only to fixed-amount components.');
  return problems;
}

@Injectable()
export class SalaryCatalogService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(SalaryComponent)
    private readonly componentRepository: Repository<SalaryComponent>,
  ) {}

  /* ---------- Step 4: Salary components ---------- */

  async listComponents(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const rows = await this.componentRepository.find({
      where: { companyId },
      order: { category: 'ASC', displayOrder: 'ASC', code: 'ASC' },
    });
    const components = await resolveEarningRules(
      this.dataSource.manager,
      rows,
      payrollBusinessDate(),
    );
    const earningIds = components
      .filter(
        ({ category }) => category === SalaryComponentCategoryEnum.EARNING,
      )
      .map(({ id }) => id);
    const pending = earningIds.length
      ? await this.dataSource
          .getRepository(PayrollEarningRule)
          .findBy({ componentId: In(earningIds), status: 'PENDING' })
      : [];
    const byId = new Map(pending.map((rule) => [rule.componentId, rule]));
    const mappings = await this.dataSource
      .getRepository(PayrollAccountingMapping)
      .find({
        where: { companyId },
        relations: { debitAccount: true, creditAccount: true },
      });
    const withGl = new Set(
      mappings
        .filter(
          ({ debitAccount, creditAccount }) =>
            debitAccount?.status === PayrollRecordStatusEnum.ACTIVE &&
            creditAccount?.status === PayrollRecordStatusEnum.ACTIVE,
        )
        .map(({ componentId }) => componentId),
    );
    return components.map((component) => ({
      ...component,
      hasActiveGlMapping: withGl.has(component.id),
      ...(byId.has(component.id) && { pendingRule: byId.get(component.id) }),
    }));
  }

  earningLeaveTypes(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.getRepository(LeaveType).find({
      where: { company_id: companyId },
      select: { code: true, name: true },
      order: { name: 'ASC' },
    });
  }

  async createComponent(actor: AuthenticatedUser, dto: SaveSalaryComponentDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(SalaryComponent);
      if (await repository.existsBy({ companyId, code: dto.code }))
        throw new ConflictException(
          `A salary component with code ${dto.code} already exists.`,
        );
      const values = await this.componentValues(manager, companyId, dto);
      const earning = dto.category === SalaryComponentCategoryEnum.EARNING;
      const effectiveFrom = dto.effective_from ?? payrollBusinessDate();
      if (earning && effectiveFrom < payrollBusinessDate()) {
        throw new BadRequestException(
          'An earning rule must start today or later. Use payroll corrections for prior pay.',
        );
      }
      const component = await repository.save(
        repository.create({
          ...values,
          companyId,
          code: dto.code,
          isSystem: false,
          status: earning
            ? PayrollRecordStatusEnum.INACTIVE
            : PayrollRecordStatusEnum.ACTIVE,
          initialEarningReviewRequired: earning,
          createdByCompanyUserId: actor.companyMembershipId ?? null,
          updatedByCompanyUserId: actor.companyMembershipId ?? null,
        }),
      );
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.component.created',
          entityType: 'SALARY_COMPONENT',
          entityId: component.id,
          afterValues: { ...component },
        },
        manager,
      );
      if (!earning) return component;
      const pendingRule = await this.submitEarningRule(
        manager,
        actor,
        component,
        effectiveFrom,
        values,
      );
      return { ...component, pendingRule };
    });
  }

  async updateComponent(
    actor: AuthenticatedUser,
    id: number,
    dto: SaveSalaryComponentDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(SalaryComponent);
      const component = await repository.findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!component)
        throw new NotFoundException('Salary component not found.');
      assertExpectedVersion(component, dto.expected_version, 'The component');
      if (dto.code !== component.code)
        throw new BadRequestException(
          'A component code cannot change; it is referenced by salary structures and employee records.',
        );
      const earning =
        component.category === SalaryComponentCategoryEnum.EARNING;
      if (earning !== (dto.category === SalaryComponentCategoryEnum.EARNING)) {
        throw new BadRequestException(
          'Create a component with a new code to change whether it is an earning.',
        );
      }
      const effectiveFrom = dto.effective_from ?? payrollBusinessDate();
      const [current] = await resolveEarningRules(
        manager,
        [component],
        effectiveFrom,
      );
      if (component.isSystem) {
        const locked: [string, unknown, unknown][] = [
          ['category', dto.category, component.category],
          [
            'calculation method',
            dto.calculation_method,
            component.calculationMethod,
          ],
          [
            'statutory scheme',
            normalizeCode(dto.statutory_scheme_code),
            component.statutorySchemeCode,
          ],
          ['gross inclusion', dto.include_in_gross, component.includeInGross],
          ['PAYE inclusion', dto.include_in_paye, component.includeInPaye],
          [
            'pension inclusion',
            dto.include_in_pension,
            component.includeInPension,
          ],
          ['SDL inclusion', dto.include_in_sdl, component.includeInSdl],
          ['WCF inclusion', dto.include_in_wcf, component.includeInWcf],
          [
            'Consolidated salary inclusion',
            dto.include_in_consolidated_salary ??
              current.includeInConsolidatedSalary,
            component.includeInConsolidatedSalary,
          ],
        ];
        const changed = locked.filter(([, next, current]) => next !== current);
        if (changed.length)
          throw new BadRequestException(
            `System component ${component.code}: ${changed.map(([label]) => label).join(', ')} cannot change.`,
          );
      }
      const before = { ...component };
      const values = await this.componentValues(manager, companyId, {
        ...dto,
        include_in_consolidated_salary:
          dto.include_in_consolidated_salary ??
          current.includeInConsolidatedSalary,
        report_group:
          dto.report_group === undefined && dto.category === component.category
            ? current.reportGroup
            : dto.report_group,
      });
      if (earning) {
        if (effectiveFrom < payrollBusinessDate()) {
          throw new BadRequestException(
            'An earning rule must start today or later. Use payroll corrections for prior pay.',
          );
        }
        if (
          values.calculationMethod !== current.calculationMethod ||
          values.calculationBase !== current.calculationBase
        ) {
          const structures = await this.structuresUsing(companyId, {
            componentId: component.id,
          });
          if (structures.length) {
            throw new ConflictException(
              `Change the calculation method using a new component and a new structure version. ${component.code} is used by ${structures.join(', ')}.`,
            );
          }
        }
        const rules = manager.getRepository(PayrollEarningRule);
        if (
          await rules.existsBy({ componentId: component.id, status: 'PENDING' })
        ) {
          throw new ConflictException(
            'Approve or reject the pending earning rule first.',
          );
        }
        if (!component.initialEarningReviewRequired)
          await ensureEarningRuleBaseline(manager, component);
        const pendingRule = await this.submitEarningRule(
          manager,
          actor,
          component,
          effectiveFrom,
          values,
        );
        const [active] = await resolveEarningRules(
          manager,
          [component],
          payrollBusinessDate(),
        );
        return { ...active, pendingRule };
      }
      Object.assign(component, values, {
        updatedByCompanyUserId: actor.companyMembershipId ?? null,
      });
      const saved = await repository.save(component);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.component.updated',
          entityType: 'SALARY_COMPONENT',
          entityId: saved.id,
          beforeValues: before,
          afterValues: { ...saved },
        },
        manager,
      );
      return saved;
    });
  }

  private async submitEarningRule(
    manager: EntityManager,
    actor: AuthenticatedUser,
    component: SalaryComponent,
    effectiveFrom: string,
    settings: PayrollEarningRule['settings'],
  ) {
    const repository = manager.getRepository(PayrollEarningRule);
    const rule = await repository.save(
      repository.create({
        componentId: component.id,
        effectiveFrom,
        status: 'PENDING',
        settings,
        preparedBy: this.hrAccessService.ensureActorMembershipId(actor),
      }),
    );
    await this.auditService.log(
      {
        actor,
        companyId: component.companyId,
        action: 'payroll.earning_rule.submitted',
        entityType: 'SALARY_COMPONENT',
        entityId: component.id,
        afterValues: { ruleId: rule.id, effectiveFrom, ...settings },
      },
      manager,
    );
    return rule;
  }

  async earningRuleHistory(actor: AuthenticatedUser, componentId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (
      !(await this.componentRepository.existsBy({
        id: componentId,
        companyId,
        category: SalaryComponentCategoryEnum.EARNING,
      }))
    ) {
      throw new NotFoundException('Earning component not found.');
    }
    return this.dataSource.getRepository(PayrollEarningRule).find({
      where: { componentId },
      order: { effectiveFrom: 'DESC', id: 'DESC' },
    });
  }

  async reviewEarningRule(
    actor: AuthenticatedUser,
    componentId: number,
    ruleId: number,
    approved: boolean,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const reviewer = this.hrAccessService.ensureActorMembershipId(actor);
    assertPayrollSetupReviewPermission(
      actor,
      'payroll:config',
      'payroll:structure-approve',
    );
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const component = await manager.getRepository(SalaryComponent).findOne({
        where: {
          id: componentId,
          companyId,
          category: SalaryComponentCategoryEnum.EARNING,
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (!component)
        throw new NotFoundException('Earning component not found.');
      const repository = manager.getRepository(PayrollEarningRule);
      const rule = await repository.findOneBy({ componentId, id: ruleId });
      if (!rule) throw new NotFoundException('Earning rule not found.');
      const status = approved ? 'APPROVED' : 'REJECTED';
      if (rule.status === status) return rule;
      if (rule.status !== 'PENDING')
        throw new ConflictException(
          'This earning rule has already been reviewed.',
        );
      if (
        approved &&
        rule.preparedBy === reviewer &&
        !(await payrollSetupSelfApprovalAllowed(manager, companyId, actor))
      )
        throw new ForbiddenException(
          'A different payroll administrator must approve this earning rule.',
        );
      if (approved && rule.effectiveFrom < payrollBusinessDate()) {
        throw new ConflictException(
          'The proposed effective date has passed. Reject the rule and submit it with a new date.',
        );
      }
      if (
        approved &&
        (await manager
          .getRepository(PayrollPeriod)
          .createQueryBuilder('period')
          .where({
            companyId,
            status: In([
              PayrollPeriodStatusEnum.LOCKED,
              PayrollPeriodStatusEnum.CLOSED,
            ]),
          })
          .andWhere('period.endDate >= :effectiveFrom', {
            effectiveFrom: rule.effectiveFrom,
          })
          .getExists())
      ) {
        throw new ConflictException(
          'This earning rule would change a locked period. Choose a later date.',
        );
      }
      if (approved && rule.settings.calculationConfig?.formula) {
        await this.validateEarningFormula(
          manager,
          companyId,
          component.code,
          rule.settings.calculationConfig.formula,
          rule.effectiveFrom,
          component.category,
        );
      }
      rule.status = status;
      rule.reviewedBy = reviewer;
      if (
        approved &&
        component.initialEarningReviewRequired &&
        !(await repository.existsBy({ componentId, status: 'APPROVED' }))
      ) {
        component.status = PayrollRecordStatusEnum.ACTIVE;
        await manager.getRepository(SalaryComponent).save(component);
      }
      const saved = await repository.save(rule);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: approved
            ? 'payroll.earning_rule.approved'
            : 'payroll.earning_rule.rejected',
          entityType: 'SALARY_COMPONENT',
          entityId: component.id,
          summary: { ruleId, effectiveFrom: rule.effectiveFrom },
        },
        manager,
      );
      return saved;
    });
  }

  async setComponentStatus(
    actor: AuthenticatedUser,
    id: number,
    status: PayrollRecordStatusEnum,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const component = await this.componentRepository.findOneBy({
      id,
      companyId,
    });
    if (!component) throw new NotFoundException('Salary component not found.');
    if (
      status === PayrollRecordStatusEnum.ACTIVE &&
      component.initialEarningReviewRequired &&
      !(await this.dataSource
        .getRepository(PayrollEarningRule)
        .existsBy({ componentId: id, status: 'APPROVED' }))
    ) {
      throw new ConflictException(
        'Approve the initial earning rule before activating this component.',
      );
    }
    if (status === PayrollRecordStatusEnum.INACTIVE) {
      const users = await this.structuresUsing(companyId, {
        componentId: component.id,
      });
      if (users.length)
        throw new BadRequestException(
          `${component.code} is used by salary structures ${users.join(', ')}. Remove it from them first.`,
        );
      {
        const catalog = await this.componentRepository.findBy({
          companyId,
          status: PayrollRecordStatusEnum.ACTIVE,
        });
        const active = await resolveEarningRules(
          this.dataSource.manager,
          catalog,
          payrollBusinessDate(),
        );
        const scheduled = await this.dataSource
          .getRepository(PayrollEarningRule)
          .createQueryBuilder('rule')
          .innerJoin(
            SalaryComponent,
            'component',
            'component.id = rule.componentId',
          )
          .where(
            'component.companyId = :companyId AND rule.effectiveFrom > :today',
            { companyId, today: payrollBusinessDate() },
          )
          .andWhere("rule.status IN ('APPROVED', 'PENDING')")
          .getMany();
        if (
          [
            ...active.map(({ calculationConfig }) => calculationConfig),
            ...scheduled.map(({ settings }) => settings.calculationConfig),
          ].some(
            (config) =>
              config?.formula &&
              parseEarningFormula(config.formula).dependencies.has(
                component.code,
              ),
          )
        ) {
          throw new ConflictException(
            `${component.code} is used by a payroll formula. Update the formula before deactivating it.`,
          );
        }
      }
    }
    component.status = status;
    component.updatedByCompanyUserId = actor.companyMembershipId ?? null;
    const saved = await this.componentRepository.save(component);
    await this.auditService.log({
      actor,
      companyId,
      action:
        status === PayrollRecordStatusEnum.ACTIVE
          ? 'payroll.component.activated'
          : 'payroll.component.deactivated',
      entityType: 'SALARY_COMPONENT',
      entityId: saved.id,
    });
    return saved;
  }

  private async componentValues(
    manager: EntityManager,
    companyId: number,
    dto: SaveSalaryComponentDto,
  ) {
    const problems = salaryComponentProblems(dto);
    if (problems.length) throw new BadRequestException(problems.join(' '));
    if (
      dto.calculation_config?.benefit_valuation &&
      (dto.category !== SalaryComponentCategoryEnum.EARNING ||
        dto.include_in_gross ||
        !dto.allow_employee_override ||
        dto.frequency !== SalaryComponentFrequencyEnum.MONTHLY ||
        dto.calculation_method !== SalaryComponentCalculationEnum.POLICY_BASED)
    ) {
      throw new BadRequestException(
        'Benefit valuation needs a monthly non-cash policy earning that allows employee assignments.',
      );
    }
    const leaveCode = dto.calculation_config?.leave_type_code;
    if (leaveCode || dto.calculation_config?.annual_amount) {
      if (
        dto.category !== SalaryComponentCategoryEnum.EARNING ||
        !dto.include_in_gross ||
        dto.calculation_method !==
          SalaryComponentCalculationEnum.POLICY_BASED ||
        dto.frequency !== SalaryComponentFrequencyEnum.ANNUAL ||
        !leaveCode ||
        !(Number(dto.calculation_config?.annual_amount) > 0)
      ) {
        throw new BadRequestException(
          'A leave-triggered allowance needs a leave type and a positive annual cash amount.',
        );
      }
      if (
        !(await manager
          .getRepository(LeaveType)
          .existsBy({ company_id: companyId, code: leaveCode }))
      ) {
        throw new BadRequestException(
          'Choose a company leave type for the annual allowance.',
        );
      }
      money(dto.calculation_config?.annual_amount, 'Annual leave allowance');
    }
    if (dto.calculation_method === SalaryComponentCalculationEnum.FORMULA) {
      if (
        dto.prorate ||
        dto.frequency !== SalaryComponentFrequencyEnum.MONTHLY
      ) {
        throw new BadRequestException(
          'Formulas use amounts already calculated for the pay period. Choose recurring pay without additional proration.',
        );
      }
      await this.validateEarningFormula(
        manager,
        companyId,
        dto.code,
        dto.calculation_config!.formula!,
        dto.effective_from ?? payrollBusinessDate(),
        dto.category,
      );
    }
    const statutorySchemeCode = normalizeCode(dto.statutory_scheme_code);
    if (
      statutorySchemeCode &&
      !(await manager
        .getRepository(StatutoryScheme)
        .existsBy({ companyId, code: statutorySchemeCode }))
    )
      throw new BadRequestException(
        `Statutory scheme ${statutorySchemeCode} does not exist.`,
      );
    const config = dto.calculation_config
      ? Object.fromEntries(
          Object.entries(dto.calculation_config).filter(
            ([, value]) =>
              value !== null && value !== undefined && value !== '',
          ),
        )
      : null;
    const reportGroup = dto.report_group ?? null;
    if (dto.code === 'BASIC' && !dto.include_in_gross)
      throw new BadRequestException(
        'Basic salary must be included in gross pay.',
      );
    if (
      (dto.code === 'BASIC' ||
        dto.category === SalaryComponentCategoryEnum.DEDUCTION ||
        dto.calculation_method === SalaryComponentCalculationEnum.STATUTORY) &&
      !dto.show_on_payslip
    ) {
      throw new BadRequestException(
        'Basic pay and deductions must appear on employee payslips.',
      );
    }
    if (
      reportGroup &&
      (['ARREARS', 'ACTING'].includes(reportGroup)
        ? dto.category !== SalaryComponentCategoryEnum.EARNING ||
          !dto.include_in_gross
        : dto.category !== SalaryComponentCategoryEnum.DEDUCTION)
    ) {
      throw new BadRequestException(
        'Arrears and acting allowance require cash earnings. Loan and advance groups require deductions.',
      );
    }
    return {
      name: dto.name.trim(),
      category: dto.category,
      reportGroup,
      calculationMethod: dto.calculation_method,
      calculationBase: dto.calculation_base ?? null,
      defaultAmount: money(dto.default_amount, 'Default amount'),
      defaultPercentage: percent(
        dto.default_percentage,
        'Default percentage',
        1000,
      ),
      calculationConfig: config && Object.keys(config).length ? config : null,
      frequency: dto.frequency,
      statutorySchemeCode,
      includeInGross: dto.include_in_gross,
      includeInPaye: dto.include_in_paye,
      includeInPension: dto.include_in_pension,
      includeInSdl: dto.include_in_sdl,
      includeInWcf: dto.include_in_wcf,
      includeInConsolidatedSalary: dto.include_in_consolidated_salary ?? false,
      allowEmployeeOverride: dto.allow_employee_override,
      prorate: dto.prorate,
      showOnPayslip: dto.show_on_payslip,
      statutoryTreatmentNote: cleanText(dto.statutory_treatment_note),
      displayOrder: dto.display_order ?? 100,
      description: cleanText(dto.description),
    };
  }

  private async validateEarningFormula(
    manager: EntityManager,
    companyId: number,
    code: string,
    formula: string,
    effectiveFrom: string,
    category: SalaryComponentCategoryEnum,
  ) {
    const rows = await manager.getRepository(SalaryComponent).findBy({
      companyId,
      status: PayrollRecordStatusEnum.ACTIVE,
    });
    const active = (
      await resolveEarningRules(manager, rows, effectiveFrom)
    ).filter(
      (component) =>
        component.status === PayrollRecordStatusEnum.ACTIVE &&
        component.calculationMethod !==
          SalaryComponentCalculationEnum.STATUTORY &&
        (category !== SalaryComponentCategoryEnum.EARNING ||
          component.category === SalaryComponentCategoryEnum.EARNING),
    );
    const expressions = new Map(
      active.flatMap((component) =>
        component.calculationMethod ===
          SalaryComponentCalculationEnum.FORMULA &&
        component.calculationConfig?.formula
          ? [[component.code, component.calculationConfig.formula] as const]
          : [],
      ),
    );
    expressions.set(code, formula);
    earningFormulaOrder(
      expressions,
      new Set([code, ...active.map((component) => component.code)]),
    );
  }

  /** Codes of draft/pending/active structure versions using a component. */
  private async structuresUsing(
    companyId: number,
    filter: { componentId: number },
  ) {
    const query = this.dataSource
      .getRepository(SalaryStructure)
      .createQueryBuilder('structure')
      .where('structure.companyId = :companyId', { companyId })
      .andWhere('structure.status IN (:...statuses)', {
        statuses: LIVE_STRUCTURE_STATUSES,
      });
    if (filter.componentId)
      query.andWhere(
        (sub) =>
          `EXISTS ${sub
            .subQuery()
            .select('1')
            .from(SalaryStructureLine, 'line')
            .where('line.structureId = structure.id')
            .andWhere('line.componentId = :componentId')
            .getQuery()}`,
        { componentId: filter.componentId },
      );
    const rows = await query.getMany();
    return [...new Set(rows.map((row) => `${row.code} v${row.versionNumber}`))];
  }
}
