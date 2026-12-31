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
const MAX_EMPLOYEE_NUMBER_COUNTER = 9223372036854775807n;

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

  async getConfiguration(
    companyId: number,
    draftPrefix?: string,
    manager?: EntityManager,
  ) {
    const requestedPrefix =
      draftPrefix === undefined ? null : normalizePrefix(draftPrefix);
    const repository =
      manager?.getRepository(EmployeeNumberSequence) ?? this.sequences;
    const settings = await repository.findOneBy({ company_id: companyId });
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
    transaction?: EntityManager,
    expectedPrefix?: string | null,
  ) {
    const prefix = normalizePrefix(dto.prefix);
    const configure = async (manager: EntityManager) => {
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
      if (expectedPrefix !== undefined && settings.prefix !== expectedPrefix) {
        throw new ConflictException(
          'The employee number prefix has changed. Preview the import again.',
        );
      }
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
    };
    return transaction
      ? configure(transaction)
      : this.dataSource.transaction(configure);
  }

  async allocateNext(
    companyId: number,
    manager: EntityManager,
    importedNumber?: string,
  ): Promise<string> {
    if (importedNumber !== undefined) {
      await advanceImportedEmployeeNumbers(manager, companyId, [
        importedNumber,
      ]);
      if (
        await this.isNumberOccupied(companyId, importedNumber, manager, false)
      ) {
        throw new ConflictException(
          'The workbook employee number is already assigned.',
        );
      }
      return importedNumber;
    }
    const repository = manager.getRepository(EmployeeNumberSequence);
    // This lock covers the availability checks and the employee insert in the caller's transaction.
    const settings = await repository.findOne({
      where: { company_id: companyId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!settings?.prefix) {
      throw new BadRequestException(
        'Set the Employee Number Prefix in company setup before registering employees.',
      );
    }

    const [{ highest }] = await manager.query<{ highest: string }[]>(
      `SELECT COALESCE(MAX(ordinal), 0)::text AS highest
       FROM (
         SELECT substring(btrim(employee_no) FROM '[0-9]+$')::numeric AS ordinal
         FROM employees WHERE company_id=$1
       ) numbers WHERE ordinal < $2::numeric`,
      [companyId, String(MAX_EMPLOYEE_NUMBER_COUNTER)],
    );
    let ordinal = BigInt(settings.next_number);
    if (BigInt(highest) >= ordinal) ordinal = BigInt(highest) + 1n;
    while (ordinal < MAX_EMPLOYEE_NUMBER_COUNTER) {
      const candidate = formatEmployeeNumber(settings.prefix, String(ordinal));
      if (!(await this.isNumberOccupied(companyId, candidate, manager))) {
        settings.next_number = String(ordinal + 1n);
        await repository.save(settings);
        return candidate;
      }
      ordinal += 1n;
    }
    throw new ConflictException(
      'The company employee number sequence is exhausted.',
    );
  }

  private async isNumberOccupied(
    companyId: number,
    employeeNumber: string,
    manager: EntityManager,
    includeHistory = true,
  ): Promise<boolean> {
    const [{ occupied }] = await manager.query<{ occupied: boolean }[]>(
      `SELECT EXISTS (
         SELECT 1 FROM employees WHERE company_id=$1 AND upper(btrim(employee_no))=upper($2)
         UNION ALL
         SELECT 1 FROM employee_number_history WHERE $3 AND company_id=$1 AND upper(btrim(previous_number))=upper($2)
       ) AS occupied`,
      [companyId, employeeNumber, includeHistory],
    );
    return occupied;
  }
}

export async function advanceImportedEmployeeNumbers(
  manager: EntityManager,
  companyId: number,
  employeeNumbers: string[],
): Promise<void> {
  let nextNumber = 1n;
  for (const number of employeeNumbers) {
    const suffix = BigInt(number.match(/\d+$/)?.[0] ?? 0);
    if (suffix >= nextNumber && suffix < MAX_EMPLOYEE_NUMBER_COUNTER) {
      nextNumber = suffix + 1n;
    }
  }
  await manager.query(
    `INSERT INTO employee_number_sequences (company_id, next_number) VALUES ($1, $2)
     ON CONFLICT (company_id) DO UPDATE
     SET next_number=greatest(employee_number_sequences.next_number, excluded.next_number), updated_at=now()`,
    [companyId, String(nextNumber)],
  );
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
