import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { Workbook, type Worksheet } from 'exceljs';
import { DataSource, EntityManager } from 'typeorm';
import type { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { OrganizationsService } from '../companies/organizations.service';
import { EmployeeImportService } from '../hr/employees/import/employee-import.service';
import type { EmployeeImportPreviewRequestDto } from '../hr/employees/import/dto/employee-import-preview-request.dto';
import { FilesService } from '../files/files.service';
import { SecurityEventsService } from '../security/security-events.service';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { OrganizationPortfolioAccess } from './organization-portfolio-access.service';

type IntakeFile = { originalname: string; buffer: Buffer; size: number };
type IntakePreview = {
  intake_id: string;
  company_id: number;
  company_name: string;
  batch_id: string;
  status: string;
  rows: number;
  ready_rows: number;
  expires_at: Date | null;
};

const intakeOwner = `b.metadata->'organization_intake'->>'organization_id'=$1::int::text
    AND b.metadata->'organization_intake'->>'uploader_id'=$2::int::text`;
const intakeKey = `b.metadata->'organization_intake'->>'intake_id'=$3`;
const receiptSql = `SELECT b.metadata->'organization_intake'->>'intake_id' AS intake_id,
  b.company_id, c.name AS company_name, b.batch_id, b.status, b.total_rows AS rows, b.valid_rows AS ready_rows,
  b.preview_expires_at AS expires_at
  FROM employee_import_batches b JOIN companies c ON c.id=b.company_id AND c.organization_id=$1
  WHERE ${intakeOwner}`;

@Injectable()
export class OrganizationEmployeeIntake {
  private readonly logger = new Logger(OrganizationEmployeeIntake.name);

  constructor(
    private readonly db: DataSource,
    private readonly access: OrganizationPortfolioAccess,
    private readonly organizations: OrganizationsService,
    private readonly imports: EmployeeImportService,
    private readonly files: FilesService,
    private readonly config: ConfigService,
    private readonly events: SecurityEventsService,
  ) {}

  async preview(
    organizationId: number,
    actor: AuthenticatedUser,
    file: IntakeFile | undefined,
    dto: EmployeeImportPreviewRequestDto,
    requestId: string | undefined,
    context: AuditRequestContext,
  ) {
    if (
      !requestId ||
      !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(
        requestId,
      )
    ) {
      throw new BadRequestException(
        'Provide a UUID in the Idempotency-Key header.',
      );
    }
    const intakeId = requestId.toLowerCase();
    const workbook = await this.partition(file);
    const requestHash = createHash('sha256')
      .update(file!.buffer)
      .update(JSON.stringify(dto))
      .digest('hex');
    const sourcePaths: string[] = [];
    try {
      return await this.db.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `org-intake:${organizationId}:${actor.id}:${intakeId}`,
        ]);
        await this.organizations.authorize(
          actor,
          organizationId,
          'central-hr',
          manager,
        );
        const roster = await this.organizations.listCompanies(
          actor,
          organizationId,
          manager,
          'central-hr',
        );
        const routes = Array.from(workbook.groups, ([slug, rows]) => ({
          slug,
          rows,
          company: roster.find((candidate) => candidate.slug === slug),
        }));
        if (routes.some(({ company }) => !company))
          throw new BadRequestException(
            'Every company slug must refer to an authorized company in this organization. No previews were created.',
          );
        const companyIds = routes.map(({ company }) => company!.id);
        const local = await this.access.require(
          manager,
          organizationId,
          actor,
          companyIds,
          'IMPORT',
        );
        const keyParams = [organizationId, actor.id, intakeId];
        const previous = await manager.query<
          { company_id: number; request_hash: string }[]
        >(
          `SELECT b.company_id, b.metadata->'organization_intake'->>'request_hash' AS request_hash
           FROM employee_import_batches b WHERE ${intakeOwner} AND ${intakeKey}`,
          keyParams,
        );
        if (previous.length) {
          if (previous.some((row) => row.request_hash !== requestHash))
            throw new ConflictException(
              'This upload reference already belongs to a different file or import selection.',
            );
          if (
            previous.length !== companyIds.length ||
            previous.some(({ company_id }) => !companyIds.includes(company_id))
          ) {
            throw new ConflictException(
              'The original upload routes have changed. Start a new upload.',
            );
          }
          return {
            intake_id: intakeId,
            previews: await manager.query<IntakePreview[]>(
              `${receiptSql} AND ${intakeKey} ORDER BY b.id`,
              keyParams,
            ),
          };
        }

        const previews: IntakePreview[] = [];
        for (const { company, rows } of routes) {
          const id = company!.id;
          const book = new Workbook();
          const sheet = book.addWorksheet('Employees');
          sheet.addRow(workbook.headers);
          sheet.addRows(rows);
          book.addWorksheet('Import company').addRow(['Company ID', id]);
          const buffer = Buffer.from(await book.xlsx.writeBuffer());
          const result = await this.imports.previewImport(
            id,
            {
              originalname: `organization-intake-${id}.xlsx`,
              size: buffer.length,
              buffer,
              mimetype:
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            },
            dto,
            local.get(id)!,
            { manager, sourcePaths, organizationId, intakeId, requestHash },
          );
          previews.push({
            intake_id: intakeId,
            company_id: id,
            company_name: company!.name,
            batch_id: result.batchId,
            status: result.status,
            rows: result.totalRows,
            ready_rows: result.rowsReadyForImport,
            expires_at: result.previewExpiresAt,
          });
        }
        await this.events.log(
          {
            eventType: SecurityEventType.ORGANIZATION_EMPLOYEE_IMPORT_ROUTED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor: {
              ...actor,
              companyId: undefined,
              companyMembershipId: undefined,
            },
            companyId: null,
            resourceType: 'organization_employee_intake',
            resourceId: intakeId,
            context,
            reason: dto.import_reason,
            newValues: {
              organization_id: organizationId,
              counts: previews.map((row) => ({
                company_id: row.company_id,
                rows: row.rows,
              })),
            },
          },
          manager,
        );
        return { intake_id: intakeId, previews };
      });
    } catch (error) {
      const cleanup = await Promise.allSettled(
        sourcePaths.map((path) => this.files.removeManagedFile(path)),
      );
      if (cleanup.some((result) => result.status === 'rejected'))
        this.logger.error(
          'An uncommitted intake source file could not be cleaned up.',
        );
      throw error;
    }
  }

  history(organizationId: number, actor: AuthenticatedUser) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await this.organizations.authorize(
        actor,
        organizationId,
        'central-hr',
        manager,
      );
      const roster = await this.organizations.listCompanies(
        actor,
        organizationId,
        manager,
        'central-hr',
      );
      const local = await this.access.memberships(
        manager,
        actor,
        roster.map(({ id }) => id),
      );
      const ids = [...local.entries()]
        .filter(([, member]) => {
          try {
            this.access.requireLocal(member, 'IMPORT', 'preview');
            return true;
          } catch (error) {
            if (!(error instanceof ForbiddenException)) throw error;
            return false;
          }
        })
        .map(([id]) => id);
      return this.historyRows(manager, organizationId, actor.id, ids);
    });
  }

  private async historyRows(
    manager: EntityManager,
    organizationId: number,
    userId: number,
    ids: number[],
  ) {
    return manager.query<IntakePreview[]>(
      `${receiptSql} AND b.company_id=ANY($3::int[]) ORDER BY b.id DESC LIMIT 100`,
      [organizationId, userId, ids],
    );
  }

  private async partition(file: IntakeFile | undefined) {
    const maxBytes =
      this.config.get<number>('EMPLOYEE_IMPORT_MAX_FILE_SIZE_BYTES') ??
      10 * 1024 * 1024;
    if (
      !file?.buffer?.length ||
      !file.originalname.toLowerCase().endsWith('.csv') ||
      file.size > maxBytes
    ) {
      throw new BadRequestException(
        'Upload a CSV within the employee import file size limit.',
      );
    }
    let sheet: Worksheet;
    try {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(
        file.buffer,
      );
      if (content.includes('\0')) throw new Error('Binary input');
      sheet = await new Workbook().csv.read(Readable.from([content]), {
        map: (value: string) => value,
      });
    } catch {
      throw new BadRequestException('Upload a valid UTF-8 CSV.');
    }
    const header = sheet.getRow(1);
    const columns = Array.from({ length: header.cellCount }, (_, index) =>
      header.getCell(index + 1).text.trim(),
    );
    const normalized = columns.map((column) =>
      column.toLowerCase().replace(/[ -]+/g, '_'),
    );
    const routeColumn = normalized.indexOf('company_slug');
    if (
      routeColumn < 0 ||
      normalized.lastIndexOf('company_slug') !== routeColumn ||
      normalized.includes('company_id') ||
      normalized.includes('company')
    ) {
      throw new BadRequestException(
        'Provide exactly one company_slug column and remove other company routing columns.',
      );
    }
    const headers = columns.filter((_, index) => index !== routeColumn);
    if (!headers.length)
      throw new BadRequestException(
        'Include the normal employee import columns.',
      );
    const groups = new Map<string, string[][]>();
    let count = 0;
    const limit = this.config.get<number>('EMPLOYEE_IMPORT_MAX_ROWS') ?? 1000;
    sheet.eachRow((row, index) => {
      if (index === 1) return;
      const cells = Array.from(
        { length: row.cellCount },
        (_, column) => row.getCell(column + 1).text,
      );
      if (!cells.some((cell) => cell.trim())) return;
      if (cells.slice(columns.length).some((cell) => cell.trim()))
        throw new BadRequestException(
          `Row ${index} has data beyond the header.`,
        );
      if (++count > limit)
        throw new BadRequestException(
          `The employee import limit is ${limit} rows per upload.`,
        );
      const slug = cells[routeColumn]?.trim().toLowerCase();
      if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
        throw new BadRequestException(
          `Row ${index} needs a valid company slug.`,
        );
      const rows = groups.get(slug) ?? [];
      rows.push(
        columns.flatMap((_, column) =>
          column === routeColumn ? [] : [cells[column] ?? ''],
        ),
      );
      groups.set(slug, rows);
    });
    if (!groups.size)
      throw new BadRequestException('Add at least one employee row.');
    return { headers, groups };
  }
}
