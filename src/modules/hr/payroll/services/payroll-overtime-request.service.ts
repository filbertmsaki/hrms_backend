import { resolveReportingManager } from '../../shared/reporting-manager';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { AttendanceDailySummary } from '../../attendance/processing/entities/attendance-daily-summary.entity';
import { requiresOvertimeApproval } from '../../attendance/processing/overtime-reconciliation.util';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  CreatePayrollOvertimeRequestDto,
  DecidePayrollOvertimeRequestDto,
} from '../dto/payroll-overtime-request.dto';
import {
  PayrollOvertimeRequest,
  PayrollOvertimeRequestStatus,
} from '../entities/payroll-overtime-request.entity';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollPolicy } from '../entities/payroll-policy.entity';
import { PayrollPeriodStatusEnum } from '../payroll.enums';
import { lockPayrollLifecycle } from './payroll-change-window';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { nightOvertimeMinutes } from '../night-overtime';
import {
  loadPayrollPolicyTimeline,
  payrollPolicyOn,
} from './payroll-policy-timeline';

/** Period statuses after which overtime inputs for its dates are frozen. */
const INPUT_CLOSED_PERIOD_STATUSES = [
  PayrollPeriodStatusEnum.PROCESSING,
  PayrollPeriodStatusEnum.LOCKED,
  PayrollPeriodStatusEnum.CLOSED,
];

export const OVERTIME_HR_REVIEW = 'overtime_requests:hr-review';

@Injectable()
export class PayrollOvertimeRequestService {
  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollOvertimeRequest)
    private readonly requestRepository: Repository<PayrollOvertimeRequest>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(AttendanceDailySummary)
    private readonly attendanceRepository: Repository<AttendanceDailySummary>,
    @InjectRepository(PayrollPolicy)
    private readonly payrollPolicyRepository: Repository<PayrollPolicy>,
  ) {}

  async create(actor: AuthenticatedUser, dto: CreatePayrollOvertimeRequestDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!actor.employeeId) {
      throw new ForbiddenException('An employee account is required.');
    }
    const employee = await this.employeeRepository.findOne({
      where: { id: actor.employeeId, company_id: companyId },
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    const managerId = await resolveReportingManager(
      this.employeeRepository.manager,
      employee,
    );
    if (!managerId) {
      throw new BadRequestException(
        'A line manager must be assigned before requesting overtime.',
      );
    }
    const manager = await this.employeeRepository.findOne({
      where: { id: managerId, company_id: companyId },
    });
    if (!manager?.company_user_id) {
      throw new BadRequestException(
        'The line manager needs an active user account.',
      );
    }
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('A reason is required.');
    const workDate = dto.work_date.slice(0, 10);
    const summary = await this.attendanceRepository.findOne({
      where: { companyId, employeeId: employee.id, attendanceDate: workDate },
    });
    const actualMinutes = Math.max(0, Number(summary?.overtimeMinutes ?? 0));
    if (!summary || actualMinutes <= 0) {
      throw new BadRequestException(
        'Overtime can only be requested for a date with calculated overtime.',
      );
    }
    if (!(await this.isApprovalRequired(companyId, workDate, summary))) {
      throw new BadRequestException(
        'Approval is not required for this overtime under the effective attendance policy.',
      );
    }
    if (dto.requested_minutes > actualMinutes) {
      throw new BadRequestException({
        message: 'Requested overtime cannot exceed calculated overtime.',
        calculated_minutes: actualMinutes,
        requested_minutes: dto.requested_minutes,
      });
    }
    if (dto.pay_kind === 'CALL_OUT')
      await this.assertCallOut(
        this.requestRepository.manager,
        summary,
        dto.requested_minutes,
      );
    let request: PayrollOvertimeRequest;
    try {
      request = await this.requestRepository.manager.transaction(
        async (transaction) => {
          await lockPayrollLifecycle(transaction, companyId);
          const requests = transaction.getRepository(PayrollOvertimeRequest);
          const payKind = dto.pay_kind ?? 'ORDINARY';
          const frozen = await transaction
            .getRepository(PayrollPeriod)
            .createQueryBuilder('period')
            .where(
              'period.companyId=:companyId AND :workDate BETWEEN period.startDate AND period.endDate',
              { companyId, workDate },
            )
            .andWhere('period.status IN (:...statuses)', {
              statuses: INPUT_CLOSED_PERIOD_STATUSES,
            })
            .getExists();
          const historical = frozen
            ? await this.historicalInput(
                transaction,
                companyId,
                employee.id,
                workDate,
              )
            : null;
          if (frozen && !historical)
            throw new ConflictException(
              'Closed overtime requires a locked payroll and verified attendance for this employee and date.',
            );
          const existing = await requests.findBy({
            companyId,
            employeeId: employee.id,
            workDate,
            status: In(['PENDING_MANAGER', 'PENDING_HR', 'APPROVED']),
          });
          if (existing.some((entry) => entry.payKind === payKind))
            throw new ConflictException(
              'An active request of this overtime type already exists for the date.',
            );
          if (
            existing.reduce(
              (total, entry) => total + entry.requestedMinutes,
              dto.requested_minutes,
            ) > actualMinutes ||
            (historical &&
              existing
                .filter(
                  ({ historicalPeriodId }) =>
                    historicalPeriodId === historical.id,
                )
                .reduce(
                  (total, entry) => total + entry.requestedMinutes,
                  dto.requested_minutes,
                ) > historical.available_minutes)
          )
            throw new BadRequestException(
              'Combined ordinary and call-out requests cannot exceed recorded overtime.',
            );
          return requests.save(
            requests.create({
              companyId,
              employeeId: employee.id,
              managerEmployeeId: manager.id,
              historicalPeriodId: historical?.id ?? null,
              workDate,
              requestedMinutes: dto.requested_minutes,
              payKind,
              reason,
              status: 'PENDING_MANAGER',
            }),
          );
        },
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictException(
          'An active request of this overtime type already exists for the date.',
        );
      }
      throw error;
    }
    await this.auditService.log({
      actor,
      action: 'payroll.overtime.requested',
      entityType: 'PAYROLL_OVERTIME_REQUEST',
      entityId: request.id,
      summary: {
        employee_id: employee.id,
        work_date: workDate,
        requested_minutes: dto.requested_minutes,
        pay_kind: request.payKind,
        historical_period_id: request.historicalPeriodId,
      },
    });
    return request;
  }

  private async assertCallOut(
    manager: EntityManager,
    summary: AttendanceDailySummary,
    minutes: number,
  ) {
    const [verified] = await manager.query<{ minutes: number }[]>(
      `
      WITH coverage AS (
        SELECT range_agg(tstzrange(GREATEST(starts_at,$4::timestamptz),LEAST(ends_at,$5::timestamptz),'[)')) AS periods
        FROM workforce_day_assignments WHERE company_id=$1 AND employee_id=$2 AND attendance_date=$3
          AND kind IN ('ON_CALL','STANDBY') AND cancelled_at IS NULL
          AND $4::timestamptz < $5::timestamptz AND starts_at < $5::timestamptz AND ends_at > $4::timestamptz
      ) SELECT floor(COALESCE(sum(extract(epoch FROM upper(part)-lower(part))),0)/60)::int AS minutes
      FROM coverage CROSS JOIN LATERAL unnest(periods) part`,
      [
        summary.companyId,
        summary.employeeId,
        summary.attendanceDate,
        summary.checkInAt,
        summary.checkOutAt,
      ],
    );
    if ((verified?.minutes ?? 0) < minutes)
      throw new BadRequestException(
        'Call-out minutes must be verified by attendance during an on-call or standby assignment.',
      );
  }

  async listMine(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!actor.employeeId)
      throw new ForbiddenException('An employee account is required.');
    const rows = await this.requestRepository.find({
      where: { companyId, employeeId: actor.employeeId },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    return this.decorate(companyId, rows);
  }

  async listManager(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!actor.employeeId) return [];
    const rows = await this.requestRepository.find({
      where: {
        companyId,
        managerEmployeeId: actor.employeeId,
        status: 'PENDING_MANAGER',
      },
      order: { createdAt: 'ASC' },
      take: 100,
    });
    return this.decorate(companyId, rows);
  }

  async listHr(actor: AuthenticatedUser) {
    this.ensureHrActor(actor);
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    const rows = await this.requestRepository.find({
      where: {
        companyId,
        status: 'PENDING_HR',
        ...(employeeIds === null ? {} : { employeeId: In(employeeIds) }),
      },
      order: { createdAt: 'ASC' },
      take: 100,
    });
    const decorated = await this.decorate(companyId, rows);
    return decorated.map((request) => ({
      ...request,
      hrReviewBlockedReason: this.hrReviewBlockedReason(actor, request),
    }));
  }

  async listPayroll(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds = await this.hrAccessService.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, ['payroll:inputs-read']),
    );
    const rows = await this.requestRepository.find({
      where: {
        companyId,
        status: 'APPROVED',
        ...(employeeIds === null ? {} : { employeeId: In(employeeIds) }),
      },
      order: { workDate: 'DESC' },
      take: 100,
    });
    return this.decorate(companyId, rows);
  }

  async listForEmployee(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.employeeRepository.findOneBy({
      id: employeeId,
      company_id: companyId,
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const canReview =
      await this.hrAccessService.canAccessEmployeeWithPermission(
        actor,
        employee,
        OVERTIME_HR_REVIEW,
      );
    const rows = await this.requestRepository.find({
      where: {
        companyId,
        employeeId,
        ...(canReview ? {} : { status: In(['APPROVED', 'REJECTED'] as const) }),
      },
      order: { workDate: 'DESC', id: 'DESC' },
      take: 50,
    });
    return rows.map((row) => ({
      ...row,
      hrReviewBlockedReason: canReview
        ? this.hrReviewBlockedReason(actor, row)
        : null,
    }));
  }

  async decideManager(
    actor: AuthenticatedUser,
    id: number,
    approve: boolean,
    dto: DecidePayrollOvertimeRequestDto,
  ) {
    if (!approve && !dto.comments?.trim()) {
      throw new BadRequestException('A reason is required to reject overtime.');
    }
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const request = await this.findRequest(companyId, id);
    if (
      !actor.employeeId ||
      actor.employeeId !== request.managerEmployeeId ||
      actor.employeeId === request.employeeId
    ) {
      throw new ForbiddenException(
        'Only the assigned line manager can review this request.',
      );
    }
    return this.transition(
      actor,
      request,
      'PENDING_MANAGER',
      approve ? 'PENDING_HR' : 'REJECTED',
      {
        managerComments: dto.comments?.trim() || null,
        managerDecidedByCompanyUserId: actor.companyMembershipId ?? null,
        managerDecidedAt: new Date(),
      },
    );
  }

  async decideHr(
    actor: AuthenticatedUser,
    id: number,
    approve: boolean,
    dto: DecidePayrollOvertimeRequestDto,
  ) {
    if (!approve && !dto.comments?.trim()) {
      throw new BadRequestException('A reason is required to reject overtime.');
    }
    this.ensureHrActor(actor);
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const request = await this.findRequest(companyId, id);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds !== null && !employeeIds.includes(request.employeeId)) {
      throw new NotFoundException('Overtime request not found.');
    }
    const blockedReason = this.hrReviewBlockedReason(actor, request);
    if (blockedReason) throw new ForbiddenException(blockedReason);
    return this.transition(
      actor,
      request,
      'PENDING_HR',
      approve ? 'APPROVED' : 'REJECTED',
      {
        hrComments: dto.comments?.trim() || null,
        hrDecidedByCompanyUserId: actor.companyMembershipId ?? null,
        hrDecidedAt: new Date(),
        ...(approve && dto.approved_night_minutes != null
          ? { approvedNightMinutes: dto.approved_night_minutes }
          : {}),
      },
    );
  }

  private async findRequest(companyId: number, id: number) {
    const request = await this.requestRepository.findOne({
      where: { companyId, id },
    });
    if (!request) throw new NotFoundException('Overtime request not found.');
    return request;
  }

  private async isApprovalRequired(
    companyId: number,
    workDate: string,
    summary: AttendanceDailySummary,
  ) {
    // Payroll → Setup → Payroll Policies: "Approved hours only" means
    // overtime is paid only once approved.
    const policy = payrollPolicyOn(
      await loadPayrollPolicyTimeline(
        this.payrollPolicyRepository.manager,
        companyId,
        ['OVERTIME'],
        workDate,
      ),
      'OVERTIME',
      workDate,
    );
    const payrollPolicy =
      policy && policy.effectiveFrom <= workDate
        ? { approvalRequired: policy.treatment === 'APPROVED_HOURS_ONLY' }
        : null;
    return requiresOvertimeApproval(
      summary.flags?.overtimeRequiresApproval,
      payrollPolicy?.approvalRequired,
    );
  }

  private ensureHrActor(actor: AuthenticatedUser) {
    if (!hasPermission(actor.permissions, OVERTIME_HR_REVIEW)) {
      throw new ForbiddenException(
        'Overtime HR review permission is required.',
      );
    }
  }

  private hrReviewBlockedReason(
    actor: AuthenticatedUser,
    request: PayrollOvertimeRequest,
  ) {
    if (
      actor.employeeId === request.employeeId ||
      (actor.employeeId != null &&
        actor.employeeId === request.managerEmployeeId) ||
      (actor.companyMembershipId != null &&
        actor.companyMembershipId === request.managerDecidedByCompanyUserId)
    ) {
      return 'The requester and line manager cannot perform the HR review.';
    }
    return null;
  }

  private async transition(
    actor: AuthenticatedUser,
    request: PayrollOvertimeRequest,
    expected: PayrollOvertimeRequestStatus,
    next: PayrollOvertimeRequestStatus,
    fields: Partial<PayrollOvertimeRequest>,
  ) {
    return this.requestRepository.manager.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, request.companyId);
      let historicalPeriodId = request.historicalPeriodId;
      if (next === 'APPROVED') {
        const currentSummary = await manager
          .getRepository(AttendanceDailySummary)
          .findOne({
            where: {
              companyId: request.companyId,
              employeeId: request.employeeId,
              attendanceDate: request.workDate,
            },
          });
        const currentCalculatedMinutes = Math.max(
          0,
          Number(currentSummary?.overtimeMinutes ?? 0),
        );
        const other = (
          await manager.getRepository(PayrollOvertimeRequest).findBy({
            companyId: request.companyId,
            employeeId: request.employeeId,
            workDate: request.workDate,
            status: 'APPROVED',
          })
        ).filter(({ id }) => id !== request.id);
        if (
          !currentSummary ||
          currentCalculatedMinutes <
            other.reduce(
              (total, item) => total + item.requestedMinutes,
              request.requestedMinutes,
            )
        ) {
          throw new ConflictException(
            'Calculated overtime changed after this request was submitted. Recalculate attendance and submit a request for the current payable amount.',
          );
        }
        const worked = Number(
          currentSummary.flags?.actualWorkedMinutes ??
            currentSummary.workMinutes,
        );
        if (request.payKind === 'CALL_OUT')
          await this.assertCallOut(
            manager,
            currentSummary,
            request.requestedMinutes,
          );
        const night = Number(currentSummary.flags?.nightWorkMinutes ?? 0);
        if (
          fields.approvedNightMinutes != null &&
          nightOvertimeMinutes(
            worked,
            night,
            request.requestedMinutes,
            fields.approvedNightMinutes,
          ) == null
        ) {
          throw new BadRequestException(
            'The approved night overtime minutes do not match the recorded times for this request.',
          );
        }
        if (
          !(await this.isApprovalRequired(
            request.companyId,
            request.workDate,
            currentSummary,
          ))
        ) {
          throw new ConflictException(
            'The effective attendance policy no longer requires approval for this overtime request.',
          );
        }
        const closedPeriod = await manager
          .getRepository(PayrollPeriod)
          .createQueryBuilder('period')
          .where('period.companyId = :companyId', {
            companyId: request.companyId,
          })
          .andWhere(':workDate BETWEEN period.startDate AND period.endDate', {
            workDate: request.workDate,
          })
          .andWhere(
            '(period.status IN (:...statuses) OR period.cutoffDate < :today)',
            {
              statuses: INPUT_CLOSED_PERIOD_STATUSES,
              today: payrollBusinessDate(),
            },
          )
          .getOne();
        if (closedPeriod || historicalPeriodId) {
          const historical = await this.historicalInput(
            manager,
            request.companyId,
            request.employeeId,
            request.workDate,
          );
          if (
            !historical ||
            (historicalPeriodId && historical.id !== historicalPeriodId) ||
            request.requestedMinutes +
              other
                .filter(
                  ({ historicalPeriodId: period }) => period === historical.id,
                )
                .reduce((total, item) => total + item.requestedMinutes, 0) >
              historical.available_minutes
          )
            throw new ConflictException(
              'Verify the closed payroll and the overtime minutes available in its locked attendance before approving.',
            );
          historicalPeriodId = historical.id;
        }
      }
      const repository = manager.getRepository(PayrollOvertimeRequest);
      const result = await repository.update(
        { id: request.id, companyId: request.companyId, status: expected },
        { ...fields, historicalPeriodId, status: next },
      );
      if (!result.affected) {
        throw new ConflictException(
          'This request has already moved to another stage.',
        );
      }
      await this.auditService.log(
        {
          actor,
          action: `payroll.overtime.${next === 'REJECTED' ? 'rejected' : next === 'APPROVED' ? 'approved' : 'manager_approved'}`,
          entityType: 'PAYROLL_OVERTIME_REQUEST',
          entityId: request.id,
          summary: {
            employee_id: request.employeeId,
            work_date: request.workDate,
            requested_minutes: request.requestedMinutes,
            historical_period_id: historicalPeriodId,
            ...(fields.approvedNightMinutes == null
              ? {}
              : { approved_night_minutes: fields.approvedNightMinutes }),
          },
        },
        manager,
      );
      return repository.findOneByOrFail({
        companyId: request.companyId,
        id: request.id,
      });
    });
  }

  private async historicalInput(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    workDate: string,
  ) {
    const rows = await manager.query<
      { id: number; available_minutes: number }[]
    >(
      `
      SELECT p.id, GREATEST(0, (s.result->>'overtime_minutes')::int
        - COALESCE((s.result->>'approved_overtime_minutes')::int,0)) AS available_minutes
      FROM attendance_payroll_inputs i
      JOIN payroll_periods p ON p.company_id=$1 AND p.id=i.payroll_period_id AND p.status='CLOSED'
      JOIN attendance_periods a ON a.company_id=p.company_id AND a.id=i.attendance_period_id AND a.status='LOCKED'
      JOIN attendance_period_snapshots s ON (s.period_id,s.employee_id,s.attendance_date,s.version)
        =(a.id,i.employee_id,i.attendance_date,a.snapshot_version)
      JOIN payroll_runs r ON (r.company_id,r.period_id)=(p.company_id,p.id) AND r.status='LOCKED'
      CROSS JOIN LATERAL jsonb_array_elements(r.results) payroll(result)
      WHERE i.employee_id=$2 AND i.attendance_date=$3
        AND payroll.result->>'employeeId'=($2::int)::text
        AND i.attendance_date BETWEEN (payroll.result #>> '{proration,payableFrom}')::date
          AND (payroll.result #>> '{proration,payableTo}')::date
        AND (s.result->>'overtime_minutes') IS NOT NULL
      LIMIT 2`,
      [companyId, employeeId, workDate],
    );
    return rows.length === 1 && rows[0].available_minutes > 0 ? rows[0] : null;
  }

  private async decorate(companyId: number, rows: PayrollOvertimeRequest[]) {
    if (!rows.length) return [];
    const employees = await this.employeeRepository.find({
      where: {
        company_id: companyId,
        id: In([...new Set(rows.map((row) => row.employeeId))]),
      },
    });
    const names = new Map(
      employees.map((employee) => [
        employee.id,
        [employee.first_name, employee.last_name].filter(Boolean).join(' '),
      ]),
    );
    const dates = [...new Set(rows.map((row) => row.workDate))];
    const summaries = await this.attendanceRepository.find({
      where: {
        companyId,
        employeeId: In([...names.keys()]),
        attendanceDate: In(dates),
      },
    });
    const actual = new Map(
      summaries.map((summary) => [
        `${summary.employeeId}:${summary.attendanceDate}`,
        summary.overtimeMinutes,
      ]),
    );
    const approved = rows
      .filter(
        ({ status, historicalPeriodId }) =>
          status === 'APPROVED' && !historicalPeriodId,
      )
      .map(({ id }) => id);
    const paidPeriods = approved.length
      ? await this.requestRepository.manager.query<
          { request_id: number; period_id: number }[]
        >(
          `
          SELECT o.id AS request_id,min(p.id) AS period_id
          FROM payroll_overtime_requests o
          JOIN payroll_periods p ON p.company_id=o.company_id AND p.status='CLOSED'
            AND o.work_date BETWEEN p.start_date AND p.end_date
          JOIN payroll_runs r ON (r.company_id,r.period_id)=(p.company_id,p.id) AND r.status='LOCKED'
          WHERE o.company_id=$1 AND o.id=ANY($2::int[])
            AND r.results @> jsonb_build_array(jsonb_build_object(
              'employeeId',o.employee_id,'overtimeSources',jsonb_build_array(jsonb_build_object('requestId',o.id))))
          GROUP BY o.id HAVING count(*)=1`,
          [companyId, approved],
        )
      : [];
    const closed = new Map(
      paidPeriods.map(({ request_id, period_id }) => [request_id, period_id]),
    );
    return rows.map((row) => ({
      ...row,
      closedPayrollPeriodId:
        row.historicalPeriodId ?? closed.get(row.id) ?? null,
      employee_name: names.get(row.employeeId) ?? `Employee #${row.employeeId}`,
      actual_minutes: actual.get(`${row.employeeId}:${row.workDate}`) ?? 0,
    }));
  }
}
