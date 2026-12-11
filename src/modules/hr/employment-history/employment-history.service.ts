import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { resolveAuditContext } from '../../../common/request-context/request-context';
import { Employee } from '../employees/entities/employee.entity';
import { HrAccessService } from '../shared/hr-access.service';
import { formatDateOnly, normalizeDateInput } from '../shared/hr.utils';
import { EmployeeEmploymentEvent } from './entities/employee-employment-event.entity';
import { EmploymentEventTypeEnum } from './enums/employment-event-type.enum';

export type RecordEmploymentEventInput = {
  companyId: number;
  employeeId: number;
  eventType: EmploymentEventTypeEnum;
  title: string;
  effectiveDate?: string | null;
  description?: string | null;
  sourceModule?: string | null;
  sourceEntityType?: string | null;
  sourceEntityId?: number | null;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  /** When set, a second event with the same key for the company is ignored. */
  dedupeKey?: string | null;
  actorCompanyUserId?: number | null;
};

@Injectable()
export class EmploymentHistoryService {
  constructor(
    @InjectRepository(EmployeeEmploymentEvent)
    private readonly eventRepository: Repository<EmployeeEmploymentEvent>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    private readonly hrAccessService: HrAccessService,
  ) {}

  async record(
    input: RecordEmploymentEventInput,
    manager?: EntityManager,
  ): Promise<EmployeeEmploymentEvent | null> {
    const repository =
      manager?.getRepository(EmployeeEmploymentEvent) ?? this.eventRepository;
    const context = resolveAuditContext();

    try {
      return await repository.save(
        repository.create({
          company_id: input.companyId,
          employee_id: input.employeeId,
          event_type: input.eventType,
          effective_date: input.effectiveDate ?? formatDateOnly(new Date()),
          title: input.title.slice(0, 200),
          description: input.description ?? null,
          source_module: input.sourceModule ?? null,
          source_entity_type: input.sourceEntityType ?? null,
          source_entity_id: input.sourceEntityId ?? null,
          old_values: input.oldValues ?? null,
          new_values: input.newValues ?? null,
          dedupe_key: input.dedupeKey ?? null,
          created_by_company_user_id: input.actorCompanyUserId ?? null,
          ip_address: context.ipAddress?.slice(0, 64) ?? null,
          request_id: context.requestId,
        }),
      );
    } catch (error) {
      if (input.dedupeKey && (error as { code?: string }).code === '23505') {
        return null;
      }
      throw error;
    }
  }

  async listForEmployee(
    actor: AuthenticatedUser,
    employeeId: number,
  ): Promise<EmployeeEmploymentEvent[]> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.employeeRepository.findOne({
      where: { id: employeeId, company_id: companyId },
    });
    if (!employee) {
      throw new NotFoundException('Employee not found');
    }
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const events = await this.eventRepository.find({
      where: { company_id: companyId, employee_id: employeeId },
      order: { effective_date: 'DESC', id: 'DESC' },
    });
    return this.withActorNames(companyId, events);
  }

  async assignmentsAt(
    actor: AuthenticatedUser,
    employeeId: number,
    asOf: string,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const effectiveDate = normalizeDateInput(asOf, 'as_of');
    const employee = await this.employeeRepository.findOneBy({
      id: employeeId,
      company_id: companyId,
    });
    if (!employee) throw new NotFoundException('Employee not found');
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const rows = await this.eventRepository.manager.query<
      Array<{
        kind: string;
        assignment_id: number;
        from_date: string;
        to_date: string | null;
      }>
    >(
      `
      SELECT kind, assignment_id, start_date::text AS from_date, end_date::text AS to_date FROM (
        SELECT 'branch' AS kind, branch_id AS assignment_id, effective_from AS start_date, effective_to AS end_date
        FROM employee_branch_assignments WHERE company_id = $1 AND employee_id = $2 AND status <> 'CANCELLED'
        UNION ALL SELECT 'department', department_id, effective_from, effective_to
        FROM employee_department_assignment_history WHERE company_id = $1 AND employee_id = $2 AND is_primary = true AND status <> 'CANCELLED'
        UNION ALL SELECT 'position', position_id, start_date, end_date FROM employee_positions
        WHERE company_id = $1 AND employee_id = $2 AND assignment_type = 'PRIMARY'
        UNION ALL SELECT 'grade', grade_id, effective_from, effective_to
        FROM employee_grade_histories WHERE company_id = $1 AND employee_id = $2 AND status <> 'CANCELLED'
        UNION ALL SELECT 'cost_centre', cost_center_id, effective_from, effective_to
        FROM employee_cost_center_histories WHERE company_id = $1 AND employee_id = $2 AND status <> 'CANCELLED'
        UNION ALL SELECT 'reporting_manager', manager_employee_id, effective_from, effective_to
        FROM employee_reporting_lines WHERE company_id = $1 AND employee_id = $2 AND status <> 'CANCELLED'
      ) history WHERE start_date <= $3::date AND COALESCE(end_date, 'infinity'::date) >= $3::date
      ORDER BY kind, start_date DESC, assignment_id`,
      [companyId, employeeId, effectiveDate],
    );
    return { employee_id: employeeId, as_of: effectiveDate, assignments: rows };
  }

  /** Adds `created_by_name` (additive) so timelines can show who acted. */
  private async withActorNames(
    companyId: number,
    events: EmployeeEmploymentEvent[],
  ): Promise<
    Array<EmployeeEmploymentEvent & { created_by_name: string | null }>
  > {
    const ids = [
      ...new Set(
        events
          .map((event) => event.created_by_company_user_id)
          .filter((id): id is number => typeof id === 'number'),
      ),
    ];
    const names = new Map<number, string>();
    if (ids.length) {
      const memberships = await this.eventRepository.manager
        .getRepository(CompanyUser)
        .find({
          where: { id: In(ids), company_id: companyId },
          relations: { user: true },
        });
      for (const membership of memberships) {
        const name = [membership.user?.first_name, membership.user?.last_name]
          .filter(Boolean)
          .join(' ')
          .trim();
        if (name) names.set(membership.id, name);
      }
    }
    return events.map((event) =>
      Object.assign(event, {
        created_by_name: event.created_by_company_user_id
          ? (names.get(event.created_by_company_user_id) ?? null)
          : null,
      }),
    );
  }

  async listMine(actor: AuthenticatedUser): Promise<EmployeeEmploymentEvent[]> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!actor.employeeId) {
      throw new NotFoundException('No employee record linked to this user');
    }

    return this.eventRepository.find({
      where: { company_id: companyId, employee_id: actor.employeeId },
      order: { effective_date: 'DESC', id: 'DESC' },
    });
  }
}
