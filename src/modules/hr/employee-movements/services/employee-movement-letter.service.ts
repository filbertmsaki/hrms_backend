import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { FilesService } from '../../../files/files.service';
import { HR_PRIVATE_DOCUMENT_MIME_TYPES } from '../../../files/file-policy';
import { Document } from '../../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../../documents/enums/document-module.enum';
import { Branch } from '../../branches/entities/branch.entity';
import { CostCenter } from '../../cost-centers/entities/cost-center.entity';
import { Department } from '../../departments/entities/department.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { EmployeeGrade } from '../../grades/entities/employee-grade.entity';
import { humanizeEnum } from '../../letters/letter-rules';
import {
  renderSystemLetterPdf,
  systemLetterDate,
} from '../../letters/system-letter-pdf';
import { Position } from '../../positions/entities/position.entity';
import { EmployeeMovementChange } from '../entities/employee-movement-change.entity';
import { EmployeeMovement } from '../entities/employee-movement.entity';
import { EmployeeMovementFieldEnum } from '../enums/employee-movement-field.enum';
import { EmployeeMovementLetterTypeEnum } from '../enums/employee-movement-letter-type.enum';

const LETTER_DOCUMENT_TYPES: Record<EmployeeMovementLetterTypeEnum, string> = {
  [EmployeeMovementLetterTypeEnum.TRANSFER]: 'MOVEMENT_TRANSFER_LETTER',
  [EmployeeMovementLetterTypeEnum.PROMOTION]: 'MOVEMENT_PROMOTION_LETTER',
  [EmployeeMovementLetterTypeEnum.DEMOTION]: 'MOVEMENT_DEMOTION_LETTER',
  [EmployeeMovementLetterTypeEnum.POSITION_CHANGE]:
    'MOVEMENT_POSITION_CHANGE_LETTER',
  [EmployeeMovementLetterTypeEnum.SALARY_REVISION]:
    'MOVEMENT_SALARY_REVISION_LETTER',
  [EmployeeMovementLetterTypeEnum.GENERIC]: 'MOVEMENT_GENERIC_LETTER',
};

const LETTER_SUBJECTS: Record<EmployeeMovementLetterTypeEnum, string> = {
  [EmployeeMovementLetterTypeEnum.TRANSFER]: 'Notice of transfer',
  [EmployeeMovementLetterTypeEnum.PROMOTION]: 'Promotion',
  [EmployeeMovementLetterTypeEnum.DEMOTION]: 'Change of role',
  [EmployeeMovementLetterTypeEnum.POSITION_CHANGE]: 'Change of position',
  [EmployeeMovementLetterTypeEnum.SALARY_REVISION]: 'Revision of remuneration',
  [EmployeeMovementLetterTypeEnum.GENERIC]: 'Change to your employment',
};

const FIELD_LABELS: Record<EmployeeMovementFieldEnum, string> = {
  [EmployeeMovementFieldEnum.BRANCH]: 'Branch',
  [EmployeeMovementFieldEnum.DEPARTMENT]: 'Department',
  [EmployeeMovementFieldEnum.POSITION]: 'Position',
  [EmployeeMovementFieldEnum.GRADE]: 'Grade',
  [EmployeeMovementFieldEnum.COST_CENTER]: 'Cost centre',
  [EmployeeMovementFieldEnum.REPORTING_MANAGER]: 'Reporting manager',
  [EmployeeMovementFieldEnum.EMPLOYMENT_TYPE]: 'Employment type',
  [EmployeeMovementFieldEnum.BASE_SALARY]: 'Basic salary',
};

const LETTER_TITLES: Record<EmployeeMovementLetterTypeEnum, string> = {
  [EmployeeMovementLetterTypeEnum.TRANSFER]: 'Transfer Letter',
  [EmployeeMovementLetterTypeEnum.PROMOTION]: 'Promotion Letter',
  [EmployeeMovementLetterTypeEnum.DEMOTION]: 'Demotion Letter',
  [EmployeeMovementLetterTypeEnum.POSITION_CHANGE]: 'Position Change Letter',
  [EmployeeMovementLetterTypeEnum.SALARY_REVISION]: 'Salary Revision Letter',
  [EmployeeMovementLetterTypeEnum.GENERIC]: 'Movement Notification Letter',
};

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

@Injectable()
export class EmployeeMovementLetterService {
  constructor(
    @InjectRepository(EmployeeMovement)
    private readonly movementRepository: Repository<EmployeeMovement>,
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    private readonly filesService: FilesService,
  ) {}

  private getMovementRepository(
    manager?: EntityManager,
  ): Repository<EmployeeMovement> {
    return manager?.getRepository(EmployeeMovement) ?? this.movementRepository;
  }

  private getDocumentRepository(manager?: EntityManager): Repository<Document> {
    return manager?.getRepository(Document) ?? this.documentRepository;
  }

  /**
   * "From → to" lines for the letter. Salary changes are left out: these
   * PDFs are stored as movement documents that people without salary
   * access may open.
   */
  private async describeChanges(
    manager: EntityManager,
    companyId: number,
    changes: EmployeeMovementChange[],
  ): Promise<string[]> {
    const ids = (field: EmployeeMovementFieldEnum) =>
      changes
        .filter((c) => c.field === field)
        .flatMap((c) => [c.oldReferenceId, c.newReferenceId])
        .filter((id): id is number => typeof id === 'number');
    const named = async <T extends { id: number }>(
      entity: new () => T,
      field: EmployeeMovementFieldEnum,
      label: (row: T) => string,
      companyColumn: string,
    ) => {
      const wanted = ids(field);
      if (!wanted.length) return new Map<number, string>();
      const rows = await manager.getRepository(entity).find({
        where: { id: In(wanted), [companyColumn]: companyId } as never,
      });
      return new Map(rows.map((row) => [row.id, label(row)]));
    };
    const [branches, departments, positions, grades, costCenters, managers] =
      await Promise.all([
        named(
          Branch,
          EmployeeMovementFieldEnum.BRANCH,
          (r) => r.name,
          'company_id',
        ),
        named(
          Department,
          EmployeeMovementFieldEnum.DEPARTMENT,
          (r) => r.name,
          'company_id',
        ),
        named(
          Position,
          EmployeeMovementFieldEnum.POSITION,
          (r) => r.name,
          'company_id',
        ),
        named(
          EmployeeGrade,
          EmployeeMovementFieldEnum.GRADE,
          (r) => `${r.code} – ${r.name}`,
          'company_id',
        ),
        named(
          CostCenter,
          EmployeeMovementFieldEnum.COST_CENTER,
          (r) => `${r.code} – ${r.name}`,
          'company_id',
        ),
        named(
          Employee,
          EmployeeMovementFieldEnum.REPORTING_MANAGER,
          (r) => [r.first_name, r.last_name].filter(Boolean).join(' '),
          'company_id',
        ),
      ]);
    const maps: Partial<
      Record<EmployeeMovementFieldEnum, Map<number, string>>
    > = {
      [EmployeeMovementFieldEnum.BRANCH]: branches,
      [EmployeeMovementFieldEnum.DEPARTMENT]: departments,
      [EmployeeMovementFieldEnum.POSITION]: positions,
      [EmployeeMovementFieldEnum.GRADE]: grades,
      [EmployeeMovementFieldEnum.COST_CENTER]: costCenters,
      [EmployeeMovementFieldEnum.REPORTING_MANAGER]: managers,
    };
    const lines: string[] = [];
    for (const change of changes) {
      if (change.field === EmployeeMovementFieldEnum.BASE_SALARY) continue;
      let from: string | null;
      let to: string | null;
      if (change.field === EmployeeMovementFieldEnum.EMPLOYMENT_TYPE) {
        from = humanizeEnum(textValue(change.oldValue?.value)) || null;
        to = humanizeEnum(textValue(change.newValue?.value)) || null;
      } else {
        const map = maps[change.field];
        from =
          change.oldReferenceId != null
            ? (map?.get(change.oldReferenceId) ?? null)
            : null;
        to =
          change.newReferenceId != null
            ? (map?.get(change.newReferenceId) ?? null)
            : null;
      }
      if (!to) continue;
      const label = FIELD_LABELS[change.field];
      lines.push(
        from
          ? `- **${label}:** from ${from} to ${to}`
          : `- **${label}:** ${to}`,
      );
    }
    return lines;
  }

  private letterBody(input: {
    letterType: EmployeeMovementLetterTypeEnum;
    movementNo: string;
    movementTitle: string;
    movementType: string;
    reason: string;
    effectiveDate: string;
    changes: string[];
  }): string {
    const when = `effective **${input.effectiveDate}**`;
    const ref = `(movement ${input.movementNo}, “${input.movementTitle}”)`;
    const opening: Record<EmployeeMovementLetterTypeEnum, string> = {
      [EmployeeMovementLetterTypeEnum.TRANSFER]: `We write to confirm your transfer, ${when}, as approved by the Company ${ref}.`,
      [EmployeeMovementLetterTypeEnum.PROMOTION]: `We are pleased to inform you of your promotion, ${when}, as approved by the Company ${ref}. Congratulations on this well-deserved recognition.`,
      [EmployeeMovementLetterTypeEnum.DEMOTION]: `This letter notifies you of a change in your role, ${when}, as approved by the Company ${ref}.`,
      [EmployeeMovementLetterTypeEnum.POSITION_CHANGE]: `This letter confirms a change of your position, ${when}, as approved by the Company ${ref}.`,
      [EmployeeMovementLetterTypeEnum.SALARY_REVISION]: `This letter confirms a revision of your remuneration, ${when}, as approved by the Company ${ref}. The revised amount is held in your compensation record and will be reflected in payroll from that date.`,
      [EmployeeMovementLetterTypeEnum.GENERIC]: `This letter confirms a change to your employment (${humanizeEnum(input.movementType).toLowerCase()}), ${when}, as approved by the Company ${ref}.`,
    };
    const parts = [opening[input.letterType]];
    if (input.changes.length)
      parts.push(
        `The following changes apply from that date:\n${input.changes.join('\n')}`,
      );
    if (input.reason.trim()) parts.push(`Reason: ${input.reason.trim()}`);
    parts.push(
      'All other terms and conditions of your employment remain unchanged. Please contact Human Resources if you have any questions about this letter.',
    );
    return parts.join('\n\n');
  }

  async isLetterGenerated(
    movementId: number,
    letterType: EmployeeMovementLetterTypeEnum,
    manager?: EntityManager,
  ): Promise<boolean> {
    const existing = await this.getDocumentRepository(manager).findOne({
      where: {
        entity_type: DocumentEntityTypeEnum.EMPLOYEE_MOVEMENT,
        entity_id: movementId,
        document_type: LETTER_DOCUMENT_TYPES[letterType],
      },
    });

    return Boolean(existing);
  }

  async generateAndStore(
    companyId: number,
    movementId: number,
    letterType: EmployeeMovementLetterTypeEnum,
    manager?: EntityManager,
  ): Promise<Document> {
    const movement = await this.getMovementRepository(manager).findOne({
      where: { id: movementId, companyId },
      relations: {
        employee: { company: true },
        changes: true,
      },
    });

    if (!movement) {
      throw new NotFoundException('Employee movement not found');
    }

    const employee = movement.employee;
    const employeeName = [employee.first_name, employee.last_name]
      .filter(Boolean)
      .join(' ')
      .trim();
    const company = employee.company ?? null;
    const changes = await this.describeChanges(
      manager ?? this.movementRepository.manager,
      companyId,
      movement.changes ?? [],
    );

    const pdfBuffer = await renderSystemLetterPdf(
      {
        company,
        referenceNo: movement.movementNo,
        letterTypeLabel: LETTER_TITLES[letterType],
        recipient: {
          name: employeeName,
          employeeNo: employee.employee_no,
        },
        salutation: `Dear ${employee.first_name?.trim() || employeeName},`,
        subject: LETTER_SUBJECTS[letterType],
        body: this.letterBody({
          letterType,
          movementNo: movement.movementNo,
          movementTitle: movement.title,
          movementType: movement.movementType,
          reason: movement.reason ?? '',
          effectiveDate: systemLetterDate(movement.effectiveDate),
          changes,
        }),
        includeAcknowledgement: movement.employeeAcknowledgementRequired,
      },
      this.filesService,
    );

    const storedFile = await this.filesService.savePrivateBufferFile({
      buffer: pdfBuffer,
      fileName: `${LETTER_DOCUMENT_TYPES[letterType].toLowerCase()}.pdf`,
      mimeType: 'application/pdf',
      directorySegments: [
        'documents',
        'employee-movements',
        `company-${companyId}`,
      ],
      fileNamePrefix: `movement-${movementId}-${letterType.toLowerCase()}`,
      allowedMimeTypes: [...HR_PRIVATE_DOCUMENT_MIME_TYPES, 'application/pdf'],
    });

    return this.getDocumentRepository(manager).save(
      this.getDocumentRepository(manager).create({
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.EMPLOYEE_MOVEMENT,
        entity_id: movementId,
        module: DocumentModuleEnum.EMPLOYEE_MOVEMENT,
        document_type: LETTER_DOCUMENT_TYPES[letterType],
        title: `${LETTER_TITLES[letterType]} - ${employee.employee_no}`,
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
