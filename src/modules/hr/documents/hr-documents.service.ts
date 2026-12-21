import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { FilesService } from '../../files/files.service';
import {
  HR_PRIVATE_DOCUMENT_MAX_BYTES,
  HR_PRIVATE_DOCUMENT_MIME_TYPES,
} from '../../files/file-policy';
import { Document } from './entities/document.entity';
import { DocumentEntityTypeEnum } from './enums/document-entity-type.enum';
import { DocumentModuleEnum } from './enums/document-module.enum';
import { Base64FileDto } from '../../files/dtos/base64-file.dto';

export interface UploadDocumentInput {
  companyId: number;
  entityType: DocumentEntityTypeEnum;
  entityId: number;
  module: DocumentModuleEnum;
  documentTypeCode?: string | null;
  title: string;
  description?: string | null;
  expiryDate?: Date | null;
  file: Base64FileDto;
  uploadedByCompanyUserId: number | null;
  directorySegments: string[];
  fileNamePrefix: string;
}

@Injectable()
export class HrDocumentsService {
  constructor(
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    private readonly filesService: FilesService,
  ) {}

  private map(document: Document) {
    return {
      id: document.id,
      entity_type: document.entity_type,
      entity_id: document.entity_id,
      module: document.module,
      document_type: document.document_type,
      title: document.title,
      description: document.description,
      original_file_name: document.original_file_name,
      mime_type: document.mime_type,
      file_size: document.file_size,
      is_verified: document.is_verified,
      verified_at: document.verified_at,
      expiry_date: document.expiry_date,
      created_at: document.created_at,
      is_employee_letter: !!document.metadata?.letter_id,
    };
  }

  async findForEntity(
    companyId: number,
    entityType: DocumentEntityTypeEnum,
    entityId: number,
  ) {
    if (entityType === DocumentEntityTypeEnum.EMPLOYEE) {
      const documents = await this.employeeDocumentsQuery(companyId, entityId)
        .orderBy('document.created_at', 'DESC')
        .getMany();
      return documents.map((document) => this.map(document));
    }
    const documents = await this.documentRepository.find({
      where: {
        company_id: companyId,
        entity_type: entityType,
        entity_id: entityId,
      },
      order: { created_at: 'DESC' },
    });

    return documents.map((document) => this.map(document));
  }

  async findOneForEntityOrFail(
    companyId: number,
    entityType: DocumentEntityTypeEnum,
    entityId: number,
    documentId: number,
  ): Promise<Document> {
    const document =
      entityType === DocumentEntityTypeEnum.EMPLOYEE
        ? await this.employeeDocumentsQuery(companyId, entityId)
            .andWhere('document.id = :documentId', { documentId })
            .getOne()
        : await this.documentRepository.findOne({
            where: {
              id: documentId,
              company_id: companyId,
              entity_type: entityType,
              entity_id: entityId,
            },
          });

    if (!document) {
      throw new NotFoundException('Document not found');
    }

    return document;
  }

  /** Include issued letters stored under a probation case without copying files. */
  private employeeDocumentsQuery(companyId: number, employeeId: number) {
    return this.documentRepository
      .createQueryBuilder('document')
      .where('document.company_id = :companyId', { companyId })
      .andWhere(
        `((document.entity_type = :employeeType AND document.entity_id = :employeeId
           AND document.metadata->>'letter_id' IS NULL)
          OR document.id IN (
            SELECT letter.document_id FROM employee_letters letter
             WHERE letter.company_id = :companyId AND letter.employee_id = :employeeId
               AND letter.status = 'ISSUED' AND letter.document_id IS NOT NULL
          ))`,
        { employeeType: DocumentEntityTypeEnum.EMPLOYEE, employeeId },
      );
  }

  async upload(input: UploadDocumentInput, manager?: EntityManager) {
    const storedFile = await this.filesService.savePrivateBase64File(
      input.file,
      {
        directorySegments: input.directorySegments,
        fileNamePrefix: input.fileNamePrefix,
        allowedMimeTypes: [...HR_PRIVATE_DOCUMENT_MIME_TYPES],
        maxFileSizeBytes: HR_PRIVATE_DOCUMENT_MAX_BYTES,
        validateFileSignature: true,
      },
    );

    const repository =
      manager?.getRepository(Document) ?? this.documentRepository;
    const document = await repository.save(
      repository.create({
        company_id: input.companyId,
        entity_type: input.entityType,
        entity_id: input.entityId,
        module: input.module,
        document_type: input.documentTypeCode ?? null,
        title: input.title.trim(),
        description: input.description?.trim() ?? null,
        file_name: storedFile.storedFileName,
        original_file_name: storedFile.originalFileName,
        mime_type: storedFile.mimeType,
        file_extension: storedFile.fileExtension,
        file_size: String(storedFile.fileSize),
        file_path: storedFile.publicPath,
        is_verified: false,
        uploaded_by_company_user_id: input.uploadedByCompanyUserId,
        expiry_date: input.expiryDate ?? null,
      }),
    );

    return this.map(document);
  }

  async getComplianceSummaryForEmployee(companyId: number, employeeId: number) {
    const documents = await this.documentRepository.find({
      where: {
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.EMPLOYEE,
        entity_id: employeeId,
      },
    });

    const now = new Date();

    return {
      total_documents: documents.length,
      verified_documents: documents.filter((document) => document.is_verified)
        .length,
      pending_verification: documents.filter(
        (document) => !document.is_verified,
      ).length,
      expired_documents: documents.filter(
        (document) => document.expiry_date && document.expiry_date < now,
      ).length,
    };
  }

  /**
   * Read the actual stored bytes for download endpoints. Callers are
   * responsible for authorization (company/entity ownership) before calling
   * this — this method only resolves the file, it doesn't check access.
   */
  async readFile(document: Document): Promise<Buffer | null> {
    return this.filesService.readManagedFile(document.file_path);
  }

  async purgeForEntity(
    companyId: number,
    entityType: DocumentEntityTypeEnum,
    entityId: number,
    manager?: EntityManager,
  ): Promise<number> {
    const repository =
      manager?.getRepository(Document) ?? this.documentRepository;
    const documents = await repository.find({
      where: {
        company_id: companyId,
        entity_type: entityType,
        entity_id: entityId,
      },
    });
    for (const document of documents) {
      await this.filesService.removeManagedFile(document.file_path);
      await repository.delete(document.id);
    }
    return documents.length;
  }

  async purgeDocumentForEntity(
    companyId: number,
    entityType: DocumentEntityTypeEnum,
    entityId: number,
    documentId: number,
  ): Promise<boolean> {
    const document = await this.documentRepository.findOne({
      where: {
        id: documentId,
        company_id: companyId,
        entity_type: entityType,
        entity_id: entityId,
      },
    });
    if (!document) return false;
    await this.filesService.removeManagedFile(document.file_path);
    await this.documentRepository.delete(document.id);
    return true;
  }

  assertCanAccessDocumentOrFail(
    actor: AuthenticatedUser,
    document: Document,
  ): void {
    if (!actor.companyId || document.company_id !== actor.companyId) {
      throw new NotFoundException('Document not found');
    }
  }
}
