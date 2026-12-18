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

/** Fields that identify a record or switch it on; they change at once, never from a date. */
const immediateFields = {
  SHIFT: [
    'name',
    'code',
    'description',
    'branch_id',
    'department_id',
    'status',
  ],
  WORK_SCHEDULE: [
    'name',
    'code',
    'description',
    'branch_id',
    'status',
    'is_default',
  ],
  POLICY: ['name', 'is_active'],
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
        changed_fields: Record<string, unknown> | null;
        pending: boolean;
      })[]
    >(
      `SELECT v.id::text,v.configuration_id,v.effective_on::text,v.configuration#>>'{master,name}' AS name,
              v.scheduled_by,v.scheduled_from_version_id::text,v.changed_fields,
              v.effective_on>workforce_company_today(v.company_id) AS pending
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
          `SELECT v.id::text,v.configuration FROM workforce_configuration_versions v
           WHERE v.company_id=$1 AND v.kind=$2 AND v.configuration_id=$3 AND v.effective_on<=$4
           ORDER BY v.effective_on DESC,v.id DESC LIMIT 1`,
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

  /**
   * Records an edit that starts on a later date. Returns null when the date is
   * today, so the caller saves the record as usual.
   */
  async scheduleEdit<Entity extends ObjectLiteral>(params: {
    companyId: number;
    actorId: number;
    kind: WorkforceConfigurationKind;
    repository: Repository<Entity>;
    before: Entity;
    after: Entity;
    effectiveOn: string;
  }) {
    const { companyId, kind, repository, before, after } = params;
    const effectiveOn = normalizeDateInput(params.effectiveOn, 'effective_on');
    const { databaseName: keyColumn } = repository.metadata.primaryColumns[0];
    const targetId = Number(
      repository.metadata.primaryColumns[0].getEntityValue(before),
    );
    const changes: Record<string, unknown> = {};
    for (const column of repository.metadata.columns) {
      if (
        column.isVirtual ||
        column.isUpdateDate ||
        column.databaseName === keyColumn
      )
        continue;
      const next: unknown = column.getEntityValue(after);
      if (
        JSON.stringify(next ?? null) !==
        JSON.stringify(column.getEntityValue(before) ?? null)
      )
        changes[column.databaseName] = next ?? null;
    }

    return this.dataSource.transaction(async (manager) => {
      const [date] = await manager.query<{ today: string }[]>(
        'SELECT workforce_company_today($1)::text AS today',
        [companyId],
      );
      if (!date?.today || effectiveOn < date.today)
        throw new BadRequestException('Choose today or a later date.');
      if (effectiveOn === date.today) return null;
      if (immediateFields[kind].some((field) => field in changes))
        throw new BadRequestException(
          'Name, code, location and status change at once. Save them with today as the start date, then schedule the other changes.',
        );

      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,41955))',
        [`${kind}:${targetId}`],
      );
      const [target] = await manager.query<WorkforceConfigurationVersion[]>(
        `SELECT v.id::text,v.configuration FROM workforce_configuration_versions v
         WHERE v.company_id=$1 AND v.kind=$2 AND v.configuration_id=$3 AND v.effective_on<=$4
         ORDER BY v.effective_on DESC,v.id DESC LIMIT 1`,
        [companyId, kind, targetId, effectiveOn],
      );
      if (!target?.configuration)
        throw new NotFoundException(
          'This record has no active configuration to change.',
        );

      // PostgreSQL rewrites each value the way it stores it, e.g. 08:00 as 08:00:00.
      const [normalized] = await manager.query<
        { changed: Record<string, unknown> | null }[]
      >(
        `SELECT jsonb_object_agg(field.key,field.value) AS changed
         FROM jsonb_each(to_jsonb(jsonb_populate_record(NULL::${configurationTables[kind]},$1::jsonb))) field
         WHERE $1::jsonb ? field.key`,
        [JSON.stringify(changes)],
      );
      const master = target.configuration.master;
      const changed = Object.fromEntries(
        Object.entries(normalized?.changed ?? {}).filter(
          ([field, value]) =>
            JSON.stringify(value) !== JSON.stringify(master[field] ?? null),
        ),
      );
      if (!Object.keys(changed).length)
        throw new BadRequestException(
          'Change at least one value before choosing a later start date.',
        );
      const [scheduled] = await manager.query<ScheduledConfiguration[]>(
        `INSERT INTO workforce_configuration_versions
          (company_id,kind,configuration_id,effective_on,configuration,scheduled_from_version_id,scheduled_by,changed_fields)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id::text,configuration_id,effective_on::text`,
        [
          companyId,
          kind,
          targetId,
          effectiveOn,
          { ...target.configuration, master: { ...master, ...changed } },
          target.id,
          params.actorId,
          changed,
        ],
      );
      return scheduled;
    });
  }

  /** Cancels a scheduled change that has not started yet. */
  async cancelScheduled(
    companyId: number,
    kind: WorkforceConfigurationKind,
    versionId: string,
  ) {
    const removed = await this.deletePending(
      companyId,
      kind,
      'id=$3::bigint',
      versionId,
    );
    if (!removed)
      throw new NotFoundException(
        'This change has already started or no longer exists.',
      );
    return { message: 'Scheduled change cancelled' };
  }

  /** Drops changes still waiting for a record that is being deleted. */
  async cancelAllScheduled(
    companyId: number,
    kind: WorkforceConfigurationKind,
    configurationId: number,
  ) {
    await this.deletePending(
      companyId,
      kind,
      'configuration_id=$3::integer',
      configurationId,
    );
  }

  private deletePending(
    companyId: number,
    kind: WorkforceConfigurationKind,
    condition: string,
    value: string | number,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const [removed] = await manager.query<
        [{ effective_on: string }[], number]
      >(
        `DELETE FROM workforce_configuration_versions
         WHERE company_id=$1 AND kind=$2 AND ${condition} AND scheduled_from_version_id IS NOT NULL
           AND effective_on>workforce_company_today(company_id)
         RETURNING effective_on::text`,
        [companyId, kind, value],
      );
      const first = removed.map((row) => row.effective_on).sort()[0];
      if (first)
        await manager.query(
          "SELECT enqueue_attendance_source_change($1,NULL,$2::date,NULL,'workforce_configuration_versions')",
          [companyId, first],
        );
      return removed.length;
    });
  }

  /**
   * Writes scheduled edits to their live record once their date arrives, so the
   * next edit starts from the values in force. Only the edited fields are
   * written; other changes made in the meantime stay.
   */
  async applyDueEdits() {
    const due = await this.dataSource.query<
      {
        id: string;
        company_id: number;
        kind: WorkforceConfigurationKind;
        configuration_id: number;
      }[]
    >(
      `SELECT v.id::text,v.company_id,v.kind,v.configuration_id FROM workforce_configuration_versions v
       WHERE v.changed_fields IS NOT NULL AND v.applied_at IS NULL
         AND v.effective_on<=workforce_company_today(v.company_id)
       ORDER BY v.effective_on,v.id`,
    );
    for (const edit of due) {
      await this.dataSource.transaction(async (manager) => {
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,41955))',
          [`${edit.kind}:${edit.configuration_id}`],
        );
        const [claimed] = await manager.query<
          [{ changed_fields: Record<string, unknown> }[], number]
        >(
          `UPDATE workforce_configuration_versions SET applied_at=clock_timestamp()
           WHERE id=$1 AND applied_at IS NULL RETURNING changed_fields`,
          [edit.id],
        );
        if (!claimed.length) return;
        const columns = Object.keys(claimed[0].changed_fields)
          .map((column) => `"${column.replace(/"/g, '""')}"`)
          .join(',');
        await manager.query(
          `UPDATE ${configurationTables[edit.kind]} SET (${columns})=
             (SELECT ${columns} FROM jsonb_populate_record(NULL::${configurationTables[edit.kind]},$3::jsonb))
           WHERE company_id=$1 AND id=$2 ${edit.kind === 'SHIFT' ? 'AND deleted_at IS NULL' : ''}`,
          [
            edit.company_id,
            edit.configuration_id,
            JSON.stringify(claimed[0].changed_fields),
          ],
        );
      });
    }
    return due.length;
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
      // A plain "id" in ORDER BY means the text column above, where '999' > '1000'.
      `SELECT v.id::text, v.configuration FROM workforce_configuration_versions v
       WHERE v.company_id = $1 AND v.kind = $2 AND v.configuration_id = $3 AND v.effective_on <= $4::date
       ORDER BY v.effective_on DESC, v.id DESC LIMIT 1`,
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
       ORDER BY CASE WHEN $2 = 'POLICY' THEN configuration_id END ASC, effective_on DESC, version.id DESC LIMIT 1`,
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
