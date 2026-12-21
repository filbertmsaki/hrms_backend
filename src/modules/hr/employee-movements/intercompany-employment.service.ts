import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { hasPermission } from '../../../common/utils/permission.util';
import { Company } from '../../companies/entities/company.entity';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { EmployeesService } from '../employees/employees.service';
import { Employee } from '../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { EmploymentHistoryService } from '../employment-history/employment-history.service';
import { EmploymentEventTypeEnum } from '../employment-history/enums/employment-event-type.enum';
import { lockPayrollLifecycle } from '../payroll/services/payroll-change-window';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import { HrAccessService } from '../shared/hr-access.service';
import { normalizeDateInput } from '../shared/hr.utils';
import type {
  DecideIntercompanyHandoffDto,
  SubmitIntercompanyHandoffDto,
} from './intercompany-employment.controller';

const REVIEW = 'employee_movements:intercompany-review';
const FINANCE = 'employee_movements:intercompany-finance';
type Decision = {
  action: string;
  company_id: number;
  user_id: number;
  at: string;
  evidence_reference: string;
};
type Handoff = {
  id: number;
  status: string;
  source_company_id: number;
  receiving_company_id: number;
  source_employee_id: number;
  receiving_employee_id: number | null;
  mode: SubmitIntercompanyHandoffDto['mode'];
  effective_date: string;
  end_date: string | null;
  source_employer_reference: string;
  receiving_employer_reference: string | null;
  requested_by_user_id: number;
  confirmed_source_finance_at: Date | null;
  confirmed_receiving_finance_at: Date | null;
  source_offboarding_id: number | null;
  decisions: Decision[];
  completed_at: Date | null;
};
const fields = `id, status, source_company_id, receiving_company_id, source_employee_id, receiving_employee_id,
  mode, effective_date::text, end_date::text, source_employer_reference, receiving_employer_reference, requested_by_user_id,
  confirmed_source_finance_at, confirmed_receiving_finance_at, source_offboarding_id, decisions, completed_at`;

@Injectable()
export class IntercompanyEmploymentService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly history: EmploymentHistoryService,
    private readonly employees: EmployeesService,
  ) {}

  private scope(actor: AuthenticatedUser, permission: string) {
    if (
      !actor.companyMembershipId ||
      !hasPermission(actor.permissions, permission)
    )
      throw new ForbiddenException('Intercompany authorization is required.');
    const scoped = narrowActorToPermissions(actor, [permission]);
    if (!this.access.hasCompanyScope(scoped))
      throw new ForbiddenException(
        'Intercompany cases require company-wide scope for this action.',
      );
    return this.access.ensureActorCompanyId(scoped);
  }

  private view(row: Handoff, company: number) {
    const isSource = row.source_company_id === company;
    return {
      id: row.id,
      status: row.status,
      mode: row.mode,
      side: isSource ? 'SOURCE' : 'RECEIVING',
      effective_date: row.effective_date,
      end_date: row.end_date,
      source_company_id: row.source_company_id,
      receiving_company_id: row.receiving_company_id,
      employee_id: isSource
        ? row.source_employee_id
        : row.receiving_employee_id,
      legal_employer_reference: isSource
        ? row.source_employer_reference
        : row.receiving_employer_reference,
      source_finance_confirmed: Boolean(row.confirmed_source_finance_at),
      receiving_finance_confirmed: Boolean(row.confirmed_receiving_finance_at),
      source_offboarding_id: isSource ? row.source_offboarding_id : undefined,
      decisions: row.decisions.map(
        ({ evidence_reference, user_id, ...decision }) =>
          decision.company_id === company
            ? { ...decision, evidence_reference, user_id }
            : decision,
      ),
    };
  }

  async list(actor: AuthenticatedUser) {
    const company = this.scope(
      actor,
      hasPermission(actor.permissions, REVIEW) ? REVIEW : FINANCE,
    );
    const rows = await this.dataSource.query<Handoff[]>(
      `SELECT ${fields} FROM intercompany_employment_handoffs
      WHERE $1 IN (source_company_id, receiving_company_id) ORDER BY id DESC LIMIT 250`,
      [company],
    );
    return rows.map((row) => this.view(row, company));
  }

  private async registerReceivingEmployee(
    manager: EntityManager,
    actor: AuthenticatedUser,
    row: Handoff,
  ) {
    const company = this.scope(actor, 'employees:create');
    const source = await manager.getRepository(Employee).findOneByOrFail({
      id: row.source_employee_id,
      company_id: row.source_company_id,
    });
    const memberships = manager.getRepository(CompanyUser);
    const identity = await memberships.findOneBy({
      id: source.company_user_id ?? 0,
      company_id: row.source_company_id,
    });
    const destination =
      identity &&
      (await memberships.findOneBy({
        user_id: identity.user_id,
        company_id: company,
        status: 'active',
      }));
    if (!destination) {
      throw new BadRequestException(
        'Add the employee’s existing user account to the receiving company before registering their profile.',
      );
    }
    const { employeeId } = await this.employees.createForCompanyUser(
      company,
      destination.id,
      {
        first_name: source.first_name,
        middle_name: source.middle_name ?? undefined,
        last_name: source.last_name,
        gender: source.gender,
        hire_date: row.effective_date,
      },
      actor,
      manager,
    );
    return manager
      .getRepository(Employee)
      .findOneByOrFail({ company_id: company, id: employeeId });
  }

  async submit(actor: AuthenticatedUser, dto: SubmitIntercompanyHandoffDto) {
    const company = this.scope(actor, REVIEW);
    const effective = normalizeDateInput(dto.effective_date, 'effective_date');
    const end = dto.end_date
      ? normalizeDateInput(dto.end_date, 'end_date')
      : null;
    const employer = dto.legal_employer_reference.trim().toUpperCase();
    const evidence = dto.evidence_reference.trim();
    if (
      company === dto.receiving_company_id ||
      !employer ||
      !evidence ||
      effective < payrollBusinessDate() ||
      (end && end < effective) ||
      (dto.mode === 'SECONDMENT' && !end)
    ) {
      throw new BadRequestException(
        'Provide different companies, a valid date window, employer identity and supporting evidence.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      const employee = await manager
        .getRepository(Employee)
        .findOneBy({ id: dto.source_employee_id, company_id: company });
      if (
        !employee ||
        !(await manager
          .getRepository(Company)
          .existsBy({ id: dto.receiving_company_id }))
      )
        throw new NotFoundException(
          'Select an active source employee and receiving company.',
        );
      if (employee.employment_status !== EmploymentStatusEnum.ACTIVE)
        throw new ConflictException(
          'Source employment must be active when the transfer is initiated.',
        );
      await manager.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [
        company,
        employee.id,
      ]);
      const [existing] = await manager.query<{ id: number }[]>(
        `SELECT id FROM intercompany_employment_handoffs WHERE source_company_id = $1 AND source_employee_id = $2
        AND (status NOT IN ('COMPLETED','CANCELLED') OR (status = 'COMPLETED' AND COALESCE(end_date, 'infinity'::date) >= $3::date))`,
        [company, employee.id, effective],
      );
      if (existing)
        throw new ConflictException(
          'This employee already has a conflicting intercompany handoff.',
        );
      const decisions: Decision[] = [
        {
          action: 'SUBMITTED',
          company_id: company,
          user_id: actor.id,
          at: new Date().toISOString(),
          evidence_reference: evidence,
        },
      ];
      const [row] = await manager.query<Handoff[]>(
        `INSERT INTO intercompany_employment_handoffs(source_company_id, receiving_company_id,
        source_employee_id, mode, effective_date, end_date, source_employer_reference, requested_by_user_id, decisions)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING ${fields}`,
        [
          company,
          dto.receiving_company_id,
          employee.id,
          dto.mode,
          effective,
          end,
          employer,
          actor.id,
          JSON.stringify(decisions),
        ],
      );
      return this.view(row, company);
    });
  }

  private async verifyPayroll(manager: EntityManager, row: Handoff) {
    if (row.mode === 'SECONDMENT') {
      const [host] = await manager.query<{ id: number }[]>(
        `SELECT id FROM employee_payroll_enrollments
        WHERE company_id = $1 AND employee_id = $2 AND status IN ('ACTIVE','APPROVED','SCHEDULED','ENDED')
        AND effective_from <= $4::date AND COALESCE(effective_to,'infinity'::date) >= $3::date LIMIT 1`,
        [
          row.receiving_company_id,
          row.receiving_employee_id,
          row.effective_date,
          row.end_date,
        ],
      );
      if (host)
        throw new ConflictException(
          'Secondment requires source payroll ownership during the host assignment.',
        );
      return;
    }
    const [open] = await manager.query<{ id: number }[]>(
      `SELECT id FROM employee_payroll_enrollments
      WHERE company_id = $1 AND employee_id = $2 AND status IN ('ACTIVE','APPROVED','SCHEDULED','ENDED')
      AND COALESCE(effective_to,'infinity'::date) >= $3::date LIMIT 1`,
      [row.source_company_id, row.source_employee_id, row.effective_date],
    );
    if (open)
      throw new ConflictException(
        'Close the source payroll enrollment before the receiving payroll starts.',
      );
    const [receiving] = await manager.query<{ id: number }[]>(
      `SELECT id FROM employee_payroll_enrollments
      WHERE company_id = $1 AND employee_id = $2 AND status IN ('ACTIVE','APPROVED','SCHEDULED') AND effective_from = $3::date LIMIT 1`,
      [row.receiving_company_id, row.receiving_employee_id, row.effective_date],
    );
    if (!receiving)
      throw new ConflictException(
        'An approved receiving payroll enrollment is required for the effective date.',
      );
    if (row.mode === 'SAME_EMPLOYER') return;
    const [exit] = await manager.query<{ id: number }[]>(
      `SELECT id FROM offboarding_requests WHERE id = $1 AND company_id = $2
      AND employee_id = $3 AND status = 'completed' AND last_working_date < $4::date`,
      [
        row.source_offboarding_id,
        row.source_company_id,
        row.source_employee_id,
        row.effective_date,
      ],
    );
    if (!exit)
      throw new ConflictException(
        'Link the completed source separation with a last working day before the receiving effective date.',
      );
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    dto: DecideIntercompanyHandoffDto,
  ) {
    const company = this.scope(
      actor,
      ['CONFIRM_FINANCE', 'COMPLETE'].includes(dto.action) ? FINANCE : REVIEW,
    );
    const evidence = dto.evidence_reference.trim();
    if (!evidence) throw new BadRequestException('Enter supporting evidence.');
    return this.dataSource.transaction(async (manager) => {
      const [row] = await manager.query<Handoff[]>(
        `SELECT ${fields} FROM intercompany_employment_handoffs
        WHERE id = $1 AND $2 IN (source_company_id, receiving_company_id) FOR UPDATE`,
        [id, company],
      );
      if (!row) throw new NotFoundException('Intercompany handoff not found.');
      const source = company === row.source_company_id;
      if (
        row.decisions.some(
          (item) =>
            item.action === dto.action &&
            item.company_id === company &&
            item.user_id === actor.id &&
            item.evidence_reference === evidence,
        )
      )
        return this.view(row, company);
      if (['COMPLETED', 'CANCELLED'].includes(row.status))
        throw new ConflictException('The handoff is closed.');
      if (
        dto.action === 'APPROVE_SOURCE' &&
        source &&
        row.status === 'SUBMITTED'
      ) {
        if (actor.id === row.requested_by_user_id)
          throw new ForbiddenException(
            'A different reviewer must approve the request.',
          );
        row.status = 'SOURCE_APPROVED';
      } else if (
        dto.action === 'ACCEPT_RECEIVING' &&
        !source &&
        row.status === 'SOURCE_APPROVED'
      ) {
        if (
          actor.id === row.requested_by_user_id ||
          row.decisions.some(
            (item) =>
              item.action === 'APPROVE_SOURCE' && actor.id === item.user_id,
          )
        ) {
          throw new ForbiddenException(
            'The receiving reviewer must act independently.',
          );
        }
        const employer = dto.legal_employer_reference?.trim().toUpperCase();
        if (
          !employer ||
          (dto.register_receiving_employee && dto.receiving_employee_id)
        ) {
          throw new BadRequestException(
            'Choose an existing receiving employee or register a new profile, and enter the employer reference.',
          );
        }
        const target = dto.register_receiving_employee
          ? await this.registerReceivingEmployee(manager, actor, row)
          : await manager.getRepository(Employee).findOneBy({
              id: dto.receiving_employee_id ?? 0,
              company_id: company,
            });
        if (
          !target ||
          (row.mode !== 'SECONDMENT' &&
            row.mode !== 'SAME_EMPLOYER' &&
            target.hire_date !== row.effective_date)
        ) {
          throw new BadRequestException(
            'Record the receiving employee, employer and applicable employment start date.',
          );
        }
        const linkedAccounts = await manager.query<{ user_id: number }[]>(
          `SELECT cu.user_id FROM employees e
          JOIN company_users cu ON cu.id = e.company_user_id AND cu.company_id = e.company_id
          WHERE (e.id = $1 AND e.company_id = $2) OR (e.id = $3 AND e.company_id = $4)`,
          [row.source_employee_id, row.source_company_id, target.id, company],
        );
        if (
          linkedAccounts.length === 2 &&
          linkedAccounts[0].user_id !== linkedAccounts[1].user_id
        ) {
          throw new ConflictException(
            'The source and receiving employee profiles belong to different user accounts.',
          );
        }
        if (
          (row.mode === 'SAME_EMPLOYER' &&
            employer !== row.source_employer_reference) ||
          (['EMPLOYER_CHANGE', 'SEPARATION_AND_REHIRE'].includes(row.mode) &&
            employer === row.source_employer_reference)
        ) {
          throw new ConflictException(
            'The legal employers do not match the approved transfer mode.',
          );
        }
        row.receiving_employee_id = target.id;
        row.receiving_employer_reference = employer;
        row.status = 'RECEIVING_APPROVED';
      } else if (
        dto.action === 'CONFIRM_FINANCE' &&
        row.status === 'RECEIVING_APPROVED'
      ) {
        if (
          row.decisions.some(
            (item) =>
              item.user_id === actor.id &&
              ['SUBMITTED', 'APPROVE_SOURCE', 'ACCEPT_RECEIVING'].includes(
                item.action,
              ),
          )
        )
          throw new ForbiddenException(
            'A separate Finance reviewer must reconcile the handoff.',
          );
        if (
          source
            ? row.confirmed_source_finance_at
            : row.confirmed_receiving_finance_at
        )
          throw new ConflictException(
            'This company has already reconciled the handoff.',
          );
        if (source) {
          row.confirmed_source_finance_at = new Date();
          row.source_offboarding_id = dto.source_offboarding_id ?? null;
        } else row.confirmed_receiving_finance_at = new Date();
        if (
          row.confirmed_source_finance_at &&
          row.confirmed_receiving_finance_at
        )
          row.status = 'READY';
      } else if (
        dto.action === 'COMPLETE' &&
        source &&
        row.status === 'READY'
      ) {
        if (row.effective_date > payrollBusinessDate())
          throw new ConflictException(
            'The effective date has not been reached.',
          );
        for (const id of [row.source_company_id, row.receiving_company_id].sort(
          (a, b) => a - b,
        ))
          await lockPayrollLifecycle(manager, id);
        await this.verifyPayroll(manager, row);
        row.status = 'COMPLETED';
        row.completed_at = new Date();
        for (const [companyId, employeeId] of [
          [row.source_company_id, row.source_employee_id],
          [row.receiving_company_id, row.receiving_employee_id!],
        ]) {
          const employee = await manager
            .getRepository(Employee)
            .findOneByOrFail({ company_id: companyId, id: employeeId });
          await this.history.record(
            {
              companyId,
              employeeId,
              eventType: EmploymentEventTypeEnum.MOVEMENT_APPLIED,
              title: 'Intercompany employment handoff',
              effectiveDate: row.effective_date,
              sourceModule: 'employee_movements',
              sourceEntityType: 'INTERCOMPANY_HANDOFF',
              sourceEntityId: row.id,
              dedupeKey: `intercompany-handoff:${row.id}`,
              actorCompanyUserId:
                companyId === company ? actor.companyMembershipId : undefined,
              newValues: {
                employee_no: employee.employee_no,
                mode: row.mode,
                effective_date: row.effective_date,
                end_date: row.end_date,
              },
            },
            manager,
          );
        }
      } else if (
        dto.action === 'CANCEL' &&
        source &&
        ['SUBMITTED', 'SOURCE_APPROVED'].includes(row.status)
      ) {
        row.status = 'CANCELLED';
      } else
        throw new ConflictException(
          'The requested decision is unavailable for this company and status.',
        );
      row.decisions.push({
        action: dto.action,
        company_id: company,
        user_id: actor.id,
        at: new Date().toISOString(),
        evidence_reference: evidence,
      });
      await manager.query(
        `UPDATE intercompany_employment_handoffs SET status=$2, receiving_employee_id=$3, receiving_employer_reference=$4,
        confirmed_source_finance_at=$5, confirmed_receiving_finance_at=$6, source_offboarding_id=$7, decisions=$8::jsonb, completed_at=$9 WHERE id=$1`,
        [
          id,
          row.status,
          row.receiving_employee_id,
          row.receiving_employer_reference,
          row.confirmed_source_finance_at,
          row.confirmed_receiving_finance_at,
          row.source_offboarding_id,
          JSON.stringify(row.decisions),
          row.completed_at,
        ],
      );
      return this.view(row, company);
    });
  }
}
