import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
} from 'typeorm';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { hasPermission } from '../../../common/utils/permission.util';
import { NotificationsService } from '../../notifications/notifications.service';
import { TrainingActionQueueService } from './training-action-queue.service';
import { NotificationCategoryEnum } from '../../notifications/enums/notification-category.enum';
import { AttendanceScheduleResolverService } from '../attendance/processing/attendance-schedule-resolver.service';
import { AttendanceRecalculationJob } from '../attendance/processing/entities/attendance-recalculation-job.entity';
import { AttendanceProcessingJobStatusEnum } from '../attendance/processing/enums/attendance-processing-job-status.enum';
import { Employee } from '../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { EmployeeProfessionalQualification } from '../employees/entities/employee-professional-qualification.entity';
import { LeaveRequest } from '../leave/entities/leave-request.entity';
import { LeaveStatusEnum } from '../leave/enums/leave-status.enum';
import { attendanceLeaveInterval } from '../leave/utils/attendance-leave-interval';
import {
  OfficialDutyAssignment,
  OfficialDutyType,
} from '../official-duty/entities/official-duty-assignment.entity';
import { lockPayrollLifecycle } from '../payroll/services/payroll-change-window';
import { PayrollMoney } from '../payroll/services/payroll-money.util';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import { Position } from '../positions/entities/position.entity';
import { HrAccessService } from '../shared/hr-access.service';
import { HrEvidenceService } from '../shared/hr-evidence.service';
import { normalizeDateInput } from '../shared/hr.utils';
import type {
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
import { trainingGapQuery, trainingKpiResults } from './training-gap-query';
import {
  TrainingBudget,
  TrainingCertificate,
  TrainingEvent,
  TrainingParticipant,
  TrainingProgram,
  TrainingProvider,
  TrainingSession,
} from './training.entity';

const dayMilliseconds = 86_400_000;
const reservedSeats = [
  'CONFIRMED',
  'ATTENDED',
  'PARTIAL',
  'ABSENT',
  'FAILED',
  'COMPLETED',
] as const;
const awaitingAttendance = ['REQUESTED', 'WAITLISTED', 'CONFIRMED'] as const;
const finishedAttendance = [
  'ATTENDED',
  'PENDING_COMPLETION',
  'PARTIAL',
  'ABSENT',
  'FAILED',
  'COMPLETED',
] as const;
const liveSessions = ['SCHEDULED', 'COMPLETED'] as const;
const trainingNotices: Record<string, string> = {
  CONFIRMED: 'Training place confirmed',
  WAITLISTED: 'Training waitlist updated',
  CANCEL: 'Training session cancelled',
  RESCHEDULE: 'Training schedule changed',
  COMPLETED: 'Training completed',
  CERTIFICATE_ISSUED: 'Training certificate available',
  CERTIFICATE_REVOKED: 'Training certificate status changed',
};

@Injectable()
export class TrainingService {
  constructor(
    private readonly db: DataSource,
    private readonly access: HrAccessService,
    private readonly schedules: AttendanceScheduleResolverService,
    private readonly notifications: NotificationsService,
    private readonly evidence: HrEvidenceService,
    @Optional() private readonly actionQueue?: TrainingActionQueueService,
  ) {}

  private authorize(
    actor: AuthenticatedUser,
    permission: string,
    companyWide = false,
  ) {
    if (!hasPermission(actor.permissions, permission))
      throw new ForbiddenException('Training permission is required.');
    const scoped = narrowActorToPermissions(actor, [permission]);
    this.access.assertCompanyScopedActor(scoped);
    if (companyWide && !this.access.hasCompanyScope(scoped))
      throw new ForbiddenException(
        'This action requires company-wide training scope.',
      );
    return scoped;
  }

  private required(value: string | undefined, label: string) {
    const text = value?.trim();
    if (!text) throw new BadRequestException(`${label} is required.`);
    return text;
  }

  private instant(value: string | undefined) {
    if (
      !value ||
      !/(Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))
    ) {
      throw new BadRequestException(
        'Use a date and time with an explicit time zone.',
      );
    }
    return new Date(value);
  }

  private dates(startsAt?: string, endsAt?: string, deadline?: string) {
    const start = this.instant(startsAt);
    const end = this.instant(endsAt);
    const registrationDeadline = deadline ? this.instant(deadline) : null;
    if (
      end <= start ||
      (registrationDeadline && registrationDeadline > start) ||
      payrollBusinessDate(start) !==
        payrollBusinessDate(new Date(end.getTime() - 1))
    ) {
      throw new BadRequestException(
        'Schedule each occurrence within one local day. Registration must close before it starts.',
      );
    }
    return { startsAt: start, endsAt: end, registrationDeadline };
  }

  async configuration(actor: AuthenticatedUser) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const [programs, providers, budgets] = await Promise.all([
      this.db.getRepository(TrainingProgram).find({
        where: { companyId },
        order: { code: 'ASC', revision: 'DESC' },
        take: 1000,
      }),
      this.db
        .getRepository(TrainingProvider)
        .find({ where: { companyId }, order: { name: 'ASC' }, take: 1000 }),
      this.db
        .getRepository(TrainingBudget)
        .find({ where: { companyId }, order: { endsOn: 'DESC' }, take: 1000 }),
    ]);
    const finance =
      hasPermission(actor.permissions, 'training:budget') &&
      this.access.hasCompanyScope(
        narrowActorToPermissions(actor, ['training:budget']),
      );
    return {
      programs,
      providers,
      budgets: budgets.map(
        ({
          id,
          title,
          startsOn,
          endsOn,
          currency,
          limit,
          committed,
          spent,
        }) => ({
          id,
          title,
          startsOn,
          endsOn,
          currency,
          ...(finance ? { limit, committed, spent } : {}),
        }),
      ),
    };
  }

  async createProvider(actor: AuthenticatedUser, dto: TrainingProviderDto) {
    const companyId = this.authorize(
      actor,
      'training:configure',
      true,
    ).companyId!;
    const name = this.required(dto.name, 'Provider name');
    return this.db.transaction(async (manager) => {
      await this.lock(manager, companyId);
      const exists = await manager
        .getRepository(TrainingProvider)
        .createQueryBuilder('provider')
        .where(
          'provider.companyId = :companyId AND LOWER(provider.name) = LOWER(:name)',
          { companyId, name },
        )
        .getExists();
      if (exists)
        throw new ConflictException('A provider with this name exists.');
      return manager.save(TrainingProvider, { companyId, ...dto, name });
    });
  }

  async createProgram(actor: AuthenticatedUser, dto: TrainingProgramDto) {
    const scoped = this.authorize(actor, 'training:configure', true);
    const companyId = scoped.companyId!;
    const effectiveFrom = normalizeDateInput(
      dto.effectiveFrom,
      'effectiveFrom',
    );
    return this.db.transaction(async (manager) => {
      await this.lock(manager, companyId);
      const gapRules = dto.gapRules ?? [];
      if (
        new Set(gapRules.map(({ type, code }) => type + ':' + code)).size !==
        gapRules.length
      )
        throw new BadRequestException(
          'Each performance gap can appear once per program.',
        );
      for (const rule of gapRules) {
        const [known] = await manager.query<unknown[]>(
          rule.type === 'KPI'
            ? "SELECT 1 FROM phase1a_kpi_definitions WHERE company_id = $1 AND code = $2 AND status = 'published' LIMIT 1"
            : "SELECT 1 FROM phase4_evaluation_template_versions template, LATERAL jsonb_array_elements(template.config->'competencies') criterion WHERE template.company_id = $1 AND template.published_at IS NOT NULL AND criterion->>'code' = $2 LIMIT 1",
          [companyId, rule.code],
        );
        if (!known)
          throw new BadRequestException(
            'Choose a published KPI or competency code in this company.',
          );
      }
      if (
        !(await manager.existsBy(TrainingProvider, {
          id: dto.providerId,
          companyId,
        }))
      )
        throw new NotFoundException('Training provider not found.');
      if (
        dto.targetPositionId &&
        !(await manager.existsBy(Position, {
          id: dto.targetPositionId,
          company_id: companyId,
        }))
      )
        throw new NotFoundException('Target position not found.');
      const latest = await manager.findOne(TrainingProgram, {
        where: { companyId, code: dto.code },
        order: { revision: 'DESC' },
      });
      if (latest && effectiveFrom <= latest.effectiveFrom)
        throw new ConflictException(
          'Choose an effective date after the preceding revision.',
        );
      return manager.save(TrainingProgram, {
        ...dto,
        gapRules,
        companyId,
        effectiveFrom,
        revision: (latest?.revision ?? 0) + 1,
        title: this.required(dto.title, 'Program title'),
        category: this.required(dto.category, 'Category'),
        objectives: this.required(dto.objectives, 'Objectives'),
        createdBy: scoped.companyMembershipId!,
      });
    });
  }

  async createBudget(actor: AuthenticatedUser, dto: TrainingBudgetDto) {
    const companyId = this.authorize(actor, 'training:budget', true).companyId!;
    const startsOn = normalizeDateInput(dto.startsOn, 'startsOn');
    const endsOn = normalizeDateInput(dto.endsOn, 'endsOn');
    if (endsOn < startsOn || PayrollMoney.toCents(dto.limit) <= 0n)
      throw new BadRequestException(
        'A positive budget and valid date range are required.',
      );
    return this.db.manager.save(TrainingBudget, {
      ...dto,
      companyId,
      startsOn,
      endsOn,
      title: this.required(dto.title, 'Budget title'),
      committed: '0.00',
      spent: '0.00',
    });
  }

  private lock(manager: EntityManager, companyId: number) {
    return manager.query(
      'SELECT pg_advisory_xact_lock(hashtext($1), $2::int)',
      ['hr-training-calendar', companyId],
    );
  }

  private async event(
    manager: EntityManager,
    actor: AuthenticatedUser,
    session: TrainingSession,
    action: string,
    participantId: number | null = null,
    details: Record<string, unknown> = {},
  ) {
    const event = await manager.save(TrainingEvent, {
      companyId: session.companyId,
      sessionId: session.id,
      actorId: actor.companyMembershipId!,
      action,
      participantId,
      details,
    });
    const title = trainingNotices[action];
    if (title && participantId) {
      await this.notifyParticipants(
        manager,
        session.companyId,
        [participantId],
        action,
        title,
        event.id,
      );
    }
    return event;
  }

  private async notifyParticipants(
    manager: EntityManager,
    companyId: number,
    participantIds: number[],
    action: string,
    title: string,
    eventId: number,
  ) {
    if (!participantIds.length) return;
    const recipients = await manager.query<
      Array<{ member_id: number; participant_id: number }>
    >(
      `
      SELECT member.id AS member_id, participant.id AS participant_id FROM training_participants participant
      JOIN employees employee ON employee.company_id = participant.company_id AND employee.id = participant.employee_id
      JOIN company_users member ON member.company_id = employee.company_id AND member.id = employee.company_user_id
      WHERE participant.company_id = $1 AND participant.id = ANY($2::int[]) AND member.status = 'active'
    `,
      [companyId, participantIds],
    );
    for (const row of recipients) {
      await this.notifications.createAndPush(
        {
          company_id: companyId,
          receiver_company_user_id: row.member_id,
          category: NotificationCategoryEnum.HR,
          event_key: 'hr.training.' + action.toLowerCase(),
          recipient_type: 'EMPLOYEE',
          title,
          message: 'Open My Training to view the update.',
          action_url: '/dashboard/me/training',
          entity_type: 'training_participant',
          entity_id: row.participant_id,
          related_module: 'training',
          dedupe_key: 'training:decision:' + eventId + ':' + row.participant_id,
        },
        manager,
      );
    }
  }

  private async session(manager: EntityManager, companyId: number, id: number) {
    const row = await manager.findOneBy(TrainingSession, { companyId, id });
    if (!row) throw new NotFoundException('Training session not found.');
    return row;
  }

  private async program(manager: EntityManager, session: TrainingSession) {
    return manager.findOneByOrFail(TrainingProgram, {
      companyId: session.companyId,
      id: session.programId,
    });
  }

  async createSessions(actor: AuthenticatedUser, dto: TrainingSessionDto) {
    const scoped = this.authorize(actor, 'training:manage', true);
    const companyId = scoped.companyId!;
    const dates = this.dates(
      dto.startsAt,
      dto.endsAt,
      dto.registrationDeadline,
    );
    if (PayrollMoney.toCents(dto.estimatedCost ?? '0') > 0n && !dto.budgetId)
      throw new BadRequestException('Select a budget for the estimated cost.');
    const {
      delivery,
      capacity,
      programId,
      budgetId,
      meetingUrl,
      materialReference,
    } = dto;
    return this.db.transaction(async (manager) => {
      await this.lock(manager, companyId);
      const program = await manager.findOneBy(TrainingProgram, {
        companyId,
        id: programId,
      });
      if (
        !program ||
        program.effectiveFrom > payrollBusinessDate(dates.startsAt)
      )
        throw new BadRequestException(
          'Choose a program effective on the first session date.',
        );
      const count = dto.occurrenceCount ?? 1;
      const seriesId = count > 1 ? randomUUID() : null;
      const rows: TrainingSession[] = [];
      const venue = this.required(dto.venue, 'Venue or platform');
      const trainer = this.required(dto.trainer, 'Trainer');
      for (let occurrence = 0; occurrence < count; occurrence++) {
        const offset =
          occurrence * (dto.repeatEveryWeeks ?? 1) * 7 * dayMilliseconds;
        const shiftDate = (date: Date) => new Date(date.getTime() + offset);
        const row = manager.create(TrainingSession, {
          companyId,
          programId,
          delivery,
          capacity,
          seriesId,
          budgetId: budgetId ?? null,
          meetingUrl: meetingUrl ?? null,
          materialReference: materialReference?.trim() || null,
          venue,
          trainer,
          estimatedCost: dto.estimatedCost ?? '0.00',
          startsAt: shiftDate(dates.startsAt),
          endsAt: shiftDate(dates.endsAt),
          registrationDeadline:
            dates.registrationDeadline && shiftDate(dates.registrationDeadline),
          status: 'DRAFT',
          requestedBy: scoped.companyMembershipId!,
        });
        if (budgetId) await this.adjustBudget(manager, row, 0n, 0n);
        const saved = await manager.save(row);
        await this.event(manager, scoped, saved, 'CREATED');
        rows.push(saved);
      }
      return rows;
    });
  }

  private async adjustBudget(
    manager: EntityManager,
    session: TrainingSession,
    committedChange: bigint,
    spentChange: bigint,
    checkDates = true,
  ) {
    if (!session.budgetId) {
      if (committedChange || spentChange)
        throw new BadRequestException(
          'This cost needs an approved training budget.',
        );
      return;
    }
    const budget = await manager.findOne(TrainingBudget, {
      where: { companyId: session.companyId, id: session.budgetId },
      lock: { mode: 'pessimistic_write' },
    });
    const date = payrollBusinessDate(session.startsAt);
    if (
      !budget ||
      (checkDates && (date < budget.startsOn || date > budget.endsOn))
    )
      throw new ConflictException(
        'The training budget does not cover this date.',
      );
    const committed = PayrollMoney.toCents(budget.committed) + committedChange;
    const spent = PayrollMoney.toCents(budget.spent) + spentChange;
    if (
      committed < 0n ||
      spent < 0n ||
      committed + spent > PayrollMoney.toCents(budget.limit)
    )
      throw new ConflictException(
        'This cost exceeds the available training budget.',
      );
    budget.committed = PayrollMoney.fromCents(committed);
    budget.spent = PayrollMoney.fromCents(spent);
    await manager.save(budget);
  }

  private async checkVenue(manager: EntityManager, row: TrainingSession) {
    const conflict = await manager
      .getRepository(TrainingSession)
      .createQueryBuilder('session')
      .where('session.companyId = :companyId AND session.id != :id', {
        companyId: row.companyId,
        id: row.id,
      })
      .andWhere('session.status IN (:...statuses)', { statuses: liveSessions })
      .andWhere('session.startsAt < :endsAt AND session.endsAt > :startsAt', {
        startsAt: row.startsAt,
        endsAt: row.endsAt,
      })
      .andWhere(
        '(LOWER(session.trainer) = LOWER(:trainer) OR (session.delivery != :online AND :delivery != :online AND LOWER(session.venue) = LOWER(:venue)))',
        {
          trainer: row.trainer,
          venue: row.venue,
          delivery: row.delivery,
          online: 'ONLINE',
        },
      )
      .getExists();
    if (conflict)
      throw new ConflictException(
        'The trainer or venue is already reserved for this time.',
      );
  }

  async decideSession(
    actor: AuthenticatedUser,
    id: number,
    dto: TrainingSessionDecisionDto,
  ) {
    const approval = dto.action === 'APPROVE' || dto.action === 'RETURN';
    const scoped = this.authorize(
      actor,
      approval ? 'training:approve' : 'training:manage',
      true,
    );
    const companyId = scoped.companyId!;
    return this.db.transaction(async (manager) => {
      await this.lock(manager, companyId);
      const row = await this.session(manager, companyId, id);
      if (row.version !== dto.version)
        throw new ConflictException(
          'This session was updated. Reload and retry.',
        );
      const cost = PayrollMoney.toCents(row.estimatedCost);
      const details: Record<string, unknown> = {
        previousStatus: row.status,
        reason: dto.reason?.trim(),
      };
      const affected = ['CANCEL', 'RESCHEDULE'].includes(dto.action)
        ? await manager.find(TrainingParticipant, {
            where: { companyId, sessionId: id, status: In(awaitingAttendance) },
            select: { id: true },
          })
        : [];
      if (approval && row.requestedBy === scoped.companyMembershipId)
        throw new ForbiddenException(
          'The scheduler cannot approve or return their own request.',
        );
      switch (dto.action) {
        case 'SUBMIT':
          if (row.status !== 'DRAFT')
            throw new ConflictException('Only a draft can be submitted.');
          row.status = 'PENDING_APPROVAL';
          break;
        case 'APPROVE':
          if (row.status !== 'PENDING_APPROVAL')
            throw new ConflictException(
              'The session is awaiting a different action.',
            );
          await this.checkVenue(manager, row);
          await this.adjustBudget(manager, row, cost, 0n);
          row.approvedBy = scoped.companyMembershipId!;
          row.status = 'SCHEDULED';
          break;
        case 'RETURN':
          if (row.status !== 'PENDING_APPROVAL')
            throw new ConflictException(
              'Only a submitted session can be returned.',
            );
          details.reason = this.required(dto.reason, 'Return reason');
          row.status = 'DRAFT';
          break;
        case 'CANCEL':
          if (
            ['CANCELLED', 'COMPLETED'].includes(row.status) ||
            (await manager.existsBy(TrainingParticipant, {
              companyId,
              sessionId: id,
              status: In(finishedAttendance),
            }))
          ) {
            throw new ConflictException(
              'The session has already been closed or has verified outcomes.',
            );
          }
          details.reason = this.required(dto.reason, 'Cancellation reason');
          if (row.status === 'SCHEDULED')
            await this.adjustBudget(manager, row, -cost, 0n, false);
          await manager.update(
            TrainingParticipant,
            { companyId, sessionId: id, status: In(awaitingAttendance) },
            { status: 'CANCELLED' },
          );
          row.status = 'CANCELLED';
          break;
        case 'RESCHEDULE': {
          if (row.status !== 'SCHEDULED' && row.status !== 'DRAFT')
            throw new ConflictException(
              'Only a draft or scheduled session may be moved.',
            );
          if (
            await manager.existsBy(TrainingParticipant, {
              companyId,
              sessionId: id,
              status: In(finishedAttendance),
            })
          )
            throw new ConflictException(
              'Attendance has already been recorded.',
            );
          details.reason = this.required(dto.reason, 'Rescheduling reason');
          details.originalDates = {
            startsAt: row.startsAt,
            endsAt: row.endsAt,
          };
          const dates = this.dates(
            dto.startsAt,
            dto.endsAt,
            dto.registrationDeadline,
          );
          const program = await this.program(manager, row);
          if (program.effectiveFrom > payrollBusinessDate(dates.startsAt))
            throw new BadRequestException(
              'The program revision is not effective on that date.',
            );
          const proposed = { ...row, ...dates };
          await this.checkVenue(manager, proposed);
          if (row.status === 'SCHEDULED') {
            const confirmed = await manager.findBy(TrainingParticipant, {
              companyId,
              sessionId: id,
              status: 'CONFIRMED',
            });
            const employees = await manager.findBy(Employee, {
              company_id: companyId,
              id: In(confirmed.map(({ employeeId }) => employeeId)),
            });
            for (const employee of employees)
              await this.participantEligibility(
                manager,
                proposed,
                program,
                employee,
              );
            await this.adjustBudget(manager, row, -cost, 0n, false);
            await manager.update(
              TrainingParticipant,
              { companyId, sessionId: id, status: 'CONFIRMED' },
              { status: 'REQUESTED' },
            );
          }
          Object.assign(row, dates, {
            status: 'DRAFT',
            approvedBy: null,
            requestedBy: scoped.companyMembershipId,
          });
          await this.adjustBudget(manager, row, 0n, 0n);
          break;
        }
        case 'FINISH': {
          if (row.status !== 'SCHEDULED' || row.endsAt > new Date())
            throw new ConflictException(
              'Only a scheduled session that has ended can be completed.',
            );
          if (
            await manager.existsBy(TrainingParticipant, {
              companyId,
              sessionId: id,
              status: In(['CONFIRMED', 'ATTENDED', 'PENDING_COMPLETION']),
            })
          ) {
            throw new ConflictException(
              'Record all attendance and required assessment outcomes before closing.',
            );
          }
          if (row.budgetId && dto.actualCost === undefined)
            throw new BadRequestException(
              'Record the actual cost, including zero where applicable.',
            );
          const actualCost = PayrollMoney.toCents(dto.actualCost ?? '0');
          await this.adjustBudget(manager, row, -cost, actualCost);
          await manager.update(
            TrainingParticipant,
            {
              companyId,
              sessionId: id,
              status: In(['REQUESTED', 'WAITLISTED']),
            },
            { status: 'CANCELLED' },
          );
          row.actualCost = PayrollMoney.fromCents(actualCost);
          row.status = 'COMPLETED';
          break;
        }
      }
      await manager.save(row);
      const event = await this.event(
        manager,
        scoped,
        row,
        dto.action,
        null,
        details,
      );
      if (affected.length)
        await this.notifyParticipants(
          manager,
          companyId,
          affected.map((person) => person.id),
          dto.action,
          trainingNotices[dto.action],
          event.id,
        );
      return row;
    });
  }

  async calendarPage(
    actor: AuthenticatedUser,
    management: boolean,
    filters: TrainingCalendarDto,
  ) {
    const page = filters.page ?? 1;
    const pageSize = filters.pageSize ?? 40;
    const rows = await this.calendar(
      actor,
      management,
      filters.from,
      filters.to,
      filters,
      false,
      { page, pageSize },
    );
    return {
      rows: rows.slice(0, pageSize),
      page,
      pageSize,
      hasNext: rows.length > pageSize,
    };
  }

  async calendar(
    actor: AuthenticatedUser,
    management: boolean,
    from: string,
    to: string,
    filters: Partial<TrainingCalendarDto> = {},
    exportOnly = false,
    pagination?: { page: number; pageSize: number },
  ) {
    const rosterPermissions = [
      'training:manage',
      'training:approve',
      'training:verify',
      'training:certify',
      'training:read-feedback',
      'training:export',
    ];
    const feedbackExport = exportOnly && filters.report === 'effectiveness';
    if (
      feedbackExport &&
      !hasPermission(actor.permissions, 'training:read-feedback')
    )
      throw new ForbiddenException(
        'Training feedback access is required for the effectiveness report.',
      );
    const exportActor = feedbackExport
      ? narrowActorToPermissions(
          actor,
          ['training:export', 'training:read-feedback'],
          true,
        )
      : actor;
    const possible = !management
      ? ['training:own']
      : exportOnly
        ? ['training:export']
        : [...rosterPermissions, 'training:budget'].filter((permission) =>
            hasPermission(actor.permissions, permission),
          );
    if (!possible.length)
      throw new ForbiddenException('Training permission is required.');
    const scoped = this.authorize(actor, possible[0]);
    const companyId = scoped.companyId!;
    const start = normalizeDateInput(from, 'from');
    const end = normalizeDateInput(to, 'to');
    if (
      end < start ||
      Date.parse(end) - Date.parse(start) > 370 * dayMilliseconds
    )
      throw new BadRequestException('Choose a range of up to one year.');

    const scopes = new Map(
      await Promise.all(
        possible.map(
          async (permission) =>
            [
              permission,
              await this.access.getAccessibleEmployeeIds(
                feedbackExport
                  ? exportActor
                  : this.authorize(actor, permission),
              ),
            ] as const,
        ),
      ),
    );
    const roster = possible.filter(
      (permission) => permission !== 'training:budget',
    );
    const union = (permissions: string[]) =>
      permissions.some((permission) => scopes.get(permission) === null)
        ? null
        : [
            ...new Set(
              permissions.flatMap((permission) => scopes.get(permission) ?? []),
            ),
          ];
    const allowed = management ? union(roster) : [scoped.employeeId ?? 0];
    const metricScope = management ? union(possible) : allowed;
    const inScope = (ids: number[] | null | undefined, employeeId: number) =>
      ids === null || Boolean(ids?.includes(employeeId));
    const filterByParticipant = Boolean(
      filters.employeeId ||
      filters.branchId ||
      filters.departmentId ||
      filters.assigned ||
      filters.participantId,
    );
    if (filterByParticipant && !roster.length)
      throw new ForbiddenException(
        'Training roster access is required to filter by participant.',
      );
    if (filters.employeeId && !inScope(allowed, filters.employeeId))
      throw new NotFoundException('Training participant not found.');

    const sessionsQuery = this.db
      .getRepository(TrainingSession)
      .createQueryBuilder('session')
      .innerJoin(
        TrainingProgram,
        'program',
        'program.companyId = session.companyId AND program.id = session.programId',
      )
      .where('session.companyId = :companyId', { companyId })
      .andWhere(
        "session.startsAt < (:end::date + 1)::timestamp AT TIME ZONE 'Africa/Dar_es_Salaam' AND session.endsAt > :start::date::timestamp AT TIME ZONE 'Africa/Dar_es_Salaam'",
        { start, end },
      );
    if (!management)
      sessionsQuery.andWhere('session.status IN (:...statuses)', {
        statuses: liveSessions,
      });
    const columns = {
      'program.providerId': filters.providerId,
      'program.category': filters.category,
      'program.mandatory':
        filters.mandatory === undefined
          ? undefined
          : filters.mandatory === 'true',
      'session.trainer': filters.trainer,
      'session.venue': filters.venue,
      'session.delivery': filters.delivery,
      'session.status': filters.status,
    };
    for (const [column, value] of Object.entries(columns)) {
      if (value !== undefined && value !== '') {
        const parameter = column.replace('.', '_');
        sessionsQuery.andWhere(`${column} = :${parameter}`, {
          [parameter]: value,
        });
      }
    }
    const participantFilters = [
      ['employee.id', 'employeeId', filters.employeeId],
      ['employee.primary_branch_id', 'branchId', filters.branchId],
      ['participant.department_id', 'departmentId', filters.departmentId],
      ['participant.id', 'participantId', filters.participantId],
    ] as const;
    const conditions = participantFilters
      .flatMap(([column, param, value]) =>
        value ? [`AND ${column} = :${param}`] : [],
      )
      .join(' ');
    const parameters = Object.fromEntries(
      participantFilters.flatMap(([, param, value]) =>
        value ? [[param, value]] : [],
      ),
    );
    if (filterByParticipant) {
      sessionsQuery.andWhere(
        `${filters.assigned === 'false' ? 'NOT ' : ''}EXISTS (
        SELECT 1 FROM training_participants participant
        JOIN employees employee ON employee.company_id = participant.company_id AND employee.id = participant.employee_id
        WHERE participant.company_id = session.company_id AND participant.session_id = session.id
        AND (:allParticipants OR employee.id IN (:...allowedIds)) ${conditions}
      )`,
        {
          ...parameters,
          allParticipants: allowed === null,
          allowedIds: allowed?.length ? allowed : [0],
        },
      );
    }
    sessionsQuery
      .orderBy('session.startsAt', 'ASC')
      .addOrderBy('session.id', 'ASC');
    if (pagination)
      sessionsQuery
        .offset((pagination.page - 1) * pagination.pageSize)
        .limit(pagination.pageSize + 1);
    const [sessions, programs] = await Promise.all([
      sessionsQuery.getMany(),
      this.db.getRepository(TrainingProgram).findBy({ companyId }),
    ]);
    const programById = new Map(
      programs.map((program) => [program.id, program]),
    );
    const participants =
      sessions.length && (metricScope === null || metricScope.length)
        ? await this.db
            .getRepository(TrainingParticipant)
            .createQueryBuilder('participant')
            .innerJoin(
              Employee,
              'employee',
              'employee.company_id = participant.company_id AND employee.id = participant.employee_id',
            )
            .where(
              'participant.company_id = :companyId AND participant.session_id = ANY(:sessionIds::int[])',
              { companyId, sessionIds: sessions.map(({ id }) => id) },
            )
            .andWhere(
              `(:allMetricParticipants OR employee.id IN (:...metricIds)) ${conditions}`,
              {
                ...parameters,
                allMetricParticipants: metricScope === null,
                metricIds: metricScope?.length ? metricScope : [0],
              },
            )
            .getMany()
        : [];
    const participantsBySession = new Map<number, TrainingParticipant[]>();
    for (const participant of participants) {
      const group = participantsBySession.get(participant.sessionId) ?? [];
      group.push(participant);
      participantsBySession.set(participant.sessionId, group);
    }
    const visibleIds = participants
      .filter(({ employeeId }) => inScope(allowed, employeeId))
      .map(({ id }) => id);
    const certificates = visibleIds.length
      ? await this.db
          .getRepository(TrainingCertificate)
          .createQueryBuilder('certificate')
          .where(
            'certificate.companyId = :companyId AND certificate.participantId = ANY(:visibleIds::int[])',
            { companyId, visibleIds },
          )
          .getMany()
      : [];
    const certificatesByParticipant = new Map<number, TrainingCertificate[]>();
    for (const certificate of certificates) {
      const group =
        certificatesByParticipant.get(certificate.participantId) ?? [];
      group.push(certificate);
      certificatesByParticipant.set(certificate.participantId, group);
    }

    return sessions.map((row) => {
      const records = participantsBySession.get(row.id) ?? [];
      const visible = records.filter(({ employeeId }) =>
        inScope(allowed, employeeId),
      );
      const {
        meetingUrl,
        estimatedCost,
        actualCost,
        materialReference,
        ...shared
      } = row;
      const attends = visible.some(({ status }) =>
        reservedSeats.some((value) => value === status),
      );
      return {
        ...shared,
        program: programById.get(row.programId),
        metrics: {
          participants: records.length,
          completed: records.filter((person) => person.status === 'COMPLETED')
            .length,
        },
        participants: visible.map((person) => {
          const feedback =
            feedbackExport ||
            (management &&
              !exportOnly &&
              inScope(scopes.get('training:read-feedback'), person.employeeId));
          const assessor =
            management &&
            !exportOnly &&
            inScope(scopes.get('training:verify'), person.employeeId);
          return {
            id: person.id,
            employeeId: person.employeeId,
            employeeName: person.employeeName,
            status: person.status,
            mandatory: person.mandatory,
            version: person.version,
            ...(!management || assessor
              ? {
                  assessmentScore: person.assessmentScore,
                  verifiedFrom: person.verifiedFrom,
                  verifiedTo: person.verifiedTo,
                }
              : {}),
            ...(exportOnly && filters.report === 'hours'
              ? {
                  verifiedMinutes:
                    person.verifiedFrom && person.verifiedTo
                      ? Math.max(
                          0,
                          (person.verifiedTo.getTime() -
                            person.verifiedFrom.getTime()) /
                            60_000,
                        )
                      : 0,
                }
              : {}),
            ...(!management || feedback
              ? {
                  learnerFeedback: person.learnerFeedback,
                  learnerSatisfaction: person.learnerSatisfaction,
                }
              : {}),
            ...(feedback
              ? {
                  managerFeedback: person.managerFeedback,
                  baselineScore: person.baselineScore,
                  followupScore: person.followupScore,
                }
              : {}),
            ...(management && (assessor || feedback)
              ? {
                  hasManagerFeedback: Boolean(person.managerFeedback),
                  hasLearnerFeedback: Boolean(person.learnerFeedback),
                }
              : {}),
            certificates: (certificatesByParticipant.get(person.id) ?? []).map(
              ({ id, issuedOn, expiresOn, revokedAt }) => ({
                id,
                issuedOn,
                expiresOn,
                revokedAt,
              }),
            ),
          };
        }),
        ...(!exportOnly &&
        (scopes.get('training:manage') === null || (!management && attends))
          ? { meetingUrl, materialReference }
          : {}),
        ...(!exportOnly && scopes.get('training:budget') === null
          ? { estimatedCost, actualCost }
          : {}),
      };
    });
  }

  async mandatoryCompliance(
    actor: AuthenticatedUser,
    filters: TrainingCalendarDto,
    permission: 'training:export' | 'training:manage' = 'training:export',
  ) {
    const scoped = this.authorize(actor, permission);
    const companyId = this.access.ensureActorCompanyId(scoped);
    const allowed = await this.access.getAccessibleEmployeeIds(scoped);
    const date = normalizeDateInput(filters.to, 'to');
    return this.db.query<
      Array<{
        employee: string;
        department: string | null;
        program: string;
        status: string;
      }>
    >(
      `
      WITH program_versions AS (
        SELECT DISTINCT ON (code) code, title, mandatory, target_position_id, category, provider_id
        FROM training_program_versions WHERE company_id = $1 AND effective_from <= $3::date
        ORDER BY code, effective_from DESC, revision DESC
      )
      SELECT concat_ws(' ', employee.first_name, employee.last_name) AS employee,
        department.name AS department, program.title AS program,
        CASE WHEN EXISTS (
          SELECT 1 FROM training_participants participant JOIN training_sessions session
            ON session.company_id = participant.company_id AND session.id = participant.session_id
          JOIN training_program_versions completed ON completed.company_id = session.company_id AND completed.id = session.program_id
          WHERE participant.company_id = $1 AND participant.employee_id = employee.id AND participant.status = 'COMPLETED'
            AND completed.code = program.code AND session.status = 'COMPLETED'
            AND (session.ends_at AT TIME ZONE 'Africa/Dar_es_Salaam')::date <= $3::date
            AND (completed.certificate_months IS NULL OR EXISTS (
              SELECT 1 FROM training_certificates credential WHERE credential.company_id = $1
                AND credential.participant_id = participant.id AND credential.issued_on <= $3::date
                AND (credential.expires_on IS NULL OR credential.expires_on >= $3::date)
                AND (credential.revoked_at IS NULL OR (credential.revoked_at AT TIME ZONE 'Africa/Dar_es_Salaam')::date > $3::date)
            ))
        ) THEN 'COMPLIANT' ELSE 'REQUIRED' END AS status
      FROM employees employee
      LEFT JOIN departments department ON department.company_id = $1 AND department.id = employee.primary_department_id
      LEFT JOIN LATERAL (
        SELECT assignment.position_id FROM employee_positions assignment
        WHERE assignment.company_id = $1 AND assignment.employee_id = employee.id AND assignment.assignment_type = 'PRIMARY'
          AND assignment.start_date <= $3::date AND (assignment.end_date IS NULL OR assignment.end_date >= $3::date)
          AND assignment.status IN ('ACTIVE','COMPLETED')
        ORDER BY assignment.start_date DESC, assignment.id DESC LIMIT 1
      ) position ON true
      JOIN program_versions program ON program.mandatory AND
          (program.target_position_id IS NULL OR program.target_position_id = COALESCE(position.position_id, employee.primary_position_id))
      WHERE employee.company_id = $1 AND ($2::int[] IS NULL OR employee.id = ANY($2))
        AND (employee.hire_date IS NULL OR employee.hire_date <= $3::date)
        AND (employee.exit_date IS NULL OR employee.exit_date >= $3::date)
        AND (employee.employment_status = 'active' OR employee.exit_date >= $3::date)
        AND ($4::int IS NULL OR employee.id = $4) AND ($5::int IS NULL OR employee.primary_branch_id = $5)
        AND ($6::int IS NULL OR employee.primary_department_id = $6)
        AND ($7::text IS NULL OR program.category = $7) AND ($8::int IS NULL OR program.provider_id = $8)
      ORDER BY employee.first_name, employee.last_name, employee.id, program.code
    `,
      [
        companyId,
        allowed,
        date,
        filters.employeeId ?? null,
        filters.branchId ?? null,
        filters.departmentId ?? null,
        filters.category || null,
        filters.providerId ?? null,
      ],
    );
  }

  async needs(
    actor: AuthenticatedUser,
    personal: boolean,
    filters?: Pick<
      TrainingCalendarDto,
      'employeeId' | 'branchId' | 'departmentId'
    >,
  ) {
    const scoped = this.authorize(
      actor,
      personal ? 'training:own' : 'training:manage',
    );
    const companyId = scoped.companyId!;
    let employeeIds = personal
      ? scoped.employeeId
        ? [scoped.employeeId]
        : []
      : await this.access.getAccessibleEmployeeIds(scoped);
    if (filters?.employeeId || filters?.branchId || filters?.departmentId) {
      employeeIds = (
        await this.db.query<Array<{ id: number }>>(
          `SELECT id FROM employees WHERE company_id = $1
        AND ($2::int[] IS NULL OR id = ANY($2)) AND ($3::int IS NULL OR id = $3)
        AND ($4::int IS NULL OR primary_branch_id = $4) AND ($5::int IS NULL OR primary_department_id = $5)`,
          [
            companyId,
            employeeIds,
            filters.employeeId ?? null,
            filters.branchId ?? null,
            filters.departmentId ?? null,
          ],
        )
      ).map((row) => row.id);
    }
    const date = payrollBusinessDate();
    const standard = await this.db.query<
      Array<{
        employeeId: number;
        employeeName: string;
        programId: number;
        program: string;
        status: string;
        dueOn: string | null;
      }>
    >(
      `
      WITH current_programs AS (
        SELECT DISTINCT ON (code) id, code, title, target_position_id, mandatory
        FROM training_program_versions WHERE company_id = $1 AND effective_from <= $3::date
        ORDER BY code,effective_from DESC,revision DESC
      ), eligible AS (
        SELECT id, CONCAT(first_name, ' ', last_name) AS name, primary_position_id FROM employees
        WHERE company_id = $1 AND ($2::int[] IS NULL OR id = ANY($2::int[])) AND employment_status = 'active'
          AND (exit_date IS NULL OR exit_date >= $3::date)
      ), needs AS (
        SELECT employee.id AS employee_id, employee.name AS employee_name, program.id AS program_id,
          program.title, 'RECOMMENDED' AS status, NULL::date AS due_on
        FROM eligible employee JOIN current_programs program ON program.mandatory
          AND (program.target_position_id IS NULL OR program.target_position_id = employee.primary_position_id)
        WHERE NOT EXISTS (SELECT 1 FROM training_participants attendee
          JOIN training_sessions session ON session.company_id = attendee.company_id AND session.id = attendee.session_id
          JOIN training_program_versions trained ON trained.company_id = session.company_id AND trained.id = session.program_id
          WHERE attendee.company_id = $1 AND attendee.employee_id = employee.id AND trained.code = program.code
            AND ((attendee.status = 'COMPLETED' AND NOT EXISTS (
              SELECT 1 FROM training_certificates cert WHERE cert.company_id = attendee.company_id AND cert.participant_id = attendee.id
                AND (cert.revoked_at IS NOT NULL OR cert.expires_on < $3::date)
                AND NOT EXISTS (SELECT 1 FROM training_certificates active WHERE active.company_id = cert.company_id
                  AND active.participant_id = cert.participant_id AND active.revoked_at IS NULL AND (active.expires_on IS NULL OR active.expires_on >= $3::date))
            )) OR (attendee.status IN ('REQUESTED','WAITLISTED','CONFIRMED') AND session.status = 'SCHEDULED' AND session.ends_at > now())))
        UNION ALL
        SELECT employee.id, employee.name, program.id, program.title,
          CASE WHEN cert.expires_on < $3::date THEN 'EXPIRED' ELSE 'RENEWAL_DUE' END, cert.expires_on
        FROM eligible employee JOIN training_certificates cert ON cert.company_id = $1 AND cert.employee_id = employee.id
        JOIN training_participants attendee ON attendee.company_id = cert.company_id AND attendee.id = cert.participant_id
        JOIN training_sessions session ON session.company_id = attendee.company_id AND session.id = attendee.session_id
        JOIN training_program_versions program ON program.company_id = session.company_id AND program.id = session.program_id
        WHERE cert.revoked_at IS NULL AND cert.expires_on <= $3::date + 30
          AND NOT EXISTS (SELECT 1 FROM training_certificates renewal
            JOIN training_participants newer ON newer.company_id = renewal.company_id AND newer.id = renewal.participant_id
            JOIN training_sessions booked ON booked.company_id = newer.company_id AND booked.id = newer.session_id
            JOIN training_program_versions followup ON followup.company_id = booked.company_id AND followup.id = booked.program_id
            WHERE renewal.company_id = cert.company_id AND renewal.employee_id = cert.employee_id AND followup.code = program.code
              AND renewal.id > cert.id AND renewal.revoked_at IS NULL AND (renewal.expires_on IS NULL OR renewal.expires_on > cert.expires_on))
        UNION
        SELECT employee.id, employee.name, program.id, program.title, 'RECOMMENDED', (proposal.details->>'dueOn')::date
        FROM eligible employee JOIN phase4_evaluations evaluation ON evaluation.company_id = $1 AND evaluation.employee_id = employee.id
        JOIN phase4_evaluation_events proposal ON proposal.company_id = evaluation.company_id AND proposal.evaluation_id = evaluation.id AND proposal.action = 'PROPOSE_PLAN'
        JOIN training_program_versions program ON program.company_id = evaluation.company_id AND program.id::text = proposal.details->>'trainingProgramId'
        WHERE EXISTS (SELECT 1 FROM phase4_evaluation_events approval WHERE approval.company_id = evaluation.company_id
          AND approval.evaluation_id = evaluation.id AND approval.action = 'APPROVE_PLAN' AND approval.details->>'relatedId' = proposal.id::text)
        AND NOT EXISTS (SELECT 1 FROM phase4_evaluation_events closure WHERE closure.company_id = evaluation.company_id
          AND closure.evaluation_id = evaluation.id AND closure.action = 'CLOSE_PLAN' AND closure.details->>'relatedId' = proposal.id::text)
      )
      SELECT employee_id AS "employeeId", employee_name AS "employeeName", program_id AS "programId", title AS program, status,
          due_on::text AS "dueOn" FROM needs ORDER BY due_on NULLS LAST, employee_name, program_id ${filters ? '' : 'LIMIT 500'}
    `,
      [companyId, employeeIds, date],
    );
    const results = await trainingKpiResults(
      this.db.manager,
      companyId,
      employeeIds,
      date,
    );
    const gaps = await this.db.query<Array<Record<string, unknown>>>(
      trainingGapQuery,
      [
        companyId,
        employeeIds,
        date,
        personal,
        null,
        null,
        JSON.stringify(results),
      ],
    );
    return [...standard, ...gaps];
  }

  async decideGap(actor: AuthenticatedUser, dto: TrainingGapDecisionDto) {
    const scoped = this.authorize(actor, 'training:manage');
    const companyId = this.access.ensureActorCompanyId(scoped);
    if (scoped.employeeId === dto.employeeId)
      throw new ForbiddenException(
        'A separate reviewer must decide this recommendation.',
      );
    return this.db.transaction(async (manager) => {
      await this.lock(manager, companyId);
      const employee = await manager.findOneBy(Employee, {
        company_id: companyId,
        id: dto.employeeId,
      });
      if (!employee) throw new NotFoundException('Employee not found.');
      await this.access.assertCanAccessEmployee(scoped, employee);
      const date = payrollBusinessDate();
      const results = await trainingKpiResults(
        manager,
        companyId,
        [dto.employeeId],
        date,
      );
      const [gap] = await manager.query<
        Array<Record<string, unknown> & { status: string }>
      >(trainingGapQuery, [
        companyId,
        [dto.employeeId],
        date,
        false,
        dto.programId,
        dto.sourceKey,
        JSON.stringify(results),
      ]);
      if (!gap || gap.status !== 'GAP_REVIEW')
        throw new ConflictException(
          'This recommendation has changed or already been reviewed.',
        );
      await manager.query(
        `
        INSERT INTO training_gap_reviews (company_id, employee_id, program_id, source_key, decision, reason, reviewer_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
      `,
        [
          companyId,
          dto.employeeId,
          dto.programId,
          dto.sourceKey,
          dto.decision,
          this.required(dto.reason, 'Review reason'),
          this.access.ensureActorMembershipId(scoped),
        ],
      );
      return { ...gap, status: dto.decision };
    });
  }

  async employeeHistory(actor: AuthenticatedUser, employeeId?: number) {
    const personal = employeeId === undefined;
    const scoped = this.authorize(
      actor,
      personal ? 'training:own' : 'training:manage',
    );
    const companyId = scoped.companyId!;
    const id = employeeId ?? scoped.employeeId;
    if (!id) throw new ForbiddenException('An employee profile is required.');
    const employee = await this.db
      .getRepository(Employee)
      .findOneBy({ company_id: companyId, id });
    if (!employee) throw new NotFoundException('Employee not found.');
    if (!personal) await this.access.assertCanAccessEmployee(scoped, employee);
    return this.db.query<
      Array<{
        id: number;
        title: string;
        status: string;
        trainingDate: string;
        certificateId: number | null;
        expiresOn: string | null;
      }>
    >(
      `
      SELECT participant.id, program.title, participant.status, (session.starts_at AT TIME ZONE 'Africa/Dar_es_Salaam')::date::text AS "trainingDate",
        credential.id AS "certificateId", credential.expires_on::text AS "expiresOn"
      FROM training_participants participant
      JOIN training_sessions session ON session.company_id = participant.company_id AND session.id = participant.session_id
      JOIN training_program_versions program ON program.company_id = session.company_id AND program.id = session.program_id
      LEFT JOIN training_certificates credential ON credential.company_id = participant.company_id AND credential.participant_id = participant.id AND credential.revoked_at IS NULL
      WHERE participant.company_id = $1 AND participant.employee_id = $2
      ORDER BY session.starts_at DESC,participant.id DESC LIMIT 100
    `,
      [companyId, id],
    );
  }

  private async participantEligibility(
    manager: EntityManager,
    row: TrainingSession,
    program: TrainingProgram,
    person: Employee,
  ) {
    const date = payrollBusinessDate(row.startsAt);
    const endDate = payrollBusinessDate(new Date(row.endsAt.getTime() - 1));
    if (
      person.employment_status !== EmploymentStatusEnum.ACTIVE ||
      (person.hire_date && date < person.hire_date) ||
      (person.exit_date && person.exit_date < endDate)
    ) {
      throw new ConflictException(
        'The employee must be in active employment on the session date.',
      );
    }
    if (
      program.targetPositionId &&
      person.primary_position_id !== program.targetPositionId
    )
      throw new ConflictException(
        'The employee is outside the program position.',
      );
    if (program.qualificationRequired) {
      const qualifying = await manager
        .getRepository(EmployeeProfessionalQualification)
        .createQueryBuilder('qualification')
        .where(
          'qualification.employee_id = :employeeId AND LOWER(qualification.programme_name) = LOWER(:qualification)',
          {
            employeeId: person.id,
            qualification: program.qualificationRequired,
          },
        )
        .andWhere(
          'qualification.issue_date <= :date AND (qualification.expiry_date IS NULL OR qualification.expiry_date >= :date)',
          { date },
        )
        .getExists();
      if (!qualifying)
        throw new ConflictException(
          'The required qualification is missing or expired.',
        );
    }
    const [overlap] = await manager.query<Array<{ conflict: boolean }>>(
      `
      SELECT EXISTS(SELECT 1 FROM training_participants participant
        JOIN training_sessions session ON session.id = participant.session_id AND session.company_id = participant.company_id
        WHERE participant.company_id = $1 AND participant.employee_id = $2 AND session.id <> $3
          AND participant.status = ANY($6) AND session.status IN ('SCHEDULED','COMPLETED')
          AND session.starts_at < $5 AND session.ends_at > $4)
      OR EXISTS(SELECT 1 FROM attendance_business_trips WHERE company_id = $1 AND employee_id = $2
        AND LOWER(status) = 'approved' AND start_date <= $8 AND end_date >= $7
        AND (field_start_at IS NULL OR field_end_at IS NULL OR (field_start_at < $5 AND field_end_at > $4))) AS conflict
    `,
      [
        row.companyId,
        person.id,
        row.id,
        row.startsAt,
        row.endsAt,
        reservedSeats,
        date,
        endDate,
      ],
    );
    if (overlap.conflict)
      throw new ConflictException(
        'The employee has overlapping training or official duty.',
      );
    const schedule = await this.schedules.resolveForDate(
      row.companyId,
      person.id,
      date,
      'Africa/Dar_es_Salaam',
    );
    if (
      schedule.isHoliday ||
      schedule.isOffDay ||
      !schedule.scheduleStartAt ||
      !schedule.scheduleEndAt ||
      row.startsAt < schedule.scheduleStartAt ||
      row.endsAt > schedule.scheduleEndAt
    ) {
      throw new ConflictException(
        'The training falls outside the published working shift or on a holiday.',
      );
    }
    const approvedLeaves = await manager.findBy(LeaveRequest, {
      company_id: row.companyId,
      employee_id: person.id,
      status: LeaveStatusEnum.APPROVED,
      start_date: LessThanOrEqual(date),
      end_date: MoreThanOrEqual(date),
    });
    if (
      approvedLeaves.some((leave) => {
        const [from, to] = attendanceLeaveInterval(
          leave,
          schedule.scheduleStartAt!.getTime(),
          schedule.scheduleEndAt!.getTime(),
          date,
          schedule.timezone,
        );
        return (
          from < to &&
          from < row.endsAt.getTime() &&
          to > row.startsAt.getTime()
        );
      })
    )
      throw new ConflictException('The session overlaps approved leave.');
    return schedule;
  }

  async enroll(
    actor: AuthenticatedUser,
    id: number,
    dto?: TrainingAssignmentDto,
  ) {
    const scoped = this.authorize(
      actor,
      dto ? 'training:manage' : 'training:own',
    );
    const companyId = scoped.companyId!;
    if (!dto && !scoped.employeeId)
      throw new ForbiddenException('An employee profile is required.');
    const employeeIds = dto?.employeeIds ?? [scoped.employeeId!];
    return this.db.transaction(async (manager) => {
      await this.lock(manager, companyId);
      const row = await this.session(manager, companyId, id);
      if (
        row.status !== 'SCHEDULED' ||
        row.endsAt <= new Date() ||
        (!dto && (row.registrationDeadline ?? row.startsAt) <= new Date())
      ) {
        throw new ConflictException('Registration for this session is closed.');
      }
      const program = await this.program(manager, row);
      const people = await manager.findBy(Employee, {
        company_id: companyId,
        id: In(employeeIds),
      });
      if (people.length !== employeeIds.length)
        throw new NotFoundException(
          'An employee was not found in this company.',
        );
      let seats = await manager.countBy(TrainingParticipant, {
        companyId,
        sessionId: id,
        status: In(reservedSeats),
      });
      const result: TrainingParticipant[] = [];
      for (const person of people) {
        if (dto) await this.access.assertCanAccessEmployee(scoped, person);
        const old = await manager.findOneBy(TrainingParticipant, {
          companyId,
          sessionId: id,
          employeeId: person.id,
        });
        if (old && old.status !== 'WITHDRAWN') {
          result.push(old);
          continue;
        }
        await this.participantEligibility(manager, row, program, person);
        const full = seats >= row.capacity;
        const status = full ? 'WAITLISTED' : dto ? 'CONFIRMED' : 'REQUESTED';
        if (status === 'CONFIRMED') seats++;
        const saved = await manager.save(TrainingParticipant, {
          ...old,
          companyId,
          sessionId: id,
          employeeId: person.id,
          employeeName: `${person.first_name} ${person.last_name}`.trim(),
          departmentId: person.primary_department_id,
          mandatory: program.mandatory,
          requestedBy: scoped.companyMembershipId!,
          status,
        });
        await this.event(manager, scoped, row, status, saved.id);
        await this.actionQueue?.sync(manager, companyId, saved.id);
        result.push(saved);
      }
      return result;
    });
  }

  private async attendanceWindow(manager: EntityManager, row: TrainingSession) {
    await lockPayrollLifecycle(manager, row.companyId);
    await manager.query('SELECT pg_advisory_xact_lock(41951, $1)', [
      row.companyId,
    ]);
    const date = payrollBusinessDate(row.startsAt);
    const endDate = payrollBusinessDate(new Date(row.endsAt.getTime() - 1));
    const locked = await manager.query<unknown[]>(
      `SELECT id FROM attendance_periods WHERE company_id = $1 AND
      status = 'LOCKED' AND start_date <= $3 AND end_date >= $2 LIMIT 1`,
      [row.companyId, date, endDate],
    );
    if (locked.length)
      throw new ConflictException(
        'Attendance is locked for this date. Reopen the period before correcting evidence.',
      );
    return { date, endDate };
  }

  private async projectDuty(
    manager: EntityManager,
    actor: AuthenticatedUser,
    row: TrainingSession,
    person: TrainingParticipant,
    from: Date | null,
    to: Date | null,
    full: boolean,
  ) {
    const { date, endDate } = await this.attendanceWindow(manager, row);
    if (person.officialDutyId) {
      await manager.update(
        OfficialDutyAssignment,
        { id: person.officialDutyId, companyId: row.companyId },
        { status: 'cancelled' },
      );
    }
    if (from && to) {
      const duty = await manager.save(OfficialDutyAssignment, {
        companyId: row.companyId,
        employeeId: person.employeeId,
        activityType: OfficialDutyType.TRAINING,
        location: row.venue,
        organizer: row.trainer,
        fieldStartAt: from,
        fieldEndAt: to,
        startDate: payrollBusinessDate(from),
        endDate: payrollBusinessDate(new Date(to.getTime() - 1)),
        status: 'approved',
        approvedByCompanyUserId: actor.companyMembershipId,
        reason: 'Verified training attendance',
        metadata: {
          training_participant_id: person.id,
          training_partial: !full,
        },
      });
      person.officialDutyId = duty.id;
    } else {
      person.officialDutyId = null;
    }
    await manager.save(AttendanceRecalculationJob, {
      companyId: row.companyId,
      employeeId: person.employeeId,
      dateFrom: date,
      dateTo: endDate,
      attempts: 0,
      status: AttendanceProcessingJobStatusEnum.PENDING,
      requestedByCompanyUserId: actor.companyMembershipId,
      reason: 'Verified training attendance updated',
      metadata: { source: 'training', participantId: person.id },
    });
  }

  async decideParticipant(
    actor: AuthenticatedUser,
    id: number,
    dto: TrainingParticipantDecisionDto,
  ) {
    const canSelfServe =
      dto.action === 'WITHDRAW' || dto.action === 'LEARNER_FEEDBACK';
    const permission = canSelfServe
      ? 'training:own'
      : dto.action === 'CONFIRM' || dto.action === 'APPROVE_COMPLETION'
        ? 'training:approve'
        : 'training:verify';
    const scoped = this.authorize(actor, permission);
    const companyId = scoped.companyId!;
    return this.db.transaction(async (manager) => {
      await this.lock(manager, companyId);
      const person = await manager.findOneBy(TrainingParticipant, {
        companyId,
        id,
      });
      if (!person || (canSelfServe && person.employeeId !== scoped.employeeId))
        throw new NotFoundException('Training participant not found.');
      if (person.version !== dto.version)
        throw new ConflictException(
          'This participant was updated. Reload and retry.',
        );
      const row = await this.session(manager, companyId, person.sessionId);
      const program = await this.program(manager, row);
      const employee = await manager.findOneByOrFail(Employee, {
        company_id: companyId,
        id: person.employeeId,
      });
      if (!canSelfServe) {
        await this.access.assertCanAccessEmployee(scoped, employee);
        if (employee.id === scoped.employeeId)
          throw new ForbiddenException(
            'Employees may not approve or verify their own training.',
          );
      }
      const details: Record<string, unknown> = {
        previousStatus: person.status,
        reason: dto.reason?.trim(),
      };
      switch (dto.action) {
        case 'CONFIRM': {
          if (
            row.status !== 'SCHEDULED' ||
            row.endsAt <= new Date() ||
            !['REQUESTED', 'WAITLISTED'].includes(person.status)
          )
            throw new ConflictException(
              'The request is no longer eligible for approval.',
            );
          if (person.requestedBy === scoped.companyMembershipId)
            throw new ForbiddenException(
              'The requester cannot approve their own submission.',
            );
          await this.participantEligibility(manager, row, program, employee);
          const seats = await manager.countBy(TrainingParticipant, {
            companyId,
            sessionId: row.id,
            status: In(reservedSeats),
          });
          person.status = seats >= row.capacity ? 'WAITLISTED' : 'CONFIRMED';
          break;
        }
        case 'WITHDRAW':
          if (
            person.mandatory ||
            row.startsAt <= new Date() ||
            !['REQUESTED', 'WAITLISTED', 'CONFIRMED'].includes(person.status)
          )
            throw new ConflictException('This participant cannot withdraw.');
          person.status = 'WITHDRAWN';
          break;
        case 'CORRECT':
          if (
            row.status !== 'SCHEDULED' ||
            !finishedAttendance.some((value) => value === person.status)
          )
            throw new ConflictException(
              'Only verified outcomes for an open session can be corrected.',
            );
          if (
            await manager.existsBy(TrainingCertificate, {
              companyId,
              participantId: id,
              revokedAt: IsNull(),
            })
          )
            throw new ConflictException(
              'Revoke the linked certificate before correcting attendance.',
            );
          details.reason = this.required(dto.reason, 'Correction reason');
          details.original = {
            verifiedFrom: person.verifiedFrom,
            verifiedTo: person.verifiedTo,
            assessmentScore: person.assessmentScore,
          };
          if (person.officialDutyId)
            await this.projectDuty(
              manager,
              scoped,
              row,
              person,
              null,
              null,
              false,
            );
          Object.assign(person, {
            status: 'CONFIRMED',
            verifiedFrom: null,
            verifiedTo: null,
            assessmentScore: null,
            completionAt: null,
          });
          break;
        case 'ATTENDANCE': {
          if (
            row.status !== 'SCHEDULED' ||
            person.status !== 'CONFIRMED' ||
            row.endsAt > new Date()
          )
            throw new ConflictException(
              'Record attendance after a confirmed session has ended.',
            );
          if (!dto.verifiedFrom && !dto.verifiedTo) {
            person.status = 'ABSENT';
            break;
          }
          const from = this.instant(dto.verifiedFrom);
          const to = this.instant(dto.verifiedTo);
          if (from < row.startsAt || to > row.endsAt || to <= from)
            throw new BadRequestException(
              'Verified attendance must fall inside the session.',
            );
          const schedule = await this.participantEligibility(
            manager,
            row,
            program,
            employee,
          );
          const attendance =
            (100 * (to.getTime() - from.getTime())) /
            (row.endsAt.getTime() - row.startsAt.getTime());
          const full =
            from <= schedule.scheduleStartAt! && to >= schedule.scheduleEndAt!;
          await this.projectDuty(manager, scoped, row, person, from, to, full);
          person.verifiedFrom = from;
          person.verifiedTo = to;
          person.status =
            attendance < program.minimumAttendance
              ? 'PARTIAL'
              : program.passMark === null
                ? program.requiresCompletionApproval
                  ? 'PENDING_COMPLETION'
                  : 'COMPLETED'
                : 'ATTENDED';
          if (person.status === 'COMPLETED') person.completionAt = new Date();
          details.attendancePercent = attendance;
          break;
        }
        case 'ASSESS':
          if (
            row.status !== 'SCHEDULED' ||
            person.status !== 'ATTENDED' ||
            program.passMark === null ||
            dto.score === undefined
          )
            throw new ConflictException(
              'A verified session and assessment score are required.',
            );
          person.assessmentScore = dto.score.toFixed(2);
          person.status =
            dto.score >= program.passMark
              ? program.requiresCompletionApproval
                ? 'PENDING_COMPLETION'
                : 'COMPLETED'
              : 'FAILED';
          person.completionAt =
            person.status === 'COMPLETED' ? new Date() : null;
          details.score = dto.score;
          break;
        case 'APPROVE_COMPLETION': {
          if (
            row.status !== 'SCHEDULED' ||
            person.status !== 'PENDING_COMPLETION'
          )
            throw new ConflictException(
              'The participant is not awaiting completion approval.',
            );
          const outcome = await manager.findOne(TrainingEvent, {
            where: {
              companyId,
              sessionId: row.id,
              participantId: id,
              action: In(['ATTENDANCE', 'ASSESS']),
            },
            order: { id: 'DESC' },
          });
          if (!outcome || outcome.actorId === scoped.companyMembershipId)
            throw new ForbiddenException(
              'A different authorized approver must confirm the training outcome.',
            );
          person.status = 'COMPLETED';
          person.completionAt = new Date();
          break;
        }
        case 'LEARNER_FEEDBACK':
        case 'MANAGER_FEEDBACK': {
          if (!['COMPLETED', 'PARTIAL', 'FAILED'].includes(person.status))
            throw new ConflictException(
              'Feedback opens after the training outcome is recorded.',
            );
          const feedback =
            dto.action === 'LEARNER_FEEDBACK'
              ? 'learnerFeedback'
              : 'managerFeedback';
          if (person[feedback])
            throw new ConflictException('Feedback has already been recorded.');
          person[feedback] = this.required(dto.reason, 'Feedback');
          if (dto.action === 'MANAGER_FEEDBACK') {
            if ((dto.baselineScore == null) !== (dto.followupScore == null))
              throw new BadRequestException(
                'Enter both effectiveness scores together.',
              );
            person.baselineScore = dto.baselineScore?.toFixed(2) ?? null;
            person.followupScore = dto.followupScore?.toFixed(2) ?? null;
          } else {
            person.learnerSatisfaction = dto.learnerSatisfaction ?? null;
          }
          break;
        }
      }
      await manager.save(person);
      const notificationAction =
        dto.action === 'CONFIRM'
          ? person.status
          : ['ATTENDANCE', 'ASSESS', 'APPROVE_COMPLETION'].includes(
                dto.action,
              ) && person.status === 'COMPLETED'
            ? 'COMPLETED'
            : dto.action;
      const event = await this.event(
        manager,
        scoped,
        row,
        dto.action,
        id,
        details,
      );
      await this.actionQueue?.sync(manager, companyId, person.id);
      if (
        notificationAction !== dto.action &&
        trainingNotices[notificationAction]
      ) {
        await this.notifyParticipants(
          manager,
          companyId,
          [person.id],
          notificationAction,
          trainingNotices[notificationAction],
          event.id,
        );
      }
      const {
        managerFeedback,
        learnerFeedback,
        assessmentScore,
        verifiedFrom,
        verifiedTo,
        baselineScore,
        followupScore,
        learnerSatisfaction,
        ...participant
      } = person;
      const privateScope =
        !canSelfServe &&
        hasPermission(actor.permissions, 'training:read-feedback')
          ? await this.access.getAccessibleEmployeeIds(
              this.authorize(actor, 'training:read-feedback'),
            )
          : [];
      const privateAccess =
        privateScope === null || privateScope.includes(person.employeeId);
      return {
        ...participant,
        ...(canSelfServe || privateAccess
          ? { learnerFeedback, learnerSatisfaction }
          : {}),
        ...(privateAccess
          ? { managerFeedback, baselineScore, followupScore }
          : {}),
        ...(canSelfServe || permission === 'training:verify'
          ? { assessmentScore, verifiedFrom, verifiedTo }
          : {}),
      };
    });
  }

  async credentials(actor: AuthenticatedUser, employeeId?: number) {
    const personal = employeeId === undefined;
    const scoped = this.authorize(
      actor,
      personal ? 'training:own' : 'training:certify',
    );
    const companyId = this.access.ensureActorCompanyId(scoped);
    const employee = await this.db.manager.findOneBy(Employee, {
      company_id: companyId,
      id: employeeId ?? scoped.employeeId ?? 0,
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    if (!personal) await this.access.assertCanAccessEmployee(scoped, employee);
    return this.db.query<Array<Record<string, unknown>>>(
      `
      SELECT qualification.id, qualification.programme_name AS title, qualification.issuing_organization AS issuer,
        qualification.issue_date::text AS "issuedOn", qualification.expiry_date::text AS "expiresOn",
        CASE WHEN review.qualification_revision IS DISTINCT FROM qualification.updated_at
          THEN 'UNVERIFIED' WHEN review.action = 'VERIFY' AND qualification.expiry_date < $3::date
          THEN 'EXPIRED' WHEN review.action = 'VERIFY' THEN 'VERIFIED'
          WHEN review.action = 'REJECT' THEN 'REJECTED' ELSE 'REVOKED' END AS status,
        review.credential_type AS "credentialType", review.reviewed_at AS "reviewedAt",
        review.renewal_lead_days AS "renewalLeadDays",
        CASE WHEN $4::boolean THEN review.evidence_reference END AS "evidenceReference",
        CASE WHEN $4::boolean THEN review.issuer_reference END AS "issuerReference",
        history.entries AS reviews
      FROM employee_professional_qualifications qualification
      LEFT JOIN LATERAL (
        SELECT * FROM training_credential_reviews
        WHERE company_id = $1 AND employee_id = $2 AND qualification_id = qualification.id
        ORDER BY id DESC LIMIT 1
      ) review ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', entry.id, 'action', entry.action,
          'reviewedAt', entry.reviewed_at, 'expiresOn', entry.qualification_snapshot->>'expiresOn',
          'evidenceReference', CASE WHEN $4::boolean THEN entry.evidence_reference END)
          ORDER BY entry.id DESC), '[]'::jsonb) AS entries
        FROM (SELECT id, action, reviewed_at, qualification_snapshot, evidence_reference FROM training_credential_reviews
          WHERE company_id = $1 AND employee_id = $2 AND qualification_id = qualification.id
          ORDER BY id DESC LIMIT 50) entry
      ) history ON true
      WHERE qualification.employee_id = $2
      ORDER BY qualification.issue_date DESC, qualification.id DESC
    `,
      [companyId, employee.id, payrollBusinessDate(), !personal],
    );
  }

  async reviewCredential(
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
    dto: TrainingCredentialReviewDto,
  ) {
    const scoped = this.authorize(actor, 'training:certify');
    const companyId = this.access.ensureActorCompanyId(scoped);
    const memberId = this.access.ensureActorMembershipId(scoped);
    if (scoped.employeeId === employeeId)
      throw new ForbiddenException(
        'An independent reviewer must verify this credential.',
      );
    let signedEvidence = dto.signedEvidence;
    if (dto.lookupIssuer) {
      if (!dto.providerCode || signedEvidence || dto.action === 'REJECT')
        throw new BadRequestException(
          'Select an issuer connection for verification or revocation.',
        );
      const employee = await this.db.manager.findOneBy(Employee, {
        id: employeeId,
        company_id: companyId,
      });
      if (!employee) throw new NotFoundException('Employee not found.');
      await this.access.assertCanAccessEmployee(scoped, employee);
      const [qualification] = await this.db.query<Array<{ issuer: string }>>(
        `SELECT issuing_organization AS issuer
        FROM employee_professional_qualifications WHERE employee_id = $1 AND id = $2`,
        [employeeId, id],
      );
      if (!qualification)
        throw new NotFoundException('Professional credential not found.');
      signedEvidence = await this.evidence.issuerEvidence(
        companyId,
        dto.providerCode,
        qualification.issuer,
        {
          employeeId,
          qualificationId: id,
          issuerReference: dto.issuerReference.trim(),
          credentialType: dto.credentialType,
        },
      );
    }
    return this.db.transaction(async (manager) => {
      const employee = await manager.findOneBy(Employee, {
        id: employeeId,
        company_id: companyId,
      });
      if (!employee) throw new NotFoundException('Employee not found.');
      await this.access.assertCanAccessEmployee(scoped, employee);
      const [credential] = await manager.query<
        Array<{
          expires_on: string | null;
          revision: string;
          issued_on: string;
          issuer: string;
        }>
      >(
        `SELECT expiry_date::text AS expires_on, updated_at::text AS revision,
            issue_date::text AS issued_on, issuing_organization AS issuer
          FROM employee_professional_qualifications WHERE employee_id = $1 AND id = $2 FOR UPDATE`,
        [employeeId, id],
      );
      if (!credential)
        throw new NotFoundException('Professional credential not found.');
      if (
        Boolean(dto.providerCode) !== Boolean(signedEvidence) ||
        (signedEvidence && dto.action === 'REJECT')
      )
        throw new BadRequestException(
          'Provide an issuer and signed evidence for verification or revocation.',
        );
      const issuer =
        dto.providerCode && signedEvidence
          ? await this.evidence.verify(manager, companyId, 'CREDENTIAL', {
              providerCode: dto.providerCode,
              evidence: signedEvidence,
            })
          : null;
      if (
        issuer &&
        (issuer.employeeId !== employeeId ||
          issuer.qualificationId !== id ||
          issuer.issuer !== credential.issuer ||
          issuer.issuedOn !== credential.issued_on ||
          issuer.expiresOn !== credential.expires_on ||
          issuer.credentialType !== dto.credentialType ||
          issuer.issuerReference !== dto.issuerReference.trim() ||
          issuer.status !== (dto.action === 'VERIFY' ? 'VALID' : 'REVOKED'))
      ) {
        throw new BadRequestException(
          'The signed issuer evidence does not match this employee, credential, or decision.',
        );
      }
      if (issuer) {
        const [replay] = await manager.query<
          Array<{ id: number; matches: boolean }>
        >(
          `SELECT id, employee_id = $4 AND qualification_id = $5 AND qualification_revision = $6::timestamptz AND action = $7 AS matches
            FROM training_credential_reviews WHERE company_id = $1 AND provider_code = $2 AND provider_reference = $3`,
          [
            companyId,
            dto.providerCode,
            issuer.reference,
            employeeId,
            id,
            credential.revision,
            dto.action,
          ],
        );
        if (replay?.matches) return { id: replay.id };
        if (replay)
          throw new ConflictException(
            'This issuer reference already applies to a different credential review.',
          );
        const [outdated] = await manager.query<unknown[]>(
          `SELECT 1 FROM training_credential_reviews
            WHERE company_id = $1 AND employee_id = $2 AND qualification_id = $3
              AND provider_code = $4 AND provider_issued_at >= $5::timestamptz LIMIT 1`,
          [companyId, employeeId, id, dto.providerCode, issuer.issuedAt],
        );
        if (outdated)
          throw new ConflictException(
            'A more recent issuer decision is already recorded.',
          );
      }
      const [previous] = await manager.query<
        Array<{ action: string; current: boolean }>
      >(
        `SELECT action, qualification_revision = $4::timestamptz AS current
          FROM training_credential_reviews WHERE company_id = $1 AND employee_id = $2 AND qualification_id = $3
          ORDER BY id DESC LIMIT 1`,
        [companyId, employeeId, id, credential.revision],
      );
      if (
        dto.action === 'REVOKE' &&
        !(previous?.action === 'VERIFY' && previous.current)
      )
        throw new ConflictException(
          'Choose a currently verified credential to revoke.',
        );
      if (
        dto.renewalLeadDays &&
        (!credential.expires_on || dto.action !== 'VERIFY')
      )
        throw new BadRequestException(
          'Renewal reminders require a verified credential with an expiry date.',
        );
      const [review] = await manager.query<Array<{ id: number }>>(
        `INSERT INTO training_credential_reviews
          (company_id, employee_id, qualification_id, qualification_revision, qualification_snapshot, action, credential_type,
           issuer_reference, evidence_reference, reason, renewal_lead_days, reviewed_by, provider_code, provider_reference, provider_issued_at)
          SELECT $1, $2, id, updated_at, jsonb_build_object('program', programme_name, 'issuer', issuing_organization,
            'issuedOn', issue_date, 'expiresOn', expiry_date), $4,$5,$6,$7,$8,$9,$10,$11,$12,$13
          FROM employee_professional_qualifications WHERE employee_id = $2 AND id = $3
          ON CONFLICT DO NOTHING
          RETURNING id`,
        [
          companyId,
          employeeId,
          id,
          dto.action,
          dto.credentialType,
          this.required(dto.issuerReference, 'Issuer reference'),
          issuer?.reference ??
            this.required(dto.evidenceReference, 'Evidence reference'),
          dto.action === 'VERIFY'
            ? dto.reason?.trim()
            : this.required(dto.reason, 'Reason'),
          dto.renewalLeadDays ?? null,
          memberId,
          issuer ? dto.providerCode : null,
          issuer?.reference ?? null,
          issuer?.issuedAt ?? null,
        ],
      );
      if (!review)
        throw new ConflictException(
          'The issuer reference has already been used.',
        );
      return review;
    });
  }

  async issueCertificate(
    actor: AuthenticatedUser,
    id: number,
    dto: TrainingCertificateDto,
  ) {
    const scoped = this.authorize(actor, 'training:certify');
    const companyId = scoped.companyId!;
    return this.db.transaction(async (manager) => {
      await this.lock(manager, companyId);
      const person = await manager.findOneBy(TrainingParticipant, {
        companyId,
        id,
      });
      if (!person || person.status !== 'COMPLETED')
        throw new ConflictException(
          'Only completed training can be certified.',
        );
      await this.access.assertCanAccessEmployee(
        scoped,
        await manager.findOneByOrFail(Employee, {
          company_id: companyId,
          id: person.employeeId,
        }),
      );
      if (scoped.employeeId === person.employeeId)
        throw new ForbiddenException(
          'Employees cannot certify their own training.',
        );
      if (
        await manager.existsBy(TrainingCertificate, {
          companyId,
          participantId: id,
          revokedAt: IsNull(),
        })
      )
        throw new ConflictException('A current certificate already exists.');
      const row = await this.session(manager, companyId, person.sessionId);
      const program = await this.program(manager, row);
      const previous = await manager.findOne(TrainingCertificate, {
        where: { companyId, participantId: id },
        order: { id: 'DESC' },
      });
      const issuedOn = payrollBusinessDate();
      const issueDate = new Date(`${issuedOn}T12:00:00Z`);
      const expiry = new Date(issueDate);
      if (program.certificateMonths) {
        expiry.setUTCDate(1);
        expiry.setUTCMonth(expiry.getUTCMonth() + program.certificateMonths);
        const endOfMonth = new Date(
          Date.UTC(expiry.getUTCFullYear(), expiry.getUTCMonth() + 1, 0),
        ).getUTCDate();
        expiry.setUTCDate(Math.min(issueDate.getUTCDate(), endOfMonth));
      }
      if (
        dto.qualificationId &&
        !(await manager.existsBy(EmployeeProfessionalQualification, {
          id: dto.qualificationId,
          employee_id: person.employeeId,
        }))
      ) {
        throw new NotFoundException(
          'Professional qualification not found for this employee.',
        );
      }
      const certificate = await manager.save(TrainingCertificate, {
        companyId,
        participantId: id,
        employeeId: person.employeeId,
        qualificationId: dto.qualificationId ?? null,
        replacesId: previous?.id ?? null,
        issuedOn,
        expiresOn: program.certificateMonths
          ? payrollBusinessDate(expiry)
          : null,
        issuedBy: scoped.companyMembershipId!,
      });
      await this.event(manager, scoped, row, 'CERTIFICATE_ISSUED', id, {
        certificateId: certificate.id,
      });
      return certificate;
    });
  }

  async certificate(
    actor: AuthenticatedUser,
    id: number,
    revoke?: TrainingCertificateDto,
  ) {
    const editor = hasPermission(actor.permissions, 'training:certify');
    const companyId = this.access.ensureActorCompanyId(actor);
    return this.db.transaction(async (manager) => {
      if (revoke) await this.lock(manager, companyId);
      const certificate = await manager.findOneBy(TrainingCertificate, {
        companyId,
        id,
      });
      if (!certificate) throw new NotFoundException('Certificate not found.');
      if (
        revoke ||
        actor.employeeId !== certificate.employeeId ||
        !hasPermission(actor.permissions, 'training:own')
      ) {
        if (!editor) throw new NotFoundException('Certificate not found.');
        await this.access.assertCanAccessEmployee(
          this.authorize(actor, 'training:certify'),
          await manager.findOneByOrFail(Employee, {
            company_id: companyId,
            id: certificate.employeeId,
          }),
        );
      }
      const person = await manager.findOneByOrFail(TrainingParticipant, {
        companyId,
        id: certificate.participantId,
      });
      const row = await this.session(manager, companyId, person.sessionId);
      if (revoke) {
        if (actor.employeeId === certificate.employeeId)
          throw new ForbiddenException(
            'Employees cannot revoke their own certificate.',
          );
        if (certificate.revokedAt)
          throw new ConflictException('The certificate was revoked.');
        const reason = this.required(revoke.reason, 'Revocation reason');
        certificate.revokedAt = new Date();
        certificate.revocationReason = reason;
        await manager.save(certificate);
        await this.event(
          manager,
          actor,
          row,
          'CERTIFICATE_REVOKED',
          person.id,
          { certificateId: id, reason },
        );
      }
      const program = await this.program(manager, row);
      return { certificate, person, program };
    });
  }
}
