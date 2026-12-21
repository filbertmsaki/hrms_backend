import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  DataSource,
  type EntityManager,
  In,
  LessThanOrEqual,
  MoreThan,
} from 'typeorm';
import Decimal from 'decimal.js';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { hasPermission } from '../../../common/utils/permission.util';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { NotificationsService } from '../../notifications/notifications.service';
import { NotificationCategoryEnum } from '../../notifications/enums/notification-category.enum';
import { Employee } from '../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { PerformanceEvaluation } from '../kpi/evaluation.entities';
import { PayrollMoney } from '../payroll/services/payroll-money.util';
import {
  outstandingWageHolds,
  wagesPayable,
} from '../payroll/services/payroll-wage-adjustments.service';
import { PayrollRunService } from '../payroll/services/payroll-run.service';
import {
  PayrollPeriodInput,
  PayrollRun,
} from '../payroll/entities/payroll-run.entity';
import { PublishedPayslip } from '../payroll/entities/published-payslip.entity';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../payroll/entities/payroll-calendar.entities';
import { EmployeePayrollEnrollment } from '../payroll/entities/employee-payroll-enrollment.entities';
import { EmployeePayrollProfile } from '../payroll/entities/employee-payroll-profile.entity';
import { findSalaryComponentOn } from '../payroll/services/payroll-earning-rules';
import {
  EmployeePayrollEnrollmentStatusEnum,
  SalaryComponentCategoryEnum,
} from '../payroll/payroll.enums';
import { lockPayrollLifecycle } from '../payroll/services/payroll-change-window';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import { normalizeDateInput } from '../shared/hr.utils';
import { HrAccessService } from '../shared/hr-access.service';
import type {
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
import {
  AwardCampaign,
  EngagementCase,
  EngagementCategory,
  EngagementEvent,
  EngagementRecipient,
  type EngagementKind,
  RewardBudget,
} from './engagement.entity';

@Injectable()
export class EngagementService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly payroll: PayrollRunService,
    private readonly notifications: NotificationsService,
  ) {}

  private text(value: string | undefined, field: string) {
    const trimmed = value?.trim();
    if (!trimmed) throw new BadRequestException(`${field} is required.`);
    return trimmed;
  }

  private authorize(actor: AuthenticatedUser, permission: string) {
    if (!hasPermission(actor.permissions, permission))
      throw new ForbiddenException(
        'You are not authorized for this engagement action.',
      );
    return narrowActorToPermissions(actor, [permission]);
  }

  private companyAction(actor: AuthenticatedUser, permission: string) {
    const scoped = this.authorize(actor, permission);
    if (!this.access.hasCompanyScope(scoped))
      throw new ForbiddenException(
        'Company-wide scope is required for this setting.',
      );
    return this.access.ensureActorCompanyId(scoped);
  }

  async categories(
    actor: AuthenticatedUser,
    kind?: EngagementKind,
    full = false,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const includeRewardTerms = [
      'engagement:configure',
      'engagement:finance',
      'engagement:schedule',
    ].some((permission) => hasPermission(actor.permissions, permission));
    const rows = await this.db.getRepository(EngagementCategory).find({
      where: {
        companyId,
        ...(kind ? { kind } : {}),
        ...(!full
          ? { effectiveFrom: LessThanOrEqual(payrollBusinessDate()) }
          : {}),
      },
      order: { code: 'ASC', effectiveFrom: 'DESC', revision: 'DESC' },
    });
    const seen = new Set<string>();
    return rows
      .filter((row) => {
        if (seen.has(`${row.kind}:${row.code}`) && !full) return false;
        seen.add(`${row.kind}:${row.code}`);
        return true;
      })
      .map((row) => ({
        ...row,
        policy:
          row.kind !== 'REWARD' || includeRewardTerms
            ? row.policy
            : { rewardMode: row.policy.rewardMode },
      }));
  }

  async createCategory(actor: AuthenticatedUser, dto: EngagementCategoryDto) {
    const companyId = this.companyAction(actor, 'engagement:configure');
    const calendarId = dto.automatic_payroll_calendar_id;
    if (calendarId) {
      if (dto.kind !== 'REWARD' || !dto.component_code)
        throw new BadRequestException(
          'Automatic handoff requires a payroll-backed reward category.',
        );
      this.companyAction(actor, 'engagement:schedule');
      this.companyAction(actor, 'payroll:inputs');
      if (
        !(await this.db.manager.existsBy(PayrollCalendar, {
          companyId,
          id: calendarId,
        }))
      )
        throw new NotFoundException('Payroll calendar not found.');
    }
    const effectiveFrom = normalizeDateInput(
      dto.effective_from,
      'effective_from',
    );
    if (dto.kind === 'REWARD') {
      if (
        !dto.reward_mode ||
        !dto.currency ||
        (dto.reward_mode === 'CASH' && !dto.component_code)
      ) {
        throw new BadRequestException(
          'Rewards require a mode and currency. Cash rewards also require a payroll earning component.',
        );
      }
      if (
        dto.reward_mode === 'NON_CASH' &&
        !dto.component_code &&
        !dto.non_payroll_authority?.trim()
      ) {
        throw new BadRequestException(
          'Record the approved statutory basis for delivering this noncash reward outside payroll.',
        );
      }
      if (
        dto.maximum_value &&
        dto.minimum_value &&
        PayrollMoney.toCents(dto.minimum_value) >
          PayrollMoney.toCents(dto.maximum_value)
      ) {
        throw new BadRequestException(
          'The reward maximum must cover the minimum.',
        );
      }
    }
    return this.db.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `engagement-category:${companyId}:${dto.kind}:${dto.code}`,
      ]);
      const repository = manager.getRepository(EngagementCategory);
      const latest = await repository.findOne({
        where: { companyId, kind: dto.kind, code: dto.code },
        order: { revision: 'DESC' },
      });
      if (latest && effectiveFrom <= latest.effectiveFrom)
        throw new ConflictException(
          'A new revision must take effect after the preceding revision.',
        );
      return repository.save(
        repository.create({
          companyId,
          kind: dto.kind,
          code: dto.code,
          revision: (latest?.revision ?? 0) + 1,
          name: this.text(dto.name, 'Category name'),
          description: dto.description.trim(),
          effectiveFrom,
          createdBy: this.access.ensureActorMembershipId(actor),
          policy: {
            minimumServiceYears: dto.minimum_service_years,
            certificateText: dto.certificate_text?.trim(),
            ...(dto.kind === 'AWARD'
              ? { minimumAwardScore: dto.minimum_award_score }
              : {}),
            ...(dto.kind === 'REWARD'
              ? {
                  currency: dto.currency,
                  rewardMode: dto.reward_mode,
                  componentCode: dto.component_code,
                  minimumValue: dto.minimum_value,
                  maximumValue: dto.maximum_value,
                  nonPayrollAuthority: dto.non_payroll_authority?.trim(),
                  carryForwardDays: dto.carry_forward_days,
                  automaticPayrollCalendarId: calendarId,
                  automaticSchedulerMembershipId: calendarId
                    ? this.access.ensureActorMembershipId(actor)
                    : undefined,
                }
              : {}),
          },
        }),
      );
    });
  }

  async campaigns(actor: AuthenticatedUser) {
    return this.db.getRepository(AwardCampaign).find({
      where: { companyId: this.access.ensureActorCompanyId(actor) },
      order: { opensOn: 'DESC' },
      take: 250,
    });
  }

  async createCampaign(actor: AuthenticatedUser, dto: AwardCampaignDto) {
    const companyId = this.companyAction(actor, 'engagement:configure');
    const opensOn = normalizeDateInput(dto.opens_on, 'opens_on');
    const closesOn = normalizeDateInput(dto.closes_on, 'closes_on');
    if (opensOn > closesOn)
      throw new BadRequestException(
        'Closing date must follow the opening date.',
      );
    if (
      dto.criteria.reduce(
        (sum, { weight }) => sum + Math.round(weight * 100),
        0,
      ) !== 10000
    ) {
      throw new BadRequestException('Award criteria must total 100%.');
    }
    const category = await this.db
      .getRepository(EngagementCategory)
      .findOneBy({ companyId, id: dto.category_id, kind: 'AWARD' });
    if (!category || category.effectiveFrom > opensOn)
      throw new BadRequestException(
        'Choose an award policy effective by the campaign opening.',
      );
    if (
      (await this.db.getRepository(CompanyUser).countBy({
        company_id: companyId,
        id: In(dto.panel_ids),
        status: 'active',
      })) !== dto.panel_ids.length
    ) {
      throw new BadRequestException(
        'Committee members must have active company memberships.',
      );
    }
    const repository = this.db.getRepository(AwardCampaign);
    return repository.save(
      repository.create({
        companyId,
        categoryId: category.id,
        title: this.text(dto.title, 'Campaign title'),
        opensOn,
        closesOn,
        criteria: dto.criteria.map((criterion) => ({
          ...criterion,
          label: this.text(criterion.label, 'Criterion label'),
        })),
        panelIds: dto.panel_ids,
        createdBy: this.access.ensureActorMembershipId(actor),
      }),
    );
  }

  async budgets(actor: AuthenticatedUser) {
    const companyId = this.companyAction(actor, 'engagement:finance');
    return this.db
      .getRepository(RewardBudget)
      .find({ where: { companyId }, order: { startsOn: 'DESC' }, take: 250 });
  }

  budgetOptions(actor: AuthenticatedUser) {
    const companyId = this.access.ensureActorCompanyId(
      this.authorize(actor, 'engagement:nominate'),
    );
    return this.db.getRepository(RewardBudget).find({
      where: { companyId },
      select: {
        id: true,
        title: true,
        currency: true,
        startsOn: true,
        endsOn: true,
      },
      order: { startsOn: 'DESC' },
      take: 250,
    });
  }

  async createBudget(actor: AuthenticatedUser, dto: RewardBudgetDto) {
    const companyId = this.companyAction(actor, 'engagement:finance');
    const startsOn = normalizeDateInput(dto.starts_on, 'starts_on');
    const endsOn = normalizeDateInput(dto.ends_on, 'ends_on');
    if (startsOn > endsOn || PayrollMoney.toCents(dto.limit) <= 0n)
      throw new BadRequestException(
        'Provide an ordered budget period and a positive limit.',
      );
    const repository = this.db.getRepository(RewardBudget);
    return repository.save(
      repository.create({
        companyId,
        startsOn,
        endsOn,
        currency: dto.currency,
        title: this.text(dto.title, 'Budget title'),
        limit: dto.limit,
        committed: '0.00',
        createdBy: this.access.ensureActorMembershipId(actor),
      }),
    );
  }

  private async employees(
    actor: AuthenticatedUser,
    companyId: number,
    ids: number[],
    manager: EntityManager,
  ) {
    const people = await manager
      .getRepository(Employee)
      .findBy({ company_id: companyId, id: In(ids) });
    if (people.length !== new Set(ids).size)
      throw new NotFoundException('An employee was not found in this company.');
    for (const employee of people)
      await this.access.assertCanAccessEmployee(actor, employee);
    return people;
  }

  async createCase(actor: AuthenticatedUser, dto: EngagementCaseDto) {
    const scoped = this.authorize(actor, 'engagement:nominate');
    const companyId = this.access.ensureActorCompanyId(scoped);
    const memberId = this.access.ensureActorMembershipId(actor);
    const effectiveDate = normalizeDateInput(
      dto.effective_date,
      'effective_date',
    );
    const recipients = new Map(
      dto.recipients.map((recipient) => [recipient.employee_id, recipient]),
    );
    if (recipients.size !== dto.recipients.length)
      throw new BadRequestException('Choose each recipient once.');
    return this.db.transaction(async (manager) => {
      const people = await this.employees(
        scoped,
        companyId,
        [...recipients.keys()],
        manager,
      );
      const category = await manager
        .getRepository(EngagementCategory)
        .findOneBy({ companyId, id: dto.category_id, kind: dto.kind });
      if (!category || category.effectiveFrom > effectiveDate)
        throw new BadRequestException(
          'Choose an effective category for this case.',
        );
      const currentCategory = await manager
        .getRepository(EngagementCategory)
        .findOne({
          where: {
            companyId,
            code: category.code,
            kind: category.kind,
            effectiveFrom: LessThanOrEqual(effectiveDate),
          },
          order: { revision: 'DESC' },
        });
      if (currentCategory?.id !== category.id)
        throw new ConflictException(
          'Choose the category revision effective on the case date.',
        );
      const campaign = dto.campaign_id
        ? await manager.getRepository(AwardCampaign).findOneBy({
            id: dto.campaign_id,
            companyId,
            categoryId: category.id,
          })
        : null;
      if (
        (dto.kind === 'AWARD') !== Boolean(dto.campaign_id) ||
        (dto.campaign_id && !campaign)
      )
        throw new BadRequestException(
          'Awards require a campaign for the selected category.',
        );
      if (
        (dto.kind === 'REWARD') !== Boolean(dto.budget_id) ||
        (dto.kind === 'REWARD' && dto.visibility !== 'PRIVATE')
      ) {
        throw new BadRequestException(
          'Reward cases require a budget and private visibility.',
        );
      }
      if (
        dto.budget_id &&
        !(await manager.getRepository(RewardBudget).existsBy({
          id: dto.budget_id,
          companyId,
          currency: category.policy.currency,
        }))
      ) {
        throw new BadRequestException(
          'Choose a budget matching the reward currency.',
        );
      }
      if (
        dto.related_case_id &&
        !(await manager.getRepository(EngagementCase).existsBy({
          id: dto.related_case_id,
          companyId,
          kind: In(['RECOGNITION', 'AWARD']),
          status: In(['APPROVED', 'PUBLISHED']),
        }))
      )
        throw new BadRequestException(
          'Choose an approved recognition or award in this company.',
        );
      if (dto.related_case_id) {
        const linked = await manager
          .getRepository(EngagementRecipient)
          .findBy({ companyId, caseId: dto.related_case_id });
        if (
          people.some(
            (person) =>
              !linked.some((recipient) => recipient.employeeId === person.id),
          )
        ) {
          throw new BadRequestException(
            'The related case must list each nominated recipient.',
          );
        }
      }
      if (
        dto.evaluation_id &&
        (people.length !== 1 ||
          !(await manager.getRepository(PerformanceEvaluation).existsBy({
            id: dto.evaluation_id,
            companyId,
            employeeId: people[0].id,
            status: 'finalized',
          })))
      )
        throw new BadRequestException(
          'Choose a finalized evaluation of the single recipient in this company.',
        );
      if (
        dto.visibility === 'DEPARTMENT' &&
        (people.some((person) => !person.primary_department_id) ||
          new Set(people.map((person) => person.primary_department_id)).size !==
            1)
      ) {
        throw new BadRequestException(
          'Department publication requires recipients from one department.',
        );
      }
      const repository = manager.getRepository(EngagementCase);
      const row = await repository.save(
        repository.create({
          companyId,
          kind: dto.kind,
          categoryId: category.id,
          campaignId: campaign?.id ?? null,
          budgetId: dto.budget_id ?? null,
          relatedCaseId: dto.related_case_id ?? null,
          evaluationId: dto.evaluation_id ?? null,
          effectiveDate,
          title: this.text(dto.title, 'Case title'),
          reason: this.text(dto.reason, 'Reason'),
          evidenceReference: dto.evidence_reference?.trim() || null,
          visibility: dto.visibility,
          status: 'DRAFT',
          requestedBy: memberId,
        }),
      );
      const allocations = manager.getRepository(EngagementRecipient);
      await allocations.save(
        people.map((person) => {
          const amount = recipients.get(person.id)?.amount ?? null;
          if (row.kind === 'REWARD') {
            if (
              !amount ||
              PayrollMoney.toCents(amount) <= 0n ||
              (category.policy.minimumValue &&
                PayrollMoney.toCents(amount) <
                  PayrollMoney.toCents(category.policy.minimumValue)) ||
              (category.policy.maximumValue &&
                PayrollMoney.toCents(amount) >
                  PayrollMoney.toCents(category.policy.maximumValue))
            ) {
              throw new BadRequestException(
                'Every reward must have a positive value inside the policy range.',
              );
            }
          } else if (amount !== null)
            throw new BadRequestException(
              'Recognition and awards cannot contain payment amounts.',
            );
          return allocations.create({
            companyId,
            caseId: row.id,
            employeeId: person.id,
            campaignId: row.campaignId,
            departmentId: person.primary_department_id,
            employeeName: `${person.first_name} ${person.last_name}`.trim(),
            amount,
          });
        }),
      );
      await this.event(manager, row, memberId, 'CREATED');
      return row;
    });
  }

  private event(
    manager: EntityManager,
    row: EngagementCase,
    actorId: number,
    action: string,
    details: Record<string, unknown> = {},
  ) {
    return manager.save(EngagementEvent, {
      companyId: row.companyId,
      caseId: row.id,
      actorId,
      action,
      details,
    });
  }

  private async eligibility(
    manager: EntityManager,
    row: EngagementCase,
    category: EngagementCategory,
    people: Employee[],
  ) {
    const minimumYears = category.policy.minimumServiceYears ?? 0;
    for (const person of people) {
      if (
        person.employment_status !== EmploymentStatusEnum.ACTIVE ||
        (person.exit_date && person.exit_date < row.effectiveDate)
      ) {
        throw new ConflictException(
          'A recipient is not employed on the case date.',
        );
      }
      const hire = person.hire_date?.slice(0, 10);
      if (hire && hire > row.effectiveDate)
        throw new ConflictException(
          'The case precedes a recipient’s employment.',
        );
      if (
        minimumYears &&
        (!hire ||
          `${Number(hire.slice(0, 4)) + minimumYears}${hire.slice(4)}` >
            row.effectiveDate)
      ) {
        throw new ConflictException(
          'A recipient does not meet the minimum verified service period.',
        );
      }
    }
    if (
      row.evaluationId &&
      !(await manager.getRepository(PerformanceEvaluation).existsBy({
        id: row.evaluationId,
        companyId: row.companyId,
        employeeId: people[0].id,
        status: 'finalized',
      }))
    )
      throw new ConflictException(
        'The linked performance evaluation must be finalized.',
      );
  }

  private async commitBudget(
    manager: EntityManager,
    row: EngagementCase,
    category: EngagementCategory,
    recipients: EngagementRecipient[],
    release = false,
  ) {
    if (row.kind !== 'REWARD') return;
    const budgets = manager.getRepository(RewardBudget);
    const budget = await budgets.findOne({
      where: { companyId: row.companyId, id: row.budgetId! },
      lock: { mode: 'pessimistic_write' },
    });
    if (
      !budget ||
      budget.currency !== category.policy.currency ||
      row.effectiveDate < budget.startsOn ||
      row.effectiveDate > budget.endsOn
    ) {
      throw new ConflictException(
        'The approved reward must use a budget covering its date and currency.',
      );
    }
    const value = recipients.reduce(
      (sum, item) => sum + PayrollMoney.toCents(item.amount),
      0n,
    );
    const revised =
      PayrollMoney.toCents(budget.committed) + (release ? -value : value);
    if (revised < 0n || revised > PayrollMoney.toCents(budget.limit))
      throw new ConflictException('Insufficient reward budget is available.');
    budget.committed = PayrollMoney.fromCents(revised);
    await budgets.save(budget);
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    dto: EngagementDecisionDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const actorId = this.access.ensureActorMembershipId(actor);
    return this.db.transaction(async (manager) => {
      const repository = manager.getRepository(EngagementCase);
      const row = await repository.findOne({
        where: { companyId, id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new NotFoundException('Engagement case not found.');
      const allocations = manager.getRepository(EngagementRecipient);
      const recipients = await allocations.findBy({ companyId, caseId: id });
      if (dto.action === 'ACKNOWLEDGE') {
        this.authorize(actor, 'engagement:own');
        const recipient = recipients.find(
          (item) => item.employeeId === actor.employeeId,
        );
        if (
          !recipient ||
          !['APPROVED', 'PUBLISHED', 'SCHEDULED', 'DELIVERED'].includes(
            row.status,
          )
        )
          throw new NotFoundException('Engagement case not found.');
        if (!recipient.acknowledgedAt) {
          recipient.acknowledgedAt = new Date();
          await allocations.save(recipient);
          await this.event(manager, row, actorId, 'ACKNOWLEDGED', {
            recipientId: recipient.id,
          });
        }
        return {
          id,
          status: row.status,
          acknowledgedAt: recipient.acknowledgedAt,
        };
      }
      if (row.version !== dto.version)
        throw new ConflictException('This case changed. Reload and retry.');
      const authorAction =
        dto.action === 'SUBMIT' ||
        (dto.action === 'CANCEL' &&
          row.requestedBy === actorId &&
          ['DRAFT', 'SUBMITTED'].includes(row.status));
      const permission = authorAction
        ? 'engagement:nominate'
        : dto.action === 'PUBLISH'
          ? 'engagement:publish'
          : dto.action === 'REVIEW' || dto.action === 'REJECT'
            ? 'engagement:review'
            : row.kind === 'REWARD'
              ? 'engagement:finance'
              : 'engagement:approve';
      const scoped = this.authorize(actor, permission);
      const people = await this.employees(
        scoped,
        companyId,
        recipients.map(({ employeeId }) => employeeId),
        manager,
      );
      if (authorAction && actorId !== row.requestedBy)
        throw new ForbiddenException(
          'Only the requester may submit this case.',
        );
      if (
        !authorAction &&
        (actorId === row.requestedBy ||
          recipients.some(({ employeeId }) => employeeId === actor.employeeId))
      ) {
        throw new ForbiddenException('A separate reviewer is required.');
      }
      const category = await manager
        .getRepository(EngagementCategory)
        .findOneByOrFail({ companyId, id: row.categoryId });
      const campaign = row.campaignId
        ? await manager
            .getRepository(AwardCampaign)
            .findOneByOrFail({ companyId, id: row.campaignId })
        : null;
      const comment = dto.comment?.trim() || null;
      const details: Record<string, unknown> = { comment };
      switch (dto.action) {
        case 'SUBMIT':
          if (
            row.status !== 'DRAFT' ||
            (campaign &&
              (payrollBusinessDate() < campaign.opensOn ||
                payrollBusinessDate() > campaign.closesOn))
          ) {
            throw new ConflictException(
              'Submit a draft during the campaign nomination window.',
            );
          }
          await this.eligibility(manager, row, category, people);
          row.status = 'SUBMITTED';
          break;
        case 'REVIEW': {
          if (row.status !== 'SUBMITTED')
            throw new ConflictException(
              'Only submitted cases can be reviewed.',
            );
          await this.eligibility(manager, row, category, people);
          if (campaign) {
            if (
              !campaign.panelIds.includes(actorId) ||
              dto.scores?.length !== campaign.criteria.length
            ) {
              throw new ForbiddenException(
                'An assigned committee member must score each award criterion.',
              );
            }
            const previous = await manager
              .getRepository(EngagementEvent)
              .findBy({ companyId, caseId: id, action: 'REVIEW' });
            if (previous.some((item) => item.actorId === actorId))
              throw new ConflictException(
                'Your committee assessment is already recorded.',
              );
            details.scores = dto.scores;
            details.weightedScore = campaign.criteria
              .reduce(
                (points, criterion, index) =>
                  points.plus(
                    new Decimal(dto.scores![index]).times(criterion.weight),
                  ),
                new Decimal(0),
              )
              .div(100)
              .toFixed(2, Decimal.ROUND_HALF_UP);
            if (previous.length + 1 < campaign.panelIds.length) break;
          }
          row.reviewedBy = actorId;
          row.status = 'REVIEWED';
          break;
        }
        case 'APPROVE':
          if (
            row.status !== 'REVIEWED' ||
            row.reviewedBy === actorId ||
            campaign?.panelIds.includes(actorId)
          ) {
            throw new ConflictException(
              'A separate approver must decide a reviewed case.',
            );
          }
          await this.eligibility(manager, row, category, people);
          await this.commitBudget(manager, row, category, recipients);
          if (campaign) {
            const reviews = await manager.findBy(EngagementEvent, {
              companyId,
              caseId: id,
              action: 'REVIEW',
            });
            const points = reviews.reduce((sum, { details }) => {
              const score = details.weightedScore;
              return (
                sum +
                PayrollMoney.toCents(
                  typeof score === 'number' || typeof score === 'string'
                    ? score
                    : 0,
                )
              );
            }, 0n);
            if (
              reviews.length !== campaign.panelIds.length ||
              points <
                PayrollMoney.toCents(category.policy.minimumAwardScore ?? 0) *
                  BigInt(campaign.panelIds.length)
            ) {
              throw new ConflictException(
                'The independent committee result does not meet the published award threshold.',
              );
            }
            await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
              `award-grant:${companyId}:${campaign.id}`,
            ]);
            if (
              await allocations.existsBy({
                companyId,
                campaignId: campaign.id,
                employeeId: In(people.map(({ id }) => id)),
                awardGranted: true,
              })
            ) {
              throw new ConflictException(
                'A recipient already received this campaign award.',
              );
            }
            await allocations.update(
              { companyId, caseId: row.id },
              { awardGranted: true },
            );
          }
          row.approvedBy = actorId;
          row.status = 'APPROVED';
          break;
        case 'REJECT':
          if (!['SUBMITTED', 'REVIEWED'].includes(row.status) || !comment)
            throw new ConflictException(
              'Rejection requires an open case and a reason.',
            );
          row.status = 'REJECTED';
          break;
        case 'PUBLISH': {
          if (
            row.kind === 'REWARD' ||
            row.status !== 'APPROVED' ||
            row.visibility === 'PRIVATE' ||
            !comment
          ) {
            throw new ConflictException(
              'Publish an approved recognition or award with an audience and an announcement.',
            );
          }
          row.publicMessage = comment;
          const today = payrollBusinessDate();
          if (dto.announce_on && dto.announce_on < today)
            throw new BadRequestException(
              'The announcement date cannot be in the past.',
            );
          if (dto.announce_on && dto.announce_on > today) {
            row.announceOn = dto.announce_on;
            row.announcementRequestedBy = actorId;
            details.announceOn = dto.announce_on;
          } else {
            row.announceOn = null;
            row.announcementRequestedBy = null;
            row.status = 'PUBLISHED';
          }
          break;
        }
        case 'DELIVER':
          if (
            row.kind !== 'REWARD' ||
            category.policy.rewardMode !== 'NON_CASH' ||
            row.status !==
              (category.policy.componentCode ? 'SCHEDULED' : 'APPROVED')
          )
            throw new ConflictException(
              'This reward is not ready for noncash delivery.',
            );
          if (
            !category.policy.componentCode &&
            !category.policy.nonPayrollAuthority
          )
            throw new ConflictException(
              'An approved non-payroll statutory basis is required before delivery.',
            );
          details.reference = this.text(
            dto.delivery_reference,
            'Delivery reference',
          );
          await allocations.update(
            { companyId, caseId: row.id },
            { paymentReference: String(details.reference) },
          );
          row.status = 'DELIVERED';
          break;
        case 'CANCEL':
          if (
            ![
              'DRAFT',
              'SUBMITTED',
              'REVIEWED',
              'APPROVED',
              'PUBLISHED',
            ].includes(row.status) ||
            !comment
          ) {
            throw new ConflictException(
              'Cancellation requires a reason. Scheduled rewards use the payroll correction workflow.',
            );
          }
          if (row.status === 'APPROVED')
            await this.commitBudget(manager, row, category, recipients, true);
          row.announceOn = null;
          row.announcementRequestedBy = null;
          row.status = 'CANCELLED';
          break;
      }
      const saved = await repository.save(row);
      const pendingAnnouncement = dto.action === 'PUBLISH' && saved.announceOn;
      await this.event(
        manager,
        saved,
        actorId,
        pendingAnnouncement ? 'PUBLICATION_SCHEDULED' : dto.action,
        details,
      );
      if (
        dto.action === 'APPROVE' &&
        saved.kind === 'REWARD' &&
        category.policy.automaticPayrollCalendarId
      ) {
        await manager.query(
          `
          INSERT INTO engagement_reward_handoffs (company_id, case_id, calendar_id, scheduler_membership_id)
          VALUES ($1,$2,$3,$4) ON CONFLICT (company_id, case_id) DO NOTHING
        `,
          [
            companyId,
            saved.id,
            category.policy.automaticPayrollCalendarId,
            category.policy.automaticSchedulerMembershipId,
          ],
        );
      }
      if (
        !pendingAnnouncement &&
        ['APPROVE', 'PUBLISH', 'REJECT', 'DELIVER'].includes(dto.action)
      ) {
        const releasedTo =
          dto.action === 'REJECT'
            ? [saved.requestedBy]
            : people.flatMap(({ company_user_id }) => company_user_id ?? []);
        await this.notifyDecision(manager, saved, dto.action, releasedTo);
      }
      return saved;
    });
  }

  @Cron('0 */5 * * * *', { waitForCompletion: true })
  async publishScheduledAnnouncements() {
    const today = payrollBusinessDate();
    return this.db.transaction(async (manager) => {
      const rows = await manager
        .getRepository(EngagementCase)
        .createQueryBuilder('record')
        .where("record.status = 'APPROVED' AND record.announceOn <= :today", {
          today,
        })
        .orderBy('record.announceOn', 'ASC')
        .addOrderBy('record.id', 'ASC')
        .take(20)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      for (const row of rows) {
        const scheduledFor = row.announceOn;
        const scheduledBy = row.announcementRequestedBy!;
        row.announceOn = null;
        row.announcementRequestedBy = null;
        row.status = 'PUBLISHED';
        await manager.save(row);
        await this.event(manager, row, scheduledBy, 'PUBLISH', {
          scheduledFor,
        });
        const members = await manager.query<{ membership_id: number }[]>(
          `SELECT DISTINCT e.company_user_id AS membership_id
           FROM engagement_recipients r JOIN employees e ON e.company_id = r.company_id AND e.id = r.employee_id
           WHERE r.company_id = $1 AND r.case_id = $2 AND e.company_user_id IS NOT NULL`,
          [row.companyId, row.id],
        );
        await this.notifyDecision(
          manager,
          row,
          'PUBLISH',
          members.map(({ membership_id }) => membership_id),
        );
      }
      return rows.length;
    });
  }

  private async notifyDecision(
    manager: EntityManager,
    row: EngagementCase,
    action: string,
    membershipIds: number[],
  ) {
    if (!membershipIds.length) return;
    const members = await manager.findBy(CompanyUser, {
      company_id: row.companyId,
      status: 'active',
      id: In(membershipIds),
    });
    for (const member of members) {
      await this.notifications.createAndPush(
        {
          company_id: row.companyId,
          receiver_company_user_id: member.id,
          category: NotificationCategoryEnum.HR,
          event_key: `hr.engagement.${row.kind.toLowerCase()}.${action.toLowerCase()}`,
          recipient_type: action === 'REJECT' ? 'OWNER' : 'EMPLOYEE',
          title: 'Employee engagement update',
          message: 'Open your engagement records to see the latest decision.',
          related_module: 'engagement',
          entity_type: 'engagement_case',
          entity_id: row.id,
          action_url: '/dashboard/me/engagement',
          dedupe_key: `engagement:${row.id}:${action}:${member.id}`,
        },
        manager,
      );
    }
  }

  async list(
    actor: AuthenticatedUser,
    management: boolean,
    kind?: EngagementKind,
    permission = 'engagement:read',
    page = 1,
    filters: EngagementRegisterDto = {},
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const allowed = management
      ? await this.access.getAccessibleEmployeeIds(
          this.authorize(actor, permission),
        )
      : null;
    const membershipId = actor.companyMembershipId ?? 0;
    const personalId = actor.employeeId ?? 0;
    const rewardPermissions = [
      'engagement:finance',
      'engagement:schedule',
    ].filter((grant) => hasPermission(actor.permissions, grant));
    const companyFinancial = rewardPermissions.some((grant) =>
      this.access.hasCompanyScope(narrowActorToPermissions(actor, [grant])),
    );
    const financeIds = new Set<number>();
    if (management && !companyFinancial)
      for (const grant of rewardPermissions) {
        for (const employeeId of (await this.access.getAccessibleEmployeeIds(
          narrowActorToPermissions(actor, [grant]),
        )) ?? [])
          financeIds.add(employeeId);
      }
    const reviewScope =
      management &&
      permission === 'engagement:read' &&
      hasPermission(actor.permissions, 'engagement:review')
        ? await this.access.getAccessibleEmployeeIds(
            narrowActorToPermissions(actor, ['engagement:review']),
          )
        : [];
    const companyReward = companyFinancial || reviewScope === null;
    const rewardEmployeeIds = [
      ...new Set([...financeIds, ...(reviewScope ?? [])]),
    ];
    const qb = this.db
      .getRepository(EngagementCase)
      .createQueryBuilder('record')
      .where('record.company_id = :companyId', { companyId });
    if (kind) qb.andWhere('record.kind = :kind', { kind });
    const from = filters.from ? normalizeDateInput(filters.from, 'from') : null;
    const to = filters.to ? normalizeDateInput(filters.to, 'to') : null;
    if (from && to && from > to)
      throw new BadRequestException('The end date must follow the start date.');
    if (from) qb.andWhere('record.effective_date >= :from', { from });
    if (to) qb.andWhere('record.effective_date <= :to', { to });
    if (filters.status)
      qb.andWhere('record.status = :status', { status: filters.status });
    if (management) {
      if (
        permission === 'engagement:finance' ||
        permission === 'engagement:schedule'
      )
        qb.andWhere("record.kind = 'REWARD'");
      if (!companyReward)
        qb.andWhere(
          `(record.kind <> 'REWARD' OR record.requested_by = :membershipId OR NOT EXISTS (
        SELECT 1 FROM engagement_recipients recipient WHERE recipient.company_id = :companyId
          AND recipient.case_id = "record".id AND recipient.employee_id NOT IN (:...rewardEmployeeIds)
      ))`,
          {
            membershipId,
            rewardEmployeeIds: rewardEmployeeIds.length
              ? rewardEmployeeIds
              : [0],
          },
        );
      if (allowed !== null)
        qb.andWhere(
          `NOT EXISTS (SELECT 1 FROM engagement_recipients recipient
        WHERE recipient.company_id = :companyId AND recipient.case_id = "record".id AND recipient.employee_id NOT IN (:...allowed))`,
          { allowed: allowed.length ? allowed : [0] },
        );
    } else {
      this.authorize(actor, 'engagement:own');
      qb.andWhere(
        `(
        record.requested_by = :membershipId
        OR (record.status IN ('APPROVED','PUBLISHED','SCHEDULED','DELIVERED') AND EXISTS (
          SELECT 1 FROM engagement_recipients recipient
          WHERE recipient.company_id = :companyId AND recipient.case_id = "record".id AND recipient.employee_id = :personalId
        ))
        OR (record.status = 'PUBLISHED' AND :personalId > 0 AND (
          record.visibility = 'COMPANY' OR (record.visibility = 'DEPARTMENT' AND EXISTS (
            SELECT 1 FROM engagement_recipients recipient JOIN employees viewer
              ON viewer.primary_department_id = recipient.department_id AND viewer.company_id = recipient.company_id
            WHERE recipient.company_id = :companyId AND recipient.case_id = "record".id AND viewer.id = :personalId
          ))
        ))
      )`,
        { membershipId, personalId },
      );
    }
    if (filters.employeeId || filters.departmentId || filters.branchId) {
      if (!management)
        throw new BadRequestException(
          'Recipient filters require management access.',
        );
      qb.andWhere(
        `EXISTS (SELECT 1 FROM engagement_recipients recipient
          JOIN employees employee ON employee.company_id = recipient.company_id AND employee.id = recipient.employee_id
          WHERE recipient.company_id = :companyId AND recipient.case_id = "record".id
            AND (:employeeFilter::int IS NULL OR recipient.employee_id = :employeeFilter)
            AND (:departmentFilter::int IS NULL OR recipient.department_id = :departmentFilter)
            AND (:branchFilter::int IS NULL OR employee.primary_branch_id = :branchFilter))`,
        {
          employeeFilter: filters.employeeId ?? null,
          departmentFilter: filters.departmentId ?? null,
          branchFilter: filters.branchId ?? null,
        },
      );
    }
    const summary = await qb
      .clone()
      .select('record.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('record.status')
      .getRawMany<{ status: string; count: number }>();
    qb.orderBy('record.effective_date', 'DESC').addOrderBy('record.id', 'DESC');
    if (page > 0) qb.skip((page - 1) * 50).take(50);
    const [rows, total] = await qb.getManyAndCount();
    const recipients = rows.length
      ? await this.db
          .getRepository(EngagementRecipient)
          .createQueryBuilder('recipient')
          .where(
            'recipient.companyId = :companyId AND recipient.caseId = ANY(:caseIds::int[])',
            { companyId, caseIds: rows.map(({ id }) => id) },
          )
          .getMany()
      : [];
    const paymentStates = await this.paymentStates(companyId, recipients);
    const handoffs =
      management && rewardPermissions.length && rows.length
        ? await this.db.query<
            Array<{ case_id: number; status: string; message: string | null }>
          >(
            `
          SELECT case_id, status, message FROM engagement_reward_handoffs
          WHERE company_id = $1 AND case_id = ANY($2::int[])
        `,
            [companyId, rows.map((row) => row.id)],
          )
        : [];
    const handoffByCase = new Map(
      handoffs.map((item) => [
        item.case_id,
        { status: item.status, message: item.message },
      ]),
    );
    return {
      total,
      page,
      summary,
      viewer: {
        employeeId: actor.employeeId ?? null,
        companyMembershipId: actor.companyMembershipId ?? null,
      },
      rows: rows.map((row) => {
        const all = recipients
          .filter((person) => person.caseId === row.id)
          .map((person) => ({
            ...person,
            ...(paymentStates.get(person.id) ?? {}),
          }));
        if (management || row.requestedBy === membershipId) {
          const financial =
            row.kind !== 'REWARD' ||
            companyFinancial ||
            all.every(
              ({ employeeId }) =>
                financeIds.has(employeeId) || employeeId === personalId,
            );
          return {
            ...row,
            ...(financial && handoffByCase.has(row.id)
              ? { handoff: handoffByCase.get(row.id) }
              : {}),
            recipients: financial
              ? all
              : all.map(
                  ({
                    id,
                    employeeId,
                    employeeName,
                    acknowledgedAt,
                    amount,
                  }) => ({
                    id,
                    employeeId,
                    employeeName,
                    acknowledgedAt,
                    ...(row.requestedBy === membershipId ? { amount } : {}),
                  }),
                ),
          };
        }
        const isRecipient = all.some(
          (person) => person.employeeId === personalId,
        );
        return {
          id: row.id,
          title: row.title,
          kind: row.kind,
          status: row.status,
          effectiveDate: row.effectiveDate,
          version: row.version,
          publicMessage: row.status === 'PUBLISHED' ? row.publicMessage : null,
          recipients: isRecipient
            ? all.filter((person) => person.employeeId === personalId)
            : all.map(({ employeeName }) => ({ employeeName })),
        };
      }),
    };
  }

  async departmentTitles(actor: AuthenticatedUser, departmentIds: number[]) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const rows = departmentIds.length
      ? await this.db.query<Array<{ id: number; name: string }>>(
          'SELECT id, name FROM departments WHERE company_id = $1 AND id = ANY($2::int[])',
          [companyId, departmentIds],
        )
      : [];
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  async scheduleRewards(actor: AuthenticatedUser, dto: ScheduleRewardsDto) {
    this.authorize(actor, 'engagement:schedule');
    this.authorize(actor, 'payroll:inputs');
    const scoped = narrowActorToPermissions(
      actor,
      ['engagement:schedule', 'payroll:inputs'],
      true,
    );
    const companyId = this.access.ensureActorCompanyId(scoped);
    const memberId = this.access.ensureActorMembershipId(scoped);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const cases = manager.getRepository(EngagementCase);
      const rows = await cases
        .createQueryBuilder('reward')
        .where({ companyId, kind: 'REWARD', id: In(dto.case_ids) })
        .orderBy('reward.id', 'ASC')
        .setLock('pessimistic_write')
        .getMany();
      if (rows.length !== dto.case_ids.length)
        throw new NotFoundException('A reward case is missing.');
      const repo = manager.getRepository(EngagementRecipient);
      const allocations = await repo.findBy({
        companyId,
        caseId: In(dto.case_ids),
      });
      await this.employees(
        scoped,
        companyId,
        allocations.map(({ employeeId }) => employeeId),
        manager,
      );
      if (rows.some((row) => row.approvedBy === memberId))
        throw new ForbiddenException(
          'A different user must schedule the approved reward.',
        );
      const requested = await manager.findOneBy(PayrollPeriod, {
        id: dto.period_id,
        companyId,
      });
      if (!requested) throw new NotFoundException('Payroll period not found.');
      const needsCarry =
        !this.payroll.acceptingInputs(requested) && dto.carry_forward === true;
      const scheduled = rows.every((row) => row.status === 'SCHEDULED');
      const priorIds = [
        ...new Set(allocations.flatMap((row) => row.payrollInputId ?? [])),
      ];
      const priorInputs = priorIds.length
        ? await manager.findBy(PayrollPeriodInput, {
            companyId,
            id: In(priorIds),
          })
        : [];
      if (scheduled) {
        if (
          !priorIds.length ||
          priorInputs.length !== priorIds.length ||
          allocations.some((row) => !row.payrollInputId)
        ) {
          throw new ConflictException(
            'A scheduled reward has an incomplete payroll allocation.',
          );
        }
        const existingPeriod = priorInputs[0].periodId;
        if (priorInputs.every((input) => input.periodId === existingPeriod)) {
          if (existingPeriod === requested.id && !needsCarry)
            return { periodId: existingPeriod, inputIds: priorIds };
          if (needsCarry && existingPeriod !== requested.id) {
            const carried = await manager.findBy(EngagementEvent, {
              companyId,
              caseId: In(dto.case_ids),
              action: 'PAYROLL_CARRIED_FORWARD',
            });
            const matches = new Set(
              carried
                .filter(
                  (entry) =>
                    entry.details.sourcePeriodId === requested.id &&
                    entry.details.periodId === existingPeriod,
                )
                .map((entry) => entry.caseId),
            );
            if (matches.size === rows.length)
              return { periodId: existingPeriod, inputIds: priorIds };
          }
        }
        if (
          !needsCarry ||
          priorInputs.some((input) => input.periodId !== requested.id)
        )
          throw new ConflictException(
            'These rewards are assigned to a different payroll period.',
          );
        if (
          (await repo.countBy({ companyId, payrollInputId: In(priorIds) })) !==
          allocations.length
        )
          throw new ConflictException(
            'Include every reward linked to the original payroll inputs.',
          );
      }
      if (
        !scheduled &&
        (rows.some((row) => row.status !== 'APPROVED') || priorIds.length)
      ) {
        throw new ConflictException(
          'Schedule approved rewards that have no active payroll allocation.',
        );
      }
      const categories = await manager.findBy(EngagementCategory, {
        companyId,
        id: In(rows.map((row) => row.categoryId)),
      });
      const categoryById = new Map(
        categories.map((category) => [category.id, category]),
      );
      let periodId = requested.id;
      if (needsCarry) {
        const carryDays = Math.min(
          ...rows.map(
            (row) =>
              categoryById.get(row.categoryId)?.policy.carryForwardDays ?? 0,
          ),
        );
        if (carryDays < 1)
          throw new ConflictException(
            'The approved reward policy does not allow carry-forward.',
          );
        const latest = new Date(requested.paymentDate + 'T00:00:00Z');
        latest.setUTCDate(latest.getUTCDate() + carryDays);
        const employeeIds = [
          ...new Set(allocations.map((row) => row.employeeId)),
        ];
        const enrollments = await manager.findBy(EmployeePayrollEnrollment, {
          companyId,
          calendarId: requested.calendarId,
          employeeId: In(employeeIds),
          status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
        });
        const candidates = await manager.find(PayrollPeriod, {
          where: {
            companyId,
            calendarId: requested.calendarId,
            startDate: MoreThan(requested.endDate),
            paymentDate: LessThanOrEqual(latest.toISOString().slice(0, 10)),
          },
          order: { startDate: 'ASC' },
        });
        const next = candidates.find(
          (period) =>
            this.payroll.acceptingInputs(period) &&
            employeeIds.every((employeeId) =>
              enrollments.some(
                (enrollment) =>
                  enrollment.employeeId === employeeId &&
                  enrollment.effectiveFrom <= period.endDate &&
                  (!enrollment.effectiveTo ||
                    enrollment.effectiveTo >= period.startDate),
              ),
            ),
        );
        if (!next)
          throw new ConflictException(
            'No eligible payroll period falls within the approved carry-forward window.',
          );
        periodId = next.id;
        for (const prior of priorInputs)
          await this.payroll.cancelExpiredRewardInput(scoped, prior, manager);
      }
      const groups = new Map<
        string,
        {
          employeeId: number;
          componentCode: string;
          earnedOn?: string;
          amount: bigint;
          items: EngagementRecipient[];
        }
      >();
      const profiles = await manager
        .getRepository(EmployeePayrollProfile)
        .findBy({
          companyId,
          employeeId: In(allocations.map(({ employeeId }) => employeeId)),
        });
      const currencyByEmployee = new Map(
        profiles.map(({ employeeId, currency }) => [employeeId, currency]),
      );
      const targetPeriod =
        periodId === requested.id
          ? requested
          : await manager.findOneByOrFail(PayrollPeriod, {
              companyId,
              id: periodId,
            });
      for (const row of rows) {
        const category = categoryById.get(row.categoryId)!;
        const componentCode = category.policy.componentCode;
        if (!componentCode)
          throw new ConflictException(
            'This reward must be delivered outside payroll.',
          );
        const earnedOn =
          row.effectiveDate >= targetPeriod.startDate &&
          row.effectiveDate <= targetPeriod.endDate
            ? row.effectiveDate
            : undefined;
        const component = await findSalaryComponentOn(
          manager,
          { companyId, code: componentCode },
          earnedOn ?? targetPeriod.startDate,
        );
        if (
          !component ||
          component.category !== SalaryComponentCategoryEnum.EARNING ||
          component.includeInGross !== (category.policy.rewardMode === 'CASH')
        ) {
          throw new ConflictException(
            'The payroll component must match the approved cash or noncash treatment.',
          );
        }
        for (const recipient of allocations.filter(
          (item) => item.caseId === row.id,
        )) {
          if (
            currencyByEmployee.get(recipient.employeeId) !==
            category.policy.currency
          ) {
            throw new ConflictException(
              'The reward currency must match the employee’s payroll profile.',
            );
          }
          const key = `${recipient.employeeId}:${componentCode}:${earnedOn ?? ''}`;
          const group = groups.get(key) ?? {
            employeeId: recipient.employeeId,
            componentCode,
            earnedOn,
            amount: 0n,
            items: [],
          };
          group.amount += PayrollMoney.toCents(recipient.amount);
          group.items.push(recipient);
          groups.set(key, group);
        }
      }
      const inputIds: number[] = [];
      for (const group of groups.values()) {
        const input = await this.payroll.createInput(
          scoped,
          group.employeeId,
          {
            period_id: periodId,
            component_code: group.componentCode,
            earned_on: group.earnedOn,
            amount: PayrollMoney.fromCents(group.amount),
            reason: 'Approved employee reward allocations',
            reference: `HRMS-REWARD-${periodId}-${Math.min(...group.items.map(({ id }) => id))}`,
          },
          manager,
        );
        await repo.update(
          { companyId, id: In(group.items.map(({ id }) => id)) },
          { payrollInputId: input.id },
        );
        inputIds.push(input.id);
      }
      for (const row of rows) {
        row.status = 'SCHEDULED';
        await cases.save(row);
        await this.event(
          manager,
          row,
          memberId,
          needsCarry ? 'PAYROLL_CARRIED_FORWARD' : 'PAYROLL_SCHEDULED',
          {
            periodId,
            ...(needsCarry
              ? { sourcePeriodId: requested.id, previousInputIds: priorIds }
              : {}),
          },
        );
      }
      return { periodId, inputIds };
    });
  }

  async releaseCancelledInputs(actor: AuthenticatedUser, id: number) {
    const scoped = this.authorize(actor, 'engagement:schedule');
    const companyId = this.access.ensureActorCompanyId(scoped);
    const memberId = this.access.ensureActorMembershipId(scoped);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const cases = manager.getRepository(EngagementCase);
      const row = await cases.findOne({
        where: { companyId, id, kind: 'REWARD' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row || row.status !== 'SCHEDULED')
        throw new ConflictException('This reward has no scheduled allocation.');
      const repository = manager.getRepository(EngagementRecipient);
      const allocations = await repository.findBy({ companyId, caseId: id });
      await this.employees(
        scoped,
        companyId,
        allocations.map(({ employeeId }) => employeeId),
        manager,
      );
      const ids = [
        ...new Set(
          allocations.flatMap(({ payrollInputId }) => payrollInputId ?? []),
        ),
      ];
      if (
        !ids.length ||
        (await manager
          .getRepository(PayrollPeriodInput)
          .countBy({ companyId, id: In(ids), status: 'CANCELLED' })) !==
          ids.length
      ) {
        throw new ConflictException(
          'Payroll must cancel every linked draft before the allocations can be rescheduled.',
        );
      }
      await repository.update(
        { companyId, caseId: id },
        { payrollInputId: null },
      );
      row.status = 'APPROVED';
      await cases.save(row);
      await this.event(manager, row, memberId, 'PAYROLL_RELEASED', {
        inputIds: ids,
      });
      return row;
    });
  }

  async linkRewardRecovery(
    actor: AuthenticatedUser,
    id: number,
    dto: RewardRecoveryDto,
  ) {
    this.authorize(actor, 'engagement:finance');
    this.authorize(actor, 'payroll:deductions-read');
    const scoped = narrowActorToPermissions(
      actor,
      ['engagement:finance', 'payroll:deductions-read'],
      true,
    );
    const companyId = this.access.ensureActorCompanyId(scoped);
    const memberId = this.access.ensureActorMembershipId(scoped);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const row = await manager.findOne(EngagementCase, {
        where: { companyId, id, kind: 'REWARD' },
        lock: { mode: 'pessimistic_write' },
      });
      const recipient = await manager.findOneBy(EngagementRecipient, {
        companyId,
        caseId: id,
        id: dto.recipient_id,
      });
      if (!row || !recipient?.payrollInputId || !recipient.amount)
        throw new NotFoundException('Payroll reward allocation not found.');
      const category = await manager.findOneByOrFail(EngagementCategory, {
        companyId,
        id: row.categoryId,
      });
      if (category.policy.rewardMode !== 'CASH')
        throw new ConflictException(
          'Payroll recovery links apply to cash rewards.',
        );
      await this.employees(scoped, companyId, [recipient.employeeId], manager);
      if (
        row.requestedBy === memberId ||
        actor.employeeId === recipient.employeeId
      )
        throw new ForbiddenException(
          'A separate finance reviewer must link the recovery.',
        );
      const input = await manager.findOneByOrFail(PayrollPeriodInput, {
        companyId,
        id: recipient.payrollInputId,
      });
      const run = await manager.findOneBy(PayrollRun, {
        companyId,
        periodId: input.periodId,
        status: 'LOCKED',
      });
      const result = run?.results.find(({ rewardAllocations }) =>
        rewardAllocations?.some(
          (entry) =>
            entry.recipientId === recipient.id && entry.inputId === input.id,
        ),
      );
      const payslip = result?.publishedPayslipId
        ? await manager.findOneBy(PublishedPayslip, {
            companyId,
            id: result.publishedPayslipId,
          })
        : null;
      const hold = result?.wageAdjustment?.hold;
      const holdCleared =
        !hold ||
        (await outstandingWageHolds(manager, companyId, [hold.id])).get(
          hold.id,
        ) === 0n;
      if (
        !run ||
        !result ||
        !holdCleared ||
        (payslip?.paymentStatus !== 'PAID' &&
          !(hold && PayrollMoney.toCents(wagesPayable(result)) === 0n))
      )
        throw new ConflictException(
          'A recovery must reference a confirmed paid reward.',
        );
      const errorReference = this.text(
        dto.calculation_error_reference,
        'Calculation error evidence',
      );
      const [deduction] = await manager.query<
        Array<{
          amount: string;
          status: string;
          eligible: boolean;
          authorized: boolean;
        }>
      >(
        `
        SELECT deduction.amount::text, deduction.status, later.start_date > original.end_date AS eligible,
          ((NOT category.requires_consent OR deduction.consent_id IS NOT NULL)
            AND (NOT category.requires_acknowledgment OR deduction.acknowledged_at IS NOT NULL)) AS authorized
        FROM payroll_employee_deductions deduction
        JOIN payroll_deduction_categories category ON category.company_id = deduction.company_id AND category.id = deduction.category_id
        JOIN payroll_periods later ON later.company_id = deduction.company_id AND later.id = deduction.initial_period_id
        JOIN payroll_periods original ON original.company_id = deduction.company_id AND original.id = $4
        WHERE deduction.company_id = $1 AND deduction.id = $2 AND deduction.employee_id = $3 AND deduction.currency = $5
          AND upper(deduction.reference) = upper($6)
        FOR UPDATE OF deduction
      `,
        [
          companyId,
          dto.deduction_id,
          recipient.employeeId,
          input.periodId,
          result.currency,
          errorReference,
        ],
      );
      if (
        !deduction ||
        deduction.status !== 'APPROVED' ||
        !deduction.eligible ||
        !deduction.authorized
      ) {
        throw new ConflictException(
          'Choose a later approved deduction for this employee and currency that carries the payroll calculation-error reference.',
        );
      }
      const [totals] = await manager.query<Array<{ allocated: string }>>(
        `
        SELECT COALESCE(SUM(deduction.amount),0)::text AS allocated
        FROM engagement_reward_recoveries linked JOIN payroll_employee_deductions deduction
          ON deduction.company_id = linked.company_id AND deduction.id = linked.deduction_id
        WHERE linked.company_id = $1 AND linked.recipient_id = $2
      `,
        [companyId, recipient.id],
      );
      if (
        PayrollMoney.toCents(totals.allocated) +
          PayrollMoney.toCents(deduction.amount) >
        PayrollMoney.toCents(recipient.amount)
      ) {
        throw new ConflictException(
          'The linked recoveries would exceed the original reward.',
        );
      }
      const [linked] = await manager.query<Array<{ id: number }>>(
        `INSERT INTO engagement_reward_recoveries
        (company_id,recipient_id,deduction_id,original_run_id,reason,recorded_by) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (company_id,deduction_id) DO NOTHING RETURNING id`,
        [
          companyId,
          recipient.id,
          dto.deduction_id,
          run.id,
          dto.reason.trim(),
          memberId,
        ],
      );
      if (!linked)
        throw new ConflictException(
          'This payroll deduction is already linked to a reward recovery.',
        );
      await this.event(manager, row, memberId, 'RECOVERY_LINKED', {
        recipientId: recipient.id,
        deductionId: dto.deduction_id,
        originalRunId: run.id,
        calculationErrorReference: errorReference,
      });
      return linked;
    });
  }

  async recordPaymentException(
    actor: AuthenticatedUser,
    id: number,
    dto: RewardPaymentExceptionDto,
  ) {
    const scoped = this.authorize(actor, 'engagement:finance');
    const companyId = this.access.ensureActorCompanyId(scoped);
    const memberId = this.access.ensureActorMembershipId(scoped);
    return this.db.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const reward = await manager.findOne(EngagementCase, {
        where: { id, companyId, kind: 'REWARD', status: 'SCHEDULED' },
        lock: { mode: 'pessimistic_write' },
      });
      const recipient = await manager.findOneBy(EngagementRecipient, {
        id: dto.recipient_id,
        companyId,
        caseId: id,
      });
      if (!reward || !recipient?.payrollInputId)
        throw new NotFoundException('Scheduled reward allocation not found.');
      await this.employees(scoped, companyId, [recipient.employeeId], manager);
      if (actor.employeeId === recipient.employeeId)
        throw new ForbiddenException(
          'An independent finance reviewer must record this exception.',
        );
      const state = (
        await this.paymentStates(companyId, [recipient], manager)
      ).get(recipient.id);
      const opening = dto.action === 'OPEN';
      if (
        !state ||
        (opening
          ? state.paymentStatus !== 'FAILED'
          : state.paymentStatus !== 'PAID')
      )
        throw new ConflictException(
          opening
            ? 'Payroll must record a payment failure first.'
            : 'Payroll must confirm payment before the exception can close.',
        );
      const desiredState = opening ? 'OPEN' : 'RESOLVED';
      if (state.paymentException === desiredState)
        return { recipientId: recipient.id, status: desiredState };
      if (!opening && state.paymentException !== 'OPEN')
        throw new ConflictException('There is no open exception to resolve.');
      await this.event(
        manager,
        reward,
        memberId,
        opening ? 'PAYMENT_EXCEPTION_OPEN' : 'PAYMENT_EXCEPTION_RESOLVED',
        {
          recipientId: recipient.id,
          evidenceReference: this.text(
            dto.evidence_reference,
            'Evidence reference',
          ),
          reason: this.text(dto.reason, 'Reason'),
        },
      );
      return { recipientId: recipient.id, status: desiredState };
    });
  }

  private async paymentStates(
    companyId: number,
    recipients: EngagementRecipient[],
    manager = this.db.manager,
  ) {
    type PaymentState = {
      paymentStatus: string;
      payrollPeriodId: number;
      confirmedReference: string | null;
      recoveredAmount?: string;
      recoveryAuthorized?: string;
      recoveryStatus?: 'AUTHORIZED' | 'PARTIALLY_RECOVERED' | 'RECOVERED';
      paymentException?: 'OPEN' | 'RESOLVED';
    };
    const ids = [
      ...new Set(
        recipients.flatMap(({ payrollInputId }) => payrollInputId ?? []),
      ),
    ];
    if (!ids.length) return new Map<number, PaymentState>();
    const rewardModes = await manager.query<
      Array<{ id: number; mode: string }>
    >(
      `SELECT reward.id, category.policy->>'rewardMode' AS mode
      FROM engagement_cases reward JOIN engagement_category_versions category ON category.company_id = reward.company_id AND category.id = reward.category_id
      WHERE reward.company_id = $1 AND reward.id = ANY($2::int[])`,
      [companyId, [...new Set(recipients.map(({ caseId }) => caseId))]],
    );
    const rewardMode = new Map(rewardModes.map(({ id, mode }) => [id, mode]));
    const inputs = await manager
      .getRepository(PayrollPeriodInput)
      .findBy({ companyId, id: In(ids) });
    const byId = new Map(inputs.map((input) => [input.id, input]));
    const runs = inputs.length
      ? await manager.getRepository(PayrollRun).findBy({
          companyId,
          periodId: In(inputs.map(({ periodId }) => periodId)),
          status: 'LOCKED',
        })
      : [];
    const lockedByPeriod = new Map(
      runs.map((run) => [run.periodId, run.results]),
    );
    const holdBalances = await outstandingWageHolds(
      manager,
      companyId,
      runs.flatMap(({ results }) =>
        results.flatMap(({ wageAdjustment }) => wageAdjustment?.hold?.id ?? []),
      ),
    );
    const payslipIds = runs.flatMap((run) =>
      run.results.flatMap((result) => result.publishedPayslipId ?? []),
    );
    const payslips = payslipIds.length
      ? await manager
          .getRepository(PublishedPayslip)
          .findBy({ companyId, id: In(payslipIds) })
      : [];
    const payslipById = new Map(
      payslips.map((payslip) => [payslip.id, payslip]),
    );
    const recovery = await manager.query<
      Array<{ recipient_id: number; authorized: string; collected: string }>
    >(
      `
      SELECT link.recipient_id, SUM(deduction.amount)::text AS authorized,
        SUM(COALESCE(payroll.amount,0) + COALESCE(exit.amount,0) - COALESCE(refunds.amount,0))::text AS collected
      FROM engagement_reward_recoveries link
      JOIN payroll_employee_deductions deduction ON deduction.company_id = link.company_id AND deduction.id = link.deduction_id
      LEFT JOIN LATERAL (SELECT SUM(amount) AS amount FROM payroll_deduction_allocations
        WHERE company_id = link.company_id AND deduction_id = link.deduction_id AND collected = true) payroll ON true
      LEFT JOIN LATERAL (SELECT SUM(amount) AS amount FROM payroll_exit_office_allocations
        WHERE company_id = link.company_id AND deduction_id = link.deduction_id AND collected = true) exit ON true
      LEFT JOIN LATERAL (SELECT SUM(amount) AS amount FROM payroll_deduction_refunds
        WHERE company_id = link.company_id AND deduction_id = link.deduction_id AND status = 'PAID') refunds ON true
      WHERE link.company_id = $1 AND link.recipient_id = ANY($2::int[])
      GROUP BY link.recipient_id
    `,
      [companyId, recipients.map(({ id }) => id)],
    );
    const recoveries = new Map(
      recovery.map((item) => [item.recipient_id, item]),
    );
    const exceptions = await manager.query<
      Array<{ recipient_id: number; action: string }>
    >(
      `
      SELECT DISTINCT ON (details->>'recipientId') (details->>'recipientId')::int AS recipient_id, action
      FROM engagement_case_events
      WHERE company_id = $1 AND case_id = ANY($2::int[])
        AND action IN ('PAYMENT_EXCEPTION_OPEN', 'PAYMENT_EXCEPTION_RESOLVED')
      ORDER BY details->>'recipientId', id DESC
      `,
      [companyId, [...new Set(recipients.map(({ caseId }) => caseId))]],
    );
    const exceptionByRecipient = new Map(
      exceptions.map((entry) => [entry.recipient_id, entry.action]),
    );
    const states = new Map<number, PaymentState>();
    for (const recipient of recipients) {
      const input = byId.get(recipient.payrollInputId ?? 0);
      if (!input) continue;
      const result = lockedByPeriod
        .get(input.periodId)
        ?.find(
          (item) =>
            item.employeeId === recipient.employeeId &&
            item.rewardAllocations?.some(
              (allocation) =>
                allocation.recipientId === recipient.id &&
                allocation.inputId === input.id,
            ),
        );
      const payslip = payslipById.get(result?.publishedPayslipId ?? 0);
      const correction = recoveries.get(recipient.id);
      const exception = exceptionByRecipient.get(recipient.id);
      const nonCash = rewardMode.get(recipient.caseId) === 'NON_CASH';
      const hold = result?.wageAdjustment?.hold;
      const held = hold && holdBalances.get(hold.id) !== 0n;
      const releasedInFull =
        result &&
        hold &&
        !held &&
        PayrollMoney.toCents(wagesPayable(result)) === 0n;
      const cashStatus =
        payslip?.paymentStatus === 'FAILED'
          ? 'FAILED'
          : held
            ? 'WAGES_HELD'
            : releasedInFull
              ? 'PAID'
              : (payslip?.paymentStatus ??
                (result ? 'PROCESSED' : input.status));
      states.set(recipient.id, {
        payrollPeriodId: input.periodId,
        paymentStatus: nonCash && result ? 'TAX_RECORDED' : cashStatus,
        confirmedReference: nonCash
          ? recipient.paymentReference
          : cashStatus === 'PAID'
            ? (payslip?.paymentReference ?? null)
            : null,
        ...(exception
          ? {
              paymentException:
                exception === 'PAYMENT_EXCEPTION_OPEN' ? 'OPEN' : 'RESOLVED',
            }
          : {}),
        ...(correction
          ? {
              recoveredAmount: correction.collected,
              recoveryAuthorized: correction.authorized,
              recoveryStatus:
                PayrollMoney.toCents(correction.collected) >=
                PayrollMoney.toCents(recipient.amount ?? '0')
                  ? 'RECOVERED'
                  : PayrollMoney.toCents(correction.collected) > 0n
                    ? 'PARTIALLY_RECOVERED'
                    : 'AUTHORIZED',
            }
          : {}),
      });
    }
    return states;
  }

  async certificate(actor: AuthenticatedUser, id: number) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const row = await this.db.getRepository(EngagementCase).findOneBy({
      companyId,
      id,
      kind: In(['RECOGNITION', 'AWARD']),
      status: In(['APPROVED', 'PUBLISHED']),
    });
    if (!row) throw new NotFoundException('Certificate not available.');
    const people = await this.db
      .getRepository(EngagementRecipient)
      .findBy({ companyId, caseId: id });
    if (hasPermission(actor.permissions, 'engagement:read')) {
      await this.employees(
        this.authorize(actor, 'engagement:read'),
        companyId,
        people.map(({ employeeId }) => employeeId),
        this.db.manager,
      );
    } else {
      this.authorize(actor, 'engagement:own');
      if (!people.some((person) => person.employeeId === actor.employeeId))
        throw new NotFoundException('Certificate not available.');
    }
    const category = await this.db
      .getRepository(EngagementCategory)
      .findOneByOrFail({ companyId, id: row.categoryId });
    if (!category.policy.certificateText)
      throw new NotFoundException(
        'This category has no configured certificate.',
      );
    return {
      title: row.title,
      names: people.map(({ employeeName }) => employeeName),
      text: category.policy.certificateText,
      date: row.effectiveDate,
    };
  }
}
