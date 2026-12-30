import { writeWorkforceAssignment } from '../attendance/shared/write-workforce-assignment';
import { selectDefaultEmployeeTimetable } from '../attendance/shared/attendance-domain.utils';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  HttpException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
  Optional,
} from '@nestjs/common';
import {
  ContractExitService,
  todayInTanzania,
} from '../contracts/contract-exit.service';
import { EmploymentContract } from '../contracts/entities/employment-contract.entity';
import { activeContractPredicate } from '../contracts/contract-lifecycle';
import { EmployeeEmploymentEvent } from '../employment-history/entities/employee-employment-event.entity';
import { EmploymentEventTypeEnum } from '../employment-history/enums/employment-event-type.enum';
import {
  classifyNationality,
  classifyProbation,
  legacyEmploymentClassification,
} from '../shared/employment-classification';
import { recordEmployeeReconciliation } from '../../access-control/service/record-employee-reconciliation';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Raw, Repository } from 'typeorm';
import { Timetable } from '../attendance/timetable/timetables/entities/timetable.entity';
import { TimetableStatusEnum } from '../attendance/timetable/timetables/enums/timetable-status.enum';
import { SortDirection } from '../../../common/dto/pagination.dto';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { resolveAuditContext } from '../../../common/request-context/request-context';
import type { AuditRequestContext } from '../../../common/interfaces/audit-request-context.interface';
import { hashPassword } from '../../../common/utils/hash.util';
import { normalizeTanzaniaOrUgandaPhone } from '../../../common/utils/tanzania-phone.util';
import { taxIdentificationDigits } from '../../../common/utils/tax-identification.util';
import { lockPayrollLifecycle } from '../payroll/services/payroll-change-window';
import { CompaniesService } from '../../companies/companies.service';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import type { RoleAssignmentScopeDto } from '../../companies/dtos/assign-company-user-role.dto';
import { roleScopesById } from '../onboarding/dtos/onboarding-provisioning.dto';
import {
  IdentitySyncService,
  IdentityValues,
} from '../../identity-sync/identity-sync.service';
import { IdentityChangeSource } from '../../identity-sync/entities/identity-change-audit.entity';
import { FilesService } from '../../files/files.service';
import { Base64FileDto } from '../../files/dtos/base64-file.dto';
import {
  HR_PRIVATE_DOCUMENT_MAX_BYTES,
  HR_PRIVATE_DOCUMENT_MIME_TYPES,
} from '../../files/file-policy';
import { SecurityEventOutcome } from '../../security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../../security/enums/security-event-type.enum';
import { SecurityEventsService } from '../../security/security-events.service';
import { User } from '../../users/entities/user.entity';
import { UsersService } from '../../users/users.service';
import { Branch } from '../branches/entities/branch.entity';
import { CostCenter } from '../cost-centers/entities/cost-center.entity';
import { DefaultAvatarsService } from '../default-avatars/default-avatars.service';
import { Department } from '../departments/entities/department.entity';
import { EmployeeAttendanceReadinessService } from '../launch-readiness/employee-attendance-readiness.service';
import { LeaveBalanceService } from '../leave/services/leave-balance.service';
import {
  OnboardingCreationResult,
  OnboardingService,
} from '../onboarding/onboarding.service';
import { Position } from '../positions/entities/position.entity';
import { EmployeeGrade } from '../grades/entities/employee-grade.entity';
import { HrAccessService } from '../shared/hr-access.service';
import { PositionAvailabilityService } from '../shared/position-availability.service';
import {
  buildPaginationMeta,
  formatDateOnly,
  hasHrRole,
} from '../shared/hr.utils';
import { AddEmployeeDocumentDto } from './dtos/add-employee-document.dto';
import {
  IDENTIFICATION_COPY_PATH_PREFIX,
  identificationCopyDirectory,
  isIdentificationCopyPath,
} from './identification-copy';
import { FamilyContactsService } from './family-contacts.service';
import { FAMILY_CONTACT_PERMISSIONS } from './family-contact-permissions';
import {
  FAMILY_DOCUMENT_TYPE,
  familyContactRequirements,
  isActiveFamilyContact,
} from './family-contact-rules';
import {
  ReplaceMyEmployeeDocumentDto,
  UpdateMyEmployeeDocumentDto,
} from './dtos/update-my-employee-document.dto';
import { ChangeEmployeeStatusDto } from './dtos/change-employee-status.dto';
import { CreateEmployeeAddressDto } from './dtos/create-employee-address.dto';
import { CreateEmployeeAcademicQualificationDto } from './dtos/create-employee-academic-qualification.dto';
import { CreateEmployeeBankAccountDto } from './dtos/create-employee-bank-account.dto';
import { UpdateCompanyBankDto } from './dtos/update-company-bank.dto';
import { Company } from '../../companies/entities/company.entity';
import { CreateEmployeeContactDto } from './dtos/create-employee-contact.dto';
import { CreateEmployeeDto } from './dtos/create-employee.dto';
import { CreateEmployeeExperienceDto } from './dtos/create-employee-experience.dto';
import { CreateEmployeeIdentificationDto } from './dtos/create-employee-identification.dto';
import { CreateEmployeeProfessionalQualificationDto } from './dtos/create-employee-professional-qualification.dto';
import { CreateEmployeeRelativeDto } from './dtos/create-employee-relative.dto';
import { EmployeeAddressInputDto } from './dtos/employee-address-input.dto';
import { EmployeeAcademicQualificationInputDto } from './dtos/employee-academic-qualification-input.dto';
import { EmployeeBankAccountInputDto } from './dtos/employee-bank-account-input.dto';
import { EmployeeContactInputDto } from './dtos/employee-contact-input.dto';
import { EmployeeDepartmentInputDto } from './dtos/employee-department-input.dto';
import {
  EmployeeListResponseDto,
  EmployeeListRow,
} from './dtos/employee-list-response.dto';
import { EmployeeExperienceInputDto } from './dtos/employee-experience-input.dto';
import { EmployeeIdentificationInputDto } from './dtos/employee-identification-input.dto';
import { EmployeeProfessionalQualificationInputDto } from './dtos/employee-professional-qualification-input.dto';
import { EmployeeQueryDto } from './dtos/employee-query.dto';
import { EmployeeRelativeInputDto } from './dtos/employee-relative-input.dto';
import { UpdateEmployeeAddressDto } from './dtos/update-employee-address.dto';
import { UpdateEmployeeAcademicQualificationDto } from './dtos/update-employee-academic-qualification.dto';
import { UpdateEmployeeBankAccountDto } from './dtos/update-employee-bank-account.dto';
import { UpdateEmployeeContactDto } from './dtos/update-employee-contact.dto';
import { UpdateEmployeeDto } from './dtos/update-employee.dto';
import { UpdateEmployeeExperienceDto } from './dtos/update-employee-experience.dto';
import { UpdateEmployeeIdentificationDto } from './dtos/update-employee-identification.dto';
import { UpdateEmployeeProfessionalQualificationDto } from './dtos/update-employee-professional-qualification.dto';
import { UpdateEmployeeRelativeDto } from './dtos/update-employee-relative.dto';
import { ContactTypeEnum } from './enums/contact-type.enum';
import { EmployeeConfirmationStatusEnum } from './enums/employee-confirmation-status.enum';
import { formatEmployeeLegalName } from './employee-name.util';
import { ProbationService } from '../probation/probation.service';
import { EmployeePositionAssignmentTypeEnum } from './enums/employee-position-assignment-type.enum';
import { EmployeePositionStatusEnum } from './enums/employee-position-status.enum';
import { EmploymentStatusEnum } from './enums/employment-status.enum';
import { EmploymentTypeEnum } from './enums/employment-type.enum';
import { IdentificationTypeEnum } from './enums/identification-type.enum';
import { EmployeeAddress } from './entities/employee-address.entity';
import { EmployeeBankAccount } from './entities/employee-bank-account.entity';
import { CompanyBank } from './entities/company-bank.entity';
import { EmployeeContact } from './entities/employee-contact.entity';
import { EmployeeDepartment } from './entities/employee-department.entity';
import { EmployeeDocument } from './entities/employee-document.entity';
import { EmployeePosition } from './entities/employee-position.entity';
import { EmployeeExperience } from './entities/employee-experience.entity';
import { EmployeeIdentification } from './entities/employee-identification.entity';
import { EmployeeAcademicQualification } from './entities/employee-academic-qualification.entity';
import { EmployeeProfessionalQualification } from './entities/employee-professional-qualification.entity';
import { EmployeeRelative } from './entities/employee-relative.entity';
import { Employee } from './entities/employee.entity';
import {
  EmployeeAsset,
  EmployeeAssetStatusEnum,
} from './entities/employee-asset.entity';
import { CreateEmployeeAssetDto } from './dtos/create-employee-asset.dto';
import { ProfileImageSourceEnum } from './enums/profile-image-source.enum';
import { EmployeeAssignmentService } from './employee-assignment.service';
import { EmployeeLifecycleService } from './employee-lifecycle.service';
import { EmployeeNumberService } from './employee-number.service';
import { employeeNumberMatches } from './employee-number-lookup';
import { EMPLOYEE_SENSITIVE_PERMISSIONS } from './employee-sensitive-permissions';
import { maskAccountNumber } from '../../../common/crypto/field-encryption';
import {
  maskEmployeeNumber,
  updatedEmployeeNumber,
} from './employee-sensitive-number';
import {
  assertCompanyAccessEditor,
  lockCompanyAccess,
} from '../../companies/company-administrator-protection';

type EmployeeMutationDto = CreateEmployeeDto | UpdateEmployeeDto;
const EMPTY_AUDIT_CONTEXT: AuditRequestContext = {
  ipAddress: null,
  userAgent: null,
  requestId: null,
};
const ARCHIVED_CONTACT_NOTE_PREFIX = '[ARCHIVED_CONTACT]';
const ARCHIVED_ADDRESS_PREFIX = '[ARCHIVED_ADDRESS]';
const ARCHIVED_IDENTIFICATION_PREFIX = '[ARCHIVED_IDENTIFICATION]';
const ARCHIVED_DOCUMENT_NOTE_PREFIX = '[ARCHIVED_DOCUMENT]';
const ARCHIVED_BANK_ACCOUNT_STATUS = 'ARCHIVED';
const ARCHIVED_ACADEMIC_QUALIFICATION_PREFIX = '[ARCHIVED_ACADEMIC]';
const ARCHIVED_PROFESSIONAL_QUALIFICATION_PREFIX = '[ARCHIVED_PROFESSIONAL]';
const ARCHIVED_EXPERIENCE_PREFIX = '[ARCHIVED_EXPERIENCE]';
const HISTORICAL_EMPLOYMENT_STATUSES = new Set<EmploymentStatusEnum>([
  EmploymentStatusEnum.INACTIVE,
  EmploymentStatusEnum.RESIGNED,
  EmploymentStatusEnum.TERMINATED,
  EmploymentStatusEnum.RETIRED,
  EmploymentStatusEnum.CONTRACT_EXPIRED,
  EmploymentStatusEnum.DECEASED,
  EmploymentStatusEnum.EXITED,
]);

const SELF_SERVICE_EDITABLE_STATUSES: readonly string[] = [
  EmploymentStatusEnum.ONBOARDING,
  EmploymentStatusEnum.ACTIVE,
  EmploymentStatusEnum.SUSPENDED,
];

@Injectable()
export class EmployeesService {
  private readonly logger = new Logger(EmployeesService.name);
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeeAsset)
    private readonly employeeAssetRepository: Repository<EmployeeAsset>,
    @InjectRepository(EmployeeDepartment)
    private readonly employeeDepartmentRepository: Repository<EmployeeDepartment>,
    @InjectRepository(EmployeeDocument)
    private readonly employeeDocumentRepository: Repository<EmployeeDocument>,
    @InjectRepository(EmployeeContact)
    private readonly employeeContactRepository: Repository<EmployeeContact>,
    @InjectRepository(EmployeeAddress)
    private readonly employeeAddressRepository: Repository<EmployeeAddress>,
    @InjectRepository(EmployeeIdentification)
    private readonly employeeIdentificationRepository: Repository<EmployeeIdentification>,
    @InjectRepository(EmployeeBankAccount)
    private readonly employeeBankAccountRepository: Repository<EmployeeBankAccount>,
    @InjectRepository(EmployeeAcademicQualification)
    private readonly employeeAcademicQualificationRepository: Repository<EmployeeAcademicQualification>,
    @InjectRepository(EmployeeProfessionalQualification)
    private readonly employeeProfessionalQualificationRepository: Repository<EmployeeProfessionalQualification>,
    @InjectRepository(EmployeeExperience)
    private readonly employeeExperienceRepository: Repository<EmployeeExperience>,
    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Branch)
    private readonly branchRepository: Repository<Branch>,
    @InjectRepository(Department)
    private readonly departmentRepository: Repository<Department>,
    @InjectRepository(Position)
    private readonly positionRepository: Repository<Position>,
    @InjectRepository(EmployeePosition)
    private readonly employeePositionRepository: Repository<EmployeePosition>,
    private readonly companiesService: CompaniesService,
    private readonly usersService: UsersService,
    private readonly hrAccessService: HrAccessService,
    private readonly positionAvailabilityService: PositionAvailabilityService,
    private readonly onboardingService: OnboardingService,
    private readonly leaveBalanceService: LeaveBalanceService,
    private readonly attendanceReadinessService: EmployeeAttendanceReadinessService,
    private readonly filesService: FilesService,
    private readonly defaultAvatarsService: DefaultAvatarsService,
    private readonly securityEventsService: SecurityEventsService,
    private readonly employeeNumberService: EmployeeNumberService,
    private readonly employeeAssignmentService: EmployeeAssignmentService,
    private readonly employeeLifecycleService: EmployeeLifecycleService,
    private readonly identitySyncService: IdentitySyncService,
    private readonly familyContacts: FamilyContactsService,
    private readonly probationService: ProbationService,
    @Optional()
    private readonly contractExitService?: ContractExitService,
  ) {}

  private get companyBankRepository(): Repository<CompanyBank> {
    return this.dataSource.getRepository(CompanyBank);
  }

  listCompanyBanks(companyId: number, includeInactive = false) {
    return this.companyBankRepository.find({
      where: {
        company_id: companyId,
        ...(includeInactive ? {} : { is_active: true }),
      },
      order: { name: 'ASC' },
    });
  }

  private async lockCompanyBank(
    manager: EntityManager,
    companyId: number,
    bankId: number,
  ) {
    const bank = await manager.findOne(CompanyBank, {
      where: { id: bankId, company_id: companyId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!bank) throw new NotFoundException('Bank not found.');
    return bank;
  }

  private async removeBankLogo(
    companyId: number,
    bankId: number,
    url: string | null,
  ) {
    if (
      !url?.startsWith(
        `/uploads/companies/${companyId}/bank-logos/bank-${bankId}-`,
      )
    )
      return;
    try {
      await this.filesService.removeManagedFile(url);
    } catch {
      this.logger.warn(
        `Could not clean up a replaced logo for company ${companyId}, bank ${bankId}.`,
      );
    }
  }

  async saveCompanyBank(
    companyId: number,
    bankId: number | null,
    dto: UpdateCompanyBankDto,
  ) {
    const { saved, previousLogo } = await this.dataSource.transaction(
      async (manager) => {
        // Serialize names for this directory, including case-only duplicates on concurrent requests.
        const company = await manager.findOne(Company, {
          select: { id: true },
          where: { id: companyId, status: 'active' },
          lock: { mode: 'pessimistic_write' },
        });
        if (!company) throw new NotFoundException('Active company not found.');
        const bank =
          bankId === null
            ? manager.create(CompanyBank, {
                company_id: companyId,
                is_active: true,
                logo_url: null,
              })
            : await this.lockCompanyBank(manager, companyId, bankId);
        if (bankId === null || dto.name !== undefined) {
          const name = dto.name?.trim();
          if (!name) throw new BadRequestException('Bank name is required.');
          const duplicate = await manager
            .createQueryBuilder(CompanyBank, 'bank')
            .where(
              'bank.company_id = :companyId AND LOWER(bank.name) = LOWER(:name)',
              { companyId, name },
            )
            .andWhere('bank.id <> :id', { id: bankId ?? 0 })
            .getExists();
          if (duplicate)
            throw new ConflictException(
              'This bank already exists in the company directory.',
            );
          bank.name = name;
        }
        const previousLogo = bank.logo_url;
        if (dto.logo_url !== undefined)
          bank.logo_url = dto.logo_url?.trim() || null;
        if (dto.is_active != null) bank.is_active = dto.is_active;
        return { saved: await manager.save(bank), previousLogo };
      },
    );
    if (saved.logo_url !== previousLogo)
      await this.removeBankLogo(companyId, saved.id, previousLogo);
    return saved;
  }

  async deleteCompanyBank(companyId: number, bankId: number) {
    const previousLogo = await this.dataSource.transaction(async (manager) => {
      const bank = await this.lockCompanyBank(manager, companyId, bankId);
      await manager.delete(CompanyBank, { id: bankId, company_id: companyId });
      return bank.logo_url;
    });
    await this.removeBankLogo(companyId, bankId, previousLogo);
    return { message: 'Bank deleted.' };
  }

  async uploadCompanyBankLogo(
    companyId: number,
    bankId: number,
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ) {
    if (
      !(await this.companyBankRepository.existsBy({
        id: bankId,
        company_id: companyId,
      }))
    ) {
      throw new NotFoundException('Bank not found.');
    }
    const stored = await this.filesService.saveBufferFile({
      buffer: file.buffer,
      fileName: file.originalname,
      fileSize: file.size,
      mimeType: file.mimetype,
      directorySegments: ['companies', String(companyId), 'bank-logos'],
      fileNamePrefix: `bank-${bankId}`,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      maxFileSizeBytes: 2 * 1024 * 1024,
      validateFileSignature: true,
    });
    try {
      const { saved, previousLogo } = await this.dataSource.transaction(
        async (manager) => {
          const bank = await this.lockCompanyBank(manager, companyId, bankId);
          const previousLogo = bank.logo_url;
          bank.logo_url = stored.publicPath;
          return { saved: await manager.save(bank), previousLogo };
        },
      );
      await this.removeBankLogo(companyId, bankId, previousLogo);
      return saved;
    } catch (error) {
      await this.removeBankLogo(companyId, bankId, stored.publicPath);
      throw error;
    }
  }

  private getEmployeeRepository(manager?: EntityManager): Repository<Employee> {
    return manager?.getRepository(Employee) ?? this.employeeRepository;
  }

  async listEmployeeAssets(
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    return this.employeeAssetRepository.find({
      where: { company_id: companyId, employee_id: employeeId },
      order: { issued_at: 'DESC', id: 'DESC' },
    });
  }

  async createEmployeeAsset(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeAssetDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    if (actor.employeeId === employeeId) {
      throw new ForbiddenException(
        'Employees cannot issue assets to themselves',
      );
    }
    const assetIdentifier = dto.asset_identifier?.trim() || null;
    return this.dataSource.transaction(async (manager) => {
      const assets = manager.getRepository(EmployeeAsset);
      if (assetIdentifier) {
        await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
          companyId,
          assetIdentifier,
        ]);
        const stocked = await manager.query<Array<{ id: number }>>(
          'SELECT id FROM asset_inventory WHERE company_id = $1 AND tag = $2 LIMIT 1',
          [companyId, assetIdentifier],
        );
        if (stocked.length) {
          throw new ConflictException(
            'This asset is in inventory. Issue it from the Assets page.',
          );
        }
        const duplicate = await assets.findOne({
          where: { company_id: companyId, asset_identifier: assetIdentifier },
        });
        if (duplicate) {
          throw new ConflictException(
            'Asset identifier is already registered for this company',
          );
        }
      }
      const asset = assets.create({
        company_id: companyId,
        employee_id: employeeId,
        asset_type: dto.asset_type.trim(),
        asset_label: dto.asset_label.trim(),
        asset_identifier: assetIdentifier,
        issued_at: dto.issued_at ?? formatDateOnly(new Date()),
        condition_at_issue: dto.condition_at_issue?.trim() || null,
        issued_by_company_user_id: actor.companyMembershipId ?? null,
        status: EmployeeAssetStatusEnum.ACTIVE,
        metadata: dto.metadata ?? null,
      });
      return assets.save(asset);
    });
  }

  private getEmployeeDepartmentRepository(
    manager?: EntityManager,
  ): Repository<EmployeeDepartment> {
    return (
      manager?.getRepository(EmployeeDepartment) ??
      this.employeeDepartmentRepository
    );
  }

  private getEmployeeDocumentRepository(
    manager?: EntityManager,
  ): Repository<EmployeeDocument> {
    return (
      manager?.getRepository(EmployeeDocument) ??
      this.employeeDocumentRepository
    );
  }

  private getEmployeeContactRepository(
    manager?: EntityManager,
  ): Repository<EmployeeContact> {
    return (
      manager?.getRepository(EmployeeContact) ?? this.employeeContactRepository
    );
  }

  private getEmployeeAddressRepository(
    manager?: EntityManager,
  ): Repository<EmployeeAddress> {
    return (
      manager?.getRepository(EmployeeAddress) ?? this.employeeAddressRepository
    );
  }

  private getEmployeeIdentificationRepository(
    manager?: EntityManager,
  ): Repository<EmployeeIdentification> {
    return (
      manager?.getRepository(EmployeeIdentification) ??
      this.employeeIdentificationRepository
    );
  }

  private getEmployeeBankAccountRepository(
    manager?: EntityManager,
  ): Repository<EmployeeBankAccount> {
    return (
      manager?.getRepository(EmployeeBankAccount) ??
      this.employeeBankAccountRepository
    );
  }

  private getEmployeeAcademicQualificationRepository(
    manager?: EntityManager,
  ): Repository<EmployeeAcademicQualification> {
    return (
      manager?.getRepository(EmployeeAcademicQualification) ??
      this.employeeAcademicQualificationRepository
    );
  }

  private getEmployeeProfessionalQualificationRepository(
    manager?: EntityManager,
  ): Repository<EmployeeProfessionalQualification> {
    return (
      manager?.getRepository(EmployeeProfessionalQualification) ??
      this.employeeProfessionalQualificationRepository
    );
  }

  private getEmployeeExperienceRepository(
    manager?: EntityManager,
  ): Repository<EmployeeExperience> {
    return (
      manager?.getRepository(EmployeeExperience) ??
      this.employeeExperienceRepository
    );
  }

  private getCompanyUserRepository(
    manager?: EntityManager,
  ): Repository<CompanyUser> {
    return manager?.getRepository(CompanyUser) ?? this.companyUserRepository;
  }

  private getUserRepository(manager?: EntityManager): Repository<User> {
    return manager?.getRepository(User) ?? this.userRepository;
  }

  private getBranchRepository(manager?: EntityManager): Repository<Branch> {
    return manager?.getRepository(Branch) ?? this.branchRepository;
  }

  private getDepartmentRepository(
    manager?: EntityManager,
  ): Repository<Department> {
    return manager?.getRepository(Department) ?? this.departmentRepository;
  }

  private getPositionRepository(manager?: EntityManager): Repository<Position> {
    return manager?.getRepository(Position) ?? this.positionRepository;
  }

  private getEmployeePositionRepository(
    manager?: EntityManager,
  ): Repository<EmployeePosition> {
    return (
      manager?.getRepository(EmployeePosition) ??
      this.employeePositionRepository
    );
  }

  private getEmployeeGradeRepository(
    manager?: EntityManager,
  ): Repository<EmployeeGrade> {
    return (
      manager?.getRepository(EmployeeGrade) ??
      this.dataSource.getRepository(EmployeeGrade)
    );
  }

  private getCostCenterRepository(
    manager?: EntityManager,
  ): Repository<CostCenter> {
    return (
      manager?.getRepository(CostCenter) ??
      this.dataSource.getRepository(CostCenter)
    );
  }

  private normalizeOptionalString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }

    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  }

  private normalizeDocumentMetadata(
    value: unknown,
  ): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }

    return value as Record<string, unknown>;
  }

  private assertDateOrder(
    startDate: string,
    endDate: string,
    message: string,
  ): void {
    if (new Date(startDate) > new Date(endDate)) {
      throw new BadRequestException(message);
    }
  }

  private buildEmployeeDisplayName(
    employee: Pick<Employee, 'first_name' | 'middle_name' | 'last_name'>,
  ): string {
    return [employee.first_name, employee.middle_name, employee.last_name]
      .map((value) => this.normalizeOptionalString(value))
      .filter((value): value is string => Boolean(value))
      .join(' ');
  }

  private sortPrimaryFirst<T extends { id: number; is_primary: boolean }>(
    items?: T[] | null,
  ): T[] {
    return [...(items ?? [])].sort((left, right) => {
      if (left.is_primary !== right.is_primary) {
        return Number(right.is_primary) - Number(left.is_primary);
      }

      return left.id - right.id;
    });
  }

  private ensureSinglePrimary(
    items: Array<{ is_primary?: boolean }>,
    message: string,
  ): void {
    const primaryCount = items.filter((item) => item.is_primary).length;
    if (primaryCount > 1) {
      throw new BadRequestException(message);
    }
  }

  private ensureSinglePrimaryPerGroup<T>(
    items: T[],
    getGroupKey: (item: T) => string,
    message: string,
  ): void {
    const primaryCounts = new Map<string, number>();

    items.forEach((item) => {
      if (!(item as { is_primary?: boolean }).is_primary) {
        return;
      }

      const key = getGroupKey(item);
      primaryCounts.set(key, (primaryCounts.get(key) ?? 0) + 1);
    });

    for (const count of primaryCounts.values()) {
      if (count > 1) {
        throw new BadRequestException(message);
      }
    }
  }

  private mapBranch(branch?: Branch | null) {
    if (!branch) {
      return null;
    }

    return {
      id: branch.id,
      name: branch.name,
      code: branch.code,
      city: branch.city,
      country: branch.country,
      status: branch.status,
    };
  }

  private mapDepartment(department?: Department | null) {
    if (!department) {
      return null;
    }

    return {
      id: department.id,
      name: department.name,
      code: department.code,
      description: department.description,
      status: department.status,
      branch: this.mapBranch(department.branch),
      parent: department.parent
        ? {
            id: department.parent.id,
            name: department.parent.name,
            branch_id: department.parent.branch_id,
            status: department.parent.status,
          }
        : null,
    };
  }

  private mapPosition(position?: Position | null) {
    if (!position) {
      return null;
    }

    return {
      id: position.id,
      name: position.name,
      code: position.code,
      branch_id: position.branch_id,
      department_id: position.department_id,
      reports_to_position_id: position.reports_to_position_id,
      level: position.level,
      is_manager: position.is_manager,
      headcount: position.headcount,
      is_active: position.is_active,
      description: position.description,
      status: position.status,
    };
  }

  private mapGrade(grade?: EmployeeGrade | null) {
    if (!grade) {
      return null;
    }

    return {
      id: grade.id,
      code: grade.code,
      name: grade.name,
      level: grade.level,
      description: grade.description,
      status: grade.status,
    };
  }

  private mapCostCenter(costCenter?: CostCenter | null) {
    if (!costCenter) {
      return null;
    }

    return {
      id: costCenter.id,
      code: costCenter.code,
      name: costCenter.name,
      branch_id: costCenter.branch_id,
      department_id: costCenter.department_id,
      description: costCenter.description,
      status: costCenter.status,
    };
  }

  private mapMembership(membership?: CompanyUser | null) {
    if (!membership) {
      return null;
    }

    return {
      id: membership.id,
      company_id: membership.company_id,
      user_id: membership.user_id,
      status: membership.status,
      is_default: membership.is_default,
      user: membership.user
        ? {
            id: membership.user.id,
            user_no: membership.user.user_no,
            first_name: membership.user.first_name,
            last_name: membership.user.last_name,
            phone: membership.user.phone,
            email: membership.user.email,
            profile_photo_url: membership.employee?.profile_photo_url ?? null,
            status: membership.user.status,
            user_type: membership.user.user_type,
          }
        : null,
    };
  }

  private mapMembershipWithoutAccessDetails(membership?: CompanyUser | null) {
    if (!membership) {
      return null;
    }

    return {
      id: membership.id,
      company_id: membership.company_id,
      user_id: membership.user_id,
      status: membership.status,
      is_default: membership.is_default,
      user: membership.user
        ? {
            id: membership.user.id,
            user_no: membership.user.user_no,
            first_name: membership.user.first_name,
            last_name: membership.user.last_name,
            phone: membership.user.phone,
            email: membership.user.email,
            profile_photo_url: membership.employee?.profile_photo_url ?? null,
            status: membership.user.status,
            user_type: membership.user.user_type,
          }
        : null,
    };
  }

  private mapDocument(document: EmployeeDocument) {
    return {
      id: document.id,
      employee_id: document.employee_id,
      type: document.type,
      title: document.title,
      classification: document.classification,
      file_url: `/api/employees/${document.employee_id}/documents/${document.id}/download`,
      original_file_name: document.original_file_name,
      mime_type: document.mime_type,
      file_size: document.file_size,
      notes: document.notes,
      metadata: document.metadata,
      retention_until: document.retention_until,
      download_count: document.download_count,
      last_downloaded_at: document.last_downloaded_at,
      last_downloaded_by_company_user_id:
        document.last_downloaded_by_company_user_id,
      uploaded_at: document.uploaded_at,
      uploaded_by_company_user_id: document.uploaded_by_company_user_id,
      uploaded_by: document.uploaded_by?.user
        ? {
            id: document.uploaded_by.user.id,
            user_no: document.uploaded_by.user.user_no,
            first_name: document.uploaded_by.user.first_name,
            last_name: document.uploaded_by.user.last_name,
            email: document.uploaded_by.user.email,
            profile_photo_url:
              document.uploaded_by.employee?.profile_photo_url ?? null,
          }
        : null,
    };
  }

  private mapContact(contact: EmployeeContact) {
    return {
      id: contact.id,
      employee_id: contact.employee_id,
      contact_type: contact.contact_type,
      phone_number: contact.phone_number,
      email: contact.email,
      is_primary: contact.is_primary,
      is_verified: contact.is_verified,
      notes: contact.notes,
      created_at: contact.created_at,
      updated_at: contact.updated_at,
    };
  }

  private mapAddress(address: EmployeeAddress) {
    return {
      id: address.id,
      employee_id: address.employee_id,
      address_line_1: address.address_line_1,
      address_line_2: address.address_line_2,
      city: address.city,
      state: address.state,
      country: address.country,
      postal_code: address.postal_code,
      address_type: address.address_type,
      is_primary: address.is_primary,
      created_at: address.created_at,
      updated_at: address.updated_at,
    };
  }

  private mapRelative(relative: EmployeeRelative, includeAddress: boolean) {
    return {
      id: relative.id,
      employee_id: relative.employee_id,
      full_name: relative.full_name,
      relationship: relative.relationship,
      phone: relative.phone,
      email: relative.email,
      address: includeAddress ? relative.address : null,
      occupation: relative.occupation,
      is_emergency_contact: relative.is_emergency_contact,
      is_primary: relative.is_primary,
      created_at: relative.created_at,
      updated_at: relative.updated_at,
    };
  }

  private resolveBulkEmployeeNumber(value: string, existing: string[]) {
    const matches = existing.filter(
      (number) =>
        maskEmployeeNumber(number) === value.trim() ||
        maskAccountNumber(number) === value.trim(),
    );
    return updatedEmployeeNumber(
      value,
      matches.length === 1 ? matches[0] : undefined,
    );
  }

  private async canViewSensitiveEmployeeRecord(
    actor: AuthenticatedUser,
    employee: Employee,
    permission: string,
  ) {
    if (
      actor.companyId === employee.company_id &&
      actor.employeeId === employee.id
    )
      return true;
    return this.hrAccessService.canAccessEmployeeWithPermission(
      actor,
      employee,
      permission,
    );
  }

  private async mapIdentificationForActor(
    identification: EmployeeIdentification,
    employee: Employee,
    actor: AuthenticatedUser,
  ) {
    const [showNumber, showCopy] = await Promise.all([
      this.canViewSensitiveEmployeeRecord(
        actor,
        employee,
        EMPLOYEE_SENSITIVE_PERMISSIONS.identificationNumber,
      ),
      this.canViewSensitiveEmployeeRecord(
        actor,
        employee,
        EMPLOYEE_SENSITIVE_PERMISSIONS.identificationCopy,
      ),
    ]);
    return this.mapIdentification(
      identification,
      employee.company_id,
      showNumber,
      showCopy,
    );
  }

  private async mapBankAccountForActor(
    bankAccount: EmployeeBankAccount,
    employee: Employee,
    actor: AuthenticatedUser,
  ) {
    const showNumber = await this.canViewSensitiveEmployeeRecord(
      actor,
      employee,
      EMPLOYEE_SENSITIVE_PERMISSIONS.bankNumber,
    );
    return this.mapBankAccount(bankAccount, showNumber);
  }

  private mapIdentification(
    identification: EmployeeIdentification,
    companyId: number,
    showNumber = false,
    showCopy = false,
  ) {
    const hasPdfCopy = isIdentificationCopyPath(
      identification.document_url,
      companyId,
      identification.employee_id,
    );
    return {
      id: identification.id,
      employee_id: identification.employee_id,
      identification_type: identification.identification_type,
      identification_number: showNumber
        ? identification.identification_number
        : maskEmployeeNumber(identification.identification_number),
      identification_number_masked: !showNumber,
      issued_country: identification.issued_country,
      issue_date: identification.issue_date,
      issuing_authority: identification.issuing_authority,
      document_url:
        showCopy && !hasPdfCopy ? identification.document_url : null,
      has_pdf_copy: showCopy && hasPdfCopy,
      expiry_date: identification.expiry_date,
      is_primary: identification.is_primary,
      is_verified: identification.is_verified,
      verified_at: identification.verified_at,
      verified_by_company_user_id: identification.verified_by_company_user_id,
      created_at: identification.created_at,
      updated_at: identification.updated_at,
    };
  }

  private mapBankAccount(bankAccount: EmployeeBankAccount, showNumber = false) {
    return {
      id: bankAccount.id,
      employee_id: bankAccount.employee_id,
      bank_name: bankAccount.bank_name,
      account_name: bankAccount.account_name,
      account_number: showNumber
        ? bankAccount.account_number
        : maskEmployeeNumber(bankAccount.account_number),
      account_number_masked: !showNumber,
      branch_name: bankAccount.branch_name,
      bank_code: bankAccount.bank_code,
      bank_branch_code: bankAccount.bank_branch_code,
      account_currency: bankAccount.account_currency,
      account_type: bankAccount.account_type,
      swift_code: bankAccount.swift_code,
      mobile_money_provider: bankAccount.mobile_money_provider,
      verification_status: bankAccount.verification_status,
      verified_at: bankAccount.verified_at,
      verified_by_company_user_id: bankAccount.verified_by_company_user_id,
      effective_from: bankAccount.effective_from,
      effective_to: bankAccount.effective_to,
      is_primary: bankAccount.is_primary,
      created_at: bankAccount.created_at,
      updated_at: bankAccount.updated_at,
    };
  }

  private isArchivedDocument(document: EmployeeDocument): boolean {
    return document.notes?.startsWith(ARCHIVED_DOCUMENT_NOTE_PREFIX) ?? false;
  }

  private isArchivedContact(contact: EmployeeContact): boolean {
    return contact.notes?.startsWith(ARCHIVED_CONTACT_NOTE_PREFIX) ?? false;
  }

  private isArchivedAddress(address: EmployeeAddress): boolean {
    return address.address_line_1?.startsWith(ARCHIVED_ADDRESS_PREFIX) ?? false;
  }

  private isArchivedIdentification(
    identification: EmployeeIdentification,
  ): boolean {
    return (
      identification.identification_number?.startsWith(
        ARCHIVED_IDENTIFICATION_PREFIX,
      ) ?? false
    );
  }

  private isArchivedBankAccount(bankAccount: EmployeeBankAccount): boolean {
    return bankAccount.verification_status === ARCHIVED_BANK_ACCOUNT_STATUS;
  }

  private isArchivedAcademicQualification(
    qualification: EmployeeAcademicQualification,
  ): boolean {
    return (
      qualification.field_of_study?.startsWith(
        ARCHIVED_ACADEMIC_QUALIFICATION_PREFIX,
      ) ?? false
    );
  }

  private isArchivedProfessionalQualification(
    qualification: EmployeeProfessionalQualification,
  ): boolean {
    return (
      qualification.programme_name?.startsWith(
        ARCHIVED_PROFESSIONAL_QUALIFICATION_PREFIX,
      ) ?? false
    );
  }

  private isArchivedExperienceDetail(
    experienceDetail: EmployeeExperience,
  ): boolean {
    return (
      experienceDetail.job_title?.startsWith(ARCHIVED_EXPERIENCE_PREFIX) ??
      false
    );
  }

  private buildArchiveAuditNote(
    prefix: string,
    actor: AuthenticatedUser,
    existingNotes?: string | null,
  ): string {
    const archiveNote = `${prefix} archived_at=${new Date().toISOString()} archived_by_company_user_id=${actor.companyMembershipId ?? 'unknown'}`;

    if (!existingNotes) {
      return archiveNote;
    }

    return `${archiveNote}\n${existingNotes}`;
  }

  private buildArchivedFieldValue(
    prefix: string,
    value: string | null | undefined,
    maxLength: number,
  ): string {
    const normalizedValue = this.normalizeOptionalString(value);
    const archivedValue = normalizedValue
      ? `${prefix} ${normalizedValue}`
      : prefix;

    return archivedValue.slice(0, maxLength);
  }

  private buildArchivedUniqueFieldValue(
    prefix: string,
    uniqueToken: string,
    value: string | null | undefined,
    maxLength: number,
  ): string {
    const normalizedValue = this.normalizeOptionalString(value);
    const archivedValue = normalizedValue
      ? `${prefix} ${uniqueToken} ${normalizedValue}`
      : `${prefix} ${uniqueToken}`;

    return archivedValue.slice(0, maxLength);
  }

  private mapAcademicQualification(
    academicQualification: EmployeeAcademicQualification,
  ) {
    return {
      id: academicQualification.id,
      employee_id: academicQualification.employee_id,
      country_of_residence: academicQualification.country_of_residence,
      education_level: academicQualification.education_level,
      institution_name: academicQualification.institution_name,
      degree_or_certificate: academicQualification.degree_or_certificate,
      field_of_study: academicQualification.field_of_study,
      start_date: academicQualification.start_date,
      end_date: academicQualification.end_date,
      academic_certificate_document_url:
        academicQualification.academic_certificate_document_url,
      uploaded_by_company_user_id:
        academicQualification.uploaded_by_company_user_id,
      uploaded_at: academicQualification.uploaded_at,
      updated_at: academicQualification.updated_at,
      uploaded_by: academicQualification.uploaded_by?.user
        ? {
            id: academicQualification.uploaded_by.user.id,
            user_no: academicQualification.uploaded_by.user.user_no,
            first_name: academicQualification.uploaded_by.user.first_name,
            last_name: academicQualification.uploaded_by.user.last_name,
            email: academicQualification.uploaded_by.user.email,
            profile_photo_url:
              academicQualification.uploaded_by.employee?.profile_photo_url ??
              null,
          }
        : null,
    };
  }

  private mapProfessionalQualification(
    professionalQualification: EmployeeProfessionalQualification,
  ) {
    return {
      id: professionalQualification.id,
      employee_id: professionalQualification.employee_id,
      country_of_residence: professionalQualification.country_of_residence,
      institution_name: professionalQualification.institution_name,
      programme_name: professionalQualification.programme_name,
      issuing_organization: professionalQualification.issuing_organization,
      issue_date: professionalQualification.issue_date,
      expiry_date: professionalQualification.expiry_date,
      professional_certificate_document_url:
        professionalQualification.professional_certificate_document_url,
      uploaded_by_company_user_id:
        professionalQualification.uploaded_by_company_user_id,
      uploaded_at: professionalQualification.uploaded_at,
      updated_at: professionalQualification.updated_at,
      uploaded_by: professionalQualification.uploaded_by?.user
        ? {
            id: professionalQualification.uploaded_by.user.id,
            user_no: professionalQualification.uploaded_by.user.user_no,
            first_name: professionalQualification.uploaded_by.user.first_name,
            last_name: professionalQualification.uploaded_by.user.last_name,
            email: professionalQualification.uploaded_by.user.email,
            profile_photo_url:
              professionalQualification.uploaded_by.employee
                ?.profile_photo_url ?? null,
          }
        : null,
    };
  }

  private mapExperienceDetail(experienceDetail: EmployeeExperience) {
    return {
      id: experienceDetail.id,
      employee_id: experienceDetail.employee_id,
      company_name: experienceDetail.company_name,
      job_title: experienceDetail.job_title,
      responsibilities_description:
        experienceDetail.responsibilities_description,
      start_date: experienceDetail.start_date,
      end_date: experienceDetail.end_date,
      currently_working: experienceDetail.currently_working,
      created_at: experienceDetail.created_at,
      updated_at: experienceDetail.updated_at,
    };
  }

  private async mapEmployee(
    employee: Employee,
    includeDocuments = false,
    includeFamilyContacts = false,
    visibility = {
      bankNumber: false,
      identificationNumber: false,
      identificationCopy: false,
    },
  ) {
    const contactPolicy = includeFamilyContacts
      ? await this.familyContacts.policy(employee.company_id)
      : null;
    const companyId = employee.company_id;
    const resolvedAvatar =
      await this.defaultAvatarsService.resolveEmployeeProfileAvatar(
        companyId ?? 0,
        employee,
      );
    const managerAvatar = employee.manager
      ? await this.defaultAvatarsService.resolveEmployeeProfileAvatar(
          companyId,
          employee.manager,
        )
      : null;

    return {
      id: employee.id,
      company_user_id: employee.company_user_id,
      employee_no: employee.employee_no,
      first_name: employee.first_name,
      middle_name: employee.middle_name,
      last_name: employee.last_name,
      preferred_name: employee.preferred_name,
      gender: employee.gender,
      date_of_birth: employee.date_of_birth,
      marital_status: employee.marital_status,
      nationality: employee.nationality,
      profile_photo_url: resolvedAvatar.profile_photo_url,
      uploaded_profile_photo_url: resolvedAvatar.uploaded_profile_photo_url,
      profile_photo_source: resolvedAvatar.profile_photo_source,
      profile_picture:
        this.defaultAvatarsService.buildProfilePicturePayload(resolvedAvatar),
      profile_image_source:
        employee.profile_image_source ?? ProfileImageSourceEnum.UPLOADED,
      default_avatar_id: employee.default_avatar_id,
      selected_default_avatar: resolvedAvatar.selected_default_avatar,
      company_id: employee.company_id,
      primary_branch_id: employee.primary_branch_id,
      primary_department_id: employee.primary_department_id,
      primary_position_id: employee.primary_position_id,
      position_id: employee.primary_position_id,
      grade_id: employee.grade_id,
      cost_center_id: employee.cost_center_id,
      employment_status: employee.employment_status,
      employment_type: employee.employment_type,
      employee_category: employee.employee_category,
      working_arrangement: employee.working_arrangement,
      nationality_classification: classifyNationality(employee.nationality),
      probation_status: classifyProbation(employee.confirmation_status),
      hire_date: employee.hire_date,
      probation_required: employee.probation_required,
      probation_start_date: employee.probation_start_date,
      probation_end_date: employee.probation_end_date,
      confirmation_due_date: employee.confirmation_due_date,
      confirmation_date: employee.confirmation_date,
      confirmation_status: employee.confirmation_status,
      confirmed_by_company_user_id: employee.confirmed_by_company_user_id,
      confirmation_notes: employee.confirmation_notes,
      exit_date: employee.exit_date,
      reports_to: employee.reports_to,
      exit_reason: employee.exit_reason,
      notes: employee.notes,
      metadata: employee.metadata,
      status_changed_at: employee.status_changed_at,
      status_changed_by_company_user_id:
        employee.status_changed_by_company_user_id,
      created_at: employee.created_at,
      updated_at: employee.updated_at,
      primary_branch: this.mapBranch(employee.primary_branch),
      primary_department: this.mapDepartment(employee.primary_department),
      primary_position: this.mapPosition(employee.primary_position),
      position: this.mapPosition(employee.primary_position),
      grade: this.mapGrade(employee.grade),
      cost_center: this.mapCostCenter(employee.cost_center),
      manager: employee.manager
        ? {
            id: employee.manager.id,
            employee_no: employee.manager.employee_no,
            first_name: employee.manager.first_name,
            last_name: employee.manager.last_name,
            profile_photo_url: managerAvatar?.profile_photo_url ?? null,
            uploaded_profile_photo_url:
              managerAvatar?.uploaded_profile_photo_url ?? null,
            profile_photo_source: managerAvatar?.profile_photo_source ?? 'none',
            company_user: this.mapMembershipWithoutAccessDetails(
              employee.manager.company_user,
            ),
          }
        : null,
      departments:
        employee.department_assignments?.map((assignment) => ({
          id: assignment.id,
          department_id: assignment.department_id,
          is_primary: assignment.is_primary,
          department: this.mapDepartment(assignment.department),
        })) ?? [],
      position_assignments:
        employee.position_assignments?.map((assignment) => ({
          id: assignment.id,
          position_id: assignment.position_id,
          is_primary: assignment.is_primary,
          start_date: assignment.start_date,
          end_date: assignment.end_date,
          assignment_type: assignment.assignment_type,
          status: assignment.status,
          notes: assignment.notes,
          position: this.mapPosition(assignment.position),
        })) ?? [],
      contacts: this.sortPrimaryFirst(
        employee.contacts?.filter(
          (contact) => !this.isArchivedContact(contact),
        ),
      ).map((contact) => this.mapContact(contact)),
      addresses: this.sortPrimaryFirst(
        employee.addresses?.filter(
          (address) => !this.isArchivedAddress(address),
        ),
      ).map((address) => this.mapAddress(address)),
      relatives: contactPolicy
        ? this.sortPrimaryFirst(
            employee.relatives?.filter(isActiveFamilyContact),
          ).map((relative) =>
            this.mapRelative(relative, contactPolicy.allow_address),
          )
        : [],
      family_contact_requirements: contactPolicy
        ? {
            ...familyContactRequirements(
              employee.relatives ?? [],
              contactPolicy,
            ),
            include_in_profile_completion:
              contactPolicy.include_in_profile_completion,
          }
        : undefined,
      identifications: this.sortPrimaryFirst(
        employee.identifications?.filter(
          (identification) => !this.isArchivedIdentification(identification),
        ),
      ).map((identification) =>
        this.mapIdentification(
          identification,
          employee.company_id,
          visibility.identificationNumber,
          visibility.identificationCopy,
        ),
      ),
      bank_accounts: this.sortPrimaryFirst(
        employee.bank_accounts.filter(
          (bankAccount) => !this.isArchivedBankAccount(bankAccount),
        ),
      ).map((bankAccount) =>
        this.mapBankAccount(bankAccount, visibility.bankNumber),
      ),
      academic_qualifications:
        employee.academic_qualifications
          ?.filter(
            (academicQualification) =>
              !this.isArchivedAcademicQualification(academicQualification),
          )
          .map((academicQualification) =>
            this.mapAcademicQualification(academicQualification),
          ) ?? [],
      professional_qualifications:
        employee.professional_qualifications
          ?.filter(
            (professionalQualification) =>
              !this.isArchivedProfessionalQualification(
                professionalQualification,
              ),
          )
          .map((professionalQualification) =>
            this.mapProfessionalQualification(professionalQualification),
          ) ?? [],
      experience_details:
        employee.experience_details
          ?.filter(
            (experienceDetail) =>
              !this.isArchivedExperienceDetail(experienceDetail),
          )
          .map((experienceDetail) =>
            this.mapExperienceDetail(experienceDetail),
          ) ?? [],
      company_user: this.mapMembership(employee.company_user),
      documents: includeDocuments
        ? (employee.documents
            ?.filter(
              (document) =>
                !this.isArchivedDocument(document) &&
                (includeFamilyContacts ||
                  document.type !== FAMILY_DOCUMENT_TYPE),
            )
            .map((document) => this.mapDocument(document)) ?? [])
        : undefined,
    };
  }

  private buildEmployeeRelations(includeDocuments = false) {
    return {
      company_user: {
        user: true,
        employee: {
          default_avatar: true,
        },
      },
      default_avatar: true,
      primary_branch: true,
      primary_department: {
        branch: true,
        parent: true,
      },
      primary_position: true,
      grade: true,
      cost_center: true,
      manager: {
        company_user: {
          user: true,
          employee: {
            default_avatar: true,
          },
        },
        default_avatar: true,
      },
      department_assignments: {
        department: {
          branch: true,
          parent: true,
        },
      },
      position_assignments: {
        position: true,
      },
      contacts: true,
      addresses: true,
      relatives: true,
      identifications: true,
      bank_accounts: true,
      academic_qualifications: {
        uploaded_by: {
          user: true,
          employee: true,
        },
      },
      professional_qualifications: {
        uploaded_by: {
          user: true,
          employee: true,
        },
      },
      experience_details: true,
      ...(includeDocuments
        ? {
            documents: {
              uploaded_by: {
                user: true,
                employee: true,
              },
            },
          }
        : {}),
    };
  }

  private async findMembershipByUserId(
    companyId: number,
    userId: number,
    manager?: EntityManager,
  ): Promise<CompanyUser | null> {
    const repository = this.getCompanyUserRepository(manager);

    return repository.findOne({
      where: {
        company_id: companyId,
        user_id: userId,
        status: 'active',
      },
      relations: {
        user: true,
        employee: {
          default_avatar: true,
        },
        role_assignments: {
          role: {
            permissions: true,
          },
        },
        permission_assignments: {
          permission: true,
        },
      },
    });
  }

  private async findMembershipByCompanyUserId(
    companyId: number,
    companyUserId: number,
    manager?: EntityManager,
  ): Promise<CompanyUser | null> {
    const repository = this.getCompanyUserRepository(manager);

    return repository.findOne({
      where: {
        id: companyUserId,
        company_id: companyId,
        status: 'active',
      },
      relations: {
        user: true,
        employee: {
          default_avatar: true,
        },
        role_assignments: {
          role: {
            permissions: true,
          },
        },
        permission_assignments: {
          permission: true,
        },
      },
    });
  }

  private getPrimaryContactValue(
    contacts: EmployeeContactInputDto[] | undefined,
    field: 'email' | 'phone_number',
  ): string | null {
    if (!contacts?.length) {
      return null;
    }

    const primaryContact = contacts.find(
      (contact) => contact.is_primary && contact[field],
    );

    if (primaryContact?.[field]) {
      return primaryContact[field];
    }

    const anyContact = contacts.find((contact) => contact[field]);
    return anyContact?.[field] ?? null;
  }

  private async resolveCompanyMembershipForEmployeeCreation(
    companyId: number,
    createEmployeeDto: CreateEmployeeDto,
    manager: EntityManager,
    roleAssignment?: {
      roleIds: number[];
      roleScopes?: Record<number, RoleAssignmentScopeDto>;
      actor: AuthenticatedUser;
    },
  ): Promise<CompanyUser> {
    const userRepository = this.getUserRepository(manager);

    const email = this.getPrimaryContactValue(
      createEmployeeDto.contacts,
      'email',
    );
    const phone = normalizeTanzaniaOrUgandaPhone(
      this.getPrimaryContactValue(createEmployeeDto.contacts, 'phone_number'),
    );

    if (!email || !phone) {
      throw new BadRequestException(
        'Employee contact details must include an email and a valid Tanzanian (+255) or Ugandan (+256) phone number',
      );
    }

    // Serialise concurrent registrations for the same email/phone until this
    // transaction commits, so the second one finds and reuses the new user
    // instead of failing on the unique constraint.
    for (const lockKey of [
      `user-email:${email.trim().toLowerCase()}`,
      `user-phone:${phone}`,
    ].sort()) {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        lockKey,
      ]);
    }

    // Emails are matched case-insensitively: not every path that creates
    // users lower-cases them.
    const existingByEmail = await userRepository.findOne({
      where: {
        email: Raw((alias) => `LOWER(${alias}) = LOWER(:email)`, {
          email: email.trim(),
        }),
      },
    });
    const existingByPhone = await userRepository.findOne({
      where: { phone },
    });

    if (
      existingByEmail &&
      existingByPhone &&
      existingByEmail.id !== existingByPhone.id
    ) {
      throw new ConflictException(
        'Email and phone belong to different existing users',
      );
    }

    if (existingByEmail && existingByEmail.phone !== phone) {
      throw new ConflictException(
        'This email already exists with a different phone number',
      );
    }

    if (
      existingByPhone &&
      existingByPhone.email.trim().toLowerCase() !== email.trim().toLowerCase()
    ) {
      throw new ConflictException(
        'This phone number already exists with a different email address',
      );
    }

    const user =
      existingByEmail ??
      existingByPhone ??
      (await userRepository.save(
        userRepository.create({
          user_no: await this.usersService.generateUserNo(manager),
          first_name: createEmployeeDto.first_name,
          last_name: createEmployeeDto.last_name,
          phone,
          email,
          password: await hashPassword(
            this.usersService.resolveEmployeeInitialPassword(),
          ),
          status: 'active',
          user_type: 'COMPANY_USER',
          is_email_verified: false,
          must_set_password: true,
        }),
      ));

    let membership = await this.findMembershipByUserId(
      companyId,
      user.id,
      manager,
    );

    // Adds the membership if missing and, when HR picked a role in the
    // registration form, grants it (idempotent; delegation is checked).
    if (!membership || roleAssignment) {
      await this.companiesService.addUserToCompany(
        user.id,
        companyId,
        roleAssignment
          ? {
              roleIds: roleAssignment.roleIds,
              roleScopes: roleAssignment.roleScopes,
              actor: roleAssignment.actor,
            }
          : undefined,
        manager,
      );
      membership = await this.findMembershipByUserId(
        companyId,
        user.id,
        manager,
      );
    }

    if (!membership) {
      throw new NotFoundException('Company membership could not be created');
    }

    return membership;
  }

  private async findEmployeeByIdOrFail(
    companyId: number,
    employeeId: number,
    manager?: EntityManager,
  ): Promise<Employee> {
    const employee = await this.getEmployeeRepository(manager).findOne({
      where: {
        id: employeeId,
        company_id: companyId,
      },
      relations: this.buildEmployeeRelations(true),
    });

    if (!employee) {
      throw new NotFoundException('Employee not found');
    }

    return employee;
  }

  private normalizeDepartmentInputs(
    departments: EmployeeDepartmentInputDto[] | undefined,
    primaryDepartmentId: number | null | undefined,
    existingAssignments: EmployeeDepartment[] = [],
  ): EmployeeDepartmentInputDto[] {
    const inputs =
      departments !== undefined
        ? departments.map((department) => ({
            department_id: department.department_id,
            is_primary: department.is_primary ?? false,
          }))
        : existingAssignments.map((assignment) => ({
            department_id: assignment.department_id,
            is_primary: assignment.is_primary,
          }));

    const unique = new Map<number, EmployeeDepartmentInputDto>();
    inputs.forEach((input) => {
      unique.set(input.department_id, input);
    });

    const normalized = Array.from(unique.values());

    if (primaryDepartmentId === null) {
      return normalized.map((input) => ({
        ...input,
        is_primary: false,
      }));
    }

    if (typeof primaryDepartmentId === 'number') {
      if (
        !normalized.some((input) => input.department_id === primaryDepartmentId)
      ) {
        normalized.push({
          department_id: primaryDepartmentId,
          is_primary: true,
        });
      }

      return normalized.map((input) => ({
        ...input,
        is_primary: input.department_id === primaryDepartmentId,
      }));
    }

    const primaryInputs = normalized.filter((input) => input.is_primary);
    if (primaryInputs.length > 1) {
      throw new BadRequestException(
        'Only one employee department assignment can be primary',
      );
    }

    if (primaryInputs.length === 0 && normalized.length === 1) {
      normalized[0].is_primary = true;
    }

    return normalized;
  }

  private normalizeContactInputs(
    contacts: EmployeeContactInputDto[],
  ): EmployeeContactInputDto[] {
    const normalized = contacts.map((contact) => ({
      contact_type: contact.contact_type,
      phone_number:
        this.normalizeOptionalString(contact.phone_number) ?? undefined,
      email:
        this.normalizeOptionalString(contact.email)?.toLowerCase() ?? undefined,
      is_primary: contact.is_primary ?? false,
      is_verified: contact.is_verified ?? false,
      notes: this.normalizeOptionalString(contact.notes) ?? undefined,
    }));

    normalized.forEach((contact) => {
      if (!contact.phone_number && !contact.email) {
        throw new BadRequestException(
          'Each employee contact must include at least a phone number or an email address',
        );
      }
    });

    this.ensureSinglePrimaryPerGroup(
      normalized,
      (contact) => contact.contact_type,
      'Only one primary contact is allowed per contact type',
    );

    const grouped = new Map<ContactTypeEnum, EmployeeContactInputDto[]>();
    normalized.forEach((contact) => {
      const items = grouped.get(contact.contact_type) ?? [];
      items.push(contact);
      grouped.set(contact.contact_type, items);
    });

    grouped.forEach((items) => {
      if (items.length === 1 && !items[0].is_primary) {
        items[0].is_primary = true;
      }
    });

    return normalized;
  }

  private normalizeAddressInputs(
    addresses: EmployeeAddressInputDto[],
  ): EmployeeAddressInputDto[] {
    const normalized = addresses.map((address) => ({
      address_line_1:
        this.normalizeOptionalString(address.address_line_1) ?? undefined,
      address_line_2:
        this.normalizeOptionalString(address.address_line_2) ?? undefined,
      city: this.normalizeOptionalString(address.city) ?? undefined,
      state: this.normalizeOptionalString(address.state) ?? undefined,
      country: this.normalizeOptionalString(address.country) ?? undefined,
      postal_code:
        this.normalizeOptionalString(address.postal_code) ?? undefined,
      address_type: address.address_type,
      is_primary: address.is_primary ?? false,
    }));

    normalized.forEach((address) => {
      if (
        !address.address_line_1 &&
        !address.address_line_2 &&
        !address.city &&
        !address.state &&
        !address.country &&
        !address.postal_code
      ) {
        throw new BadRequestException(
          'Each employee address must include at least one address field',
        );
      }
    });

    this.ensureSinglePrimary(
      normalized,
      'Only one primary address is allowed per employee',
    );

    if (normalized.length === 1 && !normalized[0].is_primary) {
      normalized[0].is_primary = true;
    }

    return normalized;
  }

  private normalizeRelativeInputs(
    relatives: EmployeeRelativeInputDto[],
  ): EmployeeRelativeInputDto[] {
    const normalized = relatives.map((relative) => ({
      full_name: relative.full_name.trim(),
      relationship: relative.relationship.trim(),
      phone: this.normalizeOptionalString(relative.phone) ?? undefined,
      email:
        this.normalizeOptionalString(relative.email)?.toLowerCase() ??
        undefined,
      address: this.normalizeOptionalString(relative.address) ?? undefined,
      occupation:
        this.normalizeOptionalString(relative.occupation) ?? undefined,
      is_emergency_contact: relative.is_emergency_contact ?? false,
      is_primary: relative.is_primary ?? false,
    }));

    this.ensureSinglePrimary(
      normalized,
      'Only one primary relative or emergency contact is allowed per employee',
    );

    if (normalized.length === 1 && !normalized[0].is_primary) {
      normalized[0].is_primary = true;
    }

    return normalized;
  }

  private normalizeIdentificationInputs(
    identifications: EmployeeIdentificationInputDto[],
    existing: EmployeeIdentification[] = [],
  ): EmployeeIdentificationInputDto[] {
    const normalized = identifications.map((identification) => ({
      identification_type: identification.identification_type,
      identification_number: this.resolveBulkEmployeeNumber(
        identification.identification_number,
        existing
          .filter(
            (item) =>
              !this.isArchivedIdentification(item) &&
              item.identification_type === identification.identification_type,
          )
          .map((item) => item.identification_number),
      ),
      issued_country:
        this.normalizeOptionalString(identification.issued_country) ??
        undefined,
      issue_date: identification.issue_date,
      issuing_authority:
        this.normalizeOptionalString(identification.issuing_authority) ??
        undefined,
      document_url:
        this.normalizeOptionalString(identification.document_url) ?? undefined,
      expiry_date: identification.expiry_date,
      is_primary: identification.is_primary ?? false,
    }));

    this.ensureSinglePrimaryPerGroup(
      normalized,
      (identification) => identification.identification_type,
      'Only one primary identification is allowed per identification type',
    );

    const grouped = new Map<
      IdentificationTypeEnum,
      EmployeeIdentificationInputDto[]
    >();
    normalized.forEach((identification) => {
      const items = grouped.get(identification.identification_type) ?? [];
      items.push(identification);
      grouped.set(identification.identification_type, items);
    });

    grouped.forEach((items) => {
      if (items.length === 1 && !items[0].is_primary) {
        items[0].is_primary = true;
      }
    });

    return normalized;
  }

  private normalizeBankAccountInputs(
    bankAccounts: EmployeeBankAccountInputDto[],
    employee: Pick<Employee, 'first_name' | 'middle_name' | 'last_name'>,
    existing: EmployeeBankAccount[] = [],
  ): EmployeeBankAccountInputDto[] {
    const employeeName = this.buildEmployeeDisplayName(employee);
    const normalized = bankAccounts.map((bankAccount) => ({
      bank_name:
        this.normalizeOptionalString(bankAccount.bank_name) ?? undefined,
      account_name:
        this.normalizeOptionalString(bankAccount.account_name) ??
        (employeeName || undefined),
      account_number: this.resolveBulkEmployeeNumber(
        bankAccount.account_number,
        existing
          .filter((item) => !this.isArchivedBankAccount(item))
          .map((item) => item.account_number),
      ),
      branch_name:
        this.normalizeOptionalString(bankAccount.branch_name) ?? undefined,
      bank_code:
        this.normalizeOptionalString(bankAccount.bank_code)?.toUpperCase() ??
        undefined,
      bank_branch_code:
        this.normalizeOptionalString(bankAccount.bank_branch_code) ?? undefined,
      account_currency:
        this.normalizeOptionalString(
          bankAccount.account_currency,
        )?.toUpperCase() ?? 'TZS',
      account_type:
        this.normalizeOptionalString(bankAccount.account_type) ?? undefined,
      swift_code:
        this.normalizeOptionalString(bankAccount.swift_code) ?? undefined,
      mobile_money_provider:
        this.normalizeOptionalString(bankAccount.mobile_money_provider) ??
        undefined,
      verification_status: 'PENDING',
      effective_from:
        this.normalizeOptionalString(bankAccount.effective_from) ?? undefined,
      effective_to:
        this.normalizeOptionalString(bankAccount.effective_to) ?? undefined,
      is_primary: bankAccount.is_primary ?? false,
    }));

    normalized.forEach((bankAccount) => {
      if (!bankAccount.bank_name && !bankAccount.mobile_money_provider) {
        throw new BadRequestException(
          'Each bank account must include either a bank name or a mobile money provider',
        );
      }
    });

    this.ensureSinglePrimary(
      normalized,
      'Only one primary bank account is allowed per employee',
    );

    if (normalized.length === 1 && !normalized[0].is_primary) {
      normalized[0].is_primary = true;
    }

    return normalized;
  }

  private normalizeAcademicQualificationInputs(
    academicQualifications: EmployeeAcademicQualificationInputDto[],
  ): EmployeeAcademicQualificationInputDto[] {
    const normalized = academicQualifications.map((academicQualification) => ({
      country_of_residence: academicQualification.country_of_residence.trim(),
      education_level: academicQualification.education_level.trim(),
      institution_name: academicQualification.institution_name.trim(),
      degree_or_certificate: academicQualification.degree_or_certificate.trim(),
      field_of_study: academicQualification.field_of_study.trim(),
      start_date: academicQualification.start_date,
      end_date: academicQualification.end_date,
      academic_certificate_document_url:
        academicQualification.academic_certificate_document_url.trim(),
    }));

    normalized.forEach((academicQualification) => {
      this.assertDateOrder(
        academicQualification.start_date,
        academicQualification.end_date,
        'Academic qualification end_date cannot be before start_date',
      );
    });

    return normalized;
  }

  private normalizeProfessionalQualificationInputs(
    professionalQualifications: EmployeeProfessionalQualificationInputDto[],
  ): EmployeeProfessionalQualificationInputDto[] {
    const normalized = professionalQualifications.map(
      (professionalQualification) => ({
        country_of_residence:
          professionalQualification.country_of_residence.trim(),
        institution_name: professionalQualification.institution_name.trim(),
        programme_name: professionalQualification.programme_name.trim(),
        issuing_organization:
          professionalQualification.issuing_organization.trim(),
        issue_date: professionalQualification.issue_date,
        expiry_date: professionalQualification.expiry_date,
        professional_certificate_document_url:
          professionalQualification.professional_certificate_document_url.trim(),
      }),
    );

    normalized.forEach((professionalQualification) => {
      if (professionalQualification.expiry_date) {
        this.assertDateOrder(
          professionalQualification.issue_date,
          professionalQualification.expiry_date,
          'Professional qualification expiry_date cannot be before issue_date',
        );
      }
    });

    return normalized;
  }

  private normalizeExperienceInputs(
    experienceDetails: EmployeeExperienceInputDto[],
  ): EmployeeExperienceInputDto[] {
    const normalized = experienceDetails.map((experienceDetail) => {
      const currentlyWorking = experienceDetail.currently_working ?? false;

      return {
        company_name: experienceDetail.company_name.trim(),
        job_title: experienceDetail.job_title.trim(),
        responsibilities_description:
          experienceDetail.responsibilities_description.trim(),
        start_date: experienceDetail.start_date,
        end_date: currentlyWorking ? undefined : experienceDetail.end_date,
        currently_working: currentlyWorking,
      };
    });

    normalized.forEach((experienceDetail) => {
      if (experienceDetail.currently_working) {
        return;
      }

      if (!experienceDetail.end_date) {
        throw new BadRequestException(
          'Experience end_date is required when currently_working is false',
        );
      }

      this.assertDateOrder(
        experienceDetail.start_date,
        experienceDetail.end_date,
        'Experience end_date cannot be before start_date',
      );
    });

    return normalized;
  }

  private async resolveBranch(
    companyId: number,
    branchId: number | null | undefined,
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<Branch | null> {
    if (!branchId) {
      return null;
    }

    const branch = await this.getBranchRepository(manager).findOne({
      where: {
        id: branchId,
        company_id: companyId,
      },
    });

    if (!branch) {
      throw new NotFoundException('Branch not found');
    }

    await this.hrAccessService.assertCanAccessBranch(actor, branch.id);
    return branch;
  }

  private async resolvePosition(
    companyId: number,
    positionId: number | null | undefined,
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<Position | null> {
    if (!positionId) {
      return null;
    }

    const position = await this.getPositionRepository(manager).findOne({
      where: {
        id: positionId,
        company_id: companyId,
      },
    });

    if (!position) {
      throw new NotFoundException('Position not found');
    }

    if (position.branch_id) {
      await this.hrAccessService.assertCanAccessBranch(
        actor,
        position.branch_id,
      );
    }

    return position;
  }

  private async resolveManager(
    companyId: number,
    managerEmployeeId: number | null | undefined,
    actor: AuthenticatedUser,
    currentEmployeeId?: number,
    manager?: EntityManager,
  ): Promise<Employee | null> {
    if (!managerEmployeeId) {
      return null;
    }

    if (currentEmployeeId && currentEmployeeId === managerEmployeeId) {
      throw new BadRequestException('An employee cannot report to themselves');
    }

    const repository = this.getEmployeeRepository(manager);
    const employee = await repository.findOne({
      where: {
        id: managerEmployeeId,
        company_user: {
          company_id: companyId,
        },
      },
      relations: {
        primary_branch: true,
        department_assignments: {
          department: true,
        },
      },
    });

    if (!employee) {
      throw new NotFoundException('Reporting manager not found');
    }

    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    return employee;
  }

  private async resolveDepartmentAssignments(
    companyId: number,
    departments: EmployeeDepartmentInputDto[] | undefined,
    primaryDepartmentId: number | null | undefined,
    actor: AuthenticatedUser,
    existingAssignments: EmployeeDepartment[] = [],
    manager?: EntityManager,
  ): Promise<{
    assignments: Array<{ department: Department; is_primary: boolean }>;
    primaryDepartment: Department | null;
  }> {
    const normalized = this.normalizeDepartmentInputs(
      departments,
      primaryDepartmentId,
      existingAssignments,
    );

    if (!normalized.length) {
      return {
        assignments: [],
        primaryDepartment: null,
      };
    }

    const departmentsById = await this.getDepartmentRepository(manager).find({
      where: normalized.map((assignment) => ({
        id: assignment.department_id,
        company_id: companyId,
      })),
      relations: {
        branch: true,
        parent: true,
      },
    });

    if (departmentsById.length !== normalized.length) {
      throw new NotFoundException(
        'One or more employee departments were not found',
      );
    }

    const entityMap = new Map(
      departmentsById.map((department) => [department.id, department]),
    );

    for (const department of departmentsById) {
      if (department.branch_id) {
        await this.hrAccessService.assertCanAccessBranch(
          actor,
          department.branch_id,
        );
      }
    }

    const assignments = normalized.map((assignment) => ({
      department: entityMap.get(assignment.department_id)!,
      is_primary: assignment.is_primary ?? false,
    }));

    return {
      primaryDepartment:
        assignments.find((assignment) => assignment.is_primary)?.department ??
        null,
      assignments,
    };
  }

  private async resolveEmployeeGrade(
    companyId: number,
    gradeId: number | null | undefined,
    manager?: EntityManager,
  ): Promise<EmployeeGrade | null> {
    if (gradeId == null) {
      return null;
    }

    const grade = await this.getEmployeeGradeRepository(manager).findOne({
      where: { id: gradeId, company_id: companyId },
    });

    if (!grade) {
      throw new NotFoundException('Employee grade not found');
    }

    return grade;
  }

  private async resolveCostCenter(
    companyId: number,
    costCenterId: number | null | undefined,
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<CostCenter | null> {
    if (costCenterId == null) {
      return null;
    }

    const costCenter = await this.getCostCenterRepository(manager).findOne({
      where: { id: costCenterId, company_id: companyId },
    });

    if (!costCenter) {
      throw new NotFoundException('Cost center not found');
    }

    if (costCenter.branch_id) {
      await this.hrAccessService.assertCanAccessBranch(
        actor,
        costCenter.branch_id,
      );
    }

    if (costCenter.department_id) {
      await this.hrAccessService.assertCanAccessDepartment(
        actor,
        costCenter.department_id,
      );
    }

    return costCenter;
  }

  private buildEmployeeAuditSnapshot(employee: Partial<Employee>) {
    return {
      company_user_id: employee.company_user_id ?? null,
      employee_no: employee.employee_no ?? null,
      first_name: employee.first_name ?? null,
      middle_name: employee.middle_name ?? null,
      last_name: employee.last_name ?? null,
      preferred_name: employee.preferred_name ?? null,
      gender: employee.gender ?? null,
      date_of_birth: employee.date_of_birth ?? null,
      marital_status: employee.marital_status ?? null,
      nationality: employee.nationality ?? null,
      employment_type: employee.employment_type ?? null,
      employee_category: employee.employee_category ?? null,
      working_arrangement: employee.working_arrangement ?? null,
      hire_date: employee.hire_date ?? null,
      notes: employee.notes ?? null,
      metadata: employee.metadata ?? null,
      default_avatar_id: employee.default_avatar_id ?? null,
      profile_image_source: employee.profile_image_source ?? null,
      identifications:
        employee.identifications?.map((value) => ({
          id: value.id,
          type: value.identification_type,
          number_masked: this.maskAuditNumber(value.identification_number),
          verified: value.is_verified,
        })) ?? null,
      bank_accounts:
        employee.bank_accounts?.map((value) => this.bankAuditSnapshot(value)) ??
        null,
    };
  }

  private maskAuditNumber(value: string | null | undefined): string | null {
    return value
      ? `${'*'.repeat(Math.max(value.length - 4, 0))}${value.slice(-4)}`
      : null;
  }

  private bankAuditSnapshot(value: EmployeeBankAccount) {
    return {
      id: value.id,
      bank_name: value.bank_name,
      account_number_masked: this.maskAuditNumber(value.account_number),
      verification_status: value.verification_status,
      verified_by_company_user_id: value.verified_by_company_user_id,
    };
  }

  private async assertIdentifierAvailable(
    companyId: number,
    employeeId: number,
    type: IdentificationTypeEnum,
    rawNumber: string,
    manager?: EntityManager,
  ): Promise<void> {
    // "Other" is free text with no uniqueness meaning; every real ID type is
    // unique per company.
    if (type === IdentificationTypeEnum.OTHER) return;
    const isDigitsOnly = [
      IdentificationTypeEnum.NATIONAL_ID,
      IdentificationTypeEnum.TAX_ID,
    ].includes(type);
    if (isDigitsOnly) {
      const digits = rawNumber.replace(/[^0-9]/g, '');
      const length = type === IdentificationTypeEnum.NATIONAL_ID ? 20 : 9;
      if (digits.length !== length || !/^[0-9\s-]+$/.test(rawNumber)) {
        throw new BadRequestException(
          `${type === IdentificationTypeEnum.NATIONAL_ID ? 'NIDA' : 'TIN'} must contain ${length} digits`,
        );
      }
    }
    // Compare ignoring spaces, dashes and case (digits-only types reduce to
    // the same digit string as before).
    const number = rawNumber.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (!number) return;
    const repository = this.getEmployeeIdentificationRepository(manager);
    const duplicate = await repository
      .createQueryBuilder('identification')
      .innerJoin(
        Employee,
        'employee',
        'employee.id = identification.employee_id',
      )
      .where('employee.company_id = :companyId', { companyId })
      .andWhere('identification.employee_id <> :employeeId', { employeeId })
      .andWhere('identification.identification_type = :type', { type })
      .andWhere('identification.identification_number NOT LIKE :archived', {
        archived: `${ARCHIVED_IDENTIFICATION_PREFIX}%`,
      })
      .andWhere(
        "upper(regexp_replace(identification.identification_number, '[^A-Za-z0-9]', '', 'g')) = :number",
        { number },
      )
      .getOne();
    if (duplicate)
      throw new ConflictException(
        'This identifier belongs to another employee in the company',
      );
  }

  private buildEmployeeEntityPayload(
    dto: Record<string, unknown>,
    branch: Branch | null,
    primaryDepartment: Department | null,
    primaryPosition: Position | null,
    managerEmployee: Employee | null,
  ): Partial<Employee> {
    const payload: Partial<Employee> = {};

    const directFields: Array<keyof Employee> = [
      'first_name',
      'middle_name',
      'last_name',
      'preferred_name',
      'gender',
      'date_of_birth',
      'marital_status',
      'nationality',
      'profile_photo_url',
      'profile_image_source',
      'default_avatar_id',
      'employment_status',
      'employment_type',
      'employee_category',
      'working_arrangement',
      'hire_date',
      'probation_required',
      'probation_start_date',
      'probation_end_date',
      'confirmation_due_date',
      'confirmation_date',
      'confirmation_status',
      'confirmation_notes',
      'exit_date',
      'exit_reason',
      'notes',
      'metadata',
    ];

    for (const field of directFields) {
      if (field in dto) {
        if (dto[field] === undefined) {
          continue;
        }

        if (field === 'gender') {
          payload.gender = this.normalizeGender(dto[field]);
          continue;
        }

        (payload as Record<string, unknown>)[field] = dto[field];
      }
    }

    if ('primary_branch_id' in dto) {
      payload.primary_branch_id = branch?.id ?? null;
    }

    if ('primary_department_id' in dto || 'departments' in dto) {
      payload.primary_department_id = primaryDepartment?.id ?? null;
    }

    if ('primary_position_id' in dto || 'position_id' in dto) {
      payload.primary_position_id = primaryPosition?.id ?? null;
    }

    if ('reports_to' in dto) {
      payload.reports_to = managerEmployee?.id ?? null;
    }

    return payload;
  }

  private normalizeGender(value: unknown): 'male' | 'female' {
    if (typeof value !== 'string') {
      throw new BadRequestException('gender is required');
    }

    const normalized = value.trim().toLowerCase();
    if (normalized !== 'male' && normalized !== 'female') {
      throw new BadRequestException('gender must be either "male" or "female"');
    }

    return normalized;
  }

  private isDataUrlProfilePhoto(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      value.trim().toLowerCase().startsWith('data:image/')
    );
  }

  private buildBase64ProfilePhotoFile(
    value: string,
    employee: Employee,
  ): Base64FileDto {
    const mimeTypeMatch = value.match(/^data:([^;]+);base64,/i);
    const mimeType = mimeTypeMatch?.[1]?.trim().toLowerCase() ?? 'image/png';
    const extensionMap: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
    };
    const extension = extensionMap[mimeType];

    if (!extension) {
      throw new BadRequestException(
        'profile_photo_url must be a JPEG, PNG, or WEBP image.',
      );
    }

    const normalizedPayload = value
      .trim()
      .replace(/^data:[^;]+;base64,/i, '')
      .replace(/\s+/g, '');
    const buffer = Buffer.from(normalizedPayload, 'base64');

    return {
      fileName: `employee-${employee.employee_no || employee.id || 'profile'}.${extension}`,
      fileSize: buffer.length,
      mimeType,
      fileString: value.trim(),
    };
  }

  private async applyProfileImageSelection(
    companyId: number,
    employee: Employee,
    dto: Partial<EmployeeMutationDto>,
  ) {
    const previousManagedProfilePhoto = employee.profile_photo_url;

    if ('default_avatar_id' in dto) {
      const requestedAvatarId = dto.default_avatar_id ?? null;
      if (requestedAvatarId === null) {
        employee.default_avatar_id = null;
        employee.default_avatar = null;
      } else {
        const selectedAvatar =
          await this.defaultAvatarsService.assertAvatarAvailableForEmployee(
            companyId,
            requestedAvatarId,
            employee.gender,
          );
        employee.default_avatar_id = selectedAvatar.id;
        employee.default_avatar = selectedAvatar;
      }
    }

    if ('profile_photo_url' in dto && dto.profile_photo_url !== undefined) {
      const requestedProfilePhotoUrl: unknown = dto.profile_photo_url;

      if (this.isDataUrlProfilePhoto(requestedProfilePhotoUrl)) {
        const storedFile = await this.filesService.saveBase64File(
          this.buildBase64ProfilePhotoFile(requestedProfilePhotoUrl, employee),
          {
            directorySegments: ['profile-photos', `company-${companyId}`],
            fileNamePrefix: `employee-${employee.employee_no || employee.id || 'profile'}`,
            allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
            maxFileSizeBytes: 5 * 1024 * 1024,
            validateFileSignature: true,
          },
        );

        employee.profile_photo_url = storedFile.publicPath;
      } else {
        employee.profile_photo_url =
          typeof requestedProfilePhotoUrl === 'string'
            ? requestedProfilePhotoUrl.trim() || null
            : null;
      }
    }

    if (employee.default_avatar_id) {
      employee.profile_image_source = ProfileImageSourceEnum.DEFAULT_AVATAR;
    } else if (this.isDataUrlProfilePhoto(dto.profile_photo_url)) {
      employee.profile_image_source = ProfileImageSourceEnum.UPLOADED;
    } else if (!employee.profile_photo_url) {
      employee.profile_image_source = null;
    } else {
      employee.profile_image_source = ProfileImageSourceEnum.UPLOADED;
    }

    if (
      employee.profile_image_source === ProfileImageSourceEnum.DEFAULT_AVATAR &&
      !employee.default_avatar_id
    ) {
      throw new BadRequestException(
        'A default avatar must be selected before using it as the profile image.',
      );
    }

    if (
      previousManagedProfilePhoto &&
      previousManagedProfilePhoto !== employee.profile_photo_url &&
      employee.profile_photo_url?.startsWith('/uploads/profile-photos/')
    ) {
      await this.filesService.removeManagedFile(previousManagedProfilePhoto);
    }
  }

  private async saveDepartmentAssignments(
    employeeId: number,
    assignments: Array<{ department: Department; is_primary: boolean }>,
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getEmployeeDepartmentRepository(manager);
    await repository.delete({ employee_id: employeeId });

    if (!assignments.length) {
      return;
    }

    await repository.save(
      assignments.map((assignment) =>
        repository.create({
          employee_id: employeeId,
          department_id: assignment.department.id,
          is_primary: assignment.is_primary,
        }),
      ),
    );
  }

  private getTodayDate(): string {
    return formatDateOnly(new Date());
  }

  private async syncPrimaryPositionAssignments(
    companyId: number,
    employee: Employee,
    primaryPosition: Position | null,
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getEmployeePositionRepository(manager);
    const today = this.getTodayDate();

    await repository
      .createQueryBuilder()
      .update(EmployeePosition)
      .set({
        is_primary: false,
        status: EmployeePositionStatusEnum.COMPLETED,
        end_date: today,
        ended_by_company_user_id: actor.companyMembershipId ?? null,
      })
      .where('company_id = :companyId', { companyId })
      .andWhere('employee_id = :employeeId', { employeeId: employee.id })
      .andWhere('is_primary = :isPrimary', { isPrimary: true })
      .andWhere('status = :status', {
        status: EmployeePositionStatusEnum.ACTIVE,
      })
      .andWhere('end_date IS NULL')
      .execute();

    if (!primaryPosition) {
      return;
    }

    const existingQuery = repository
      .createQueryBuilder('employeePosition')
      .where('employeePosition.company_id = :companyId', { companyId })
      .andWhere('employeePosition.employee_id = :employeeId', {
        employeeId: employee.id,
      })
      .andWhere('employeePosition.position_id = :positionId', {
        positionId: primaryPosition.id,
      })
      .andWhere('employeePosition.is_primary = :isPrimary', { isPrimary: true })
      .andWhere('employeePosition.status = :status', {
        status: EmployeePositionStatusEnum.ACTIVE,
      })
      .andWhere('employeePosition.end_date IS NULL');

    const existing = await existingQuery.getOne();

    if (existing) {
      return;
    }

    await repository.save(
      repository.create({
        company_id: companyId,
        employee_id: employee.id,
        position_id: primaryPosition.id,
        is_primary: true,
        start_date: employee.hire_date ?? today,
        end_date: null,
        assignment_type: EmployeePositionAssignmentTypeEnum.PRIMARY,
        status: EmployeePositionStatusEnum.ACTIVE,
        notes: 'Auto-synced from employee primary position',
        assignment_reason: 'Initial employee assignment',
        assigned_by_company_user_id: actor.companyMembershipId ?? null,
      }),
    );
  }

  private async saveEmployeeContacts(
    employeeId: number,
    contacts: EmployeeContactInputDto[],
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getEmployeeContactRepository(manager);
    await repository.delete({ employee_id: employeeId });

    if (!contacts.length) {
      return;
    }

    await repository.save(
      contacts.map((contact) =>
        repository.create({
          employee_id: employeeId,
          contact_type: contact.contact_type,
          phone_number: contact.phone_number ?? null,
          email: contact.email ?? null,
          is_primary: contact.is_primary ?? false,
          is_verified: contact.is_verified ?? false,
          notes: contact.notes ?? null,
        }),
      ),
    );
  }

  private async saveEmployeeAddresses(
    employeeId: number,
    addresses: EmployeeAddressInputDto[],
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getEmployeeAddressRepository(manager);
    await repository.delete({ employee_id: employeeId });

    if (!addresses.length) {
      return;
    }

    await repository.save(
      addresses.map((address) =>
        repository.create({
          employee_id: employeeId,
          address_line_1: address.address_line_1 ?? null,
          address_line_2: address.address_line_2 ?? null,
          city: address.city ?? null,
          state: address.state ?? null,
          country: address.country ?? null,
          postal_code: address.postal_code ?? null,
          address_type: address.address_type,
          is_primary: address.is_primary ?? false,
        }),
      ),
    );
  }

  private async saveEmployeeIdentifications(
    companyId: number,
    employeeId: number,
    identifications: EmployeeIdentificationInputDto[],
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getEmployeeIdentificationRepository(manager);
    for (const identification of identifications) {
      await this.assertIdentifierAvailable(
        companyId,
        employeeId,
        identification.identification_type,
        identification.identification_number,
        manager,
      );
    }
    await repository.delete({ employee_id: employeeId });

    if (!identifications.length) {
      return;
    }

    await repository.save(
      identifications.map((identification) =>
        repository.create({
          employee_id: employeeId,
          identification_type: identification.identification_type,
          identification_number: identification.identification_number,
          issued_country: identification.issued_country ?? null,
          issue_date: identification.issue_date ?? null,
          issuing_authority: identification.issuing_authority ?? null,
          document_url: identification.document_url ?? null,
          expiry_date: identification.expiry_date ?? null,
          is_primary: identification.is_primary ?? false,
          is_verified: false,
          verified_at: null,
          verified_by_company_user_id: null,
        }),
      ),
    );
  }

  private bankAccountKey(account: {
    bank_code?: string | null;
    bank_name?: string | null;
    mobile_money_provider?: string | null;
    account_number?: string | null;
  }): string | null {
    const number = (account.account_number ?? '')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase();
    if (!number) return null;
    const institution = (
      account.bank_code ||
      account.bank_name ||
      account.mobile_money_provider ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();
    return `${institution}|${number}`;
  }

  // Account numbers are encrypted at rest (random IV), so duplicates are
  // compared after the column transformer decrypts them, not in SQL.
  private async assertBankAccountsAvailable(
    employeeId: number,
    bankAccounts: EmployeeBankAccountInputDto[],
    manager?: EntityManager,
  ): Promise<void> {
    const keys = new Set<string>();
    for (const account of bankAccounts) {
      const key = this.bankAccountKey(account);
      if (!key) continue;
      if (keys.has(key)) {
        throw new BadRequestException(
          'The same bank account is listed more than once',
        );
      }
      keys.add(key);
    }
    if (!keys.size) return;

    const employee = await this.getEmployeeRepository(manager).findOne({
      where: { id: employeeId },
      select: ['id', 'company_id'],
    });
    if (!employee) return;

    const others = await this.getEmployeeBankAccountRepository(manager)
      .createQueryBuilder('account')
      .innerJoin(Employee, 'employee', 'employee.id = account.employee_id')
      .where('employee.company_id = :companyId', {
        companyId: employee.company_id,
      })
      .andWhere('account.employee_id <> :employeeId', { employeeId })
      .andWhere('account.verification_status <> :archived', {
        archived: ARCHIVED_BANK_ACCOUNT_STATUS,
      })
      .getMany();

    if (
      others.some((account) => keys.has(this.bankAccountKey(account) ?? ''))
    ) {
      throw new ConflictException(
        'This bank account belongs to another employee in the company',
      );
    }
  }

  private async saveEmployeeBankAccounts(
    employeeId: number,
    bankAccounts: EmployeeBankAccountInputDto[],
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getEmployeeBankAccountRepository(manager);
    await this.assertBankAccountsAvailable(employeeId, bankAccounts, manager);
    await repository.delete({ employee_id: employeeId });

    if (!bankAccounts.length) {
      return;
    }

    await repository.save(
      bankAccounts.map((bankAccount) =>
        repository.create({
          employee_id: employeeId,
          bank_name: bankAccount.bank_name ?? null,
          account_name: bankAccount.account_name ?? null,
          account_number: bankAccount.account_number,
          branch_name: bankAccount.branch_name ?? null,
          bank_code: bankAccount.bank_code ?? null,
          bank_branch_code: bankAccount.bank_branch_code ?? null,
          account_currency: bankAccount.account_currency ?? 'TZS',
          account_type: bankAccount.account_type ?? null,
          swift_code: bankAccount.swift_code ?? null,
          mobile_money_provider: bankAccount.mobile_money_provider ?? null,
          verification_status: 'PENDING',
          created_by_company_user_id: actor.companyMembershipId ?? null,
          effective_from: bankAccount.effective_from ?? null,
          effective_to: bankAccount.effective_to ?? null,
          is_primary: bankAccount.is_primary ?? false,
        }),
      ),
    );
  }

  private async saveEmployeeAcademicQualifications(
    employeeId: number,
    academicQualifications: EmployeeAcademicQualificationInputDto[],
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getEmployeeAcademicQualificationRepository(manager);
    await repository.delete({ employee_id: employeeId });

    if (!academicQualifications.length) {
      return;
    }

    await repository.save(
      academicQualifications.map((academicQualification) =>
        repository.create({
          employee_id: employeeId,
          country_of_residence: academicQualification.country_of_residence,
          education_level: academicQualification.education_level,
          institution_name: academicQualification.institution_name,
          degree_or_certificate: academicQualification.degree_or_certificate,
          field_of_study: academicQualification.field_of_study,
          start_date: academicQualification.start_date,
          end_date: academicQualification.end_date,
          academic_certificate_document_url:
            academicQualification.academic_certificate_document_url,
          uploaded_by_company_user_id: actor.companyMembershipId ?? null,
        }),
      ),
    );
  }

  private async saveEmployeeProfessionalQualifications(
    employeeId: number,
    professionalQualifications: EmployeeProfessionalQualificationInputDto[],
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<void> {
    const repository =
      this.getEmployeeProfessionalQualificationRepository(manager);
    await repository.delete({ employee_id: employeeId });

    if (!professionalQualifications.length) {
      return;
    }

    await repository.save(
      professionalQualifications.map((professionalQualification) =>
        repository.create({
          employee_id: employeeId,
          country_of_residence: professionalQualification.country_of_residence,
          institution_name: professionalQualification.institution_name,
          programme_name: professionalQualification.programme_name,
          issuing_organization: professionalQualification.issuing_organization,
          issue_date: professionalQualification.issue_date,
          expiry_date: professionalQualification.expiry_date ?? null,
          professional_certificate_document_url:
            professionalQualification.professional_certificate_document_url,
          uploaded_by_company_user_id: actor.companyMembershipId ?? null,
        }),
      ),
    );
  }

  private async saveEmployeeExperienceDetails(
    employeeId: number,
    experienceDetails: EmployeeExperienceInputDto[],
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getEmployeeExperienceRepository(manager);
    await repository.delete({ employee_id: employeeId });

    if (!experienceDetails.length) {
      return;
    }

    await repository.save(
      experienceDetails.map((experienceDetail) =>
        repository.create({
          employee_id: employeeId,
          company_name: experienceDetail.company_name,
          job_title: experienceDetail.job_title,
          responsibilities_description:
            experienceDetail.responsibilities_description,
          start_date: experienceDetail.start_date,
          end_date: experienceDetail.end_date ?? null,
          currently_working: experienceDetail.currently_working ?? false,
        }),
      ),
    );
  }

  private normalizeStatusFields(
    dto: Partial<
      Pick<Employee, 'employment_status' | 'exit_date' | 'exit_reason'>
    >,
  ): Partial<
    Pick<Employee, 'employment_status' | 'exit_date' | 'exit_reason'>
  > {
    const normalized = { ...dto };

    if (
      normalized.employment_status &&
      [EmploymentStatusEnum.TERMINATED, EmploymentStatusEnum.EXITED].includes(
        normalized.employment_status,
      )
    ) {
      if (!normalized.exit_date) {
        normalized.exit_date = formatDateOnly(new Date());
      }
    }

    if (
      normalized.employment_status &&
      ![EmploymentStatusEnum.TERMINATED, EmploymentStatusEnum.EXITED].includes(
        normalized.employment_status,
      )
    ) {
      normalized.exit_date = null;
      if (normalized.exit_reason === undefined) {
        normalized.exit_reason = null;
      }
    }

    return normalized;
  }

  private async persistEmployee(
    companyId: number,
    employee: Employee,
    dto: Partial<EmployeeMutationDto>,
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<Employee> {
    const previousClassification = {
      employee_category: employee.employee_category ?? null,
      working_arrangement: employee.working_arrangement ?? null,
    };
    const existingEmployee = Boolean(employee.id);
    const currentDate = todayInTanzania();
    const classificationDate =
      (dto as UpdateEmployeeDto).classification_effective_date ?? currentDate;
    if (classificationDate < currentDate)
      throw new BadRequestException(
        'Use today or a future effective date for this change.',
      );
    const futureClassification = classificationDate > currentDate;
    if (
      existingEmployee &&
      ((dto.employee_category !== undefined &&
        dto.employee_category !== previousClassification.employee_category) ||
        (dto.working_arrangement !== undefined &&
          dto.working_arrangement !==
            previousClassification.working_arrangement)) &&
      !dto.classification_change_reason?.trim()
    )
      throw new BadRequestException(
        'Enter a reason for changing the employment classification.',
      );
    const lifecycleFields = dto as Partial<
      Pick<Employee, 'employment_status' | 'exit_date' | 'exit_reason'>
    >;
    const normalizedStatus = this.normalizeStatusFields({
      employment_status: lifecycleFields.employment_status,
      exit_date: lifecycleFields.exit_date,
      exit_reason: lifecycleFields.exit_reason,
    });

    const branch =
      'primary_branch_id' in dto
        ? await this.resolveBranch(
            companyId,
            dto.primary_branch_id,
            actor,
            manager,
          )
        : (employee.primary_branch ?? null);

    const { assignments, primaryDepartment } =
      'departments' in dto || 'primary_department_id' in dto
        ? await this.resolveDepartmentAssignments(
            companyId,
            dto.departments,
            dto.primary_department_id,
            actor,
            employee.department_assignments ?? [],
            manager,
          )
        : {
            assignments:
              employee.department_assignments?.map((assignment) => ({
                department: assignment.department,
                is_primary: assignment.is_primary,
              })) ?? [],
            primaryDepartment: employee.primary_department ?? null,
          };

    const requestedPrimaryPositionId =
      'primary_position_id' in dto
        ? dto.primary_position_id
        : 'position_id' in dto
          ? dto.position_id
          : undefined;

    const primaryPosition =
      requestedPrimaryPositionId !== undefined
        ? await this.resolvePosition(
            companyId,
            requestedPrimaryPositionId,
            actor,
            manager,
          )
        : (employee.primary_position ?? null);

    if (
      primaryPosition &&
      primaryDepartment?.id &&
      !(await this.positionAvailabilityService.isPositionAvailableForDepartment(
        companyId,
        primaryPosition,
        primaryDepartment.id,
      ))
    ) {
      throw new BadRequestException(
        'primary_position_id does not belong to the selected primary_department_id',
      );
    }

    if (
      primaryPosition &&
      branch?.id &&
      !(await this.positionAvailabilityService.isPositionAvailableForBranch(
        companyId,
        primaryPosition,
        branch.id,
      ))
    ) {
      throw new BadRequestException(
        'primary_position_id does not belong to the selected primary_branch_id',
      );
    }

    const managerEmployee =
      'reports_to' in dto
        ? await this.resolveManager(
            companyId,
            dto.reports_to,
            actor,
            employee.id || undefined,
            manager,
          )
        : (employee.manager ?? null);

    const grade =
      'grade_id' in dto
        ? await this.resolveEmployeeGrade(companyId, dto.grade_id, manager)
        : null;

    const costCenter =
      'cost_center_id' in dto
        ? await this.resolveCostCenter(
            companyId,
            dto.cost_center_id,
            actor,
            manager,
          )
        : null;

    const payload = this.buildEmployeeEntityPayload(
      {
        ...dto,
        ...normalizedStatus,
      },
      branch,
      primaryDepartment,
      primaryPosition,
      managerEmployee,
    );
    const legacyType =
      'employment_type' in dto ? dto.employment_type : undefined;
    if (!existingEmployee && legacyType) {
      const legacy = legacyEmploymentClassification(legacyType);
      if (dto.employee_category === undefined)
        payload.employee_category = legacy.employee_category;
      if (dto.working_arrangement === undefined)
        payload.working_arrangement = legacy.working_arrangement;
    }

    const proposedClassification = {
      employee_category:
        payload.employee_category === undefined
          ? previousClassification.employee_category
          : payload.employee_category,
      working_arrangement:
        payload.working_arrangement === undefined
          ? previousClassification.working_arrangement
          : payload.working_arrangement,
    };
    if (futureClassification) {
      delete payload.employee_category;
      delete payload.working_arrangement;
    }
    Object.assign(employee, payload);
    employee.company_id = companyId;
    if ('grade_id' in dto) {
      employee.grade_id = grade?.id ?? null;
    }
    if ('cost_center_id' in dto) {
      employee.cost_center_id = costCenter?.id ?? null;
    }
    employee.gender = this.normalizeGender(employee.gender);
    await this.applyProfileImageSelection(companyId, employee, dto);

    if (
      employee.confirmation_status === EmployeeConfirmationStatusEnum.CONFIRMED
    ) {
      employee.confirmed_by_company_user_id = actor.companyMembershipId ?? null;
      employee.confirmation_date =
        employee.confirmation_date ?? this.getTodayDate();
    } else if ('confirmation_status' in dto) {
      employee.confirmed_by_company_user_id = null;
      if (!('confirmation_date' in dto)) {
        employee.confirmation_date = null;
      }
    }

    if (!employee.probation_start_date && employee.probation_end_date) {
      employee.probation_start_date = employee.hire_date ?? this.getTodayDate();
    }

    if (
      !employee.primary_branch_id &&
      primaryDepartment?.branch_id &&
      !('primary_branch_id' in dto)
    ) {
      employee.primary_branch_id = primaryDepartment.branch_id;
    }

    const normalizedContacts =
      'contacts' in dto && dto.contacts !== undefined
        ? this.normalizeContactInputs(dto.contacts)
        : undefined;
    const normalizedAddresses =
      'addresses' in dto && dto.addresses !== undefined
        ? this.normalizeAddressInputs(dto.addresses)
        : undefined;
    const normalizedRelatives =
      'relatives' in dto && dto.relatives !== undefined
        ? this.normalizeRelativeInputs(dto.relatives)
        : undefined;
    const normalizedIdentifications =
      'identifications' in dto && dto.identifications !== undefined
        ? this.normalizeIdentificationInputs(
            dto.identifications,
            employee.identifications,
          )
        : undefined;
    const normalizedBankAccounts =
      'bank_accounts' in dto && dto.bank_accounts !== undefined
        ? this.normalizeBankAccountInputs(
            dto.bank_accounts,
            employee,
            employee.bank_accounts,
          )
        : undefined;
    const normalizedAcademicQualifications =
      'academic_qualifications' in dto &&
      dto.academic_qualifications !== undefined
        ? this.normalizeAcademicQualificationInputs(dto.academic_qualifications)
        : undefined;
    const normalizedProfessionalQualifications =
      'professional_qualifications' in dto &&
      dto.professional_qualifications !== undefined
        ? this.normalizeProfessionalQualificationInputs(
            dto.professional_qualifications,
          )
        : undefined;
    const normalizedExperienceDetails =
      'experience_details' in dto && dto.experience_details !== undefined
        ? this.normalizeExperienceInputs(dto.experience_details)
        : undefined;

    const saved = await this.getEmployeeRepository(manager).save(employee);
    const newClassification = proposedClassification;
    if (
      newClassification.employee_category !==
        previousClassification.employee_category ||
      newClassification.working_arrangement !==
        previousClassification.working_arrangement
    ) {
      const events = (manager ?? this.dataSource.manager).getRepository(
        EmployeeEmploymentEvent,
      );
      await events.save(
        events.create({
          company_id: companyId,
          employee_id: saved.id,
          event_type: futureClassification
            ? EmploymentEventTypeEnum.CLASSIFICATION_SCHEDULED
            : EmploymentEventTypeEnum.CLASSIFICATION_CHANGED,
          effective_date: existingEmployee
            ? classificationDate
            : (saved.hire_date ?? classificationDate),
          title: existingEmployee
            ? futureClassification
              ? 'Employment classification scheduled'
              : 'Employment classification changed'
            : 'Employment classification recorded',
          description: dto.classification_change_reason?.trim() || null,
          source_module: 'employees',
          old_values: previousClassification,
          new_values: newClassification,
          created_by_company_user_id: actor.companyMembershipId ?? null,
        }),
      );
    }

    if ('departments' in dto || 'primary_department_id' in dto) {
      await this.saveDepartmentAssignments(saved.id, assignments, manager);
    }

    if ('primary_position_id' in dto || 'position_id' in dto) {
      await this.syncPrimaryPositionAssignments(
        companyId,
        saved,
        primaryPosition,
        actor,
        manager,
      );
    }

    if (normalizedContacts !== undefined) {
      await this.saveEmployeeContacts(saved.id, normalizedContacts, manager);
    }

    if (normalizedAddresses !== undefined) {
      await this.saveEmployeeAddresses(saved.id, normalizedAddresses, manager);
    }

    if (normalizedRelatives !== undefined) {
      await this.familyContacts.upsertLegacyCollection(
        actor,
        companyId,
        saved.id,
        normalizedRelatives,
        manager,
      );
    }

    if (normalizedIdentifications !== undefined) {
      await this.saveEmployeeIdentifications(
        companyId,
        saved.id,
        normalizedIdentifications,
        manager,
      );
    }

    if (normalizedBankAccounts !== undefined) {
      await this.saveEmployeeBankAccounts(
        saved.id,
        normalizedBankAccounts,
        actor,
        manager,
      );
    }

    if (normalizedAcademicQualifications !== undefined) {
      await this.saveEmployeeAcademicQualifications(
        saved.id,
        normalizedAcademicQualifications,
        actor,
        manager,
      );
    }

    if (normalizedProfessionalQualifications !== undefined) {
      await this.saveEmployeeProfessionalQualifications(
        saved.id,
        normalizedProfessionalQualifications,
        actor,
        manager,
      );
    }

    if (normalizedExperienceDetails !== undefined) {
      await this.saveEmployeeExperienceDetails(
        saved.id,
        normalizedExperienceDetails,
        manager,
      );
    }

    return saved;
  }

  private async initializeCurrentYearLeaveBalances(
    companyId: number,
    employee: Pick<
      Employee,
      | 'id'
      | 'employment_status'
      | 'primary_department_id'
      | 'primary_position_id'
      | 'primary_branch_id'
    >,
    manager: EntityManager,
  ): Promise<void> {
    if (employee.employment_status !== EmploymentStatusEnum.ACTIVE) {
      return;
    }

    const fiscalYear = this.leaveBalanceService.getFiscalYearFromDate(
      new Date(),
    );

    await this.leaveBalanceService.ensureBalancesForEmployeeYear(
      companyId,
      employee,
      fiscalYear,
      manager,
    );
  }

  async create(
    companyId: number,
    createEmployeeDto: CreateEmployeeDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    if (
      createEmployeeDto.employment_status ===
      EmploymentStatusEnum.CONTRACT_EXPIRED
    )
      throw new BadRequestException(
        'Record a contract expiry through approved offboarding.',
      );
    if (createEmployeeDto.employment_type === EmploymentTypeEnum.PROBATION) {
      throw new BadRequestException(
        'Select an employment type and set probation separately.',
      );
    }

    createEmployeeDto = {
      ...createEmployeeDto,
      preferred_name: formatEmployeeLegalName(createEmployeeDto),
    };

    if (createEmployeeDto.probation_required === true) {
      const { probation_start_date: start, probation_end_date: end } =
        createEmployeeDto;
      if (!start || !end) {
        throw new BadRequestException(
          'Probation requires a start and end date.',
        );
      }
      this.probationService.assertWithinTotalProbationLimit(start, end);
      createEmployeeDto.confirmation_due_date = end;
      createEmployeeDto.confirmation_date = undefined;
      createEmployeeDto.confirmation_status =
        EmployeeConfirmationStatusEnum.PROBATION;
    } else if (createEmployeeDto.probation_required === false) {
      createEmployeeDto.probation_start_date = undefined;
      createEmployeeDto.probation_end_date = undefined;
      createEmployeeDto.confirmation_due_date = undefined;
      createEmployeeDto.confirmation_date = undefined;
      createEmployeeDto.confirmation_status =
        EmployeeConfirmationStatusEnum.NOT_APPLICABLE;
    }

    const creation = await this.dataSource.transaction(async (manager) => {
      // Roles HR ticked are normally applied by onboarding. When the employee
      // is registered without onboarding (e.g. straight to active), grant
      // them now so they are not lost.
      const skipsOnboarding =
        (createEmployeeDto.employment_status ??
          EmploymentStatusEnum.ONBOARDING) !== EmploymentStatusEnum.ONBOARDING;
      const pickedRoleIds = (
        createEmployeeDto.onboarding?.provisioning?.role_ids ?? []
      ).filter((id) => Number.isInteger(id) && id > 0);
      const membership = await this.resolveCompanyMembershipForEmployeeCreation(
        companyId,
        createEmployeeDto,
        manager,
        skipsOnboarding && pickedRoleIds.length
          ? {
              roleIds: pickedRoleIds,
              roleScopes: roleScopesById(
                createEmployeeDto.onboarding?.provisioning?.role_scopes,
              ),
              actor,
            }
          : undefined,
      );

      return this.createForCompanyUserMembership(
        companyId,
        membership,
        {
          ...createEmployeeDto,
          // Provisioning is kept so the default timetable is skipped when HR
          // picked a specific shift/timetable for onboarding to apply.
          onboarding: {
            auto_start: false,
            provisioning: createEmployeeDto.onboarding?.provisioning,
          },
        },
        actor,
        context,
        manager,
      );
    });

    // Employee creation has committed. Optional onboarding must not hide it.
    let onboardingRequest: OnboardingCreationResult | null = null;
    const warnings: string[] = [];
    if (creation.defaultTimetableWarning) {
      warnings.push(creation.defaultTimetableWarning);
    }
    // Onboarding is only for employees registered with the Onboarding status;
    // anyone registered directly as active (or other status) skips it.
    const registeredStatus =
      createEmployeeDto.employment_status ?? EmploymentStatusEnum.ONBOARDING;
    if (
      registeredStatus === EmploymentStatusEnum.ONBOARDING &&
      createEmployeeDto.onboarding &&
      createEmployeeDto.onboarding.auto_start !== false
    ) {
      try {
        onboardingRequest =
          await this.onboardingService.startOnboardingForEmployee(
            companyId,
            {
              ...createEmployeeDto.onboarding,
              employee_id: creation.employeeId,
            },
            actor,
          );
        if (onboardingRequest.warning) {
          warnings.push(
            onboardingRequest.warning.replace(
              'Onboarding saved',
              'Employee created; onboarding saved',
            ),
          );
        }
      } catch (error) {
        this.logger.warn(
          `Onboarding could not start for employee ${creation.employeeId}`,
        );
        const reason =
          error instanceof HttpException && error.getStatus() < 500
            ? error.message
            : 'Onboarding could not start';
        warnings.push(`${reason}. Employee created.`);
      }
    }

    const employee = await this.findOne(
      companyId,
      creation.employeeId,
      actor,
    ).catch(() => {
      warnings.push('Employee created; full profile could not be loaded.');
      return creation.employee;
    });

    return {
      ...employee,
      onboarding_request: onboardingRequest
        ? {
            id: onboardingRequest.id,
            status: onboardingRequest.status,
            onboarding_no: onboardingRequest.onboarding_no,
          }
        : null,
      warning: warnings.length ? warnings.join(' ') : null,
      warning_details: onboardingRequest?.warning_details ?? [],
    };
  }

  async createInTransaction(
    companyId: number,
    createEmployeeDto: CreateEmployeeDto,
    actor: AuthenticatedUser,
    manager: EntityManager,
  ) {
    const membership = await this.resolveCompanyMembershipForEmployeeCreation(
      companyId,
      createEmployeeDto,
      manager,
    );
    return this.createForCompanyUserMembership(
      companyId,
      membership,
      createEmployeeDto,
      actor,
      EMPTY_AUDIT_CONTEXT,
      manager,
    );
  }

  async createForCompanyUser(
    companyId: number,
    companyUserId: number,
    createEmployeeDto: CreateEmployeeDto,
    actor: AuthenticatedUser,
    manager?: EntityManager,
    importNumber?: string,
  ): Promise<{ employeeId: number; onboardingRequestId: number | null }> {
    if (manager) {
      const membership = await this.findMembershipByCompanyUserId(
        companyId,
        companyUserId,
        manager,
      );

      if (!membership) {
        throw new NotFoundException('Company membership not found');
      }

      return this.createForCompanyUserMembership(
        companyId,
        membership,
        createEmployeeDto,
        actor,
        {
          ipAddress: null,
          userAgent: null,
          requestId: null,
        },
        manager,
        importNumber,
      );
    }

    return this.dataSource.transaction(async (txManager) => {
      const membership = await this.findMembershipByCompanyUserId(
        companyId,
        companyUserId,
        txManager,
      );

      if (!membership) {
        throw new NotFoundException('Company membership not found');
      }

      return this.createForCompanyUserMembership(
        companyId,
        membership,
        createEmployeeDto,
        actor,
        {
          ipAddress: null,
          userAgent: null,
          requestId: null,
        },
        txManager,
        importNumber,
      );
    });
  }

  /**
   * Attaches a new employee to the company's default active timetable (the
   * branch's own default first, then the company-wide one). Returns a warning
   * instead of failing when no default exists, so registration still works.
   */
  private async assignDefaultTimetable(
    companyId: number,
    employee: Employee,
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<string | null> {
    const em = manager ?? this.dataSource.manager;
    const defaults = await em.getRepository(Timetable).find({
      where: {
        companyId,
        isDefault: true,
        status: TimetableStatusEnum.ACTIVE,
      },
    });
    const timetable = selectDefaultEmployeeTimetable(
      defaults,
      employee.primary_branch_id,
    );
    if (!timetable) {
      return 'No default work schedule is set up, so no shift was assigned. Assign one in Attendance → Schedules → Assignments.';
    }

    const assign = (transaction: EntityManager) =>
      writeWorkforceAssignment(
        transaction,
        companyId,
        actor.companyMembershipId ?? null,
        {
          scope_type: 'EMPLOYEE',
          scope_id: employee.id,
          timetable_id: timetable.id,
          effective_from:
            employee.hire_date ?? new Date().toISOString().slice(0, 10),
          reason: 'Default work schedule assigned during employee creation',
        },
        'default',
      );
    if (manager) await assign(manager);
    else await this.dataSource.transaction(assign);
    return null;
  }

  private async createForCompanyUserMembership(
    companyId: number,
    membership: CompanyUser,
    createEmployeeDto: CreateEmployeeDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
    manager: EntityManager,
    importNumber?: string,
  ): Promise<{
    employeeId: number;
    onboardingRequestId: number | null;
    defaultTimetableWarning: string | null;
    employee: Pick<
      Employee,
      'id' | 'employee_no' | 'company_user_id' | 'first_name' | 'last_name'
    >;
  }> {
    const existingEmployee = await this.getEmployeeRepository(manager).findOne({
      where: { company_user_id: membership.id },
    });

    if (existingEmployee) {
      throw new ConflictException({
        message: 'This company user already has an employee profile',
        employee_id: existingEmployee.id,
        employee: {
          id: existingEmployee.id,
          employee_no: existingEmployee.employee_no,
          first_name: existingEmployee.first_name,
          last_name: existingEmployee.last_name,
        },
      });
    }

    const employeeNo = await this.employeeNumberService.allocateNext(
      companyId,
      manager,
      importNumber,
    );

    const employee = this.getEmployeeRepository(manager).create({
      company_id: companyId,
      company_user_id: membership.id,
      employee_no: employeeNo,
      first_name: createEmployeeDto.first_name,
      last_name: createEmployeeDto.last_name,
      employment_status:
        createEmployeeDto.employment_status ?? EmploymentStatusEnum.ONBOARDING,
      employment_type:
        createEmployeeDto.employment_type ?? EmploymentTypeEnum.FULL_TIME,
    });

    const savedEmployee = await this.persistEmployee(
      companyId,
      employee,
      createEmployeeDto,
      actor,
      manager,
    );

    if (
      savedEmployee.employment_status === EmploymentStatusEnum.ACTIVE &&
      savedEmployee.probation_required === true
    ) {
      await this.probationService.ensureCaseForEmployee(
        companyId,
        savedEmployee,
        actor,
        manager,
      );
    }

    await this.initializeCurrentYearLeaveBalances(
      companyId,
      savedEmployee,
      manager,
    );
    await this.employeeAssignmentService.recordInitialAssignments(
      companyId,
      savedEmployee,
      actor,
      manager,
    );

    // Every employee gets the default timetable (and through it, its shifts)
    // unless onboarding will apply a shift/timetable HR picked explicitly.
    const provisioning = createEmployeeDto.onboarding?.provisioning;
    const goesThroughOnboarding =
      (createEmployeeDto.employment_status ??
        EmploymentStatusEnum.ONBOARDING) === EmploymentStatusEnum.ONBOARDING;
    const defaultTimetableWarning =
      goesThroughOnboarding &&
      (provisioning?.shift_assignment || provisioning?.timetable_assignment)
        ? null
        : await this.assignDefaultTimetable(
            companyId,
            savedEmployee,
            actor,
            manager,
          );

    let onboardingRequestId: number | null = null;
    if (
      (createEmployeeDto.employment_status ??
        EmploymentStatusEnum.ONBOARDING) === EmploymentStatusEnum.ONBOARDING &&
      createEmployeeDto.onboarding &&
      createEmployeeDto.onboarding.auto_start !== false
    ) {
      const onboardingRequest =
        await this.onboardingService.startOnboardingForEmployee(
          companyId,
          {
            employee_id: savedEmployee.id,
            candidate_id: createEmployeeDto.onboarding?.candidate_id,
            workflow_id: createEmployeeDto.onboarding?.workflow_id,
            title: createEmployeeDto.onboarding?.title,
            description: createEmployeeDto.onboarding?.description,
            planned_start_date:
              createEmployeeDto.onboarding?.planned_start_date,
            planned_completion_date:
              createEmployeeDto.onboarding?.planned_completion_date,
            submit: createEmployeeDto.onboarding?.submit,
            provisioning: createEmployeeDto.onboarding?.provisioning,
          },
          actor,
          manager,
        );
      onboardingRequestId = onboardingRequest.id;
    }

    await this.securityEventsService.log(
      {
        eventType: SecurityEventType.EMPLOYEE_CREATED,
        outcome: SecurityEventOutcome.SUCCESS,
        actor,
        companyId,
        targetCompanyUserId: savedEmployee.company_user_id,
        resourceType: 'employee',
        resourceId: savedEmployee.id,
        newValues: {
          ...this.buildEmployeeAuditSnapshot(savedEmployee),
          onboarding_request_id: onboardingRequestId,
        },
        context,
      },
      manager,
    );
    await this.securityEventsService.log(
      {
        eventType: SecurityEventType.EMPLOYEE_UPDATED,
        outcome: SecurityEventOutcome.SUCCESS,
        actor,
        companyId,
        targetUserId: membership.user_id,
        targetCompanyUserId: membership.id,
        resourceType: 'employee',
        resourceId: savedEmployee.id,
        reason: 'Employee profile linked to company login',
        oldValues: { company_user_id: null },
        newValues: { company_user_id: membership.id },
        metadata: { action: 'employee_account_linked' },
        context,
      },
      manager,
    );

    return {
      employeeId: savedEmployee.id,
      onboardingRequestId,
      defaultTimetableWarning,
      employee: {
        id: savedEmployee.id,
        employee_no: savedEmployee.employee_no,
        company_user_id: savedEmployee.company_user_id,
        first_name: savedEmployee.first_name,
        last_name: savedEmployee.last_name,
      },
    };
  }

  async findMyProfile(companyId: number, userId: number) {
    const membership = await this.findMembershipByUserId(companyId, userId);

    if (!membership) {
      throw new NotFoundException('Active company membership not found');
    }

    const employeeMembership = await this.employeeRepository.findOne({
      where: { company_user_id: membership.id },
      select: ['id'],
    });

    if (!employeeMembership) {
      throw new NotFoundException('Employee not found');
    }

    const employee = await this.findEmployeeByIdOrFail(
      companyId,
      employeeMembership.id,
    );

    const mapped = await this.mapEmployee(employee, true, true, {
      bankNumber: true,
      identificationNumber: true,
      identificationCopy: true,
    });
    // Self view: point document links at the self-service download route,
    // not the HR route (which needs employees:read).
    return {
      ...mapped,
      documents: mapped.documents?.map((document) => ({
        ...document,
        file_url: `/api/employees/me/documents/${document.id}/download`,
      })),
    };
  }

  async updateMyProfile(
    companyId: number,
    userId: number,
    updateEmployeeDto: UpdateEmployeeDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
      true,
    );

    return this.update(
      companyId,
      employeeId,
      updateEmployeeDto,
      actor,
      context,
    );
  }

  /**
   * Resolves the caller's own employee record. Self-service endpoints must use
   * this instead of trusting an employee id from the URL.
   * - onboardingOnly=true: full profile edits (job/pay fields) — onboarding only.
   * - otherwise: adding personal records (bank, contacts, documents, …) is
   *   allowed while the employee is onboarding, active or suspended. Sensitive
   *   records such as bank accounts still land as PENDING for HR verification.
   */
  private async resolveMyOnboardingEmployeeId(
    companyId: number,
    userId: number,
    onboardingOnly = false,
  ): Promise<number> {
    const membership = await this.findMembershipByUserId(companyId, userId);
    if (!membership) {
      throw new NotFoundException('Active company membership not found');
    }
    const employee = await this.employeeRepository.findOne({
      where: { company_user_id: membership.id, company_id: companyId },
      select: ['id', 'employment_status'],
    });
    if (!employee) {
      throw new NotFoundException('Employee not found');
    }
    if (onboardingOnly) {
      if (employee.employment_status !== EmploymentStatusEnum.ONBOARDING) {
        throw new ForbiddenException(
          'Self-registration details can only be changed during onboarding',
        );
      }
    } else if (
      !SELF_SERVICE_EDITABLE_STATUSES.includes(employee.employment_status)
    ) {
      throw new ForbiddenException(
        'Personal details can no longer be changed for this employee',
      );
    }
    return employee.id;
  }

  async addMyDocument(
    companyId: number,
    userId: number,
    dto: AddEmployeeDocumentDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
    );
    return this.addDocument(companyId, employeeId, dto, actor, context);
  }

  // ── Self-service documents ──────────────────────────────────────────
  // The employee is always resolved from the session (never the URL), every
  // query is filtered by that employee id, and edit/delete are limited to
  // documents the employee uploaded themselves (HR-issued documents such as
  // contracts stay read-only for the employee).

  private mapMyDocument(document: EmployeeDocument, actor: AuthenticatedUser) {
    return {
      ...this.mapDocument(document),
      file_url: `/api/employees/me/documents/${document.id}/download`,
      can_modify:
        typeof actor.companyMembershipId === 'number' &&
        document.uploaded_by_company_user_id === actor.companyMembershipId,
    };
  }

  private async findMyDocumentOrFail(
    companyId: number,
    userId: number,
    documentId: number,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
    );
    const document = await this.employeeDocumentRepository.findOne({
      where: { id: documentId, employee_id: employeeId },
    });
    // Another employee's document is reported as "not found" (no id probing).
    if (!document || this.isArchivedDocument(document)) {
      throw new NotFoundException('Employee document not found');
    }
    return document;
  }

  private assertUploadedByMe(
    document: EmployeeDocument,
    actor: AuthenticatedUser,
  ) {
    if (
      typeof actor.companyMembershipId !== 'number' ||
      document.uploaded_by_company_user_id !== actor.companyMembershipId
    ) {
      throw new ForbiddenException(
        'Documents added by HR can only be changed by HR',
      );
    }
  }

  private async assertFamilyDocumentUnused(document: EmployeeDocument) {
    if (
      await this.dataSource.getRepository(EmployeeRelative).existsBy({
        employee_id: document.employee_id,
        supporting_document_id: document.id,
      })
    )
      throw new ConflictException(
        'This document is linked to a family contact. Update the contact before removing or replacing the document.',
      );
  }

  async listMyDocuments(
    companyId: number,
    userId: number,
    actor: AuthenticatedUser,
  ) {
    const membership = await this.findMembershipByUserId(companyId, userId);
    if (!membership) {
      throw new NotFoundException('Active company membership not found');
    }
    const employee = await this.employeeRepository.findOne({
      where: { company_user_id: membership.id, company_id: companyId },
      select: ['id'],
    });
    if (!employee) throw new NotFoundException('Employee not found');
    const documents = await this.employeeDocumentRepository.find({
      where: { employee_id: employee.id },
      relations: { uploaded_by: { user: true } },
      order: { id: 'DESC' },
    });
    return documents
      .filter((document) => !this.isArchivedDocument(document))
      .map((document) => this.mapMyDocument(document, actor));
  }

  async addMyDocumentRecord(
    companyId: number,
    userId: number,
    dto: AddEmployeeDocumentDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const saved = await this.addMyDocument(
      companyId,
      userId,
      dto,
      actor,
      context,
    );
    return {
      ...saved,
      file_url: `/api/employees/me/documents/${saved.id}/download`,
      can_modify: true,
    };
  }

  async updateMyDocument(
    companyId: number,
    userId: number,
    documentId: number,
    dto: UpdateMyEmployeeDocumentDto,
    actor: AuthenticatedUser,
  ) {
    const document = await this.findMyDocumentOrFail(
      companyId,
      userId,
      documentId,
    );
    this.assertUploadedByMe(document, actor);
    if (dto.type !== undefined && dto.type !== document.type) {
      if (dto.type === FAMILY_DOCUMENT_TYPE)
        throw new BadRequestException(
          'Upload supporting documents from Family & Contacts.',
        );
      if (document.type === FAMILY_DOCUMENT_TYPE)
        await this.assertFamilyDocumentUnused(document);
    }
    if (dto.type !== undefined)
      document.type = this.normalizeOptionalString(dto.type);
    if (dto.title !== undefined)
      document.title = this.normalizeOptionalString(dto.title);
    if (dto.notes !== undefined)
      document.notes = this.normalizeOptionalString(dto.notes);
    if (dto.expiry_date !== undefined) {
      const metadata = { ...(document.metadata ?? {}) };
      if (dto.expiry_date) metadata.expiry_date = dto.expiry_date;
      else delete metadata.expiry_date;
      document.metadata = Object.keys(metadata).length ? metadata : null;
    }
    await this.employeeDocumentRepository.save(document);
    const reloaded = await this.employeeDocumentRepository.findOneOrFail({
      where: { id: document.id },
      relations: { uploaded_by: { user: true } },
    });
    return this.mapMyDocument(reloaded, actor);
  }

  /**
   * Replaces the file of a document the employee uploaded: a new document
   * row carries the new file (same title/type/notes/expiry) and the old row
   * is archived, so the previous file stays in the record history.
   */
  async replaceMyDocument(
    companyId: number,
    userId: number,
    documentId: number,
    dto: ReplaceMyEmployeeDocumentDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const previous = await this.findMyDocumentOrFail(
      companyId,
      userId,
      documentId,
    );
    this.assertUploadedByMe(previous, actor);
    if (previous.type === FAMILY_DOCUMENT_TYPE)
      await this.assertFamilyDocumentUnused(previous);
    const saved = await this.addMyDocument(
      companyId,
      userId,
      {
        type: previous.type ?? undefined,
        title: previous.title ?? undefined,
        notes: previous.notes ?? undefined,
        metadata: {
          ...(previous.metadata ?? {}),
          replaces_document_id: previous.id,
        },
        file: dto.file,
      },
      actor,
      context,
    );
    previous.notes = this.buildArchiveAuditNote(
      `${ARCHIVED_DOCUMENT_NOTE_PREFIX} replaced_by_document_id=${saved.id}`,
      actor,
      previous.notes,
    );
    await this.employeeDocumentRepository.save(previous);
    const reloaded = await this.employeeDocumentRepository.findOneOrFail({
      where: { id: saved.id },
      relations: { uploaded_by: { user: true } },
    });
    return this.mapMyDocument(reloaded, actor);
  }

  async removeMyDocument(
    companyId: number,
    userId: number,
    documentId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const document = await this.findMyDocumentOrFail(
      companyId,
      userId,
      documentId,
    );
    this.assertUploadedByMe(document, actor);
    if (document.type === FAMILY_DOCUMENT_TYPE)
      await this.assertFamilyDocumentUnused(document);
    document.notes = this.buildArchiveAuditNote(
      ARCHIVED_DOCUMENT_NOTE_PREFIX,
      actor,
      document.notes,
    );
    await this.employeeDocumentRepository.save(document);
    return { message: 'Document removed' };
  }

  async downloadMyDocument(
    companyId: number,
    userId: number,
    documentId: number,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const document = await this.findMyDocumentOrFail(
      companyId,
      userId,
      documentId,
    );
    // Ownership proven above; reuse the HR download path for retention
    // checks, download counters and the security event.
    return this.downloadDocument(
      companyId,
      document.employee_id,
      document.id,
      actor,
      context,
    );
  }

  async addMyContact(
    companyId: number,
    userId: number,
    dto: CreateEmployeeContactDto,
    actor: AuthenticatedUser,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
    );
    return this.addContact(companyId, employeeId, dto, actor);
  }

  async addMyAddress(
    companyId: number,
    userId: number,
    dto: CreateEmployeeAddressDto,
    actor: AuthenticatedUser,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
    );
    return this.addAddress(companyId, employeeId, dto, actor);
  }

  async addMyRelative(
    companyId: number,
    userId: number,
    dto: CreateEmployeeRelativeDto,
    actor: AuthenticatedUser,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
      // After onboarding, sensitive records go through HR approval
      // (me/profile-records); this direct path is onboarding-only.
      true,
    );
    const result = await this.familyContacts.mutate(actor, undefined, {
      action: 'CREATE',
      data: dto,
    });
    return result.contact ?? { employee_id: employeeId, status: result.status };
  }

  async addMyIdentification(
    companyId: number,
    userId: number,
    dto: CreateEmployeeIdentificationDto,
    actor: AuthenticatedUser,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
      // After onboarding, sensitive records go through HR approval
      // (me/profile-records); this direct path is onboarding-only.
      true,
    );
    return this.addIdentification(companyId, employeeId, dto, actor);
  }

  async addMyBankAccount(
    companyId: number,
    userId: number,
    dto: CreateEmployeeBankAccountDto,
    actor: AuthenticatedUser,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
      // After onboarding, sensitive records go through HR approval
      // (me/profile-records); this direct path is onboarding-only.
      true,
    );
    return this.addBankAccount(companyId, employeeId, dto, actor);
  }

  async addMyAcademicQualification(
    companyId: number,
    userId: number,
    dto: CreateEmployeeAcademicQualificationDto,
    actor: AuthenticatedUser,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
    );
    return this.addAcademicQualification(companyId, employeeId, dto, actor);
  }

  async addMyProfessionalQualification(
    companyId: number,
    userId: number,
    dto: CreateEmployeeProfessionalQualificationDto,
    actor: AuthenticatedUser,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
    );
    return this.addProfessionalQualification(companyId, employeeId, dto, actor);
  }

  async addMyExperienceDetail(
    companyId: number,
    userId: number,
    dto: CreateEmployeeExperienceDto,
    actor: AuthenticatedUser,
  ) {
    const employeeId = await this.resolveMyOnboardingEmployeeId(
      companyId,
      userId,
    );
    return this.addExperienceDetail(companyId, employeeId, dto, actor);
  }

  async updateMyProfilePhoto(
    companyId: number,
    userId: number,
    profilePhotoUrl: string | null,
  ) {
    const membership = await this.findMembershipByUserId(companyId, userId);

    if (!membership) {
      throw new NotFoundException('Active company membership not found');
    }

    const employee = await this.employeeRepository.findOne({
      where: { company_user_id: membership.id },
    });

    if (!employee) {
      throw new NotFoundException('Employee not found');
    }

    employee.profile_photo_url = profilePhotoUrl;
    employee.profile_image_source = employee.default_avatar_id
      ? ProfileImageSourceEnum.DEFAULT_AVATAR
      : profilePhotoUrl
        ? ProfileImageSourceEnum.UPLOADED
        : null;
    await this.employeeRepository.save(employee);

    return this.findMyProfile(companyId, userId);
  }

  async listMyAvailableDefaultAvatars(companyId: number, userId: number) {
    const membership = await this.findMembershipByUserId(companyId, userId);

    if (!membership?.employee) {
      throw new NotFoundException('Employee not found');
    }

    return this.defaultAvatarsService.listAvailableForGender(
      companyId,
      membership.employee.gender,
    );
  }

  async selectMyDefaultAvatar(
    companyId: number,
    userId: number,
    defaultAvatarId: number | null,
  ) {
    const membership = await this.findMembershipByUserId(companyId, userId);

    if (!membership) {
      throw new NotFoundException('Active company membership not found');
    }

    const employee = await this.employeeRepository.findOne({
      where: { company_user_id: membership.id },
      relations: {
        default_avatar: true,
      },
    });

    if (!employee) {
      throw new NotFoundException('Employee not found');
    }

    if (defaultAvatarId === null) {
      employee.default_avatar_id = null;
      employee.default_avatar = null;
      employee.profile_image_source = employee.profile_photo_url
        ? ProfileImageSourceEnum.UPLOADED
        : null;
    } else {
      const selectedAvatar =
        await this.defaultAvatarsService.assertAvatarAvailableForEmployee(
          companyId,
          defaultAvatarId,
          employee.gender,
        );
      employee.default_avatar_id = selectedAvatar.id;
      employee.default_avatar = selectedAvatar;
      employee.profile_image_source = ProfileImageSourceEnum.DEFAULT_AVATAR;
    }

    await this.employeeRepository.save(employee);

    return this.findMyProfile(companyId, userId);
  }

  async findAll(
    companyId: number,
    query: EmployeeQueryDto,
    actor: AuthenticatedUser,
  ) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'created_at',
      sortOrder = SortDirection.DESC,
      search,
      employment_status,
      employee_category,
      working_arrangement,
      branch_id,
      department_id,
      primary_position_id,
      position_id,
    } = query;

    if (branch_id && this.hrAccessService.hasBranchScope(actor)) {
      await this.hrAccessService.assertCanAccessBranch(actor, branch_id);
    }
    if (department_id && this.hrAccessService.hasDepartmentScope(actor)) {
      await this.hrAccessService.assertCanAccessDepartment(
        actor,
        department_id,
      );
    }

    const qb = this.employeeRepository
      .createQueryBuilder('employee')
      .leftJoin('employee.company_user', 'membership')
      .leftJoin('membership.user', 'user')
      .leftJoin('employee.primary_branch', 'branch')
      .leftJoin('employee.primary_department', 'department')
      .leftJoin('employee.primary_position', 'position')
      .leftJoin('employee.manager', 'manager')
      .select('employee.id', 'id')
      .addSelect('employee.employee_no', 'employeeNo')
      .addSelect('employee.first_name', 'firstName')
      .addSelect('employee.middle_name', 'middleName')
      .addSelect('employee.last_name', 'lastName')
      .addSelect('employee.gender', 'gender')
      .addSelect('employee.profile_photo_url', 'uploadedProfilePhotoUrl')
      .addSelect('employee.profile_image_source', 'storedProfileImageSource')
      .addSelect('employee.default_avatar_id', 'defaultAvatarId')
      .addSelect('user.id', 'userId')
      .addSelect('user.email', 'email')
      .addSelect('user.phone', 'phone')
      .addSelect('branch.name', 'branchName')
      .addSelect('department.name', 'departmentName')
      .addSelect('position.name', 'positionName')
      .addSelect('manager.first_name', 'managerFirstName')
      .addSelect('manager.middle_name', 'managerMiddleName')
      .addSelect('manager.last_name', 'managerLastName')
      .addSelect('employee.employment_status', 'employmentStatus')
      .addSelect('employee.employment_type', 'employmentType')
      .addSelect('employee.employee_category', 'employeeCategory')
      .addSelect('employee.working_arrangement', 'workingArrangement')
      .addSelect('employee.hire_date', 'hireDate')
      .where('employee.company_id = :companyId', { companyId });

    if (employment_status) {
      qb.andWhere('employee.employment_status = :employmentStatus', {
        employmentStatus: employment_status,
      });
    }
    if (employee_category)
      qb.andWhere('employee.employee_category = :employeeCategory', {
        employeeCategory: employee_category,
      });
    if (working_arrangement)
      qb.andWhere('employee.working_arrangement = :workingArrangement', {
        workingArrangement: working_arrangement,
      });

    if (typeof branch_id === 'number') {
      qb.andWhere(
        `(
          employee.primary_branch_id = :branchId
          OR EXISTS (
            SELECT 1
            FROM employee_departments department_assignments
            INNER JOIN departments department
              ON department.id = department_assignments.department_id
            WHERE department_assignments.employee_id = employee.id
              AND department.branch_id = :branchId
          )
        )`,
        { branchId: branch_id },
      );
    }

    if (typeof department_id === 'number') {
      qb.andWhere(
        `EXISTS (
          SELECT 1
          FROM employee_departments department_assignments
          WHERE department_assignments.employee_id = employee.id
            AND department_assignments.department_id = :departmentId
        )`,
        { departmentId: department_id },
      );
    }

    const effectivePrimaryPositionId =
      typeof primary_position_id === 'number'
        ? primary_position_id
        : typeof position_id === 'number'
          ? position_id
          : null;

    if (typeof effectivePrimaryPositionId === 'number') {
      qb.andWhere('employee.primary_position_id = :positionId', {
        positionId: effectivePrimaryPositionId,
      });
    }

    if (search?.trim()) {
      const term = `%${search.trim().toLowerCase()}%`;
      qb.andWhere(
        `(
          LOWER(employee.employee_no) LIKE :term
          OR LOWER(employee.first_name) LIKE :term
          OR LOWER(employee.middle_name) LIKE :term
          OR LOWER(employee.last_name) LIKE :term
          OR LOWER(employee.preferred_name) LIKE :term
          OR LOWER(CONCAT(employee.first_name, ' ', COALESCE(employee.middle_name, ''), ' ', employee.last_name)) LIKE :term
          OR LOWER(CONCAT(employee.first_name, ' ', employee.last_name)) LIKE :term
          OR LOWER(user.email) LIKE :term
          OR LOWER(user.phone) LIKE :term
          OR LOWER(user.user_no) LIKE :term
          OR EXISTS (
            SELECT 1
            FROM employee_contacts contact
            WHERE contact.employee_id = employee.id
              AND (
                LOWER(contact.email) LIKE :term
                OR LOWER(contact.phone_number) LIKE :term
              )
          )
        )`,
        { term },
      );
    }

    const accessibleEmployeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);

    if (accessibleEmployeeIds?.length === 0) {
      return {
        data: [],
        meta: buildPaginationMeta(0, 0, limit, page),
      };
    }

    if (accessibleEmployeeIds) {
      qb.andWhere('employee.id IN (:...employeeIds)', {
        employeeIds: accessibleEmployeeIds,
      });
    }

    const allowedSortFields = [
      'employee_no',
      'first_name',
      'last_name',
      'employment_status',
      'employment_type',
      'hire_date',
      'created_at',
      'updated_at',
    ];
    const safeSortBy = allowedSortFields.includes(sortBy)
      ? sortBy
      : 'created_at';
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';
    const sortExpression =
      safeSortBy === 'employee_no'
        ? "substring(employee.employee_no FROM '[0-9]+$')::numeric"
        : `employee.${safeSortBy}`;
    const skip = (page - 1) * limit;

    const total = await qb.clone().getCount();
    const rows = await qb
      .orderBy(sortExpression, direction)
      .addOrderBy('employee.id', 'DESC')
      .offset(skip)
      .limit(limit)
      .getRawMany<EmployeeListRow>();

    const resolvedRows = await Promise.all(
      rows.map(async (row) => {
        const resolvedAvatar =
          await this.defaultAvatarsService.resolveEmployeeProfileAvatar(
            companyId,
            {
              id: typeof row.id === 'string' ? Number(row.id) : row.id,
              gender: row.gender ?? null,
              profile_photo_url: row.uploadedProfilePhotoUrl ?? null,
              profile_image_source: row.storedProfileImageSource ?? null,
              default_avatar_id:
                typeof row.defaultAvatarId === 'string'
                  ? Number(row.defaultAvatarId)
                  : (row.defaultAvatarId ?? null),
            },
          );

        return {
          ...row,
          profilePhotoUrl: resolvedAvatar.profile_photo_url,
          uploadedProfilePhotoUrl: resolvedAvatar.uploaded_profile_photo_url,
          profilePhotoSource: resolvedAvatar.profile_photo_source,
        };
      }),
    );

    return {
      data: resolvedRows.map((row) => EmployeeListResponseDto.fromRow(row)),
      meta: buildPaginationMeta(total, resolvedRows.length, limit, page),
    };
  }

  async findByNumber(
    companyId: number,
    employeeNumber: string,
    actor: AuthenticatedUser,
  ) {
    const matches = await this.dataSource.query<{ id: number }[]>(
      `SELECT e.id FROM employees e WHERE e.company_id=$1 AND ${employeeNumberMatches('e', '$2')} LIMIT 2`,
      [companyId, employeeNumber.trim()],
    );
    if (matches.length > 1)
      throw new ConflictException(
        'Employee number identifies more than one historical record.',
      );
    if (!matches.length) throw new NotFoundException('Employee not found');
    return this.findOne(companyId, matches[0].id, actor);
  }

  async findOne(
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const contract = await this.dataSource
      .getRepository(EmploymentContract)
      .createQueryBuilder('contract')
      .where(
        'contract.company_id = :companyId AND contract.employee_id = :employeeId',
        { companyId, employeeId },
      )
      .andWhere(activeContractPredicate('contract', ':today'), {
        today: todayInTanzania(),
      })
      .orderBy('contract.start_date', 'DESC')
      .addOrderBy('contract.version', 'DESC')
      .getOne();
    const [proposal] =
      !contract && !employee.proposed_contract_type
        ? await this.dataSource.query<{ proposed_contract_type: string }[]>(
            `
            SELECT proposed_contract_type FROM employee_invitations
            WHERE company_id = $1 AND accepted_employee_id = $2
              AND proposed_contract_type IS NOT NULL
            ORDER BY accepted_at DESC NULLS LAST, id DESC LIMIT 1
          `,
            [companyId, employeeId],
          )
        : [];
    const [bankNumber, identificationNumber, identificationCopy] =
      await Promise.all([
        this.canViewSensitiveEmployeeRecord(
          actor,
          employee,
          EMPLOYEE_SENSITIVE_PERMISSIONS.bankNumber,
        ),
        this.canViewSensitiveEmployeeRecord(
          actor,
          employee,
          EMPLOYEE_SENSITIVE_PERMISSIONS.identificationNumber,
        ),
        this.canViewSensitiveEmployeeRecord(
          actor,
          employee,
          EMPLOYEE_SENSITIVE_PERMISSIONS.identificationCopy,
        ),
      ]);
    const profile = await this.mapEmployee(
      employee,
      true,
      await this.familyContacts.canAccess(
        actor,
        employee,
        FAMILY_CONTACT_PERMISSIONS.read,
      ),
      { bankNumber, identificationNumber, identificationCopy },
    );
    return {
      ...profile,
      account_actions: employee.company_user
        ? {
            can_unlink:
              await this.hrAccessService.canAccessEmployeeWithPermission(
                actor,
                employee,
                'employees:update',
              ),
            can_deactivate:
              await this.companiesService.canDeactivateCompanyMembership(
                actor,
                companyId,
                employee.company_user.user_id,
              ),
          }
        : null,
      proposed_contract_type: contract
        ? null
        : (employee.proposed_contract_type ??
          proposal?.proposed_contract_type ??
          null),
      active_contract: contract
        ? {
            id: contract.id,
            contract_type: contract.contractType,
            start_date: contract.startDate,
            end_date: contract.endDate,
            fixed_term_reason: contract.particulars?.fixed_term_reason ?? null,
          }
        : null,
    };
  }

  async classificationMigrationExceptions(
    actor: AuthenticatedUser,
    query: EmployeeQueryDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const scope = await this.hrAccessService.getAccessibleEmployeeIds(actor);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    if (scope?.length === 0) return { data: [], total: 0, page, limit };
    const records = await this.dataSource.query<
      Array<{
        employee_id: number;
        contract_id: number | null;
        employee_number: string;
        source_value: string;
        code: string;
        count: string;
      }>
    >(
      `
      SELECT exception.employee_id, exception.contract_id, employee.employee_no AS employee_number,
        exception.source_value, exception.code, count(*) OVER () AS count
      FROM employment_classification_migration_exceptions exception
      JOIN employees employee ON employee.company_id = exception.company_id AND employee.id = exception.employee_id
      WHERE exception.company_id = $1 AND ($2::integer[] IS NULL OR employee.id = ANY($2::integer[]))
        AND ($3::integer IS NULL OR employee.primary_branch_id = $3)
        AND ($4::integer IS NULL OR employee.primary_department_id = $4)
      ORDER BY exception.employee_id, exception.contract_id NULLS FIRST, exception.code LIMIT $5 OFFSET $6
    `,
      [
        companyId,
        scope,
        query.branch_id ?? null,
        query.department_id ?? null,
        limit,
        (page - 1) * limit,
      ],
    );
    return {
      data: records.map(
        ({
          employee_id,
          contract_id,
          employee_number,
          source_value,
          code,
        }) => ({
          employee_id,
          contract_id,
          employee_number,
          source_value,
          code,
        }),
      ),
      total: Number(records[0]?.count ?? 0),
      page,
      limit,
    };
  }

  async update(
    companyId: number,
    employeeId: number,
    updateEmployeeDto: UpdateEmployeeDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const existingEmployee = await this.findEmployeeByIdOrFail(
      companyId,
      employeeId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, existingEmployee);
    const oldValues = this.buildEmployeeAuditSnapshot(existingEmployee);

    const updatedEmployeeId = await this.dataSource.transaction(
      async (manager) => {
        if (
          updateEmployeeDto.employee_category !== undefined ||
          updateEmployeeDto.working_arrangement !== undefined
        ) {
          await this.getEmployeeRepository(manager).findOneOrFail({
            where: { id: employeeId, company_id: companyId },
            lock: { mode: 'pessimistic_write' },
          });
        }
        const employee = await this.getEmployeeRepository(manager).findOne({
          where: { id: employeeId, company_id: companyId },
          relations: {
            primary_branch: true,
            primary_department: {
              branch: true,
              parent: true,
            },
            primary_position: true,
            manager: {
              company_user: true,
            },
            department_assignments: {
              department: {
                branch: true,
                parent: true,
              },
            },
            position_assignments: {
              position: true,
            },
            contacts: true,
            addresses: true,
            relatives: true,
            identifications: true,
            bank_accounts: true,
            academic_qualifications: true,
            professional_qualifications: true,
            experience_details: true,
          },
        });

        if (!employee) {
          throw new NotFoundException('Employee not found');
        }

        const wasActive =
          employee.employment_status === EmploymentStatusEnum.ACTIVE;
        const identityBefore = this.identitySyncService.readEmployeeIdentity(
          employee,
          employee.contacts,
        );
        const savedEmployee = await this.persistEmployee(
          companyId,
          employee,
          updateEmployeeDto,
          actor,
          manager,
        );
        await this.syncEmployeeIdentity(
          companyId,
          savedEmployee,
          identityBefore,
          actor,
          context,
          manager,
        );

        if (
          !wasActive &&
          savedEmployee.employment_status === EmploymentStatusEnum.ACTIVE
        ) {
          await this.initializeCurrentYearLeaveBalances(
            companyId,
            savedEmployee,
            manager,
          );
        }

        await this.securityEventsService.log(
          {
            eventType: SecurityEventType.EMPLOYEE_UPDATED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor,
            companyId,
            targetCompanyUserId: savedEmployee.company_user_id,
            resourceType: 'employee',
            resourceId: savedEmployee.id,
            oldValues,
            newValues: this.buildEmployeeAuditSnapshot(savedEmployee),
            context,
          },
          manager,
        );

        return savedEmployee.id;
      },
    );

    return this.findOne(companyId, updatedEmployeeId, actor);
  }

  /**
   * Pushes name/email/phone changes made on an employee to the linked user
   * (and that user's employees in other companies), with an audit entry.
   * Cleared email/phone values are not pushed: a user always needs both.
   */
  private async syncEmployeeIdentity(
    companyId: number,
    employee: Employee,
    before: IdentityValues,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
    manager: EntityManager,
  ) {
    const contacts = await this.getEmployeeContactRepository(manager).find({
      where: { employee_id: employee.id },
    });
    const after = this.identitySyncService.readEmployeeIdentity(
      employee,
      contacts,
    );
    const changes = this.identitySyncService.diff(before, after);
    if (!Object.keys(changes).length) return;

    const userId = employee.company_user_id
      ? ((
          await manager
            .getRepository(CompanyUser)
            .findOne({ where: { id: employee.company_user_id } })
        )?.user_id ?? null)
      : null;
    if (userId) {
      if (changes.email === null) delete changes.email;
      if (changes.phone === null) delete changes.phone;
    }

    await this.identitySyncService.sync(manager, {
      companyId,
      userId,
      employeeId: employee.id,
      values: changes,
      before: userId ? undefined : before,
      source: IdentityChangeSource.EMPLOYEE_UPDATE,
      actor,
      context,
    });
  }

  async changeStatus(
    companyId: number,
    employeeId: number,
    changeEmployeeStatusDto: ChangeEmployeeStatusDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const existingEmployee = await this.findEmployeeByIdOrFail(
      companyId,
      employeeId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, existingEmployee);
    this.employeeLifecycleService.assertTransition(
      existingEmployee.employment_status,
      changeEmployeeStatusDto.employment_status,
      actor,
    );

    if (
      changeEmployeeStatusDto.employment_status === EmploymentStatusEnum.ACTIVE
    ) {
      if (
        existingEmployee.employment_status === EmploymentStatusEnum.ONBOARDING
      ) {
        throw new ConflictException(
          'Employees in onboarding must be activated through the onboarding completion workflow.',
        );
      }
      await this.assertAttendanceReady(companyId, employeeId);
    }

    const updatedEmployee = await this.dataSource.transaction((manager) =>
      this.applyStatusChangeInTransaction(
        manager,
        companyId,
        employeeId,
        changeEmployeeStatusDto,
        actor,
        context,
      ),
    );

    return this.findOne(companyId, updatedEmployee.id, actor);
  }

  /**
   * Writes a status change (employee row, leave balance initialisation on
   * activation, security event) inside the caller's transaction. Callers are
   * responsible for transition/permission/readiness checks beforehand.
   */
  async applyStatusChangeInTransaction(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    dto: ChangeEmployeeStatusDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ): Promise<Employee> {
    const employee = await this.getEmployeeRepository(manager).findOne({
      where: { id: employeeId, company_id: companyId },
      lock: { mode: 'pessimistic_write' },
    });

    if (!employee) {
      throw new NotFoundException('Employee not found');
    }

    const oldValues = {
      employment_status: employee.employment_status,
      exit_date: employee.exit_date,
      exit_reason: employee.exit_reason,
      notes: employee.notes,
      status_changed_at: employee.status_changed_at,
      status_changed_by_company_user_id:
        employee.status_changed_by_company_user_id,
    };

    const wasActive =
      employee.employment_status === EmploymentStatusEnum.ACTIVE;
    if (employee.employment_status !== dto.employment_status) {
      await recordEmployeeReconciliation(
        manager,
        companyId,
        employeeId,
        actor.companyMembershipId ?? null,
        'EMPLOYEE_STATUS',
        dto.effective_date,
      );
    }
    employee.employment_status = dto.employment_status;
    employee.notes =
      dto.notes !== undefined
        ? this.normalizeOptionalString(dto.notes)
        : employee.notes;
    employee.status_changed_at = new Date();
    employee.status_changed_by_company_user_id =
      actor.companyMembershipId ?? null;

    if (
      [
        EmploymentStatusEnum.RESIGNED,
        EmploymentStatusEnum.TERMINATED,
        EmploymentStatusEnum.RETIRED,
        EmploymentStatusEnum.CONTRACT_EXPIRED,
        EmploymentStatusEnum.DECEASED,
        EmploymentStatusEnum.EXITED,
      ].includes(employee.employment_status)
    ) {
      employee.exit_date = dto.exit_date ?? dto.effective_date;
      employee.exit_reason = this.normalizeOptionalString(dto.exit_reason);
      // The employment contract ends with the employment.
      await this.contractExitService?.endContractsForExit(manager, {
        companyId,
        employeeId: employee.id,
        exitDate: employee.exit_date,
        reason: employee.exit_reason,
        source: 'status_change',
        actorCompanyUserId: actor.companyMembershipId ?? null,
      });
    } else {
      employee.exit_date = null;
      employee.exit_reason = null;
    }

    const savedEmployee =
      await this.getEmployeeRepository(manager).save(employee);

    if (
      !wasActive &&
      savedEmployee.employment_status === EmploymentStatusEnum.ACTIVE
    ) {
      await this.initializeCurrentYearLeaveBalances(
        companyId,
        savedEmployee,
        manager,
      );
    }

    await this.securityEventsService.log(
      {
        eventType: SecurityEventType.EMPLOYEE_STATUS_CHANGED,
        outcome: SecurityEventOutcome.SUCCESS,
        actor,
        companyId,
        targetCompanyUserId: savedEmployee.company_user_id,
        resourceType: 'employee',
        resourceId: savedEmployee.id,
        oldValues,
        newValues: {
          employment_status: savedEmployee.employment_status,
          exit_date: savedEmployee.exit_date,
          exit_reason: savedEmployee.exit_reason,
          notes: savedEmployee.notes,
          status_changed_at: savedEmployee.status_changed_at,
          status_changed_by_company_user_id:
            savedEmployee.status_changed_by_company_user_id,
          effective_date: dto.effective_date,
        },
        context,
      },
      manager,
    );

    return savedEmployee;
  }

  private async assertAttendanceReady(
    companyId: number,
    employeeId: number,
  ): Promise<void> {
    const readiness = await this.attendanceReadinessService.checkOne(
      companyId,
      employeeId,
    );

    if (!readiness) return;

    // Employee activation only requires a usable attendance schedule. Device,
    // credential, and biometric readiness remain visible in launch-readiness
    // reports, but they must not prevent HR from activating an employee who
    // has a direct shift or timetable assignment.
    if (!readiness.checks.hasShift && !readiness.checks.hasTimetable) {
      throw new UnprocessableEntityException({
        message:
          'Employee cannot be activated: attendance setup is incomplete.',
        issues: ['No active shift or timetable assignment'],
        readinessScore: readiness.readinessScore,
        hint: 'Assign an active shift or timetable before activating this employee.',
      });
    }
  }

  async addDocument(
    companyId: number,
    employeeId: number,
    addEmployeeDocumentDto: AddEmployeeDocumentDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    if (addEmployeeDocumentDto.type?.trim() === FAMILY_DOCUMENT_TYPE) {
      const policy = await this.familyContacts.policy(companyId);
      if (!policy.documents_required_for.length)
        throw new BadRequestException(
          'Family contact document collection is disabled by company policy.',
        );
      const own = actor.companyMembershipId === employee.company_user_id;
      if (
        own
          ? !policy.allow_self_service
          : !(await this.familyContacts.canAccess(
              actor,
              employee,
              FAMILY_CONTACT_PERMISSIONS.update,
            )) &&
            !(await this.familyContacts.canAccess(
              actor,
              employee,
              FAMILY_CONTACT_PERMISSIONS.create,
            ))
      ) {
        throw new ForbiddenException(
          'You do not have permission to upload family contact documents.',
        );
      }
    }

    const retentionUntil = addEmployeeDocumentDto.retention_until
      ? new Date(addEmployeeDocumentDto.retention_until)
      : null;
    if (retentionUntil && Number.isNaN(retentionUntil.getTime())) {
      throw new BadRequestException('retention_until must be a valid ISO date');
    }
    if (retentionUntil && retentionUntil <= new Date()) {
      throw new BadRequestException(
        'retention_until must be a future timestamp',
      );
    }

    const storedFile = await this.filesService.savePrivateBase64File(
      addEmployeeDocumentDto.file,
      {
        directorySegments: ['documents', 'employees', `company-${companyId}`],
        fileNamePrefix: `employee-${employeeId}`,
        allowedMimeTypes: [...HR_PRIVATE_DOCUMENT_MIME_TYPES],
        maxFileSizeBytes: HR_PRIVATE_DOCUMENT_MAX_BYTES,
        validateFileSignature: true,
      },
    );

    const documentRepository = this.getEmployeeDocumentRepository();
    const document = await documentRepository.save(
      documentRepository.create({
        employee_id: employee.id,
        type: this.normalizeOptionalString(addEmployeeDocumentDto.type),
        title: this.normalizeOptionalString(addEmployeeDocumentDto.title),
        file_url: storedFile.publicPath,
        original_file_name: storedFile.originalFileName,
        mime_type: storedFile.mimeType,
        file_size: String(storedFile.fileSize),
        classification:
          addEmployeeDocumentDto.classification?.trim().toUpperCase() ??
          'PRIVATE',
        notes: this.normalizeOptionalString(addEmployeeDocumentDto.notes),
        metadata: this.normalizeDocumentMetadata(
          addEmployeeDocumentDto.metadata,
        ),
        retention_until: retentionUntil,
        uploaded_by_company_user_id: actor.companyMembershipId ?? null,
      }),
    );

    const savedDocument = await documentRepository.findOneOrFail({
      where: { id: document.id },
      relations: {
        uploaded_by: {
          user: true,
        },
      },
    });

    await this.securityEventsService.logBestEffort({
      eventType: SecurityEventType.EMPLOYEE_UPDATED,
      outcome: SecurityEventOutcome.SUCCESS,
      actor,
      companyId,
      targetUserId: actor.id,
      resourceType: 'employee_document',
      resourceId: savedDocument.id,
      context,
      metadata: {
        action: 'employee_document_uploaded',
        employee_id: employee.id,
        classification: savedDocument.classification,
      },
    });

    return this.mapDocument(savedDocument);
  }

  async downloadDocument(
    companyId: number,
    employeeId: number,
    documentId: number,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const document = await this.employeeDocumentRepository.findOne({
      where: {
        id: documentId,
        employee_id: employee.id,
      },
    });

    if (!document) {
      throw new NotFoundException('Employee document not found');
    }
    if (
      document.type === FAMILY_DOCUMENT_TYPE &&
      !(await this.familyContacts.canAccess(
        actor,
        employee,
        FAMILY_CONTACT_PERMISSIONS.read,
      ))
    ) {
      throw new NotFoundException('Employee document not found');
    }

    if (this.isArchivedDocument(document)) {
      throw new NotFoundException('Employee document has been archived');
    }

    if (document.retention_until && document.retention_until <= new Date()) {
      throw new NotFoundException(
        'Employee document is no longer available for download',
      );
    }

    const buffer = await this.filesService.readManagedFile(document.file_url);

    if (!buffer) {
      throw new NotFoundException(
        'Employee document file was not found in storage',
      );
    }

    document.download_count = (document.download_count ?? 0) + 1;
    document.last_downloaded_at = new Date();
    document.last_downloaded_by_company_user_id =
      actor.companyMembershipId ?? null;
    await this.employeeDocumentRepository.save(document);

    await this.securityEventsService.logBestEffort({
      eventType: SecurityEventType.EMPLOYEE_DOCUMENT_DOWNLOADED,
      outcome: SecurityEventOutcome.SUCCESS,
      actor,
      companyId,
      targetUserId: actor.id,
      resourceType: 'employee_document',
      resourceId: document.id,
      context,
      metadata: {
        employee_id: employee.id,
        classification: document.classification,
        download_count: document.download_count,
      },
    });

    return {
      buffer,
      fileName:
        document.original_file_name ??
        document.title ??
        `employee-document-${document.id}`,
      mimeType: document.mime_type ?? 'application/octet-stream',
    };
  }

  async removeDocument(
    companyId: number,
    employeeId: number,
    documentId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const document = await this.employeeDocumentRepository.findOne({
      where: {
        id: documentId,
        employee_id: employee.id,
      },
    });

    if (!document) {
      throw new NotFoundException('Employee document not found');
    }
    if (
      document.type === FAMILY_DOCUMENT_TYPE &&
      !(await this.familyContacts.canAccess(
        actor,
        employee,
        FAMILY_CONTACT_PERMISSIONS.remove,
      ))
    ) {
      throw new NotFoundException('Employee document not found');
    }
    if (document.type === FAMILY_DOCUMENT_TYPE)
      await this.assertFamilyDocumentUnused(document);

    if (this.isArchivedDocument(document)) {
      return {
        message:
          'Employee document retained in historical records. Hard delete is disabled.',
      };
    }

    document.notes = this.buildArchiveAuditNote(
      ARCHIVED_DOCUMENT_NOTE_PREFIX,
      actor,
      document.notes,
    );
    await this.employeeDocumentRepository.save(document);

    return { message: 'Employee document archived successfully' };
  }

  // ──────────────────────────────────────────────
  //  CONTACT MANAGEMENT
  // ──────────────────────────────────────────────

  async addContact(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeContactDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeContactRepository();
    const contact = await repository.save(
      repository.create({
        employee_id: employee.id,
        contact_type: dto.contact_type,
        phone_number: this.normalizeOptionalString(dto.phone_number),
        email: this.normalizeOptionalString(dto.email)?.toLowerCase() ?? null,
        is_primary: dto.is_primary ?? false,
        is_verified: dto.is_verified ?? false,
        notes: this.normalizeOptionalString(dto.notes),
      }),
    );

    return this.mapContact(contact);
  }

  async updateContact(
    companyId: number,
    employeeId: number,
    contactId: number,
    dto: UpdateEmployeeContactDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeContactRepository();
    const contact = await repository.findOne({
      where: { id: contactId, employee_id: employee.id },
    });

    if (!contact) {
      throw new NotFoundException('Employee contact not found');
    }

    if (this.isArchivedContact(contact)) {
      throw new NotFoundException('Employee contact has been archived');
    }

    const previousPhone = contact.phone_number;
    const previousEmail = contact.email;
    if (dto.contact_type !== undefined) contact.contact_type = dto.contact_type;
    if (dto.phone_number !== undefined)
      contact.phone_number = this.normalizeOptionalString(dto.phone_number);
    if (dto.email !== undefined)
      contact.email =
        this.normalizeOptionalString(dto.email)?.toLowerCase() ?? null;
    if (dto.is_primary !== undefined) contact.is_primary = dto.is_primary;
    if (dto.is_verified !== undefined) {
      contact.is_verified = dto.is_verified;
    } else if (
      contact.phone_number !== previousPhone ||
      contact.email !== previousEmail
    ) {
      contact.is_verified = false;
    }
    if (dto.notes !== undefined)
      contact.notes = this.normalizeOptionalString(dto.notes);

    const saved = await repository.save(contact);
    return this.mapContact(saved);
  }

  async removeContact(
    companyId: number,
    employeeId: number,
    contactId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string; identity_released: boolean }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    return this.dataSource.transaction(async (manager) => {
      const repository = this.getEmployeeContactRepository(manager);
      const contact = await repository.findOne({
        where: { id: contactId, employee_id: employee.id },
      });

      if (!contact) {
        throw new NotFoundException('Employee contact not found');
      }

      if (this.isArchivedContact(contact)) {
        return {
          message: 'Employee contact information has already been removed.',
          identity_released: false,
        };
      }

      const removedEmail = contact.email?.trim().toLowerCase() ?? null;
      const removedPhone = contact.phone_number?.trim() ?? null;
      let identityReleased = false;

      if (
        employee.employment_status === EmploymentStatusEnum.EXITED &&
        (removedEmail || removedPhone)
      ) {
        const membershipRepository = this.getCompanyUserRepository(manager);
        const userRepository = this.getUserRepository(manager);
        const matchedUser = employee.company_user_id
          ? null
          : await userRepository
              .createQueryBuilder('user')
              .where(
                [
                  removedEmail
                    ? 'LOWER(user.email) = LOWER(:removedEmail)'
                    : null,
                  removedPhone ? 'user.phone = :removedPhone' : null,
                ]
                  .filter(Boolean)
                  .join(' OR '),
                { removedEmail, removedPhone },
              )
              .getOne();
        const membership = employee.company_user_id
          ? await membershipRepository.findOne({
              where: { id: employee.company_user_id, company_id: companyId },
            })
          : matchedUser
            ? await membershipRepository.findOne({
                where: { user_id: matchedUser.id, company_id: companyId },
              })
            : null;
        if (membership) {
          await lockCompanyAccess(manager, companyId);
          const currentMembership = await membershipRepository.findOneByOrFail({
            id: membership.id,
            company_id: companyId,
          });
          const user = await userRepository.findOne({
            where: { id: currentMembership.user_id },
            lock: { mode: 'pessimistic_write' },
          });
          const memberships = await membershipRepository.find({
            where: { user_id: currentMembership.user_id },
          });
          if (memberships.some((entry) => entry.id !== membership.id)) {
            throw new ConflictException(
              'This login is used by another company. Unlink the account before releasing its email or phone number.',
            );
          }

          if (user) {
            if (
              removedEmail &&
              user.email.trim().toLowerCase() === removedEmail
            ) {
              user.email = `released-${user.id}@invalid.local`;
              user.is_email_verified = false;
              identityReleased = true;
            }
            if (removedPhone && user.phone === removedPhone) {
              user.phone = `released-${user.id}`;
              identityReleased = true;
            }
            if (identityReleased) {
              assertCompanyAccessEditor(actor, companyId, membership.user_id);
              if (currentMembership.status === 'active') {
                await this.companiesService.removeUserFromCompany(
                  companyId,
                  membership.user_id,
                  actor,
                  resolveAuditContext(),
                  manager,
                );
              }
              const previousStatus = user.status;
              user.status = 'inactive';
              user.auth_token_version = (user.auth_token_version ?? 0) + 1;
              user.auth_token_invalid_before = new Date();
              await userRepository.save(user);
              await this.securityEventsService.log(
                {
                  eventType: SecurityEventType.USER_STATUS_CHANGED,
                  outcome: SecurityEventOutcome.SUCCESS,
                  actor,
                  companyId,
                  targetUserId: user.id,
                  targetCompanyUserId: membership.id,
                  reason:
                    'Exited employee login deactivated during contact release',
                  oldValues: { status: previousStatus },
                  newValues: { status: user.status },
                  context: resolveAuditContext(),
                },
                manager,
              );
            }
          }
        }
      }

      contact.email = null;
      contact.phone_number = null;
      contact.is_primary = false;
      contact.is_verified = false;
      contact.notes = this.buildArchiveAuditNote(
        ARCHIVED_CONTACT_NOTE_PREFIX,
        actor,
        contact.notes,
      );
      await repository.save(contact);

      return {
        message: identityReleased
          ? 'Contact removed and organization email or phone released for reuse.'
          : 'Employee contact information removed successfully.',
        identity_released: identityReleased,
      };
    });
  }

  // ──────────────────────────────────────────────
  //  ADDRESS MANAGEMENT
  // ──────────────────────────────────────────────

  async addAddress(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeAddressDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeAddressRepository();
    const address = await repository.save(
      repository.create({
        employee_id: employee.id,
        address_line_1: this.normalizeOptionalString(dto.address_line_1),
        address_line_2: this.normalizeOptionalString(dto.address_line_2),
        city: this.normalizeOptionalString(dto.city),
        state: this.normalizeOptionalString(dto.state),
        country: this.normalizeOptionalString(dto.country),
        postal_code: this.normalizeOptionalString(dto.postal_code),
        address_type: dto.address_type,
        is_primary: dto.is_primary ?? false,
      }),
    );

    return this.mapAddress(address);
  }

  async updateAddress(
    companyId: number,
    employeeId: number,
    addressId: number,
    dto: UpdateEmployeeAddressDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeAddressRepository();
    const address = await repository.findOne({
      where: { id: addressId, employee_id: employee.id },
    });

    if (!address) {
      throw new NotFoundException('Employee address not found');
    }

    if (this.isArchivedAddress(address)) {
      throw new NotFoundException('Employee address has been archived');
    }

    if (dto.address_line_1 !== undefined)
      address.address_line_1 = this.normalizeOptionalString(dto.address_line_1);
    if (dto.address_line_2 !== undefined)
      address.address_line_2 = this.normalizeOptionalString(dto.address_line_2);
    if (dto.city !== undefined)
      address.city = this.normalizeOptionalString(dto.city);
    if (dto.state !== undefined)
      address.state = this.normalizeOptionalString(dto.state);
    if (dto.country !== undefined)
      address.country = this.normalizeOptionalString(dto.country);
    if (dto.postal_code !== undefined)
      address.postal_code = this.normalizeOptionalString(dto.postal_code);
    if (dto.address_type !== undefined) address.address_type = dto.address_type;
    if (dto.is_primary !== undefined) address.is_primary = dto.is_primary;

    const saved = await repository.save(address);
    return this.mapAddress(saved);
  }

  async removeAddress(
    companyId: number,
    employeeId: number,
    addressId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeAddressRepository();
    const address = await repository.findOne({
      where: { id: addressId, employee_id: employee.id },
    });

    if (!address) {
      throw new NotFoundException('Employee address not found');
    }

    if (this.isArchivedAddress(address)) {
      return {
        message:
          'Employee address retained in historical records. Hard delete is disabled.',
      };
    }

    address.address_line_1 = this.buildArchivedFieldValue(
      ARCHIVED_ADDRESS_PREFIX,
      address.address_line_1,
      255,
    );
    address.is_primary = false;

    await repository.save(address);
    return { message: 'Employee address archived successfully' };
  }

  // ──────────────────────────────────────────────
  //  RELATIVE MANAGEMENT
  // ──────────────────────────────────────────────

  async addRelative(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeRelativeDto,
    actor: AuthenticatedUser,
  ) {
    if (companyId !== actor.companyId)
      throw new ForbiddenException('Company context does not match.');
    return (
      await this.familyContacts.mutate(actor, employeeId, {
        action: 'CREATE',
        data: dto,
      })
    ).contact;
  }

  async updateRelative(
    companyId: number,
    employeeId: number,
    relativeId: number,
    dto: UpdateEmployeeRelativeDto,
    actor: AuthenticatedUser,
  ) {
    if (companyId !== actor.companyId)
      throw new ForbiddenException('Company context does not match.');
    return (
      await this.familyContacts.mutate(actor, employeeId, {
        action: 'UPDATE',
        id: relativeId,
        data: dto,
      })
    ).contact;
  }

  async removeRelative(
    companyId: number,
    employeeId: number,
    relativeId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    if (companyId !== actor.companyId)
      throw new ForbiddenException('Company context does not match.');
    await this.familyContacts.mutate(actor, employeeId, {
      action: 'DELETE',
      id: relativeId,
    });
    return { message: 'Employee relative archived successfully' };
  }

  // ──────────────────────────────────────────────
  //  IDENTIFICATION MANAGEMENT
  // ──────────────────────────────────────────────

  private identificationDocumentUrl(url: string | undefined) {
    const normalized = this.normalizeOptionalString(url);
    if (normalized?.startsWith(IDENTIFICATION_COPY_PATH_PREFIX)) {
      throw new BadRequestException('Upload the identification PDF as a file.');
    }
    return normalized;
  }

  private async saveIdentificationCopy(
    companyId: number,
    employeeId: number,
    pdf: Base64FileDto,
  ) {
    const file = await this.filesService.savePrivateBase64File(pdf, {
      directorySegments: identificationCopyDirectory(companyId, employeeId),
      fileNamePrefix: 'id-copy',
      allowedMimeTypes: ['application/pdf'],
      maxFileSizeBytes: HR_PRIVATE_DOCUMENT_MAX_BYTES,
      validateFileSignature: true,
    });
    return file.publicPath;
  }

  private async removeIdentificationCopy(path: string) {
    try {
      await this.filesService.removeManagedFile(path);
    } catch {
      this.logger.warn('Could not clean up an identification PDF.');
    }
  }

  async downloadIdentificationCopy(
    companyId: number,
    employeeId: number,
    identificationId: number,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    if (
      !(await this.canViewSensitiveEmployeeRecord(
        actor,
        employee,
        EMPLOYEE_SENSITIVE_PERMISSIONS.identificationCopy,
      ))
    )
      throw new ForbiddenException(
        'Permission to download identification copies is required for this employee.',
      );
    const identification =
      await this.getEmployeeIdentificationRepository().findOneBy({
        id: identificationId,
        employee_id: employee.id,
      });
    if (
      !identification ||
      this.isArchivedIdentification(identification) ||
      !isIdentificationCopyPath(
        identification.document_url,
        companyId,
        employee.id,
      )
    ) {
      throw new NotFoundException('Identification PDF not found.');
    }
    const buffer = await this.filesService.readManagedFile(
      identification.document_url,
    );
    if (!buffer) throw new NotFoundException('Identification PDF not found.');

    await this.securityEventsService.logBestEffort({
      eventType: SecurityEventType.EMPLOYEE_DOCUMENT_DOWNLOADED,
      outcome: SecurityEventOutcome.SUCCESS,
      actor,
      companyId,
      targetCompanyUserId: employee.company_user_id,
      resourceType: 'employee_identification',
      resourceId: identification.id,
      context,
    });
    return {
      buffer,
      fileName: `identification-${identification.id}.pdf`,
      mimeType: 'application/pdf',
    };
  }

  async addIdentification(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeIdentificationDto,
    actor: AuthenticatedUser,
  ) {
    const number = updatedEmployeeNumber(dto.identification_number);
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    await this.assertIdentifierAvailable(
      companyId,
      employee.id,
      dto.identification_type,
      number,
    );

    const uploadedCopy = dto.file
      ? await this.saveIdentificationCopy(companyId, employeeId, dto.file)
      : undefined;
    const repository = this.getEmployeeIdentificationRepository();
    const identification = await repository
      .save(
        repository.create({
          employee_id: employee.id,
          identification_type: dto.identification_type,
          identification_number: number,
          issued_country: this.normalizeOptionalString(dto.issued_country),
          issue_date: dto.issue_date ?? null,
          issuing_authority: this.normalizeOptionalString(
            dto.issuing_authority,
          ),
          document_url:
            uploadedCopy ?? this.identificationDocumentUrl(dto.document_url),
          expiry_date: dto.expiry_date ?? null,
          is_primary: dto.is_primary ?? false,
          is_verified: false,
          verified_at: null,
          verified_by_company_user_id: null,
        }),
      )
      .catch(async (error: unknown) => {
        if (uploadedCopy) await this.removeIdentificationCopy(uploadedCopy);
        throw error;
      });

    await this.securityEventsService.log({
      eventType: SecurityEventType.EMPLOYEE_UPDATED,
      outcome: SecurityEventOutcome.SUCCESS,
      actor,
      companyId,
      targetCompanyUserId: employee.company_user_id,
      resourceType: 'employee_identification',
      resourceId: identification.id,
      oldValues: null,
      newValues: {
        type: identification.identification_type,
        number_masked: this.maskAuditNumber(
          identification.identification_number,
        ),
        has_pdf_copy: !!uploadedCopy,
      },
      context: resolveAuditContext(),
    });
    return this.mapIdentificationForActor(identification, employee, actor);
  }

  async updateIdentification(
    companyId: number,
    employeeId: number,
    identificationId: number,
    dto: UpdateEmployeeIdentificationDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const uploadedCopy = dto.file
      ? await this.saveIdentificationCopy(companyId, employeeId, dto.file)
      : undefined;
    const transaction = this.dataSource.transaction(async (manager) => {
      if (uploadedCopy || dto.document_url !== undefined) {
        // Take the employee lock before the ID lock, as permanent deletion
        // takes it before collecting the employee's files.
        await manager.getRepository(Employee).findOneOrFail({
          where: { id: employeeId, company_id: companyId },
          lock: { mode: 'pessimistic_read' },
        });
      }
      const repository = this.getEmployeeIdentificationRepository(manager);
      const identification = await repository.findOne({
        where: { id: identificationId, employee_id: employee.id },
        lock: { mode: 'pessimistic_write' },
      });

      if (!identification) {
        throw new NotFoundException('Employee identification not found');
      }

      if (this.isArchivedIdentification(identification)) {
        throw new NotFoundException(
          'Employee identification has been archived',
        );
      }

      const beforeIdentification = {
        type: identification.identification_type,
        number_masked: this.maskAuditNumber(
          identification.identification_number,
        ),
        is_verified: identification.is_verified,
      };
      const verificationFields = [
        'identification_type',
        'identification_number',
        'issued_country',
        'issue_date',
        'issuing_authority',
        'document_url',
        'expiry_date',
      ] as const;
      const beforeVerificationFields = verificationFields.map(
        (field) => identification[field],
      );
      const previousDocumentUrl = identification.document_url;
      const nextNumber =
        dto.identification_number === undefined
          ? identification.identification_number
          : updatedEmployeeNumber(
              dto.identification_number,
              identification.identification_number,
            );
      await this.assertIdentifierAvailable(
        companyId,
        employee.id,
        dto.identification_type ?? identification.identification_type,
        nextNumber,
        manager,
      );

      if (dto.identification_type !== undefined)
        identification.identification_type = dto.identification_type;
      identification.identification_number = nextNumber;
      if (dto.issued_country !== undefined)
        identification.issued_country = this.normalizeOptionalString(
          dto.issued_country,
        );
      if (dto.issue_date !== undefined)
        identification.issue_date = dto.issue_date;
      if (dto.issuing_authority !== undefined)
        identification.issuing_authority = this.normalizeOptionalString(
          dto.issuing_authority,
        );
      if (uploadedCopy) identification.document_url = uploadedCopy;
      else if (dto.document_url !== undefined)
        identification.document_url = this.identificationDocumentUrl(
          dto.document_url,
        );
      if (dto.expiry_date !== undefined)
        identification.expiry_date = dto.expiry_date ?? null;
      if (dto.is_primary !== undefined)
        identification.is_primary = dto.is_primary;
      if (
        identification.is_verified &&
        verificationFields.some(
          (field, index) =>
            identification[field] !== beforeVerificationFields[index],
        )
      ) {
        identification.is_verified = false;
        identification.verified_at = null;
        identification.verified_by_company_user_id = null;
      }

      const saved = await repository.save(identification);
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.EMPLOYEE_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          targetCompanyUserId: employee.company_user_id,
          resourceType: 'employee_identification',
          resourceId: saved.id,
          oldValues: beforeIdentification,
          newValues: {
            type: saved.identification_type,
            number_masked: this.maskAuditNumber(saved.identification_number),
            is_verified: saved.is_verified,
            has_pdf_copy: isIdentificationCopyPath(
              saved.document_url,
              companyId,
              employeeId,
            ),
          },
          context: resolveAuditContext(),
        },
        manager,
      );
      return { saved, previousDocumentUrl };
    });
    const { saved, previousDocumentUrl } = await transaction.catch(
      async (error: unknown) => {
        if (uploadedCopy) await this.removeIdentificationCopy(uploadedCopy);
        throw error;
      },
    );
    if (
      previousDocumentUrl !== saved.document_url &&
      isIdentificationCopyPath(previousDocumentUrl, companyId, employeeId)
    ) {
      await this.removeIdentificationCopy(previousDocumentUrl);
    }
    return this.mapIdentificationForActor(saved, employee, actor);
  }

  async verifyTaxIdentification(
    companyId: number,
    employeeId: number,
    identificationId: number,
    expectedUpdatedAt: string,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    return this.dataSource.transaction(async (manager) => {
      const repository = this.getEmployeeIdentificationRepository(manager);
      const identification = await repository.findOne({
        where: { id: identificationId, employee_id: employee.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!identification || this.isArchivedIdentification(identification)) {
        throw new NotFoundException('Employee identification not found');
      }
      const permitTypes = new Set([
        IdentificationTypeEnum.WORK_PERMIT,
        IdentificationTypeEnum.WORK_PERMIT_EXEMPTION,
        IdentificationTypeEnum.RESIDENCE_PERMIT,
      ]);
      const isPermit = permitTypes.has(identification.identification_type);
      if (
        !isPermit &&
        identification.identification_type !== IdentificationTypeEnum.TAX_ID
      )
        throw new BadRequestException(
          'Select an employee tax ID or permit to verify.',
        );
      if (
        identification.updated_at.getTime() !== Date.parse(expectedUpdatedAt)
      ) {
        throw new ConflictException(
          'The identification changed. Refresh the employee profile and review it again.',
        );
      }
      if (
        !isPermit &&
        !taxIdentificationDigits(identification.identification_number)
      ) {
        throw new BadRequestException('TIN must contain 9 digits.');
      }
      if (
        isPermit &&
        (!identification.document_url ||
          !identification.issue_date ||
          (identification.identification_type !==
            IdentificationTypeEnum.WORK_PERMIT_EXEMPTION &&
            !identification.expiry_date) ||
          (identification.expiry_date &&
            identification.expiry_date < identification.issue_date))
      )
        throw new BadRequestException(
          'Attach the permit or exemption and record its valid issue and expiry dates before verification.',
        );
      if (identification.is_verified)
        return this.mapIdentificationForActor(identification, employee, actor);

      identification.is_verified = true;
      identification.verified_at = new Date();
      identification.verified_by_company_user_id =
        actor.companyMembershipId ?? null;
      const saved = await repository.save(identification);
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.EMPLOYEE_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          targetCompanyUserId: employee.company_user_id,
          resourceType: 'employee_identification',
          resourceId: saved.id,
          oldValues: { is_verified: false },
          newValues: { is_verified: true },
          context: resolveAuditContext(),
        },
        manager,
      );
      return this.mapIdentificationForActor(saved, employee, actor);
    });
  }

  async removeIdentification(
    companyId: number,
    employeeId: number,
    identificationId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    return this.dataSource.transaction(async (manager) => {
      const repository = this.getEmployeeIdentificationRepository(manager);
      const identification = await repository.findOne({
        where: { id: identificationId, employee_id: employee.id },
        lock: { mode: 'pessimistic_write' },
      });

      if (!identification) {
        throw new NotFoundException('Employee identification not found');
      }

      if (this.isArchivedIdentification(identification)) {
        return {
          message:
            'Employee identification retained in historical records. Hard delete is disabled.',
        };
      }

      identification.identification_number = this.buildArchivedUniqueFieldValue(
        ARCHIVED_IDENTIFICATION_PREFIX,
        String(identification.id),
        identification.identification_number,
        120,
      );
      identification.is_primary = false;
      identification.is_verified = false;
      identification.verified_at = null;
      identification.verified_by_company_user_id = null;

      await repository.save(identification);
      return { message: 'Employee identification archived successfully' };
    });
  }

  // ──────────────────────────────────────────────
  //  BANK ACCOUNT MANAGEMENT
  // ──────────────────────────────────────────────

  async addBankAccount(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeBankAccountDto,
    actor: AuthenticatedUser,
  ) {
    const number = updatedEmployeeNumber(dto.account_number);
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const employeeName = this.buildEmployeeDisplayName(employee);
    const repository = this.getEmployeeBankAccountRepository();
    const bankAccount = await repository.save(
      repository.create({
        employee_id: employee.id,
        bank_name: this.normalizeOptionalString(dto.bank_name),
        account_name:
          this.normalizeOptionalString(dto.account_name) ?? employeeName,
        account_number: number,
        branch_name: this.normalizeOptionalString(dto.branch_name),
        bank_code:
          this.normalizeOptionalString(dto.bank_code)?.toUpperCase() ?? null,
        bank_branch_code: this.normalizeOptionalString(dto.bank_branch_code),
        account_currency:
          this.normalizeOptionalString(dto.account_currency)?.toUpperCase() ??
          'TZS',
        account_type: this.normalizeOptionalString(dto.account_type),
        swift_code: this.normalizeOptionalString(dto.swift_code),
        mobile_money_provider: this.normalizeOptionalString(
          dto.mobile_money_provider,
        ),
        verification_status: 'PENDING',
        created_by_company_user_id: actor.companyMembershipId ?? null,
        effective_from: this.normalizeOptionalString(dto.effective_from),
        effective_to: this.normalizeOptionalString(dto.effective_to),
        is_primary: dto.is_primary ?? false,
      }),
    );

    await this.securityEventsService.log({
      eventType: SecurityEventType.EMPLOYEE_UPDATED,
      outcome: SecurityEventOutcome.SUCCESS,
      actor,
      companyId,
      targetCompanyUserId: employee.company_user_id,
      resourceType: 'employee_bank_account',
      resourceId: bankAccount.id,
      oldValues: null,
      newValues: this.bankAuditSnapshot(bankAccount),
      context: resolveAuditContext(),
    });

    return this.mapBankAccountForActor(bankAccount, employee, actor);
  }

  async updateBankAccount(
    companyId: number,
    employeeId: number,
    bankAccountId: number,
    dto: UpdateEmployeeBankAccountDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = this.getEmployeeBankAccountRepository(manager);
      const bankAccount = await repository.findOne({
        where: { id: bankAccountId, employee_id: employee.id },
        lock: { mode: 'pessimistic_write' },
      });

      if (!bankAccount) {
        throw new NotFoundException('Employee bank account not found');
      }

      if (this.isArchivedBankAccount(bankAccount)) {
        throw new NotFoundException('Employee bank account has been archived');
      }

      const beforeBankAccount = this.bankAuditSnapshot(bankAccount);
      const routingDetails = (account: EmployeeBankAccount) => [
        account.bank_name,
        account.account_name,
        account.account_number,
        account.branch_name,
        account.bank_code,
        account.bank_branch_code,
        account.account_currency,
        account.account_type,
        account.swift_code,
        account.mobile_money_provider,
      ];
      const previousRouting = routingDetails(bankAccount);

      if (dto.bank_name !== undefined)
        bankAccount.bank_name = this.normalizeOptionalString(dto.bank_name);
      if (dto.account_name !== undefined)
        bankAccount.account_name = this.normalizeOptionalString(
          dto.account_name,
        );
      if (dto.account_number !== undefined)
        bankAccount.account_number = updatedEmployeeNumber(
          dto.account_number,
          bankAccount.account_number,
        );
      if (dto.branch_name !== undefined)
        bankAccount.branch_name = this.normalizeOptionalString(dto.branch_name);
      if (dto.bank_code !== undefined)
        bankAccount.bank_code =
          this.normalizeOptionalString(dto.bank_code)?.toUpperCase() ?? null;
      if (dto.bank_branch_code !== undefined)
        bankAccount.bank_branch_code = this.normalizeOptionalString(
          dto.bank_branch_code,
        );
      if (dto.account_currency !== undefined)
        bankAccount.account_currency =
          this.normalizeOptionalString(dto.account_currency)?.toUpperCase() ??
          'TZS';
      if (dto.account_type !== undefined)
        bankAccount.account_type = this.normalizeOptionalString(
          dto.account_type,
        );
      if (dto.swift_code !== undefined)
        bankAccount.swift_code = this.normalizeOptionalString(dto.swift_code);
      if (dto.mobile_money_provider !== undefined)
        bankAccount.mobile_money_provider = this.normalizeOptionalString(
          dto.mobile_money_provider,
        );
      if (dto.effective_from !== undefined)
        bankAccount.effective_from = this.normalizeOptionalString(
          dto.effective_from,
        );
      if (dto.effective_to !== undefined)
        bankAccount.effective_to = this.normalizeOptionalString(
          dto.effective_to,
        );
      if (dto.is_primary !== undefined) bankAccount.is_primary = dto.is_primary;

      if (
        bankAccount.effective_from &&
        bankAccount.effective_to &&
        bankAccount.effective_to < bankAccount.effective_from
      )
        throw new BadRequestException(
          'The bank account end date must be on or after its start date.',
        );
      if (
        routingDetails(bankAccount).some(
          (value, index) => value !== previousRouting[index],
        )
      ) {
        bankAccount.verification_status = 'PENDING';
        bankAccount.verified_at = null;
        bankAccount.verified_by_company_user_id = null;
        bankAccount.created_by_company_user_id =
          actor.companyMembershipId ?? null;
      }
      if (
        bankAccount.is_primary &&
        (dto.is_primary ||
          dto.account_currency !== undefined ||
          dto.effective_from !== undefined ||
          dto.effective_to !== undefined)
      ) {
        const otherAccounts = await repository.find({
          where: {
            employee_id: employee.id,
            is_primary: true,
            account_currency: bankAccount.account_currency,
          },
          select: [
            'id',
            'effective_from',
            'effective_to',
            'verification_status',
          ],
        });
        if (
          otherAccounts.some(
            (other) =>
              other.id !== bankAccount.id &&
              other.verification_status !== ARCHIVED_BANK_ACCOUNT_STATUS &&
              (!bankAccount.effective_to ||
                !other.effective_from ||
                other.effective_from <= bankAccount.effective_to) &&
              (!other.effective_to ||
                !bankAccount.effective_from ||
                bankAccount.effective_from <= other.effective_to),
          )
        )
          throw new ConflictException(
            'End or clear the other preferred bank account for this currency before changing the preference.',
          );
      }
      const saved = await repository.save(bankAccount);
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.EMPLOYEE_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          targetCompanyUserId: employee.company_user_id,
          resourceType: 'employee_bank_account',
          resourceId: saved.id,
          oldValues: beforeBankAccount,
          newValues: this.bankAuditSnapshot(saved),
          context: resolveAuditContext(),
        },
        manager,
      );
      return this.mapBankAccountForActor(saved, employee, actor);
    });
  }

  async verifyBankAccount(
    companyId: number,
    employeeId: number,
    bankAccountId: number,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = this.getEmployeeBankAccountRepository(manager);
      const account = await repository.findOne({
        where: { id: bankAccountId, employee_id: employee.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!account || this.isArchivedBankAccount(account)) {
        throw new NotFoundException('Employee bank account not found');
      }
      if (
        account.created_by_company_user_id === actor.companyMembershipId &&
        !hasHrRole(actor)
      ) {
        throw new ForbiddenException(
          'A different user must verify the bank account',
        );
      }
      if (account.verification_status !== 'PENDING') {
        throw new ConflictException(
          'Only pending bank accounts can be verified',
        );
      }
      const beforeBankAccount = this.bankAuditSnapshot(account);
      account.verification_status = 'VERIFIED';
      account.verified_at = new Date();
      account.verified_by_company_user_id = actor.companyMembershipId ?? null;
      const saved = await repository.save(account);
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.EMPLOYEE_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          targetCompanyUserId: employee.company_user_id,
          resourceType: 'employee_bank_account',
          resourceId: saved.id,
          oldValues: beforeBankAccount,
          newValues: this.bankAuditSnapshot(saved),
          context: resolveAuditContext(),
        },
        manager,
      );
      return this.mapBankAccountForActor(saved, employee, actor);
    });
  }

  async removeBankAccount(
    companyId: number,
    employeeId: number,
    bankAccountId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeBankAccountRepository();
    const bankAccount = await repository.findOne({
      where: { id: bankAccountId, employee_id: employee.id },
    });

    if (!bankAccount) {
      throw new NotFoundException('Employee bank account not found');
    }

    if (this.isArchivedBankAccount(bankAccount)) {
      return {
        message:
          'Employee bank account retained in historical records. Hard delete is disabled.',
      };
    }

    bankAccount.verification_status = ARCHIVED_BANK_ACCOUNT_STATUS;
    bankAccount.is_primary = false;
    bankAccount.effective_to =
      bankAccount.effective_to ?? formatDateOnly(new Date());

    await repository.save(bankAccount);
    return { message: 'Employee bank account archived successfully' };
  }

  async listAcademicQualifications(
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeAcademicQualificationRepository();
    const qualifications = await repository.find({
      where: { employee_id: employee.id },
      relations: {
        uploaded_by: {
          user: true,
        },
      },
      order: { id: 'ASC' },
    });

    return qualifications
      .filter(
        (qualification) => !this.isArchivedAcademicQualification(qualification),
      )
      .map((qualification) => this.mapAcademicQualification(qualification));
  }

  async addAcademicQualification(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeAcademicQualificationDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    this.assertDateOrder(
      dto.start_date,
      dto.end_date,
      'Academic qualification end_date cannot be before start_date',
    );

    const repository = this.getEmployeeAcademicQualificationRepository();
    const qualification = await repository.save(
      repository.create({
        employee_id: employee.id,
        country_of_residence: dto.country_of_residence.trim(),
        education_level: dto.education_level.trim(),
        institution_name: dto.institution_name.trim(),
        degree_or_certificate: dto.degree_or_certificate.trim(),
        field_of_study: dto.field_of_study.trim(),
        start_date: dto.start_date,
        end_date: dto.end_date,
        academic_certificate_document_url:
          dto.academic_certificate_document_url?.trim() || null,
        uploaded_by_company_user_id: actor.companyMembershipId ?? null,
      }),
    );

    const saved = await repository.findOneOrFail({
      where: { id: qualification.id },
      relations: {
        uploaded_by: {
          user: true,
        },
      },
    });

    return this.mapAcademicQualification(saved);
  }

  async updateAcademicQualification(
    companyId: number,
    employeeId: number,
    academicQualificationId: number,
    dto: UpdateEmployeeAcademicQualificationDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeAcademicQualificationRepository();
    const qualification = await repository.findOne({
      where: { id: academicQualificationId, employee_id: employee.id },
      relations: {
        uploaded_by: {
          user: true,
        },
      },
    });

    if (!qualification) {
      throw new NotFoundException('Employee academic qualification not found');
    }

    if (this.isArchivedAcademicQualification(qualification)) {
      throw new NotFoundException(
        'Employee academic qualification has been archived',
      );
    }

    if (dto.country_of_residence !== undefined) {
      qualification.country_of_residence = dto.country_of_residence.trim();
    }
    if (dto.education_level !== undefined) {
      qualification.education_level = dto.education_level.trim();
    }
    if (dto.institution_name !== undefined) {
      qualification.institution_name = dto.institution_name.trim();
    }
    if (dto.degree_or_certificate !== undefined) {
      qualification.degree_or_certificate = dto.degree_or_certificate.trim();
    }
    if (dto.field_of_study !== undefined) {
      qualification.field_of_study = dto.field_of_study.trim();
    }
    if (dto.start_date !== undefined) {
      qualification.start_date = dto.start_date;
    }
    if (dto.end_date !== undefined) {
      qualification.end_date = dto.end_date;
    }
    if (dto.academic_certificate_document_url !== undefined) {
      qualification.academic_certificate_document_url =
        dto.academic_certificate_document_url.trim();
      qualification.uploaded_by_company_user_id =
        actor.companyMembershipId ?? null;
    }

    this.assertDateOrder(
      qualification.start_date,
      qualification.end_date,
      'Academic qualification end_date cannot be before start_date',
    );

    const saved = await repository.save(qualification);
    return this.mapAcademicQualification(saved);
  }

  async removeAcademicQualification(
    companyId: number,
    employeeId: number,
    academicQualificationId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeAcademicQualificationRepository();
    const qualification = await repository.findOne({
      where: { id: academicQualificationId, employee_id: employee.id },
    });

    if (!qualification) {
      throw new NotFoundException('Employee academic qualification not found');
    }

    if (this.isArchivedAcademicQualification(qualification)) {
      return {
        message:
          'Employee academic qualification retained in historical records. Hard delete is disabled.',
      };
    }

    qualification.field_of_study = this.buildArchivedFieldValue(
      ARCHIVED_ACADEMIC_QUALIFICATION_PREFIX,
      qualification.field_of_study,
      150,
    );

    await repository.save(qualification);
    return { message: 'Employee academic qualification archived successfully' };
  }

  async listProfessionalQualifications(
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeProfessionalQualificationRepository();
    const qualifications = await repository.find({
      where: { employee_id: employee.id },
      relations: {
        uploaded_by: {
          user: true,
        },
      },
      order: { id: 'ASC' },
    });

    return qualifications
      .filter(
        (qualification) =>
          !this.isArchivedProfessionalQualification(qualification),
      )
      .map((qualification) => this.mapProfessionalQualification(qualification));
  }

  async addProfessionalQualification(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeProfessionalQualificationDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    if (dto.expiry_date) {
      this.assertDateOrder(
        dto.issue_date,
        dto.expiry_date,
        'Professional qualification expiry_date cannot be before issue_date',
      );
    }

    const repository = this.getEmployeeProfessionalQualificationRepository();
    const qualification = await repository.save(
      repository.create({
        employee_id: employee.id,
        country_of_residence: dto.country_of_residence.trim(),
        institution_name: dto.institution_name.trim(),
        programme_name: dto.programme_name.trim(),
        issuing_organization: dto.issuing_organization.trim(),
        issue_date: dto.issue_date,
        expiry_date: dto.expiry_date ?? null,
        professional_certificate_document_url:
          dto.professional_certificate_document_url?.trim() || null,
        uploaded_by_company_user_id: actor.companyMembershipId ?? null,
      }),
    );

    const saved = await repository.findOneOrFail({
      where: { id: qualification.id },
      relations: {
        uploaded_by: {
          user: true,
        },
      },
    });

    return this.mapProfessionalQualification(saved);
  }

  async updateProfessionalQualification(
    companyId: number,
    employeeId: number,
    professionalQualificationId: number,
    dto: UpdateEmployeeProfessionalQualificationDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeProfessionalQualificationRepository();
    const qualification = await repository.findOne({
      where: { id: professionalQualificationId, employee_id: employee.id },
      relations: {
        uploaded_by: {
          user: true,
        },
      },
    });

    if (!qualification) {
      throw new NotFoundException(
        'Employee professional qualification not found',
      );
    }

    if (this.isArchivedProfessionalQualification(qualification)) {
      throw new NotFoundException(
        'Employee professional qualification has been archived',
      );
    }

    if (dto.country_of_residence !== undefined) {
      qualification.country_of_residence = dto.country_of_residence.trim();
    }
    if (dto.institution_name !== undefined) {
      qualification.institution_name = dto.institution_name.trim();
    }
    if (dto.programme_name !== undefined) {
      qualification.programme_name = dto.programme_name.trim();
    }
    if (dto.issuing_organization !== undefined) {
      qualification.issuing_organization = dto.issuing_organization.trim();
    }
    if (dto.issue_date !== undefined) {
      qualification.issue_date = dto.issue_date;
    }
    if (dto.expiry_date !== undefined) {
      qualification.expiry_date = dto.expiry_date ?? null;
    }
    if (dto.professional_certificate_document_url !== undefined) {
      qualification.professional_certificate_document_url =
        dto.professional_certificate_document_url.trim();
      qualification.uploaded_by_company_user_id =
        actor.companyMembershipId ?? null;
    }

    if (qualification.expiry_date) {
      this.assertDateOrder(
        qualification.issue_date,
        qualification.expiry_date,
        'Professional qualification expiry_date cannot be before issue_date',
      );
    }

    const saved = await repository.save(qualification);
    return this.mapProfessionalQualification(saved);
  }

  async removeProfessionalQualification(
    companyId: number,
    employeeId: number,
    professionalQualificationId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeProfessionalQualificationRepository();
    const qualification = await repository.findOne({
      where: { id: professionalQualificationId, employee_id: employee.id },
    });

    if (!qualification) {
      throw new NotFoundException(
        'Employee professional qualification not found',
      );
    }

    if (this.isArchivedProfessionalQualification(qualification)) {
      return {
        message:
          'Employee professional qualification retained in historical records. Hard delete is disabled.',
      };
    }

    qualification.programme_name = this.buildArchivedFieldValue(
      ARCHIVED_PROFESSIONAL_QUALIFICATION_PREFIX,
      qualification.programme_name,
      150,
    );

    await repository.save(qualification);
    return {
      message: 'Employee professional qualification archived successfully',
    };
  }

  async listExperienceDetails(
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeExperienceRepository();
    const experienceDetails = await repository.find({
      where: { employee_id: employee.id },
      order: { start_date: 'DESC', id: 'DESC' },
    });

    return experienceDetails
      .filter(
        (experienceDetail) =>
          !this.isArchivedExperienceDetail(experienceDetail),
      )
      .map((experienceDetail) => this.mapExperienceDetail(experienceDetail));
  }

  async addExperienceDetail(
    companyId: number,
    employeeId: number,
    dto: CreateEmployeeExperienceDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const currentlyWorking = dto.currently_working ?? false;
    const endDate = currentlyWorking ? null : dto.end_date;

    if (!currentlyWorking && !endDate) {
      throw new BadRequestException(
        'Experience end_date is required when currently_working is false',
      );
    }

    if (endDate) {
      this.assertDateOrder(
        dto.start_date,
        endDate,
        'Experience end_date cannot be before start_date',
      );
    }

    const repository = this.getEmployeeExperienceRepository();
    const experienceDetail = await repository.save(
      repository.create({
        employee_id: employee.id,
        company_name: dto.company_name.trim(),
        job_title: dto.job_title.trim(),
        responsibilities_description: dto.responsibilities_description.trim(),
        start_date: dto.start_date,
        end_date: endDate,
        currently_working: currentlyWorking,
      }),
    );

    return this.mapExperienceDetail(experienceDetail);
  }

  async updateExperienceDetail(
    companyId: number,
    employeeId: number,
    experienceDetailId: number,
    dto: UpdateEmployeeExperienceDto,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeExperienceRepository();
    const experienceDetail = await repository.findOne({
      where: { id: experienceDetailId, employee_id: employee.id },
    });

    if (!experienceDetail) {
      throw new NotFoundException('Employee experience detail not found');
    }

    if (this.isArchivedExperienceDetail(experienceDetail)) {
      throw new NotFoundException(
        'Employee experience detail has been archived',
      );
    }

    if (dto.company_name !== undefined) {
      experienceDetail.company_name = dto.company_name.trim();
    }
    if (dto.job_title !== undefined) {
      experienceDetail.job_title = dto.job_title.trim();
    }
    if (dto.responsibilities_description !== undefined) {
      experienceDetail.responsibilities_description =
        dto.responsibilities_description.trim();
    }
    if (dto.start_date !== undefined) {
      experienceDetail.start_date = dto.start_date;
    }
    if (dto.currently_working !== undefined) {
      experienceDetail.currently_working = dto.currently_working;
    }

    const isCurrentlyWorking = experienceDetail.currently_working;
    if (isCurrentlyWorking) {
      experienceDetail.end_date = null;
    } else if (dto.end_date !== undefined) {
      experienceDetail.end_date = dto.end_date;
    }

    if (!experienceDetail.currently_working && !experienceDetail.end_date) {
      throw new BadRequestException(
        'Experience end_date is required when currently_working is false',
      );
    }

    if (experienceDetail.end_date) {
      this.assertDateOrder(
        experienceDetail.start_date,
        experienceDetail.end_date,
        'Experience end_date cannot be before start_date',
      );
    }

    const saved = await repository.save(experienceDetail);
    return this.mapExperienceDetail(saved);
  }

  async removeExperienceDetail(
    companyId: number,
    employeeId: number,
    experienceDetailId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const repository = this.getEmployeeExperienceRepository();
    const experienceDetail = await repository.findOne({
      where: { id: experienceDetailId, employee_id: employee.id },
    });

    if (!experienceDetail) {
      throw new NotFoundException('Employee experience detail not found');
    }

    if (this.isArchivedExperienceDetail(experienceDetail)) {
      return {
        message:
          'Employee experience detail retained in historical records. Hard delete is disabled.',
      };
    }

    experienceDetail.job_title = this.buildArchivedFieldValue(
      ARCHIVED_EXPERIENCE_PREFIX,
      experienceDetail.job_title,
      150,
    );
    experienceDetail.currently_working = false;
    experienceDetail.end_date =
      experienceDetail.end_date ?? formatDateOnly(new Date());

    await repository.save(experienceDetail);
    return { message: 'Employee experience detail archived successfully' };
  }

  async remove(
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ): Promise<{ message: string }> {
    const employee = await this.findEmployeeByIdOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    if (HISTORICAL_EMPLOYMENT_STATUSES.has(employee.employment_status)) {
      return {
        message:
          'Employee retained in historical records. Hard delete is disabled.',
      };
    }

    await this.changeStatus(
      companyId,
      employeeId,
      {
        employment_status: EmploymentStatusEnum.INACTIVE,
        effective_date: formatDateOnly(new Date()),
      },
      actor,
      context,
    );

    return { message: 'Employee archived successfully' };
  }

  async unlinkCompanyUser(
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
    deactivateAccount = false,
  ): Promise<{
    message: string;
    unlinked_company_user_id: number | null;
    account_deactivated: boolean;
  }> {
    return this.dataSource.transaction(async (manager) => {
      await lockCompanyAccess(manager, companyId);
      const repository = manager.getRepository(Employee);
      const lockedEmployee = await repository.findOne({
        where: { id: employeeId, company_id: companyId },
        select: { id: true },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedEmployee) throw new NotFoundException('Employee not found');
      const employee = await this.findEmployeeByIdOrFail(
        companyId,
        employeeId,
        manager,
      );
      await this.hrAccessService.assertCanAccessEmployee(actor, employee);
      const membership = employee.company_user;
      const companyUserId = employee.company_user_id;
      if (!membership || companyUserId === null) {
        return {
          message: 'Employee does not have a linked user account',
          unlinked_company_user_id: null,
          account_deactivated: false,
        };
      }

      if (deactivateAccount) {
        await this.companiesService.removeUserFromCompany(
          companyId,
          membership.user_id,
          actor,
          context,
          manager,
        );
      }
      employee.company_user_id = null;
      employee.company_user = null;
      await repository.save(employee);
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.EMPLOYEE_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          targetUserId: membership.user_id,
          targetCompanyUserId: companyUserId,
          resourceType: 'employee',
          resourceId: employee.id,
          reason: deactivateAccount
            ? 'Employee login deactivated and unlinked'
            : 'Employee login unlinked',
          oldValues: { company_user_id: companyUserId },
          newValues: { company_user_id: null },
          context,
          metadata: {
            action: deactivateAccount
              ? 'employee_account_unlinked_and_deactivated'
              : 'employee_account_unlinked',
          },
        },
        manager,
      );

      return {
        message: deactivateAccount
          ? 'Linked account access removed successfully'
          : 'User account unlinked from employee successfully',
        unlinked_company_user_id: companyUserId,
        account_deactivated:
          deactivateAccount || membership.status !== 'active',
      };
    });
  }
}
