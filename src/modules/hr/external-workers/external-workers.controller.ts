import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { PartialType } from '@nestjs/mapped-types';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { Request } from 'express';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { Base64FileDto } from '../../files/dtos/base64-file.dto';
import { SecurityEventOutcome } from '../../security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../../security/enums/security-event-type.enum';
import { SecurityEventsService } from '../../security/security-events.service';
import { Branch } from '../branches/entities/branch.entity';
import { todayInTanzania } from '../contracts/contract-exit.service';
import { Department } from '../departments/entities/department.entity';
import { DocumentEntityTypeEnum } from '../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../documents/enums/document-module.enum';
import { HrDocumentsService } from '../documents/hr-documents.service';
import { Employee } from '../employees/entities/employee.entity';
import { HrAccessService } from '../shared/hr-access.service';
import {
  ExternalWorkerEngagement,
  ExternalWorkerType,
} from './external-worker.entity';

type ActorRequest = Request & { user: AuthenticatedUser };
const READ = 'external_workers:read';
const MANAGE = 'external_workers:manage';
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DOCUMENT_ENTITY = DocumentEntityTypeEnum.EXTERNAL_WORKER;

class CreateEngagementDto {
  @IsEnum(ExternalWorkerType)
  workerType: ExternalWorkerType;

  @IsString()
  @MaxLength(200)
  fullName: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string | null;

  @Matches(DATE_ONLY)
  @IsDateString({ strict: true })
  startDate: string;

  @IsOptional()
  @Matches(DATE_ONLY)
  @IsDateString({ strict: true })
  endDate?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  departmentId?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  supervisorId?: number | null;

  @IsString()
  @MaxLength(2500)
  relationshipBasis: string;

  @IsOptional()
  @IsString()
  @MaxLength(2500)
  paymentTerms?: string | null;
}

class UpdateEngagementDto extends PartialType(CreateEngagementDto, {
  skipNullProperties: false,
}) {
  @IsDateString()
  expectedUpdatedAt: string;

  @IsString()
  @MaxLength(500)
  reason: string;
}

class EngagementQuery {
  @IsOptional()
  @Matches(DATE_ONLY)
  @IsDateString({ strict: true })
  asOf?: string;

  @IsOptional()
  @IsEnum(ExternalWorkerType)
  workerType?: ExternalWorkerType;
}

class UploadAgreementDto {
  @IsString()
  @MaxLength(200)
  title: string;

  @Type(() => Base64FileDto)
  @ValidateNested()
  file: Base64FileDto;
}

@ApiTags('External Workers')
@ApiBearerAuth('access-token')
@Controller('external-workers')
@UseGuards(AuthGuard('jwt'), TenantGuard, PermissionsGuard)
export class ExternalWorkersController {
  constructor(
    @InjectRepository(ExternalWorkerEngagement)
    private readonly engagements: Repository<ExternalWorkerEngagement>,
    private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly documents: HrDocumentsService,
    private readonly audit: SecurityEventsService,
  ) {}

  @Get()
  @Permissions(READ)
  async list(@Req() req: ActorRequest, @Query() filter: EngagementQuery) {
    const companyId = this.company(req.user, READ);
    const asOf = filter.asOf ?? todayInTanzania();
    const records = await this.engagements.find({
      where: filter.workerType
        ? { companyId, workerType: filter.workerType }
        : { companyId },
      order: { startDate: 'DESC', id: 'DESC' },
    });
    const headcount: Partial<Record<ExternalWorkerType, number>> = {};
    for (const row of records) {
      if (row.startDate <= asOf && (!row.endDate || row.endDate >= asOf))
        headcount[row.workerType] = (headcount[row.workerType] ?? 0) + 1;
    }
    return { asOf, headcount, records };
  }

  @Post()
  @Permissions(MANAGE)
  create(@Req() req: ActorRequest, @Body() input: CreateEngagementDto) {
    const companyId = this.company(req.user, MANAGE);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(ExternalWorkerEngagement);
      const engagement = repository.create({
        ...input,
        companyId,
        createdByCompanyUserId: req.user.companyMembershipId,
      });
      await this.validate(manager, engagement);
      const saved = await repository.save(engagement);
      await this.recordAudit(manager, req.user, saved, null, null);
      return saved;
    });
  }

  @Patch(':id')
  @Permissions(MANAGE)
  update(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() input: UpdateEngagementDto,
  ) {
    const companyId = this.company(req.user, MANAGE);
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(ExternalWorkerEngagement);
      const engagement = await repository.findOne({
        where: { companyId, id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!engagement)
        throw new NotFoundException('External worker engagement not found.');
      const { expectedUpdatedAt, reason, ...changes } = input;
      if (engagement.updatedAt.getTime() !== Date.parse(expectedUpdatedAt))
        throw new ConflictException(
          'The engagement changed. Refresh it before saving.',
        );
      if (!reason.trim())
        throw new BadRequestException(
          'Enter a reason for changing the engagement.',
        );
      const previous = { ...engagement };
      Object.assign(engagement, changes);
      await this.validate(manager, engagement);
      const saved = await repository.save(engagement);
      await this.recordAudit(manager, req.user, saved, previous, reason.trim());
      return saved;
    });
  }

  @Get(':id/documents')
  @Permissions(READ)
  async listDocuments(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const companyId = this.company(req.user, READ);
    await this.requireEngagement(companyId, id);
    return this.documents.findForEntity(companyId, DOCUMENT_ENTITY, id);
  }

  @Post(':id/documents')
  @Permissions(MANAGE)
  async uploadDocument(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() input: UploadAgreementDto,
  ) {
    const companyId = this.company(req.user, MANAGE);
    await this.requireEngagement(companyId, id);
    if (!input.title.trim() || !input.file)
      throw new BadRequestException('Provide a document title and file.');
    return this.documents.upload({
      companyId,
      entityId: id,
      entityType: DOCUMENT_ENTITY,
      module: DocumentModuleEnum.CONTRACT,
      documentTypeCode: 'EXTERNAL_WORKER_AGREEMENT',
      title: input.title,
      file: input.file,
      uploadedByCompanyUserId: req.user.companyMembershipId ?? null,
      directorySegments: ['external-workers', String(companyId), String(id)],
      fileNamePrefix: 'agreement',
    });
  }

  @Get(':id/documents/:documentId')
  @Permissions(READ)
  async downloadDocument(
    @Req() req: ActorRequest,
    @Param('id', ParseIntPipe) id: number,
    @Param('documentId', ParseIntPipe) documentId: number,
  ) {
    const companyId = this.company(req.user, READ);
    await this.requireEngagement(companyId, id);
    const document = await this.documents.findOneForEntityOrFail(
      companyId,
      DOCUMENT_ENTITY,
      id,
      documentId,
    );
    const file = await this.documents.readFile(document);
    if (!file) throw new NotFoundException('Agreement file not found.');
    return new StreamableFile(file, {
      type: document.mime_type ?? 'application/octet-stream',
      disposition: 'attachment',
    });
  }

  private company(user: AuthenticatedUser, permission: string): number {
    const actor = narrowActorToPermissions(user, [permission]);
    const companyId = this.access.ensureActorCompanyId(actor);
    if (!this.access.hasCompanyScope(actor))
      throw new ForbiddenException(
        'Company-wide external worker access is required.',
      );
    return companyId;
  }

  private async requireEngagement(companyId: number, id: number) {
    if (!(await this.engagements.existsBy({ companyId, id })))
      throw new NotFoundException('External worker engagement not found.');
  }

  private async validate(
    manager: EntityManager,
    engagement: ExternalWorkerEngagement,
  ) {
    engagement.fullName = engagement.fullName.trim();
    engagement.relationshipBasis = engagement.relationshipBasis.trim();
    if (!engagement.fullName || !engagement.relationshipBasis) {
      throw new BadRequestException(
        'Enter the worker name and the facts supporting the engagement classification.',
      );
    }
    if (engagement.endDate && engagement.endDate < engagement.startDate)
      throw new BadRequestException(
        'The engagement end date must be on or after the start date.',
      );
    const company_id = engagement.companyId;
    if (
      engagement.branchId &&
      !(await manager
        .getRepository(Branch)
        .existsBy({ id: engagement.branchId, company_id }))
    )
      throw new BadRequestException('Select a branch in the active company.');
    if (engagement.departmentId) {
      const department = await manager
        .getRepository(Department)
        .findOneBy({ id: engagement.departmentId, company_id });
      if (
        !department ||
        (department.branch_id &&
          engagement.branchId &&
          department.branch_id !== engagement.branchId)
      )
        throw new BadRequestException(
          'Select a department in the active company and applicable branch.',
        );
    }
    if (
      engagement.supervisorId &&
      !(await manager
        .getRepository(Employee)
        .existsBy({ id: engagement.supervisorId, company_id }))
    )
      throw new BadRequestException(
        'Select a supervisor in the active company.',
      );
  }

  private recordAudit(
    manager: EntityManager,
    actor: AuthenticatedUser,
    engagement: ExternalWorkerEngagement,
    previous: ExternalWorkerEngagement | null,
    reason: string | null,
  ) {
    const auditFields = (record: ExternalWorkerEngagement) => ({
      worker_type: record.workerType,
      start_date: record.startDate,
      end_date: record.endDate,
      branch_id: record.branchId,
      department_id: record.departmentId,
      supervisor_id: record.supervisorId,
    });
    return this.audit.log(
      {
        eventType: previous
          ? SecurityEventType.EMPLOYEE_UPDATED
          : SecurityEventType.EMPLOYEE_CREATED,
        outcome: SecurityEventOutcome.SUCCESS,
        actor,
        companyId: engagement.companyId,
        resourceType: 'external_worker_engagement',
        resourceId: engagement.id,
        oldValues: previous ? auditFields(previous) : null,
        newValues: { ...auditFields(engagement), reason },
      },
      manager,
    );
  }
}
