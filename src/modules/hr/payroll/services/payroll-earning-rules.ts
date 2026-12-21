import {
  EntityManager,
  In,
  LessThanOrEqual,
  MoreThan,
  And,
  type FindOptionsWhere,
} from 'typeorm';
import {
  earningRuleFields,
  PayrollEarningRule,
  type EarningRuleSettings,
} from '../entities/payroll-earning-rule.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
} from '../payroll.enums';
import type { PayrollPeriodCalculation } from './payroll-proration';
import type { StructureLineWithComponent } from './salary-breakdown';
import { dayBefore } from './payroll-setup.helpers';

export function earningSettings(
  component: SalaryComponent,
): EarningRuleSettings {
  return Object.fromEntries(
    earningRuleFields.map((key) => [key, component[key]]),
  ) as EarningRuleSettings;
}

export async function ensureEarningRuleBaseline(
  manager: EntityManager,
  component: SalaryComponent,
) {
  const repository = manager.getRepository(PayrollEarningRule);
  if (
    await repository.existsBy({ componentId: component.id, status: 'APPROVED' })
  )
    return;
  await repository.insert({
    componentId: component.id,
    effectiveFrom: '0001-01-01',
    status: 'APPROVED',
    settings: earningSettings(component),
  });
}

export async function resolveEarningRules(
  manager: EntityManager,
  components: SalaryComponent[],
  date: string,
): Promise<SalaryComponent[]> {
  const ids = components
    .filter(({ category }) => category === SalaryComponentCategoryEnum.EARNING)
    .map(({ id }) => id);
  if (!ids.length) return components;
  const rules = await manager
    .getRepository(PayrollEarningRule)
    .createQueryBuilder('rule')
    .distinctOn(['rule.componentId'])
    .where('rule.componentId IN (:...ids)', { ids })
    .andWhere("rule.status = 'APPROVED' AND rule.effectiveFrom <= :date", {
      date,
    })
    .orderBy('rule.componentId')
    .addOrderBy('rule.effectiveFrom', 'DESC')
    .addOrderBy('rule.id', 'DESC')
    .getMany();
  const byComponent = new Map(rules.map((rule) => [rule.componentId, rule]));
  return components.map((component) => {
    const rule = byComponent.get(component.id);
    if (component.initialEarningReviewRequired && !rule) {
      return {
        ...component,
        status: PayrollRecordStatusEnum.INACTIVE,
        ...(component.status === PayrollRecordStatusEnum.ACTIVE
          ? { approvedEarningIsFuture: true as const }
          : {}),
      };
    }
    if (!rule) return component;
    return applyRule(component, rule);
  });
}

function applyRule(
  component: SalaryComponent,
  rule: PayrollEarningRule,
): SalaryComponent {
  return {
    ...component,
    ...rule.settings,
    status: component.approvedEarningIsFuture
      ? PayrollRecordStatusEnum.ACTIVE
      : component.status,
    approvedEarningIsFuture: undefined,
    earningRuleId: rule.effectiveFrom === '0001-01-01' ? undefined : rule.id,
  };
}

export async function earningRuleTimeline(
  manager: EntityManager,
  components: SalaryComponent[],
  start: string,
  end: string,
) {
  const earnings = components.filter(
    ({ category }) => category === SalaryComponentCategoryEnum.EARNING,
  );
  const initial = new Map(
    (await resolveEarningRules(manager, earnings, start)).map((component) => [
      component.id,
      component,
    ]),
  );
  const changes =
    initial.size && start < end
      ? await manager.getRepository(PayrollEarningRule).find({
          where: {
            componentId: In([...initial.keys()]),
            status: 'APPROVED',
            effectiveFrom: And(MoreThan(start), LessThanOrEqual(end)),
          },
          order: { effectiveFrom: 'ASC', id: 'ASC' },
        })
      : [];
  const versions = new Map<number, Map<string, SalaryComponent>>();
  for (const rule of changes) {
    const dated =
      versions.get(rule.componentId) ?? new Map<string, SalaryComponent>();
    dated.set(
      rule.effectiveFrom,
      applyRule(initial.get(rule.componentId)!, rule),
    );
    versions.set(rule.componentId, dated);
  }
  function windows(component: SalaryComponent) {
    return [
      { from: start, component: initial.get(component.id) ?? component },
      ...Array.from(versions.get(component.id) ?? [], ([from, component]) => ({
        from,
        component,
      })),
    ];
  }
  return {
    windows,
    on: (component: SalaryComponent, date: string) =>
      windows(component).findLast(({ from }) => from <= date)?.component ??
      component,
  };
}

/** Split recurring earnings at approved rule dates, reusing payroll's payable days and salary segments. */
export async function splitRecurringEarnings(
  manager: EntityManager,
  lines: StructureLineWithComponent[],
  period: PayrollPeriodCalculation,
): Promise<StructureLineWithComponent[]> {
  const { periodStart, periodEnd, payableFrom, payableTo } = period.snapshot;
  const recurring = lines.filter(
    ({ component, calculationMethod, periodAmount }) =>
      !periodAmount &&
      component.category === SalaryComponentCategoryEnum.EARNING &&
      (calculationMethod === SalaryComponentCalculationEnum.FIXED_AMOUNT ||
        calculationMethod === SalaryComponentCalculationEnum.PERCENTAGE ||
        calculationMethod === SalaryComponentCalculationEnum.FORMULA),
  );
  if (!recurring.length) return lines;
  const timeline = await earningRuleTimeline(
    manager,
    recurring.map(({ component }) => component),
    periodStart,
    periodEnd,
  );
  const eligible = new Set(recurring);
  return lines.flatMap((line) => {
    if (!eligible.has(line)) return [line];
    const windows = timeline.windows(line.component);
    if (windows.length === 1) return [line];
    return windows.flatMap(({ from, component }, index) => {
      if (component.status !== PayrollRecordStatusEnum.ACTIVE) return [];
      const to =
        index + 1 < windows.length
          ? dayBefore(windows[index + 1].from)
          : periodEnd;
      const startDate = [
        from,
        line.payableDates?.from ??
          (component.prorate ? payableFrom : periodStart),
      ].sort()[1];
      const endDate = [
        to,
        line.payableDates?.to ?? (component.prorate ? payableTo : periodEnd),
      ].sort()[0];
      const days = period.count(startDate, endDate);
      if (!days) return [];
      return [
        {
          ...line,
          component,
          earningRuleWindow: true as const,
          payableDates: {
            from: startDate,
            to: endDate,
            days,
            totalDays:
              line.payableDates?.totalDays ??
              (component.prorate
                ? period.componentDivisor(period.snapshot.eligibleDays)
                : period.count(periodStart, periodEnd)),
          },
        },
      ];
    });
  });
}

export async function findSalaryComponentOn(
  manager: EntityManager,
  where: FindOptionsWhere<SalaryComponent>,
  date: string,
) {
  const component = await manager
    .getRepository(SalaryComponent)
    .findOneBy(where);
  if (!component) return null;
  const [resolved] = await resolveEarningRules(manager, [component], date);
  return resolved;
}
