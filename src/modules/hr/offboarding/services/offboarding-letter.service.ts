import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { FilesService } from '../../../files/files.service';
import { HR_PRIVATE_DOCUMENT_MIME_TYPES } from '../../../files/file-policy';
import { Document } from '../../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../../documents/enums/document-module.enum';
import {
  renderSystemLetterPdf,
  systemLetterDate,
} from '../../letters/system-letter-pdf';
import { OffboardingRequest } from '../entities/offboarding-request.entity';
import { OffboardingLetterTypeEnum } from '../enums/offboarding-letter-type.enum';

const LETTER_DOCUMENT_TYPES: Record<OffboardingLetterTypeEnum, string> = {
  [OffboardingLetterTypeEnum.RELIEVING]: 'RELIEVING_LETTER',
  [OffboardingLetterTypeEnum.SERVICE]: 'SERVICE_LETTER',
};

const LETTER_TITLES: Record<OffboardingLetterTypeEnum, string> = {
  [OffboardingLetterTypeEnum.RELIEVING]: 'Relieving Letter',
  [OffboardingLetterTypeEnum.SERVICE]: 'Certificate of Service',
};

@Injectable()
export class OffboardingLetterService {
  constructor(
    @InjectRepository(OffboardingRequest)
    private readonly requestRepository: Repository<OffboardingRequest>,
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    private readonly filesService: FilesService,
  ) {}

  private getRequestRepository(
    manager?: EntityManager,
  ): Repository<OffboardingRequest> {
    return manager?.getRepository(OffboardingRequest) ?? this.requestRepository;
  }

  private getDocumentRepository(manager?: EntityManager): Repository<Document> {
    return manager?.getRepository(Document) ?? this.documentRepository;
  }

  private renderPdf(input: {
    company: { name: string; metadata?: unknown } | null;
    companyName: string;
    letterType: OffboardingLetterTypeEnum;
    referenceNo: string;
    firstName: string;
    employeeName: string;
    employeeNumber: string;
    position: string | null;
    department: string | null;
    hireDate: string | null;
    lastWorkingDate: string;
  }): Promise<Buffer> {
    const role = [
      input.position ? `as ${input.position}` : null,
      input.department ? `in the ${input.department} department` : null,
    ]
      .filter(Boolean)
      .join(' ');
    const last = `**${systemLetterDate(input.lastWorkingDate)}**`;
    const relieving = input.letterType === OffboardingLetterTypeEnum.RELIEVING;
    const body = relieving
      ? [
          `This is to confirm that you have been relieved of your duties${role ? ` ${role}` : ''} with effect from the close of business on ${last}. All handover formalities have been completed as part of the offboarding process (${input.referenceNo}).`,
          `We thank you for your contribution to ${input.companyName} and wish you every success in the future.`,
        ]
      : [
          `This is to certify that **${input.employeeName}** (Employee No. ${input.employeeNumber}) was employed by ${input.companyName}${input.hireDate ? ` from **${systemLetterDate(input.hireDate)}**` : ''} to ${last}${role ? `, serving ${role}` : ''}.`,
          'LAIF. 10 · Employment and Labour Relations (General) Regulations, 2017, regulation 17',
          'Signatory name: ____________________   Signature: ____________________',
          'Designation: ____________________   Date: ____________________',
          'Employer’s seal or stamp: ____________________',
        ];
    return renderSystemLetterPdf(
      {
        company: input.company,
        referenceNo: input.referenceNo,
        letterTypeLabel: LETTER_TITLES[input.letterType],
        recipient: {
          name: input.employeeName,
          employeeNo: input.employeeNumber,
        },
        salutation: relieving
          ? `Dear ${input.firstName || input.employeeName},`
          : 'To whom it may concern,',
        subject: relieving ? 'Relieving letter' : 'Certificate of service',
        body: body.join('\n\n'),
        closing: relieving ? 'Yours sincerely,' : 'Yours faithfully,',
      },
      this.filesService,
    );
  }

  async isLetterGenerated(
    offboardingRequestId: number,
    letterType: OffboardingLetterTypeEnum,
    manager?: EntityManager,
  ): Promise<boolean> {
    const existing = await this.getDocumentRepository(manager).findOne({
      where: {
        entity_type: DocumentEntityTypeEnum.OFFBOARDING_REQUEST,
        entity_id: offboardingRequestId,
        document_type: LETTER_DOCUMENT_TYPES[letterType],
      },
    });
    return Boolean(existing);
  }

  async generateAndStore(
    companyId: number,
    offboardingRequestId: number,
    letterType: OffboardingLetterTypeEnum,
    manager?: EntityManager,
  ): Promise<Document> {
    const request = await this.getRequestRepository(manager).findOne({
      where: { id: offboardingRequestId, company_id: companyId },
      relations: {
        employee: {
          primary_department: true,
          primary_position: true,
        },
        company: true,
      },
    });

    if (!request) {
      throw new NotFoundException('Offboarding request not found');
    }

    const employee = request.employee;
    const employeeName = `${employee.first_name} ${employee.last_name}`.trim();
    const companyName = request.company?.name ?? 'the company';

    const pdfBuffer = await this.renderPdf({
      company: request.company ?? null,
      companyName,
      letterType,
      referenceNo: request.offboarding_code,
      firstName: employee.first_name?.trim() ?? '',
      employeeName,
      employeeNumber: employee.employee_no,
      position: employee.primary_position?.name ?? null,
      department: employee.primary_department?.name ?? null,
      hireDate: employee.hire_date ?? null,
      lastWorkingDate: request.last_working_date,
    });

    const storedFile = await this.filesService.savePrivateBufferFile({
      buffer: pdfBuffer,
      fileName: `${LETTER_DOCUMENT_TYPES[letterType].toLowerCase()}.pdf`,
      mimeType: 'application/pdf',
      directorySegments: ['documents', 'offboarding', `company-${companyId}`],
      fileNamePrefix: `offboarding-${offboardingRequestId}-${letterType.toLowerCase()}`,
      allowedMimeTypes: [...HR_PRIVATE_DOCUMENT_MIME_TYPES, 'application/pdf'],
    });

    return this.getDocumentRepository(manager).save(
      this.getDocumentRepository(manager).create({
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.OFFBOARDING_REQUEST,
        entity_id: offboardingRequestId,
        module: DocumentModuleEnum.OFFBOARDING,
        document_type: LETTER_DOCUMENT_TYPES[letterType],
        title: LETTER_TITLES[letterType],
        description: `Auto-generated ${LETTER_TITLES[letterType].toLowerCase()} for ${employeeName}`,
        file_name: storedFile.storedFileName,
        original_file_name: storedFile.originalFileName,
        mime_type: storedFile.mimeType,
        file_extension: storedFile.fileExtension,
        file_size: String(storedFile.fileSize),
        file_path: storedFile.publicPath,
        uploaded_by_company_user_id: null,
        expiry_date: null,
      }),
    );
  }
}
