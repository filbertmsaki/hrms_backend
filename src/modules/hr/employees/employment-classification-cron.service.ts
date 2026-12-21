import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { todayInTanzania } from '../contracts/contract-exit.service';
import { EmployeeEmploymentEvent } from '../employment-history/entities/employee-employment-event.entity';
import { EmploymentEventTypeEnum } from '../employment-history/enums/employment-event-type.enum';
import {
  EmployeeCategory,
  WorkingArrangement,
} from '../shared/employment-classification';
import { Employee } from './entities/employee.entity';
import { EmploymentStatusEnum } from './enums/employment-status.enum';

@Injectable()
export class EmploymentClassificationCronService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
  ) {}

  @Cron('0 15 8 * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    waitForCompletion: true,
  })
  async remindAboutExpiringEvidence(today = todayInTanzania()) {
    const configured = Number(
      this.config.get('EMPLOYMENT_EXPIRY_REMINDER_DAYS') ?? 30,
    );
    const horizon =
      Number.isInteger(configured) && configured > 0 && configured <= 180
        ? configured
        : 30;
    await this.dataSource.query(
      `
      INSERT INTO notifications
        (company_id, receiver_company_user_id, title, message, related_module, entity_type, entity_id, action_url, dedupe_key)
      SELECT employee.company_id, recipient.id,
        CASE permit.identification_type::text WHEN 'residence_permit' THEN 'Residence permit' ELSE 'Work authorization' END
          || CASE WHEN permit.expiry_date < $1::date THEN ' requires expiry review' ELSE ' is due to expire' END,
        concat('The verified authorization expires on ', permit.expiry_date, '. Review and record renewal evidence.'),
        'employees', 'EMPLOYEE', employee.id::text,
        CASE WHEN recipient.id = employee.company_user_id THEN '/dashboard/me/profile'
          ELSE concat('/dashboard/employees/profile/', employee.id, '/identifications') END,
        concat('employment:permit-expiry:', permit.id, ':', permit.expiry_date, ':',
          CASE WHEN permit.expiry_date < $1::date THEN 'expired' ELSE 'upcoming' END)
      FROM employee_identifications permit
      JOIN employees employee ON employee.id = permit.employee_id
      JOIN company_users recipient ON recipient.company_id = employee.company_id AND
        recipient.id IN (employee.company_user_id, permit.verified_by_company_user_id)
      WHERE permit.identification_type::text IN ('work_permit', 'work_permit_exemption', 'residence_permit')
        AND permit.is_verified AND employee.employment_status::text IN ('active', 'onboarding', 'suspended')
        AND permit.expiry_date BETWEEN $1::date - $2::integer AND $1::date + $2::integer
        AND NOT EXISTS (
          SELECT 1 FROM employee_identifications renewal WHERE renewal.employee_id = permit.employee_id
            AND renewal.identification_type = permit.identification_type AND renewal.is_verified
            AND renewal.issue_date <= GREATEST($1::date, permit.expiry_date + 1)
            AND (renewal.expiry_date IS NULL OR renewal.expiry_date > permit.expiry_date)
        )
      ON CONFLICT DO NOTHING
    `,
      [today, horizon],
    );
    await this.dataSource.query(
      `
      INSERT INTO notifications
        (company_id, receiver_company_user_id, title, message, related_module, entity_type, entity_id, action_url, dedupe_key)
      SELECT worker.company_id, recipient.id,
        CASE WHEN worker.end_date < $1::date THEN 'External engagement ended' ELSE 'External engagement is due to end' END,
        concat('The engagement for ', worker.full_name, ' ends on ', worker.end_date, '. Review the agreement and any access arrangements.'),
        'external_workers', 'EXTERNAL_WORKER', worker.id::text, '/dashboard/employees/external-workers',
        concat('employment:external-expiry:', worker.id, ':', worker.end_date, ':',
          CASE WHEN worker.end_date < $1::date THEN 'ended' ELSE 'upcoming' END)
      FROM external_worker_engagements worker
      JOIN company_users recipient ON recipient.company_id = worker.company_id AND recipient.id = worker.created_by_company_user_id
      WHERE worker.end_date BETWEEN $1::date - $2::integer AND $1::date + $2::integer
      ON CONFLICT DO NOTHING
    `,
      [today, horizon],
    );
  }

  @Cron('0 */15 * * * *', {
    timeZone: 'Africa/Dar_es_Salaam',
    waitForCompletion: true,
  })
  async applyDueChanges(today = todayInTanzania()) {
    return this.dataSource.transaction(async (manager) => {
      const [{ acquired }] = await manager.query<{ acquired: boolean }[]>(
        "SELECT pg_try_advisory_xact_lock(hashtext('employment-classification-schedule')) AS acquired",
      );
      if (!acquired) return 0;
      const events = manager.getRepository(EmployeeEmploymentEvent);
      const scheduled = await events
        .createQueryBuilder('planned')
        .where('planned.event_type = :type', {
          type: EmploymentEventTypeEnum.CLASSIFICATION_SCHEDULED,
        })
        .andWhere('planned.effective_date <= :today', { today })
        .andWhere(
          `NOT EXISTS (
          SELECT 1 FROM employee_employment_events completed
          WHERE completed.company_id = planned.company_id AND
            completed.dedupe_key = concat('employee:classification:processed:', planned.id)
        )`,
        )
        .orderBy('planned.effective_date', 'ASC')
        .addOrderBy('planned.id', 'ASC')
        .take(100)
        .getMany();
      const employees = manager.getRepository(Employee);
      for (const event of scheduled) {
        const employee = await employees.findOne({
          where: { id: event.employee_id, company_id: event.company_id },
          lock: { mode: 'pessimistic_write' },
        });
        if (!employee) continue;
        const before = {
          employee_category: employee.employee_category,
          working_arrangement: employee.working_arrangement,
        };
        const intended = {
          employee_category: event.new_values
            ?.employee_category as EmployeeCategory | null,
          working_arrangement: event.new_values
            ?.working_arrangement as WorkingArrangement | null,
        };
        const fields = ['employee_category', 'working_arrangement'] as const;
        const changed = fields.filter(
          (key) => intended[key] !== event.old_values?.[key],
        );
        const canApply =
          [
            EmploymentStatusEnum.ACTIVE,
            EmploymentStatusEnum.ONBOARDING,
            EmploymentStatusEnum.SUSPENDED,
          ].includes(employee.employment_status) &&
          changed.every((key) => before[key] === event.old_values?.[key]);
        const updated = { ...before };
        if (canApply) {
          if (changed.includes('employee_category'))
            updated.employee_category = intended.employee_category;
          if (changed.includes('working_arrangement'))
            updated.working_arrangement = intended.working_arrangement;
          await employees.update(
            { id: employee.id, company_id: event.company_id },
            updated,
          );
        }
        await events.save(
          events.create({
            company_id: event.company_id,
            employee_id: event.employee_id,
            event_type: canApply
              ? EmploymentEventTypeEnum.CLASSIFICATION_CHANGED
              : EmploymentEventTypeEnum.CLASSIFICATION_SKIPPED,
            effective_date: event.effective_date,
            source_module: 'employees',
            source_entity_type: 'EMPLOYMENT_EVENT',
            source_entity_id: event.id,
            title: canApply
              ? 'Scheduled employment classification applied'
              : 'Scheduled classification requires review',
            description: canApply
              ? event.description
              : 'Employment status or classification changed after this update was scheduled.',
            old_values: before,
            new_values: canApply ? updated : before,
            dedupe_key: `employee:classification:processed:${event.id}`,
            created_by_company_user_id: event.created_by_company_user_id,
          }),
        );
      }
      return scheduled.length;
    });
  }
}
