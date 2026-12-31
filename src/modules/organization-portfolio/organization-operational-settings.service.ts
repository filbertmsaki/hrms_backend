import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { companyPermissionDecision } from '../../common/authorization/company-action-authorization';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { OrganizationsService } from '../companies/organizations.service';
import { EmployeeNumberService } from '../hr/employees/employee-number.service';
import {
  HR_RECORD_SETTINGS_PERMISSION,
  LeaveHrRecordingSettingsService,
} from '../hr/leave/services/leave-hr-recording-settings.service';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventsService } from '../security/security-events.service';
import type {
  CompanyOperationalBatchDto,
  CompanyOperationalSettingsDto,
  OperationalDefaultsDto,
  PublishOperationalDefaultsDto,
} from './organization-operational-settings.dto';
import { OrganizationPortfolioAccess } from './organization-portfolio-access.service';

const grants = {
  employee_number_prefix: 'employee_numbering:update',
  attendance_queue_retention_days: 'attendance_processing:update',
  allow_hr_own_leave: HR_RECORD_SETTINGS_PERMISSION,
} as const;
type Key = keyof typeof grants;
type CurrentValues = Partial<Record<Key, string | number | boolean | null>>;
type PreviewRow = {
  company_slug: string;
  company_name: string;
  settings: CompanyOperationalSettingsDto;
  expected: CurrentValues;
};
type Defaults = {
  revision: number;
  settings: OperationalDefaultsDto;
  approval_reference: string | null;
};

@Injectable()
export class OrganizationOperationalSettings {
  constructor(
    private readonly db: DataSource,
    private readonly organizations: OrganizationsService,
    private readonly access: OrganizationPortfolioAccess,
    private readonly numbering: EmployeeNumberService,
    private readonly leave: LeaveHrRecordingSettingsService,
    private readonly events: SecurityEventsService,
  ) {}

  defaults(id: number, actor: AuthenticatedUser, manage: boolean) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await this.organizations.authorize(
        actor,
        id,
        manage ? 'management' : 'central-hr',
        manager,
      );
      return this.readDefaults(manager, id);
    });
  }

  publish(
    id: number,
    actor: AuthenticatedUser,
    dto: PublishOperationalDefaultsDto,
    context: AuditRequestContext,
  ) {
    return this.db.transaction(async (manager) => {
      await this.lockOrganization(manager, id);
      await this.organizations.authorize(actor, id, 'management', manager);
      const before = await this.readDefaults(manager, id);
      if (before.revision !== dto.revision)
        throw new ConflictException(
          'The shared settings have changed. Reload before publishing.',
        );
      const next = {
        revision: before.revision + 1,
        settings: dto.settings,
        approval_reference: dto.approval_reference,
      };
      await manager.query(
        `UPDATE organizations SET updated_at=clock_timestamp(), metadata=
           (CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END)
           || jsonb_build_object('sharedOperationalSettings', $2::jsonb) WHERE id=$1`,
        [id, JSON.stringify(next)],
      );
      await this.events.log(
        {
          eventType:
            SecurityEventType.ORGANIZATION_OPERATIONAL_SETTINGS_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: {
            ...actor,
            companyId: undefined,
            companyMembershipId: undefined,
          },
          resourceType: 'organization_operational_defaults',
          resourceId: id,
          oldValues: before,
          newValues: next,
          context,
        },
        manager,
      );
      return next;
    });
  }

  preview(
    id: number,
    actor: AuthenticatedUser,
    dto: CompanyOperationalBatchDto,
  ) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      const entries = await this.resolve(manager, id, actor, dto);
      await this.validateDefaults(manager, id, dto);
      const rows: PreviewRow[] = [];
      for (const entry of entries) {
        rows.push({
          company_slug: entry.company.slug,
          company_name: entry.company.name,
          settings: entry.settings,
          expected: await this.current(manager, entry.company.id, entry.keys),
        });
      }
      return { rows };
    });
  }

  apply(
    id: number,
    actor: AuthenticatedUser,
    dto: CompanyOperationalBatchDto,
    context: AuditRequestContext,
  ) {
    if (!dto.approval_reference)
      throw new BadRequestException('An approval reference is required.');
    return this.db.transaction(async (manager) => {
      await this.lockOrganization(manager, id);
      const entries = await this.resolve(manager, id, actor, dto);
      await this.validateDefaults(manager, id, dto);
      for (const { company } of entries) {
        const [current] = await manager.query<{ id: number }[]>(
          "SELECT id FROM companies WHERE id=$1 AND organization_id=$2 AND status='active' FOR UPDATE",
          [company.id, id],
        );
        if (!current)
          throw new ConflictException(
            'A target company has changed. Preview the import again.',
          );
      }
      let changedCompanies = 0;
      for (const entry of entries) {
        const { company, settings, keys, local, expected } = entry;
        const before = await this.current(manager, company.id, keys);
        if (!expected || keys.some((key) => expected[key] !== before[key])) {
          throw new ConflictException(
            `Settings for ${company.name} have changed. Preview the import again.`,
          );
        }
        const changed = keys.filter((key) => before[key] !== settings[key]);
        if (!changed.length) continue;

        if (
          settings.employee_number_prefix !== undefined &&
          changed.includes('employee_number_prefix')
        ) {
          await this.numbering.configure(
            company.id,
            { prefix: settings.employee_number_prefix },
            local,
            context,
            manager,
            expected.employee_number_prefix,
          );
        }
        if (
          settings.allow_hr_own_leave !== undefined &&
          changed.includes('allow_hr_own_leave')
        ) {
          await this.leave.updateInTransaction(
            manager,
            company.id,
            settings.allow_hr_own_leave,
            local,
            expected.allow_hr_own_leave,
          );
        }
        if (
          settings.attendance_queue_retention_days !== undefined &&
          changed.includes('attendance_queue_retention_days')
        ) {
          await manager.query(
            `UPDATE companies SET updated_at=clock_timestamp(), metadata=
              ((CASE WHEN jsonb_typeof(metadata::jsonb)='object' THEN metadata::jsonb ELSE '{}'::jsonb END)
                || jsonb_build_object('attendance_cleanup',
                  (CASE WHEN jsonb_typeof(metadata::jsonb->'attendance_cleanup')='object'
                         THEN metadata::jsonb->'attendance_cleanup' ELSE '{}'::jsonb END)
                  || jsonb_build_object('queueRetentionDays', $2::int,
                    'configuredAt', to_jsonb(clock_timestamp()))))::json WHERE id=$1`,
            [company.id, settings.attendance_queue_retention_days],
          );
        }
        await this.events.log(
          {
            eventType:
              SecurityEventType.ORGANIZATION_OPERATIONAL_SETTINGS_UPDATED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor: local,
            companyId: company.id,
            resourceType: 'company_operational_settings',
            resourceId: company.id,
            oldValues: before,
            newValues: { ...settings },
            metadata: {
              organization_id: id,
              approval_reference: dto.approval_reference,
              defaults_revision: dto.defaults_revision,
              changed,
            },
            context,
          },
          manager,
        );
        changedCompanies += 1;
      }
      return { changed_companies: changedCompanies };
    });
  }

  private async resolve(
    manager: EntityManager,
    id: number,
    actor: AuthenticatedUser,
    dto: CompanyOperationalBatchDto,
  ) {
    await this.organizations.authorize(actor, id, 'central-hr', manager);
    const roster = new Map(
      (
        await this.organizations.listCompanies(actor, id, manager, 'central-hr')
      ).map((company) => [company.slug, company]),
    );
    const rows = dto.rows.map((row) => {
      const company = roster.get(row.company_slug);
      if (!company)
        throw new ForbiddenException(
          'One or more target companies are outside your appointment.',
        );
      const settings: CompanyOperationalSettingsDto = {
        ...row.settings,
        ...(row.settings.employee_number_prefix && {
          employee_number_prefix:
            row.settings.employee_number_prefix.toUpperCase(),
        }),
      };
      const keys = (Object.keys(grants) as Key[]).filter(
        (key) => settings[key] !== undefined,
      );
      if (!keys.length)
        throw new BadRequestException(
          'Every company needs at least one setting to review.',
        );
      return { ...row, company, settings, keys };
    });
    if (new Set(rows.map(({ company }) => company.id)).size !== rows.length) {
      throw new BadRequestException(
        'Provide a single configuration row per company.',
      );
    }
    const locals = await this.access.memberships(
      manager,
      actor,
      rows.map(({ company }) => company.id),
    );
    return rows
      .sort((a, b) => a.company.id - b.company.id)
      .map((row) => {
        const local = locals.get(row.company.id);
        if (!local)
          throw new ForbiddenException(
            'An active local company membership is required.',
          );
        companyPermissionDecision(
          local,
          row.keys.map((key) => [grants[key]]),
          'company',
        );
        return { ...row, local };
      });
  }

  private async current(
    manager: EntityManager,
    companyId: number,
    keys: Key[],
  ) {
    const values: CurrentValues = {};
    if (keys.includes('employee_number_prefix')) {
      values.employee_number_prefix = (
        await this.numbering.getConfiguration(companyId, undefined, manager)
      ).prefix;
    }
    if (keys.includes('allow_hr_own_leave')) {
      values.allow_hr_own_leave = await this.leave.ownLeaveAllowed(
        manager,
        companyId,
      );
    }
    if (keys.includes('attendance_queue_retention_days')) {
      const [row] = await manager.query<{ days: unknown }[]>(
        "SELECT metadata::jsonb->'attendance_cleanup'->'queueRetentionDays' AS days FROM companies WHERE id=$1",
        [companyId],
      );
      const days = row?.days;
      values.attendance_queue_retention_days =
        typeof days === 'number' &&
        Number.isInteger(days) &&
        days >= 7 &&
        days <= 3650
          ? days
          : 30;
    }
    return values;
  }

  private async validateDefaults(
    manager: EntityManager,
    id: number,
    dto: CompanyOperationalBatchDto,
  ) {
    if (dto.defaults_revision === undefined) return;
    const defaults = await this.readDefaults(manager, id);
    if (
      dto.defaults_revision !== defaults.revision ||
      dto.rows.some(
        ({ settings }) =>
          settings.employee_number_prefix !== undefined ||
          settings.allow_hr_own_leave !==
            defaults.settings.allow_hr_own_leave ||
          settings.attendance_queue_retention_days !==
            defaults.settings.attendance_queue_retention_days,
      )
    ) {
      throw new ConflictException(
        'The shared settings have changed. Preview the current version.',
      );
    }
  }

  private async readDefaults(
    manager: EntityManager,
    id: number,
  ): Promise<Defaults> {
    const [row] = await manager.query<{ defaults: Defaults | null }[]>(
      "SELECT metadata->'sharedOperationalSettings' AS defaults FROM organizations WHERE id=$1",
      [id],
    );
    return (
      row?.defaults ?? { revision: 0, settings: {}, approval_reference: null }
    );
  }

  private async lockOrganization(manager: EntityManager, id: number) {
    const [organization] = await manager.query<{ status: string }[]>(
      'SELECT status FROM organizations WHERE id=$1 FOR UPDATE',
      [id],
    );
    if (organization?.status !== 'active')
      throw new ForbiddenException('An active organization is required.');
  }
}
