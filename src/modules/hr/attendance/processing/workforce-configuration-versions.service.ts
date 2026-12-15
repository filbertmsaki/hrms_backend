import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, ObjectLiteral, Repository } from 'typeorm';
import { AttendanceHoliday } from '../holidays/entities/holiday.entity';
import { normalizeDateInput } from '../../shared/hr.utils';

export type WorkforceConfigurationKind = 'SHIFT' | 'WORK_SCHEDULE' | 'POLICY';

export type WorkforceConfiguration = {
  master: Record<string, unknown>;
  breaks?: Record<string, unknown>[];
  days?: Record<string, unknown>[];
  dayOptions?: Record<string, unknown>[];
  holidayRules?: Record<string, unknown>[];
  rotations?: Record<string, unknown>[];
  rotationRules?: Record<string, unknown>[];
};

export type WorkforceConfigurationVersion = {
  id: string;
  configuration: WorkforceConfiguration | null;
};

type ScheduledConfiguration = {
  id: string;
  configuration_id: number;
  effective_on: string;
};

const configurationTables = {
  SHIFT: 'shifts',
  WORK_SCHEDULE: 'timetables',
  POLICY: 'attendance_policies',
} as const;

@Injectable()
export class WorkforceConfigurationVersionsService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async versionOptions(companyId: number, kind: WorkforceConfigurationKind) {
    const table = configurationTables[kind];
    return this.dataSource.query<{ id: number; name: string }[]>(
      `SELECT id,name FROM ${table} WHERE company_id=$1 ${kind === 'SHIFT' ? 'AND deleted_at IS NULL' : ''} ORDER BY name`,
      [companyId],
    );
  }

  async scheduledVersions(companyId: number, kind: WorkforceConfigurationKind) {
    return this.dataSource.query<
      (ScheduledConfiguration & {
        name: string | null;
        scheduled_by: number | null;
        scheduled_from_version_id: string;
      })[]
    >(
      `SELECT v.id::text,v.configuration_id,v.effective_on::text,v.configuration#>>'{master,name}' AS name,
              v.scheduled_by,v.scheduled_from_version_id::text
        FROM workforce_configuration_versions v
        WHERE v.company_id=$1 AND v.kind=$2 AND v.scheduled_from_version_id IS NOT NULL
        ORDER BY v.effective_on DESC,v.id DESC`,
      [companyId, kind],
    );
  }

  async scheduleRevision(
    companyId: number,
    actorId: number,
    kind: WorkforceConfigurationKind,
    targetId: number,
    sourceId: number,
    effectiveDate: string,
  ) {
    const effectiveOn = normalizeDateInput(effectiveDate, 'effective_on');
    if (targetId === sourceId)
      throw new BadRequestException('Choose a separate configuration to copy.');
    return this.dataSource.transaction(async (manager) => {
      const [date] = await manager.query<{ today: string }[]>(
        'SELECT workforce_company_today($1)::text AS today',
        [companyId],
      );
      if (!date?.today || effectiveOn <= date.today) {
        throw new BadRequestException(
          'Choose an effective date after today in the company timezone.',
        );
      }
      for (const id of [targetId, sourceId].sort(
        (left, right) => left - right,
      )) {
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,41955))',
          [`${kind}:${id}`],
        );
      }
      const lookup = async (id: number, day: string) => {
        const [row] = await manager.query<WorkforceConfigurationVersion[]>(
          `SELECT id::text,configuration FROM workforce_configuration_versions
           WHERE company_id=$1 AND kind=$2 AND configuration_id=$3 AND effective_on<=$4
           ORDER BY effective_on DESC,id DESC LIMIT 1`,
          [companyId, kind, id, day],
        );
        return row;
      };
      const target = await lookup(targetId, effectiveOn);
      const source = await lookup(sourceId, date.today);
      if (!target?.configuration || !source?.configuration) {
        throw new NotFoundException(
          'Choose configurations from the active company.',
        );
      }
      const configuration = {
        ...source.configuration,
        master: { ...source.configuration.master },
      };
      for (const key of [
        'id',
        'company_id',
        'name',
        'code',
        'status',
        'is_active',
        'is_default',
        'branch_id',
        'department_id',
        'created_at',
      ]) {
        if (key in target.configuration.master)
          configuration.master[key] = target.configuration.master[key];
      }
      const [scheduled] = await manager.query<ScheduledConfiguration[]>(
        `INSERT INTO workforce_configuration_versions
          (company_id,kind,configuration_id,effective_on,configuration,scheduled_from_version_id,scheduled_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id::text,configuration_id,effective_on::text`,
        [
          companyId,
          kind,
          targetId,
          effectiveOn,
          configuration,
          source.id,
          actorId,
        ],
      );
      return scheduled;
    });
  }

  async findHoliday(
    repository: Repository<AttendanceHoliday>,
    companyId: number,
    branchId: number | null,
    workDate: string,
    holidayId?: number,
  ) {
    const [row] = await this.dataSource.query<
      { configuration: Record<string, unknown> }[]
    >(
      `WITH applicable AS (
         SELECT DISTINCT ON (holiday_id) holiday_id,configuration FROM workforce_holiday_versions
         WHERE company_id=$1 AND effective_on<=$3::date AND ($4::int IS NULL OR holiday_id=$4)
         ORDER BY holiday_id,effective_on DESC,id DESC
       )
       SELECT configuration FROM applicable WHERE configuration IS NOT NULL AND ($4::int IS NOT NULL OR (
         (configuration->>'branch_id' IS NULL OR (configuration->>'branch_id')::int=$2)
         AND (configuration->>'date'=$3::date::text OR (configuration->>'is_recurring'='true'
                AND substring(configuration->>'date' from 6)=to_char($3::date,'MM-DD')))
       ))
       ORDER BY (configuration->>'branch_id' IS NULL), (configuration->>'date'=$3::date::text) DESC,holiday_id
       LIMIT 1`,
      [companyId, branchId, workDate, holidayId ?? null],
    );
    return row ? this.hydrate(repository, row.configuration) : null;
  }

  async find(
    companyId: number,
    kind: WorkforceConfigurationKind,
    configurationId: number,
    workDate: string,
  ): Promise<WorkforceConfigurationVersion | undefined> {
    const [version] = await this.dataSource.query<
      WorkforceConfigurationVersion[]
    >(
      `SELECT id::text, configuration FROM workforce_configuration_versions
       WHERE company_id = $1 AND kind = $2 AND configuration_id = $3 AND effective_on <= $4::date
       ORDER BY effective_on DESC, id DESC LIMIT 1`,
      [companyId, kind, configurationId, workDate],
    );
    return version;
  }

  async findCompanyDefault(
    companyId: number,
    kind: 'WORK_SCHEDULE' | 'POLICY',
    workDate: string,
  ): Promise<WorkforceConfigurationVersion | undefined> {
    const [version] = await this.dataSource.query<
      WorkforceConfigurationVersion[]
    >(
      `SELECT version.id::text, version.configuration FROM (
         SELECT DISTINCT ON (configuration_id) configuration_id, id, effective_on, configuration
         FROM workforce_configuration_versions
         WHERE company_id = $1 AND kind = $2 AND effective_on <= $3::date
         ORDER BY configuration_id, effective_on DESC, id DESC
       ) version
       WHERE ($2 = 'WORK_SCHEDULE' AND configuration #>> '{master,status}' = 'ACTIVE'
                                   AND configuration #>> '{master,is_default}' = 'true')
          OR ($2 = 'POLICY' AND configuration #>> '{master,is_active}' = 'true')
       ORDER BY CASE WHEN $2 = 'POLICY' THEN configuration_id END ASC, effective_on DESC, id DESC LIMIT 1`,
      [companyId, kind, workDate],
    );
    return version;
  }

  hydrate<Entity extends ObjectLiteral>(
    repository: Repository<Entity>,
    snapshot: Record<string, unknown>,
  ): Entity {
    const entity = repository.create();
    for (const column of repository.metadata.columns) {
      if (column.isVirtual || !(column.databaseName in snapshot)) continue;
      column.setEntityValue(
        entity,
        this.dataSource.driver.prepareHydratedValue(
          snapshot[column.databaseName],
          column,
        ),
      );
    }
    return entity;
  }
}
