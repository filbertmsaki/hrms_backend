import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import type { AuditRequestContext } from '../../../common/interfaces/audit-request-context.interface';
import { SecurityEventOutcome } from '../../security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../../security/enums/security-event-type.enum';
import { SecurityEventsService } from '../../security/security-events.service';
import { ConfigureEmployeeNumberDto } from './dtos/configure-employee-number.dto';
import { EmployeeNumberSequence } from './entities/employee-number-sequence.entity';

export const EMPLOYEE_NUMBER_PREFIX = /^[A-Za-z0-9]{2,20}$/;

function formatEmployeeNumber(prefix: string, nextNumber: string) {
  return `${prefix}-${nextNumber.padStart(4, '0')}`;
}

function normalizePrefix(prefix: string) {
  if (typeof prefix !== 'string' || !EMPLOYEE_NUMBER_PREFIX.test(prefix)) {
    throw new BadRequestException('Enter a prefix of 2–20 letters or digits.');
  }
  return prefix.toUpperCase();
}

@Injectable()
export class EmployeeNumberService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(EmployeeNumberSequence)
    private readonly sequences: Repository<EmployeeNumberSequence>,
    private readonly securityEventsService: SecurityEventsService,
  ) {}

  async getConfiguration(companyId: number, draftPrefix?: string) {
    const requestedPrefix =
      draftPrefix === undefined ? null : normalizePrefix(draftPrefix);
    const settings = await this.sequences.findOneBy({ company_id: companyId });
    const previewPrefix = requestedPrefix ?? settings?.prefix;
    const nextNumber = settings?.next_number ?? '1';
    return {
      id: settings?.id ?? null,
      company_id: companyId,
      prefix: settings?.prefix ?? null,
      next_number: nextNumber,
      preview: previewPrefix
        ? formatEmployeeNumber(previewPrefix, nextNumber)
        : null,
      updated_at: settings?.updated_at ?? null,
    };
  }

  async configure(
    companyId: number,
    dto: ConfigureEmployeeNumberDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    const prefix = normalizePrefix(dto.prefix);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(EmployeeNumberSequence);
      await manager.query(
        `INSERT INTO employee_number_sequences (company_id) VALUES ($1)
         ON CONFLICT (company_id) DO NOTHING`,
        [companyId],
      );
      const settings = await repository.findOneOrFail({
        where: { company_id: companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (settings.prefix === prefix) {
        return {
          ...settings,
          preview: formatEmployeeNumber(prefix, settings.next_number),
        };
      }
      await claimEmployeeNumberPrefix(manager, companyId, prefix);
      const oldValues = { prefix: settings.prefix };
      settings.prefix = prefix;
      settings.updated_by_company_user_id = actor.companyMembershipId ?? null;
      const saved = await repository.save(settings);
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.EMPLOYEE_NUMBER_CONFIGURATION_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          resourceType: 'employee_number_sequence',
          resourceId: saved.id,
          oldValues,
          newValues: { prefix },
          context,
        },
        manager,
      );
      return {
        ...saved,
        preview: formatEmployeeNumber(prefix, saved.next_number),
      };
    });
  }

  async allocateNext(
    companyId: number,
    manager: EntityManager,
  ): Promise<string> {
    const [allocated] = await manager.query<
      { prefix: string; number: string }[]
    >(
      `WITH allocated AS (
         UPDATE employee_number_sequences
         SET next_number=next_number+1, updated_at=now()
         WHERE company_id=$1 AND prefix IS NOT NULL
         RETURNING prefix, (next_number-1)::text AS number
       ) SELECT prefix, number FROM allocated`,
      [companyId],
    );
    if (!allocated) {
      throw new BadRequestException(
        'Set the Employee Number Prefix in company setup before registering employees.',
      );
    }
    return formatEmployeeNumber(allocated.prefix, allocated.number);
  }
}

export async function claimEmployeeNumberPrefix(
  manager: EntityManager,
  companyId: number,
  prefix: string,
) {
  await manager.query(
    `INSERT INTO employee_number_prefixes (prefix, company_id) VALUES ($1,$2)
     ON CONFLICT (prefix) DO NOTHING`,
    [prefix, companyId],
  );
  const [owner] = await manager.query<{ company_id: number }[]>(
    'SELECT company_id FROM employee_number_prefixes WHERE prefix=$1',
    [prefix],
  );
  if (owner?.company_id !== companyId) {
    throw new ConflictException(
      'This employee number prefix is already reserved by another company.',
    );
  }
}
