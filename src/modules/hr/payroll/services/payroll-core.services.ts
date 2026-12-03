import { ContractPayrollWarningsService } from '../../contracts/contract-payroll-warnings.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import {
  constants as cryptoConstants,
  createHash,
  createHmac,
  createPublicKey,
  publicEncrypt,
  randomBytes,
  createCipheriv,
} from 'crypto';
import PDFDocument from 'pdfkit';
import {
  contributionBasis,
  correctionTaxDelta,
  type ContributionBasis,
  type CorrectionTaxContext,
} from './payroll-correction-tax';
import { statutoryLiabilities } from './payroll-statutory-liabilities';
import { recurringComponentPolicy } from './payroll-component-policy';
import {
  payrollLineTotals,
  snapshotComponentInclusion,
} from './payroll-line-totals';
import { PayrollSetupService } from './payroll-setup.service';
import { Inject, Optional, forwardRef } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  Between,
  EntityManager,
  In,
  Not,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { getRequestAuditContext } from '../../../../common/request-context/request-context';
import { AttendanceHoliday } from '../../attendance/holidays/entities/holiday.entity';
import { AttendanceDailySummary } from '../../attendance/processing/entities/attendance-daily-summary.entity';
import {
  reconcileOvertimeMinutes,
  requiresOvertimeApproval,
} from '../../attendance/processing/overtime-reconciliation.util';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
  SalaryComponentOverride,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeBankAccount } from '../../employees/entities/employee-bank-account.entity';
import { EmployeeIdentification } from '../../employees/entities/employee-identification.entity';
import { IdentificationTypeEnum } from '../../employees/enums/identification-type.enum';
import { Employee } from '../../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { LeaveRequest } from '../../leave/entities/leave-request.entity';
import { dayBefore, splitLeaveByPayBands } from './payroll-leave-bands.util';
import {
  leaveDaysInWindow,
  hasIncludedDates,
  dateRange,
} from '../../leave/utils/leave-period-allocation.util';
import { LeaveStatusEnum } from '../../leave/enums/leave-status.enum';
import { OffboardingRequest } from '../../offboarding/entities/offboarding-request.entity';
import { OffboardingSettlementItem } from '../../offboarding/entities/offboarding-settlement-item.entity';
import { OffboardingRequestStatusEnum } from '../../offboarding/enums/offboarding-request-status.enum';
import { OffboardingSettlementItemTypeEnum } from '../../offboarding/enums/offboarding-settlement-item-type.enum';
import { OffboardingSettlementStatusEnum } from '../../offboarding/enums/offboarding-settlement-status.enum';
import { OffboardingSettlementSourceEnum } from '../../offboarding/enums/offboarding-settlement-source.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import { Branch } from '../../branches/entities/branch.entity';
import { Department } from '../../departments/entities/department.entity';
import { CostCenter } from '../../cost-centers/entities/cost-center.entity';
import { HrDocumentsService } from '../../documents/hr-documents.service';
import { DocumentEntityTypeEnum } from '../../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../../documents/enums/document-module.enum';
import {
  EmployeeFinanceAccount,
  EmployeeFinanceLedgerEntry,
  EmployeeFinancePayrollInstruction,
} from '../../employee-finance/entities/employee-finance-account.entities';
import {
  EmployeeFinanceAccountStatusEnum,
  EmployeeFinancePayrollInstructionStatusEnum,
} from '../../employee-finance/employee-finance.enums';
import { EmployeeFinancePayrollInstructionService } from '../../employee-finance/services/employee-finance-core.services';
import { NotificationQueueService } from '../../../notifications/notification-queue.service';
import { NotificationsService } from '../../../notifications/notifications.service';
import { DefaultAvatarsService } from '../../default-avatars/default-avatars.service';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationPriorityEnum } from '../../../notifications/enums/notification-priority.enum';
import { NotificationTypeEnum } from '../../../notifications/enums/notification-type.enum';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { CompanyUserPermission } from '../../../companies/entities/company-user-permission.entity';
import { Permission } from '../../../permissions/entities/permission.entity';
import { SmsNotificationManagementService } from '../../../sms/sms-notification-management.service';
import { activeRoleAssignmentSql } from '../../../../common/utils/access-grants.util';
import {
  ApprovePayrollRunDto,
  RejectPayrollRunDto,
  PayrollReasonDto,
  ConfirmPayrollPaymentDto,
  ReversePayrollRunDto,
  CreatePayrollCalendarDto,
  UpdatePayrollCalendarDto,
  UpdatePayrollPeriodDatesDto,
  UpdatePayrollSecurityPolicyDto,
  ProcessPayrollRunDto,
  CreatePayrollAccountingMappingDto,
  CreatePayrollAdjustmentDto,
  CreatePayrollBonusSchemeDto,
  CreatePayrollComponentDto,
  CreatePayrollGroupDto,
  CreatePayrollGroupAssignmentDto,
  ImportPayrollBankStatementDto,
  ImportPayrollBankStatementRowDto,
  ImportPayrollSourceFileDto,
  ImportPayrollSourceRowDto,
  CreatePayrollInputDto,
  CreatePayrollLeaveRuleDto,
  CreatePayrollOvertimePolicyDto,
  CreatePayrollRunDto,
  CreatePayrollSourceRecordBatchDto,
  CreatePayrollSourceRecordDto,
  DecidePayrollOvertimeDto,
  AssignEmployeeSalaryDto,
  CreateSalaryStructureDto,
  CreateSalaryStructureVersionDto,
  SalaryComponentOverrideDto,
  SalaryStructureComponentDto,
  SalaryStructureQueryDto,
  UpdateSalaryStructureDto,
  CreateStatutoryRuleDto,
  CreateStatutorySchemeDto,
  GeneratePayrollPeriodDto,
  PayrollOvertimeApprovalQueryDto,
  PayrollReportQueryDto,
  RecordStatutoryRemittanceDto,
  ReviewPayrollVarianceDto,
  PayrollQueryDto,
  PostPayrollJournalDto,
  ReconcilePayrollPaymentDto,
  DecidePayrollFinalSettlementDto,
  DecideFinalSettlementEvidenceDto,
  RecordFinalSettlementPaymentDto,
  PayrollFinalSettlementDecision,
  UpsertEmployeePayrollProfileDto,
} from '../dto/payroll.dto';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import { PayrollOvertimeRequest } from '../entities/payroll-overtime-request.entity';
import {
  PayrollAccountingMapping,
  PayrollBonusScheme,
  PayrollCalendar,
  PayrollComponent,
  PayrollGroup,
  PayrollGroupAssignment,
  PayrollLeaveRule,
  PayrollOvertimePolicy,
  PayrollPeriod,
  PayrollSecurityPolicy,
  SalaryStructure,
  SalaryStructureComponent,
  StatutoryRuleVersion,
  StatutoryScheme,
  StatutoryTaxBand,
} from '../entities/payroll-configuration.entities';
import {
  EmployeePayrollLineItem,
  EmployeePayrollResult,
  PayrollAuditLog,
  PayrollBankBatch,
  PayrollDeductionShortfall,
  PayrollFinalSettlement,
  PayrollGenerationChallenge,
  PayrollInput,
  PayrollIntegrationSyncJob,
  PayrollIntegrationSyncLog,
  PayrollJournalBatch,
  PayrollPaymentImport,
  PayrollPaymentImportLine,
  PayrollPaymentReconciliation,
  PayrollRun,
  PayrollRunApproval,
  PayrollSourceRecord,
  PayrollVarianceResult,
  Payslip,
} from '../entities/payroll-run.entities';
import {
  EmployeePayrollResultStatusEnum,
  PayrollApprovalDecisionEnum,
  PayrollApprovalStageEnum,
  PayrollCalculationMethodEnum,
  PayrollComponentTypeEnum,
  PayrollPaymentDayAdjustment,
  UnpaidLeaveTreatment,
  PayrollComponentFrequencyEnum,
  PayrollInputStatusEnum,
  PayrollOutputStatusEnum,
  PayrollPeriodStatusEnum,
  PayrollRunStatusEnum,
  PayrollRunTypeEnum,
  SalaryStructureStatusEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import { TwoFaService } from '../../../auth/2fa/2fa.service';
import { PayrollMoney } from './payroll-money.util';
import {
  valueUnpaidLeave,
  type UnpaidLeaveSpan,
  buildSalarySegments,
} from './payroll-salary-segments.util';
import {
  PayrollRecoveryService,
  RECOVERY_COMPONENT_CODE,
  RECOVERY_SOURCE_TYPE,
} from './payroll-recovery.service';
import { PayrollObligationService } from './payroll-obligation.service';
import { PayrollAttendanceDeductionPolicyService } from './payroll-attendance-deduction-policy.service';
import { calculateAttendanceDeductions } from './payroll-attendance-deductions.util';
import {
  assertStageAuthority,
  nextStatusAfterStage,
  PayrollApprovalWorkflowService,
  pendingStatusForStage,
  runApprovalWorkflow,
} from './payroll-approval-workflow.service';
import {
  BASE_SALARY_COMPONENT_CODE,
  buildSalaryStructureLines,
  normalizeSalaryOverrideInputs,
  taxableAmountFor,
} from './salary-structure-lines.util';

/**
 * Run types that pay only explicitly approved items (inputs, bonus schemes)
 * and never recalculate the monthly salary. Payment obligations stop any of
 * them from paying an amount another run already pays.
 */
const SUPPLEMENTAL_RUN_TYPES: PayrollRunTypeEnum[] = [
  PayrollRunTypeEnum.SUPPLEMENTARY,
  PayrollRunTypeEnum.BONUS,
  PayrollRunTypeEnum.OFF_CYCLE,
];

type CalculatedPayrollEmployee = {
  employee: Employee;
  profile: EmployeePayrollProfile;
  compensation: EmployeeCompensationVersion;
  bank: EmployeeBankAccount | null;
  lineItems: Array<Partial<EmployeePayrollLineItem>>;
  result: Partial<EmployeePayrollResult>;
  deductionShortfalls: Array<{
    componentCode: string;
    requestedAmount: string;
    appliedAmount: string;
    deferredAmount: string;
    sourceReference: string | null;
  }>;
};

function clean(value: string | undefined | null) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function recordFromUnknown(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringFromUnknown(value: unknown): string | null {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : null;
}

function errorFromUnknown(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function stringOrNumberFromUnknown(value: unknown, fallback = ''): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : fallback;
}

function hashSnapshot(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function dateString(date: Date) {
  return date.toISOString().slice(0, 10);
}

function parseDelimitedRecords(text: string, delimiter?: string) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? '';
  const separator =
    delimiter === '\\t'
      ? '\t'
      : delimiter && delimiter.length === 1
        ? delimiter
        : firstLine.includes('\t')
          ? '\t'
          : ',';
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return [];
  const headers = splitDelimitedLine(lines[0], separator).map((header) =>
    header
      .trim()
      .replace(/^\uFEFF/, '')
      .toLowerCase(),
  );
  return lines.slice(1).map((line) => {
    const values = splitDelimitedLine(line, separator);
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = values[index]?.trim() ?? '';
    });
    return row;
  });
}

function splitDelimitedLine(line: string, separator: string) {
  const values: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];
    if (char === '"' && quoted && next === '"') {
      current += '"';
      index += 1;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === separator && !quoted) {
      values.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  values.push(current);
  return values;
}

function rowText(row: Record<string, unknown>, keys: string[], fallback = '') {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
  }
  return fallback;
}

function daysInclusive(from: string, to: string) {
  const start = new Date(`${from}T00:00:00.000Z`).getTime();
  const end = new Date(`${to}T00:00:00.000Z`).getTime();
  return Math.max(0, Math.floor((end - start) / 86400000) + 1);
}

function previousDay(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - 1);
  return dateString(value);
}

function normalizeStructureCode(code: string) {
  const normalized = code.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_.-]*$/.test(normalized)) {
    throw new BadRequestException(
      'Salary structure code may only contain letters, numbers, ".", "_" and "-".',
    );
  }
  return normalized;
}

/** Statuses of a compensation version that payroll still pays from. */
const PAYABLE_COMPENSATION_STATUSES = [
  EmployeeCompensationVersionStatusEnum.ACTIVE,
  EmployeeCompensationVersionStatusEnum.SCHEDULED,
];

export type ResolvedSalaryStructure = {
  structure: SalaryStructure;
  lines: SalaryStructureComponent[];
  componentsById: Map<number, PayrollComponent>;
};

/**
 * Finds the salary structure version that applies on a date. Structures are
 * linked to employees by code, so a new version takes effect for everyone on
 * that code without touching their compensation records.
 */
@Injectable()
export class SalaryStructureResolver {
  constructor(
    @InjectRepository(SalaryStructure)
    private readonly structureRepository: Repository<SalaryStructure>,
    @InjectRepository(SalaryStructureComponent)
    private readonly lineRepository: Repository<SalaryStructureComponent>,
    @InjectRepository(PayrollComponent)
    private readonly componentRepository: Repository<PayrollComponent>,
  ) {}

  async resolve(
    companyId: number,
    code: string,
    onDate: string,
    manager?: EntityManager,
  ): Promise<ResolvedSalaryStructure | null> {
    const structureRepository = manager
      ? manager.getRepository(SalaryStructure)
      : this.structureRepository;
    const structure = await structureRepository
      .createQueryBuilder('structure')
      .where('structure.companyId = :companyId', { companyId })
      .andWhere('structure.code = :code', { code: code.trim().toUpperCase() })
      .andWhere('structure.status IN (:...statuses)', {
        statuses: [
          SalaryStructureStatusEnum.ACTIVE,
          SalaryStructureStatusEnum.RETIRED,
        ],
      })
      .andWhere('structure.effectiveFrom <= :onDate', { onDate })
      .andWhere(
        '(structure.effectiveTo IS NULL OR structure.effectiveTo >= :onDate)',
        { onDate },
      )
      .orderBy('structure.effectiveFrom', 'DESC')
      .addOrderBy('structure.versionNumber', 'DESC')
      .getOne();
    if (!structure) return null;
    return this.load(structure, manager);
  }

  async load(
    structure: SalaryStructure,
    manager?: EntityManager,
  ): Promise<ResolvedSalaryStructure> {
    const lineRepository = manager
      ? manager.getRepository(SalaryStructureComponent)
      : this.lineRepository;
    const componentRepository = manager
      ? manager.getRepository(PayrollComponent)
      : this.componentRepository;
    const lines = await lineRepository.find({
      where: {
        salaryStructureId: structure.id,
        companyId: structure.companyId,
      },
      order: { calculationOrder: 'ASC', id: 'ASC' },
    });
    const components = lines.length
      ? await componentRepository.find({
          where: {
            companyId: structure.companyId,
            id: In(lines.map((line) => line.componentId)),
          },
        })
      : [];
    return {
      structure,
      lines,
      componentsById: new Map(components.map((item) => [item.id, item])),
    };
  }
}

@Injectable()
export class PayrollAuditService {
  constructor(
    @InjectRepository(PayrollAuditLog)
    private readonly repository: Repository<PayrollAuditLog>,
    private readonly hrAccessService: HrAccessService,
  ) {}

  async log(
    args: {
      actor?: AuthenticatedUser;
      companyId?: number;
      action: string;
      entityType: string;
      entityId: string | number;
      summary?: Record<string, unknown> | null;
      beforeValues?: Record<string, unknown> | null;
      afterValues?: Record<string, unknown> | null;
    },
    manager?: EntityManager,
  ) {
    const companyId =
      args.companyId ?? this.hrAccessService.ensureActorCompanyId(args.actor!);
    const repository =
      manager?.getRepository(PayrollAuditLog) ?? this.repository;
    return repository.save(
      repository.create({
        companyId,
        actorCompanyUserId: args.actor?.companyMembershipId ?? null,
        action: args.action,
        entityType: args.entityType,
        entityId: String(args.entityId),
        summary: args.summary ?? null,
        beforeValues: args.beforeValues ?? null,
        afterValues: args.afterValues ?? args.summary ?? null,
        ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
      }),
    );
  }

  async list(actor: AuthenticatedUser, limit = 100) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.repository.find({
      where: { companyId },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: Math.min(Math.max(limit, 1), 200),
    });
  }
}

@Injectable()
export class EmployeePayrollProfileService {
  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(EmployeePayrollProfile)
    private readonly repository: Repository<EmployeePayrollProfile>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeeBankAccount)
    private readonly bankRepository: Repository<EmployeeBankAccount>,
  ) {}

  async employeeOptions(actor: AuthenticatedUser, search: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds?.length === 0) return [];
    const query = this.employeeRepository
      .createQueryBuilder('employee')
      .select([
        'employee.id',
        'employee.employee_no',
        'employee.first_name',
        'employee.last_name',
      ])
      .where('employee.company_id = :companyId', { companyId })
      .andWhere(
        `strpos(lower(concat_ws(' ', employee.first_name, employee.last_name, employee.employee_no)), lower(:search)) > 0`,
        {
          search: search.trim().slice(0, 120),
        },
      );
    if (employeeIds)
      query.andWhere('employee.id IN (:...employeeIds)', { employeeIds });
    const rows = await query
      .orderBy('employee.first_name', 'ASC')
      .addOrderBy('employee.id', 'ASC')
      .take(50)
      .getMany();
    return rows.map(({ id, employee_no, first_name, last_name }) => ({
      id,
      employee_no,
      first_name,
      last_name,
    }));
  }

  async bankAccountOptions(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds !== null && !employeeIds.includes(employeeId))
      throw new NotFoundException('Employee not found.');
    const rows = await this.bankRepository.find({
      where: { employee_id: employeeId, employee: { company_id: companyId } },
      select: ['id', 'bank_name', 'account_name', 'account_number'],
      order: { id: 'ASC' },
    });
    return rows.map((row) => ({
      id: row.id,
      bank_name: row.bank_name,
      account_name: row.account_name,
      account_number: row.toJSON().account_number,
    }));
  }

  async upsert(actor: AuthenticatedUser, dto: UpsertEmployeePayrollProfileDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.employeeRepository.findOne({
      where: { id: dto.employee_id, company_id: companyId },
    });
    if (!employee) throw new NotFoundException('Employee not found.');

    const existing = await this.repository.findOne({
      where: { companyId, employeeId: dto.employee_id },
    });
    if (
      dto.expected_version !== undefined &&
      dto.expected_version !== (existing?.version ?? 0)
    )
      throw new ConflictException(
        'The payroll profile changed. Reload before saving.',
      );
    if (dto.preserve_existing_identifiers && existing)
      dto = {
        ...dto,
        taxpayer_identification_number:
          dto.taxpayer_identification_number ??
          existing.taxpayerIdentificationNumber ??
          undefined,
        social_security_number:
          dto.social_security_number ??
          existing.socialSecurityNumber ??
          undefined,
        health_insurance_number:
          dto.health_insurance_number ??
          existing.healthInsuranceNumber ??
          undefined,
      };

    const tin = clean(dto.taxpayer_identification_number);
    if (tin) {
      const normalizedTin = tin.replace(/[^0-9]/g, '');
      if (normalizedTin.length !== 9 || !/^[0-9\s-]+$/.test(tin)) {
        throw new BadRequestException('TIN must contain 9 digits');
      }
      const duplicateProfile = await this.repository
        .createQueryBuilder('profile')
        .where('profile.companyId = :companyId', { companyId })
        .andWhere('profile.employeeId <> :employeeId', {
          employeeId: employee.id,
        })
        .andWhere(
          "regexp_replace(profile.taxpayerIdentificationNumber, '[^0-9]', '', 'g') = :tin",
          { tin: normalizedTin },
        )
        .getOne();
      if (duplicateProfile)
        throw new ConflictException(
          'TIN belongs to another employee in this company',
        );
      const duplicateId = await this.repository.manager
        .getRepository(EmployeeIdentification)
        .createQueryBuilder('identification')
        .innerJoin(
          Employee,
          'employee',
          'employee.id = identification.employee_id',
        )
        .where('employee.company_id = :companyId', { companyId })
        .andWhere('identification.employee_id <> :employeeId', {
          employeeId: employee.id,
        })
        .andWhere('identification.identification_type = :type', {
          type: IdentificationTypeEnum.TAX_ID,
        })
        .andWhere(
          "identification.identification_number NOT LIKE '[ARCHIVED_IDENTIFICATION]%' ",
        )
        .andWhere(
          "regexp_replace(identification.identification_number, '[^0-9]', '', 'g') = :tin",
          { tin: normalizedTin },
        )
        .getOne();
      if (duplicateId)
        throw new ConflictException(
          'TIN belongs to another employee in this company',
        );
    }

    if (dto.primary_bank_account_id) {
      const bank = await this.bankRepository.findOne({
        where: {
          id: dto.primary_bank_account_id,
          employee_id: dto.employee_id,
        },
      });
      if (!bank)
        throw new BadRequestException('Primary bank account not found.');
    }

    const beforeValues = existing ? this.mask({ ...existing }) : null;
    const profile =
      existing ??
      this.repository.create({
        companyId,
        employeeId: dto.employee_id,
        createdByCompanyUserId: actor.companyMembershipId ?? null,
      });

    profile.payrollNumber = dto.payroll_number.trim();
    profile.taxpayerIdentificationNumber = clean(
      dto.taxpayer_identification_number,
    );
    profile.socialSecuritySchemeCode = clean(dto.social_security_scheme_code);
    profile.socialSecurityNumber = clean(dto.social_security_number);
    profile.healthInsuranceSchemeCode = clean(dto.health_insurance_scheme_code);
    profile.healthInsuranceNumber = clean(dto.health_insurance_number);
    profile.taxResidencyCode = dto.tax_residency_code?.trim() ?? 'RESIDENT';
    profile.employmentTaxCategory =
      dto.employment_tax_category?.trim() ?? 'PRIMARY_EMPLOYMENT';
    profile.paymentMethod = dto.payment_method?.trim() ?? 'BANK_TRANSFER';
    profile.primaryBankAccountId = dto.primary_bank_account_id ?? null;
    profile.currency = (dto.currency ?? 'TZS').trim().toUpperCase();
    profile.payFrequency = dto.pay_frequency?.trim() ?? 'MONTHLY';
    profile.payrollEnabled = dto.payroll_enabled ?? true;
    profile.payrollHold = dto.payroll_hold ?? false;
    profile.payrollHoldReason = clean(dto.payroll_hold_reason);
    profile.effectiveFrom = dto.effective_from;
    profile.effectiveTo = dto.effective_to ?? null;
    profile.updatedByCompanyUserId = actor.companyMembershipId ?? null;

    const saved =
      dto.expected_version === undefined
        ? await this.repository.save(profile)
        : await this.repository.manager.transaction(async (manager) => {
            await manager.getRepository(Employee).findOneOrFail({
              where: { id: employee.id, company_id: companyId },
              lock: { mode: 'pessimistic_write' },
            });
            const repository = manager.getRepository(EmployeePayrollProfile);
            const current = await repository.findOne({
              where: { companyId, employeeId: employee.id },
              lock: { mode: 'pessimistic_write' },
            });
            if ((current?.version ?? 0) !== dto.expected_version)
              throw new ConflictException(
                'The payroll profile changed. Reload before saving.',
              );
            return repository.save(profile);
          });
    await this.auditService.log({
      actor,
      action: existing ? 'payroll.profile.updated' : 'payroll.profile.created',
      entityType: 'EMPLOYEE_PAYROLL_PROFILE',
      entityId: saved.id,
      summary: { employee_id: saved.employeeId },
      beforeValues,
      afterValues: this.mask(saved),
    });
    return this.mask(saved);
  }

  async list(actor: AuthenticatedUser, query: PayrollQueryDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const qb = this.repository
      .createQueryBuilder('profile')
      .where('profile.companyId = :companyId', { companyId })
      .orderBy('profile.id', 'DESC');
    if (query.employee_id) {
      qb.andWhere('profile.employeeId = :employeeId', {
        employeeId: query.employee_id,
      });
    }
    return (await qb.getMany()).map((item) => this.mask(item));
  }

  private mask(profile: EmployeePayrollProfile) {
    const maskValue = (value: string | null) =>
      value
        ? `${'*'.repeat(Math.max(value.length - 4, 0))}${value.slice(-4)}`
        : null;
    return {
      ...profile,
      taxpayerIdentificationNumber: maskValue(
        profile.taxpayerIdentificationNumber,
      ),
      socialSecurityNumber: maskValue(profile.socialSecurityNumber),
      healthInsuranceNumber: maskValue(profile.healthInsuranceNumber),
    };
  }
}

@Injectable()
export class PayrollConfigurationService {
  constructor(
    private readonly configService: ConfigService,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollComponent)
    private readonly componentRepository: Repository<PayrollComponent>,
    @InjectRepository(SalaryStructure)
    private readonly structureRepository: Repository<SalaryStructure>,
    @InjectRepository(SalaryStructureComponent)
    private readonly structureComponentRepository: Repository<SalaryStructureComponent>,
    @InjectRepository(PayrollCalendar)
    private readonly calendarRepository: Repository<PayrollCalendar>,
    @InjectRepository(PayrollPeriod)
    private readonly periodRepository: Repository<PayrollPeriod>,
    @InjectRepository(StatutoryScheme)
    private readonly schemeRepository: Repository<StatutoryScheme>,
    @InjectRepository(StatutoryRuleVersion)
    private readonly ruleRepository: Repository<StatutoryRuleVersion>,
    @InjectRepository(StatutoryTaxBand)
    private readonly taxBandRepository: Repository<StatutoryTaxBand>,
    @InjectRepository(PayrollAccountingMapping)
    private readonly accountingMappingRepository: Repository<PayrollAccountingMapping>,
    @InjectRepository(PayrollGroup)
    private readonly groupRepository: Repository<PayrollGroup>,
    @InjectRepository(PayrollGroupAssignment)
    private readonly groupAssignmentRepository: Repository<PayrollGroupAssignment>,
    @InjectRepository(PayrollOvertimePolicy)
    private readonly overtimePolicyRepository: Repository<PayrollOvertimePolicy>,
    @InjectRepository(PayrollBonusScheme)
    private readonly bonusSchemeRepository: Repository<PayrollBonusScheme>,
    @InjectRepository(PayrollLeaveRule)
    private readonly leaveRuleRepository: Repository<PayrollLeaveRule>,
    @InjectRepository(EmployeeCompensationVersion)
    private readonly compensationRepository: Repository<EmployeeCompensationVersion>,
  ) {}

  async createComponent(
    actor: AuthenticatedUser,
    dto: CreatePayrollComponentDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const policy = recurringComponentPolicy(dto.calculation_configuration);
    if (policy.base_component === dto.code.trim().toUpperCase())
      throw new BadRequestException(
        'A salary component cannot depend on itself.',
      );
    const component = await this.componentRepository.save(
      this.componentRepository.create({
        companyId,
        code: dto.code.trim().toUpperCase(),
        name: dto.name.trim(),
        componentType: dto.component_type,
        frequency: dto.frequency,
        calculationMethod: dto.calculation_method,
        taxTreatment: dto.tax_treatment,
        taxablePercentage: dto.taxable_percentage ?? '100',
        pensionable: dto.pensionable ?? false,
        healthInsuranceApplicable: dto.health_insurance_applicable ?? false,
        includedInGross: dto.included_in_gross ?? true,
        includedInNet: dto.included_in_net ?? true,
        includedInEmployerCost: dto.included_in_employer_cost ?? true,
        subjectToProration: dto.subject_to_proration ?? true,
        allowManualInput: dto.allow_manual_input ?? false,
        calculationOrder: dto.calculation_order ?? 100,
        calculationConfiguration: dto.calculation_configuration ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.component.created',
      entityType: 'PAYROLL_COMPONENT',
      entityId: component.id,
      summary: { code: component.code },
    });
    return component;
  }

  listComponents(actor: AuthenticatedUser) {
    return this.componentRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { calculationOrder: 'ASC', code: 'ASC' },
    });
  }

  /**
   * Creates a DRAFT structure. Reusing an existing code creates the next
   * version of that structure.
   */
  async createStructure(
    actor: AuthenticatedUser,
    dto: CreateSalaryStructureDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const code = normalizeStructureCode(dto.code);
    this.assertStructureDates(dto.effective_from, dto.effective_to ?? null);
    await this.validateStructureLines(companyId, dto.components);

    const structure = await this.structureRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(SalaryStructure);
        const latest = await repository.findOne({
          where: { companyId, code },
          order: { versionNumber: 'DESC' },
        });
        const saved = await repository.save(
          repository.create({
            companyId,
            code,
            name: dto.name.trim(),
            description: clean(dto.description),
            currency: (dto.currency ?? latest?.currency ?? 'TZS').toUpperCase(),
            effectiveFrom: dto.effective_from,
            effectiveTo: dto.effective_to ?? null,
            versionNumber: (latest?.versionNumber ?? 0) + 1,
            status: SalaryStructureStatusEnum.DRAFT,
            metadata: dto.metadata ?? null,
            createdByCompanyUserId: actor.companyMembershipId ?? null,
          }),
        );
        await this.replaceStructureLines(
          manager,
          companyId,
          saved.id,
          dto.components,
        );
        return saved;
      },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.salary_structure.created',
      entityType: 'SALARY_STRUCTURE',
      entityId: structure.id,
      summary: { code, version_number: structure.versionNumber },
    });
    return this.getStructure(actor, structure.id);
  }

  async updateStructure(
    actor: AuthenticatedUser,
    id: number,
    dto: UpdateSalaryStructureDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.findStructure(companyId, id);
    if (structure.isLocked) {
      throw new ConflictException('Salary structure is locked.');
    }
    if (structure.status === SalaryStructureStatusEnum.RETIRED) {
      throw new ConflictException(
        'Retired salary structures cannot be edited.',
      );
    }
    if (structure.status === SalaryStructureStatusEnum.ACTIVE) {
      const blocked = (
        ['currency', 'effective_from', 'components'] as const
      ).filter((field) => dto[field] !== undefined);
      if (blocked.length) {
        throw new ConflictException(
          `Active salary structures cannot change ${blocked.join(', ')}. Create a new version instead.`,
        );
      }
    }

    const effectiveFrom = dto.effective_from ?? structure.effectiveFrom;
    const effectiveTo =
      dto.effective_to !== undefined ? dto.effective_to : structure.effectiveTo;
    this.assertStructureDates(effectiveFrom, effectiveTo);
    if (dto.components) {
      await this.validateStructureLines(companyId, dto.components);
    }

    await this.structureRepository.manager.transaction(async (manager) => {
      if (dto.name !== undefined) structure.name = dto.name.trim();
      if (dto.description !== undefined) {
        structure.description = clean(dto.description);
      }
      if (dto.currency !== undefined) {
        structure.currency = dto.currency.toUpperCase();
      }
      if (dto.metadata !== undefined) structure.metadata = dto.metadata;
      structure.effectiveFrom = effectiveFrom;
      structure.effectiveTo = effectiveTo;
      await manager.getRepository(SalaryStructure).save(structure);
      if (dto.components) {
        await this.replaceStructureLines(
          manager,
          companyId,
          structure.id,
          dto.components,
        );
      }
    });
    await this.auditService.log({
      actor,
      action: 'payroll.salary_structure.updated',
      entityType: 'SALARY_STRUCTURE',
      entityId: structure.id,
      summary: {
        code: structure.code,
        version_number: structure.versionNumber,
        fields: Object.keys(dto),
      },
    });
    return this.getStructure(actor, structure.id);
  }

  async deleteStructure(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.findStructure(companyId, id);
    if (structure.status !== SalaryStructureStatusEnum.DRAFT) {
      throw new ConflictException(
        'Only draft salary structures can be deleted. Retire active structures instead.',
      );
    }
    await this.structureRepository.delete({ id: structure.id, companyId });
    await this.auditService.log({
      actor,
      action: 'payroll.salary_structure.deleted',
      entityType: 'SALARY_STRUCTURE',
      entityId: structure.id,
      summary: {
        code: structure.code,
        version_number: structure.versionNumber,
      },
    });
    return { id: structure.id, deleted: true };
  }

  /**
   * DRAFT -> ACTIVE. An older active version of the same code that is still
   * open is closed the day before this version starts.
   */
  async activateStructure(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.findStructure(companyId, id);
    if (structure.status !== SalaryStructureStatusEnum.DRAFT) {
      throw new ConflictException(
        'Only draft salary structures can be activated.',
      );
    }
    const lines = await this.structureComponentRepository.find({
      where: { companyId, salaryStructureId: structure.id },
    });
    if (!lines.length) {
      throw new BadRequestException(
        'A salary structure needs at least one component line before activation.',
      );
    }
    const components = await this.componentRepository.find({
      where: { companyId, id: In(lines.map((line) => line.componentId)) },
    });
    const inactive = components.filter((item) => item.status !== 'ACTIVE');
    if (inactive.length) {
      throw new BadRequestException(
        `Inactive payroll components: ${inactive.map((item) => item.code).join(', ')}.`,
      );
    }

    const closed: Array<{ id: number; effective_to: string }> = [];
    await this.structureRepository.manager.transaction(async (manager) => {
      const repository = manager.getRepository(SalaryStructure);
      const siblings = await repository
        .createQueryBuilder('structure')
        .setLock('pessimistic_write')
        .where('structure.companyId = :companyId', { companyId })
        .andWhere('structure.code = :code', { code: structure.code })
        .andWhere('structure.id <> :id', { id: structure.id })
        .andWhere('structure.status = :status', {
          status: SalaryStructureStatusEnum.ACTIVE,
        })
        .getMany();
      for (const sibling of siblings) {
        const overlaps =
          sibling.effectiveFrom <= (structure.effectiveTo ?? '9999-12-31') &&
          (sibling.effectiveTo ?? '9999-12-31') >= structure.effectiveFrom;
        if (!overlaps) continue;
        if (sibling.effectiveFrom >= structure.effectiveFrom) {
          throw new ConflictException(
            `Version ${sibling.versionNumber} of ${structure.code} is already active from ${sibling.effectiveFrom}. Choose a later effective date.`,
          );
        }
        sibling.effectiveTo = previousDay(structure.effectiveFrom);
        await repository.save(sibling);
        closed.push({ id: sibling.id, effective_to: sibling.effectiveTo });
      }
      structure.status = SalaryStructureStatusEnum.ACTIVE;
      await repository.save(structure);
    });
    await this.auditService.log({
      actor,
      action: 'payroll.salary_structure.activated',
      entityType: 'SALARY_STRUCTURE',
      entityId: structure.id,
      summary: {
        code: structure.code,
        version_number: structure.versionNumber,
        closed_versions: closed,
      },
    });
    return this.getStructure(actor, structure.id);
  }

  /**
   * ACTIVE -> RETIRED. Refused while employees still depend on the code and no
   * other active version would take over.
   */
  async retireStructure(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.findStructure(companyId, id);
    if (structure.status !== SalaryStructureStatusEnum.ACTIVE) {
      throw new ConflictException(
        'Only active salary structures can be retired.',
      );
    }
    const otherActive = await this.structureRepository.count({
      where: {
        companyId,
        code: structure.code,
        status: SalaryStructureStatusEnum.ACTIVE,
      },
    });
    const assigned = await this.countAssignedEmployees(
      companyId,
      structure.code,
    );
    if (assigned > 0 && otherActive <= 1) {
      throw new ConflictException(
        `${assigned} employee(s) are still paid on ${structure.code}. Move them to another structure first.`,
      );
    }
    const today = dateString(new Date());
    structure.status = SalaryStructureStatusEnum.RETIRED;
    if (!structure.effectiveTo || structure.effectiveTo > today) {
      structure.effectiveTo =
        structure.effectiveFrom > today ? structure.effectiveFrom : today;
    }
    await this.structureRepository.save(structure);
    await this.auditService.log({
      actor,
      action: 'payroll.salary_structure.retired',
      entityType: 'SALARY_STRUCTURE',
      entityId: structure.id,
      summary: {
        code: structure.code,
        version_number: structure.versionNumber,
      },
    });
    return this.getStructure(actor, structure.id);
  }

  /** Copies a version (and its lines) into a new DRAFT version. */
  async createStructureVersion(
    actor: AuthenticatedUser,
    id: number,
    dto: CreateSalaryStructureVersionDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const source = await this.findStructure(companyId, id);
    const lines = await this.structureComponentRepository.find({
      where: { companyId, salaryStructureId: source.id },
      order: { calculationOrder: 'ASC', id: 'ASC' },
    });
    const created = await this.structureRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(SalaryStructure);
        const latest = await repository.findOne({
          where: { companyId, code: source.code },
          order: { versionNumber: 'DESC' },
        });
        const saved = await repository.save(
          repository.create({
            companyId,
            code: source.code,
            name: dto.name?.trim() || source.name,
            description: source.description,
            currency: source.currency,
            effectiveFrom: dto.effective_from,
            effectiveTo: null,
            versionNumber: (latest?.versionNumber ?? 0) + 1,
            status: SalaryStructureStatusEnum.DRAFT,
            metadata: { ...(source.metadata ?? {}), copied_from_id: source.id },
            createdByCompanyUserId: actor.companyMembershipId ?? null,
          }),
        );
        const lineRepository = manager.getRepository(SalaryStructureComponent);
        await lineRepository.save(
          lines.map((line) =>
            lineRepository.create({
              companyId,
              salaryStructureId: saved.id,
              componentId: line.componentId,
              defaultAmount: line.defaultAmount,
              defaultRate: line.defaultRate,
              calculationOrder: line.calculationOrder,
              configuration: line.configuration,
            }),
          ),
        );
        return saved;
      },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.salary_structure.versioned',
      entityType: 'SALARY_STRUCTURE',
      entityId: created.id,
      summary: {
        code: created.code,
        version_number: created.versionNumber,
        source_id: source.id,
      },
    });
    return this.getStructure(actor, created.id);
  }

  async getStructure(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.findStructure(companyId, id);
    const lines = await this.structureComponentRepository.find({
      where: { salaryStructureId: id, companyId },
      relations: { component: true },
      order: { calculationOrder: 'ASC', id: 'ASC' },
    });
    const versions = await this.structureRepository.find({
      where: { companyId, code: structure.code },
      select: {
        id: true,
        versionNumber: true,
        status: true,
        effectiveFrom: true,
        effectiveTo: true,
      },
      order: { versionNumber: 'DESC' },
    });
    return {
      ...structure,
      components: lines.map(({ component, ...line }) => ({
        ...line,
        component_code: component?.code ?? null,
        component_name: component?.name ?? null,
        component_type: component?.componentType ?? null,
        calculation_method: component?.calculationMethod ?? null,
        subject_to_proration: component?.subjectToProration ?? null,
      })),
      versions,
      assigned_employee_count: await this.countAssignedEmployees(
        companyId,
        structure.code,
      ),
    };
  }

  async listStructures(
    actor: AuthenticatedUser,
    query: SalaryStructureQueryDto = {},
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const qb = this.structureRepository
      .createQueryBuilder('structure')
      .where('structure.companyId = :companyId', { companyId })
      .orderBy('structure.code', 'ASC')
      .addOrderBy('structure.versionNumber', 'DESC');
    if (query.status) {
      qb.andWhere('structure.status = :status', { status: query.status });
    }
    if (query.code) {
      qb.andWhere('structure.code = :code', {
        code: query.code.trim().toUpperCase(),
      });
    }
    if (query.search?.trim()) {
      qb.andWhere(
        '(structure.code ILIKE :search OR structure.name ILIKE :search)',
        { search: `%${query.search.trim()}%` },
      );
    }
    const structures = await qb.getMany();
    if (!structures.length) return [];

    const lineCounts = await this.structureComponentRepository
      .createQueryBuilder('line')
      .select('line.salaryStructureId', 'structure_id')
      .addSelect('COUNT(*)', 'count')
      .where('line.companyId = :companyId', { companyId })
      .andWhere('line.salaryStructureId IN (:...ids)', {
        ids: structures.map((item) => item.id),
      })
      .groupBy('line.salaryStructureId')
      .getRawMany<{ structure_id: number; count: string }>();
    const employeeCounts = await this.compensationRepository
      .createQueryBuilder('compensation')
      .select('compensation.salaryStructureCode', 'code')
      .addSelect('COUNT(DISTINCT compensation.employeeId)', 'count')
      .where('compensation.companyId = :companyId', { companyId })
      .andWhere('compensation.status IN (:...statuses)', {
        statuses: PAYABLE_COMPENSATION_STATUSES,
      })
      .andWhere('compensation.salaryStructureCode IN (:...codes)', {
        codes: [...new Set(structures.map((item) => item.code))],
      })
      .groupBy('compensation.salaryStructureCode')
      .getRawMany<{ code: string; count: string }>();
    const linesById = new Map(
      lineCounts.map((row) => [Number(row.structure_id), Number(row.count)]),
    );
    const employeesByCode = new Map(
      employeeCounts.map((row) => [row.code, Number(row.count)]),
    );
    return structures.map((structure) => ({
      ...structure,
      component_count: linesById.get(structure.id) ?? 0,
      assigned_employee_count: employeesByCode.get(structure.code) ?? 0,
    }));
  }

  /** Employees whose current compensation points at this structure's code. */
  async listStructureEmployees(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const structure = await this.findStructure(companyId, id);
    const compensations = await this.compensationRepository.find({
      where: {
        companyId,
        salaryStructureCode: structure.code,
        status: In(PAYABLE_COMPENSATION_STATUSES),
      },
      relations: { employee: true },
      order: { effectiveFrom: 'DESC' },
    });
    return compensations.map((item) => ({
      compensation_id: item.id,
      employee_id: item.employeeId,
      employee_no: item.employee?.employee_no ?? null,
      employee_name: item.employee
        ? [item.employee.first_name, item.employee.last_name]
            .filter(Boolean)
            .join(' ')
        : null,
      employment_status: item.employee?.employment_status ?? null,
      base_salary: item.baseSalary,
      currency: item.currency,
      effective_from: item.effectiveFrom,
      effective_to: item.effectiveTo,
      status: item.status,
      has_overrides: Boolean(
        item.componentOverrides &&
        Object.keys(item.componentOverrides).length > 0,
      ),
    }));
  }

  private async findStructure(companyId: number, id: number) {
    const structure = await this.structureRepository.findOne({
      where: { id, companyId },
    });
    if (!structure) throw new NotFoundException('Salary structure not found.');
    return structure;
  }

  private countAssignedEmployees(companyId: number, code: string) {
    return this.compensationRepository
      .createQueryBuilder('compensation')
      .where('compensation.companyId = :companyId', { companyId })
      .andWhere('compensation.salaryStructureCode = :code', { code })
      .andWhere('compensation.status IN (:...statuses)', {
        statuses: PAYABLE_COMPENSATION_STATUSES,
      })
      .select('COUNT(DISTINCT compensation.employeeId)', 'count')
      .getRawOne<{ count: string }>()
      .then((row) => Number(row?.count ?? 0));
  }

  private assertStructureDates(from: string, to: string | null) {
    if (to && to < from) {
      throw new BadRequestException(
        'Effective to must be on or after effective from.',
      );
    }
  }

  private async validateStructureLines(
    companyId: number,
    lines: SalaryStructureComponentDto[],
  ) {
    const ids = lines.map((line) => line.component_id);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException(
        'Each payroll component can appear only once in a salary structure.',
      );
    }
    const components = await this.componentRepository.find({
      where: { companyId, id: In(ids) },
    });
    const found = new Map(components.map((item) => [item.id, item]));
    const missing = ids.filter((componentId) => !found.has(componentId));
    if (missing.length) {
      throw new BadRequestException(
        `Unknown payroll component id(s): ${missing.join(', ')}.`,
      );
    }
    const preceding = new Set(['BASIC']);
    for (const line of [...lines].sort(
      (left, right) =>
        (left.calculation_order ?? 100) - (right.calculation_order ?? 100),
    )) {
      const component = found.get(line.component_id)!;
      const dependency = recurringComponentPolicy(
        component.calculationConfiguration,
      ).base_component;
      if (dependency && !preceding.has(dependency))
        throw new BadRequestException(
          component.code +
            ' requires ' +
            dependency +
            ' earlier in the structure.',
        );
      preceding.add(component.code);
      if (
        line.default_amount !== undefined &&
        PayrollMoney.toCents(line.default_amount) < 0n &&
        !component.allowNegativeAmount
      ) {
        throw new BadRequestException(
          `${component.code} does not allow negative amounts.`,
        );
      }
      if (
        line.default_rate !== undefined &&
        (Number(line.default_rate) < 0 || Number(line.default_rate) > 1000)
      ) {
        throw new BadRequestException(
          `${component.code} rate must be a percentage between 0 and 1000.`,
        );
      }
    }
  }

  private async replaceStructureLines(
    manager: EntityManager,
    companyId: number,
    salaryStructureId: number,
    lines: SalaryStructureComponentDto[],
  ) {
    const repository = manager.getRepository(SalaryStructureComponent);
    await repository.delete({ companyId, salaryStructureId });
    await repository.save(
      lines.map((item) =>
        repository.create({
          companyId,
          salaryStructureId,
          componentId: item.component_id,
          defaultAmount: item.default_amount ?? '0',
          defaultRate: item.default_rate ?? null,
          calculationOrder: item.calculation_order ?? 100,
          configuration: item.configuration ?? null,
        }),
      ),
    );
  }

  async createCalendar(
    actor: AuthenticatedUser,
    dto: CreatePayrollCalendarDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const cutoffDay =
      dto.cutoff_day ??
      this.configService.get<number>('PAYROLL_DEFAULT_CUTOFF_DAY', 20);
    const paymentDay =
      dto.payment_day ??
      this.configService.get<number>('PAYROLL_DEFAULT_PAYMENT_DAY', 28);
    this.assertCalendarDay(cutoffDay, 'cutoff_day');
    this.assertCalendarDay(paymentDay, 'payment_day');
    if (cutoffDay > paymentDay) {
      throw new BadRequestException('cutoff_day cannot be after payment_day.');
    }
    const timezone =
      dto.timezone ??
      this.configService.get<string>(
        'PAYROLL_DEFAULT_TIMEZONE',
        'Africa/Dar_es_Salaam',
      );
    this.assertTimezone(timezone);
    const currency =
      dto.currency ??
      this.configService.get<string>('PAYROLL_DEFAULT_CURRENCY', 'TZS');
    this.assertCurrency(currency);

    const calendar = await this.calendarRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(PayrollCalendar);
        if (dto.is_default) {
          await repository.update(
            { companyId, isDefault: true },
            { isDefault: false },
          );
        }
        const saved = await repository.save(
          repository.create({
            companyId,
            code: dto.code.trim().toUpperCase(),
            name: dto.name.trim(),
            cutoffDay,
            paymentDay,
            paymentDayAdjustment:
              dto.payment_day_adjustment ?? PayrollPaymentDayAdjustment.NONE,
            timezone,
            currency: currency.toUpperCase(),
            isDefault: dto.is_default ?? false,
          }),
        );
        await manager.getRepository(PayrollAuditLog).save(
          manager.getRepository(PayrollAuditLog).create({
            companyId,
            actorCompanyUserId: actor.companyMembershipId ?? null,
            action: 'payroll.calendar.created',
            entityType: 'PAYROLL_CALENDAR',
            entityId: String(saved.id),
            summary: null,
            beforeValues: null,
            afterValues: this.calendarAuditValues(saved),
            ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
          }),
        );
        return saved;
      },
    );
    return calendar;
  }

  async updateCalendar(
    actor: AuthenticatedUser,
    id: number,
    dto: UpdatePayrollCalendarDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (
      dto.name === undefined &&
      dto.cutoff_day === undefined &&
      dto.payment_day === undefined &&
      dto.payment_day_adjustment === undefined &&
      dto.timezone === undefined &&
      dto.currency === undefined &&
      dto.is_default === undefined
    ) {
      throw new BadRequestException('At least one calendar field is required.');
    }
    if (dto.timezone !== undefined) this.assertTimezone(dto.timezone);
    if (dto.currency !== undefined) this.assertCurrency(dto.currency);
    if (dto.cutoff_day !== undefined)
      this.assertCalendarDay(dto.cutoff_day, 'cutoff_day');
    if (dto.payment_day !== undefined)
      this.assertCalendarDay(dto.payment_day, 'payment_day');

    const calendar = await this.calendarRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(PayrollCalendar);
        const current = await repository
          .createQueryBuilder('calendar')
          .setLock('pessimistic_write')
          .where('calendar.id = :id AND calendar.companyId = :companyId', {
            id,
            companyId,
          })
          .getOne();
        if (!current)
          throw new NotFoundException('Payroll calendar not found.');
        const before = this.calendarAuditValues(current);
        const nextCutoff = dto.cutoff_day ?? current.cutoffDay;
        const nextPayment = dto.payment_day ?? current.paymentDay;
        if (nextCutoff > nextPayment) {
          throw new BadRequestException(
            'cutoff_day cannot be after payment_day.',
          );
        }

        if (dto.name !== undefined) current.name = dto.name.trim();
        if (dto.cutoff_day !== undefined) current.cutoffDay = dto.cutoff_day;
        if (dto.payment_day !== undefined) current.paymentDay = dto.payment_day;
        if (dto.payment_day_adjustment !== undefined)
          current.paymentDayAdjustment = dto.payment_day_adjustment;
        if (dto.timezone !== undefined) current.timezone = dto.timezone.trim();
        if (dto.currency !== undefined)
          current.currency = dto.currency.trim().toUpperCase();
        if (dto.is_default === true) {
          await repository.update(
            { companyId, isDefault: true },
            { isDefault: false },
          );
          current.isDefault = true;
        } else if (dto.is_default === false) {
          current.isDefault = false;
        }
        const saved = await repository.save(current);
        await manager.getRepository(PayrollAuditLog).save(
          manager.getRepository(PayrollAuditLog).create({
            companyId,
            actorCompanyUserId: actor.companyMembershipId ?? null,
            action: 'payroll.calendar.updated',
            entityType: 'PAYROLL_CALENDAR',
            entityId: String(saved.id),
            summary: { reason: dto.reason.trim() },
            beforeValues: before,
            afterValues: {
              ...this.calendarAuditValues(saved),
              reason: dto.reason.trim(),
            },
            ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
          }),
        );
        return saved;
      },
    );
    return calendar;
  }

  private assertCalendarDay(value: number, field: string) {
    if (!Number.isInteger(value) || value < 1 || value > 31) {
      throw new BadRequestException(`${field} must be a day from 1 to 31.`);
    }
  }

  private assertTimezone(timezone: string) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(
        new Date(),
      );
    } catch {
      throw new BadRequestException('timezone must be a valid IANA time zone.');
    }
  }

  private assertCurrency(currency: string) {
    if (!/^[A-Za-z]{3}$/.test(currency.trim())) {
      throw new BadRequestException('currency must be a three-letter code.');
    }
  }

  private calendarAuditValues(calendar: PayrollCalendar) {
    return {
      code: calendar.code,
      name: calendar.name,
      frequency: calendar.frequency,
      cutoff_day: calendar.cutoffDay,
      payment_day: calendar.paymentDay,
      payment_day_adjustment: calendar.paymentDayAdjustment,
      timezone: calendar.timezone,
      currency: calendar.currency,
      is_default: calendar.isDefault,
      status: calendar.status,
    };
  }

  listCalendars(actor: AuthenticatedUser) {
    return this.calendarRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { isDefault: 'DESC', code: 'ASC' },
    });
  }

  async generatePeriod(
    actor: AuthenticatedUser,
    dto: GeneratePayrollPeriodDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const calendar = await this.calendarRepository.findOne({
      where: { id: dto.payroll_calendar_id, companyId },
    });
    if (!calendar) throw new NotFoundException('Payroll calendar not found.');

    const start = new Date(Date.UTC(dto.year, dto.month - 1, 1));
    const end = new Date(Date.UTC(dto.year, dto.month, 0));
    const cutoff = new Date(
      Date.UTC(dto.year, dto.month - 1, calendar.cutoffDay),
    );
    const payment = new Date(
      Date.UTC(dto.year, dto.month - 1, calendar.paymentDay),
    );
    const cutoffDate = dateString(cutoff > end ? end : cutoff);
    const paymentDate = new Date(Math.min(payment.getTime(), end.getTime()));
    const adjustment = calendar.paymentDayAdjustment;
    if (adjustment && adjustment !== PayrollPaymentDayAdjustment.NONE) {
      const step =
        adjustment === PayrollPaymentDayAdjustment.NEXT_WORKDAY ? 1 : -1;
      const holidays = await this.calendarRepository.manager
        .getRepository(AttendanceHoliday)
        .find({
          where: {
            companyId,
            branchId: IsNull(),
            countsAsWorkingDay: false,
            isProvisional: false,
          },
          select: ['date', 'isRecurring'],
        });
      const once = new Set(holidays.map((holiday) => holiday.date));
      const recurring = new Set(
        holidays
          .filter((holiday) => holiday.isRecurring)
          .map((holiday) => holiday.date.slice(5)),
      );
      let skipped = 0;
      while (
        [0, 6].includes(paymentDate.getUTCDay()) ||
        once.has(dateString(paymentDate)) ||
        recurring.has(dateString(paymentDate).slice(5))
      ) {
        paymentDate.setUTCDate(paymentDate.getUTCDate() + step);
        if (++skipped > 366 || dateString(paymentDate) < cutoffDate)
          throw new BadRequestException(
            'No permitted payday is available on or after the cutoff. Adjust the calendar cutoff or payday policy.',
          );
      }
    }
    if (dateString(paymentDate) < cutoffDate)
      throw new BadRequestException(
        'Payment date must be on or after the cutoff.',
      );
    const periodCode = `${calendar.code}-${dto.year}${String(dto.month).padStart(2, '0')}`;

    return this.periodRepository.save(
      this.periodRepository.create({
        companyId,
        payrollCalendarId: calendar.id,
        periodCode,
        periodYear: dto.year,
        periodMonth: dto.month,
        startDate: dateString(start),
        endDate: dateString(end),
        cutoffDate,
        paymentDate: dateString(paymentDate),
      }),
    );
  }

  async updatePeriodDates(
    actor: AuthenticatedUser,
    id: number,
    dto: UpdatePayrollPeriodDatesDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (dto.cutoff_date === undefined && dto.payment_date === undefined) {
      throw new BadRequestException(
        'Provide a cutoff_date, payment_date, or both.',
      );
    }

    const result = await this.periodRepository.manager.transaction(
      async (manager) => {
        const periods = manager.getRepository(PayrollPeriod);
        const period = await periods
          .createQueryBuilder('period')
          .setLock('pessimistic_write')
          .where('period.id = :id AND period.companyId = :companyId', {
            id,
            companyId,
          })
          .getOne();
        if (!period) throw new NotFoundException('Payroll period not found.');
        if (
          period.lockedAt ||
          [
            PayrollPeriodStatusEnum.LOCKED,
            PayrollPeriodStatusEnum.PAID,
            PayrollPeriodStatusEnum.CLOSED,
            PayrollPeriodStatusEnum.CANCELLED,
          ].includes(period.status)
        ) {
          throw new ConflictException(
            'Payroll period dates cannot be changed after it is locked, paid, closed, or cancelled.',
          );
        }

        const runs = await manager.getRepository(PayrollRun).find({
          where: { companyId, payrollPeriodId: period.id },
          select: ['id', 'status'],
        });
        const nonEditableRun = runs.find(
          (run) =>
            ![
              PayrollRunStatusEnum.DRAFT,
              PayrollRunStatusEnum.VALIDATION_FAILED,
            ].includes(run.status),
        );
        if (nonEditableRun) {
          throw new ConflictException(
            'Payroll period dates can only be changed before a payroll run is processed or approved.',
          );
        }

        const beforeValues = {
          cutoff_date: period.cutoffDate,
          payment_date: period.paymentDate,
          status: period.status,
        };
        const cutoffDate = dto.cutoff_date ?? period.cutoffDate;
        const paymentDate = dto.payment_date ?? period.paymentDate;
        const periodStart = period.startDate;
        const periodEnd = period.endDate;
        if (cutoffDate < periodStart || cutoffDate > periodEnd) {
          throw new BadRequestException(
            'Payroll cutoff date must fall within the payroll period.',
          );
        }
        if (cutoffDate > paymentDate) {
          throw new BadRequestException(
            'cutoff_date cannot be after payment_date.',
          );
        }
        period.cutoffDate = cutoffDate;
        period.paymentDate = paymentDate;
        const saved = await periods.save(period);
        const auditRepository = manager.getRepository(PayrollAuditLog);
        await auditRepository.save(
          auditRepository.create({
            companyId,
            actorCompanyUserId: actor.companyMembershipId ?? null,
            action: 'payroll.period.dates_updated',
            entityType: 'PAYROLL_PERIOD',
            entityId: String(saved.id),
            summary: { reason: dto.reason.trim() },
            beforeValues,
            afterValues: {
              cutoff_date: saved.cutoffDate,
              payment_date: saved.paymentDate,
              reason: dto.reason.trim(),
            },
            ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
          }),
        );
        return { period: saved, beforeValues };
      },
    );

    return result.period;
  }

  listPeriods(actor: AuthenticatedUser) {
    return this.periodRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { startDate: 'DESC' },
    });
  }

  async getSecurityPolicy(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const repository = this.calendarRepository.manager.getRepository(
      PayrollSecurityPolicy,
    );
    await this.calendarRepository.manager.query(
      `INSERT INTO payroll_security_policies (company_id, allow_verified_login, allow_fresh_authenticator)
       VALUES ($1, FALSE, TRUE) ON CONFLICT (company_id) DO NOTHING`,
      [companyId],
    );
    const policy = await repository.findOne({ where: { companyId } });
    if (!policy)
      throw new NotFoundException('Payroll security policy not found.');
    return {
      allow_verified_login: policy.allowVerifiedLogin,
      allow_fresh_authenticator: policy.allowFreshAuthenticator,
      approvals: {
        hr_required: true,
        finance_required: true,
        management_required: true,
        distinct_approvers: true,
        maker_checker: true,
      },
      updated_at: policy.updatedAt,
    };
  }

  async updateSecurityPolicy(
    actor: AuthenticatedUser,
    dto: UpdatePayrollSecurityPolicyDto,
  ) {
    if (!dto.allow_verified_login && !dto.allow_fresh_authenticator) {
      throw new BadRequestException(
        'Enable at least one payroll generation 2FA method.',
      );
    }
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const manager = this.calendarRepository.manager;
    return manager.transaction(async (transaction) => {
      const repository = transaction.getRepository(PayrollSecurityPolicy);
      await transaction.query(
        `INSERT INTO payroll_security_policies (company_id, allow_verified_login, allow_fresh_authenticator)
         VALUES ($1, FALSE, TRUE) ON CONFLICT (company_id) DO NOTHING`,
        [companyId],
      );
      const policy = await repository
        .createQueryBuilder('policy')
        .setLock('pessimistic_write')
        .where('policy.companyId = :companyId', { companyId })
        .getOne();
      if (!policy)
        throw new NotFoundException('Payroll security policy not found.');
      const beforeValues = {
        allow_verified_login: policy.allowVerifiedLogin,
        allow_fresh_authenticator: policy.allowFreshAuthenticator,
      };
      policy.allowVerifiedLogin = dto.allow_verified_login;
      policy.allowFreshAuthenticator = dto.allow_fresh_authenticator;
      policy.updatedByCompanyUserId = actor.companyMembershipId ?? actor.id;
      const saved = await repository.save(policy);
      const auditRepository = transaction.getRepository(PayrollAuditLog);
      await auditRepository.save(
        auditRepository.create({
          companyId,
          actorCompanyUserId: actor.companyMembershipId ?? null,
          action: 'payroll.security_policy.updated',
          entityType: 'PAYROLL_SECURITY_POLICY',
          entityId: String(saved.id),
          summary: { reason: dto.reason.trim() },
          beforeValues,
          afterValues: {
            allow_verified_login: saved.allowVerifiedLogin,
            allow_fresh_authenticator: saved.allowFreshAuthenticator,
            reason: dto.reason.trim(),
          },
          ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
        }),
      );
      return {
        allow_verified_login: saved.allowVerifiedLogin,
        allow_fresh_authenticator: saved.allowFreshAuthenticator,
        approvals: {
          hr_required: true,
          finance_required: true,
          management_required: true,
          distinct_approvers: true,
          maker_checker: true,
        },
        updated_at: saved.updatedAt,
      };
    });
  }

  async createScheme(actor: AuthenticatedUser, dto: CreateStatutorySchemeDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.schemeRepository.save(
      this.schemeRepository.create({
        companyId,
        code: dto.code.trim().toUpperCase(),
        name: dto.name.trim(),
        schemeType: dto.scheme_type,
        jurisdiction: dto.jurisdiction ?? 'TZ',
      }),
    );
  }

  listSchemes(actor: AuthenticatedUser) {
    return this.schemeRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { schemeType: 'ASC', code: 'ASC' },
    });
  }

  async listRules(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const rules = await this.ruleRepository.find({
      where: { companyId },
      relations: { scheme: true },
      order: { schemeId: 'ASC', versionNumber: 'DESC' },
    });
    if (rules.length === 0) return [];
    const bands = await this.taxBandRepository.find({
      where: { ruleVersionId: In(rules.map((rule) => rule.id)) },
      order: { sortOrder: 'ASC' },
    });
    const bandsByRuleId = new Map<number, StatutoryTaxBand[]>();
    for (const band of bands) {
      const ruleBands = bandsByRuleId.get(band.ruleVersionId) ?? [];
      ruleBands.push(band);
      bandsByRuleId.set(band.ruleVersionId, ruleBands);
    }
    return rules.map((rule) => ({
      ...rule,
      bands: bandsByRuleId.get(rule.id) ?? [],
    }));
  }

  async createRule(actor: AuthenticatedUser, dto: CreateStatutoryRuleDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const scheme = await this.schemeRepository.findOne({
      where: { id: dto.scheme_id, companyId },
    });
    if (!scheme) throw new NotFoundException('Statutory scheme not found.');
    if (dto.effective_to && dto.effective_to < dto.effective_from)
      throw new BadRequestException(
        'The end date must follow the effective date.',
      );
    for (const value of [
      dto.minimum_basis,
      dto.maximum_basis,
      dto.employee_rate,
      dto.employer_rate,
    ]) {
      if (value != null && !/^\d+(?:\.\d+)?$/.test(value))
        throw new BadRequestException(
          'Rates and contribution limits must be nonnegative decimal values.',
        );
    }
    if (
      [dto.employee_rate, dto.employer_rate].some(
        (rate) => Number(rate ?? 0) > 100,
      )
    )
      throw new BadRequestException(
        'Contribution rates cannot exceed 100 percent.',
      );
    if (
      dto.minimum_basis &&
      dto.maximum_basis &&
      PayrollMoney.toCents(dto.minimum_basis) >
        PayrollMoney.toCents(dto.maximum_basis)
    )
      throw new BadRequestException(
        'The minimum contribution basis exceeds the maximum.',
      );
    const rule = await this.ruleRepository.manager.transaction(
      async (manager) => {
        const ruleRepository = manager.getRepository(StatutoryRuleVersion);
        const taxBandRepository = manager.getRepository(StatutoryTaxBand);
        const saved = await ruleRepository.save(
          ruleRepository.create({
            companyId,
            schemeId: scheme.id,
            versionNumber: dto.version_number,
            calculationMethod: dto.calculation_method,
            employeeRate: dto.employee_rate ?? null,
            employerRate: dto.employer_rate ?? null,
            minimumBasis: dto.minimum_basis ?? null,
            maximumBasis: dto.maximum_basis ?? null,
            deductEmployeeBeforeTax: dto.deduct_employee_before_tax ?? false,
            effectiveFrom: dto.effective_from,
            effectiveTo: dto.effective_to ?? null,
            configuration: {
              ...(dto.configuration ?? {}),
              source_reference: dto.source_reference.trim(),
            },
            status: 'DRAFT',
            createdByCompanyUserId: actor.companyMembershipId ?? null,
            approvedByCompanyUserId: null,
            approvedAt: null,
          }),
        );
        if (dto.bands?.length) {
          await taxBandRepository.save(
            dto.bands.map((band) =>
              taxBandRepository.create({
                ruleVersionId: saved.id,
                lowerLimit: band.lower_limit,
                upperLimit: band.upper_limit ?? null,
                baseTax: band.base_tax ?? '0',
                ratePercent: band.rate_percent,
                sortOrder: band.sort_order ?? 1,
              }),
            ),
          );
        }
        return saved;
      },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.statutory_rule.created',
      entityType: 'STATUTORY_RULE_VERSION',
      entityId: rule.id,
      afterValues: {
        scheme_id: rule.schemeId,
        version: rule.versionNumber,
        employee_rate: rule.employeeRate,
        employer_rate: rule.employerRate,
        status: rule.status,
      },
    });
    return rule;
  }

  async approveRule(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const rule = await this.ruleRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(StatutoryRuleVersion);
        const current = await repository
          .createQueryBuilder('rule')
          .setLock('pessimistic_write')
          .where('rule.id = :id AND rule.companyId = :companyId', {
            id,
            companyId,
          })
          .getOne();
        if (!current) throw new NotFoundException('Statutory rule not found.');
        if (current.status !== 'DRAFT')
          throw new ConflictException('Only draft rules can be approved.');
        const sourceReference = current.configuration?.source_reference;
        if (typeof sourceReference !== 'string' || !sourceReference.trim()) {
          throw new BadRequestException(
            'A source document or official reference is required before approval.',
          );
        }
        if (
          !actor.companyMembershipId ||
          current.createdByCompanyUserId === actor.companyMembershipId
        ) {
          throw new ForbiddenException(
            'Statutory rule requires a different approver.',
          );
        }
        current.status = 'APPROVED';
        current.approvedByCompanyUserId = actor.companyMembershipId;
        current.approvedAt = new Date();
        return repository.save(current);
      },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.statutory_rule.approved',
      entityType: 'STATUTORY_RULE_VERSION',
      entityId: rule.id,
      beforeValues: { status: 'DRAFT' },
      afterValues: {
        status: rule.status,
        approved_by_company_user_id: rule.approvedByCompanyUserId,
        source_reference: rule.configuration?.source_reference ?? null,
      },
    });
    return rule;
  }

  async createAccountingMapping(
    actor: AuthenticatedUser,
    dto: CreatePayrollAccountingMappingDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const componentCode = dto.component_code.trim().toUpperCase();
    const existing = await this.accountingMappingRepository.findOne({
      where: { companyId, componentCode },
    });
    const mapping =
      existing ??
      this.accountingMappingRepository.create({
        companyId,
        componentCode,
      });
    mapping.debitAccountCode = dto.debit_account_code.trim();
    mapping.creditAccountCode = dto.credit_account_code.trim();
    mapping.dimensions = dto.dimensions ?? null;
    return this.accountingMappingRepository.save(mapping);
  }

  listAccountingMappings(actor: AuthenticatedUser) {
    return this.accountingMappingRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { componentCode: 'ASC' },
    });
  }

  async createGroup(actor: AuthenticatedUser, dto: CreatePayrollGroupDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const group = await this.groupRepository.save(
      this.groupRepository.create({
        companyId,
        code: dto.code.trim().toUpperCase(),
        name: dto.name.trim(),
        frequency: dto.frequency?.trim().toUpperCase() ?? 'MONTHLY',
        payrollCalendarId: dto.payroll_calendar_id ?? null,
        branchId: dto.branch_id ?? null,
        departmentId: dto.department_id ?? null,
        employeeCategory: clean(dto.employee_category),
        employmentType: clean(dto.employment_type),
        currency: (dto.currency ?? 'TZS').trim().toUpperCase(),
        policy: dto.policy ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.group.created',
      entityType: 'PAYROLL_GROUP',
      entityId: group.id,
      summary: { code: group.code },
    });
    return group;
  }

  listGroups(actor: AuthenticatedUser) {
    return this.groupRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { code: 'ASC' },
    });
  }

  async createGroupAssignment(
    actor: AuthenticatedUser,
    dto: CreatePayrollGroupAssignmentDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const group = await this.groupRepository.findOne({
      where: { id: dto.payroll_group_id, companyId, status: 'ACTIVE' },
    });
    if (!group) throw new NotFoundException('Payroll group not found.');
    const assignment = await this.groupAssignmentRepository.save(
      this.groupAssignmentRepository.create({
        companyId,
        payrollGroupId: group.id,
        employeeId: dto.employee_id,
        effectiveFrom: dto.effective_from,
        effectiveTo: dto.effective_to ?? null,
        metadata: dto.metadata ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.group_assignment.created',
      entityType: 'PAYROLL_GROUP_ASSIGNMENT',
      entityId: assignment.id,
      summary: { group_id: group.id, employee_id: assignment.employeeId },
    });
    return assignment;
  }

  listGroupAssignments(actor: AuthenticatedUser, payrollGroupId?: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.groupAssignmentRepository.find({
      where: payrollGroupId ? { companyId, payrollGroupId } : { companyId },
      order: {
        payrollGroupId: 'ASC',
        employeeId: 'ASC',
        effectiveFrom: 'DESC',
      },
    });
  }

  async createOvertimePolicy(
    actor: AuthenticatedUser,
    dto: CreatePayrollOvertimePolicyDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const policy = await this.overtimePolicyRepository.save(
      this.overtimePolicyRepository.create({
        companyId,
        code: dto.code.trim().toUpperCase(),
        name: dto.name.trim(),
        componentCode: (dto.component_code ?? 'OVERTIME').trim().toUpperCase(),
        regularMultiplier: dto.regular_multiplier ?? '1.5000',
        weekendMultiplier: dto.weekend_multiplier ?? '2.0000',
        holidayMultiplier: dto.holiday_multiplier ?? '2.0000',
        minimumMinutes: dto.minimum_minutes ?? 0,
        approvalRequired: dto.approval_required ?? true,
        effectiveFrom: dto.effective_from,
        effectiveTo: dto.effective_to ?? null,
        configuration: dto.configuration ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.overtime_policy.created',
      entityType: 'PAYROLL_OVERTIME_POLICY',
      entityId: policy.id,
      summary: { code: policy.code },
    });
    return policy;
  }

  listOvertimePolicies(actor: AuthenticatedUser) {
    return this.overtimePolicyRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { code: 'ASC' },
    });
  }

  async createBonusScheme(
    actor: AuthenticatedUser,
    dto: CreatePayrollBonusSchemeDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const scheme = await this.bonusSchemeRepository.save(
      this.bonusSchemeRepository.create({
        companyId,
        code: dto.code.trim().toUpperCase(),
        name: dto.name.trim(),
        schemeType: dto.scheme_type?.trim().toUpperCase() ?? 'BONUS',
        componentCode: dto.component_code.trim().toUpperCase(),
        calculationMethod:
          dto.calculation_method?.trim().toUpperCase() ?? 'FIXED_AMOUNT',
        defaultAmount: dto.default_amount ?? null,
        defaultRate: dto.default_rate ?? null,
        approvalRequired: dto.approval_required ?? true,
        effectiveFrom: dto.effective_from,
        effectiveTo: dto.effective_to ?? null,
        configuration: dto.configuration ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.bonus_scheme.created',
      entityType: 'PAYROLL_BONUS_SCHEME',
      entityId: scheme.id,
      summary: { code: scheme.code, type: scheme.schemeType },
    });
    return scheme;
  }

  listBonusSchemes(actor: AuthenticatedUser) {
    return this.bonusSchemeRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { schemeType: 'ASC', code: 'ASC' },
    });
  }

  async createLeaveRule(
    actor: AuthenticatedUser,
    dto: CreatePayrollLeaveRuleDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (dto.effective_to && dto.effective_to < dto.effective_from) {
      throw new BadRequestException(
        'The end date must be on or after the effective date.',
      );
    }
    const rule = await this.leaveRuleRepository.save(
      this.leaveRuleRepository.create({
        companyId,
        code: dto.code.trim().toUpperCase(),
        name: dto.name.trim(),
        leaveTypeCode: dto.leave_type_code.trim().toUpperCase(),
        unpaidTreatment:
          dto.unpaid_treatment ?? UnpaidLeaveTreatment.AFTER_TAX_DEDUCTION,
        paidPercentage: dto.paid_percentage ?? '100',
        paidDaysCap: dto.paid_days_cap ?? null,
        halfPayAfterDays: dto.half_pay_after_days ?? null,
        unpaidAfterDays: dto.unpaid_after_days ?? null,
        carryForwardCapDays: dto.carry_forward_cap_days ?? null,
        effectiveFrom: dto.effective_from,
        effectiveTo: dto.effective_to ?? null,
        configuration: dto.configuration ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.leave_rule.created',
      entityType: 'PAYROLL_LEAVE_RULE',
      entityId: rule.id,
      summary: {
        code: rule.code,
        leave_type_code: rule.leaveTypeCode,
        unpaid_treatment: rule.unpaidTreatment,
        effective_from: rule.effectiveFrom,
        effective_to: rule.effectiveTo,
      },
    });
    return rule;
  }

  listLeaveRules(actor: AuthenticatedUser) {
    return this.leaveRuleRepository.find({
      where: { companyId: this.hrAccessService.ensureActorCompanyId(actor) },
      order: { leaveTypeCode: 'ASC', effectiveFrom: 'DESC' },
    });
  }
}

/**
 * Employee <-> salary structure link. The link lives on the employee's
 * effective-dated compensation version (salary_structure_code plus optional
 * per-component overrides). First-time set-up happens here; later changes go
 * through salary revision movements so they keep their approval trail.
 */
@Injectable()
export class EmployeeSalaryService {
  private readonly logger = new Logger(EmployeeSalaryService.name);

  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    private readonly structureResolver: SalaryStructureResolver,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeeCompensationVersion)
    private readonly compensationRepository: Repository<EmployeeCompensationVersion>,
    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,
    @InjectRepository(CompanyUserPermission)
    private readonly companyUserPermissionRepository: Repository<CompanyUserPermission>,
    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,
    private readonly notificationsService: NotificationsService,
    private readonly defaultAvatarsService: DefaultAvatarsService,
  ) {}

  async listEligibleApprovers(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const members = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoinAndSelect('companyUser.user', 'user')
      .leftJoinAndSelect('companyUser.employee', 'employee')
      .leftJoin('companyUser.permission_assignments', 'directAssignment')
      .leftJoin('directAssignment.permission', 'directPermission')
      .leftJoin(
        'companyUser.role_assignments',
        'roleAssignment',
        activeRoleAssignmentSql('roleAssignment'),
      )
      .leftJoin('roleAssignment.role', 'role')
      .leftJoin('role.permissions', 'rolePermission')
      .where('companyUser.company_id = :companyId', { companyId })
      .andWhere('companyUser.status = :status', { status: 'active' })
      .andWhere(
        '(directPermission.name = :permission OR rolePermission.name = :permission)',
        { permission: 'payroll:salary-approve' },
      )
      .distinctOn(['companyUser.id'])
      .orderBy('companyUser.id', 'ASC')
      .addOrderBy('user.first_name', 'ASC')
      .addOrderBy('user.last_name', 'ASC')
      .getMany();

    return Promise.all(
      members.map((member) => this.resolvedApproverIdentity(companyId, member)),
    );
  }

  async listApproverCandidates(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const members = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoinAndSelect('companyUser.user', 'user')
      .leftJoinAndSelect('companyUser.employee', 'employee')
      .where('companyUser.company_id = :companyId', { companyId })
      .andWhere('companyUser.status = :membershipStatus', {
        membershipStatus: 'active',
      })
      .andWhere('user.status = :userStatus', { userStatus: 'active' })
      .andWhere(
        '(employee.id IS NULL OR employee.employment_status = :employmentStatus)',
        { employmentStatus: EmploymentStatusEnum.ACTIVE },
      )
      .orderBy('user.first_name', 'ASC')
      .addOrderBy('user.last_name', 'ASC')
      .getMany();
    return Promise.all(
      members.map((member) => this.resolvedApproverIdentity(companyId, member)),
    );
  }

  async assignEligibleApprovers(
    actor: AuthenticatedUser,
    companyUserIds: number[],
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const permission = await this.permissionRepository.findOneBy({
      name: 'payroll:salary-approve',
    });
    if (!permission) {
      throw new NotFoundException('Salary approval permission not found.');
    }
    const uniqueIds = Array.from(new Set(companyUserIds));
    const members = await this.companyUserRepository.find({
      where: { id: In(uniqueIds), company_id: companyId, status: 'active' },
      relations: { user: true },
    });
    if (members.length !== uniqueIds.length) {
      throw new BadRequestException(
        'Select active users from the current company only.',
      );
    }
    const existing = await this.companyUserPermissionRepository.find({
      where: {
        company_user_id: In(uniqueIds),
        permission_id: permission.id,
      },
    });
    const assigned = new Set(existing.map((row) => row.company_user_id));
    const additions = uniqueIds
      .filter((id) => !assigned.has(id))
      .map((companyUserId) =>
        this.companyUserPermissionRepository.create({
          company_user_id: companyUserId,
          permission_id: permission.id,
        }),
      );
    if (additions.length) {
      await this.companyUserPermissionRepository.save(additions);
    }
    return Promise.all(
      members.map((member) => this.resolvedApproverIdentity(companyId, member)),
    );
  }

  async removeEligibleApprover(
    actor: AuthenticatedUser,
    companyUserId: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const permission = await this.permissionRepository.findOneBy({
      name: 'payroll:salary-approve',
    });
    if (!permission) {
      throw new NotFoundException('Salary approval permission not found.');
    }

    const membership = await this.companyUserRepository.findOneBy({
      id: companyUserId,
      company_id: companyId,
      status: 'active',
    });
    if (!membership) {
      throw new NotFoundException('Salary approver not found.');
    }

    const inheritedPermission = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoin(
        'companyUser.role_assignments',
        'roleAssignment',
        activeRoleAssignmentSql('roleAssignment'),
      )
      .leftJoin('roleAssignment.role', 'role')
      .leftJoin('role.permissions', 'rolePermission')
      .where('companyUser.id = :companyUserId', { companyUserId })
      .andWhere('companyUser.company_id = :companyId', { companyId })
      .andWhere('rolePermission.id = :permissionId', {
        permissionId: permission.id,
      })
      .getExists();
    if (inheritedPermission) {
      throw new BadRequestException(
        'This user inherits salary approval from a role. Update the role to remove it.',
      );
    }

    const result = await this.companyUserPermissionRepository.delete({
      company_user_id: companyUserId,
      permission_id: permission.id,
    });
    if (!result.affected) {
      throw new NotFoundException(
        'Direct salary approval assignment not found.',
      );
    }

    return { message: 'Salary approver removed successfully.' };
  }

  async listSalaryApprovals(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    const rows = await this.compensationRepository.find({
      where: {
        companyId,
        ...(employeeIds === null ? {} : { employeeId: In(employeeIds) }),
        status: In([
          EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
          EmployeeCompensationVersionStatusEnum.ACTIVE,
        ]),
      },
      relations: { employee: true },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    const people = await this.approvalPeople(rows);
    return rows.map((row) => ({
      ...row,
      employee: {
        id: row.employee.id,
        employee_no: row.employee.employee_no,
        name: [row.employee.first_name, row.employee.last_name]
          .filter(Boolean)
          .join(' '),
      },
      approval: this.approvalDetails(row, people),
    }));
  }

  async getEmployeeSalary(
    actor: AuthenticatedUser,
    employeeId: number,
    asOf?: string,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const onDate = asOf ?? dateString(new Date());
    const history = await this.compensationRepository.find({
      where: { companyId, employeeId },
      order: { effectiveFrom: 'DESC', id: 'DESC' },
    });
    const current =
      history.find(
        (item) =>
          PAYABLE_COMPENSATION_STATUSES.includes(item.status) &&
          item.effectiveFrom <= onDate &&
          (!item.effectiveTo || item.effectiveTo >= onDate),
      ) ??
      history.find((item) =>
        PAYABLE_COMPENSATION_STATUSES.includes(item.status),
      ) ??
      history.find(
        (item) =>
          item.status ===
          EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
      ) ??
      null;

    const warnings: string[] = [];
    let resolved: ResolvedSalaryStructure | null = null;
    if (!current) {
      warnings.push('NO_COMPENSATION');
    } else if (!current.salaryStructureCode) {
      warnings.push('NO_SALARY_STRUCTURE');
    } else {
      resolved = await this.structureResolver.resolve(
        companyId,
        current.salaryStructureCode,
        current.effectiveFrom > onDate ? current.effectiveFrom : onDate,
      );
      if (!resolved) warnings.push('SALARY_STRUCTURE_NOT_EFFECTIVE');
      else if (resolved.structure.currency !== current.currency) {
        warnings.push('CURRENCY_MISMATCH');
      }
    }

    const people = await this.approvalPeople(history);
    return {
      employee: {
        id: employee.id,
        employee_no: employee.employee_no,
        name: [employee.first_name, employee.last_name]
          .filter(Boolean)
          .join(' '),
        employment_status: employee.employment_status,
        hire_date: employee.hire_date,
      },
      as_of: onDate,
      compensation: current
        ? { ...current, approval: this.approvalDetails(current, people) }
        : null,
      salary_structure: resolved
        ? {
            id: resolved.structure.id,
            code: resolved.structure.code,
            name: resolved.structure.name,
            version_number: resolved.structure.versionNumber,
            status: resolved.structure.status,
            currency: resolved.structure.currency,
            effective_from: resolved.structure.effectiveFrom,
            effective_to: resolved.structure.effectiveTo,
          }
        : null,
      breakdown: current
        ? this.buildBreakdown(current, resolved, employee, onDate)
        : null,
      warnings,
      history: history.map((item) => ({
        ...item,
        approval: this.approvalDetails(item, people),
      })),
    };
  }

  async assignInitialSalary(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: AssignEmployeeSalaryDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    if (PayrollMoney.toCents(dto.base_salary) <= 0n) {
      throw new BadRequestException('Base salary must be greater than zero.');
    }
    const code = normalizeStructureCode(dto.salary_structure_code);
    const approver = await this.findEligibleApprover(
      companyId,
      dto.assigned_approver_company_user_id,
    );
    if (approver.id === actor.companyMembershipId) {
      throw new BadRequestException(
        'Starting salary must be assigned to a different approver.',
      );
    }

    const saved = await this.compensationRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(EmployeeCompensationVersion);
        const existing = await repository
          .createQueryBuilder('compensation')
          .setLock('pessimistic_write')
          .where('compensation.companyId = :companyId', { companyId })
          .andWhere('compensation.employeeId = :employeeId', {
            employeeId: employee.id,
          })
          .andWhere('compensation.status IN (:...statuses)', {
            statuses: [
              ...PAYABLE_COMPENSATION_STATUSES,
              EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
            ],
          })
          .getOne();
        if (existing) {
          throw new ConflictException(
            'Employee already has an active compensation. Use a salary revision movement to change salary or structure.',
          );
        }
        const resolved = await this.structureResolver.resolve(
          companyId,
          code,
          dto.effective_from,
          manager,
        );
        if (
          !resolved ||
          resolved.structure.status !== SalaryStructureStatusEnum.ACTIVE
        ) {
          throw new BadRequestException(
            `No active version of salary structure ${code} is effective on ${dto.effective_from}.`,
          );
        }
        const currency = (dto.currency ?? resolved.structure.currency)
          .trim()
          .toUpperCase();
        if (currency !== resolved.structure.currency) {
          throw new BadRequestException(
            `Salary currency ${currency} does not match structure currency ${resolved.structure.currency}.`,
          );
        }
        return repository.save(
          repository.create({
            companyId,
            employeeId: employee.id,
            movementId: null,
            baseSalary: PayrollMoney.add(dto.base_salary),
            currency,
            salaryStructureCode: code,
            componentOverrides: normalizeSalaryOverrides(
              dto.component_overrides,
              resolved,
            ),
            payFrequency: 'MONTHLY',
            effectiveFrom: dto.effective_from,
            effectiveTo: null,
            status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
            revisionReference: clean(dto.revision_reference),
            justification:
              clean(dto.justification) ?? 'Initial salary structure assignment',
            approvedByCompanyUserId: null,
            assignedApproverCompanyUserId: approver.id,
            createdByCompanyUserId: actor.companyMembershipId ?? null,
            payrollSyncStatus: 'PENDING_APPROVAL',
          }),
        );
      },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.employee_salary.assigned',
      entityType: 'EMPLOYEE_COMPENSATION_VERSION',
      entityId: saved.id,
      summary: {
        employee_id: employee.id,
        salary_structure_code: code,
        base_salary: saved.baseSalary,
        effective_from: saved.effectiveFrom,
      },
      beforeValues: null,
      afterValues: {
        employee_id: employee.id,
        status: saved.status,
        base_salary: saved.baseSalary,
        currency: saved.currency,
        effective_from: saved.effectiveFrom,
      },
    });
    void this.notificationsService
      .createAndPush({
        company_id: companyId,
        sender_company_user_id: actor.companyMembershipId ?? null,
        receiver_company_user_id: approver.id,
        type: NotificationTypeEnum.GENERAL,
        category: NotificationCategoryEnum.HR,
        priority: NotificationPriorityEnum.HIGH,
        title: 'Starting salary approval required',
        message: `${[employee.first_name, employee.last_name].filter(Boolean).join(' ')}'s starting salary is ready for your approval.`,
        related_module: 'payroll',
        entity_type: 'EMPLOYEE_COMPENSATION_VERSION',
        entity_id: saved.id,
        action_url: '/dashboard/employees/salary-approvals',
        dedupe_key: `salary:approval-required:${saved.id}:${approver.id}`,
        metadata: { employee_id: employee.id },
      })
      .catch((error: unknown) =>
        this.logger.warn(
          `Salary approval notification failed for compensation ${saved.id}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    return { compensation: saved, status: saved.status };
  }

  async approveInitialSalary(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.findEmployee(companyId, employeeId);
    const saved = await this.compensationRepository.manager.transaction(
      async (manager) => {
        const repository = manager.getRepository(EmployeeCompensationVersion);
        const pending = await repository
          .createQueryBuilder('compensation')
          .setLock('pessimistic_write')
          .where('compensation.companyId = :companyId', { companyId })
          .andWhere('compensation.employeeId = :employeeId', { employeeId })
          .andWhere('compensation.status = :status', {
            status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
          })
          .getOne();
        if (!pending)
          throw new NotFoundException('Pending starting salary not found.');
        if (
          !actor.companyMembershipId ||
          pending.createdByCompanyUserId === actor.companyMembershipId
        ) {
          throw new ForbiddenException(
            'Starting salary requires a different approver.',
          );
        }
        if (
          pending.assignedApproverCompanyUserId &&
          pending.assignedApproverCompanyUserId !== actor.companyMembershipId
        ) {
          throw new ForbiddenException(
            'This starting salary is assigned to another approver.',
          );
        }
        pending.status = EmployeeCompensationVersionStatusEnum.ACTIVE;
        pending.approvedByCompanyUserId = actor.companyMembershipId;
        pending.payrollSyncStatus = 'READY';
        return repository.save(pending);
      },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.employee_salary.approved',
      entityType: 'EMPLOYEE_COMPENSATION_VERSION',
      entityId: saved.id,
      summary: { employee_id: employeeId },
      beforeValues: {
        status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
      },
      afterValues: {
        status: saved.status,
        approved_by_company_user_id: saved.approvedByCompanyUserId,
      },
    });
    if (saved.createdByCompanyUserId) {
      void this.notificationsService
        .createAndPush({
          company_id: companyId,
          sender_company_user_id: actor.companyMembershipId ?? null,
          receiver_company_user_id: saved.createdByCompanyUserId,
          type: NotificationTypeEnum.GENERAL,
          category: NotificationCategoryEnum.HR,
          priority: NotificationPriorityEnum.MEDIUM,
          title: 'Starting salary approved',
          message:
            'The assigned starting salary has been approved and is ready for payroll.',
          related_module: 'payroll',
          entity_type: 'EMPLOYEE_COMPENSATION_VERSION',
          entity_id: saved.id,
          action_url: '/dashboard/employees/salary-approvals',
          dedupe_key: `salary:approved:${saved.id}:${saved.createdByCompanyUserId}`,
          metadata: { employee_id: employeeId },
        })
        .catch((error: unknown) =>
          this.logger.warn(
            `Salary approval confirmation failed for compensation ${saved.id}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
    return saved;
  }

  private async findEligibleApprover(companyId: number, companyUserId: number) {
    const members = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoinAndSelect('companyUser.user', 'user')
      .leftJoin('companyUser.permission_assignments', 'directAssignment')
      .leftJoin('directAssignment.permission', 'directPermission')
      .leftJoin(
        'companyUser.role_assignments',
        'roleAssignment',
        activeRoleAssignmentSql('roleAssignment'),
      )
      .leftJoin('roleAssignment.role', 'role')
      .leftJoin('role.permissions', 'rolePermission')
      .where('companyUser.id = :companyUserId', { companyUserId })
      .andWhere('companyUser.company_id = :companyId', { companyId })
      .andWhere('companyUser.status = :status', { status: 'active' })
      .andWhere(
        '(directPermission.name = :permission OR rolePermission.name = :permission)',
        { permission: 'payroll:salary-approve' },
      )
      .distinct(true)
      .getOne();
    if (!members) {
      throw new BadRequestException(
        'Select an active user with permission to approve starting salaries.',
      );
    }
    return members;
  }

  private async approvalPeople(rows: EmployeeCompensationVersion[]) {
    const ids = Array.from(
      new Set(
        rows
          .flatMap((row) => [
            row.createdByCompanyUserId,
            row.assignedApproverCompanyUserId,
            row.approvedByCompanyUserId,
          ])
          .filter((id): id is number => typeof id === 'number' && id > 0),
      ),
    );
    if (!ids.length)
      return new Map<
        number,
        ReturnType<EmployeeSalaryService['approverIdentity']>
      >();
    const members = await this.companyUserRepository.find({
      where: { id: In(ids) },
      relations: { user: true },
    });
    return new Map(
      members.map((member) => [member.id, this.approverIdentity(member)]),
    );
  }

  private approvalDetails(
    row: EmployeeCompensationVersion,
    people: Map<number, ReturnType<EmployeeSalaryService['approverIdentity']>>,
  ) {
    return {
      submitted_by: row.createdByCompanyUserId
        ? (people.get(row.createdByCompanyUserId) ?? null)
        : null,
      assigned_to: row.assignedApproverCompanyUserId
        ? (people.get(row.assignedApproverCompanyUserId) ?? null)
        : null,
      approved_by: row.approvedByCompanyUserId
        ? (people.get(row.approvedByCompanyUserId) ?? null)
        : null,
    };
  }

  private approverIdentity(member: CompanyUser) {
    return {
      company_user_id: member.id,
      name: [member.user?.first_name, member.user?.last_name]
        .filter(Boolean)
        .join(' '),
      email: member.user?.email ?? null,
      profile_photo_url:
        member.employee?.profile_photo_url ?? member.profile_photo_url ?? null,
      profile_image_source:
        member.employee?.profile_image_source ??
        member.profile_image_source ??
        null,
    };
  }

  private async resolvedApproverIdentity(
    companyId: number,
    member: CompanyUser,
  ) {
    const identity = this.approverIdentity(member);
    if (!member.employee) return identity;

    const avatar =
      await this.defaultAvatarsService.resolveEmployeeProfileAvatar(
        companyId,
        member.employee,
      );
    return {
      ...identity,
      profile_photo_url:
        avatar.profile_photo_url || member.profile_photo_url || null,
      profile_image_source: avatar.profile_photo_source,
      selected_default_avatar: avatar.selected_default_avatar,
    };
  }
  private buildBreakdown(
    compensation: EmployeeCompensationVersion,
    resolved: ResolvedSalaryStructure | null,
    employee?: Employee,
    onDate = dateString(new Date()),
  ) {
    const structureLines = resolved
      ? buildSalaryStructureLines({
          structure: resolved.structure,
          structureComponents: resolved.lines,
          componentsById: resolved.componentsById,
          baseSalary: compensation.baseSalary,
          overrides: compensation.componentOverrides,
          employee,
          window: { start: onDate, end: onDate },
        })
      : { lines: [], skipped: [] };
    const basic = {
      componentCode: BASE_SALARY_COMPONENT_CODE,
      componentName: 'Basic salary',
      componentType: PayrollComponentTypeEnum.EARNING,
      amount: compensation.baseSalary,
      taxableAmount: compensation.baseSalary,
      employerAmount: '0.00',
      calculationOrder: 1,
      sourceType: 'COMPENSATION',
    };
    const lines = [basic, ...structureLines.lines];
    const components = new Map(
      [...(resolved?.componentsById.values() ?? [])].map((item) => [
        item.code,
        item,
      ]),
    );
    snapshotComponentInclusion(lines, components);
    const { gross, deductions, netPay, employerContributions, employerCost } =
      payrollLineTotals(lines);
    return {
      note: 'Monthly amounts before proration, payroll inputs and statutory deductions.',
      lines,
      skipped: structureLines.skipped,
      gross_pay: gross,
      recurring_deductions: deductions,
      net_before_statutory: netPay,
      employer_contributions: employerContributions,
      employer_cost: employerCost,
    };
  }

  private async findEmployee(companyId: number, employeeId: number) {
    const employee = await this.employeeRepository.findOne({
      where: { id: employeeId, company_id: companyId },
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    return employee;
  }
}

/**
 * Validates employee overrides against the structure's lines and returns them
 * keyed by component code, or null when there are none.
 */
export function normalizeSalaryOverrides(
  overrides: SalaryComponentOverrideDto[] | undefined | null,
  resolved: ResolvedSalaryStructure,
): Record<string, SalaryComponentOverride> | null {
  if (!overrides?.length) return null;
  const components = new Map<string, PayrollComponent>();
  for (const line of resolved.lines) {
    const component = resolved.componentsById.get(line.componentId);
    if (component) components.set(component.code, component);
  }
  return normalizeSalaryOverrideInputs(
    overrides,
    components,
    resolved.structure.code,
  );
}

@Injectable()
export class PayrollInputService {
  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollInput)
    private readonly repository: Repository<PayrollInput>,
    @InjectRepository(PayrollPeriod)
    private readonly periodRepository: Repository<PayrollPeriod>,
  ) {}

  async create(actor: AuthenticatedUser, dto: CreatePayrollInputDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const period = await this.periodRepository.findOne({
      where: { id: dto.payroll_period_id, companyId },
    });
    if (!period) throw new NotFoundException('Payroll period not found.');
    const targetRunType = dto.target_run_type ?? null;
    const isSupplementalTarget =
      !!targetRunType && SUPPLEMENTAL_RUN_TYPES.includes(targetRunType);
    // A locked period still accepts items for supplementary, bonus and
    // off-cycle runs (that is their purpose); a closed period accepts none.
    if (
      period.status === PayrollPeriodStatusEnum.CLOSED ||
      (period.status === PayrollPeriodStatusEnum.LOCKED &&
        !isSupplementalTarget)
    ) {
      throw new ConflictException(
        period.status === PayrollPeriodStatusEnum.LOCKED
          ? 'The regular payroll for this period is locked. Target the input to a supplementary, bonus or off-cycle run.'
          : 'Closed payroll periods cannot accept inputs.',
      );
    }
    const lateAdjustment = isSupplementalTarget
      ? null
      : this.assertInputCutoff(period, dto);
    const input = await this.repository.save(
      this.repository.create({
        companyId,
        payrollPeriodId: period.id,
        employeeId: dto.employee_id ?? null,
        componentCode: dto.component_code.trim().toUpperCase(),
        sourceModule: dto.source_module ?? 'MANUAL',
        sourceReference: dto.source_reference ?? null,
        amount: dto.amount,
        quantity: dto.quantity ?? null,
        rate: dto.rate ?? null,
        currency: dto.currency ?? 'TZS',
        status: PayrollInputStatusEnum.DRAFT,
        payload:
          lateAdjustment || targetRunType
            ? {
                ...(dto.payload ?? {}),
                ...(lateAdjustment ? { late_adjustment: lateAdjustment } : {}),
                ...(targetRunType ? { target_run_type: targetRunType } : {}),
              }
            : (dto.payload ?? null),
        createdByCompanyUserId: actor.companyMembershipId ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      action: lateAdjustment
        ? 'payroll.input.late_adjustment_created'
        : 'payroll.input.created',
      entityType: 'PAYROLL_INPUT',
      entityId: input.id,
      beforeValues: null,
      afterValues: {
        employee_id: input.employeeId,
        payroll_period_id: input.payrollPeriodId,
        component_code: input.componentCode,
        amount: input.amount,
        status: input.status,
      },
    });
    return input;
  }

  list(actor: AuthenticatedUser, query: PayrollQueryDto) {
    const where: Record<string, unknown> = {
      companyId: this.hrAccessService.ensureActorCompanyId(actor),
    };
    if (query.payroll_period_id)
      where.payrollPeriodId = query.payroll_period_id;
    if (query.employee_id) where.employeeId = query.employee_id;
    if (query.status) where.status = query.status;
    return this.repository.find({ where, order: { id: 'DESC' } });
  }

  async approve(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const input = await this.repository.findOne({ where: { id, companyId } });
    if (!input) throw new NotFoundException('Payroll input not found.');
    if (input.status !== PayrollInputStatusEnum.DRAFT)
      throw new ConflictException('Only draft inputs can be approved.');
    if (
      !actor.companyMembershipId ||
      input.createdByCompanyUserId === actor.companyMembershipId
    )
      throw new ForbiddenException(
        'Payroll input requires an independent approver.',
      );
    const beforeValues = {
      status: input.status,
      approved_by_company_user_id: input.approvedByCompanyUserId,
    };
    input.status = PayrollInputStatusEnum.APPROVED;
    input.approvedByCompanyUserId = actor.companyMembershipId ?? null;
    input.approvedAt = new Date();
    const saved = await this.repository.save(input);
    await this.auditService.log({
      actor,
      action: 'payroll.input.approved',
      entityType: 'PAYROLL_INPUT',
      entityId: saved.id,
      beforeValues,
      afterValues: {
        status: saved.status,
        approved_by_company_user_id: saved.approvedByCompanyUserId,
      },
    });
    return saved;
  }

  /**
   * After the period cutoff, inputs are accepted only as controlled late
   * adjustments with a reason; they still need independent approval, and a
   * run already calculated only picks them up through recalculation, which
   * voids its approvals.
   */
  private assertInputCutoff(
    period: PayrollPeriod,
    dto: { late_adjustment_reason?: string },
  ) {
    const today = new Date().toISOString().slice(0, 10);
    const pastCutoff =
      (period.cutoffDate && today > String(period.cutoffDate).slice(0, 10)) ||
      [
        PayrollPeriodStatusEnum.INPUT_CLOSED,
        PayrollPeriodStatusEnum.PROCESSING,
        PayrollPeriodStatusEnum.REVIEW,
        PayrollPeriodStatusEnum.APPROVED,
      ].includes(period.status);
    if (!pastCutoff) return null;
    const reason = dto.late_adjustment_reason?.trim();
    if (!reason) {
      throw new ConflictException({
        message:
          'The payroll input cutoff has passed. Submit this as a late adjustment with a reason, or enter it in the next period.',
        code: 'PAYROLL_INPUT_CUTOFF_PASSED',
        cutoff_date: period.cutoffDate,
      });
    }
    return {
      reason,
      cutoff_date: period.cutoffDate,
      period_status: period.status,
      submitted_at: new Date().toISOString(),
    };
  }

  async createAdjustment(
    actor: AuthenticatedUser,
    dto: CreatePayrollAdjustmentDto,
  ) {
    let correctionOf: Record<string, unknown> = {};
    if (dto.automatic_statutory && !dto.correction_of_run_id)
      throw new BadRequestException(
        'Choose the original paid payroll for an automatic correction.',
      );
    if (dto.correction_of_run_id) {
      const companyId = this.hrAccessService.ensureActorCompanyId(actor);
      const parent = await this.repository.manager
        .getRepository(PayrollRun)
        .findOne({ where: { id: dto.correction_of_run_id, companyId } });
      if (!parent) {
        throw new NotFoundException('Original payroll run not found.');
      }
      if (
        ![PayrollRunStatusEnum.PAID, PayrollRunStatusEnum.CLOSED].includes(
          parent.status,
        )
      ) {
        throw new ConflictException(
          'Corrections can only reference paid payroll runs.',
        );
      }
      if (!dto.employee_id) {
        throw new BadRequestException(
          'A correction input must name the employee being corrected.',
        );
      }
      if (
        !(await this.repository.manager
          .getRepository(EmployeePayrollResult)
          .existsBy({
            companyId,
            employeeId: dto.employee_id,
            payrollRunId: parent.id,
          }))
      )
        throw new BadRequestException(
          'The employee must have a result in the original paid payroll.',
        );
      correctionOf = {
        correction_of_run_id: parent.id,
        correction_of_period_id: parent.payrollPeriodId,
        automatic_statutory: dto.automatic_statutory === true,
      };
    }
    return this.create(actor, {
      payroll_period_id: dto.payroll_period_id,
      employee_id: dto.employee_id,
      component_code: dto.component_code,
      source_module: dto.adjustment_type?.trim().toUpperCase() ?? 'ADJUSTMENT',
      late_adjustment_reason: dto.late_adjustment_reason,
      target_run_type: dto.target_run_type,
      source_reference: dto.effective_period_code ?? undefined,
      amount: dto.amount,
      currency: 'TZS',
      status: PayrollInputStatusEnum.DRAFT,
      payload: {
        reason: dto.reason,
        adjustment_type: dto.adjustment_type ?? 'ADJUSTMENT',
        effective_period_code: dto.effective_period_code ?? null,
        created_from: 'payroll.adjustments',
        ...correctionOf,
      },
    });
  }
}

@Injectable()
export class PayrollSourceService {
  constructor(
    private readonly configService: ConfigService,
    private readonly hrAccessService: HrAccessService,
    private readonly inputService: PayrollInputService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollSourceRecord)
    private readonly repository: Repository<PayrollSourceRecord>,
    @InjectRepository(PayrollPeriod)
    private readonly periodRepository: Repository<PayrollPeriod>,
    @InjectRepository(PayrollBonusScheme)
    private readonly bonusSchemeRepository: Repository<PayrollBonusScheme>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(PayrollIntegrationSyncJob)
    private readonly syncJobRepository: Repository<PayrollIntegrationSyncJob>,
    @InjectRepository(PayrollIntegrationSyncLog)
    private readonly syncLogRepository: Repository<PayrollIntegrationSyncLog>,
  ) {}

  async create(actor: AuthenticatedUser, dto: CreatePayrollSourceRecordDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const period = await this.periodRepository.findOne({
      where: { id: dto.payroll_period_id, companyId },
    });
    if (!period) throw new NotFoundException('Payroll period not found.');
    const sourceType = dto.source_type.trim().toUpperCase();
    if (!['SALES', 'COMMISSION'].includes(sourceType)) {
      throw new BadRequestException('Unsupported payroll source type.');
    }
    const calculatedAmount = this.calculateSourceAmount(dto);
    const source = await this.repository.save(
      this.repository.create({
        companyId,
        payrollPeriodId: period.id,
        employeeId: dto.employee_id ?? null,
        sourceType,
        sourceReference:
          dto.source_reference?.trim() ??
          `${sourceType}-${period.id}-${dto.employee_id ?? 'ALL'}-${Date.now()}`,
        schemeCode: clean(dto.scheme_code)?.toUpperCase() ?? null,
        componentCode: dto.component_code.trim().toUpperCase(),
        sourceAmount: dto.source_amount ?? calculatedAmount,
        quantity: dto.quantity ?? null,
        rate: dto.rate ?? null,
        calculatedAmount,
        currency: (dto.currency ?? 'TZS').trim().toUpperCase(),
        payload: dto.payload ?? null,
        createdByCompanyUserId: actor.companyMembershipId ?? null,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.source.created',
      entityType: 'PAYROLL_SOURCE_RECORD',
      entityId: source.id,
      summary: {
        source_type: source.sourceType,
        amount: source.calculatedAmount,
      },
    });
    return source;
  }

  async createBatch(
    actor: AuthenticatedUser,
    dto: CreatePayrollSourceRecordBatchDto,
  ) {
    if (!dto.records.length) {
      throw new BadRequestException('At least one source record is required.');
    }
    if (dto.auto_approve)
      throw new BadRequestException(
        'Source records require independent approval.',
      );
    const created: PayrollSourceRecord[] = [];
    for (const record of dto.records) {
      const source = await this.create(actor, record);
      created.push(source);
    }
    return {
      count: created.length,
      records: created,
    };
  }

  async importFile(actor: AuthenticatedUser, dto: ImportPayrollSourceFileDto) {
    if (dto.auto_approve)
      throw new BadRequestException(
        'Imported source records require independent approval.',
      );
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const period = await this.periodRepository.findOne({
      where: { id: dto.payroll_period_id, companyId },
    });
    if (!period) throw new NotFoundException('Payroll period not found.');
    const parsedRows = dto.file_text
      ? parseDelimitedRecords(dto.file_text, dto.delimiter)
      : [];
    const rows = [
      ...(dto.rows ?? []),
      ...(parsedRows as ImportPayrollSourceRowDto[]),
    ];
    if (rows.length === 0) {
      throw new BadRequestException('No source rows were supplied.');
    }

    const job = await this.syncJobRepository.save(
      this.syncJobRepository.create({
        companyId,
        jobType: 'PAYROLL_SOURCE_IMPORT',
        status: 'RUNNING',
        direction: 'IMPORT',
        recordCount: rows.length,
        successCount: 0,
        failureCount: 0,
        startedAt: new Date(),
        createdByCompanyUserId: actor.companyMembershipId ?? null,
        snapshot: {
          provider_key: dto.provider_key ?? 'MANUAL_IMPORT',
          payroll_period_id: period.id,
        },
      }),
    );

    const created: PayrollSourceRecord[] = [];
    const issues: Array<Record<string, unknown>> = [];
    const columnMap = this.sourceColumnMap();
    for (let index = 0; index < rows.length; index += 1) {
      const rawRow = rows[index] as Record<string, unknown>;
      try {
        const employeeId =
          this.mappedNumber(rawRow, columnMap.employee_id) ??
          (await this.resolveEmployeeId(companyId, rawRow));
        const sourceType =
          this.mappedText(rawRow, columnMap.source_type) ||
          dto.source_type ||
          'SALES';
        const componentCode =
          this.mappedText(rawRow, columnMap.component_code) ||
          dto.component_code;
        if (!componentCode) {
          throw new BadRequestException('Component code is required.');
        }
        const sourceReference =
          this.mappedText(rawRow, columnMap.source_reference) ||
          `${sourceType}-${period.id}-${employeeId ?? 'ALL'}-${index + 1}`;
        const existing = await this.repository.findOne({
          where: {
            companyId,
            sourceType: sourceType.trim().toUpperCase(),
            sourceReference,
          },
        });
        if (existing?.status === 'POSTED') {
          created.push(existing);
          continue;
        }
        const source =
          existing ??
          this.repository.create({
            companyId,
            payrollPeriodId: period.id,
            sourceType: sourceType.trim().toUpperCase(),
            sourceReference,
          });
        source.employeeId = employeeId ?? null;
        source.schemeCode =
          clean(
            this.mappedText(rawRow, columnMap.scheme_code),
          )?.toUpperCase() ?? null;
        source.componentCode = componentCode.trim().toUpperCase();
        source.sourceAmount = this.mappedText(
          rawRow,
          columnMap.source_amount,
          '0.00',
        );
        source.quantity =
          clean(this.mappedText(rawRow, columnMap.quantity)) ?? null;
        source.rate = clean(this.mappedText(rawRow, columnMap.rate)) ?? null;
        source.calculatedAmount =
          this.mappedText(rawRow, columnMap.calculated_amount) ||
          this.calculateSourceAmount({
            payroll_period_id: period.id,
            employee_id: employeeId,
            source_type: source.sourceType,
            source_reference: sourceReference,
            component_code: source.componentCode,
            source_amount: source.sourceAmount,
            quantity: source.quantity ?? undefined,
            rate: source.rate ?? undefined,
          });
        source.currency = (dto.currency ?? 'TZS').trim().toUpperCase();
        source.status = 'DRAFT';
        source.createdByCompanyUserId = actor.companyMembershipId ?? null;
        source.approvedByCompanyUserId = null;
        source.approvedAt = null;
        source.payload = {
          ...(typeof rawRow.payload === 'object' &&
          rawRow.payload !== null &&
          !Array.isArray(rawRow.payload)
            ? (rawRow.payload as Record<string, unknown>)
            : {}),
          import_job_id: job.id,
          import_row_number: index + 1,
          provider_key: dto.provider_key ?? 'MANUAL_IMPORT',
          raw: rawRow,
        };
        const saved = await this.repository.save(source);
        created.push(dto.auto_post ? await this.post(actor, saved.id) : saved);
      } catch (errorObject) {
        const message =
          errorObject instanceof Error
            ? errorObject.message
            : 'Could not import row.';
        issues.push({ row: index + 1, message });
        await this.syncLogRepository.save(
          this.syncLogRepository.create({
            companyId,
            jobId: job.id,
            level: 'ERROR',
            message,
            snapshot: { row_number: index + 1, row: rawRow },
          }),
        );
      }
    }

    job.status =
      issues.length > 0
        ? created.length > 0
          ? 'PARTIAL'
          : 'FAILED'
        : 'COMPLETED';
    job.successCount = created.length;
    job.failureCount = issues.length;
    job.completedAt = new Date();
    job.snapshot = {
      ...(job.snapshot ?? {}),
      imported_source_ids: created.map((source) => source.id),
      issues,
    };
    await this.syncJobRepository.save(job);
    await this.auditService.log({
      actor,
      action: 'payroll.source.imported',
      entityType: 'PAYROLL_INTEGRATION_SYNC_JOB',
      entityId: job.id,
      summary: {
        count: created.length,
        failures: issues.length,
        provider_key: dto.provider_key ?? 'MANUAL_IMPORT',
      },
    });
    return {
      job,
      count: created.length,
      failures: issues.length,
      issues,
      records: created,
    };
  }

  list(actor: AuthenticatedUser, query: PayrollQueryDto) {
    const where: Record<string, unknown> = {
      companyId: this.hrAccessService.ensureActorCompanyId(actor),
    };
    if (query.payroll_period_id) {
      where.payrollPeriodId = query.payroll_period_id;
    }
    if (query.employee_id) where.employeeId = query.employee_id;
    if (query.status) where.status = query.status;
    return this.repository.find({ where, order: { id: 'DESC' } });
  }

  async approve(actor: AuthenticatedUser, id: number) {
    const source = await this.findOwned(actor, id);
    if (!['DRAFT', 'REJECTED'].includes(source.status)) {
      throw new ConflictException(
        'Only draft or rejected source records can be approved.',
      );
    }
    if (
      !actor.companyMembershipId ||
      source.createdByCompanyUserId === actor.companyMembershipId
    )
      throw new ForbiddenException(
        'Payroll source requires an independent approver.',
      );
    const beforeValues = {
      status: source.status,
      approved_by_company_user_id: source.approvedByCompanyUserId,
    };
    source.status = 'APPROVED';
    source.approvedByCompanyUserId = actor.companyMembershipId ?? null;
    source.approvedAt = new Date();
    const saved = await this.repository.save(source);
    await this.auditService.log({
      actor,
      action: 'payroll.source.approved',
      entityType: 'PAYROLL_SOURCE_RECORD',
      entityId: saved.id,
      beforeValues,
      afterValues: {
        status: saved.status,
        approved_by_company_user_id: saved.approvedByCompanyUserId,
      },
    });
    return saved;
  }

  async reject(actor: AuthenticatedUser, id: number) {
    const source = await this.findOwned(actor, id);
    if (source.status === 'POSTED') {
      throw new ConflictException('Posted source records cannot be rejected.');
    }
    source.status = 'REJECTED';
    source.payload = {
      ...(source.payload ?? {}),
      rejected_by_company_user_id: actor.companyMembershipId ?? null,
      rejected_at: new Date().toISOString(),
    };
    return this.repository.save(source);
  }

  async post(
    actor: AuthenticatedUser,
    id: number,
    dto: { late_adjustment_reason?: string } = {},
  ) {
    const source = await this.findOwned(actor, id);
    if (source.status !== 'APPROVED') {
      throw new ConflictException(
        'Only approved source records can be posted.',
      );
    }
    if (source.generatedPayrollInputId) return source;
    const input = await this.inputService.create(actor, {
      payroll_period_id: source.payrollPeriodId,
      employee_id: source.employeeId ?? undefined,
      component_code: source.componentCode,
      source_module: source.sourceType,
      late_adjustment_reason: dto.late_adjustment_reason,
      source_reference: source.sourceReference,
      amount: source.calculatedAmount,
      quantity: source.quantity ?? undefined,
      rate: source.rate ?? undefined,
      currency: source.currency,
      status: PayrollInputStatusEnum.APPROVED,
      payload: {
        ...(source.payload ?? {}),
        source_record_id: source.id,
        scheme_code: source.schemeCode,
      },
    });
    source.status = 'POSTED';
    source.generatedPayrollInputId = input.id;
    source.postedByCompanyUserId = actor.companyMembershipId ?? null;
    source.postedAt = new Date();
    await this.auditService.log({
      actor,
      action: 'payroll.source.posted',
      entityType: 'PAYROLL_SOURCE_RECORD',
      entityId: source.id,
      summary: { payroll_input_id: input.id },
    });
    return this.repository.save(source);
  }

  private async resolveEmployeeId(
    companyId: number,
    row: Record<string, unknown>,
  ) {
    const employeeNo = this.mappedText(row, this.sourceColumnMap().employee_no);
    if (!employeeNo) return undefined;
    const employee = await this.employeeRepository.findOne({
      where: { company_id: companyId, employee_no: employeeNo },
      select: ['id'],
    });
    if (!employee) {
      throw new BadRequestException(`Employee ${employeeNo} was not found.`);
    }
    return employee.id;
  }

  private async findOwned(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const source = await this.repository.findOne({ where: { id, companyId } });
    if (!source)
      throw new NotFoundException('Payroll source record not found.');
    return source;
  }

  private calculateSourceAmount(dto: CreatePayrollSourceRecordDto) {
    if (dto.calculated_amount) return dto.calculated_amount;
    if (dto.source_amount) return dto.source_amount;
    if (dto.quantity && dto.rate) {
      return PayrollMoney.multiplyFactor(dto.rate, dto.quantity);
    }
    return '0.00';
  }

  private sourceColumnMap() {
    const fallback = {
      employee_id: ['employee_id', 'employeeId'],
      employee_no: ['employee_no', 'employeeNo', 'employee_number', 'staff_no'],
      source_type: ['source_type', 'sourceType', 'type'],
      source_reference: ['source_reference', 'sourceReference', 'reference'],
      scheme_code: ['scheme_code', 'schemeCode', 'scheme'],
      component_code: ['component_code', 'componentCode', 'component'],
      source_amount: [
        'source_amount',
        'sourceAmount',
        'amount',
        'sales_amount',
      ],
      quantity: ['quantity', 'units', 'count'],
      rate: ['rate', 'commission_rate', 'commissionRate'],
      calculated_amount: [
        'calculated_amount',
        'calculatedAmount',
        'commission_amount',
        'bonus_amount',
      ],
    };
    const raw = this.configService.get<string>(
      'PAYROLL_SOURCE_IMPORT_COLUMN_MAP',
    );
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(fallback).map(([key, aliases]) => [
          key,
          this.stringArray(parsed[key], aliases),
        ]),
      ) as typeof fallback;
    } catch {
      return fallback;
    }
  }

  private stringArray(value: unknown, fallback: string[]) {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : fallback;
  }

  private mappedText(
    row: Record<string, unknown>,
    keys: string[],
    fallback = '',
  ) {
    const lookup = new Map(
      Object.entries(row).map(([key, value]) => [
        key.trim().toLowerCase(),
        value,
      ]),
    );
    for (const key of keys) {
      const direct = row[key];
      const value =
        direct !== undefined ? direct : lookup.get(key.trim().toLowerCase());
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number' && Number.isFinite(value))
        return String(value);
    }
    return rowText(row, keys, fallback);
  }

  private mappedNumber(row: Record<string, unknown>, keys: string[]) {
    const value = this.mappedText(row, keys);
    if (!value) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
}

@Injectable()
export class PayrollOvertimeApprovalService {
  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(AttendanceDailySummary)
    private readonly attendanceRepository: Repository<AttendanceDailySummary>,
  ) {}

  list(actor: AuthenticatedUser, query: PayrollOvertimeApprovalQueryDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const qb = this.attendanceRepository
      .createQueryBuilder('summary')
      .where('summary.companyId = :companyId', { companyId })
      .andWhere('summary.overtimeMinutes > 0')
      .orderBy('summary.attendanceDate', 'DESC')
      .addOrderBy('summary.employeeId', 'ASC');
    if (query.employee_id) {
      qb.andWhere('summary.employeeId = :employeeId', {
        employeeId: query.employee_id,
      });
    }
    if (query.start_date) {
      qb.andWhere('summary.attendanceDate >= :startDate', {
        startDate: query.start_date,
      });
    }
    if (query.end_date) {
      qb.andWhere('summary.attendanceDate <= :endDate', {
        endDate: query.end_date,
      });
    }
    const status = String(query.status ?? 'PENDING').toUpperCase();
    if (status === 'APPROVED') {
      qb.andWhere(
        "(summary.flags ->> 'otApprovalStatus' = 'APPROVED' OR summary.flags ->> 'overtimeApproved' = 'true')",
      );
    } else if (status === 'REJECTED') {
      qb.andWhere("summary.flags ->> 'otApprovalStatus' = 'REJECTED'");
    } else if (status !== 'ALL') {
      qb.andWhere(
        "(summary.flags IS NULL OR COALESCE(summary.flags ->> 'otApprovalStatus', 'PENDING') = 'PENDING')",
      );
    }
    return qb.getMany();
  }

  async approve(
    actor: AuthenticatedUser,
    id: number,
    dto: DecidePayrollOvertimeDto,
  ) {
    return this.decide(actor, id, 'APPROVED', dto);
  }

  async reject(
    actor: AuthenticatedUser,
    id: number,
    dto: DecidePayrollOvertimeDto,
  ) {
    return this.decide(actor, id, 'REJECTED', dto);
  }

  private async decide(
    actor: AuthenticatedUser,
    id: number,
    status: 'APPROVED' | 'REJECTED',
    dto: DecidePayrollOvertimeDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const summary = await this.attendanceRepository.findOne({
      where: { id, companyId },
    });
    if (!summary) throw new NotFoundException('Overtime record not found.');
    const approved = status === 'APPROVED';
    summary.flags = {
      ...(summary.flags ?? {}),
      overtimeApproved: approved,
      otApproved: approved,
      payrollApproved: approved,
      otApprovalStatus: status,
      otApprovalComments: dto.comments ?? null,
      otApprovedByCompanyUserId: actor.companyMembershipId ?? null,
      otApprovedAt: new Date().toISOString(),
    };
    const saved = await this.attendanceRepository.save(summary);
    await this.auditService.log({
      actor,
      action:
        status === 'APPROVED'
          ? 'payroll.overtime.approved'
          : 'payroll.overtime.rejected',
      entityType: 'ATTENDANCE_DAILY_SUMMARY',
      entityId: summary.id,
      summary: {
        employee_id: summary.employeeId,
        attendance_date: summary.attendanceDate,
        overtime_minutes: summary.overtimeMinutes,
      },
    });
    return saved;
  }
}

@Injectable()
export class PayrollProrationService {
  calculateRatio(args: {
    periodStart: string;
    periodEnd: string;
    hireDate?: string | null;
    exitDate?: string | null;
    compensationEffectiveFrom?: string | null;
    method?: string;
  }) {
    const effectiveStart = [
      args.periodStart,
      args.hireDate,
      args.compensationEffectiveFrom,
    ]
      .filter(Boolean)
      .sort()
      .pop()!;
    const effectiveEnd = [args.periodEnd, args.exitDate]
      .filter(Boolean)
      .sort()[0]!;

    if (effectiveEnd < effectiveStart) {
      return { numerator: 0, denominator: 1 };
    }

    const denominator =
      args.method === 'FIXED_30'
        ? 30
        : daysInclusive(args.periodStart, args.periodEnd);
    const numerator = Math.min(
      denominator,
      daysInclusive(effectiveStart, effectiveEnd),
    );

    return { numerator, denominator };
  }

  calculateFactor(args: {
    periodStart: string;
    periodEnd: string;
    hireDate?: string | null;
    exitDate?: string | null;
    compensationEffectiveFrom?: string | null;
    method?: string;
  }) {
    const ratio = this.calculateRatio(args);
    return Number((ratio.numerator / ratio.denominator).toFixed(8));
  }
}

@Injectable()
export class ProgressiveTaxService {
  calculate(taxableIncome: string, bands: StatutoryTaxBand[]) {
    const taxable = PayrollMoney.toCents(taxableIncome);
    const band = [...bands]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .find((item) => {
        const lower = PayrollMoney.toCents(item.lowerLimit);
        const upper =
          item.upperLimit === null
            ? null
            : PayrollMoney.toCents(item.upperLimit);
        return taxable >= lower && (upper === null || taxable <= upper);
      });

    if (!band) return '0.00';
    const excess = PayrollMoney.fromCents(
      taxable - PayrollMoney.toCents(band.lowerLimit),
    );
    return PayrollMoney.add(
      band.baseTax,
      PayrollMoney.multiplyPercent(excess, band.ratePercent),
    );
  }
}

@Injectable()
export class StatutoryCalculationService {
  constructor(
    private readonly progressiveTaxService: ProgressiveTaxService,
    @InjectRepository(StatutoryScheme)
    private readonly schemeRepository: Repository<StatutoryScheme>,
    @InjectRepository(StatutoryRuleVersion)
    private readonly ruleRepository: Repository<StatutoryRuleVersion>,
    @InjectRepository(StatutoryTaxBand)
    private readonly taxBandRepository: Repository<StatutoryTaxBand>,
  ) {}

  async getApprovedRules(companyId: number, date: string) {
    const schemes = await this.schemeRepository.find({
      where: { companyId, status: 'ACTIVE' },
    });
    const hasPayeScheme = schemes.some(
      (scheme) => scheme.schemeType === StatutorySchemeTypeEnum.PAYE,
    );
    const rules: Array<{
      scheme: StatutoryScheme;
      rule: StatutoryRuleVersion;
      bands: StatutoryTaxBand[];
    }> = [];
    const missingRules: string[] = [];
    if (!hasPayeScheme) missingRules.push('PAYE scheme');
    for (const scheme of schemes) {
      const rule = await this.ruleRepository
        .createQueryBuilder('rule')
        .where('rule.companyId = :companyId', { companyId })
        .andWhere('rule.schemeId = :schemeId', { schemeId: scheme.id })
        .andWhere('rule.status = :status', { status: 'APPROVED' })
        .andWhere('rule.effectiveFrom <= :date', { date })
        .andWhere('(rule.effectiveTo IS NULL OR rule.effectiveTo >= :date)', {
          date,
        })
        .orderBy('rule.effectiveFrom', 'DESC')
        .addOrderBy('rule.versionNumber', 'DESC')
        .getOne();
      if (!rule) {
        missingRules.push(`${scheme.code} effective approved rule`);
        continue;
      }
      const bands = await this.taxBandRepository.find({
        where: { ruleVersionId: rule.id },
        order: { sortOrder: 'ASC' },
      });
      if (
        rule.calculationMethod ===
          PayrollCalculationMethodEnum.PROGRESSIVE_BANDS &&
        bands.length === 0
      ) {
        missingRules.push(`${scheme.code} progressive tax bands`);
        continue;
      }
      rules.push({ scheme, rule, bands });
    }
    if (missingRules.length > 0) {
      throw new ConflictException({
        message:
          'Payroll cannot be calculated until required statutory configuration is complete for the period.',
        code: 'PAYROLL_STATUTORY_CONFIGURATION_INCOMPLETE',
        period_date: date,
        missing: missingRules,
      });
    }
    return rules;
  }

  calculateTax(
    taxableIncome: string,
    rule: StatutoryRuleVersion,
    bands: StatutoryTaxBand[],
  ) {
    if (
      rule.calculationMethod === PayrollCalculationMethodEnum.PROGRESSIVE_BANDS
    ) {
      return this.progressiveTaxService.calculate(taxableIncome, bands);
    }
    if (rule.employeeRate) {
      return PayrollMoney.multiplyPercent(taxableIncome, rule.employeeRate);
    }
    return '0.00';
  }
}

@Injectable()
export class EmployeePayrollCalculationService {
  constructor(
    private readonly configService: ConfigService,
    private readonly prorationService: PayrollProrationService,
    private readonly statutoryService: StatutoryCalculationService,
    private readonly employeeFinancePayrollInstructionService: EmployeeFinancePayrollInstructionService,
    @InjectRepository(EmployeePayrollProfile)
    private readonly profileRepository: Repository<EmployeePayrollProfile>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeeBankAccount)
    private readonly bankRepository: Repository<EmployeeBankAccount>,
    @InjectRepository(EmployeeCompensationVersion)
    private readonly compensationRepository: Repository<EmployeeCompensationVersion>,
    @InjectRepository(PayrollComponent)
    private readonly componentRepository: Repository<PayrollComponent>,
    @InjectRepository(PayrollInput)
    private readonly inputRepository: Repository<PayrollInput>,
    @InjectRepository(AttendanceDailySummary)
    private readonly attendanceRepository: Repository<AttendanceDailySummary>,
    @InjectRepository(PayrollOvertimeRequest)
    private readonly overtimeRequestRepository: Repository<PayrollOvertimeRequest>,
    @InjectRepository(LeaveRequest)
    private readonly leaveRepository: Repository<LeaveRequest>,
    @InjectRepository(PayrollOvertimePolicy)
    private readonly overtimePolicyRepository: Repository<PayrollOvertimePolicy>,
    @InjectRepository(PayrollBonusScheme)
    private readonly bonusSchemeRepository: Repository<PayrollBonusScheme>,
    @InjectRepository(PayrollGroup)
    private readonly groupRepository: Repository<PayrollGroup>,
    @InjectRepository(PayrollGroupAssignment)
    private readonly groupAssignmentRepository: Repository<PayrollGroupAssignment>,
    @InjectRepository(AttendanceHoliday)
    private readonly holidayRepository: Repository<AttendanceHoliday>,
    @InjectRepository(PayrollLeaveRule)
    private readonly leaveRuleRepository: Repository<PayrollLeaveRule>,
    private readonly structureResolver: SalaryStructureResolver,
    @Optional()
    private readonly recoveryService?: PayrollRecoveryService,
    @Optional()
    private readonly attendanceDeductionPolicyService?: PayrollAttendanceDeductionPolicyService,
  ) {}

  /**
   * Classifies everyone employed during the period for this run. ERROR rows
   * are configuration gaps that must be fixed; EXCLUDED rows are deliberate
   * (payroll disabled or on hold); ELIGIBLE rows will be calculated.
   */
  async buildEligibility(
    companyId: number,
    period: PayrollPeriod,
    run: Pick<PayrollRun, 'payrollGroupId'>,
  ) {
    const payrollGroup = run.payrollGroupId
      ? await this.groupRepository.findOne({
          where: { id: run.payrollGroupId, companyId, status: 'ACTIVE' },
        })
      : null;
    const assignedEmployeeIds = payrollGroup
      ? new Set(
          (
            await this.groupAssignmentRepository
              .createQueryBuilder('assignment')
              .where('assignment.companyId = :companyId', { companyId })
              .andWhere('assignment.payrollGroupId = :payrollGroupId', {
                payrollGroupId: payrollGroup.id,
              })
              .andWhere('assignment.status = :status', { status: 'ACTIVE' })
              .andWhere('assignment.effectiveFrom <= :periodEnd', {
                periodEnd: period.endDate,
              })
              .andWhere(
                '(assignment.effectiveTo IS NULL OR assignment.effectiveTo >= :periodStart)',
                { periodStart: period.startDate },
              )
              .getMany()
          ).map((assignment) => assignment.employeeId),
        )
      : new Set<number>();
    const employees = await this.employeeRepository
      .createQueryBuilder('employee')
      .leftJoinAndSelect('employee.primary_branch', 'primary_branch')
      .leftJoinAndSelect('employee.primary_department', 'primary_department')
      .leftJoinAndSelect('employee.cost_center', 'cost_center')
      .where('employee.company_id = :companyId', { companyId })
      .andWhere('employee.hire_date IS NOT NULL')
      .andWhere('employee.hire_date <= :periodEnd', {
        periodEnd: period.endDate,
      })
      .andWhere(
        '(employee.exit_date IS NULL OR employee.exit_date >= :periodStart)',
        { periodStart: period.startDate },
      )
      .andWhere(
        '(employee.employment_status <> :inactiveStatus OR employee.exit_date IS NOT NULL)',
        { inactiveStatus: EmploymentStatusEnum.INACTIVE },
      )
      .orderBy('employee.id', 'ASC')
      .getMany();
    const profiles = employees.length
      ? await this.profileRepository.find({
          where: { companyId, employeeId: In(employees.map((e) => e.id)) },
        })
      : [];
    const profileByEmployee = new Map(
      profiles.map((profile) => [profile.employeeId, profile]),
    );
    const rows: Array<{
      employee_id: number;
      employee_no: string | null;
      employee_name: string;
      hire_date: string | null;
      exit_date: string | null;
      status: 'ELIGIBLE' | 'EXCLUDED' | 'ERROR';
      reason_code: string | null;
      reason: string | null;
      action: string | null;
    }> = [];
    for (const employee of employees) {
      const profile = profileByEmployee.get(employee.id) ?? null;
      const base = {
        employee_id: employee.id,
        employee_no: employee.employee_no ?? null,
        employee_name: [employee.first_name, employee.last_name]
          .filter(Boolean)
          .join(' '),
        hire_date: (employee.hire_date as unknown as string) ?? null,
        exit_date: (employee.exit_date as unknown as string) ?? null,
      };
      if (
        payrollGroup &&
        (!profile ||
          !this.employeeMatchesPayrollGroup(
            employee,
            profile,
            payrollGroup,
            assignedEmployeeIds,
          ))
      ) {
        if (!profile && assignedEmployeeIds.has(employee.id)) {
          rows.push({
            ...base,
            status: 'ERROR',
            reason_code: 'PAYROLL_PROFILE_MISSING',
            reason:
              'Assigned to this payroll group but has no payroll profile.',
            action: 'Create the employee payroll profile.',
          });
        }
        continue;
      }
      if (!profile) {
        rows.push({
          ...base,
          status: 'ERROR',
          reason_code: 'PAYROLL_PROFILE_MISSING',
          reason: 'Employed during this period but has no payroll profile.',
          action:
            'Create the payroll profile, or create it with payroll disabled to exclude the employee deliberately.',
        });
        continue;
      }
      if (!profile.payrollEnabled) {
        rows.push({
          ...base,
          status: 'EXCLUDED',
          reason_code: 'PAYROLL_DISABLED',
          reason: 'Payroll is disabled on the profile.',
          action: null,
        });
        continue;
      }
      if (profile.payrollHold) {
        rows.push({
          ...base,
          status: 'EXCLUDED',
          reason_code: 'PAYROLL_HOLD',
          reason: profile.payrollHoldReason
            ? `Payroll on hold: ${profile.payrollHoldReason}`
            : 'Payroll is on hold.',
          action: 'Release the hold to include the employee.',
        });
        continue;
      }
      const compensation = await this.findCompensation(
        companyId,
        employee.id,
        period,
      );
      if (!compensation) {
        rows.push({
          ...base,
          status: 'ERROR',
          reason_code: 'COMPENSATION_MISSING',
          reason: 'No approved salary is effective in this period.',
          action: 'Assign and approve the employee salary.',
        });
        continue;
      }
      rows.push({
        ...base,
        status: 'ELIGIBLE',
        reason_code: null,
        reason: null,
        action: null,
      });
    }
    return {
      period_id: period.id,
      payroll_group_id: payrollGroup?.id ?? null,
      eligible_count: rows.filter((row) => row.status === 'ELIGIBLE').length,
      excluded_count: rows.filter((row) => row.status === 'EXCLUDED').length,
      error_count: rows.filter((row) => row.status === 'ERROR').length,
      rows,
    };
  }

  private async historicalCorrectionContext(
    companyId: number,
    employeeId: number,
    run: PayrollRun,
  ) {
    const manager = this.employeeRepository.manager;
    const previous: {
      id: number;
      period_id: number;
      context: CorrectionTaxContext | null;
    }[] = await manager.query(
      `SELECT r.id,r.payroll_period_id period_id,e.calculation_snapshot->'correction_tax_context' context
       FROM payroll_runs r JOIN employee_payroll_results e ON e.payroll_run_id=r.id AND e.company_id=r.company_id
       WHERE r.company_id=$1 AND e.employee_id=$2 AND (r.id=$3 OR r.parent_run_id=$3)
       AND r.status IN ('PAID','CLOSED') ORDER BY CASE WHEN r.id=$3 THEN 0 ELSE 1 END,r.calculated_at,r.id`,
      [companyId, employeeId, run.parentRunId],
    );
    const first = previous[0],
      current = previous[previous.length - 1]?.context;
    if (
      first?.id !== run.parentRunId ||
      !current ||
      previous.some((row) => !row.context)
    )
      throw new ConflictException(
        'Historical statutory facts are unavailable for this payroll or a previous correction. Enter independently reviewed statutory differences.',
      );
    const changes: { id: number }[] = await manager.query(
      `SELECT r.id FROM payroll_runs r JOIN employee_payroll_results e ON e.payroll_run_id=r.id AND e.company_id=r.company_id
      WHERE r.company_id=$1 AND e.employee_id=$2 AND r.payroll_period_id=$3 AND r.run_type<>'PARALLEL_TEST'
      AND r.id<>ALL($4::int[]) AND r.status NOT IN ('DRAFT','VALIDATION_FAILED','CANCELLED','REVERSED') LIMIT 1`,
      [
        companyId,
        employeeId,
        first.period_id,
        [run.id, ...previous.map((row) => row.id), ...current.includedRunIds],
      ],
    );
    if (changes.length)
      throw new ConflictException(
        'Another payroll affects this historical tax period. Use independently reviewed statutory differences.',
      );
    return current;
  }

  /** Calculate approved differences while preserving the original paid result. */
  private async calculateCorrectionRun(
    companyId: number,
    period: PayrollPeriod,
    run: PayrollRun,
  ): Promise<CalculatedPayrollEmployee[]> {
    const inputs = await this.inputRepository
      .createQueryBuilder('input')
      .where('input.companyId = :companyId', { companyId })
      .andWhere('input.payrollPeriodId = :periodId', { periodId: period.id })
      .andWhere('input.status = :status', {
        status: PayrollInputStatusEnum.APPROVED,
      })
      .andWhere("input.payload ->> 'correction_of_run_id' = :parent", {
        parent: String(run.parentRunId),
      })
      .andWhere(
        `NOT EXISTS (
        SELECT 1 FROM employee_payroll_results posted
        JOIN payroll_runs previous ON previous.id=posted.payroll_run_id AND previous.company_id=posted.company_id
        WHERE posted.company_id=input.company_id AND posted.employee_id=input.employee_id
          AND previous.parent_run_id=:parentId AND previous.status IN ('PAID','CLOSED')
          AND previous.id<>:currentRun AND posted.input_snapshot->'input_ids' @> jsonb_build_array(input.id)
      )`,
        { currentRun: run.id, parentId: run.parentRunId },
      )
      .andWhere('input.employeeId IS NOT NULL')
      .orderBy('input.employeeId', 'ASC')
      .addOrderBy('input.id', 'ASC')
      .getMany();
    if (inputs.length === 0) {
      throw new ConflictException({
        message:
          'This correction run has no approved correction inputs. Add correction inputs linked to the original run first.',
        code: 'PAYROLL_CORRECTION_INPUTS_MISSING',
      });
    }
    const components = await this.componentRepository.find({
      where: { companyId },
    });
    const componentMap = new Map(components.map((item) => [item.code, item]));
    const byEmployee = new Map<number, PayrollInput[]>();
    for (const input of inputs) {
      const list = byEmployee.get(input.employeeId!) ?? [];
      list.push(input);
      byEmployee.set(input.employeeId!, list);
    }
    const outputs: CalculatedPayrollEmployee[] = [];
    for (const [employeeId, employeeInputs] of byEmployee) {
      const employee = await this.employeeRepository.findOne({
        where: { id: employeeId, company_id: companyId },
        relations: ['primary_branch', 'primary_department', 'cost_center'],
      });
      const profile = await this.profileRepository.findOne({
        where: { companyId, employeeId },
      });
      if (!employee || !profile) {
        throw new ConflictException({
          message:
            'Correction inputs reference an employee without a payroll profile.',
          code: 'PAYROLL_PROFILE_MISSING',
          employee_ids: [employeeId],
        });
      }
      const compensation =
        (await this.findCompensation(companyId, employeeId, period)) ??
        (await this.compensationRepository.findOne({
          where: { companyId, employeeId },
          order: { effectiveFrom: 'DESC' },
        }));
      const bank = profile.primaryBankAccountId
        ? await this.bankRepository.findOne({
            where: { id: profile.primaryBankAccountId },
          })
        : await this.bankRepository.findOne({
            where: { employee_id: employee.id, is_primary: true },
          });
      const previousStatutory = await this.employeeRepository.manager
        .getRepository(EmployeePayrollLineItem)
        .find({
          where: {
            companyId,
            employeeId,
            payrollRunId: run.parentRunId!,
            sourceType: 'STATUTORY',
          },
        });
      const statutoryByCode = new Map(
        previousStatutory.map((line) => [line.componentCode, line]),
      );
      const lineItems: Array<Partial<EmployeePayrollLineItem>> =
        employeeInputs.map((input, index) => {
          const originalStatutory = statutoryByCode.get(input.componentCode);
          if (originalStatutory && !input.payload?.automatic_statutory) {
            const employer = originalStatutory.componentType !== 'DEDUCTION';
            return {
              componentCode: input.componentCode,
              componentName: originalStatutory.componentName,
              componentType: originalStatutory.componentType,
              amount: employer ? '0.00' : input.amount,
              employerAmount: employer ? input.amount : '0.00',
              taxableAmount: '0.00',
              calculationOrder: 900,
              sourceType: 'STATUTORY',
              sourceReference: originalStatutory.sourceReference,
              calculationSnapshot: {
                correction_of_run_id: run.parentRunId,
                input_id: input.id,
                reviewed_difference: true,
                ...(originalStatutory.calculationSnapshot?.taxable_income !==
                undefined
                  ? { taxable_income: '0.00' }
                  : {}),
              },
            };
          }
          const component = componentMap.get(input.componentCode);
          const type =
            component?.componentType ?? PayrollComponentTypeEnum.EARNING;
          const isEarning = [
            PayrollComponentTypeEnum.EARNING,
            PayrollComponentTypeEnum.TAXABLE_BENEFIT,
          ].includes(type);
          return {
            componentCode: input.componentCode,
            componentName: component?.name ?? input.componentCode,
            componentType: type,
            amount: input.amount,
            // Same tax treatment rules as regular inputs.
            taxableAmount: isEarning
              ? this.taxableAmount(input.amount, component)
              : '0.00',
            employerAmount: [
              PayrollComponentTypeEnum.EMPLOYER_CONTRIBUTION,
              PayrollComponentTypeEnum.EMPLOYER_LEVY,
            ].includes(type)
              ? input.amount
              : '0.00',
            calculationOrder: 100 + index,
            sourceType: 'CORRECTION',
            sourceReference: String(input.id),
            calculationSnapshot: {
              correction_of_run_id: run.parentRunId,
              reason: input.payload?.reason ?? null,
            },
          };
        });
      const automatic = employeeInputs.some(
        (input) => input.payload?.automatic_statutory === true,
      );
      let updatedContext: CorrectionTaxContext | undefined;
      let taxableAdjustment: string | undefined;
      let inclusion = componentMap;
      if (automatic) {
        if (
          !employeeInputs.every(
            (input) => input.payload?.automatic_statutory === true,
          )
        )
          throw new ConflictException(
            'Choose one statutory treatment per employee in a correction run.',
          );
        const context = await this.historicalCorrectionContext(
          companyId,
          employeeId,
          run,
        );
        const delta = correctionTaxDelta(
          context,
          lineItems,
          (amount, rule, bands) =>
            this.statutoryService.calculateTax(amount, rule, bands),
        );
        updatedContext = delta.context;
        taxableAdjustment = delta.taxableDelta;
        lineItems.push(...delta.statutory);
        inclusion = new Map(Object.entries(context.components)) as Map<
          string,
          PayrollComponent
        >;
      }
      snapshotComponentInclusion(lineItems, inclusion);
      const {
        gross,
        deductions,
        taxable,
        employerContributions,
        employerCost,
        netPay,
      } = payrollLineTotals(lineItems);
      const errors: Record<string, unknown>[] = [];
      if (PayrollMoney.toCents(netPay) < 0n) {
        errors.push({
          code: 'NEGATIVE_NET_PAY',
          severity: 'BLOCKER',
          net_pay: netPay,
          hint: 'Recover overpayments through an overpayment recovery, not a negative correction run.',
        });
      }
      if (!bank) {
        errors.push({ code: 'MISSING_BANK_ACCOUNT', severity: 'BLOCKER' });
      } else if (bank.verification_status !== 'VERIFIED') {
        errors.push({ code: 'BANK_ACCOUNT_NOT_VERIFIED', severity: 'BLOCKER' });
      }
      const calculationSnapshot = {
        period: period.periodCode,
        mode: 'CORRECTION',
        correction_of_run_id: run.parentRunId,
        statutory_mode: automatic ? 'HISTORICAL_DIFFERENCE' : 'EXPLICIT_INPUTS',
        ...(updatedContext
          ? {
              correction_tax_context: updatedContext,
              taxable_income_for_paye: taxableAdjustment,
            }
          : {}),
        line_count: lineItems.length,
      };
      const inputSnapshot = { input_ids: employeeInputs.map((i) => i.id) };
      const calculationHash = hashSnapshot({
        employee_id: employee.id,
        gross,
        deductions,
        netPay,
        calculationSnapshot,
        inputSnapshot,
        lineItems,
      });
      outputs.push({
        employee,
        profile,
        compensation: compensation as EmployeeCompensationVersion,
        bank,
        lineItems,
        deductionShortfalls: [],
        result: {
          status:
            errors.length > 0
              ? EmployeePayrollResultStatusEnum.ERROR
              : EmployeePayrollResultStatusEnum.CALCULATED,
          employeeSnapshot: this.employeeSnapshot(employee),
          compensationSnapshot: compensation ? { ...compensation } : {},
          bankAccountSnapshot: bank ? this.bankSnapshot(bank) : null,
          statutorySnapshot: { mode: 'EXPLICIT_INPUTS' },
          inputSnapshot,
          calculationSnapshot,
          grossPay: gross,
          taxablePay: taxable,
          employeeDeductions: deductions,
          employerContributions,
          netPay,
          employerCost,
          calculationHash,
          warnings: [],
          errors,
        },
      });
    }
    return outputs;
  }

  async calculateRun(
    companyId: number,
    period: PayrollPeriod,
    run: PayrollRun,
  ) {
    if (run.runType === PayrollRunTypeEnum.ADJUSTMENT && run.parentRunId) {
      return this.calculateCorrectionRun(companyId, period, run);
    }
    const payrollGroup = run.payrollGroupId
      ? await this.groupRepository.findOne({
          where: { id: run.payrollGroupId, companyId, status: 'ACTIVE' },
        })
      : null;
    const assignedEmployeeIds = payrollGroup
      ? new Set(
          (
            await this.groupAssignmentRepository
              .createQueryBuilder('assignment')
              .where('assignment.companyId = :companyId', { companyId })
              .andWhere('assignment.payrollGroupId = :payrollGroupId', {
                payrollGroupId: payrollGroup.id,
              })
              .andWhere('assignment.status = :status', { status: 'ACTIVE' })
              .andWhere('assignment.effectiveFrom <= :periodEnd', {
                periodEnd: period.endDate,
              })
              .andWhere(
                '(assignment.effectiveTo IS NULL OR assignment.effectiveTo >= :periodStart)',
                { periodStart: period.startDate },
              )
              .getMany()
          ).map((assignment) => assignment.employeeId),
        )
      : new Set<number>();
    const profiles = await this.profileRepository.find({
      where: { companyId, payrollEnabled: true, payrollHold: false },
      order: { employeeId: 'ASC' },
    });
    const components = await this.componentRepository.find({
      where: { companyId, status: 'ACTIVE' },
      order: { calculationOrder: 'ASC', code: 'ASC' },
    });
    const componentMap = new Map(components.map((item) => [item.code, item]));
    const rules = await this.statutoryService.getApprovedRules(
      companyId,
      period.endDate,
    );
    const companyEmployeeCount = await this.employeeRepository
      .createQueryBuilder('employee')
      .where('employee.company_id = :companyId', { companyId })
      .andWhere('employee.employment_status IN (:...statuses)', {
        statuses: [
          EmploymentStatusEnum.ACTIVE,
          EmploymentStatusEnum.SUSPENDED,
          EmploymentStatusEnum.INACTIVE,
          EmploymentStatusEnum.RESIGNED,
          EmploymentStatusEnum.TERMINATED,
          EmploymentStatusEnum.RETIRED,
          EmploymentStatusEnum.EXITED,
        ],
      })
      .andWhere(
        '(employee.employment_status <> :inactiveStatus OR employee.exit_date IS NOT NULL)',
        { inactiveStatus: EmploymentStatusEnum.INACTIVE },
      )
      .andWhere('employee.hire_date IS NOT NULL')
      .andWhere('employee.hire_date <= :periodEnd', {
        periodEnd: period.endDate,
      })
      .andWhere(
        '(employee.exit_date IS NULL OR employee.exit_date >= :periodStart)',
        {
          periodStart: period.startDate,
        },
      )
      .getCount();

    const structureCache = new Map<
      string,
      Promise<ResolvedSalaryStructure | null>
    >();
    const outputs: CalculatedPayrollEmployee[] = [];
    const missingCompensationEmployeeIds: number[] = [];
    for (const profile of profiles) {
      const employee = await this.employeeRepository.findOne({
        where: { id: profile.employeeId, company_id: companyId },
        relations: ['primary_branch', 'primary_department', 'cost_center'],
      });
      if (!employee) continue;
      if (
        payrollGroup &&
        !this.employeeMatchesPayrollGroup(
          employee,
          profile,
          payrollGroup,
          assignedEmployeeIds,
        )
      ) {
        continue;
      }
      const compensation = await this.findCompensation(
        companyId,
        employee.id,
        period,
      );
      if (!compensation) {
        missingCompensationEmployeeIds.push(employee.id);
        continue;
      }

      const result = await this.calculateEmployee({
        companyId,
        period,
        run,
        employee,
        profile,
        compensation,
        compensationVersions: await this.findCompensationVersions(
          companyId,
          employee.id,
          period,
        ),
        components,
        componentMap,
        rules,
        companyEmployeeCount,
        structureCache,
      });
      // Inputs-only runs pay only employees with an approved item.
      if (
        SUPPLEMENTAL_RUN_TYPES.includes(run.runType) &&
        !result.lineItems.some(
          (line) =>
            line.sourceType !== 'STATUTORY' &&
            PayrollMoney.toCents(line.amount ?? '0') > 0n,
        )
      ) {
        continue;
      }
      outputs.push(result);
    }
    if (
      [PayrollRunTypeEnum.REGULAR, PayrollRunTypeEnum.PARALLEL_TEST].includes(
        run.runType,
      )
    ) {
      const eligibility = await this.buildEligibility(companyId, period, run);
      const missingProfiles = eligibility.rows.filter(
        (row) => row.reason_code === 'PAYROLL_PROFILE_MISSING',
      );
      if (missingProfiles.length > 0) {
        throw new ConflictException({
          message:
            'Payroll cannot be processed because employees employed in this period have no payroll profile. Create their profiles, or create a disabled profile to exclude them deliberately.',
          code: 'PAYROLL_PROFILE_MISSING',
          employee_ids: missingProfiles.map((row) => row.employee_id),
        });
      }
    }
    if (missingCompensationEmployeeIds.length > 0) {
      throw new ConflictException({
        message:
          'Payroll cannot be processed because enabled employees are missing effective approved compensation for this period.',
        code: 'PAYROLL_COMPENSATION_MISSING',
        employee_ids: missingCompensationEmployeeIds,
      });
    }
    if (outputs.length === 0) {
      throw new ConflictException({
        message:
          'Payroll cannot be processed because no eligible employees matched this run.',
        code: 'PAYROLL_NO_ELIGIBLE_EMPLOYEES',
      });
    }
    return outputs;
  }

  private employeeMatchesPayrollGroup(
    employee: Employee,
    profile: EmployeePayrollProfile,
    group: PayrollGroup,
    assignedEmployeeIds: Set<number>,
  ) {
    if (assignedEmployeeIds.has(employee.id)) return true;
    const hasGroupFilters = Boolean(
      group.branchId ||
      group.departmentId ||
      group.employmentType ||
      group.employeeCategory,
    );
    if (!hasGroupFilters && assignedEmployeeIds.size > 0) return false;
    if (group.branchId && employee.primary_branch_id !== group.branchId) {
      return false;
    }
    if (
      group.departmentId &&
      employee.primary_department_id !== group.departmentId
    ) {
      return false;
    }
    if (
      group.employmentType &&
      String(employee.employment_type ?? '').toUpperCase() !==
        group.employmentType.toUpperCase()
    ) {
      return false;
    }
    if (
      group.employeeCategory &&
      ![
        employee.employment_type,
        employee.employment_status,
        profile.employmentTaxCategory,
        profile.taxResidencyCode,
      ]
        .filter(Boolean)
        .map((value) => String(value).toUpperCase())
        .includes(group.employeeCategory.toUpperCase())
    ) {
      return false;
    }
    if (
      group.frequency &&
      profile.payFrequency &&
      group.frequency.toUpperCase() !== profile.payFrequency.toUpperCase()
    ) {
      return false;
    }
    return true;
  }

  private async calculateEmployee(args: {
    companyId: number;
    period: PayrollPeriod;
    run: PayrollRun;
    employee: Employee;
    profile: EmployeePayrollProfile;
    compensation: EmployeeCompensationVersion;
    /** All compensation versions overlapping the period (mid-period split). */
    compensationVersions?: EmployeeCompensationVersion[];
    components: PayrollComponent[];
    componentMap: Map<string, PayrollComponent>;
    rules: Array<{
      scheme: StatutoryScheme;
      rule: StatutoryRuleVersion;
      bands: StatutoryTaxBand[];
    }>;
    companyEmployeeCount: number;
    structureCache?: Map<string, Promise<ResolvedSalaryStructure | null>>;
  }) {
    const { companyId, period, employee, profile, compensation } = args;
    const prorationArgs = {
      periodStart: period.startDate,
      periodEnd: period.endDate,
      hireDate: employee.hire_date,
      exitDate: employee.exit_date,
      compensationEffectiveFrom: compensation.effectiveFrom,
      method: this.configService.get<string>(
        'PAYROLL_DEFAULT_PRORATION_METHOD',
        'CALENDAR_DAYS',
      ),
    };
    const isSupplementalRun = SUPPLEMENTAL_RUN_TYPES.includes(args.run.runType);
    const factor = this.prorationService.calculateFactor(prorationArgs);
    const prorationRatio = this.prorationService.calculateRatio(prorationArgs);
    // Every compensation version covering part of the period is paid for its
    // own days (e.g. an increment effective on the 16th).
    const salarySegments = buildSalarySegments({
      versions: args.compensationVersions?.length
        ? args.compensationVersions
        : [compensation],
      periodStart: period.startDate,
      periodEnd: period.endDate,
      hireDate: employee.hire_date,
      exitDate: employee.exit_date,
      method: prorationArgs.method,
    });
    const isSplitSalary = salarySegments.length > 1;
    const basicPay = isSplitSalary
      ? PayrollMoney.add(
          ...salarySegments.map((segment) =>
            PayrollMoney.multiplyRatio(
              segment.compensation.baseSalary,
              segment.numerator,
              segment.denominator,
            ),
          ),
        )
      : PayrollMoney.multiplyRatio(
          compensation.baseSalary,
          prorationRatio.numerator,
          prorationRatio.denominator,
        );
    const salarySegmentSnapshot = salarySegments.map((segment) => ({
      compensation_id: segment.compensation.id,
      base_salary: segment.compensation.baseSalary,
      start: segment.start,
      end: segment.end,
      days: segment.days,
      numerator: segment.numerator,
      denominator: segment.denominator,
    }));
    const bank = profile.primaryBankAccountId
      ? await this.bankRepository.findOne({
          where: { id: profile.primaryBankAccountId },
        })
      : await this.bankRepository.findOne({
          where: { employee_id: employee.id, is_primary: true },
        });
    const inputs = await this.inputRepository
      .createQueryBuilder('input')
      .where('input.companyId = :companyId', { companyId })
      .andWhere('input.payrollPeriodId = :payrollPeriodId', {
        payrollPeriodId: period.id,
      })
      .andWhere('input.status = :status', {
        status: PayrollInputStatusEnum.APPROVED,
      })
      // Correction inputs belong to their correction run only.
      .andWhere(
        "(input.payload IS NULL OR NOT (input.payload ? 'correction_of_run_id'))",
      )
      // Each run type pays only the inputs targeted at it; untargeted inputs
      // belong to the regular run.
      .andWhere(
        isSupplementalRun
          ? "input.payload ->> 'target_run_type' = :runType"
          : "(input.payload IS NULL OR COALESCE(input.payload ->> 'target_run_type', 'REGULAR') = 'REGULAR')",
        { runType: args.run.runType },
      )
      .andWhere(
        '(input.employeeId = :employeeId OR input.employeeId IS NULL)',
        {
          employeeId: employee.id,
        },
      )
      .getMany();
    const parallelTest = args.run.runType === PayrollRunTypeEnum.PARALLEL_TEST;
    const financeInstructions = isSupplementalRun
      ? []
      : parallelTest
        ? await this.employeeFinancePayrollInstructionService.generateForPeriod(
            companyId,
            period.id,
            employee.id,
          )
        : await this.employeeFinancePayrollInstructionService.reserveForPayrollRun(
            companyId,
            period.id,
            args.run.id,
            employee.id,
          );

    const overtimePolicy = await this.activeOvertimePolicy(
      companyId,
      period.endDate,
    );
    const attendanceSummary = await this.summarizeAttendance(
      companyId,
      employee.id,
      period,
    );
    const leaveSummary = await this.summarizeLeave(
      companyId,
      employee.id,
      period,
    );
    // Unpaid leave is charged at the salary in force on the leave days, only
    // inside the employment window, with the configured proration divisor,
    // and never more than the basic pay actually earned.
    const unpaidLeave = valueUnpaidLeave(
      salarySegments,
      leaveSummary.unpaidSpans,
      isSupplementalRun ? '0.00' : basicPay,
    );
    const earnedBasic = PayrollMoney.fromCents(
      PayrollMoney.toCents(basicPay) -
        PayrollMoney.toCents(unpaidLeave.basicReduction),
    );
    const leaveWithoutPayDays = unpaidLeave.days;
    const lwpDeduction = unpaidLeave.deduction;

    // Supplementary, bonus and off-cycle runs never pay basic salary
    // automatically; only their approved inputs and bonus schemes.
    const lineItems: Array<Partial<EmployeePayrollLineItem>> = isSupplementalRun
      ? []
      : [
          {
            componentCode: 'BASIC',
            componentName: 'Basic salary',
            componentType: PayrollComponentTypeEnum.EARNING,
            amount: earnedBasic,
            taxableAmount: earnedBasic,
            employerAmount: '0.00',
            calculationOrder: 1,
            sourceType: 'COMPENSATION',
            sourceReference: String(compensation.id),
            calculationSnapshot: {
              factor,
              base_salary: compensation.baseSalary,
              ...(PayrollMoney.toCents(unpaidLeave.basicReduction) > 0n
                ? {
                    basic_before_unpaid_leave: basicPay,
                    unpaid_leave_reduction: unpaidLeave.basicReduction,
                  }
                : {}),
              ...(isSplitSalary
                ? { salary_segments: salarySegmentSnapshot }
                : {}),
            },
          },
        ];

    const structureWarnings: Array<Record<string, unknown>> = [];
    let structureSnapshot: Record<string, unknown> | null = null;
    // One pass per salary segment; a single-version period keeps the original
    // proration and structure date exactly.
    const structurePasses = isSupplementalRun
      ? []
      : isSplitSalary
        ? salarySegments.map((segment) => ({
            compensation: segment.compensation,
            proration: {
              numerator: segment.numerator,
              denominator: segment.denominator,
            },
            structureDate: segment.end,
            window: { start: segment.start, end: segment.end },
            unproratedShare: {
              numerator: segment.days,
              denominator: salarySegments.reduce((sum, s) => sum + s.days, 0),
            },
          }))
        : [
            {
              compensation,
              proration: prorationRatio,
              window: {
                start: salarySegments[0]?.start ?? period.startDate,
                end: salarySegments[0]?.end ?? period.endDate,
              },
              unproratedShare: undefined,
              structureDate: [
                period.endDate,
                compensation.effectiveTo,
                employee.exit_date,
              ]
                .filter((value): value is string => Boolean(value))
                .sort()[0],
            },
          ];
    const replacedComponentCodes = new Set(
      // An approved input for the employee replaces the recurring amount
      // for this period instead of being paid on top of it.
      inputs
        .filter((input) => input.employeeId === employee.id)
        .map((input) => input.componentCode),
    );
    const replacementAmounts = new Map<string, string>();
    for (const input of inputs.filter(
      (item) => item.employeeId === employee.id,
    ))
      replacementAmounts.set(
        input.componentCode,
        PayrollMoney.add(
          replacementAmounts.get(input.componentCode),
          input.amount,
        ),
      );
    const mergedStructureLines = new Map<
      string,
      Partial<EmployeePayrollLineItem>
    >();
    const structureSnapshots: Record<string, unknown>[] = [];
    for (const pass of structurePasses) {
      const passCompensation = pass.compensation;
      if (!passCompensation.salaryStructureCode) continue;
      const structureDate = pass.structureDate;
      const cacheKey = `${passCompensation.salaryStructureCode}|${structureDate}`;
      let pending = args.structureCache?.get(cacheKey);
      if (!pending) {
        pending = this.structureResolver.resolve(
          companyId,
          passCompensation.salaryStructureCode,
          structureDate,
        );
        args.structureCache?.set(cacheKey, pending);
      }
      const resolved = await pending;
      if (!resolved) {
        structureWarnings.push({
          code: 'SALARY_STRUCTURE_NOT_EFFECTIVE',
          salary_structure_code: passCompensation.salaryStructureCode,
          on_date: structureDate,
        });
        continue;
      }
      const built = buildSalaryStructureLines({
        structure: resolved.structure,
        structureComponents: resolved.lines,
        componentsById: resolved.componentsById,
        baseSalary: passCompensation.baseSalary,
        overrides: passCompensation.componentOverrides,
        proration: pass.proration,
        replacedComponentCodes,
        replacementAmounts,
        employee,
        window: pass.window,
        unproratedShare: pass.unproratedShare,
      });
      for (const line of built.lines) {
        const existing = mergedStructureLines.get(line.componentCode);
        if (!existing) {
          mergedStructureLines.set(
            line.componentCode,
            isSplitSalary
              ? {
                  ...line,
                  calculationSnapshot: {
                    ...line.calculationSnapshot,
                    salary_segments: [
                      {
                        compensation_id: passCompensation.id,
                        amount: line.amount,
                        start: structureDate,
                      },
                    ],
                  },
                }
              : line,
          );
          continue;
        }
        existing.amount = PayrollMoney.add(existing.amount, line.amount);
        existing.taxableAmount = PayrollMoney.add(
          existing.taxableAmount,
          line.taxableAmount,
        );
        existing.employerAmount = PayrollMoney.add(
          existing.employerAmount,
          line.employerAmount,
        );
        const snapshot = existing.calculationSnapshot ?? {};
        (snapshot.salary_segments as unknown[]).push({
          compensation_id: passCompensation.id,
          amount: line.amount,
          start: structureDate,
        });
      }
      if (resolved.structure.currency !== passCompensation.currency) {
        structureWarnings.push({
          code: 'SALARY_STRUCTURE_CURRENCY_MISMATCH',
          salary_structure_code: resolved.structure.code,
          structure_currency: resolved.structure.currency,
          compensation_currency: passCompensation.currency,
        });
      }
      structureSnapshots.push({
        id: resolved.structure.id,
        code: resolved.structure.code,
        version_number: resolved.structure.versionNumber,
        line_count: built.lines.length,
        skipped: built.skipped,
        compensation_id: passCompensation.id,
      });
    }
    lineItems.push(...mergedStructureLines.values());
    if (structureSnapshots.length === 1) {
      const single = { ...structureSnapshots[0] };
      delete single.compensation_id;
      structureSnapshot = single;
    } else if (structureSnapshots.length > 1) {
      structureSnapshot = { segments: structureSnapshots };
    }

    // Attendance deductions apply only from an ACTIVE (approved, legally
    // reviewed) policy; with none, attendance is recorded but pay is unchanged.
    const attendanceDeductionPolicy =
      this.attendanceDeductionPolicyService && !isSupplementalRun
        ? await this.attendanceDeductionPolicyService.activeFor(
            companyId,
            period.startDate,
            period.endDate,
          )
        : null;
    if (attendanceDeductionPolicy) {
      const attendanceDays = await this.attendanceRepository
        .createQueryBuilder('summary')
        .where('summary.companyId = :companyId', { companyId })
        .andWhere('summary.employeeId = :employeeId', {
          employeeId: employee.id,
        })
        .andWhere('summary.attendanceDate BETWEEN :start AND :end', {
          start: period.startDate,
          end: period.endDate,
        })
        .getMany();
      const attendanceLines = calculateAttendanceDeductions({
        employeeId: employee.id,
        rules: attendanceDeductionPolicy.rules,
        days: attendanceDays.map((item) => ({
          attendanceDate: String(item.attendanceDate),
          attendanceStatus: String(item.attendanceStatus),
          lateMinutes: Number(item.lateMinutes ?? 0),
          earlyDepartureMinutes: Number(item.earlyDepartureMinutes ?? 0),
          finalizedAt: item.finalizedAt ?? null,
        })),
        leaveSpans: leaveSummary.leaveSpans,
        segments: salarySegments,
        basicPay: PayrollMoney.add(
          basicPay,
          PayrollMoney.fromCents(-PayrollMoney.toCents(unpaidLeave.total)),
        ),
      });
      for (const line of attendanceLines) {
        lineItems.push({
          componentCode: line.code,
          componentName: line.name,
          componentType: PayrollComponentTypeEnum.DEDUCTION,
          amount: line.amount,
          taxableAmount: '0.00',
          employerAmount: '0.00',
          calculationOrder: 21,
          sourceType: 'ATTENDANCE_DEDUCTION',
          sourceReference: String(attendanceDeductionPolicy.id),
          calculationSnapshot: {
            policy_id: attendanceDeductionPolicy.id,
            legal_review_reference:
              attendanceDeductionPolicy.legalReviewReference,
            days: line.days,
            dates: line.dates,
          },
        });
      }
    }
    if (PayrollMoney.toCents(lwpDeduction) > 0n) {
      lineItems.push({
        componentCode: 'LWP',
        componentName: 'Leave without pay',
        componentType: PayrollComponentTypeEnum.DEDUCTION,
        amount: lwpDeduction,
        taxableAmount: '0.00',
        employerAmount: '0.00',
        calculationOrder: 20,
        sourceType: 'LEAVE',
        sourceReference: `${employee.id}:${period.id}`,
        calculationSnapshot: {
          period_code: period.periodCode,
          leave_request_ids: leaveSummary.leaveRequestIds,
          paid_days: leaveSummary.paidDays,
          unpaid_days: leaveSummary.unpaidDays,
          paid_equivalent_days: leaveSummary.paidEquivalentDays,
          unpaid_equivalent_days: leaveSummary.unpaidEquivalentDays,
          leave_without_pay_days: leaveWithoutPayDays,
          by_type: leaveSummary.byType,
          policy_breakdown: leaveSummary.policyBreakdown,
        },
      });
    }

    if (
      !isSupplementalRun &&
      overtimePolicy &&
      attendanceSummary.payableOvertimeMinutes > 0 &&
      attendanceSummary.payableOvertimeMinutes >= overtimePolicy.minimumMinutes
    ) {
      const payableOvertime = {
        regular: attendanceSummary.regularOvertimeMinutes,
        weekend: attendanceSummary.weekendOvertimeMinutes,
        holiday: attendanceSummary.holidayOvertimeMinutes,
        total: attendanceSummary.payableOvertimeMinutes,
        pending: attendanceSummary.pendingOvertimeApprovalMinutes,
      };
      const configuredWorkDays = Number(
        overtimePolicy.configuration?.working_days_per_month ??
          this.configService.get<number>('PAYROLL_DEFAULT_WORKING_DAYS', 26),
      );
      const configuredWorkHours = Number(
        overtimePolicy.configuration?.working_hours_per_day ??
          this.configService.get<number>('PAYROLL_DEFAULT_WORKING_HOURS', 8),
      );
      const hourlyRate = PayrollMoney.multiplyRatio(
        compensation.baseSalary,
        1,
        Math.max(1, configuredWorkDays * configuredWorkHours),
      );
      const regularBase = PayrollMoney.multiplyRatio(
        hourlyRate,
        payableOvertime.regular,
        60,
      );
      const weekendBase = PayrollMoney.multiplyRatio(
        hourlyRate,
        payableOvertime.weekend,
        60,
      );
      const holidayBase = PayrollMoney.multiplyRatio(
        hourlyRate,
        payableOvertime.holiday,
        60,
      );
      const overtimeAmount = PayrollMoney.add(
        PayrollMoney.multiplyFactor(
          regularBase,
          overtimePolicy.regularMultiplier,
        ),
        PayrollMoney.multiplyFactor(
          weekendBase,
          overtimePolicy.weekendMultiplier,
        ),
        PayrollMoney.multiplyFactor(
          holidayBase,
          overtimePolicy.holidayMultiplier,
        ),
      );
      if (PayrollMoney.toCents(overtimeAmount) > 0n) {
        lineItems.push({
          componentCode: overtimePolicy.componentCode,
          componentName: overtimePolicy.name,
          componentType: PayrollComponentTypeEnum.EARNING,
          amount: overtimeAmount,
          taxableAmount: overtimeAmount,
          employerAmount: '0.00',
          calculationOrder: 30,
          sourceType: 'ATTENDANCE_OVERTIME',
          sourceReference: `${employee.id}:${period.id}`,
          calculationSnapshot: {
            overtime_minutes: payableOvertime.total,
            calculated_overtime_minutes: attendanceSummary.overtimeMinutes,
            approved_overtime_minutes:
              attendanceSummary.approvedOvertimeMinutes,
            payable_overtime_minutes: payableOvertime.total,
            regular_minutes: payableOvertime.regular,
            weekend_minutes: payableOvertime.weekend,
            holiday_minutes: payableOvertime.holiday,
            pending_approval_minutes: payableOvertime.pending,
            hourly_rate: hourlyRate,
            multipliers: {
              regular: overtimePolicy.regularMultiplier,
              weekend: overtimePolicy.weekendMultiplier,
              holiday: overtimePolicy.holidayMultiplier,
            },
            policy_id: overtimePolicy.id,
          },
        });
      }
    }

    const bonusLines = await this.calculateBonusSchemeLines({
      companyId,
      period,
      run: args.run,
      employee,
      compensation,
      inputs,
      componentMap: args.componentMap,
      basicPay,
      existingComponentCodes: new Set(
        lineItems.map((line) => line.componentCode).filter(Boolean) as string[],
      ),
    });
    lineItems.push(...bonusLines);

    const arrearsLine = await this.calculateArrearsLine({
      companyId,
      period,
      run: args.run,
      employee,
      compensation,
    });
    if (arrearsLine) lineItems.push(arrearsLine);

    for (const input of inputs) {
      const component = args.componentMap.get(input.componentCode);
      const componentType =
        component?.componentType ?? PayrollComponentTypeEnum.EARNING;
      const taxableAmount = [
        PayrollComponentTypeEnum.EARNING,
        PayrollComponentTypeEnum.TAXABLE_BENEFIT,
        PayrollComponentTypeEnum.REIMBURSEMENT,
      ].includes(componentType)
        ? this.taxableAmount(input.amount, component)
        : '0.00';
      lineItems.push({
        componentCode: input.componentCode,
        componentName: component?.name ?? input.componentCode,
        componentType,
        amount: input.amount,
        taxableAmount,
        employerAmount:
          componentType === PayrollComponentTypeEnum.EMPLOYER_CONTRIBUTION ||
          componentType === PayrollComponentTypeEnum.EMPLOYER_LEVY
            ? input.amount
            : '0.00',
        calculationOrder: component?.calculationOrder ?? 100,
        sourceType: input.sourceModule,
        sourceReference: input.sourceReference ?? String(input.id),
        calculationSnapshot: { ...(input.payload ?? {}), input_id: input.id },
      });
    }

    const pensionableGross = this.sumLines(lineItems, (item) => {
      const component = args.componentMap.get(item.componentCode!);
      return (
        item.componentType === 'EARNING' && (component?.pensionable ?? true)
      );
    });
    const grossEmoluments = this.sumLines(
      lineItems,
      (item) =>
        item.componentType === String(PayrollComponentTypeEnum.EARNING) ||
        item.componentType === String(PayrollComponentTypeEnum.TAXABLE_BENEFIT),
    );
    const wcfGross = this.sumLines(lineItems, (item) => {
      if (
        String(item.componentType) !== String(PayrollComponentTypeEnum.EARNING)
      ) {
        return false;
      }
      const component = args.componentMap.get(item.componentCode!);
      return (
        item.componentCode?.toUpperCase() === 'BASIC' ||
        (component?.frequency === PayrollComponentFrequencyEnum.RECURRING &&
          component.calculationMethod ===
            PayrollCalculationMethodEnum.FIXED_AMOUNT)
      );
    });
    const healthGross = this.sumLines(lineItems, (item) => {
      const component = args.componentMap.get(item.componentCode!);
      return (
        String(item.componentType) === 'EARNING' &&
        (component?.healthInsuranceApplicable ?? false)
      );
    });

    let pretaxDeductions = '0.00';
    const contributionHistory: ContributionBasis[] = [];
    const membershipErrors: Record<string, unknown>[] = [];
    const selectedSchemes = new Map<
      StatutorySchemeTypeEnum,
      string | undefined
    >();
    for (const [type, memberCode] of [
      [StatutorySchemeTypeEnum.PENSION, profile.socialSecuritySchemeCode],
      [
        StatutorySchemeTypeEnum.HEALTH_INSURANCE,
        profile.healthInsuranceSchemeCode,
      ],
    ] as const) {
      const choices = args.rules.filter(
        (item) => item.scheme.schemeType === type,
      );
      const assigned = memberCode?.trim().toUpperCase();
      const selected =
        assigned ??
        (choices.length === 1
          ? choices[0].scheme.code.toUpperCase()
          : undefined);
      if (
        (assigned &&
          !choices.some(
            (item) => item.scheme.code.toUpperCase() === assigned,
          )) ||
        (!assigned && choices.length > 1)
      )
        membershipErrors.push({
          code: 'STATUTORY_SCHEME_MEMBERSHIP_REQUIRED',
          severity: 'BLOCKER',
          scheme_type: type,
          assigned_code: assigned ?? null,
        });
      selectedSchemes.set(type, selected);
    }
    for (const statutory of args.rules) {
      if (
        statutory.scheme.schemeType !== StatutorySchemeTypeEnum.PENSION &&
        statutory.scheme.schemeType !==
          StatutorySchemeTypeEnum.HEALTH_INSURANCE &&
        statutory.scheme.schemeType !== StatutorySchemeTypeEnum.EMPLOYER_LEVY
      ) {
        continue;
      }
      const configuration = statutory.rule.configuration ?? {};
      const schemeCode = statutory.scheme.code.toUpperCase();
      if (
        selectedSchemes.has(statutory.scheme.schemeType) &&
        selectedSchemes.get(statutory.scheme.schemeType) !== schemeCode
      )
        continue;
      if (
        statutory.scheme.schemeType === StatutorySchemeTypeEnum.EMPLOYER_LEVY
      ) {
        const threshold = Number(
          configuration['employeeCountThreshold'] ??
            (schemeCode === 'SDL' ? 10 : 0),
        );
        if (
          configuration['employerExempt'] === true ||
          (Number.isFinite(threshold) &&
            threshold > 0 &&
            args.companyEmployeeCount < threshold)
        ) {
          continue;
        }
      }
      const configuredBasis = configuration['basis'];
      const basisCode = (
        typeof configuredBasis === 'string'
          ? configuredBasis
          : schemeCode === 'SDL'
            ? 'GROSS_EMOLUMENTS'
            : schemeCode === 'WCF'
              ? 'BASIC_PLUS_REGULAR_FIXED_ALLOWANCES'
              : statutory.scheme.schemeType ===
                  StatutorySchemeTypeEnum.HEALTH_INSURANCE
                ? 'HEALTH_INSURANCE_GROSS'
                : 'PENSIONABLE_GROSS'
      ).toUpperCase();
      const rawBasis =
        basisCode === 'GROSS_EMOLUMENTS'
          ? grossEmoluments
          : basisCode === 'BASIC_PLUS_REGULAR_FIXED_ALLOWANCES'
            ? wcfGross
            : basisCode === 'HEALTH_INSURANCE_GROSS'
              ? healthGross
              : pensionableGross;
      const basis = contributionBasis(
        rawBasis,
        statutory.rule.minimumBasis,
        statutory.rule.maximumBasis,
      );
      contributionHistory.push({
        id: statutory.rule.id,
        code: statutory.scheme.code,
        name: statutory.scheme.name,
        levy:
          statutory.scheme.schemeType === StatutorySchemeTypeEnum.EMPLOYER_LEVY,
        basisCode,
        raw: rawBasis,
        minimum: statutory.rule.minimumBasis,
        maximum: statutory.rule.maximumBasis,
        employeeRate: statutory.rule.employeeRate,
        employerRate: statutory.rule.employerRate,
        pretax: statutory.rule.deductEmployeeBeforeTax,
      });
      const employeeAmount = statutory.rule.employeeRate
        ? PayrollMoney.multiplyPercent(basis, statutory.rule.employeeRate)
        : '0.00';
      const employerAmount = statutory.rule.employerRate
        ? PayrollMoney.multiplyPercent(basis, statutory.rule.employerRate)
        : '0.00';
      if (PayrollMoney.toCents(employeeAmount) > 0n) {
        lineItems.push({
          componentCode: `${statutory.scheme.code}_EE`,
          componentName: `${statutory.scheme.name} employee`,
          componentType: PayrollComponentTypeEnum.DEDUCTION,
          amount: employeeAmount,
          taxableAmount: '0.00',
          employerAmount: '0.00',
          calculationOrder: 500,
          sourceType: 'STATUTORY',
          sourceReference: String(statutory.rule.id),
          calculationSnapshot: {
            basis,
            basis_code: basisCode,
            rate: statutory.rule.employeeRate,
          },
        });
        if (statutory.rule.deductEmployeeBeforeTax) {
          pretaxDeductions = PayrollMoney.add(pretaxDeductions, employeeAmount);
        }
      }
      if (PayrollMoney.toCents(employerAmount) > 0n) {
        lineItems.push({
          componentCode: `${statutory.scheme.code}_ER`,
          componentName: `${statutory.scheme.name} employer`,
          componentType:
            statutory.scheme.schemeType ===
            StatutorySchemeTypeEnum.EMPLOYER_LEVY
              ? PayrollComponentTypeEnum.EMPLOYER_LEVY
              : PayrollComponentTypeEnum.EMPLOYER_CONTRIBUTION,
          amount: '0.00',
          taxableAmount: '0.00',
          employerAmount,
          calculationOrder: 510,
          sourceType: 'STATUTORY',
          sourceReference: String(statutory.rule.id),
          calculationSnapshot: {
            basis,
            basis_code: basisCode,
            rate: statutory.rule.employerRate,
            ...(statutory.scheme.schemeType ===
            StatutorySchemeTypeEnum.EMPLOYER_LEVY
              ? { company_employee_count: args.companyEmployeeCount }
              : {}),
          },
        });
      }
    }

    const taxableBeforeTax = PayrollMoney.add(
      payrollLineTotals(lineItems).taxable,
      PayrollMoney.fromCents(-PayrollMoney.toCents(pretaxDeductions)),
    );
    const payeRule = args.rules.find(
      (item) => item.scheme.schemeType === StatutorySchemeTypeEnum.PAYE,
    );
    let payeSnapshot: {
      taxable_income: string;
      prior_period_taxable_income: string;
      prior_period_paye: string;
      period_paye: string;
      prior_run_ids: number[];
      pending_run_ids: number[];
    } | null = null;
    if (payeRule) {
      // PAYE is assessed on the period's total taxable income: income and
      // PAYE already settled by committed runs of the same period (e.g. the
      // regular run before a bonus run) are included, and only the
      // difference is deducted here. A lone regular run is unchanged.
      const prior = await this.priorPeriodTax(
        companyId,
        employee.id,
        period.id,
        args.run.id,
      );
      const periodTaxable = PayrollMoney.add(taxableBeforeTax, prior.taxable);
      const periodPaye = this.statutoryService.calculateTax(
        periodTaxable,
        payeRule.rule,
        payeRule.bands,
      );
      const difference =
        PayrollMoney.toCents(periodPaye) - PayrollMoney.toCents(prior.paye);
      const paye = PayrollMoney.fromCents(difference > 0n ? difference : 0n);
      payeSnapshot = {
        taxable_income: taxableBeforeTax,
        prior_period_taxable_income: prior.taxable,
        prior_period_paye: prior.paye,
        period_paye: periodPaye,
        prior_run_ids: prior.runIds,
        pending_run_ids: prior.pendingRunIds,
      };
      if (prior.pendingRunIds.length > 0) {
        structureWarnings.push({
          code: 'PAYE_OTHER_RUN_PENDING_IN_PERIOD',
          run_ids: prior.pendingRunIds,
        });
      }
      if (PayrollMoney.toCents(paye) > 0n) {
        lineItems.push({
          componentCode: payeRule.scheme.code,
          componentName: payeRule.scheme.name,
          componentType: PayrollComponentTypeEnum.DEDUCTION,
          amount: paye,
          taxableAmount: '0.00',
          employerAmount: '0.00',
          calculationOrder: 900,
          sourceType: 'STATUTORY',
          sourceReference: String(payeRule.rule.id),
          calculationSnapshot: payeSnapshot ?? {
            taxable_income: taxableBeforeTax,
          },
        });
      }
    }

    snapshotComponentInclusion(lineItems, args.componentMap);
    const beforeFinance = payrollLineTotals(lineItems);
    const financeAllocation = await this.applyFinanceDeductionCapacity({
      gross: beforeFinance.cashEarnings,
      deductionsBeforeFinance: beforeFinance.deductions,
      preview: parallelTest,
      financeInstructions,
    });
    for (const allocation of financeAllocation.applied) {
      lineItems.push({
        componentCode: allocation.instruction.componentCode,
        componentName:
          allocation.instruction.componentCode === 'SALARY_ADVANCE'
            ? 'Salary advance repayment'
            : 'Staff loan repayment',
        componentType: PayrollComponentTypeEnum.DEDUCTION,
        amount: allocation.appliedAmount,
        taxableAmount: '0.00',
        employerAmount: '0.00',
        calculationOrder:
          allocation.instruction.componentCode === 'SALARY_ADVANCE' ? 940 : 950,
        sourceType: 'EMPLOYEE_FINANCE',
        sourceReference: allocation.instruction.id
          ? String(allocation.instruction.id)
          : 'installment:' + allocation.instruction.installmentId,
        calculationSnapshot: allocation.instruction.snapshot,
      });
    }
    // Approved overpayment recoveries: deducted last, never below the
    // configured minimum net pay; only booked once the pay is confirmed.
    const recoveryWarnings: Record<string, unknown>[] = [];
    if (
      this.recoveryService &&
      (args.run.runType === PayrollRunTypeEnum.REGULAR || parallelTest)
    ) {
      const planned = await this.recoveryService.plannedDeductions(
        companyId,
        employee.id,
        args.run.id,
      );
      snapshotComponentInclusion(lineItems, args.componentMap);
      let available =
        PayrollMoney.toCents(payrollLineTotals(lineItems).netPay) -
        PayrollMoney.toCents(financeAllocation.minimumNetPay);
      for (const plan of planned) {
        const wanted = PayrollMoney.toCents(plan.amount);
        const applied =
          available <= 0n ? 0n : wanted < available ? wanted : available;
        if (applied > 0n) {
          available -= applied;
          lineItems.push({
            componentCode: RECOVERY_COMPONENT_CODE,
            componentName: 'Overpayment recovery',
            componentType: PayrollComponentTypeEnum.DEDUCTION,
            amount: PayrollMoney.fromCents(applied),
            taxableAmount: '0.00',
            employerAmount: '0.00',
            calculationOrder: 960,
            sourceType: RECOVERY_SOURCE_TYPE,
            sourceReference: String(plan.recovery.id),
            calculationSnapshot: {
              method: plan.recovery.method,
              original_payroll_run_id: plan.recovery.originalPayrollRunId,
              planned_amount: plan.amount,
            },
          });
        }
        if (applied < wanted) {
          recoveryWarnings.push({
            code: 'OVERPAYMENT_RECOVERY_SHORTFALL',
            recovery_id: plan.recovery.id,
            planned_amount: plan.amount,
            applied_amount: PayrollMoney.fromCents(applied),
          });
        }
      }
    }
    snapshotComponentInclusion(lineItems, args.componentMap);
    const {
      gross,
      taxable,
      deductions,
      employerContributions,
      netPay,
      employerCost,
    } = payrollLineTotals(lineItems);
    const warnings = await this.buildWarnings(
      companyId,
      employee.id,
      period,
      bank,
    );
    warnings.push(...structureWarnings, ...recoveryWarnings);
    for (const shortfall of financeAllocation.shortfalls) {
      warnings.push({
        code: 'EMPLOYEE_FINANCE_DEDUCTION_SHORTFALL',
        component_code: shortfall.componentCode,
        requested_amount: shortfall.requestedAmount,
        applied_amount: shortfall.appliedAmount,
        deferred_amount: shortfall.deferredAmount,
        source_reference: shortfall.sourceReference,
      });
    }
    const errors = this.buildCriticalErrors({
      employee,
      profile,
      bank,
      attendanceSummary,
      netPay,
      periodStart: period.startDate,
    });
    errors.push(...membershipErrors);
    if (
      employee.exit_date &&
      String(employee.exit_date).slice(0, 10) >=
        String(period.startDate).slice(0, 10)
    ) {
      // A leaver's final month is paid, prorated to the exit date.
      warnings.push({
        code: 'LEAVER_FINAL_MONTH',
        exit_date: employee.exit_date,
      });
    }
    const calculationSnapshot = {
      period: period.periodCode,
      proration_factor: factor,
      attendance: attendanceSummary,
      leave: leaveSummary,
      monthly_leave_summary: {
        period_code: period.periodCode,
        basic_reduction_before_tax: unpaidLeave.basicReduction,
        deduction_after_tax: lwpDeduction,
        approved_leave_request_ids: leaveSummary.leaveRequestIds,
        paid_days: leaveSummary.paidDays,
        unpaid_days: leaveSummary.unpaidDays,
        paid_equivalent_days: leaveSummary.paidEquivalentDays,
        unpaid_equivalent_days: leaveSummary.unpaidEquivalentDays,
        by_type: leaveSummary.byType,
        policy_breakdown: leaveSummary.policyBreakdown,
      },
      leave_without_pay_days: leaveWithoutPayDays,
      line_count: lineItems.length,
      statutory_rule_ids: args.rules.map((item) => item.rule.id),
      ...(payeRule && args.run.runType === PayrollRunTypeEnum.REGULAR
        ? {
            correction_tax_context: {
              components: Object.fromEntries(
                args.components.map(
                  ({
                    code,
                    componentType,
                    taxTreatment,
                    taxablePercentage,
                    pensionable,
                    healthInsuranceApplicable,
                    frequency,
                    calculationMethod,
                    includedInGross,
                    includedInNet,
                    includedInEmployerCost,
                  }) => [
                    code,
                    {
                      componentType,
                      taxTreatment,
                      taxablePercentage,
                      pensionable,
                      healthInsuranceApplicable,
                      frequency,
                      calculationMethod,
                      includedInGross,
                      includedInNet,
                      includedInEmployerCost,
                    },
                  ],
                ),
              ),
              contributions: contributionHistory,
              taxable: PayrollMoney.add(
                taxableBeforeTax,
                payeSnapshot?.prior_period_taxable_income ?? '0',
              ),
              paye: {
                code: payeRule.scheme.code,
                name: payeRule.scheme.name,
                rule: payeRule.rule,
                bands: payeRule.bands,
              },
              includedRunIds: payeSnapshot?.prior_run_ids ?? [],
            },
          }
        : {}),
      minimum_net_pay: financeAllocation.minimumNetPay,
      finance_deduction_capacity: financeAllocation.capacity,
      salary_structure: structureSnapshot,
      taxable_income_for_paye: taxableBeforeTax,
      run_mode: isSupplementalRun ? 'INPUTS_ONLY' : 'FULL',
    };
    const inputSnapshot = {
      input_ids: inputs.map((item) => item.id),
      employee_finance_instruction_ids: financeInstructions.map(
        (item) => item.id,
      ),
    };
    const resultPayload = {
      employee_id: employee.id,
      gross,
      taxable,
      deductions,
      employerContributions,
      netPay,
      employerCost,
      calculationSnapshot,
      inputSnapshot,
      lineItems,
    };
    const calculationHash = hashSnapshot(resultPayload);
    return {
      employee,
      profile,
      compensation,
      bank,
      lineItems,
      deductionShortfalls: financeAllocation.shortfalls,
      result: {
        status:
          errors.length > 0
            ? EmployeePayrollResultStatusEnum.ERROR
            : warnings.length > 0
              ? EmployeePayrollResultStatusEnum.WARNING
              : EmployeePayrollResultStatusEnum.CALCULATED,
        employeeSnapshot: this.employeeSnapshot(employee),
        compensationSnapshot: { ...compensation },
        bankAccountSnapshot: bank ? this.bankSnapshot(bank) : null,
        statutorySnapshot: { rule_ids: args.rules.map((item) => item.rule.id) },
        inputSnapshot,
        calculationSnapshot,
        grossPay: gross,
        taxablePay: taxable,
        employeeDeductions: deductions,
        employerContributions,
        netPay,
        employerCost,
        calculationHash,
        warnings,
        errors,
      },
    };
  }

  private async calculateBonusSchemeLines(args: {
    companyId: number;
    period: PayrollPeriod;
    run: PayrollRun;
    employee: Employee;
    compensation: EmployeeCompensationVersion;
    inputs: PayrollInput[];
    componentMap: Map<string, PayrollComponent>;
    basicPay: string;
    existingComponentCodes: Set<string>;
  }): Promise<Array<Partial<EmployeePayrollLineItem>>> {
    const schemes = await this.bonusSchemeRepository
      .createQueryBuilder('scheme')
      .where('scheme.companyId = :companyId', { companyId: args.companyId })
      .andWhere('scheme.status = :status', { status: 'ACTIVE' })
      .andWhere('scheme.effectiveFrom <= :date', { date: args.period.endDate })
      .andWhere('(scheme.effectiveTo IS NULL OR scheme.effectiveTo >= :date)', {
        date: args.period.startDate,
      })
      .orderBy('scheme.id', 'ASC')
      .getMany();

    const lines: Array<Partial<EmployeePayrollLineItem>> = [];
    for (const scheme of schemes) {
      if (args.existingComponentCodes.has(scheme.componentCode)) continue;
      const configuration = scheme.configuration ?? {};
      const autoApply =
        args.run.runType === PayrollRunTypeEnum.BONUS ||
        args.run.runType === PayrollRunTypeEnum.SUPPLEMENTARY ||
        configuration.auto_apply === true;
      const sourceInput = args.inputs.find((input) => {
        const module = input.sourceModule.toUpperCase();
        return (
          input.componentCode === scheme.componentCode ||
          input.sourceReference === scheme.code ||
          (['SALES', 'COMMISSION'].includes(module) &&
            (input.employeeId === args.employee.id ||
              input.employeeId === null))
        );
      });
      if (!autoApply && !sourceInput) continue;

      const basis = sourceInput?.amount ?? args.basicPay;
      let amount = scheme.defaultAmount ?? '0.00';
      const method = scheme.calculationMethod.toUpperCase();
      const configuredDefaultRate = configuration.default_rate;
      if (sourceInput && !scheme.defaultAmount && !scheme.defaultRate) {
        amount = sourceInput.amount;
      } else if (
        [
          'PERCENTAGE_OF_BASE',
          'PERCENTAGE_OF_GROSS',
          'PERCENTAGE_OF_SALES',
          'FORMULA',
        ].includes(method)
      ) {
        amount = PayrollMoney.multiplyPercent(
          method === 'PERCENTAGE_OF_BASE'
            ? args.compensation.baseSalary
            : basis,
          scheme.defaultRate ??
            (typeof configuredDefaultRate === 'string' ||
            typeof configuredDefaultRate === 'number'
              ? String(configuredDefaultRate)
              : '0'),
        );
      }

      if (PayrollMoney.toCents(amount) <= 0n) continue;
      const component = args.componentMap.get(scheme.componentCode);
      lines.push({
        componentCode: scheme.componentCode,
        componentName: scheme.name,
        componentType: PayrollComponentTypeEnum.EARNING,
        amount,
        taxableAmount: this.taxableAmount(amount, component),
        employerAmount: '0.00',
        calculationOrder: component?.calculationOrder ?? 80,
        sourceType: scheme.schemeType.toUpperCase(),
        sourceReference: sourceInput
          ? String(sourceInput.id)
          : `BONUS_SCHEME:${scheme.id}`,
        calculationSnapshot: {
          scheme_id: scheme.id,
          scheme_code: scheme.code,
          calculation_method: scheme.calculationMethod,
          source_input_id: sourceInput?.id ?? null,
          basis,
          default_rate: scheme.defaultRate,
        },
      });
    }
    return lines;
  }

  private async calculateArrearsLine(args: {
    companyId: number;
    period: PayrollPeriod;
    run: PayrollRun;
    employee: Employee;
    compensation: EmployeeCompensationVersion;
  }): Promise<Partial<EmployeePayrollLineItem> | null> {
    const shouldEvaluate =
      [PayrollRunTypeEnum.ARREARS, PayrollRunTypeEnum.ADJUSTMENT].includes(
        args.run.runType,
      ) ||
      (args.compensation.effectiveFrom < args.period.startDate &&
        args.compensation.createdAt >=
          new Date(`${args.period.startDate}T00:00:00.000Z`));
    if (!shouldEvaluate) return null;

    const previous = await this.compensationRepository
      .createQueryBuilder('compensation')
      .where('compensation.companyId = :companyId', {
        companyId: args.companyId,
      })
      .andWhere('compensation.employeeId = :employeeId', {
        employeeId: args.employee.id,
      })
      .andWhere('compensation.id != :id', { id: args.compensation.id })
      .andWhere('compensation.effectiveFrom < :effectiveFrom', {
        effectiveFrom: args.compensation.effectiveFrom,
      })
      .orderBy('compensation.effectiveFrom', 'DESC')
      .getOne();
    if (!previous) return null;

    const delta = PayrollMoney.add(
      args.compensation.baseSalary,
      PayrollMoney.fromCents(-PayrollMoney.toCents(previous.baseSalary)),
    );
    if (PayrollMoney.toCents(delta) === 0n) return null;
    const retroEnd =
      args.compensation.effectiveFrom < args.period.startDate
        ? new Date(
            new Date(`${args.period.startDate}T00:00:00.000Z`).getTime() -
              24 * 60 * 60 * 1000,
          )
            .toISOString()
            .slice(0, 10)
        : args.period.endDate;
    const retroDays = Math.max(
      0,
      daysInclusive(args.compensation.effectiveFrom, retroEnd),
    );
    if (retroDays <= 0) return null;
    if (PayrollMoney.toCents(delta) !== 0n) {
      throw new ConflictException({
        message:
          'Payroll cannot calculate automatic retroactive compensation until the company approves an arrears policy covering the divisor, affected compensation components, prior payments, and statutory treatment. Enter an independently reviewed arrears amount as an approved payroll input if policy permits.',
        code: 'PAYROLL_ARREARS_POLICY_REQUIRED',
        employee_id: args.employee.id,
        current_compensation_id: args.compensation.id,
        previous_compensation_id: previous.id,
        retroactive_days: retroDays,
      });
    }
    return null;
  }

  private compensationForPeriod(
    companyId: number,
    employeeId: number,
    period: PayrollPeriod,
  ) {
    return this.compensationRepository
      .createQueryBuilder('compensation')
      .where('compensation.companyId = :companyId', { companyId })
      .andWhere('compensation.employeeId = :employeeId', { employeeId })
      .andWhere('compensation.effectiveFrom <= :periodEnd', {
        periodEnd: period.endDate,
      })
      .andWhere(
        '(compensation.effectiveTo IS NULL OR (compensation.effectiveTo >= :periodStart AND compensation.effectiveTo >= compensation.effectiveFrom))',
        { periodStart: period.startDate },
      )
      .andWhere(
        '(compensation.status IN (:...statuses) OR (compensation.status = :superseded AND compensation.effectiveTo IS NOT NULL))',
        {
          statuses: PAYABLE_COMPENSATION_STATUSES,
          superseded: EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        },
      );
  }

  private findCompensationVersions(
    companyId: number,
    employeeId: number,
    period: PayrollPeriod,
  ) {
    return this.compensationForPeriod(companyId, employeeId, period)
      .orderBy('compensation.effectiveFrom', 'ASC')
      .addOrderBy('compensation.id', 'ASC')
      .getMany();
  }

  private findCompensation(
    companyId: number,
    employeeId: number,
    period: PayrollPeriod,
  ) {
    return this.compensationForPeriod(companyId, employeeId, period)
      .orderBy('compensation.effectiveFrom', 'DESC')
      .addOrderBy('compensation.id', 'DESC')
      .getOne();
  }

  private async summarizeLeave(
    companyId: number,
    employeeId: number,
    period: PayrollPeriod,
  ) {
    const leaves = await this.leaveRepository
      .createQueryBuilder('leaveRequest')
      .leftJoinAndSelect('leaveRequest.leave_type', 'leaveType')
      .where('leaveRequest.company_id = :companyId', { companyId })
      .andWhere('leaveRequest.employee_id = :employeeId', { employeeId })
      .andWhere('leaveRequest.status = :status', {
        status: LeaveStatusEnum.APPROVED,
      })
      .andWhere('leaveRequest.start_date <= :periodEnd', {
        periodEnd: period.endDate,
      })
      .andWhere('leaveRequest.end_date >= :periodStart', {
        periodStart: period.startDate,
      })
      .getMany();
    const rules = await this.leaveRuleRepository
      .createQueryBuilder('rule')
      .where('rule.companyId = :companyId', { companyId })
      .andWhere('rule.status = :status', { status: 'ACTIVE' })
      .andWhere('rule.effectiveFrom <= :periodEnd', {
        periodEnd: period.endDate,
      })
      .andWhere(
        '(rule.effectiveTo IS NULL OR rule.effectiveTo >= :periodStart)',
        {
          periodStart: period.startDate,
        },
      )
      .orderBy('rule.effectiveFrom', 'DESC')
      .addOrderBy('rule.id', 'DESC')
      .getMany();
    return leaves.reduce(
      (summary, leave) => {
        const type = leave.leave_type as unknown as {
          code?: string;
          name?: string;
          is_paid?: boolean;
          paid_percentage?: string;
          payroll_paid_percentage?: string;
          payroll_behavior?: string;
        };
        const start =
          leave.start_date > period.startDate
            ? leave.start_date
            : period.startDate;
        const end =
          leave.end_date < period.endDate ? leave.end_date : period.endDate;
        const days = this.leaveDaysWithinPeriod(leave, start, end);
        const typeRules = rules.filter(
          (rule) =>
            rule.leaveTypeCode.toUpperCase() === type?.code?.toUpperCase(),
        );
        const bands = leave.pay_breakdown?.bands;
        const useBands = Array.isArray(bands) && bands.length > 0;
        const bandOffset =
          useBands && leave.start_date < start
            ? this.leaveDaysWithinPeriod(
                leave,
                leave.start_date,
                dayBefore(start),
              )
            : 0;
        const dated = hasIncludedDates(leave);
        const ruleIds = new Set<number>();
        let elapsed = 0;
        let paidEquivalent = 0;
        let unpaidEquivalent = 0;
        for (const date of dated ? dateRange(start, end) : [start]) {
          // A cumulative count respects the recorded total, holidays and partial
          // days. Older requests without included dates keep their existing span.
          const through = dated
            ? this.leaveDaysWithinPeriod(leave, start, date)
            : days;
          const sliceDays = through - elapsed;
          if (sliceDays <= 0) continue;
          const rule = typeRules.find(
            (candidate) =>
              candidate.effectiveFrom <= date &&
              (!candidate.effectiveTo || candidate.effectiveTo >= date),
          );
          if (rule) ruleIds.add(rule.id);
          // Approved statutory bands determine the paid fraction. The payroll
          // rule independently determines where the unpaid portion is charged.
          const paid = useBands
            ? splitLeaveByPayBands(bands, bandOffset + elapsed, sliceDays)
                .paidEquivalentDays
            : this.leavePayrollSplit(through, type, rule).paidEquivalentDays -
              this.leavePayrollSplit(elapsed, type, rule).paidEquivalentDays;
          const unpaid = Math.max(0, sliceDays - paid);
          paidEquivalent += paid;
          unpaidEquivalent += unpaid;
          elapsed = through;
          if (unpaid > 0) {
            summary.unpaidSpans.push({
              start: date,
              end: dated ? date : end,
              unpaidEquivalentDays: unpaid,
              treatment:
                rule?.unpaidTreatment ??
                UnpaidLeaveTreatment.AFTER_TAX_DEDUCTION,
              ruleId: rule?.id ?? null,
              leaveRequestId: leave.id,
            });
          }
        }
        const paidPercentage = days > 0 ? (paidEquivalent / days) * 100 : 0;
        summary.paidDays += paidPercentage > 0 ? days : 0;
        summary.unpaidDays += paidPercentage <= 0 ? days : 0;
        summary.paidEquivalentDays += paidEquivalent;
        summary.unpaidEquivalentDays += unpaidEquivalent;
        summary.leaveRequestIds.push(leave.id);
        summary.leaveSpans.push({
          start: String(start).slice(0, 10),
          end: String(end).slice(0, 10),
        });
        if (type?.code) {
          summary.byType[type.code] = (summary.byType[type.code] ?? 0) + days;
          summary.policyBreakdown[type.code] = {
            code: type.code,
            name: type.name ?? type.code,
            days: (summary.policyBreakdown[type.code]?.days ?? 0) + days,
            paid_percentage: paidPercentage,
            rule_id: !useBands && ruleIds.size === 1 ? [...ruleIds][0] : null,
            pay_source: useBands
              ? 'statutory_pay_bands'
              : ruleIds.size
                ? 'payroll_leave_rule'
                : 'leave_type',
            paid_equivalent_days:
              (summary.policyBreakdown[type.code]?.paid_equivalent_days ?? 0) +
              paidEquivalent,
            unpaid_equivalent_days:
              (summary.policyBreakdown[type.code]?.unpaid_equivalent_days ??
                0) + unpaidEquivalent,
          };
        }
        return summary;
      },
      {
        paidDays: 0,
        unpaidDays: 0,
        paidEquivalentDays: 0,
        unpaidEquivalentDays: 0,
        leaveRequestIds: [] as number[],
        leaveSpans: [] as Array<{ start: string; end: string }>,
        unpaidSpans: [] as Array<
          UnpaidLeaveSpan & { ruleId: number | null; leaveRequestId: number }
        >,
        /* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
        byType: {} as Record<string, number>,
        policyBreakdown: {} as Record<
          string,
          {
            code: string;
            name: string;
            days: number;
            paid_percentage: number;
            rule_id: number | null;
            pay_source: string;
            paid_equivalent_days: number;
            unpaid_equivalent_days: number;
          }
        >,
        /* eslint-enable @typescript-eslint/no-unnecessary-type-assertion */
      },
    );
  }

  private leavePayrollSplit(
    days: number,
    type:
      | {
          code?: string;
          is_paid?: boolean;
          paid_percentage?: string;
          payroll_paid_percentage?: string;
          payroll_behavior?: string;
        }
      | undefined,
    rule?: PayrollLeaveRule,
  ) {
    if (!rule) {
      const paidPercentage = this.leavePaidPercentage(type);
      const paidEquivalentDays = (days * paidPercentage) / 100;
      return {
        paidEquivalentDays,
        unpaidEquivalentDays: days - paidEquivalentDays,
      };
    }

    let remaining = days;
    let paidEquivalentDays = 0;
    // Unset thresholds must stay unset: Number('') is 0, which would make
    // every day of the type unpaid (unpaidAfter=0) or half-paid.
    const optional = (value: string | null | undefined) =>
      value === null || value === undefined || String(value).trim() === ''
        ? Number.NaN
        : Number(value);
    const paidCap = optional(rule.paidDaysCap);
    const halfAfter = optional(rule.halfPayAfterDays);
    const unpaidAfter = optional(rule.unpaidAfterDays);
    const defaultPaidPercentage = Number(rule.paidPercentage ?? '100');

    if (
      Number.isFinite(unpaidAfter) &&
      unpaidAfter >= 0 &&
      days > unpaidAfter
    ) {
      remaining = unpaidAfter;
    }
    if (Number.isFinite(paidCap) && paidCap >= 0) {
      const fullPaidDays = Math.min(remaining, paidCap);
      paidEquivalentDays +=
        (fullPaidDays * Math.min(100, Math.max(0, defaultPaidPercentage))) /
        100;
      remaining -= fullPaidDays;
    }
    if (remaining > 0 && Number.isFinite(halfAfter) && halfAfter >= 0) {
      const fullBeforeHalfPay = Math.max(0, Math.min(remaining, halfAfter));
      paidEquivalentDays +=
        (fullBeforeHalfPay *
          Math.min(100, Math.max(0, defaultPaidPercentage))) /
        100;
      remaining -= fullBeforeHalfPay;
      paidEquivalentDays += remaining * 0.5;
      remaining = 0;
    }
    if (remaining > 0) {
      paidEquivalentDays +=
        (remaining * Math.min(100, Math.max(0, defaultPaidPercentage))) / 100;
    }

    return {
      paidEquivalentDays,
      unpaidEquivalentDays: days - paidEquivalentDays,
    };
  }

  private leaveDaysWithinPeriod(
    leave: LeaveRequest,
    start: string,
    end: string,
  ): number {
    return leaveDaysInWindow(leave, start, end);
  }

  private leavePaidPercentage(type?: {
    code?: string;
    is_paid?: boolean;
    paid_percentage?: string;
    payroll_paid_percentage?: string;
    payroll_behavior?: string;
  }) {
    if (!type) return 100;
    const configured = Number(
      type.payroll_paid_percentage ?? type.paid_percentage ?? '',
    );
    if (Number.isFinite(configured)) {
      return Math.min(100, Math.max(0, configured));
    }
    const behavior = String(type.payroll_behavior ?? '').toUpperCase();
    const code = String(type.code ?? '').toUpperCase();
    if (behavior.includes('UNPAID') || code.includes('LWP')) return 0;
    if (behavior.includes('HALF') || code.includes('HALF')) return 50;
    if (type.is_paid === false) return 0;
    return 100;
  }

  /**
   * Taxable income and PAYE already settled for the employee in this period
   * by other committed runs (locked or later, not reversed). Runs still in
   * calculation/approval are reported so the operator can sequence them.
   */
  private async priorPeriodTax(
    companyId: number,
    employeeId: number,
    periodId: number,
    runId: number,
  ) {
    const rows: Array<{
      run_id: number;
      run_status: string;
      taxable_income: string | null;
      paye: string | null;
    }> = await this.employeeRepository.manager.query(
      `SELECT run.id AS run_id, run.status AS run_status,
              COALESCE(
                (result.calculation_snapshot ->> 'taxable_income_for_paye'),
                (SELECT line.calculation_snapshot ->> 'taxable_income'
                   FROM employee_payroll_line_items line
                  WHERE line.employee_payroll_result_id = result.id
                    AND line.source_type = 'STATUTORY'
                    AND line.calculation_snapshot ? 'taxable_income'
                  LIMIT 1),
                result.taxable_pay::text
              ) AS taxable_income,
              (SELECT COALESCE(SUM(line.amount), 0)::text
                 FROM employee_payroll_line_items line
                WHERE line.employee_payroll_result_id = result.id
                  AND line.source_type = 'STATUTORY'
                  AND line.calculation_snapshot ? 'taxable_income') AS paye
         FROM employee_payroll_results result
         JOIN payroll_runs run ON run.id = result.payroll_run_id
        WHERE result.company_id = $1
          AND result.employee_id = $2
          AND run.payroll_period_id = $3
          AND run.id <> $4
          AND run.run_type <> 'PARALLEL_TEST'
          AND (result.calculation_snapshot->>'mode' IS DISTINCT FROM 'CORRECTION'
               OR run.configuration_snapshot->'correction_of'->>'period_id' = run.payroll_period_id::text)
          AND result.status <> 'REVERSED'
          AND run.status NOT IN ('CANCELLED', 'REVERSED', 'DRAFT', 'VALIDATION_FAILED')`,
      [companyId, employeeId, periodId, runId],
    );
    const committed = rows.filter((row) =>
      ['LOCKED', 'PAYMENT_FILE_GENERATED', 'PAID', 'CLOSED'].includes(
        row.run_status,
      ),
    );
    return {
      taxable: committed.reduce(
        (sum, row) => PayrollMoney.add(sum, row.taxable_income ?? '0'),
        '0.00',
      ),
      paye: committed.reduce(
        (sum, row) => PayrollMoney.add(sum, row.paye ?? '0'),
        '0.00',
      ),
      runIds: committed.map((row) => Number(row.run_id)),
      pendingRunIds: rows
        .filter((row) => !committed.includes(row))
        .map((row) => Number(row.run_id)),
    };
  }

  private async summarizeAttendance(
    companyId: number,
    employeeId: number,
    period: PayrollPeriod,
  ) {
    const summaries = await this.attendanceRepository
      .createQueryBuilder('summary')
      .where('summary.companyId = :companyId', { companyId })
      .andWhere('summary.employeeId = :employeeId', { employeeId })
      .andWhere('summary.attendanceDate >= :periodStart', {
        periodStart: period.startDate,
      })
      .andWhere('summary.attendanceDate <= :periodEnd', {
        periodEnd: period.endDate,
      })
      .getMany();
    const overtimeApprovalPolicies = await this.overtimePolicyRepository
      .createQueryBuilder('policy')
      .where('policy.companyId = :companyId', { companyId })
      .andWhere('policy.status = :status', { status: 'ACTIVE' })
      .andWhere('policy.effectiveFrom <= :periodEnd', {
        periodEnd: period.endDate,
      })
      .andWhere(
        '(policy.effectiveTo IS NULL OR policy.effectiveTo >= :periodStart)',
        { periodStart: period.startDate },
      )
      .orderBy('policy.effectiveFrom', 'ASC')
      .addOrderBy('policy.id', 'ASC')
      .getMany();
    const approvedRequests = await this.overtimeRequestRepository.find({
      where: {
        companyId,
        employeeId,
        status: 'APPROVED',
        workDate: Between(period.startDate, period.endDate),
      },
    });
    // Overtime converted into compensatory-off leave is compensated by the
    // leave credit, never also paid (a reversed or rejected credit pays again).
    const convertedToCompOff = new Set<string>(
      approvedRequests.length
        ? (
            await this.overtimeRequestRepository.manager.query<
              Array<{ source_reference: string }>
            >(
              `SELECT source_reference FROM leave_comp_off_credits
                WHERE company_id = $1 AND source_type = 'OVERTIME_REQUEST'
                  AND status IN ('pending_approval', 'credited', 'expired')
                  AND source_reference = ANY($2)`,
              [companyId, approvedRequests.map((r) => String(r.id))],
            )
          ).map((row) => row.source_reference)
        : [],
    );
    const approvedMinutesByDate = approvedRequests
      .filter((request) => !convertedToCompOff.has(String(request.id)))
      .reduce((minutesByDate, request) => {
        minutesByDate.set(
          request.workDate,
          (minutesByDate.get(request.workDate) ?? 0) +
            Math.max(0, Number(request.requestedMinutes ?? 0)),
        );
        return minutesByDate;
      }, new Map<string, number>());
    const holidays = await this.holidayRepository
      .createQueryBuilder('holiday')
      .where('holiday.companyId = :companyId', { companyId })
      .andWhere('holiday.date >= :periodStart', {
        periodStart: period.startDate,
      })
      .andWhere('holiday.date <= :periodEnd', { periodEnd: period.endDate })
      .getMany();
    const holidayDates = new Set(holidays.map((holiday) => holiday.date));
    return summaries.reduce(
      (acc, summary) => {
        const status = String(summary.attendanceStatus ?? '').toUpperCase();
        const flags = summary.flags ?? {};
        const isHoliday =
          Boolean(flags.isHoliday ?? flags.holiday) ||
          holidayDates.has(summary.attendanceDate);
        const day = new Date(
          `${summary.attendanceDate}T00:00:00.000Z`,
        ).getUTCDay();
        const isWeekend =
          day === 0 ||
          day === 6 ||
          Boolean(flags.isWeekend) ||
          Boolean(flags.isOffDay);
        const overtimeMinutes = summary.overtimeMinutes ?? 0;
        const effectivePayrollPolicies = overtimeApprovalPolicies.filter(
          (policy) =>
            policy.effectiveFrom <= summary.attendanceDate &&
            (!policy.effectiveTo ||
              policy.effectiveTo >= summary.attendanceDate),
        );
        const effectivePayrollPolicy =
          effectivePayrollPolicies[effectivePayrollPolicies.length - 1];
        const overtimeRequiresApproval = requiresOvertimeApproval(
          flags.overtimeRequiresApproval,
          effectivePayrollPolicy?.approvalRequired,
        );
        const reconciliation = reconcileOvertimeMinutes({
          calculatedMinutes: overtimeMinutes,
          approvedRequestMinutes:
            approvedMinutesByDate.get(summary.attendanceDate) ?? 0,
          approvalRequired: overtimeRequiresApproval,
        });
        const payableMinutes = reconciliation.payableMinutes;
        if (status.includes('ABSENT')) acc.absentDays += 1;
        if (
          summary.workMinutes > 0 ||
          ['PRESENT', 'LATE', 'HALF_DAY'].some((value) =>
            status.includes(value),
          )
        ) {
          acc.daysWorked += 1;
        }
        acc.lateMinutes += summary.lateMinutes ?? 0;
        acc.earlyDepartureMinutes += summary.earlyDepartureMinutes ?? 0;
        acc.workMinutes += summary.workMinutes ?? 0;
        acc.overtimeMinutes += reconciliation.calculatedMinutes;
        acc.approvedOvertimeMinutes += reconciliation.approvedMinutes;
        acc.pendingOvertimeApprovalMinutes += reconciliation.pendingMinutes;
        if (isHoliday) {
          acc.holidayOvertimeMinutes += payableMinutes;
          acc.payableOvertimeMinutes += payableMinutes;
        } else if (isWeekend) {
          acc.weekendOvertimeMinutes += payableMinutes;
          acc.payableOvertimeMinutes += payableMinutes;
        } else {
          acc.regularOvertimeMinutes += payableMinutes;
          acc.payableOvertimeMinutes += payableMinutes;
        }
        if (!summary.finalizedAt) acc.unfinalizedCount += 1;
        return acc;
      },
      {
        summaryCount: summaries.length,
        daysWorked: 0,
        absentDays: 0,
        lateMinutes: 0,
        earlyDepartureMinutes: 0,
        workMinutes: 0,
        overtimeMinutes: 0,
        approvedOvertimeMinutes: 0,
        payableOvertimeMinutes: 0,
        regularOvertimeMinutes: 0,
        weekendOvertimeMinutes: 0,
        holidayOvertimeMinutes: 0,
        pendingOvertimeApprovalMinutes: 0,
        unfinalizedCount: 0,
      },
    );
  }

  private activeOvertimePolicy(companyId: number, date: string) {
    return this.overtimePolicyRepository
      .createQueryBuilder('policy')
      .where('policy.companyId = :companyId', { companyId })
      .andWhere('policy.status = :status', { status: 'ACTIVE' })
      .andWhere('policy.effectiveFrom <= :date', { date })
      .andWhere('(policy.effectiveTo IS NULL OR policy.effectiveTo >= :date)', {
        date,
      })
      .orderBy('policy.effectiveFrom', 'DESC')
      .getOne();
  }

  private taxableAmount(amount: string, component?: PayrollComponent) {
    return taxableAmountFor(amount, component);
  }

  private sumLines(
    lineItems: Array<Partial<EmployeePayrollLineItem>>,
    predicate: (item: Partial<EmployeePayrollLineItem>) => boolean,
    field: 'amount' | 'employerAmount' | 'taxableAmount' = 'amount',
  ) {
    return PayrollMoney.fromCents(
      lineItems
        .filter(predicate)
        .reduce(
          (sum, item) => sum + PayrollMoney.toCents(item[field] ?? '0'),
          0n,
        ),
    );
  }

  private async applyFinanceDeductionCapacity(args: {
    preview?: boolean;
    gross: string;
    deductionsBeforeFinance: string;
    financeInstructions: Awaited<
      ReturnType<
        EmployeeFinancePayrollInstructionService['reserveForPayrollRun']
      >
    >;
  }) {
    const minimumNetPay = this.minimumNetPay(args.gross);
    let remainingCapacity = PayrollMoney.toCents(
      PayrollMoney.add(
        args.gross,
        PayrollMoney.fromCents(
          -PayrollMoney.toCents(args.deductionsBeforeFinance) -
            PayrollMoney.toCents(minimumNetPay),
        ),
      ),
    );
    if (remainingCapacity < 0n) remainingCapacity = 0n;

    const applied: Array<{
      instruction: (typeof args.financeInstructions)[number];
      appliedAmount: string;
    }> = [];
    const shortfalls: CalculatedPayrollEmployee['deductionShortfalls'] = [];
    const orderedInstructions = [...args.financeInstructions].sort((a, b) => {
      const priority = (code: string) => (code === 'SALARY_ADVANCE' ? 0 : 1);
      const priorityDiff =
        priority(a.componentCode) - priority(b.componentCode);
      return priorityDiff || a.id - b.id;
    });

    for (const instruction of orderedInstructions) {
      const requestedCents = PayrollMoney.toCents(instruction.amount);
      const appliedCents =
        remainingCapacity > requestedCents ? requestedCents : remainingCapacity;
      remainingCapacity -= appliedCents;

      const appliedAmount = PayrollMoney.fromCents(appliedCents);
      const deferredAmount = PayrollMoney.fromCents(
        requestedCents - appliedCents,
      );
      const updatedInstruction = args.preview
        ? instruction
        : await this.employeeFinancePayrollInstructionService.setReservedAmount(
            instruction,
            appliedAmount,
          );

      if (appliedCents > 0n) {
        applied.push({ instruction: updatedInstruction, appliedAmount });
      }
      if (requestedCents > appliedCents) {
        shortfalls.push({
          componentCode: instruction.componentCode,
          requestedAmount: instruction.amount,
          appliedAmount,
          deferredAmount,
          sourceReference: instruction.id
            ? String(instruction.id)
            : 'installment:' + instruction.installmentId,
        });
      }
    }

    return {
      applied,
      shortfalls,
      minimumNetPay,
      capacity: PayrollMoney.fromCents(
        PayrollMoney.toCents(args.gross) -
          PayrollMoney.toCents(args.deductionsBeforeFinance) -
          PayrollMoney.toCents(minimumNetPay),
      ),
    };
  }

  private minimumNetPay(gross: string) {
    const configuredAmount = String(
      this.configService.get<string | number>(
        'PAYROLL_MINIMUM_NET_PAY_AMOUNT',
        '0',
      ),
    );
    const configuredPercentage = String(
      this.configService.get<string | number>(
        'PAYROLL_MINIMUM_NET_PAY_PERCENTAGE',
        '0',
      ),
    );
    const amountFloor = PayrollMoney.toCents(configuredAmount);
    const percentageFloor = PayrollMoney.toCents(
      PayrollMoney.multiplyPercent(gross, configuredPercentage),
    );
    return PayrollMoney.fromCents(
      amountFloor > percentageFloor ? amountFloor : percentageFloor,
    );
  }

  private async buildWarnings(
    companyId: number,
    employeeId: number,
    period: PayrollPeriod,
    bank: EmployeeBankAccount | null,
  ) {
    const warnings: Record<string, unknown>[] = [];
    if (!bank) warnings.push({ code: 'MISSING_BANK_ACCOUNT' });
    if (bank && bank.verification_status !== 'VERIFIED') {
      warnings.push({ code: 'BANK_ACCOUNT_NOT_VERIFIED' });
    }
    const unfinalizedAttendance = await this.attendanceRepository.count({
      where: { companyId, employeeId, finalizedAt: IsNull() },
    });
    if (unfinalizedAttendance > 0) {
      warnings.push({
        code: 'UNFINALIZED_ATTENDANCE',
        count: unfinalizedAttendance,
      });
    }
    return warnings;
  }

  private buildCriticalErrors(args: {
    employee: Employee;
    profile: EmployeePayrollProfile;
    bank: EmployeeBankAccount | null;
    attendanceSummary: { summaryCount: number; unfinalizedCount: number };
    netPay: string;
    periodStart?: string;
  }) {
    const errors: Record<string, unknown>[] = [];
    if (!args.profile.taxpayerIdentificationNumber) {
      errors.push({
        code: 'MISSING_TAX_IDENTIFICATION_NUMBER',
        severity: 'BLOCKER',
      });
    }
    if (!args.profile.socialSecurityNumber) {
      errors.push({
        code: 'MISSING_PENSION_MEMBERSHIP_NUMBER',
        severity: 'BLOCKER',
      });
    }
    if (!args.bank) {
      errors.push({ code: 'MISSING_BANK_ACCOUNT', severity: 'BLOCKER' });
    } else if (args.bank.verification_status !== 'VERIFIED') {
      errors.push({ code: 'BANK_ACCOUNT_NOT_VERIFIED', severity: 'BLOCKER' });
    }
    if (PayrollMoney.toCents(args.netPay) < 0n) {
      errors.push({
        code: 'NEGATIVE_NET_PAY',
        severity: 'BLOCKER',
        net_pay: args.netPay,
      });
    }
    // Only an exit before the period starts is an error; a leaver's final
    // month is legitimately paid (LEAVER_FINAL_MONTH warning).
    if (
      args.employee.exit_date &&
      (!args.periodStart ||
        String(args.employee.exit_date).slice(0, 10) <
          String(args.periodStart).slice(0, 10))
    ) {
      errors.push({
        code: 'TERMINATED_EMPLOYEE_INCLUDED',
        severity: 'BLOCKER',
        exit_date: args.employee.exit_date,
      });
    }
    if (args.attendanceSummary.summaryCount === 0) {
      errors.push({ code: 'MISSING_ATTENDANCE', severity: 'BLOCKER' });
    }
    if (args.attendanceSummary.unfinalizedCount > 0) {
      errors.push({
        code: 'UNFINALIZED_ATTENDANCE',
        severity: 'BLOCKER',
        count: args.attendanceSummary.unfinalizedCount,
      });
    }
    if (!args.employee.cost_center_id) {
      errors.push({ code: 'MISSING_COST_CENTER', severity: 'BLOCKER' });
    }
    return errors;
  }

  private employeeSnapshot(employee: Employee) {
    return {
      id: employee.id,
      employee_no: employee.employee_no,
      full_name: [employee.first_name, employee.middle_name, employee.last_name]
        .filter(Boolean)
        .join(' '),
      branch_id: employee.primary_branch_id,
      branch_name: employee.primary_branch?.name ?? null,
      department_id: employee.primary_department_id,
      department_name: employee.primary_department?.name ?? null,
      position_id: employee.primary_position_id,
      grade_id: employee.grade_id,
      cost_center_id: employee.cost_center_id,
      cost_center_name: employee.cost_center?.name ?? null,
      employment_type: employee.employment_type,
      hire_date: employee.hire_date,
      exit_date: employee.exit_date,
    };
  }

  private bankSnapshot(bank: EmployeeBankAccount) {
    return {
      id: bank.id,
      bank_name: bank.bank_name,
      bank_code: bank.bank_code,
      bank_branch_code: bank.bank_branch_code,
      account_name: bank.account_name,
      account_number_masked: bank.account_number
        ? `${'*'.repeat(Math.max(bank.account_number.length - 4, 0))}${bank.account_number.slice(-4)}`
        : null,
      account_currency: bank.account_currency,
      verification_status: bank.verification_status,
    };
  }
}

function requirePayableRun(run: PayrollRun) {
  if (run.runType === PayrollRunTypeEnum.PARALLEL_TEST)
    throw new ConflictException(
      'Parallel tests are simulations and cannot authorize payment or publish payroll outputs.',
    );
}

@Injectable()
export class PayrollRunService {
  private readonly logger = new Logger(PayrollRunService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly hrAccessService: HrAccessService,
    private readonly calculationService: EmployeePayrollCalculationService,
    private readonly employeeFinancePayrollInstructionService: EmployeeFinancePayrollInstructionService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollPeriod)
    private readonly periodRepository: Repository<PayrollPeriod>,
    @InjectRepository(PayrollRun)
    private readonly runRepository: Repository<PayrollRun>,
    @InjectRepository(EmployeePayrollResult)
    private readonly resultRepository: Repository<EmployeePayrollResult>,
    @InjectRepository(EmployeePayrollLineItem)
    private readonly lineItemRepository: Repository<EmployeePayrollLineItem>,
    @InjectRepository(PayrollRunApproval)
    private readonly approvalRepository: Repository<PayrollRunApproval>,
    @InjectRepository(PayrollDeductionShortfall)
    private readonly shortfallRepository: Repository<PayrollDeductionShortfall>,
    @InjectRepository(PayrollGroup)
    private readonly groupRepository: Repository<PayrollGroup>,
    @Inject(forwardRef(() => TwoFaService))
    @Optional()
    private readonly twoFaService?: TwoFaService,
    @Optional()
    private readonly contractWarnings?: ContractPayrollWarningsService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
    @Optional()
    private readonly approvalWorkflowService?: PayrollApprovalWorkflowService,
    @Optional()
    private readonly recoveryService?: PayrollRecoveryService,
    @Optional()
    private readonly obligationService?: PayrollObligationService,
    @Optional() private readonly setupService?: PayrollSetupService,
  ) {}

  async create(actor: AuthenticatedUser, dto: CreatePayrollRunDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const period = await this.periodRepository.findOne({
      where: { id: dto.payroll_period_id, companyId },
    });
    if (!period) throw new NotFoundException('Payroll period not found.');
    const group = dto.payroll_group_id
      ? await this.groupRepository.findOne({
          where: { id: dto.payroll_group_id, companyId, status: 'ACTIVE' },
        })
      : null;
    if (dto.payroll_group_id && !group) {
      throw new NotFoundException('Payroll group not found.');
    }
    let correctionOf: Record<string, unknown> | null = null;
    if (dto.run_type === PayrollRunTypeEnum.ADJUSTMENT && dto.parent_run_id) {
      const parent = await this.runRepository.findOne({
        where: { id: dto.parent_run_id, companyId },
      });
      if (!parent)
        throw new NotFoundException('Original payroll run not found.');
      if (
        ![PayrollRunStatusEnum.PAID, PayrollRunStatusEnum.CLOSED].includes(
          parent.status,
        )
      ) {
        throw new ConflictException(
          'Correction runs are for paid payroll. Reject, cancel or reverse unpaid payroll instead.',
        );
      }
      correctionOf = {
        run_id: parent.id,
        run_no: parent.runNo,
        period_id: parent.payrollPeriodId,
      };
    }
    const runDraft = {
      companyId,
      payrollPeriodId: period.id,
      payrollGroupId: group?.id ?? null,
      runType: dto.run_type ?? PayrollRunTypeEnum.REGULAR,
      parentRunId: dto.parent_run_id ?? null,
      offboardingRequestId: dto.offboarding_request_id ?? null,
      configurationSnapshot: correctionOf
        ? { correction_of: correctionOf }
        : group
          ? {
              payroll_group: {
                id: group.id,
                code: group.code,
                name: group.name,
                frequency: group.frequency,
                branch_id: group.branchId,
                department_id: group.departmentId,
                employee_category: group.employeeCategory,
                employment_type: group.employmentType,
                currency: group.currency,
              },
            }
          : null,
      createdByCompanyUserId: actor.companyMembershipId ?? actor.id,
    };
    // Run numbers continue from the highest existing sequence (a count can
    // repeat after deletions); a concurrent create retries on collision.
    let run: PayrollRun | null = null;
    for (let attempt = 0; attempt < 5 && !run; attempt += 1) {
      const sequenceRows: Array<{ max: number | string }> =
        await this.runRepository.manager.query(
          `SELECT COALESCE(MAX(NULLIF(regexp_replace(run_no, '^.*-', ''), '')::int), 0) AS max
             FROM payroll_runs WHERE company_id = $1 AND run_no ~ '-[0-9]+$'`,
          [companyId],
        );
      const max = sequenceRows[0]?.max ?? 0;
      const runNo = `PR-${companyId}-${String(Number(max) + 1 + attempt).padStart(6, '0')}`;
      try {
        run = await this.runRepository.manager.transaction(async (manager) => {
          const target = await manager.getRepository(PayrollPeriod).findOne({
            where: { id: period.id, companyId },
            lock: { mode: 'pessimistic_write' },
          });
          if (!target) throw new NotFoundException('Payroll period not found.');
          if (
            target.status === PayrollPeriodStatusEnum.CLOSED &&
            runDraft.runType !== PayrollRunTypeEnum.PARALLEL_TEST
          )
            throw new ConflictException(
              'Choose an open posting period. This payroll period is closed.',
            );
          const runs = manager.getRepository(PayrollRun);
          return runs.save(runs.create({ ...runDraft, runNo }));
        });
      } catch (error) {
        const code =
          (error as { code?: string; driverError?: { code?: string } })
            ?.driverError?.code ?? (error as { code?: string })?.code;
        if (code !== '23505' || attempt === 4) throw error;
      }
    }
    if (!run)
      throw new ConflictException('Could not allocate a payroll run number.');
    await this.auditService.log({
      actor,
      action: 'payroll.run.created',
      entityType: 'PAYROLL_RUN',
      entityId: run.id,
    });
    return run;
  }

  list(actor: AuthenticatedUser, query: PayrollQueryDto) {
    const where: Record<string, unknown> = {
      companyId: this.hrAccessService.ensureActorCompanyId(actor),
    };
    if (query.payroll_period_id)
      where.payrollPeriodId = query.payroll_period_id;
    if (query.status) where.status = query.status;
    return this.runRepository.find({ where, order: { id: 'DESC' } });
  }

  async get(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({ where: { id, companyId } });
    if (!run) throw new NotFoundException('Payroll run not found.');
    const results = await this.resultRepository.find({
      where: { payrollRunId: id, companyId },
      order: { employeeId: 'ASC' },
    });
    const approvals = await this.approvalRepository.find({
      where: { payrollRunId: id, companyId },
      order: { createdAt: 'ASC' },
    });
    return { ...run, results, approvals };
  }

  async process(
    actor: AuthenticatedUser,
    id: number,
    dto: ProcessPayrollRunDto = {},
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({ where: { id, companyId } });
    if (!run) throw new NotFoundException('Payroll run not found.');
    if (
      ![
        PayrollRunStatusEnum.DRAFT,
        PayrollRunStatusEnum.VALIDATION_FAILED,
      ].includes(run.status)
    ) {
      throw new ConflictException(
        'Payroll run cannot be processed in its current status.',
      );
    }
    if (run.runType !== PayrollRunTypeEnum.PARALLEL_TEST)
      await this.setupService?.assertOperational(companyId);
    await this.assertGenerationAuthentication(actor, companyId, run.id, dto);
    const period = await this.periodRepository.findOne({
      where: { id: run.payrollPeriodId, companyId },
    });
    if (!period) throw new NotFoundException('Payroll period not found.');

    const startedAt = new Date();
    const claim = await this.runRepository.update(
      {
        id: run.id,
        companyId,
        status: In([
          PayrollRunStatusEnum.DRAFT,
          PayrollRunStatusEnum.VALIDATION_FAILED,
        ]),
      },
      {
        status: PayrollRunStatusEnum.PROCESSING,
        startedAt,
        calculationHash: null,
        approvedAt: null,
      },
    );
    if (claim.affected !== 1) {
      throw new ConflictException(
        'Payroll run is already being processed or changed by another user.',
      );
    }
    run.status = PayrollRunStatusEnum.PROCESSING;
    run.startedAt = startedAt;
    run.calculationHash = null;
    run.approvedAt = null;

    try {
      if (run.runType === PayrollRunTypeEnum.ADJUSTMENT && run.parentRunId) {
        const pending = await this.runRepository.existsBy({
          companyId,
          parentRunId: run.parentRunId,
          id: Not(run.id),
          status: Not(
            In([
              PayrollRunStatusEnum.DRAFT,
              PayrollRunStatusEnum.VALIDATION_FAILED,
              PayrollRunStatusEnum.CANCELLED,
              PayrollRunStatusEnum.REVERSED,
              PayrollRunStatusEnum.PAID,
              PayrollRunStatusEnum.CLOSED,
            ]),
          ),
        });
        if (pending)
          throw new ConflictException(
            'Finish the previous correction for the original payroll before calculating this one.',
          );
      }
      const previousResults = await this.resultRepository.find({
        where: { payrollRunId: run.id, companyId },
        select: ['id', 'employeeId', 'netPay', 'grossPay', 'calculationHash'],
      });
      const previousByEmployee = new Map(
        previousResults.map((item) => [item.employeeId, item]),
      );
      const previousNetTotal = previousResults.length ? run.netPayTotal : null;
      if (previousResults.length > 0) {
        await this.shortfallRepository.delete({
          companyId,
          employeePayrollResultId: In(previousResults.map((item) => item.id)),
        });
      }
      await this.lineItemRepository.delete({ payrollRunId: run.id, companyId });
      await this.resultRepository.delete({ payrollRunId: run.id, companyId });

      const calculated = await this.calculationService.calculateRun(
        companyId,
        period,
        run,
      );
      // Claim every earning this run pays; refuses anything already paid or
      // being paid by another run (any run type) for the same period.
      if (run.runType !== PayrollRunTypeEnum.PARALLEL_TEST)
        await this.obligationService?.reserveForRun({
          companyId,
          payrollPeriodId: period.id,
          payrollRunId: run.id,
          runType: run.runType,
          employees: calculated.map((item) => ({
            employeeId: item.employee.id,
            lines: item.lineItems,
          })),
        });
      let gross = '0.00';
      let taxable = '0.00';
      let deductions = '0.00';
      let employerContributions = '0.00';
      let net = '0.00';
      let employerCost = '0.00';
      const resultHashes: string[] = [];
      let validationErrorCount = 0;

      for (const item of calculated) {
        const savedResult = await this.resultRepository.save(
          this.resultRepository.create({
            companyId,
            payrollRunId: run.id,
            payrollPeriodId: period.id,
            employeeId: item.employee.id,
            ...item.result,
          }),
        );
        await this.lineItemRepository.save(
          item.lineItems.map((line) =>
            this.lineItemRepository.create({
              companyId,
              payrollRunId: run.id,
              employeePayrollResultId: savedResult.id,
              employeeId: item.employee.id,
              componentCode: line.componentCode!,
              componentName: line.componentName!,
              componentType: line.componentType!,
              amount: line.amount!,
              taxableAmount: line.taxableAmount ?? '0.00',
              employerAmount: line.employerAmount ?? '0.00',
              calculationOrder: line.calculationOrder ?? 100,
              sourceType: line.sourceType!,
              sourceReference: line.sourceReference ?? null,
              calculationSnapshot: line.calculationSnapshot ?? null,
            }),
          ),
        );
        if (item.deductionShortfalls.length > 0) {
          await this.shortfallRepository.save(
            item.deductionShortfalls.map((shortfall) =>
              this.shortfallRepository.create({
                companyId,
                employeePayrollResultId: savedResult.id,
                componentCode: shortfall.componentCode,
                requestedAmount: shortfall.requestedAmount,
                appliedAmount: shortfall.appliedAmount,
                deferredAmount: shortfall.deferredAmount,
                status: 'OPEN',
              }),
            ),
          );
        }
        if (savedResult.status === EmployeePayrollResultStatusEnum.ERROR) {
          validationErrorCount += 1;
        }
        gross = PayrollMoney.add(gross, savedResult.grossPay);
        taxable = PayrollMoney.add(taxable, savedResult.taxablePay);
        deductions = PayrollMoney.add(
          deductions,
          savedResult.employeeDeductions,
        );
        employerContributions = PayrollMoney.add(
          employerContributions,
          savedResult.employerContributions,
        );
        net = PayrollMoney.add(net, savedResult.netPay);
        employerCost = PayrollMoney.add(employerCost, savedResult.employerCost);
        resultHashes.push(savedResult.calculationHash);
      }

      if (
        !this.configService.get<boolean>(
          'PAYROLL_ALLOW_NEGATIVE_NET_PAY',
          false,
        ) &&
        PayrollMoney.toCents(net) < 0n
      ) {
        run.status = PayrollRunStatusEnum.VALIDATION_FAILED;
        await this.runRepository.save(run);
        throw new BadRequestException('Payroll net pay cannot be negative.');
      }

      run.employeeCount = calculated.length;
      run.grossTotal = gross;
      run.taxableTotal = taxable;
      run.deductionTotal = deductions;
      run.employerContributionTotal = employerContributions;
      run.netPayTotal = net;
      run.totalEmployerCost = employerCost;
      run.calculationHash = hashSnapshot(resultHashes);
      run.calculatedAt = new Date();
      // The approval workflow in force now is frozen onto the run, so later
      // configuration changes never alter a run already in approval.
      const approvalWorkflow = this.approvalWorkflowService
        ? await this.approvalWorkflowService.resolveSnapshot(companyId, {
            payrollGroupId: run.payrollGroupId,
            branchId:
              (
                run.configurationSnapshot?.payroll_group as
                  | { branch_id?: number | null }
                  | undefined
              )?.branch_id ?? null,
          })
        : runApprovalWorkflow({});
      run.configurationSnapshot = {
        ...(run.configurationSnapshot ?? {}),
        approval_workflow: approvalWorkflow,
      };
      run.status =
        validationErrorCount > 0
          ? PayrollRunStatusEnum.VALIDATION_FAILED
          : run.runType === PayrollRunTypeEnum.PARALLEL_TEST
            ? PayrollRunStatusEnum.CALCULATED
            : pendingStatusForStage(approvalWorkflow.stages[0].stage);
      // Recalculation leaves a record of what changed against the previous
      // calculation (after a rejection or late adjustment).
      let revision: Record<string, unknown> | null = null;
      if (previousResults.length > 0) {
        const currentResults = await this.resultRepository.find({
          where: { payrollRunId: run.id, companyId },
          select: ['employeeId', 'netPay', 'calculationHash'],
        });
        const currentIds = new Set(
          currentResults.map((item) => item.employeeId),
        );
        const changes: Record<string, unknown>[] = [];
        for (const current of currentResults) {
          const previous = previousByEmployee.get(current.employeeId);
          if (!previous) {
            changes.push({
              employee_id: current.employeeId,
              change: 'ADDED',
              net_pay: current.netPay,
            });
          } else if (previous.calculationHash !== current.calculationHash) {
            changes.push({
              employee_id: current.employeeId,
              change: 'CHANGED',
              previous_net_pay: previous.netPay,
              net_pay: current.netPay,
            });
          }
        }
        for (const previous of previousResults) {
          if (!currentIds.has(previous.employeeId)) {
            changes.push({
              employee_id: previous.employeeId,
              change: 'REMOVED',
              previous_net_pay: previous.netPay,
            });
          }
        }
        revision = {
          recalculated_at: new Date().toISOString(),
          previous_net_pay_total: previousNetTotal,
          net_pay_total: run.netPayTotal,
          change_count: changes.length,
          changes: changes.slice(0, 500),
        };
        run.configurationSnapshot = {
          ...(run.configurationSnapshot ?? {}),
          last_revision: revision,
        };
      }
      await this.auditService.log({
        actor,
        action: revision
          ? 'payroll.run.recalculated'
          : 'payroll.run.calculated',
        entityType: 'PAYROLL_RUN',
        entityId: run.id,
        summary: {
          employee_count: run.employeeCount,
          net_pay_total: run.netPayTotal,
          validation_error_count: validationErrorCount,
          ...(revision ? { revision } : {}),
        },
      });
      return await this.runRepository.save(run);
    } catch (error) {
      // A failed calculation must not keep claiming payment obligations.
      await this.obligationService
        ?.releaseForRun(companyId, run.id)
        .catch(() => undefined);
      if (run.status !== PayrollRunStatusEnum.VALIDATION_FAILED) {
        const partialResults = await this.resultRepository.find({
          where: { payrollRunId: run.id, companyId },
          select: ['id'],
        });
        if (partialResults.length > 0) {
          await this.shortfallRepository.delete({
            companyId,
            employeePayrollResultId: In(partialResults.map((item) => item.id)),
          });
        }
        await this.lineItemRepository.delete({
          payrollRunId: run.id,
          companyId,
        });
        await this.resultRepository.delete({ payrollRunId: run.id, companyId });
        run.status = PayrollRunStatusEnum.VALIDATION_FAILED;
        run.employeeCount = 0;
        run.grossTotal = '0.00';
        run.taxableTotal = '0.00';
        run.deductionTotal = '0.00';
        run.employerContributionTotal = '0.00';
        run.netPayTotal = '0.00';
        run.totalEmployerCost = '0.00';
        run.calculationHash = null;
        run.calculatedAt = null;
        await this.runRepository.save(run).catch(() => undefined);
      }
      throw error;
    }
  }

  private async assertGenerationAuthentication(
    actor: AuthenticatedUser,
    companyId: number,
    runId: number,
    dto: ProcessPayrollRunDto,
  ) {
    await this.runRepository.manager.query(
      `INSERT INTO payroll_security_policies (company_id, allow_verified_login, allow_fresh_authenticator)
       VALUES ($1, FALSE, TRUE) ON CONFLICT (company_id) DO NOTHING`,
      [companyId],
    );
    const policy = await this.runRepository.manager
      .getRepository(PayrollSecurityPolicy)
      .findOne({ where: { companyId } });
    if (
      !policy ||
      (!policy.allowVerifiedLogin && !policy.allowFreshAuthenticator)
    ) {
      throw new ForbiddenException(
        'Payroll generation is disabled until at least one 2FA method is enabled.',
      );
    }

    const actorId = actor.companyMembershipId ?? actor.id;
    if (policy.allowVerifiedLogin && actor.twoFactorVerified) {
      await this.auditService.log({
        actor,
        action: 'payroll.run.generation_2fa_verified',
        entityType: 'PAYROLL_RUN',
        entityId: runId,
        summary: { method: 'verified_login' },
      });
      return;
    }

    if (!policy.allowFreshAuthenticator) {
      throw new ForbiddenException(
        'Payroll generation requires signing in with verified two-factor authentication.',
      );
    }
    if (!dto.authenticator_code) {
      throw new BadRequestException(
        'Enter a fresh six-digit authenticator code to generate this payroll run.',
      );
    }
    if (!this.twoFaService) {
      throw new ForbiddenException(
        'Payroll authenticator verification is unavailable.',
      );
    }
    const valid = await this.twoFaService.verifyPayrollAuthenticatorCode(
      actor.id,
      dto.authenticator_code,
    );
    if (!valid) {
      await this.auditService.log({
        actor,
        action: 'payroll.run.generation_2fa_denied',
        entityType: 'PAYROLL_RUN',
        entityId: runId,
        summary: { reason: 'invalid_authenticator_code' },
      });
      throw new UnauthorizedException('Invalid or expired authenticator code.');
    }

    const secret =
      this.configService.get<string>('JWT_ACCESS_SECRET') ??
      this.configService.get<string>('JWT_SECRET');
    if (!secret) {
      throw new ForbiddenException(
        'Payroll generation challenge signing is not configured.',
      );
    }
    const challengeFingerprint = createHmac('sha256', secret)
      .update(
        `payroll-run-generation:${companyId}:${actorId}:${dto.authenticator_code}`,
      )
      .digest('hex');
    try {
      await this.runRepository.manager.transaction(async (manager) => {
        await manager.query('SELECT pg_advisory_xact_lock($1, $2)', [
          companyId,
          actorId,
        ]);
        const challenges = manager.getRepository(PayrollGenerationChallenge);
        const now = new Date();
        await challenges.delete({ expiresAt: LessThanOrEqual(now) });
        const alreadyUsed = await challenges.findOne({
          where: {
            companyId,
            actorCompanyUserId: actorId,
            challengeFingerprint,
          },
        });
        if (alreadyUsed) {
          throw new ConflictException(
            'This authenticator code has already been used for payroll generation.',
          );
        }
        await challenges.save(
          challenges.create({
            companyId,
            actorCompanyUserId: actorId,
            payrollRunId: runId,
            challengeFingerprint,
            expiresAt: new Date(now.getTime() + 2 * 60 * 1000),
          }),
        );
      });
    } catch (error) {
      if (error instanceof ConflictException) {
        await this.auditService.log({
          actor,
          action: 'payroll.run.generation_2fa_denied',
          entityType: 'PAYROLL_RUN',
          entityId: runId,
          summary: { reason: 'replayed_authenticator_code' },
        });
      }
      throw error;
    }
    await this.auditService.log({
      actor,
      action: 'payroll.run.generation_2fa_verified',
      entityType: 'PAYROLL_RUN',
      entityId: runId,
      summary: { method: 'fresh_authenticator' },
    });
  }

  async approve(
    actor: AuthenticatedUser,
    id: number,
    dto: ApprovePayrollRunDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const actorMembershipId = actor.companyMembershipId ?? actor.id;
    return this.runRepository.manager.transaction(async (manager) => {
      const runs = manager.getRepository(PayrollRun);
      const approvals = manager.getRepository(PayrollRunApproval);
      const run = await runs
        .createQueryBuilder('run')
        .setLock('pessimistic_write')
        .where('run.id = :id AND run.companyId = :companyId', { id, companyId })
        .getOne();
      if (!run) throw new NotFoundException('Payroll run not found.');
      requirePayableRun(run);
      if (
        !run.calculationHash ||
        run.calculationHash !== dto.calculation_hash
      ) {
        throw new ConflictException(
          'Approval hash must match current payroll hash.',
        );
      }
      if (run.createdByCompanyUserId === actorMembershipId) {
        throw new ForbiddenException(
          'Payroll creator cannot approve the same run.',
        );
      }
      this.assertApprovalStage(run, dto.stage);
      assertStageAuthority({
        workflow: runApprovalWorkflow(run),
        stage: dto.stage,
        actorCompanyUserId: actorMembershipId,
        netPayTotal: run.netPayTotal,
      });
      const priorApprovals = await approvals.find({
        where: {
          companyId,
          payrollRunId: run.id,
          calculationHash: dto.calculation_hash,
          approvedByCompanyUserId: actorMembershipId,
          decision: PayrollApprovalDecisionEnum.APPROVED,
        },
      });
      if (
        priorApprovals.some((approval) =>
          this.isFromCurrentCalculation(run, approval),
        )
      ) {
        throw new ForbiddenException(
          'Payroll approver cannot approve multiple stages for the same run.',
        );
      }

      await approvals.save(
        approvals.create({
          companyId,
          payrollRunId: run.id,
          stage: dto.stage,
          decision: PayrollApprovalDecisionEnum.APPROVED,
          calculationHash: dto.calculation_hash,
          calculationStartedAt: run.startedAt ?? null,
          approvedByCompanyUserId: actorMembershipId,
          comments: dto.comments ?? null,
        }),
      );
      run.status = nextStatusAfterStage(runApprovalWorkflow(run), dto.stage);
      if (run.status === PayrollRunStatusEnum.APPROVED)
        run.approvedAt = new Date();
      const saved = await runs.save(run);
      const auditRepository = manager.getRepository(PayrollAuditLog);
      await auditRepository.save(
        auditRepository.create({
          companyId,
          actorCompanyUserId: actor.companyMembershipId ?? null,
          action: 'payroll.run.approved',
          entityType: 'PAYROLL_RUN',
          entityId: String(run.id),
          summary: { stage: dto.stage },
          beforeValues: { status: this.statusBeforeApproval(dto.stage) },
          afterValues: {
            status: saved.status,
            stage: dto.stage,
            calculation_hash: dto.calculation_hash,
          },
          ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
        }),
      );
      return saved;
    });
  }

  /**
   * Rejects the run at its current approval stage and returns it to DRAFT so
   * the preparer can correct inputs and reprocess. Clearing the hash voids
   * every earlier approval; approvals are also scoped to the latest
   * calculation start, so an identical recalculation still needs fresh sign-off.
   */
  async reject(actor: AuthenticatedUser, id: number, dto: RejectPayrollRunDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const actorMembershipId = actor.companyMembershipId ?? actor.id;
    const reason = dto.reason?.trim();
    if (!reason) {
      throw new BadRequestException('A rejection reason is required.');
    }
    const rejected = await this.runRepository.manager.transaction(
      async (manager) => {
        const runs = manager.getRepository(PayrollRun);
        const approvals = manager.getRepository(PayrollRunApproval);
        const run = await runs
          .createQueryBuilder('run')
          .setLock('pessimistic_write')
          .where('run.id = :id AND run.companyId = :companyId', {
            id,
            companyId,
          })
          .getOne();
        if (!run) throw new NotFoundException('Payroll run not found.');
        if (
          !run.calculationHash ||
          run.calculationHash !== dto.calculation_hash
        ) {
          throw new ConflictException(
            'Rejection hash must match current payroll hash.',
          );
        }
        if (run.createdByCompanyUserId === actorMembershipId) {
          throw new ForbiddenException(
            'Payroll creator cannot reject the same run.',
          );
        }
        this.assertApprovalStage(run, dto.stage);

        await approvals.save(
          approvals.create({
            companyId,
            payrollRunId: run.id,
            stage: dto.stage,
            decision: PayrollApprovalDecisionEnum.REJECTED,
            calculationHash: dto.calculation_hash,
            calculationStartedAt: run.startedAt ?? null,
            approvedByCompanyUserId: actorMembershipId,
            comments: reason,
          }),
        );
        const previousStatus = run.status;
        run.status = PayrollRunStatusEnum.DRAFT;
        run.calculationHash = null;
        run.approvedAt = null;
        const saved = await runs.save(run);
        const auditRepository = manager.getRepository(PayrollAuditLog);
        await auditRepository.save(
          auditRepository.create({
            companyId,
            actorCompanyUserId: actor.companyMembershipId ?? null,
            action: 'payroll.run.rejected',
            entityType: 'PAYROLL_RUN',
            entityId: String(run.id),
            summary: { stage: dto.stage, reason },
            beforeValues: {
              status: previousStatus,
              calculation_hash: dto.calculation_hash,
            },
            afterValues: { status: saved.status },
            ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
          }),
        );
        return saved;
      },
    );
    if (rejected.createdByCompanyUserId && this.notificationsService) {
      void this.notificationsService
        .createAndPush({
          company_id: companyId,
          sender_company_user_id: actor.companyMembershipId ?? null,
          receiver_company_user_id: rejected.createdByCompanyUserId,
          type: NotificationTypeEnum.GENERAL,
          category: NotificationCategoryEnum.HR,
          priority: NotificationPriorityEnum.HIGH,
          title: 'Payroll run rejected',
          message: `Payroll run ${rejected.runNo ?? `#${rejected.id}`} was rejected at ${dto.stage} stage: ${reason}`,
          related_module: 'payroll',
          entity_type: 'PAYROLL_RUN',
          entity_id: rejected.id,
          action_url: '/dashboard/operations/payroll',
          dedupe_key: `payroll:run-rejected:${rejected.id}:${dto.calculation_hash}`,
          metadata: { stage: dto.stage },
        })
        .catch((error: unknown) =>
          this.logger.warn(
            `Payroll rejection notification failed for run ${rejected.id}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
    return rejected;
  }

  private isFromCurrentCalculation(
    run: PayrollRun,
    approval: PayrollRunApproval,
  ) {
    if (!run.startedAt) return true;
    if (approval.calculationStartedAt) {
      return (
        new Date(approval.calculationStartedAt).getTime() ===
        new Date(run.startedAt).getTime()
      );
    }
    // Legacy rows without a recorded round.
    return approval.createdAt >= run.startedAt;
  }

  /**
   * Reverses a locked run whose salaries were never confirmed paid.
   *
   * Preconditions, each checked rather than assumed:
   * - no salary payment is confirmed (no PAID result, no matched/partial
   *   statement line) — recovering paid salary is a policy decision and must
   *   go through a correction run instead;
   * - any posted journal has already been reversed through the accounting
   *   reversal (which also reverses loan ledger postings);
   * - any generated bank file is confirmed withdrawn by the actor.
   * Calculations, approvals and outputs are kept; only statuses change.
   */
  async reverseRun(
    actor: AuthenticatedUser,
    id: number,
    dto: ReversePayrollRunDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const reason = dto.reason?.trim();
    if (!reason) {
      throw new BadRequestException('A reversal reason is required.');
    }
    const reversible = [
      PayrollRunStatusEnum.LOCKED,
      PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
      PayrollRunStatusEnum.PAID,
    ];
    return this.runRepository.manager.transaction(async (manager) => {
      const runs = manager.getRepository(PayrollRun);
      const run = await runs
        .createQueryBuilder('run')
        .setLock('pessimistic_write')
        .where('run.id = :id AND run.companyId = :companyId', { id, companyId })
        .getOne();
      if (!run) throw new NotFoundException('Payroll run not found.');
      if (run.status === PayrollRunStatusEnum.REVERSED) {
        throw new ConflictException('Payroll run is already reversed.');
      }
      if (!reversible.includes(run.status)) {
        throw new ConflictException(
          'Only locked payroll can be reversed. Cancel unlocked payroll instead.',
        );
      }
      const paidResults = await manager
        .getRepository(EmployeePayrollResult)
        .count({
          where: {
            companyId,
            payrollRunId: run.id,
            status: EmployeePayrollResultStatusEnum.PAID,
          },
        });
      const confirmedLines = await manager
        .getRepository(PayrollPaymentImportLine)
        .count({
          where: {
            companyId,
            payrollRunId: run.id,
            matchStatus: In(['MATCHED', 'PARTIAL']),
          },
        });
      if (paidResults > 0 || confirmedLines > 0) {
        throw new ConflictException(
          'Salary payments are confirmed for this run. Reversing would not recover them; use a correction run for the affected employees.',
        );
      }
      const openJournal = await manager
        .getRepository(PayrollJournalBatch)
        .findOne({
          where: {
            companyId,
            payrollRunId: run.id,
            status: Not(PayrollOutputStatusEnum.CANCELLED),
          },
        });
      if (openJournal) {
        throw new ConflictException(
          `Reverse payroll journal ${openJournal.batchNo} first, then reverse the run.`,
        );
      }
      const bankBatches = manager.getRepository(PayrollBankBatch);
      const liveBatches = await bankBatches.find({
        where: {
          companyId,
          payrollRunId: run.id,
          status: Not(PayrollOutputStatusEnum.CANCELLED),
        },
      });
      if (liveBatches.length && !dto.bank_file_withdrawn) {
        throw new ConflictException(
          'A bank payment file exists for this run. Confirm it was not submitted to the bank, or was withdrawn, before reversing.',
        );
      }
      for (const batch of liveBatches) {
        batch.status = PayrollOutputStatusEnum.CANCELLED;
        await bankBatches.save(batch);
      }
      // Unposted loan deductions return to OPEN; posted ones were reversed
      // with the journal. Re-running is idempotent.
      await this.obligationService?.releaseForRun(companyId, run.id);
      await this.employeeFinancePayrollInstructionService.reversePayrollRun(
        companyId,
        run.id,
      );
      await manager
        .getRepository(EmployeePayrollResult)
        .update(
          { companyId, payrollRunId: run.id },
          { status: EmployeePayrollResultStatusEnum.REVERSED },
        );
      const previousStatus = run.status;
      run.status = PayrollRunStatusEnum.REVERSED;
      const saved = await runs.save(run);
      await manager.getRepository(PayrollPeriod).update(
        {
          id: run.payrollPeriodId,
          companyId,
          status: In([
            PayrollPeriodStatusEnum.LOCKED,
            PayrollPeriodStatusEnum.APPROVED,
            PayrollPeriodStatusEnum.PAID,
          ]),
        },
        { status: PayrollPeriodStatusEnum.OPEN },
      );
      const auditRepository = manager.getRepository(PayrollAuditLog);
      await auditRepository.save(
        auditRepository.create({
          companyId,
          actorCompanyUserId: actor.companyMembershipId ?? null,
          action: 'payroll.run.reversed',
          entityType: 'PAYROLL_RUN',
          entityId: String(run.id),
          summary: {
            reason,
            cancelled_bank_batches: liveBatches.map((batch) => batch.batchNo),
          },
          beforeValues: { status: previousStatus },
          afterValues: { status: saved.status },
          ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
        }),
      );
      return saved;
    });
  }

  /**
   * Cancels a run that has no financial effects yet (nothing locked, paid,
   * or posted). Calculations, approvals and history are kept; unposted loan
   * reservations go back to OPEN for the next run.
   */
  async cancel(actor: AuthenticatedUser, id: number, dto: PayrollReasonDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const reason = dto.reason?.trim();
    if (!reason) {
      throw new BadRequestException('A cancellation reason is required.');
    }
    const cancellable = [
      PayrollRunStatusEnum.DRAFT,
      PayrollRunStatusEnum.VALIDATION_FAILED,
      PayrollRunStatusEnum.PENDING_HR_APPROVAL,
      PayrollRunStatusEnum.PENDING_FINANCE_APPROVAL,
      PayrollRunStatusEnum.PENDING_MANAGEMENT_APPROVAL,
      PayrollRunStatusEnum.APPROVED,
    ];
    const run = await this.runRepository.findOne({ where: { id, companyId } });
    if (!run) throw new NotFoundException('Payroll run not found.');
    if (!cancellable.includes(run.status)) {
      throw new ConflictException(
        run.status === PayrollRunStatusEnum.CANCELLED
          ? 'Payroll run is already cancelled.'
          : 'Locked, paid or closed payroll cannot be cancelled. Use reversal or a correction run.',
      );
    }
    const previousStatus = run.status;
    const claim = await this.runRepository.manager.transaction(
      async (manager) => {
        await manager.getRepository(PayrollPeriod).findOneOrFail({
          where: { id: run.payrollPeriodId, companyId },
          lock: { mode: 'pessimistic_write' },
        });
        const runs = manager.getRepository(PayrollRun);
        const claim = await runs.update(
          { id: run.id, companyId, status: In(cancellable) },
          { status: PayrollRunStatusEnum.CANCELLED },
        );
        if (
          claim.affected &&
          (await runs.existsBy({
            companyId,
            payrollPeriodId: run.payrollPeriodId,
            status: PayrollRunStatusEnum.CLOSED,
          }))
        )
          await this.closeFinishedPeriod(
            manager,
            companyId,
            run.payrollPeriodId,
          );
        return claim;
      },
    );
    if (!claim.affected) {
      throw new ConflictException(
        'Payroll run changed status while cancelling. Refresh and try again.',
      );
    }
    await this.obligationService?.releaseForRun(companyId, run.id);
    await this.employeeFinancePayrollInstructionService.releaseForPayrollRun(
      companyId,
      run.id,
    );
    await this.auditService.log({
      actor,
      action: 'payroll.run.cancelled',
      entityType: 'PAYROLL_RUN',
      entityId: run.id,
      summary: { reason },
      beforeValues: { status: previousStatus },
      afterValues: { status: PayrollRunStatusEnum.CANCELLED },
    });
    return this.runRepository.findOne({ where: { id: run.id, companyId } });
  }

  async lock(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({ where: { id, companyId } });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    if (run.status !== PayrollRunStatusEnum.APPROVED) {
      throw new ConflictException('Only approved payroll can be locked.');
    }
    const approvals = await this.approvalRepository.find({
      where: { companyId, payrollRunId: run.id },
      order: { createdAt: 'ASC' },
    });
    const requiredStages = runApprovalWorkflow(run).stages.map(
      (item) => item.stage,
    );
    const validApprovals = approvals.filter(
      (approval) =>
        approval.decision === PayrollApprovalDecisionEnum.APPROVED &&
        approval.calculationHash === run.calculationHash &&
        this.isFromCurrentCalculation(run, approval),
    );
    const approverIds = new Set(
      validApprovals.map((approval) => approval.approvedByCompanyUserId),
    );
    if (
      requiredStages.some(
        (stage) => !validApprovals.some((approval) => approval.stage === stage),
      ) ||
      approverIds.size !== requiredStages.length ||
      approverIds.has(run.createdByCompanyUserId)
    ) {
      throw new ConflictException(
        'Payroll cannot be locked until every stage of the run approval workflow approves the current calculation as distinct non-maker users.',
      );
    }
    // Contract warnings never block pay, but HR must acknowledge them first.
    await this.contractWarnings?.assertAcknowledged(companyId, run.id);
    run.status = PayrollRunStatusEnum.LOCKED;
    run.lockedAt = new Date();
    await this.resultRepository.update(
      { payrollRunId: run.id, companyId },
      { status: EmployeePayrollResultStatusEnum.LOCKED },
    );
    await this.periodRepository.update(
      { id: run.payrollPeriodId, companyId },
      { status: PayrollPeriodStatusEnum.LOCKED, lockedAt: new Date() },
    );
    await this.employeeFinancePayrollInstructionService.lockForPayrollRun(
      companyId,
      run.id,
    );
    await this.auditService.log({
      actor,
      action: 'payroll.run.locked',
      entityType: 'PAYROLL_RUN',
      entityId: run.id,
    });
    return this.runRepository.save(run);
  }

  async eligibility(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({ where: { id, companyId } });
    if (!run) throw new NotFoundException('Payroll run not found.');
    const period = await this.periodRepository.findOne({
      where: { id: run.payrollPeriodId, companyId },
    });
    if (!period) throw new NotFoundException('Payroll period not found.');
    return {
      payroll_run_id: run.id,
      ...(await this.calculationService.buildEligibility(
        companyId,
        period,
        run,
      )),
    };
  }

  async validate(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({ where: { id, companyId } });
    if (!run) throw new NotFoundException('Payroll run not found.');
    const results = await this.resultRepository.find({
      where: { companyId, payrollRunId: run.id },
      order: { employeeId: 'ASC' },
    });
    const issues = results.flatMap((result) => [
      ...((result.errors ?? []).map((issue) => ({
        employee_id: result.employeeId,
        payroll_result_id: result.id,
        severity: issue.severity ?? 'BLOCKER',
        ...issue,
      })) as Record<string, unknown>[]),
      ...((result.warnings ?? []).map((issue) => ({
        employee_id: result.employeeId,
        payroll_result_id: result.id,
        severity: issue.severity ?? 'WARNING',
        ...issue,
      })) as Record<string, unknown>[]),
    ]);
    return {
      payroll_run_id: run.id,
      status: run.status,
      blocker_count: issues.filter((issue) => issue.severity === 'BLOCKER')
        .length,
      warning_count: issues.filter((issue) => issue.severity === 'WARNING')
        .length,
      info_count: issues.filter((issue) => issue.severity === 'INFO').length,
      issues,
    };
  }

  /**
   * Manual payment confirmation (when no bank statement is imported). It is
   * an evidence-backed attestation: bank reference, value date and a note are
   * required and stored as a MANUAL_CONFIRMED reconciliation, and the run's
   * preparer cannot confirm their own payroll. Generating a bank file is
   * never treated as payment.
   */
  async markPaid(
    actor: AuthenticatedUser,
    id: number,
    dto: ConfirmPayrollPaymentDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const actorMembershipId = actor.companyMembershipId ?? actor.id;
    const reference = dto?.payment_reference?.trim();
    const note = dto?.confirmation_note?.trim();
    if (!reference || !dto?.payment_date || !note) {
      throw new BadRequestException(
        'Payment reference, payment date and a confirmation note are required to confirm payment manually.',
      );
    }
    const payable = [
      PayrollRunStatusEnum.LOCKED,
      PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
    ];
    const run = await this.runRepository.findOne({ where: { id, companyId } });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    if (!payable.includes(run.status)) {
      throw new ConflictException('Only locked payroll can be marked paid.');
    }
    if (run.createdByCompanyUserId === actorMembershipId) {
      throw new ForbiddenException(
        'The payroll preparer cannot confirm payment of the same run.',
      );
    }
    const claim = await this.runRepository.update(
      { id: run.id, companyId, status: In(payable) },
      { status: PayrollRunStatusEnum.PAID },
    );
    if (!claim.affected) {
      throw new ConflictException(
        'Payroll run changed status while confirming payment. Refresh and try again.',
      );
    }
    run.status = PayrollRunStatusEnum.PAID;
    const payableResultStatuses = [
      EmployeePayrollResultStatusEnum.LOCKED,
      EmployeePayrollResultStatusEnum.APPROVED,
      EmployeePayrollResultStatusEnum.CALCULATED,
      EmployeePayrollResultStatusEnum.WARNING,
    ];
    const paidResults = await this.resultRepository.find({
      where: {
        payrollRunId: run.id,
        companyId,
        status: In(payableResultStatuses),
      },
      select: { id: true, employeeId: true, netPay: true },
    });
    await this.resultRepository.update(
      {
        payrollRunId: run.id,
        companyId,
        status: In(payableResultStatuses),
      },
      { status: EmployeePayrollResultStatusEnum.PAID },
    );
    const totalPaid = paidResults.reduce(
      (sum, result) => PayrollMoney.add(sum, result.netPay),
      '0.00',
    );
    const reconciliations = this.runRepository.manager.getRepository(
      PayrollPaymentReconciliation,
    );
    await reconciliations.save(
      reconciliations.create({
        companyId,
        payrollRunId: run.id,
        bankBatchId: null,
        paymentReference: reference,
        paymentDate: dto.payment_date,
        expectedAmount: totalPaid,
        paidAmount: totalPaid,
        varianceAmount: '0.00',
        status: 'MANUAL_CONFIRMED',
        snapshot: {
          confirmation_note: note,
          employee_count: paidResults.length,
        },
        reconciledByCompanyUserId: actorMembershipId,
      }),
    );
    for (const result of paidResults) {
      await this.employeeFinancePayrollInstructionService.postForPaidPayrollResult(
        companyId,
        run.id,
        result.employeeId,
      );
      await this.obligationService?.settleForEmployee(
        companyId,
        run.id,
        result.employeeId,
      );
      await this.recoveryService?.postForPaidPayrollResult(
        companyId,
        run.id,
        result.employeeId,
      );
    }
    await this.periodRepository.update(
      { id: run.payrollPeriodId, companyId },
      { status: PayrollPeriodStatusEnum.PAID },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.run.paid',
      entityType: 'PAYROLL_RUN',
      entityId: run.id,
      summary: {
        method: 'MANUAL_CONFIRMATION',
        payment_reference: reference,
        payment_date: dto.payment_date,
        total_paid: totalPaid,
        note,
      },
    });
    return this.runRepository.findOne({ where: { id: run.id, companyId } });
  }

  /** Caller holds the period lock so creation and closure cannot cross. */
  private async closeFinishedPeriod(
    manager: EntityManager,
    companyId: number,
    periodId: number,
  ) {
    const unfinished = await manager.getRepository(PayrollRun).existsBy({
      companyId,
      payrollPeriodId: periodId,
      runType: Not(PayrollRunTypeEnum.PARALLEL_TEST),
      status: Not(
        In([
          PayrollRunStatusEnum.CLOSED,
          PayrollRunStatusEnum.CANCELLED,
          PayrollRunStatusEnum.REVERSED,
        ]),
      ),
    });
    if (!unfinished)
      await manager
        .getRepository(PayrollPeriod)
        .update(
          { id: periodId, companyId },
          { status: PayrollPeriodStatusEnum.CLOSED },
        );
    return !unfinished;
  }

  async close(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.runRepository.manager.transaction(async (manager) => {
      const runs = manager.getRepository(PayrollRun);
      const periods = manager.getRepository(PayrollPeriod);
      const identity = await runs.findOne({
        where: { id, companyId },
        select: { payrollPeriodId: true },
      });
      if (!identity) throw new NotFoundException('Payroll run not found.');
      await periods.findOneOrFail({
        where: { id: identity.payrollPeriodId, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      const run = await runs.findOneOrFail({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      requirePayableRun(run);
      if (run.status === PayrollRunStatusEnum.CLOSED) {
        await this.closeFinishedPeriod(manager, companyId, run.payrollPeriodId);
        return run;
      }
      if (run.status !== PayrollRunStatusEnum.PAID) {
        throw new ConflictException('Only paid payroll can be closed.');
      }
      const [results, journal, payslips] = await Promise.all([
        manager
          .getRepository(EmployeePayrollResult)
          .find({ where: { companyId, payrollRunId: id } }),
        manager.getRepository(PayrollJournalBatch).findOne({
          where: { companyId, payrollRunId: id },
        }),
        manager.getRepository(Payslip).find({
          where: { companyId, payrollRunId: id },
        }),
      ]);
      const issues: string[] = [];
      if (
        !results.length ||
        results.some(
          (result) => result.status !== EmployeePayrollResultStatusEnum.PAID,
        )
      ) {
        issues.push('All employee payroll results must be confirmed paid.');
      }
      const resultNet = results.reduce(
        (sum, result) => PayrollMoney.add(sum, result.netPay),
        '0.00',
      );
      if (
        PayrollMoney.toCents(resultNet) !==
        PayrollMoney.toCents(run.netPayTotal)
      ) {
        issues.push('Employee net pay must match the payroll run total.');
      }
      if (
        !journal ||
        journal.status !== PayrollOutputStatusEnum.POSTED ||
        PayrollMoney.toCents(journal.debitTotal) !==
          PayrollMoney.toCents(journal.creditTotal)
      ) {
        issues.push('A balanced, posted payroll journal is required.');
      }
      const publishedResults = new Set(
        payslips
          .filter(
            (payslip) =>
              payslip.status === PayrollOutputStatusEnum.PUBLISHED &&
              payslip.publishedAt &&
              payslip.documentId,
          )
          .map((payslip) => payslip.employeePayrollResultId),
      );
      if (results.some((result) => !publishedResults.has(result.id))) {
        issues.push(
          'A published payslip document is required for each employee.',
        );
      }
      if (issues.length) {
        throw new ConflictException({
          message: 'Payroll is not ready to close.',
          issues,
        });
      }
      const liabilities = await statutoryLiabilities(manager, companyId, [id]);
      for (const liability of liabilities) {
        const matching = journal!.entries.filter(
          (entry) => entry.component_code === liability.component_code,
        );
        const posted = PayrollMoney.add(
          ...matching.map((entry) => String(entry.amount)),
        );
        if (
          PayrollMoney.toCents(posted) !==
          PayrollMoney.toCents(liability.liability_amount)
        )
          throw new ConflictException(
            'Posted journal does not reconcile with ' +
              liability.component_code +
              '.',
          );
      }
      const archive = {
        closed_at: new Date().toISOString(),
        calculation_hash: run.calculationHash,
        gross: run.grossTotal,
        deductions: run.deductionTotal,
        net_pay: run.netPayTotal,
        employer_cost: run.totalEmployerCost,
        journal_batch: journal!.batchNo,
        statutory_liabilities: liabilities,
        employees: results.map((result) => ({
          employee_id: result.employeeId,
          result_id: result.id,
          net_pay: result.netPay,
          payslip_id: payslips.find(
            (slip) => slip.employeePayrollResultId === result.id,
          )?.id,
        })),
      };
      await manager.query(
        'INSERT INTO payroll_closure_archives(company_id,payroll_run_id,snapshot) VALUES ($1,$2,$3::jsonb)',
        [companyId, id, JSON.stringify(archive)],
      );
      run.status = PayrollRunStatusEnum.CLOSED;
      await runs.save(run);
      const periodClosed = await this.closeFinishedPeriod(
        manager,
        companyId,
        run.payrollPeriodId,
      );
      await manager.getRepository(PayrollAuditLog).save({
        companyId,
        actorCompanyUserId: actor.companyMembershipId ?? null,
        action: 'payroll.run.closed',
        entityType: 'PAYROLL_RUN',
        entityId: String(id),
        summary: { period_closed: periodClosed },
        ipAddress: getRequestAuditContext().ipAddress?.slice(0, 64) ?? null,
      });
      return run;
    });
  }

  private assertApprovalStage(
    run: PayrollRun,
    stage: PayrollApprovalStageEnum,
  ) {
    const expected =
      run.status === PayrollRunStatusEnum.PENDING_HR_APPROVAL
        ? PayrollApprovalStageEnum.HR
        : run.status === PayrollRunStatusEnum.PENDING_FINANCE_APPROVAL
          ? PayrollApprovalStageEnum.FINANCE
          : run.status === PayrollRunStatusEnum.PENDING_MANAGEMENT_APPROVAL
            ? PayrollApprovalStageEnum.MANAGEMENT
            : null;
    if (expected !== stage) {
      throw new ConflictException(
        'Payroll run is not waiting for this approval stage.',
      );
    }
  }

  private nextApprovalStatus(stage: PayrollApprovalStageEnum) {
    if (stage === PayrollApprovalStageEnum.HR) {
      return PayrollRunStatusEnum.PENDING_FINANCE_APPROVAL;
    }
    if (stage === PayrollApprovalStageEnum.FINANCE) {
      return PayrollRunStatusEnum.PENDING_MANAGEMENT_APPROVAL;
    }
    return PayrollRunStatusEnum.APPROVED;
  }

  private statusBeforeApproval(stage: PayrollApprovalStageEnum) {
    return stage === PayrollApprovalStageEnum.HR
      ? PayrollRunStatusEnum.PENDING_HR_APPROVAL
      : stage === PayrollApprovalStageEnum.FINANCE
        ? PayrollRunStatusEnum.PENDING_FINANCE_APPROVAL
        : PayrollRunStatusEnum.PENDING_MANAGEMENT_APPROVAL;
  }
}

@Injectable()
export class PayslipService {
  private readonly logger = new Logger(PayslipService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    private readonly hrDocumentsService: HrDocumentsService,
    private readonly smsNotificationManagementService: SmsNotificationManagementService,
    private readonly notificationQueueService: NotificationQueueService,
    @InjectRepository(PayrollRun)
    private readonly runRepository: Repository<PayrollRun>,
    @InjectRepository(EmployeePayrollResult)
    private readonly resultRepository: Repository<EmployeePayrollResult>,
    @InjectRepository(EmployeePayrollLineItem)
    private readonly lineRepository: Repository<EmployeePayrollLineItem>,
    @InjectRepository(Payslip)
    private readonly payslipRepository: Repository<Payslip>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeePayrollProfile)
    private readonly profileRepository: Repository<EmployeePayrollProfile>,
    @InjectRepository(EmployeeBankAccount)
    private readonly bankRepository: Repository<EmployeeBankAccount>,
    @InjectRepository(EmployeeCompensationVersion)
    private readonly compensationRepository: Repository<EmployeeCompensationVersion>,
    @InjectRepository(PayrollPeriod)
    private readonly periodRepository: Repository<PayrollPeriod>,
  ) {}

  async generateForRun(actor: AuthenticatedUser, payrollRunId: number) {
    if (
      !this.configService.get<boolean>(
        'PAYROLL_PAYSLIP_PUBLICATION_ENABLED',
        true,
      )
    ) {
      throw new ConflictException(
        'Payslip publication is disabled by payroll configuration.',
      );
    }
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    if (
      ![
        PayrollRunStatusEnum.LOCKED,
        PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
        PayrollRunStatusEnum.PAID,
        PayrollRunStatusEnum.CLOSED,
      ].includes(run.status)
    ) {
      throw new ConflictException(
        'Payslips can be generated only from locked, bank-file generated, or paid payroll.',
      );
    }
    const results = await this.resultRepository.find({
      where: { payrollRunId, companyId },
    });
    const payslips: Payslip[] = [];
    for (const result of results) {
      const period = await this.periodRepository.findOne({
        where: { id: result.payrollPeriodId, companyId },
      });
      const ytd = await this.finalizedYtd(companyId, result.employeeId, period);
      const existing = await this.payslipRepository.findOne({
        where: { employeePayrollResultId: result.id },
      });
      if (existing) {
        // A published payslip is a historical snapshot. Keep its YTD and
        // document unchanged when the generation command is replayed later.
        if (!existing.documentId) {
          await this.attachDocument(existing, actor);
        }
        payslips.push(existing);
        continue;
      }
      const lines = await this.lineRepository.find({
        where: { employeePayrollResultId: result.id },
        order: { calculationOrder: 'ASC', id: 'ASC' },
      });
      const snapshot = {
        run_no: run.runNo,
        result,
        lines,
        period,
        ytd,
      };
      const payslip = await this.payslipRepository.save(
        this.payslipRepository.create({
          companyId,
          employeeId: result.employeeId,
          payrollRunId,
          employeePayrollResultId: result.id,
          payslipNo: `PS-${run.runNo}-${result.employeeId}`,
          snapshot,
          resultHash: result.calculationHash,
          status: PayrollOutputStatusEnum.PUBLISHED,
          publishedAt: new Date(),
        }),
      );
      await this.attachDocument(payslip, actor);
      payslips.push(payslip);

      void this.notificationQueueService
        .enqueueSmsConfiguredNotification({
          code: 'payroll.payslip.ready',
          module: 'payroll',
          recipientEmployeeId: result.employeeId,
          relatedEntityType: 'PAYSLIP',
          relatedEntityId: payslip.id,
          actor,
          variables: {
            run_no: run.runNo,
            payslip_no: payslip.payslipNo,
          },
        })
        .catch((error: unknown) => {
          this.logger.warn(
            `Payslip publication notification failed for payslip ${payslip.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
    }
    await this.auditService.log({
      actor,
      action: 'payslip.generated',
      entityType: 'PAYROLL_RUN',
      entityId: payrollRunId,
      summary: { count: payslips.length },
    });
    await this.auditService.log({
      actor,
      action: 'payslip.published',
      entityType: 'PAYROLL_RUN',
      entityId: payrollRunId,
      summary: { count: payslips.length },
    });
    return payslips;
  }

  async listMine(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!actor.employeeId)
      throw new ForbiddenException('Employee profile is required.');
    const payslips = await this.payslipRepository.find({
      where: { companyId, employeeId: actor.employeeId },
      order: { createdAt: 'DESC' },
    });
    const employee = await this.employeeRepository.findOne({
      where: { id: actor.employeeId, company_id: companyId },
      select: { id: true, exit_date: true, employment_status: true },
    });
    return payslips
      .filter(
        () =>
          !this.isExpiredAfterTermination(
            employee?.exit_date,
            employee?.employment_status,
          ),
      )
      .map((payslip) => this.toEmployeeView(payslip));
  }

  async getMine(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!actor.employeeId)
      throw new ForbiddenException('Employee profile is required.');
    const payslip = await this.payslipRepository.findOne({
      where: { id, companyId, employeeId: actor.employeeId },
    });
    if (!payslip || (await this.isExpired(payslip)))
      throw new NotFoundException('Payslip not found.');
    await this.auditService.log({
      actor,
      action: 'payslip.viewed',
      entityType: 'PAYSLIP',
      entityId: payslip.id,
    });
    return this.toEmployeeView(payslip);
  }

  async downloadMine(actor: AuthenticatedUser, id: number) {
    const payslip = await this.findMine(actor, id);
    await this.auditService.log({
      actor,
      action: 'payslip.downloaded',
      entityType: 'PAYSLIP',
      entityId: payslip.id,
    });
    if (payslip.documentId) {
      const document = await this.hrDocumentsService.findOneForEntityOrFail(
        payslip.companyId,
        DocumentEntityTypeEnum.PAYSLIP,
        payslip.id,
        payslip.documentId,
      );
      const stored = await this.hrDocumentsService.readFile(document);
      if (stored) {
        return {
          file_name: document.original_file_name,
          mime_type: document.mime_type ?? 'application/pdf',
          content: stored,
        };
      }
      throw new NotFoundException('Payslip document is unavailable.');
    }
    const buffer = await this.renderPdf(payslip);
    return {
      file_name: `${payslip.payslipNo}.pdf`,
      mime_type: 'application/pdf',
      content: buffer,
    };
  }

  private async renderPdf(payslip: Payslip) {
    const snapshot: Record<string, unknown> = payslip.snapshot;
    return new Promise<Buffer>((resolve, reject) => {
      const passwordProtected = this.configService.get<boolean>(
        'PAYROLL_PAYSLIP_PASSWORD_PROTECTED',
        false,
      );
      const employee = recordFromUnknown(
        recordFromUnknown(snapshot['result'])['employeeSnapshot'],
      );
      let password: string | undefined;
      try {
        password = passwordProtected
          ? this.resolvePayslipPassword(employee)
          : undefined;
      } catch (error) {
        reject(errorFromUnknown(error));
        return;
      }
      const document = new PDFDocument({
        size: 'A4',
        margin: 48,
        compress: true,
        ...(password
          ? {
              userPassword: password,
              ownerPassword: randomBytes(32).toString('base64url'),
              permissions: {
                printing: 'highResolution' as const,
                copying: false,
                modifying: false,
                annotating: false,
                fillingForms: false,
                contentAccessibility: true,
                documentAssembly: false,
              },
              pdfVersion: '1.7' as const,
            }
          : {}),
      });
      const chunks: Buffer[] = [];
      document.on('data', (chunk: Buffer) => chunks.push(chunk));
      document.on('error', reject);
      document.on('end', () => {
        resolve(Buffer.concat(chunks));
      });
      const result = recordFromUnknown(snapshot.result);
      const lines = Array.isArray(snapshot.lines)
        ? snapshot.lines.map(recordFromUnknown)
        : [];
      document
        .fontSize(19)
        .fillColor('#16324f')
        .text('PAYSLIP', { align: 'center' });
      if (snapshot['demo_data'] === true) {
        document
          .moveDown(0.2)
          .fontSize(9)
          .fillColor('#a33b20')
          .text('DEMO COPY · NOT A PAYMENT INSTRUCTION', { align: 'center' });
      }
      document.moveDown(0.5).fontSize(10).fillColor('#333333');
      document.text(`Payslip: ${payslip.payslipNo}`);
      const period = recordFromUnknown(snapshot['period']);
      const employeeName =
        stringFromUnknown(employee['full_name']) ??
        stringFromUnknown(employee['employee_name']) ??
        ([employee['first_name'], employee['last_name']]
          .map(stringFromUnknown)
          .filter((value): value is string => Boolean(value))
          .join(' ') ||
          stringFromUnknown(result['employeeId']) ||
          '');
      const compensation = recordFromUnknown(result['compensationSnapshot']);
      const currency = stringFromUnknown(compensation['currency']) ?? 'TZS';
      document.text(`Employee: ${employeeName}`);
      const employeeNumber = stringFromUnknown(employee['employee_no']);
      if (employeeNumber) document.text(`Employee number: ${employeeNumber}`);
      document.text(
        `Period: ${stringFromUnknown(period['periodCode']) ?? `${stringFromUnknown(period['periodYear']) ?? ''}-${(stringFromUnknown(period['periodMonth']) ?? '').padStart(2, '0')}`}`,
      );
      const renderLines = (
        title: string,
        selectedLines: Record<string, unknown>[],
        amountKey: 'amount' | 'employerAmount',
      ) => {
        if (selectedLines.length === 0) return;
        document.moveDown(0.5).fontSize(11).text(title);
        document.moveDown(0.25).fontSize(9).fillColor('#333333');
        for (const line of selectedLines) {
          const componentName =
            stringFromUnknown(line['componentName']) ??
            stringFromUnknown(line['componentCode']) ??
            'Payroll item';
          const amount = line[amountKey];
          document.text(componentName, {
            continued: true,
          });
          document.text(
            `${currency} ${typeof amount === 'string' || typeof amount === 'number' ? amount : '0.00'}`,
            { align: 'right' },
          );
          const leaveNote = this.unpaidLeaveNote(line, currency);
          if (leaveNote) document.text(leaveNote, { align: 'left' });
        }
      };
      renderLines(
        'Earnings',
        lines.filter((line) =>
          ['EARNING', 'REIMBURSEMENT', 'TAXABLE_BENEFIT'].includes(
            String(line['componentType']),
          ),
        ),
        'amount',
      );
      renderLines(
        'Deductions',
        lines.filter((line) => String(line['componentType']) === 'DEDUCTION'),
        'amount',
      );
      renderLines(
        'Employer contributions',
        lines.filter((line) =>
          ['EMPLOYER_CONTRIBUTION', 'EMPLOYER_LEVY'].includes(
            String(line['componentType']),
          ),
        ),
        'employerAmount',
      );
      document.moveDown().fontSize(11);
      document.text(
        `Gross pay: ${currency} ${stringFromUnknown(result['grossPay']) ?? '0.00'}`,
      );
      document.text(
        `Taxable pay: ${currency} ${stringFromUnknown(result['taxablePay']) ?? '0.00'}`,
      );
      document.text(
        `Employee deductions: ${currency} ${stringFromUnknown(result['employeeDeductions']) ?? '0.00'}`,
      );
      document.text(
        `Employer contributions: ${currency} ${stringFromUnknown(result['employerContributions']) ?? '0.00'}`,
      );
      document
        .fontSize(14)
        .fillColor('#16324f')
        .text(
          `Net pay: ${currency} ${stringFromUnknown(result['netPay']) ?? '0.00'}`,
        );
      const ytd = recordFromUnknown(snapshot['ytd']);
      document
        .moveDown(0.75)
        .fontSize(11)
        .fillColor('#16324f')
        .text(
          `Year-to-date totals (${this.formatPdfYear(ytd['year'], period['periodYear'])})`,
        );
      document.fontSize(9).fillColor('#333333');
      for (const [label, key] of [
        ['Gross pay', 'gross_pay'],
        ['Taxable pay', 'taxable_pay'],
        ['Employee deductions', 'deductions'],
        ['Employer contributions', 'employer_contributions'],
        ['Net pay', 'net_pay'],
      ] as const) {
        document.text(
          `${label}: ${currency} ${stringFromUnknown(ytd[key]) ?? '0.00'}`,
        );
      }
      document.end();
    });
  }

  private resolvePayslipPassword(employee: Record<string, unknown>): string {
    const password = this.configService.get<string>(
      'PAYROLL_PAYSLIP_PDF_PASSWORD',
    );
    if (password && password.trim().length >= 8) return password.trim();
    const employeeNo = stringFromUnknown(employee['employee_no']);
    if (employeeNo && employeeNo.length >= 8) return employeeNo;
    throw new ConflictException(
      'Password-protected payslip PDFs require PAYROLL_PAYSLIP_PDF_PASSWORD (8+ characters) or an employee number of at least 8 characters.',
    );
  }

  private formatPdfYear(ytdYear: unknown, periodYear: unknown) {
    if (typeof ytdYear === 'string' || typeof ytdYear === 'number') {
      return String(ytdYear);
    }
    if (typeof periodYear === 'string' || typeof periodYear === 'number') {
      return String(periodYear);
    }
    return '';
  }

  private async finalizedYtd(
    companyId: number,
    employeeId: number,
    currentPeriod: PayrollPeriod | null,
  ) {
    const year = currentPeriod?.periodYear ?? new Date().getUTCFullYear();
    const allPeriods = await this.periodRepository.find({
      where: { companyId, periodYear: year },
      select: { id: true, periodMonth: true },
    });
    const currentMonth = currentPeriod?.periodMonth ?? 12;
    const periods = allPeriods.filter(
      (item) => item.periodMonth <= currentMonth,
    );
    if (!periods.length)
      return {
        year,
        gross_pay: '0.00',
        taxable_pay: '0.00',
        deductions: '0.00',
        employer_contributions: '0.00',
        net_pay: '0.00',
      };
    const runs = await this.runRepository.find({
      where: {
        companyId,
        payrollPeriodId: In(periods.map((item) => item.id)),
        status: In([
          PayrollRunStatusEnum.LOCKED,
          PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
          PayrollRunStatusEnum.PAID,
          PayrollRunStatusEnum.CLOSED,
        ]),
      },
      select: { id: true },
    });
    const results = runs.length
      ? await this.resultRepository.find({
          where: {
            companyId,
            employeeId,
            payrollRunId: In(runs.map((item) => item.id)),
            status: In([
              EmployeePayrollResultStatusEnum.LOCKED,
              EmployeePayrollResultStatusEnum.PAID,
            ]),
          },
        })
      : [];
    return results.reduce(
      (summary, result) => ({
        year,
        gross_pay: PayrollMoney.add(summary.gross_pay, result.grossPay),
        taxable_pay: PayrollMoney.add(summary.taxable_pay, result.taxablePay),
        deductions: PayrollMoney.add(
          summary.deductions,
          result.employeeDeductions,
        ),
        employer_contributions: PayrollMoney.add(
          summary.employer_contributions,
          result.employerContributions,
        ),
        net_pay: PayrollMoney.add(summary.net_pay, result.netPay),
      }),
      {
        year,
        gross_pay: '0.00',
        taxable_pay: '0.00',
        deductions: '0.00',
        employer_contributions: '0.00',
        net_pay: '0.00',
      },
    );
  }

  private async attachDocument(payslip: Payslip, actor: AuthenticatedUser) {
    const content = await this.renderPdf(payslip);
    const document = await this.hrDocumentsService.upload({
      companyId: payslip.companyId,
      entityType: DocumentEntityTypeEnum.PAYSLIP,
      entityId: payslip.id,
      module: DocumentModuleEnum.PAYROLL,
      documentTypeCode: 'PAYSLIP',
      title: `Payslip ${payslip.payslipNo}`,
      description: 'Published employee payslip PDF.',
      // Payslip retention starts when employment ends, not when this file is issued.
      expiryDate: null,
      file: {
        fileName: `${payslip.payslipNo}.pdf`,
        fileSize: content.length,
        mimeType: 'application/pdf',
        fileString: content.toString('base64'),
      },
      uploadedByCompanyUserId: actor.companyMembershipId ?? null,
      directorySegments: ['payroll', 'payslips', String(payslip.companyId)],
      fileNamePrefix: payslip.payslipNo,
    });
    payslip.documentId = document.id;
    await this.payslipRepository.save(payslip);
    return payslip;
  }

  private unpaidLeaveNote(line: Record<string, unknown>, currency: string) {
    if (line.componentCode !== 'BASIC') return null;
    const details = recordFromUnknown(line.calculationSnapshot);
    const reduction = stringFromUnknown(details.unpaid_leave_reduction);
    const originalBasic = stringFromUnknown(details.basic_before_unpaid_leave);
    if (!reduction || !originalBasic) return null;
    return `Basic pay of ${currency} ${originalBasic} reduced by ${currency} ${reduction} for unpaid leave before pension and tax.`;
  }

  private toEmployeeView(payslip: Payslip) {
    const snapshot = recordFromUnknown(payslip.snapshot);
    const result = recordFromUnknown(snapshot['result']);
    const employee = recordFromUnknown(result['employeeSnapshot']);
    const compensation = recordFromUnknown(result['compensationSnapshot']);
    const period = recordFromUnknown(snapshot['period']);
    const lines = Array.isArray(snapshot['lines'])
      ? snapshot['lines'].map(recordFromUnknown)
      : [];
    const mapLine = (line: Record<string, unknown>) => ({
      code: line['componentCode'],
      name: line['componentName'] ?? line['componentCode'],
      component_code: line['componentCode'],
      component_name: line['componentName'],
      description:
        this.unpaidLeaveNote(
          line,
          stringFromUnknown(compensation.currency) ?? 'TZS',
        ) ?? line['sourceType'],
      amount: line['amount'],
      employer_amount: line['employerAmount'],
      type: line['componentType'],
    });
    const taxAmount = lines
      .filter((line) =>
        stringOrNumberFromUnknown(line['componentCode'])
          .toUpperCase()
          .includes('PAYE'),
      )
      .reduce(
        (sum, line) =>
          PayrollMoney.add(sum, stringOrNumberFromUnknown(line['amount'], '0')),
        '0.00',
      );
    const periodLabel =
      stringFromUnknown(period['periodCode']) ??
      `${stringFromUnknown(period['periodYear']) ?? ''}-${stringOrNumberFromUnknown(period['periodMonth']).padStart(2, '0')}`;
    return {
      ...payslip,
      payslip_no: payslip.payslipNo,
      payslip_number: payslip.payslipNo,
      issued_at: payslip.publishedAt ?? payslip.createdAt,
      currency: stringFromUnknown(compensation['currency']) ?? 'TZS',
      payroll_number: employee['employee_no'] ?? null,
      employee: {
        id: employee['id'],
        full_name: employee['full_name'] ?? '',
      },
      payroll_period: {
        name: periodLabel,
        code: period['periodCode'],
        start_date: period['startDate'],
        end_date: period['endDate'],
        year: period['periodYear'],
        month: period['periodMonth'],
      },
      gross_pay: result['grossPay'] ?? '0.00',
      taxable_pay: result['taxablePay'] ?? '0.00',
      tax_amount: taxAmount,
      total_deductions: result['employeeDeductions'] ?? '0.00',
      net_pay: result['netPay'] ?? '0.00',
      employer_contributions: result['employerContributions'] ?? '0.00',
      earnings: lines
        .filter((line) =>
          ['EARNING', 'REIMBURSEMENT', 'TAXABLE_BENEFIT'].includes(
            String(line['componentType']),
          ),
        )
        .map(mapLine),
      deductions: lines
        .filter((line) => String(line['componentType']) === 'DEDUCTION')
        .map(mapLine),
    };
  }

  private async findMine(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!actor.employeeId)
      throw new ForbiddenException('Employee profile is required.');
    const payslip = await this.payslipRepository.findOne({
      where: { id, companyId, employeeId: actor.employeeId },
    });
    if (!payslip || (await this.isExpired(payslip)))
      throw new NotFoundException('Payslip not found.');
    await this.auditService.log({
      actor,
      action: 'payslip.viewed',
      entityType: 'PAYSLIP',
      entityId: payslip.id,
    });
    return payslip;
  }

  @Cron('0 0 3 * * *', { timeZone: 'Africa/Dar_es_Salaam' })
  async purgeExpiredPayslips() {
    const cutoff = this.retentionTerminationCutoff();
    const expired = await this.payslipRepository
      .createQueryBuilder('payslip')
      .innerJoin(
        Employee,
        'employee',
        'employee.id = payslip.employee_id AND employee.company_id = payslip.company_id',
      )
      .where('employee.exit_date IS NOT NULL')
      .andWhere('employee.employment_status IN (:...statuses)', {
        statuses: [
          EmploymentStatusEnum.INACTIVE,
          EmploymentStatusEnum.RESIGNED,
          EmploymentStatusEnum.TERMINATED,
          EmploymentStatusEnum.RETIRED,
          EmploymentStatusEnum.EXITED,
        ],
      })
      .andWhere('employee.exit_date <= :cutoff', { cutoff })
      .orderBy('payslip.created_at', 'ASC')
      .take(500)
      .getMany();
    let purgedCount = 0;
    for (const payslip of expired) {
      try {
        await this.hrDocumentsService.purgeForEntity(
          payslip.companyId,
          DocumentEntityTypeEnum.PAYSLIP,
          payslip.id,
        );
        await this.payslipRepository.delete({
          id: payslip.id,
          companyId: payslip.companyId,
        });
        await this.auditService.log({
          companyId: payslip.companyId,
          action: 'payslip.retention_purged',
          entityType: 'PAYSLIP',
          entityId: payslip.id,
          summary: { termination_date_cutoff: cutoff },
        });
        purgedCount += 1;
      } catch (error) {
        this.logger.error(
          `Could not purge expired payslip ${payslip.id}: ${(error as Error).message}`,
        );
      }
    }
    if (purgedCount > 0) {
      this.logger.log(`Purged ${purgedCount} expired payroll payslip(s).`);
    }
    return { purged_count: purgedCount };
  }

  private async isExpired(payslip: Payslip) {
    const employee = await this.employeeRepository.findOne({
      where: { id: payslip.employeeId, company_id: payslip.companyId },
      select: { id: true, exit_date: true, employment_status: true },
    });
    return this.isExpiredAfterTermination(
      employee?.exit_date,
      employee?.employment_status,
    );
  }

  private isExpiredAfterTermination(
    exitDate?: string | null,
    employmentStatus?: EmploymentStatusEnum,
  ) {
    return Boolean(
      exitDate &&
      employmentStatus &&
      [
        EmploymentStatusEnum.INACTIVE,
        EmploymentStatusEnum.RESIGNED,
        EmploymentStatusEnum.TERMINATED,
        EmploymentStatusEnum.RETIRED,
        EmploymentStatusEnum.EXITED,
      ].includes(employmentStatus) &&
      exitDate <= this.retentionTerminationCutoff(),
    );
  }

  private retentionTerminationCutoff() {
    const retentionYears = Math.max(
      5,
      this.configService.get<number>('PAYROLL_PAYSLIP_RETENTION_YEARS', 5),
    );
    const cutoff = new Date();
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - retentionYears);
    return cutoff.toISOString().slice(0, 10);
  }

  async summaryMine(actor: AuthenticatedUser, year?: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!actor.employeeId)
      throw new ForbiddenException('Employee profile is required.');
    const targetYear = year ?? new Date().getUTCFullYear();
    const periods = await this.periodRepository.find({
      where: { companyId, periodYear: targetYear },
      select: { id: true },
    });
    const periodIds = periods.map((period) => period.id);
    const finalizedRuns = periodIds.length
      ? await this.runRepository.find({
          where: {
            companyId,
            payrollPeriodId: In(periodIds),
            status: In([
              PayrollRunStatusEnum.PAID,
              PayrollRunStatusEnum.CLOSED,
            ]),
          },
          select: { id: true },
        })
      : [];
    const [payslips, profile, compensations, results] = await Promise.all([
      this.listMine(actor),
      this.profileRepository.findOne({
        where: { companyId, employeeId: actor.employeeId },
      }),
      this.compensationRepository.find({
        where: { companyId, employeeId: actor.employeeId },
        order: { effectiveFrom: 'DESC' },
      }),
      finalizedRuns.length
        ? this.resultRepository.find({
            where: {
              companyId,
              employeeId: actor.employeeId,
              payrollRunId: In(finalizedRuns.map((run) => run.id)),
              status: EmployeePayrollResultStatusEnum.PAID,
            },
            order: { payrollPeriodId: 'ASC' },
          })
        : Promise.resolve([]),
    ]);
    const resultIds = results.map((result) => result.id);
    const lines = resultIds.length
      ? await this.lineRepository.find({
          where: { companyId, employeePayrollResultId: In(resultIds) },
          order: { payrollRunId: 'ASC', calculationOrder: 'ASC' },
        })
      : [];
    const bank = profile?.primaryBankAccountId
      ? await this.bankRepository.findOne({
          where: { id: profile.primaryBankAccountId },
        })
      : null;
    const ytd = results.reduce(
      (summary, result) => ({
        gross_pay: PayrollMoney.add(summary.gross_pay, result.grossPay),
        taxable_pay: PayrollMoney.add(summary.taxable_pay, result.taxablePay),
        deductions: PayrollMoney.add(
          summary.deductions,
          result.employeeDeductions,
        ),
        employer_contributions: PayrollMoney.add(
          summary.employer_contributions,
          result.employerContributions,
        ),
        net_pay: PayrollMoney.add(summary.net_pay, result.netPay),
      }),
      {
        gross_pay: '0.00',
        taxable_pay: '0.00',
        deductions: '0.00',
        employer_contributions: '0.00',
        net_pay: '0.00',
      },
    );
    const componentTotals = lines.reduce<Record<string, string>>(
      (acc, line) => {
        const amount =
          PayrollMoney.toCents(line.employerAmount) > 0n
            ? line.employerAmount
            : line.amount;
        acc[line.componentCode] = PayrollMoney.add(
          acc[line.componentCode] ?? '0.00',
          amount,
        );
        return acc;
      },
      {},
    );
    return {
      year: targetYear,
      payslips,
      salary_history: compensations.map((item) => ({
        id: item.id,
        base_salary: item.baseSalary,
        currency: item.currency,
        salary_structure_code: item.salaryStructureCode,
        pay_frequency: item.payFrequency,
        effective_from: item.effectiveFrom,
        effective_to: item.effectiveTo,
        status: item.status,
        revision_reference: item.revisionReference,
      })),
      ytd,
      tax_summary: this.pickComponentTotals(componentTotals, ['PAYE', 'TAX']),
      pension_summary: this.pickComponentTotals(componentTotals, [
        'PENSION',
        'NSSF',
        'PSSSF',
      ]),
      earnings: lines.filter((line) =>
        ['EARNING', 'REIMBURSEMENT', 'TAXABLE_BENEFIT'].includes(
          String(line.componentType),
        ),
      ),
      deductions: lines.filter(
        (line) => String(line.componentType) === 'DEDUCTION',
      ),
      bank_details: bank ? this.maskBank(bank) : null,
      payroll_documents: payslips.map((payslip) => ({
        id: payslip.id,
        payslip_no: payslip.payslipNo,
        status: payslip.status,
        created_at: payslip.createdAt,
      })),
    };
  }

  private pickComponentTotals(
    totals: Record<string, string>,
    markers: string[],
  ) {
    return Object.entries(totals)
      .filter(([code]) =>
        markers.some((marker) => code.toUpperCase().includes(marker)),
      )
      .map(([component_code, amount]) => ({ component_code, amount }));
  }

  private maskBank(bank: EmployeeBankAccount) {
    return {
      id: bank.id,
      bank_name: bank.bank_name,
      bank_code: bank.bank_code,
      bank_branch_code: bank.bank_branch_code,
      account_name: bank.account_name,
      account_number_masked: bank.account_number
        ? `${'*'.repeat(Math.max(bank.account_number.length - 4, 0))}${bank.account_number.slice(-4)}`
        : null,
      verification_status: bank.verification_status,
    };
  }

  listForRun(actor: AuthenticatedUser, payrollRunId: number) {
    return this.payslipRepository.find({
      where: {
        companyId: this.hrAccessService.ensureActorCompanyId(actor),
        payrollRunId,
      },
      order: { employeeId: 'ASC' },
    });
  }
}

@Injectable()
export class PayrollBankService {
  constructor(
    private readonly configService: ConfigService,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollRun)
    private readonly runRepository: Repository<PayrollRun>,
    @InjectRepository(EmployeePayrollResult)
    private readonly resultRepository: Repository<EmployeePayrollResult>,
    @InjectRepository(PayrollBankBatch)
    private readonly batchRepository: Repository<PayrollBankBatch>,
    @InjectRepository(PayrollPaymentImport)
    private readonly paymentImportRepository: Repository<PayrollPaymentImport>,
    @InjectRepository(PayrollPaymentImportLine)
    private readonly paymentImportLineRepository: Repository<PayrollPaymentImportLine>,
    @InjectRepository(PayrollPaymentReconciliation)
    private readonly reconciliationRepository: Repository<PayrollPaymentReconciliation>,
    @InjectRepository(EmployeeBankAccount)
    private readonly bankRepository: Repository<EmployeeBankAccount>,
    private readonly employeeFinancePayrollInstructionService: EmployeeFinancePayrollInstructionService,
    @Optional()
    private readonly recoveryService?: PayrollRecoveryService,
    @Optional()
    private readonly obligationService?: PayrollObligationService,
  ) {}

  async generate(actor: AuthenticatedUser, payrollRunId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const existing = await this.batchRepository.findOne({
      where: { companyId, payrollRunId, batchType: 'INTERNAL' },
    });
    if (existing?.snapshot?.mode === 'INTERNAL') return existing;
    const run = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    if (
      ![
        PayrollRunStatusEnum.LOCKED,
        PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
        PayrollRunStatusEnum.PAID,
        PayrollRunStatusEnum.CLOSED,
      ].includes(run.status)
    ) {
      throw new ConflictException(
        'Internal payment batches can be generated only from locked payroll.',
      );
    }
    const results = await this.resultRepository.find({
      where: {
        companyId,
        payrollRunId,
        status: EmployeePayrollResultStatusEnum.LOCKED,
      },
      order: { employeeId: 'ASC' },
    });
    if (results.length === 0) {
      throw new ConflictException('No locked payroll results are available.');
    }
    const rows = [
      [
        'employee_no',
        'employee_name',
        'currency',
        'net_pay',
        'payment_reference',
      ],
      ...results.map((result) => {
        const employee = result.employeeSnapshot ?? {};
        const compensation = result.compensationSnapshot ?? {};
        return [
          employee.employee_no ?? String(result.employeeId),
          employee.full_name ?? '',
          compensation.currency ?? 'TZS',
          result.netPay,
          `PAY-${run.runNo}-${result.employeeId}`,
        ];
      }),
    ];
    const fileContent = rows
      .map((row) => row.map((value) => this.csvCell(value)).join(','))
      .join('\r\n');
    const total = results.reduce(
      (sum, result) => PayrollMoney.add(sum, result.netPay),
      '0.00',
    );
    const batch = await this.batchRepository.save(
      this.batchRepository.create({
        ...(existing ?? {}),
        companyId,
        payrollRunId,
        batchType: 'INTERNAL',
        batchNo: `PI-${run.runNo}`,
        bankFormatCode: 'INTERNAL_CSV_V1',
        recordCount: results.length,
        totalAmount: total,
        snapshot: {
          mode: 'INTERNAL',
          encrypted: false,
          result_ids: results.map((result) => result.id),
          currency: results[0]?.compensationSnapshot?.currency ?? 'TZS',
        },
        fileContent,
        fileHash: hashSnapshot(fileContent),
        status: PayrollOutputStatusEnum.GENERATED,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.internal_payment_batch.generated',
      entityType: 'PAYROLL_BANK_BATCH',
      entityId: batch.id,
      summary: { record_count: batch.recordCount, total_amount: total },
    });
    if (run.status === PayrollRunStatusEnum.LOCKED) {
      run.status = PayrollRunStatusEnum.PAYMENT_FILE_GENERATED;
      await this.runRepository.save(run);
    }
    return batch;
  }

  /**
   * Per-employee payment progress from imported bank statements: confirmed
   * amount, outstanding amount and the latest bank status.
   */
  async paymentProgress(actor: AuthenticatedUser, payrollRunId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    const results = await this.resultRepository.find({
      where: {
        companyId,
        payrollRunId,
        status: In([
          EmployeePayrollResultStatusEnum.LOCKED,
          EmployeePayrollResultStatusEnum.PAID,
        ]),
      },
      order: { employeeId: 'ASC' },
    });
    const lines = await this.paymentImportLineRepository.find({
      where: { companyId, payrollRunId },
      order: { id: 'ASC' },
    });
    const rows = results.map((result) => {
      const employeeLines = lines.filter(
        (line) => line.employeeId === result.employeeId,
      );
      const paid = employeeLines
        .filter((line) => ['MATCHED', 'PARTIAL'].includes(line.matchStatus))
        .reduce((sum, line) => PayrollMoney.add(sum, line.amount), '0.00');
      const outstanding = PayrollMoney.add(
        result.netPay,
        PayrollMoney.fromCents(-PayrollMoney.toCents(paid)),
      );
      const last = employeeLines[employeeLines.length - 1];
      const state =
        result.status === EmployeePayrollResultStatusEnum.PAID
          ? 'PAID'
          : PayrollMoney.toCents(paid) > 0n
            ? 'PARTIALLY_PAID'
            : last && ['FAILED', 'RETURNED'].includes(last.matchStatus)
              ? 'FAILED'
              : last?.matchStatus === 'PENDING'
                ? 'PENDING'
                : 'NOT_CONFIRMED';
      return {
        employee_id: result.employeeId,
        employee_no: result.employeeSnapshot?.employee_no ?? null,
        employee_name: result.employeeSnapshot?.full_name ?? null,
        net_pay: result.netPay,
        confirmed_amount: paid,
        outstanding_amount:
          PayrollMoney.toCents(outstanding) > 0n ? outstanding : '0.00',
        state,
        last_bank_status: last?.matchStatus ?? null,
      };
    });
    const count = (state: string) =>
      rows.filter((row) => row.state === state).length;
    return {
      payroll_run_id: run.id,
      run_status: run.status,
      payment_state:
        rows.length > 0 && count('PAID') === rows.length
          ? 'PAID'
          : count('PAID') + count('PARTIALLY_PAID') > 0
            ? 'PARTIALLY_PAID'
            : 'AWAITING_CONFIRMATION',
      paid_count: count('PAID'),
      partially_paid_count: count('PARTIALLY_PAID'),
      failed_count: count('FAILED'),
      pending_count: count('PENDING') + count('NOT_CONFIRMED'),
      outstanding_total: rows.reduce(
        (sum, row) => PayrollMoney.add(sum, row.outstanding_amount),
        '0.00',
      ),
      rows,
    };
  }

  /**
   * Retry batch for employees whose salary is not fully confirmed: only the
   * outstanding amount, under new unique references. A retry is allowed only
   * after a bank statement has been imported since the previous batch, so an
   * unconfirmed transfer is never sent twice; confirmed amounts are never
   * repaid because they are subtracted from net pay.
   */
  async generateRetry(
    actor: AuthenticatedUser,
    payrollRunId: number,
    dto: { reason: string },
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const reason = dto?.reason?.trim();
    if (!reason) throw new BadRequestException('A retry reason is required.');
    const run = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    if (run.status !== PayrollRunStatusEnum.PAYMENT_FILE_GENERATED) {
      throw new ConflictException(
        'Retries are only for runs whose payment file was sent and not fully confirmed.',
      );
    }
    const batches = await this.batchRepository.find({
      where: {
        companyId,
        payrollRunId,
        status: Not(PayrollOutputStatusEnum.CANCELLED),
      },
      order: { createdAt: 'DESC' },
    });
    const lastBatch = batches[0];
    const lastImport = await this.paymentImportRepository.findOne({
      where: { companyId, payrollRunId },
      order: { createdAt: 'DESC' },
    });
    if (
      !lastImport ||
      (lastBatch && lastImport.createdAt < lastBatch.createdAt)
    ) {
      throw new ConflictException(
        'Import the bank statement for the previous payment file before retrying, so no transfer is sent twice.',
      );
    }
    const progress = await this.paymentProgress(actor, payrollRunId);
    const retryRows = progress.rows.filter(
      (row) =>
        PayrollMoney.toCents(row.outstanding_amount) > 0n &&
        ['FAILED', 'PARTIALLY_PAID'].includes(row.state),
    );
    if (retryRows.length === 0) {
      throw new ConflictException(
        'No failed or partially paid salaries need a retry.',
      );
    }
    const attempt =
      batches.filter((batch) => batch.batchType.startsWith('RETRY')).length + 1;
    const rows = [
      [
        'employee_no',
        'employee_name',
        'currency',
        'amount',
        'payment_reference',
      ],
      ...retryRows.map((row) => [
        row.employee_no ?? String(row.employee_id),
        row.employee_name ?? '',
        'TZS',
        row.outstanding_amount,
        `PAY-${run.runNo}-${row.employee_id}-R${attempt}`,
      ]),
    ];
    const fileContent = rows
      .map((row) => row.map((value) => this.csvCell(value)).join(','))
      .join('\r\n');
    const total = retryRows.reduce(
      (sum, row) => PayrollMoney.add(sum, row.outstanding_amount),
      '0.00',
    );
    const batch = await this.batchRepository.save(
      this.batchRepository.create({
        companyId,
        payrollRunId,
        batchType: `RETRY-${attempt}`,
        batchNo: `PR-${run.runNo}-R${attempt}`,
        bankFormatCode: 'INTERNAL_CSV_V1',
        recordCount: retryRows.length,
        totalAmount: total,
        snapshot: {
          mode: 'RETRY',
          attempt,
          reason,
          employee_ids: retryRows.map((row) => row.employee_id),
          previous_import_id: lastImport.id,
        },
        fileContent,
        fileHash: hashSnapshot(fileContent),
        status: PayrollOutputStatusEnum.GENERATED,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.payment_retry.generated',
      entityType: 'PAYROLL_BANK_BATCH',
      entityId: batch.id,
      summary: {
        attempt,
        reason,
        record_count: batch.recordCount,
        total_amount: total,
      },
    });
    return batch;
  }

  async generateBankReady(actor: AuthenticatedUser, payrollRunId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const existing = await this.batchRepository.findOne({
      where: { companyId, payrollRunId, batchType: 'BANK_READY' },
    });
    if (existing?.snapshot?.mode === 'BANK_READY') return existing;
    const run = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    if (
      run.status !== PayrollRunStatusEnum.LOCKED &&
      !(
        existing &&
        [
          PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
          PayrollRunStatusEnum.PAID,
        ].includes(run.status)
      )
    ) {
      throw new ConflictException(
        'Bank files can be generated only from locked payroll.',
      );
    }
    const results = await this.resultRepository.find({
      where: {
        companyId,
        payrollRunId,
        status: EmployeePayrollResultStatusEnum.LOCKED,
      },
      order: { employeeId: 'ASC' },
    });
    const invalid = results.filter(
      (result) =>
        !result.bankAccountSnapshot ||
        result.bankAccountSnapshot.verification_status !== 'VERIFIED',
    );
    if (invalid.length > 0) {
      throw new BadRequestException(
        'All bank-transfer employees need verified bank accounts.',
      );
    }
    const publicKeyText = this.configService
      .get<string>('PAYROLL_BANK_ENCRYPTION_PUBLIC_KEY')
      ?.replace(/\\n/g, '\n');
    if (!publicKeyText)
      throw new ConflictException(
        'Configure PAYROLL_BANK_ENCRYPTION_PUBLIC_KEY before generating a bank payment batch.',
      );
    let publicKey: ReturnType<typeof createPublicKey>;
    try {
      publicKey = createPublicKey(publicKeyText);
    } catch {
      throw new ConflictException(
        'PAYROLL_BANK_ENCRYPTION_PUBLIC_KEY is not a valid public key.',
      );
    }
    if (publicKey.asymmetricKeyType !== 'rsa')
      throw new ConflictException(
        'The payroll bank encryption key must be an RSA public key.',
      );
    if (Number(publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw new ConflictException(
        'The payroll bank RSA public key must be at least 2048 bits.',
      );
    const bankFormatCode = this.configService
      .get<string>('PAYROLL_BANK_FORMAT_CODE', '')
      .trim();
    if (!bankFormatCode || bankFormatCode === 'GENERIC_CSV_AES256_RSA_OAEP') {
      throw new ConflictException(
        'Configure a bank-approved PAYROLL_BANK_FORMAT_CODE before generating a payment batch.',
      );
    }
    const bankIds = results
      .map((result) => Number(result.bankAccountSnapshot?.id))
      .filter(Number.isInteger);
    const bankAccounts = await this.bankRepository.findBy({ id: In(bankIds) });
    const bankById = new Map(bankAccounts.map((bank) => [bank.id, bank]));
    const csvEscape = (value: unknown) => {
      const safeValue =
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
          ? String(value)
          : '';
      return `"${safeValue.replace(/"/g, '""')}"`;
    };
    const rows = [
      [
        'employee_id',
        'account_name',
        'bank_code',
        'branch_code',
        'account_number',
        'amount',
      ].join(','),
      ...results.map((result) => {
        const bank = bankById.get(Number(result.bankAccountSnapshot?.id));
        if (
          !bank ||
          bank.employee_id !== result.employeeId ||
          bank.verification_status !== 'VERIFIED'
        ) {
          throw new BadRequestException(
            `Verified bank details are unavailable for employee ${result.employeeId}.`,
          );
        }
        return [
          result.employeeId,
          bank.account_name,
          bank.bank_code,
          bank.bank_branch_code,
          bank.account_number,
          result.netPay,
        ]
          .map(csvEscape)
          .join(',');
      }),
    ];
    const total = results.reduce(
      (sum, result) => PayrollMoney.add(sum, result.netPay),
      '0.00',
    );
    const plaintext = Buffer.from(rows.join('\r\n'), 'utf8');
    const dataKey = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext),
      cipher.final(),
    ]);
    const wrappedKey = publicEncrypt(
      {
        key: publicKey,
        padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      dataKey,
    );
    const fileContent = JSON.stringify({
      format: bankFormatCode,
      encryption: 'AES-256-GCM',
      key_encryption: 'RSA-OAEP-SHA256',
      wrapped_key: wrappedKey.toString('base64'),
      iv: iv.toString('base64'),
      auth_tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    });
    const batch = await this.batchRepository.save(
      this.batchRepository.create({
        ...(existing ?? {}),
        companyId,
        payrollRunId,
        batchType: 'BANK_READY',
        batchNo: `PB-${run.runNo}`,
        recordCount: results.length,
        totalAmount: total,
        snapshot: {
          result_ids: results.map((item) => item.id),
          mode: 'BANK_READY',
          encrypted: true,
          encryption: 'AES-256-GCM + RSA-OAEP-SHA256',
        },
        fileContent,
        fileHash: hashSnapshot(fileContent),
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.bank_file.generated',
      entityType: 'PAYROLL_BANK_BATCH',
      entityId: batch.id,
      summary: {
        record_count: batch.recordCount,
        total_amount: batch.totalAmount,
      },
    });
    if (run.status === PayrollRunStatusEnum.LOCKED) {
      run.status = PayrollRunStatusEnum.PAYMENT_FILE_GENERATED;
      await this.runRepository.save(run);
    }
    return batch;
  }

  async download(actor: AuthenticatedUser, batchId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const batch = await this.batchRepository.findOne({
      where: { id: batchId, companyId },
    });
    if (!batch) throw new NotFoundException('Payroll bank batch not found.');
    if (batch.snapshot?.mode === 'INTERNAL') {
      await this.auditService.log({
        actor,
        action: 'payroll.internal_payment_batch.downloaded',
        entityType: 'PAYROLL_BANK_BATCH',
        entityId: batch.id,
        summary: {
          record_count: batch.recordCount,
          total_amount: batch.totalAmount,
        },
      });
      return {
        file_name: `${batch.batchNo}.csv`,
        mime_type: 'text/csv',
        content: batch.fileContent,
        file_hash: batch.fileHash,
      };
    }
    if (batch.snapshot?.encrypted !== true) {
      throw new ConflictException(
        'This legacy bank batch is not encrypted and cannot be downloaded. Recreate the batch after configuring the bank encryption key.',
      );
    }
    await this.auditService.log({
      actor,
      action: 'payroll.bank_file.downloaded',
      entityType: 'PAYROLL_BANK_BATCH',
      entityId: batch.id,
      summary: {
        record_count: batch.recordCount,
        total_amount: batch.totalAmount,
      },
    });
    return {
      file_name: `${batch.batchNo}.json.enc`,
      mime_type: 'application/octet-stream',
      content: batch.fileContent,
      file_hash: batch.fileHash,
    };
  }

  async listPaymentHistory(actor: AuthenticatedUser, payrollRunId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
      select: { id: true },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    const [batches, imports, reconciliations] = await Promise.all([
      this.batchRepository.find({
        where: { companyId, payrollRunId },
        order: { createdAt: 'DESC' },
      }),
      this.paymentImportRepository.find({
        where: { companyId, payrollRunId },
        order: { createdAt: 'DESC' },
      }),
      this.reconciliationRepository.find({
        where: { companyId, payrollRunId },
        order: { createdAt: 'DESC' },
      }),
    ]);
    const importLines = imports.length
      ? await this.paymentImportLineRepository.find({
          where: {
            companyId,
            payrollRunId,
            paymentImportId: In(
              imports.map((paymentImport) => paymentImport.id),
            ),
          },
          order: { id: 'ASC' },
        })
      : [];
    return { batches, imports, import_lines: importLines, reconciliations };
  }

  private csvCell(value: unknown) {
    const text =
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
        ? String(value)
        : '';
    return `"${text.replace(/"/g, '""')}"`;
  }

  async reconcile(
    actor: AuthenticatedUser,
    payrollRunId: number,
    dto: ReconcilePayrollPaymentDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    const expectedAmount = run.netPayTotal;
    const varianceAmount = PayrollMoney.add(
      dto.paid_amount,
      PayrollMoney.fromCents(-PayrollMoney.toCents(expectedAmount)),
    );
    const status =
      PayrollMoney.toCents(varianceAmount) === 0n ? 'MATCHED' : 'VARIANCE';
    const reconciliation = await this.reconciliationRepository.save(
      this.reconciliationRepository.create({
        companyId,
        payrollRunId: run.id,
        bankBatchId: dto.bank_batch_id ?? null,
        paymentReference: dto.payment_reference.trim(),
        paymentDate: dto.payment_date,
        expectedAmount,
        paidAmount: dto.paid_amount,
        varianceAmount,
        status,
        snapshot: dto.snapshot ?? null,
        reconciledByCompanyUserId: actor.companyMembershipId ?? actor.id,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.payment.reconciled',
      entityType: 'PAYROLL_PAYMENT_RECONCILIATION',
      entityId: reconciliation.id,
      summary: {
        payroll_run_id: run.id,
        status,
        paid_amount: dto.paid_amount,
        variance_amount: varianceAmount,
      },
    });
    return reconciliation;
  }

  async importStatement(
    actor: AuthenticatedUser,
    dto: ImportPayrollBankStatementDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const run = await this.runRepository.findOne({
      where: { id: dto.payroll_run_id, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    // Payments can only be confirmed for approved, locked payroll. Without
    // this, a statement could mark an unapproved (e.g. rejected, DRAFT) run
    // as PAID and let payslips, journals and closure follow.
    if (
      ![
        PayrollRunStatusEnum.LOCKED,
        PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
        PayrollRunStatusEnum.PAID,
      ].includes(run.status)
    ) {
      throw new ConflictException(
        'Bank statements can only be imported for locked payroll. Approve and lock the run first.',
      );
    }
    if (dto.bank_batch_id) {
      const batch = await this.batchRepository.findOne({
        where: { id: dto.bank_batch_id, payrollRunId: run.id, companyId },
      });
      if (!batch)
        throw new BadRequestException(
          'Bank batch does not belong to this payroll run.',
        );
    }
    const parsedRows = dto.file_text
      ? parseDelimitedRecords(dto.file_text, dto.delimiter)
      : [];
    const rows = [
      ...(dto.rows ?? []),
      ...(parsedRows as ImportPayrollBankStatementRowDto[]),
    ];
    if (rows.length === 0) {
      throw new BadRequestException('No bank statement rows were supplied.');
    }
    const paymentReference =
      clean(dto.payment_reference) ??
      `BANK-IMPORT-${run.id}-${hashSnapshot(JSON.stringify(rows)).slice(0, 16)}`;
    const duplicate = await this.paymentImportRepository.findOne({
      where: { companyId, payrollRunId: run.id, paymentReference },
    });
    if (duplicate) {
      throw new ConflictException(
        'This bank payment confirmation was already imported for the payroll run.',
      );
    }
    if (
      [PayrollRunStatusEnum.PAID, PayrollRunStatusEnum.CLOSED].includes(
        run.status,
      )
    ) {
      throw new ConflictException(
        'No additional payment imports are allowed after payroll is fully paid.',
      );
    }

    const results = await this.resultRepository.find({
      where: { companyId, payrollRunId: run.id },
      order: { employeeId: 'ASC' },
    });
    const matchPool = new Map(
      results.map((result) => [String(result.employeeId), result]),
    );
    const byEmployeeNo = new Map<string, EmployeePayrollResult>();
    const byMaskedAccount = new Map<string, EmployeePayrollResult>();
    for (const result of results) {
      const employeeSnapshot = result.employeeSnapshot ?? {};
      const bankSnapshot = result.bankAccountSnapshot ?? {};
      const employeeNo = rowText(employeeSnapshot, [
        'employee_no',
        'employeeNo',
        'employee_number',
      ]);
      const masked = rowText(bankSnapshot, [
        'account_number_masked',
        'accountNumberMasked',
      ]);
      if (employeeNo) byEmployeeNo.set(employeeNo, result);
      if (masked) byMaskedAccount.set(masked, result);
    }

    let paidAmount = '0.00';
    let matchedCount = 0;
    let partialCount = 0;
    let failedCount = 0;
    let unmatchedCount = 0;
    const seenReferences = new Set<string>();
    const lineDrafts: Array<Partial<PayrollPaymentImportLine>> = [];
    const columnMap = this.bankColumnMap();

    for (const raw of rows) {
      const row = raw as Record<string, unknown>;
      const employeeId = this.mappedNumber(row, columnMap.employee_id);
      const employeeNo = this.mappedText(row, columnMap.employee_no);
      const accountMasked = this.mappedText(
        row,
        columnMap.account_number_masked,
      );
      const amount = this.mappedText(row, columnMap.amount, '0');
      const statementStatus = this.mappedText(row, columnMap.status);
      const rowReference = clean(this.mappedText(row, columnMap.reference));
      const normalizedStatus = statementStatus.toUpperCase();
      const result =
        (employeeId ? matchPool.get(String(employeeId)) : undefined) ??
        (employeeNo ? byEmployeeNo.get(employeeNo) : undefined) ??
        (accountMasked ? byMaskedAccount.get(accountMasked) : undefined);
      const expected = result?.netPay ?? '0.00';
      const variance = PayrollMoney.add(
        amount,
        PayrollMoney.fromCents(-PayrollMoney.toCents(expected)),
      );
      let matchStatus = 'UNMATCHED';
      if (normalizedStatus.includes('PENDING')) {
        matchStatus = 'PENDING';
      } else if (
        normalizedStatus.includes('FAIL') ||
        normalizedStatus.includes('RETURN') ||
        normalizedStatus.includes('REJECT')
      ) {
        matchStatus = normalizedStatus.includes('RETURN')
          ? 'RETURNED'
          : 'FAILED';
      } else if (rowReference && seenReferences.has(rowReference)) {
        matchStatus = 'DUPLICATE';
      } else if (result && PayrollMoney.toCents(variance) === 0n) {
        matchStatus = 'MATCHED';
      } else if (result) {
        matchStatus = 'PARTIAL';
      }
      if (rowReference) seenReferences.add(rowReference);
      if (matchStatus === 'MATCHED') matchedCount += 1;
      else if (matchStatus === 'PARTIAL') partialCount += 1;
      else if (['FAILED', 'RETURNED', 'DUPLICATE'].includes(matchStatus)) {
        failedCount += 1;
      } else {
        unmatchedCount += 1;
      }
      if (['MATCHED', 'PARTIAL'].includes(matchStatus)) {
        paidAmount = PayrollMoney.add(paidAmount, amount);
      }
      lineDrafts.push({
        companyId,
        payrollRunId: run.id,
        employeeId: result?.employeeId ?? employeeId ?? null,
        employeeNo: employeeNo || null,
        accountNumber: null,
        accountNumberMasked: accountMasked || null,
        reference: rowReference ?? null,
        amount,
        expectedAmount: expected,
        varianceAmount: variance,
        matchStatus,
        payload: {
          row: Object.fromEntries(
            Object.entries(row).map(([key, value]) =>
              /account[_-]?number(?![_-]?masked)/i.test(key)
                ? [key, null]
                : [key, value],
            ),
          ),
          statement_status: statementStatus || null,
          result_id: result?.id ?? null,
        },
      });
    }

    const matchedEmployeeIds = [
      ...new Set(
        lineDrafts
          .filter(
            (line) =>
              ['MATCHED', 'PARTIAL'].includes(String(line.matchStatus)) &&
              typeof line.employeeId === 'number',
          )
          .map((line) => Number(line.employeeId)),
      ),
    ];
    if (matchedEmployeeIds.length) {
      const priorLines = await this.paymentImportLineRepository.find({
        where: {
          companyId,
          payrollRunId: run.id,
          employeeId: In(matchedEmployeeIds),
        },
      });
      const cumulative = new Map<number, string>();
      for (const line of priorLines) {
        if (
          !['MATCHED', 'PARTIAL'].includes(line.matchStatus) ||
          !line.employeeId
        )
          continue;
        cumulative.set(
          line.employeeId,
          PayrollMoney.add(
            cumulative.get(line.employeeId) ?? '0.00',
            line.amount,
          ),
        );
      }
      for (const line of lineDrafts) {
        if (
          !['MATCHED', 'PARTIAL'].includes(String(line.matchStatus)) ||
          !line.employeeId
        )
          continue;
        const total = PayrollMoney.add(
          cumulative.get(line.employeeId) ?? '0.00',
          String(line.amount ?? '0.00'),
        );
        const expected =
          results.find((result) => result.employeeId === line.employeeId)
            ?.netPay ?? '0.00';
        if (PayrollMoney.toCents(total) > PayrollMoney.toCents(expected)) {
          throw new ConflictException(
            `Payment would exceed employee ${line.employeeId}'s net pay.`,
          );
        }
        cumulative.set(line.employeeId, total);
      }
    }

    const varianceAmount = PayrollMoney.add(
      paidAmount,
      PayrollMoney.fromCents(-PayrollMoney.toCents(run.netPayTotal)),
    );
    const status =
      failedCount > 0 || unmatchedCount > 0
        ? 'EXCEPTIONS'
        : partialCount > 0 || PayrollMoney.toCents(varianceAmount) !== 0n
          ? 'VARIANCE'
          : 'MATCHED';
    const paymentImport = await this.paymentImportRepository.save(
      this.paymentImportRepository.create({
        companyId,
        payrollRunId: run.id,
        bankBatchId: dto.bank_batch_id ?? null,
        providerKey: clean(dto.provider_key ?? 'BANK_FILE') ?? null,
        paymentReference,
        paymentDate: dto.payment_date ?? dateString(new Date()),
        recordCount: rows.length,
        matchedCount,
        partialCount,
        failedCount,
        unmatchedCount,
        expectedAmount: run.netPayTotal,
        paidAmount,
        varianceAmount,
        status,
        snapshot: {
          provider_key: dto.provider_key ?? 'BANK_FILE',
          source_hash: dto.file_text ? hashSnapshot(dto.file_text) : null,
        },
        createdByCompanyUserId: actor.companyMembershipId ?? null,
      }),
    );
    const lines = await this.paymentImportLineRepository.save(
      lineDrafts.map((line) =>
        this.paymentImportLineRepository.create({
          ...line,
          paymentImportId: paymentImport.id,
        }),
      ),
    );

    const employeePaymentLines = await this.paymentImportLineRepository.find({
      where: {
        companyId,
        payrollRunId: run.id,
        employeeId: In(results.map((result) => result.employeeId)),
      },
    });
    const paidByEmployee = new Map<number, string>();
    for (const line of employeePaymentLines) {
      if (
        !['MATCHED', 'PARTIAL'].includes(line.matchStatus) ||
        !line.employeeId
      )
        continue;
      paidByEmployee.set(
        line.employeeId,
        PayrollMoney.add(
          paidByEmployee.get(line.employeeId) ?? '0.00',
          line.amount,
        ),
      );
    }
    const fullyPaidEmployeeIds = new Set<number>();
    for (const result of results) {
      const cumulativePaid = paidByEmployee.get(result.employeeId) ?? '0.00';
      if (
        PayrollMoney.toCents(cumulativePaid) ===
        PayrollMoney.toCents(result.netPay)
      ) {
        fullyPaidEmployeeIds.add(result.employeeId);
        result.status = EmployeePayrollResultStatusEnum.PAID;
        await this.resultRepository.save(result);
        // Loan repayments post only after the full net pay is confirmed.
        await this.employeeFinancePayrollInstructionService.postForPaidPayrollResult(
          companyId,
          run.id,
          result.employeeId,
        );
        await this.obligationService?.settleForEmployee(
          companyId,
          run.id,
          result.employeeId,
        );
        await this.recoveryService?.postForPaidPayrollResult(
          companyId,
          run.id,
          result.employeeId,
        );
      }
    }
    if (
      results.length > 0 &&
      results.every(
        (result) =>
          result.status === EmployeePayrollResultStatusEnum.PAID ||
          fullyPaidEmployeeIds.has(result.employeeId),
      )
    ) {
      run.status = PayrollRunStatusEnum.PAID;
      await this.runRepository.save(run);
      // Fully confirmed by the bank: the period is paid too.
      await this.runRepository.manager.getRepository(PayrollPeriod).update(
        {
          id: run.payrollPeriodId,
          companyId,
          status: In([
            PayrollPeriodStatusEnum.LOCKED,
            PayrollPeriodStatusEnum.APPROVED,
          ]),
        },
        { status: PayrollPeriodStatusEnum.PAID },
      );
    }

    const reconciliation = await this.reconciliationRepository.save(
      this.reconciliationRepository.create({
        companyId,
        payrollRunId: run.id,
        bankBatchId: dto.bank_batch_id ?? null,
        paymentReference: paymentImport.paymentReference,
        paymentDate: paymentImport.paymentDate,
        expectedAmount: paymentImport.expectedAmount,
        paidAmount: paymentImport.paidAmount,
        varianceAmount: paymentImport.varianceAmount,
        status,
        snapshot: {
          payment_import_id: paymentImport.id,
          matched_count: matchedCount,
          partial_count: partialCount,
          failed_count: failedCount,
          unmatched_count: unmatchedCount,
        },
        reconciledByCompanyUserId: actor.companyMembershipId ?? actor.id,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.payment_statement.imported',
      entityType: 'PAYROLL_PAYMENT_IMPORT',
      entityId: paymentImport.id,
      summary: {
        payroll_run_id: run.id,
        status,
        paid_amount: paidAmount,
        variance_amount: varianceAmount,
      },
    });
    return {
      import: paymentImport,
      reconciliation,
      lines,
    };
  }

  private bankColumnMap() {
    const fallback = {
      employee_id: ['employee_id', 'employeeId'],
      employee_no: ['employee_no', 'employeeNo', 'employee_number', 'staff_no'],
      account_number: ['account_number', 'accountNumber'],
      account_number_masked: [
        'account_number_masked',
        'accountNumberMasked',
        'masked_account',
      ],
      reference: ['reference', 'payment_reference', 'transaction_reference'],
      amount: [
        'amount',
        'paid_amount',
        'paidAmount',
        'transaction_amount',
        'net_pay',
      ],
      status: ['status', 'payment_status', 'result'],
    };
    const raw = this.configService.get<string>(
      'PAYROLL_BANK_IMPORT_COLUMN_MAP',
    );
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(fallback).map(([key, aliases]) => [
          key,
          this.stringArray(parsed[key], aliases),
        ]),
      ) as typeof fallback;
    } catch {
      return fallback;
    }
  }

  private stringArray(value: unknown, fallback: string[]) {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : fallback;
  }

  private mappedText(
    row: Record<string, unknown>,
    keys: string[],
    fallback = '',
  ) {
    const lookup = new Map(
      Object.entries(row).map(([key, value]) => [
        key.trim().toLowerCase(),
        value,
      ]),
    );
    for (const key of keys) {
      const direct = row[key];
      const value =
        direct !== undefined ? direct : lookup.get(key.trim().toLowerCase());
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number' && Number.isFinite(value))
        return String(value);
    }
    return rowText(row, keys, fallback);
  }

  private mappedNumber(row: Record<string, unknown>, keys: string[]) {
    const value = this.mappedText(row, keys);
    if (!value) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
}

@Injectable()
export class PayrollAccountingService {
  constructor(
    private readonly configService: ConfigService,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(PayrollRun)
    private readonly runRepository: Repository<PayrollRun>,
    @InjectRepository(EmployeePayrollResult)
    private readonly resultRepository: Repository<EmployeePayrollResult>,
    @InjectRepository(EmployeePayrollLineItem)
    private readonly lineRepository: Repository<EmployeePayrollLineItem>,
    @InjectRepository(PayrollAccountingMapping)
    private readonly mappingRepository: Repository<PayrollAccountingMapping>,
    @InjectRepository(PayrollJournalBatch)
    private readonly journalRepository: Repository<PayrollJournalBatch>,
    private readonly employeeFinancePayrollInstructionService: EmployeeFinancePayrollInstructionService,
  ) {}

  async generate(actor: AuthenticatedUser, payrollRunId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const existing = await this.journalRepository.findOne({
      where: { companyId, payrollRunId },
    });
    if (existing) return existing;
    const run = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');
    requirePayableRun(run);
    if (
      ![
        PayrollRunStatusEnum.LOCKED,
        PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
        PayrollRunStatusEnum.PAID,
        PayrollRunStatusEnum.CLOSED,
      ].includes(run.status)
    ) {
      throw new ConflictException(
        'Journals can be generated only from locked or paid payroll.',
      );
    }
    const lines = await this.lineRepository.find({
      where: { companyId, payrollRunId },
    });
    const results = await this.resultRepository.find({
      where: { companyId, payrollRunId },
    });
    const resultMap = new Map(
      results.map((result) => [result.employeeId, result]),
    );
    const mappings = await this.mappingRepository.find({
      where: { companyId },
    });
    const mappingMap = new Map(
      mappings.map((item) => [item.componentCode, item]),
    );
    const entries: Record<string, unknown>[] = [];
    let debit = '0.00';
    let credit = '0.00';
    for (const line of lines) {
      if (
        line.componentType === String(PayrollComponentTypeEnum.INFORMATIONAL)
      ) {
        continue;
      }
      const amount =
        PayrollMoney.toCents(line.employerAmount) > 0n
          ? line.employerAmount
          : line.amount;
      if (PayrollMoney.toCents(amount) === 0n) continue;
      const mapping = mappingMap.get(line.componentCode);
      const internalMapping = mapping ?? this.internalAccountingMapping(line);
      const result = resultMap.get(line.employeeId);
      const context = this.accountingContext(run, line, result);
      const debitAccount = this.resolveMappedAccount(
        internalMapping,
        'debit',
        context,
      );
      const creditAccount = this.resolveMappedAccount(
        internalMapping,
        'credit',
        context,
      );
      entries.push({
        employee_id: line.employeeId,
        component_code: line.componentCode,
        debit_account: debitAccount,
        credit_account: creditAccount,
        amount,
        dimensions: context,
        mapping_source: mapping ? 'COMPANY_MAPPING' : 'INTERNAL_DEFAULT',
      });
      debit = PayrollMoney.add(debit, amount);
      credit = PayrollMoney.add(credit, amount);
    }
    for (const result of results) {
      if (PayrollMoney.toCents(result.netPay) <= 0n) continue;
      const settlementMapping = mappingMap.get('NET_PAY_SETTLEMENT');
      const employeeSnapshot = result.employeeSnapshot ?? {};
      const settlementContext = {
        employee_id: result.employeeId,
        payroll_group_id: run.payrollGroupId,
        branch_id: employeeSnapshot.branch_id ?? null,
        department_id: employeeSnapshot.department_id ?? null,
        cost_center_id: employeeSnapshot.cost_center_id ?? null,
        employee_category:
          employeeSnapshot.employee_category ??
          employeeSnapshot.employment_type ??
          null,
      };
      entries.push({
        employee_id: result.employeeId,
        component_code: 'NET_PAY_SETTLEMENT',
        debit_account: settlementMapping
          ? this.resolveMappedAccount(
              settlementMapping,
              'debit',
              settlementContext,
            )
          : 'SYS_PAYROLL_PAYABLE',
        credit_account: settlementMapping
          ? this.resolveMappedAccount(
              settlementMapping,
              'credit',
              settlementContext,
            )
          : 'SYS_INTERNAL_CASH_CLEARING',
        amount: result.netPay,
        dimensions: settlementContext,
        mapping_source: settlementMapping
          ? 'COMPANY_MAPPING'
          : 'INTERNAL_DEFAULT',
      });
      debit = PayrollMoney.add(debit, result.netPay);
      credit = PayrollMoney.add(credit, result.netPay);
    }
    if (PayrollMoney.toCents(debit) !== PayrollMoney.toCents(credit)) {
      throw new ConflictException(
        'Payroll journal debit and credit totals do not balance.',
      );
    }
    const journal = await this.journalRepository.save(
      this.journalRepository.create({
        companyId,
        payrollRunId,
        batchNo: `PJ-${run.runNo}`,
        debitTotal: debit,
        creditTotal: credit,
        entries,
      }),
    );
    await this.auditService.log({
      actor,
      action: 'payroll.journal.generated',
      entityType: 'PAYROLL_JOURNAL_BATCH',
      entityId: journal.id,
      summary: {
        payroll_run_id: run.id,
        entry_count: entries.length,
        debit_total: debit,
        credit_total: credit,
        payroll_net_pay_total: run.netPayTotal,
        locked_result_count: results.length,
        result_hashes: results.map((result) => result.calculationHash),
      },
    });
    return journal;
  }

  private internalAccountingMapping(
    line: EmployeePayrollLineItem,
  ): Pick<
    PayrollAccountingMapping,
    'debitAccountCode' | 'creditAccountCode' | 'dimensions'
  > {
    const component = line.componentCode
      .replace(/[^A-Z0-9_]/gi, '_')
      .toUpperCase();
    switch (line.componentType as PayrollComponentTypeEnum) {
      case PayrollComponentTypeEnum.DEDUCTION:
        return {
          debitAccountCode: 'SYS_PAYROLL_PAYABLE',
          creditAccountCode: `SYS_PAYROLL_LIABILITY_${component}`,
          dimensions: { internal_default: true },
        };
      case PayrollComponentTypeEnum.EMPLOYER_CONTRIBUTION:
      case PayrollComponentTypeEnum.EMPLOYER_LEVY:
        return {
          debitAccountCode: 'SYS_EMPLOYER_PAYROLL_EXPENSE',
          creditAccountCode: `SYS_PAYROLL_LIABILITY_${component}`,
          dimensions: { internal_default: true },
        };
      case PayrollComponentTypeEnum.INFORMATIONAL:
        return {
          debitAccountCode: 'SYS_PAYROLL_INFORMATIONAL',
          creditAccountCode: 'SYS_PAYROLL_INFORMATIONAL',
          dimensions: { internal_default: true },
        };
      default:
        return {
          debitAccountCode: 'SYS_PAYROLL_EXPENSE',
          creditAccountCode: 'SYS_PAYROLL_PAYABLE',
          dimensions: { internal_default: true },
        };
    }
  }

  async recordRemittance(
    actor: AuthenticatedUser,
    runId: number,
    dto: RecordStatutoryRemittanceDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const reference = dto.reference.trim();
    if (PayrollMoney.toCents(dto.amount) <= 0n || !reference)
      throw new BadRequestException(
        'A positive amount and payment reference are required.',
      );
    return this.runRepository.manager.transaction(async (manager) => {
      const run = await manager.getRepository(PayrollRun).findOne({
        where: { id: runId, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!run) throw new NotFoundException('Payroll run not found.');
      requirePayableRun(run);
      if (
        ![PayrollRunStatusEnum.PAID, PayrollRunStatusEnum.CLOSED].includes(
          run.status,
        )
      )
        throw new ConflictException(
          'Confirm salary payment before recording a statutory remittance.',
        );
      const [existing] = await manager.query<
        {
          id: number;
          amount: string;
          paid_on: string;
          replaces_remittance_id: number | null;
        }[]
      >(
        `SELECT id, amount, paid_on::text, replaces_remittance_id
         FROM payroll_statutory_remittances
         WHERE company_id=$1 AND payroll_run_id=$2 AND component_code=$3 AND reference=$4 AND reversed_at IS NULL`,
        [companyId, runId, dto.component_code, reference],
      );
      if (existing) {
        if (
          PayrollMoney.toCents(existing.amount) !==
            PayrollMoney.toCents(dto.amount) ||
          existing.paid_on !== dto.paid_on ||
          existing.replaces_remittance_id !==
            (dto.replaces_remittance_id ?? null)
        )
          throw new ConflictException(
            'This payment reference already has different details.',
          );
        return { id: existing.id };
      }
      const [prior] = await manager.query<{ id: number }[]>(
        `SELECT id FROM payroll_statutory_remittances
         WHERE company_id=$1 AND payroll_run_id=$2 AND component_code=$3 AND reference=$4
         ORDER BY id DESC LIMIT 1`,
        [companyId, runId, dto.component_code, reference],
      );
      if (prior && prior.id !== dto.replaces_remittance_id) {
        throw new ConflictException(
          'This reference was reversed. Start the replacement from the reversed payment.',
        );
      }
      if (dto.replaces_remittance_id) {
        const [reversed] = await manager.query<{ id: number }[]>(
          `SELECT original.id FROM payroll_statutory_remittances original
           WHERE original.id=$1 AND original.company_id=$2 AND original.payroll_run_id=$3
             AND original.reversed_at IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM payroll_statutory_remittances replacement
               WHERE replacement.replaces_remittance_id=original.id
             )`,
          [dto.replaces_remittance_id, companyId, runId],
        );
        if (!reversed)
          throw new ConflictException(
            'Only a reversed payment without a replacement can be replaced.',
          );
      }
      const due = (
        await statutoryLiabilities(manager, companyId, [runId])
      ).find((item) => item.component_code === dto.component_code);
      if (
        !due ||
        PayrollMoney.toCents(dto.amount) >
          PayrollMoney.toCents(due.outstanding_amount)
      )
        throw new ConflictException(
          'The remittance exceeds the outstanding statutory liability.',
        );
      const [receipt] = await manager.query<{ id: number }[]>(
        `INSERT INTO payroll_statutory_remittances
         (company_id, payroll_run_id, component_code, amount, paid_on, reference, recorded_by, replaces_remittance_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [
          companyId,
          runId,
          dto.component_code,
          dto.amount,
          dto.paid_on,
          reference,
          actor.companyMembershipId ?? actor.id,
          dto.replaces_remittance_id ?? null,
        ],
      );
      await manager.getRepository(PayrollAuditLog).save({
        companyId,
        actorCompanyUserId: actor.companyMembershipId,
        action: 'payroll.statutory.remittance_recorded',
        entityType: 'PAYROLL_RUN',
        entityId: String(runId),
        summary: {
          receipt_id: receipt.id,
          component_code: dto.component_code,
          amount: dto.amount,
          paid_on: dto.paid_on,
          reference,
          replaces_remittance_id: dto.replaces_remittance_id ?? null,
        },
      });
      return { id: receipt.id };
    });
  }

  async listRemittances(actor: AuthenticatedUser, runId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!(await this.runRepository.existsBy({ companyId, id: runId }))) {
      throw new NotFoundException('Payroll run not found.');
    }
    return this.runRepository.manager.query<
      {
        id: number;
        component_code: string;
        amount: string;
        paid_on: string;
        reference: string;
        recorded_at: Date;
        reversed_at: Date | null;
        reversal_reason: string | null;
        replaces_remittance_id: number | null;
      }[]
    >(
      `SELECT id, component_code, amount, paid_on::text, reference, recorded_at,
         reversed_at, reversal_reason, replaces_remittance_id
       FROM payroll_statutory_remittances
       WHERE company_id=$1 AND payroll_run_id=$2
       ORDER BY paid_on DESC, id DESC`,
      [companyId, runId],
    );
  }

  async reverseRemittance(
    actor: AuthenticatedUser,
    runId: number,
    receiptId: number,
    reason: string,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const explanation = reason.trim();
    if (!explanation || explanation.length > 1000) {
      throw new BadRequestException(
        'Enter a reversal reason of up to 1000 characters.',
      );
    }
    return this.runRepository.manager.transaction(async (manager) => {
      // Serialize corrections with recordings so outstanding liability is consistent.
      const run = await manager.getRepository(PayrollRun).findOne({
        where: { id: runId, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!run) throw new NotFoundException('Payroll run not found.');
      requirePayableRun(run);
      const [receipt] = await manager.query<
        {
          id: number;
          component_code: string;
          amount: string;
          reference: string;
          reversed_at: Date | null;
          reversal_reason: string | null;
        }[]
      >(
        `SELECT id, component_code, amount, reference, reversed_at, reversal_reason
         FROM payroll_statutory_remittances WHERE company_id=$1 AND payroll_run_id=$2 AND id=$3`,
        [companyId, runId, receiptId],
      );
      if (!receipt) throw new NotFoundException('Statutory payment not found.');
      if (receipt.reversed_at) {
        if (receipt.reversal_reason !== explanation) {
          throw new ConflictException(
            'This payment has already been reversed.',
          );
        }
        return { id: receipt.id, reversed_at: receipt.reversed_at };
      }
      const reversedAt = new Date();
      await manager.query(
        `UPDATE payroll_statutory_remittances SET reversed_at=$4, reversed_by=$5, reversal_reason=$6
         WHERE company_id=$1 AND payroll_run_id=$2 AND id=$3 AND reversed_at IS NULL`,
        [
          companyId,
          runId,
          receiptId,
          reversedAt,
          actor.companyMembershipId ?? actor.id,
          explanation,
        ],
      );
      await manager.getRepository(PayrollAuditLog).save({
        companyId,
        actorCompanyUserId: actor.companyMembershipId,
        action: 'payroll.statutory.remittance_reversed',
        entityType: 'PAYROLL_RUN',
        entityId: String(runId),
        summary: {
          receipt_id: receipt.id,
          component_code: receipt.component_code,
          amount: receipt.amount,
          reference: receipt.reference,
          reason: explanation,
        },
      });
      return { id: receipt.id, reversed_at: reversedAt };
    });
  }

  async exportJournal(
    actor: AuthenticatedUser,
    batchId: number,
    format = 'csv',
  ) {
    const journal = await this.findJournal(actor, batchId);
    const normalizedFormat = format.trim().toLowerCase();
    if (!['csv', 'json'].includes(normalizedFormat)) {
      throw new BadRequestException(
        'Journal export format must be csv or json.',
      );
    }
    await this.auditService.log({
      actor,
      action: 'payroll.journal.exported',
      entityType: 'PAYROLL_JOURNAL_BATCH',
      entityId: journal.id,
      summary: { format: normalizedFormat },
    });
    if (normalizedFormat === 'json') {
      return {
        file_name: `${journal.batchNo}.json`,
        mime_type: 'application/json',
        content: JSON.stringify(
          {
            batch_no: journal.batchNo,
            payroll_run_id: journal.payrollRunId,
            debit_total: journal.debitTotal,
            credit_total: journal.creditTotal,
            entries: journal.entries,
          },
          null,
          2,
        ),
      };
    }
    const entries = journal.entries ?? [];
    const headers = [
      'batch_no',
      'payroll_run_id',
      'employee_id',
      'component_code',
      'account_code',
      'debit',
      'credit',
      'dimensions',
    ];
    const rows = [
      headers.join(','),
      ...entries.flatMap((entry) => [
        [
          journal.batchNo,
          journal.payrollRunId,
          entry.employee_id,
          entry.component_code,
          entry.debit_account,
          entry.amount,
          '',
          entry.dimensions,
        ]
          .map((value) => this.csvCell(value))
          .join(','),
        [
          journal.batchNo,
          journal.payrollRunId,
          entry.employee_id,
          entry.component_code,
          entry.credit_account,
          '',
          entry.amount,
          entry.dimensions,
        ]
          .map((value) => this.csvCell(value))
          .join(','),
      ]),
      [
        'CONTROL',
        journal.payrollRunId,
        '',
        '',
        'DEBIT_TOTAL',
        journal.debitTotal,
        'CREDIT_TOTAL',
        journal.creditTotal,
      ]
        .map((value) => this.csvCell(value))
        .join(','),
    ];
    return {
      file_name: `${journal.batchNo}.csv`,
      mime_type: 'text/csv',
      content: rows.join('\n'),
    };
  }

  async listJournals(actor: AuthenticatedUser, payrollRunId?: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.journalRepository.find({
      where: {
        companyId,
        ...(payrollRunId ? { payrollRunId } : {}),
      },
      order: { createdAt: 'DESC' },
    });
  }

  async internalLedger(actor: AuthenticatedUser, payrollRunId?: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const journals = await this.journalRepository.find({
      where: {
        companyId,
        status: PayrollOutputStatusEnum.POSTED,
        ...(payrollRunId ? { payrollRunId } : {}),
      },
      order: { createdAt: 'ASC' },
    });
    const accountTotals = new Map<string, { debit: string; credit: string }>();
    for (const journal of journals) {
      for (const entry of journal.entries ?? []) {
        const amount = stringOrNumberFromUnknown(entry.amount, '0.00');
        const debitAccount = stringOrNumberFromUnknown(entry.debit_account);
        const creditAccount = stringOrNumberFromUnknown(entry.credit_account);
        if (!debitAccount || !creditAccount) continue;
        const debit = accountTotals.get(debitAccount) ?? {
          debit: '0.00',
          credit: '0.00',
        };
        debit.debit = PayrollMoney.add(debit.debit, amount);
        accountTotals.set(debitAccount, debit);
        const credit = accountTotals.get(creditAccount) ?? {
          debit: '0.00',
          credit: '0.00',
        };
        credit.credit = PayrollMoney.add(credit.credit, amount);
        accountTotals.set(creditAccount, credit);
      }
    }
    const accounts = [...accountTotals.entries()]
      .map(([account_code, totals]) => ({ account_code, ...totals }))
      .sort((left, right) =>
        left.account_code.localeCompare(right.account_code),
      );
    const debitTotal = accounts.reduce(
      (total, account) => PayrollMoney.add(total, account.debit),
      '0.00',
    );
    const creditTotal = accounts.reduce(
      (total, account) => PayrollMoney.add(total, account.credit),
      '0.00',
    );
    return {
      ledger: 'INTERNAL_PAYROLL_JOURNAL',
      payroll_run_id: payrollRunId ?? null,
      posted_journal_count: journals.length,
      debit_total: debitTotal,
      credit_total: creditTotal,
      balanced:
        PayrollMoney.toCents(debitTotal) === PayrollMoney.toCents(creditTotal),
      accounts,
      journals: journals.map((journal) => ({
        id: journal.id,
        payroll_run_id: journal.payrollRunId,
        batch_no: journal.batchNo,
        external_reference: journal.externalReference,
        created_at: journal.createdAt,
      })),
    };
  }

  async post(
    actor: AuthenticatedUser,
    batchId: number,
    dto: PostPayrollJournalDto,
  ) {
    const journal = await this.findJournal(actor, batchId);
    if (journal.status === PayrollOutputStatusEnum.POSTED) return journal;
    if (
      PayrollMoney.toCents(journal.debitTotal) !==
      PayrollMoney.toCents(journal.creditTotal)
    ) {
      throw new ConflictException(
        'Only balanced payroll journals can be posted.',
      );
    }
    journal.externalReference =
      clean(dto.external_reference) ?? `${journal.batchNo}-INTERNAL`;
    const endpoint = this.configService.get<string>('PAYROLL_ERP_POST_URL');
    const provider = endpoint
      ? (clean(dto.provider_key) ?? 'WEBHOOK_ERP')
      : 'SYSTEM_LEDGER';
    const postingPayload = {
      provider,
      company_id: journal.companyId,
      payroll_run_id: journal.payrollRunId,
      batch_no: journal.batchNo,
      external_reference: journal.externalReference,
      debit_total: journal.debitTotal,
      credit_total: journal.creditTotal,
      entries: journal.entries ?? [],
      metadata: dto.payload ?? {},
    };
    const dryRun = Boolean(
      dto.payload &&
      typeof dto.payload === 'object' &&
      !Array.isArray(dto.payload) &&
      dto.payload.dry_run === true,
    );
    let providerResponse: Record<string, unknown> | null = null;
    if (!dryRun && endpoint) {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: this.erpHeaders(),
        body: JSON.stringify(postingPayload),
      });
      providerResponse = {
        status: response.status,
        ok: response.ok,
        body: await response.text(),
      };
      if (!response.ok) {
        throw new BadRequestException({
          message: 'Payroll ERP posting endpoint rejected the journal batch.',
          providerResponse,
        });
      }
    }
    if (dryRun) {
      await this.auditService.log({
        actor,
        action: 'payroll.journal.post_dry_run',
        entityType: 'PAYROLL_JOURNAL_BATCH',
        entityId: journal.id,
        summary: {
          provider_key: provider,
          external_reference: journal.externalReference,
          endpoint_configured: Boolean(endpoint),
        },
      });
      return {
        ...journal,
        posting_dry_run: true,
        posting_endpoint_configured: Boolean(endpoint),
        posting_payload: postingPayload,
      };
    }
    journal.status = PayrollOutputStatusEnum.POSTED;
    journal.entries = (journal.entries ?? []).map((entry) => ({
      ...entry,
      posting_provider: provider,
      posting_reference: journal.externalReference,
      posting_dry_run: dryRun,
      posting_endpoint_configured: Boolean(endpoint),
      provider_response: providerResponse,
    }));
    await this.auditService.log({
      actor,
      action: endpoint
        ? 'payroll.journal.erp_posted'
        : 'payroll.journal.internal_posted',
      entityType: 'PAYROLL_JOURNAL_BATCH',
      entityId: journal.id,
      summary: {
        provider_key: provider,
        external_reference: journal.externalReference,
        dry_run: dryRun,
        endpoint_configured: Boolean(endpoint),
        posting_mode: endpoint ? 'ERP' : 'INTERNAL_LEDGER',
      },
    });
    return this.journalRepository.save(journal);
  }

  async reverse(
    actor: AuthenticatedUser,
    batchId: number,
    dto: PostPayrollJournalDto,
  ) {
    const journal = await this.findJournal(actor, batchId);
    if (journal.status === PayrollOutputStatusEnum.CANCELLED) return journal;
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.employeeFinancePayrollInstructionService.reversePayrollRun(
      companyId,
      journal.payrollRunId,
    );
    journal.status = PayrollOutputStatusEnum.CANCELLED;
    journal.externalReference =
      clean(dto.external_reference) ??
      journal.externalReference ??
      `REV-${journal.batchNo}`;
    journal.entries = (journal.entries ?? []).map((entry) => ({
      ...entry,
      reversal_reference: journal.externalReference,
      reversal_provider: dto.provider_key ?? 'MANUAL_ERP',
      reversed_at: new Date().toISOString(),
    }));
    await this.auditService.log({
      actor,
      action: 'payroll.journal.reversed',
      entityType: 'PAYROLL_JOURNAL_BATCH',
      entityId: journal.id,
      summary: {
        provider_key: dto.provider_key ?? 'MANUAL_ERP',
        external_reference: journal.externalReference,
      },
    });
    return this.journalRepository.save(journal);
  }

  private async findJournal(actor: AuthenticatedUser, batchId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const journal = await this.journalRepository.findOne({
      where: { id: batchId, companyId },
    });
    if (!journal)
      throw new NotFoundException('Payroll journal batch not found.');
    return journal;
  }

  private erpHeaders() {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    const authType = (
      this.configService.get<string>('PAYROLL_ERP_AUTH_TYPE') ?? 'none'
    )
      .trim()
      .toLowerCase();
    if (authType === 'bearer') {
      const token = this.configService.get<string>('PAYROLL_ERP_AUTH_TOKEN');
      if (token) headers.authorization = `Bearer ${token}`;
    } else if (authType === 'api-key') {
      const header =
        this.configService.get<string>('PAYROLL_ERP_API_KEY_HEADER') ??
        'x-api-key';
      const value = this.configService.get<string>('PAYROLL_ERP_API_KEY');
      if (value) headers[header] = value;
    } else if (authType === 'basic') {
      const username = this.configService.get<string>(
        'PAYROLL_ERP_BASIC_USERNAME',
      );
      const password = this.configService.get<string>(
        'PAYROLL_ERP_BASIC_PASSWORD',
      );
      if (username && password) {
        headers.authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
      }
    }
    return headers;
  }

  private csvCell(value: unknown) {
    const text =
      typeof value === 'string'
        ? value
        : value === null || value === undefined
          ? ''
          : JSON.stringify(value);
    return `"${text.replace(/"/g, '""')}"`;
  }

  private accountingContext(
    run: PayrollRun,
    line: EmployeePayrollLineItem,
    result?: EmployeePayrollResult,
  ) {
    const employeeSnapshot = result?.employeeSnapshot ?? {};
    const calculationSnapshot = line.calculationSnapshot ?? {};
    return {
      payroll_group_id: run.payrollGroupId,
      branch_id: employeeSnapshot.branch_id ?? null,
      department_id: employeeSnapshot.department_id ?? null,
      cost_center_id: employeeSnapshot.cost_center_id ?? null,
      employee_category:
        employeeSnapshot.employee_category ??
        employeeSnapshot.employment_type ??
        null,
      project_id:
        calculationSnapshot.project_id ?? calculationSnapshot.projectId ?? null,
      source_type: line.sourceType,
    };
  }

  private resolveMappedAccount(
    mapping: Pick<
      PayrollAccountingMapping,
      'debitAccountCode' | 'creditAccountCode' | 'dimensions'
    >,
    side: 'debit' | 'credit',
    context: Record<string, unknown>,
  ) {
    const dimensions = mapping.dimensions ?? {};
    const base =
      side === 'debit' ? mapping.debitAccountCode : mapping.creditAccountCode;
    const mapKeys = [
      `${side}_accounts_by_project`,
      `${side}_accounts_by_cost_center`,
      `${side}_accounts_by_employee_category`,
      `${side}_accounts_by_branch`,
      `${side}_accounts_by_department`,
      `${side}_accounts_by_payroll_group`,
    ];
    const contextKeys = [
      'project_id',
      'cost_center_id',
      'employee_category',
      'branch_id',
      'department_id',
      'payroll_group_id',
    ];
    for (let index = 0; index < mapKeys.length; index += 1) {
      const value = dimensions[mapKeys[index]];
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        continue;
      }
      const rawLookupKey = context[contextKeys[index]];
      const lookupKey =
        typeof rawLookupKey === 'string' || typeof rawLookupKey === 'number'
          ? String(rawLookupKey)
          : '';
      const account = (value as Record<string, unknown>)[lookupKey];
      if (typeof account === 'string' && account.trim()) {
        return account.trim();
      }
    }
    return base;
  }
}

@Injectable()
export class PayrollReportsService {
  constructor(
    private readonly configService: ConfigService,
    private readonly hrAccessService: HrAccessService,
    @InjectRepository(PayrollRun)
    private readonly runRepository: Repository<PayrollRun>,
    @InjectRepository(EmployeePayrollResult)
    private readonly resultRepository: Repository<EmployeePayrollResult>,
    @InjectRepository(EmployeePayrollLineItem)
    private readonly lineRepository: Repository<EmployeePayrollLineItem>,
    @InjectRepository(PayrollPeriod)
    private readonly periodRepository: Repository<PayrollPeriod>,
    @InjectRepository(PayrollInput)
    private readonly inputRepository: Repository<PayrollInput>,
    @InjectRepository(EmployeePayrollProfile)
    private readonly profileRepository: Repository<EmployeePayrollProfile>,
    @InjectRepository(PayrollDeductionShortfall)
    private readonly shortfallRepository: Repository<PayrollDeductionShortfall>,
    @InjectRepository(PayrollRunApproval)
    private readonly approvalRepository: Repository<PayrollRunApproval>,
    @InjectRepository(PayrollBankBatch)
    private readonly bankBatchRepository: Repository<PayrollBankBatch>,
    @InjectRepository(PayrollJournalBatch)
    private readonly journalRepository: Repository<PayrollJournalBatch>,
    @InjectRepository(PayrollPaymentReconciliation)
    private readonly paymentReconciliationRepository: Repository<PayrollPaymentReconciliation>,
    @InjectRepository(EmployeeFinancePayrollInstruction)
    private readonly financeInstructionRepository: Repository<EmployeeFinancePayrollInstruction>,
    @InjectRepository(EmployeeFinanceLedgerEntry)
    private readonly financeLedgerRepository: Repository<EmployeeFinanceLedgerEntry>,
    @InjectRepository(PayrollVarianceResult)
    private readonly varianceRepository: Repository<PayrollVarianceResult>,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(Department)
    private readonly departmentRepository: Repository<Department>,
    @InjectRepository(Branch)
    private readonly branchRepository: Repository<Branch>,
    @InjectRepository(CostCenter)
    private readonly costCenterRepository: Repository<CostCenter>,
  ) {}

  async dashboard(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const [
      latestRun,
      lockedRuns,
      activeRuns,
      openInputs,
      enabledProfiles,
      totalPeriods,
    ] = await Promise.all([
      this.runRepository.findOne({
        where: { companyId, runType: Not(PayrollRunTypeEnum.PARALLEL_TEST) },
        order: { id: 'DESC' },
      }),
      this.runRepository.count({
        where: { companyId, status: PayrollRunStatusEnum.LOCKED },
      }),
      this.runRepository.count({
        where: {
          companyId,
          runType: Not(PayrollRunTypeEnum.PARALLEL_TEST),
          status: In([
            PayrollRunStatusEnum.INPUT_VALIDATION,
            PayrollRunStatusEnum.READY_TO_PROCESS,
            PayrollRunStatusEnum.PROCESSING,
            PayrollRunStatusEnum.CALCULATED,
            PayrollRunStatusEnum.PENDING_HR_APPROVAL,
            PayrollRunStatusEnum.PENDING_FINANCE_APPROVAL,
            PayrollRunStatusEnum.PENDING_MANAGEMENT_APPROVAL,
            PayrollRunStatusEnum.APPROVED,
          ]),
        },
      }),
      this.inputRepository.count({
        where: {
          companyId,
          status: In([
            PayrollInputStatusEnum.DRAFT,
            PayrollInputStatusEnum.PENDING_LOAN_INTEGRATION,
          ]),
        },
      }),
      this.profileRepository.count({
        where: { companyId, payrollEnabled: true },
      }),
      this.periodRepository.count({ where: { companyId } }),
    ]);
    return {
      latest_run: latestRun,
      locked_runs: lockedRuns,
      active_runs: activeRuns,
      pending_inputs: openInputs,
      enabled_profiles: enabledProfiles,
      total_periods: totalPeriods,
      latest_locked_cost:
        latestRun?.status === PayrollRunStatusEnum.LOCKED
          ? latestRun.totalEmployerCost
          : null,
      latest_locked_net_pay:
        latestRun?.status === PayrollRunStatusEnum.LOCKED
          ? latestRun.netPayTotal
          : null,
      payroll_ready: Boolean(latestRun),
    };
  }

  async variance(
    actor: AuthenticatedUser,
    payrollRunId: number,
    comparisonRunId?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const currentRun = await this.runRepository.findOne({
      where: { id: payrollRunId, companyId },
    });
    if (!currentRun) throw new NotFoundException('Payroll run not found.');
    if (!comparisonRunId) {
      throw new BadRequestException(
        'Select the immediately preceding comparable finalized payroll run.',
      );
    }
    const comparisonRun = await this.runRepository.findOne({
      where: { id: comparisonRunId, companyId },
    });
    if (!comparisonRun) {
      throw new NotFoundException('Comparison payroll run not found.');
    }
    const currentPeriod = await this.periodRepository.findOne({
      where: { id: currentRun.payrollPeriodId, companyId },
    });
    const comparisonPeriod = await this.periodRepository.findOne({
      where: { id: comparisonRun.payrollPeriodId, companyId },
    });
    if (!currentPeriod || !comparisonPeriod) {
      throw new ConflictException('Payroll run period could not be resolved.');
    }
    const previousMonth = new Date(
      Date.UTC(currentPeriod.periodYear, currentPeriod.periodMonth - 2, 1),
    );
    const finalizedStatuses = [
      PayrollRunStatusEnum.LOCKED,
      PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
      PayrollRunStatusEnum.PAID,
      PayrollRunStatusEnum.CLOSED,
    ];
    if (
      !finalizedStatuses.includes(currentRun.status) ||
      !finalizedStatuses.includes(comparisonRun.status)
    ) {
      throw new ConflictException(
        'Variance can only compare finalized payroll runs.',
      );
    }
    if (
      currentRun.runType !== PayrollRunTypeEnum.REGULAR ||
      comparisonRun.runType !== PayrollRunTypeEnum.REGULAR ||
      currentRun.payrollGroupId !== comparisonRun.payrollGroupId ||
      currentPeriod.payrollCalendarId !== comparisonPeriod.payrollCalendarId ||
      comparisonPeriod.periodYear !== previousMonth.getUTCFullYear() ||
      comparisonPeriod.periodMonth !== previousMonth.getUTCMonth() + 1
    ) {
      throw new ConflictException(
        'Variance requires regular payroll runs for the same calendar and payroll group in consecutive months.',
      );
    }

    const [current, comparison] = await Promise.all([
      this.resultRepository.find({ where: { companyId, payrollRunId } }),
      this.resultRepository.find({
        where: { companyId, payrollRunId: comparisonRunId },
      }),
    ]);
    const currentLines = await this.lineRepository.find({
      where: { companyId, payrollRunId },
    });
    const comparisonLines = await this.lineRepository.find({
      where: { companyId, payrollRunId: comparisonRunId },
    });
    const currentByEmployee = new Map(
      current.map((item) => [item.employeeId, item]),
    );
    const comparisonByEmployee = new Map(
      comparison.map((item) => [item.employeeId, item]),
    );
    const employeeIds = [
      ...new Set([...currentByEmployee.keys(), ...comparisonByEmployee.keys()]),
    ].sort((a, b) => a - b);
    const componentsByEmployee = (lines: EmployeePayrollLineItem[]) => {
      const values = new Map<number, Map<string, string>>();
      for (const line of lines) {
        const employeeComponents =
          values.get(line.employeeId) ?? new Map<string, string>();
        const key = `${line.componentType}:${line.componentCode}`;
        employeeComponents.set(
          key,
          PayrollMoney.add(employeeComponents.get(key) ?? '0.00', line.amount),
        );
        values.set(line.employeeId, employeeComponents);
      }
      return values;
    };
    const currentComponents = componentsByEmployee(currentLines);
    const comparisonComponents = componentsByEmployee(comparisonLines);
    const delta = (value: string, baseline: string) =>
      PayrollMoney.add(
        value,
        PayrollMoney.fromCents(-PayrollMoney.toCents(baseline)),
      );
    const percentageDelta = (value: string, baseline: string) => {
      const baselineCents = PayrollMoney.toCents(baseline);
      if (baselineCents === 0n) return null;
      const percentageHundredths =
        ((PayrollMoney.toCents(value) - baselineCents) * 10000n) /
        (baselineCents < 0n ? -baselineCents : baselineCents);
      const negative = percentageHundredths < 0n;
      const absolute = negative ? -percentageHundredths : percentageHundredths;
      return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
    };
    const rows = employeeIds.map((employeeId) => {
      const item = currentByEmployee.get(employeeId);
      const previous = comparisonByEmployee.get(employeeId);
      const currentEarnings = item?.grossPay ?? '0.00';
      const previousEarnings = previous?.grossPay ?? '0.00';
      const currentDeductions = item?.employeeDeductions ?? '0.00';
      const previousDeductions = previous?.employeeDeductions ?? '0.00';
      const currentNet = item?.netPay ?? '0.00';
      const previousNet = previous?.netPay ?? '0.00';
      const currentEmployer = item?.employerContributions ?? '0.00';
      const previousEmployer = previous?.employerContributions ?? '0.00';
      const thisComponents: Map<string, string> =
        currentComponents.get(employeeId) ?? new Map<string, string>();
      const priorComponents: Map<string, string> =
        comparisonComponents.get(employeeId) ?? new Map<string, string>();
      const componentKeys = [
        ...new Set([...thisComponents.keys(), ...priorComponents.keys()]),
      ].sort();
      const componentVariances = componentKeys.map((key) => ({
        component: key,
        current_amount: thisComponents.get(key) ?? '0.00',
        comparison_amount: priorComponents.get(key) ?? '0.00',
        variance: delta(
          thisComponents.get(key) ?? '0.00',
          priorComponents.get(key) ?? '0.00',
        ),
        variance_percentage: percentageDelta(
          thisComponents.get(key) ?? '0.00',
          priorComponents.get(key) ?? '0.00',
        ),
      }));
      const grossVariance = delta(currentEarnings, previousEarnings);
      const deductionVariance = delta(currentDeductions, previousDeductions);
      const employerVariance = delta(currentEmployer, previousEmployer);
      const netVariance = delta(currentNet, previousNet);
      return {
        employee_id: employeeId,
        population_change: !previous
          ? 'JOINER_OR_NEWLY_IN_SCOPE'
          : !item
            ? 'LEAVER_OR_NO_LONGER_IN_SCOPE'
            : 'CONTINUING',
        current_gross: currentEarnings,
        comparison_gross: previousEarnings,
        gross_variance: grossVariance,
        gross_variance_percentage: percentageDelta(
          currentEarnings,
          previousEarnings,
        ),
        current_employee_deductions: currentDeductions,
        comparison_employee_deductions: previousDeductions,
        deduction_variance: deductionVariance,
        deduction_variance_percentage: percentageDelta(
          currentDeductions,
          previousDeductions,
        ),
        current_employer_contributions: currentEmployer,
        comparison_employer_contributions: previousEmployer,
        employer_contribution_variance: employerVariance,
        employer_contribution_variance_percentage: percentageDelta(
          currentEmployer,
          previousEmployer,
        ),
        current_net_pay: currentNet,
        comparison_net_pay: previousNet,
        net_variance: netVariance,
        net_variance_percentage: percentageDelta(currentNet, previousNet),
        component_variances: componentVariances,
        explanation_status: 'PENDING_REVIEW',
        explanation: null,
      };
    });
    const varianceTotal = rows.reduce(
      (total, row) => PayrollMoney.add(total, row.net_variance),
      '0.00',
    );
    const unexplainedCount = rows.filter(
      (row) =>
        PayrollMoney.toCents(row.gross_variance) !== 0n ||
        PayrollMoney.toCents(row.deduction_variance) !== 0n ||
        PayrollMoney.toCents(row.employer_contribution_variance) !== 0n ||
        PayrollMoney.toCents(row.net_variance) !== 0n,
    ).length;
    const variance = await this.varianceRepository.save(
      this.varianceRepository.create({
        companyId,
        payrollRunId,
        comparisonRunId,
        snapshot: {
          current_period: currentPeriod.periodCode,
          comparison_period: comparisonPeriod.periodCode,
          payroll_group_id: currentRun.payrollGroupId,
          rows,
        },
        varianceTotal,
        unexplainedCount,
      }),
    );
    return {
      ...variance,
      rows,
      summary: {
        variance_total: varianceTotal,
        unexplained_count: unexplainedCount,
        employee_count: rows.length,
      },
    };
  }

  async reviewVariance(
    actor: AuthenticatedUser,
    payrollRunId: number,
    varianceId: number,
    dto: ReviewPayrollVarianceDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const variance = await this.varianceRepository.findOne({
      where: { id: varianceId, companyId, payrollRunId },
    });
    if (!variance) throw new NotFoundException('Payroll variance not found.');
    const snapshot = variance.snapshot as {
      rows?: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    if (!Array.isArray(snapshot.rows)) {
      throw new ConflictException(
        'Payroll variance snapshot has no reviewable rows.',
      );
    }
    const row = snapshot.rows.find(
      (candidate) => Number(candidate.employee_id) === dto.employee_id,
    );
    if (!row) {
      throw new NotFoundException('Employee variance row not found.');
    }
    const explanation = dto.explanation.trim();
    if (!explanation) {
      throw new BadRequestException('Enter an explanation for this variance.');
    }
    const beforeValues = {
      explanation_status: row.explanation_status,
      explanation: row.explanation,
    };
    Object.assign(row, {
      explanation_status: 'REVIEWED',
      explanation,
      reviewed_by_company_user_id: actor.companyMembershipId ?? null,
      reviewed_at: new Date().toISOString(),
    });
    variance.snapshot = snapshot;
    const varianceCents = (value: unknown) =>
      typeof value === 'string' ? PayrollMoney.toCents(value) : 0n;
    variance.unexplainedCount = snapshot.rows.filter(
      (candidate) =>
        candidate.explanation_status !== 'REVIEWED' &&
        (varianceCents(candidate.gross_variance) !== 0n ||
          varianceCents(candidate.deduction_variance) !== 0n ||
          varianceCents(candidate.employer_contribution_variance) !== 0n ||
          varianceCents(candidate.net_variance) !== 0n),
    ).length;
    const saved = await this.varianceRepository.save(variance);
    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.variance.reviewed',
      entityType: 'payroll_variance_result',
      entityId: saved.id,
      summary: { payroll_run_id: payrollRunId, employee_id: dto.employee_id },
      beforeValues,
      afterValues: {
        explanation_status: row.explanation_status,
        explanation: row.explanation,
        reviewed_by_company_user_id: row.reviewed_by_company_user_id,
        reviewed_at: row.reviewed_at,
      },
    });
    return {
      ...saved,
      rows: snapshot.rows,
      summary: {
        variance_total: saved.varianceTotal,
        unexplained_count: saved.unexplainedCount,
        employee_count: snapshot.rows.length,
      },
    };
  }

  catalog() {
    return [
      ['payroll-register', 'register'],
      ['payroll-summary', 'summary'],
      ['employee-payroll-history', 'employee-history'],
      ['department-payroll', 'dimension-cost'],
      ['branch-payroll', 'dimension-cost'],
      ['cost-centre-payroll', 'dimension-cost'],
      ['gross-to-net', 'register'],
      ['allowances', 'component-ledger'],
      ['deductions', 'component-ledger'],
      ['deduction-shortfalls', 'exception-drilldown'],
      ['overtime', 'time-earnings'],
      ['loan', 'liability-drilldown'],
      ['advance', 'liability-drilldown'],
      ['payroll-run-reconciliation', 'approval-reconciliation'],
      ['statutory-liabilities', 'statutory'],
      ['closure-archive', 'archive'],
      ['payroll-variance', 'period-variance'],
      ['employer-contributions', 'statutory'],
      ['tax', 'statutory'],
      ['pension', 'statutory'],
      ['wcf', 'statutory'],
      ['sdl', 'statutory'],
      ['health-insurance', 'statutory'],
      ['bank-payment', 'banking'],
      ['payroll-journal', 'accounting'],
      ['payroll-cost', 'cost-summary'],
      ['headcount-vs-payroll', 'headcount-cost'],
      ['ytd-earnings', 'ytd'],
      ['ytd-tax', 'ytd'],
      ['ytd-contributions', 'ytd'],
    ].map(([code, layout]) => ({
      code,
      layout,
      name: code.replace(/-/g, ' '),
      export_formats: ['csv', 'json', 'xlsx', 'pdf'],
    }));
  }

  integrationCatalog() {
    const providers = [
      {
        code: 'crm-sales',
        label: 'CRM sales import',
        source_types: ['SALES', 'COMMISSION'],
        modes: ['csv', 'tsv', 'api/webhook'],
        env: ['PAYROLL_SOURCE_IMPORT_COLUMN_MAP'],
        configured: Boolean(
          this.configService.get<string>('PAYROLL_SOURCE_IMPORT_COLUMN_MAP'),
        ),
      },
      {
        code: 'pos-orders',
        label: 'POS/order import',
        source_types: ['SALES', 'COMMISSION'],
        modes: ['csv', 'tsv', 'api/webhook'],
        env: ['PAYROLL_SOURCE_IMPORT_COLUMN_MAP'],
        configured: Boolean(
          this.configService.get<string>('PAYROLL_SOURCE_IMPORT_COLUMN_MAP'),
        ),
      },
      {
        code: 'bank-confirmation',
        label: 'Bank confirmation import',
        source_types: ['PAYMENT_CONFIRMATION'],
        modes: ['csv', 'tsv'],
        env: ['PAYROLL_BANK_IMPORT_COLUMN_MAP'],
        configured: Boolean(
          this.configService.get<string>('PAYROLL_BANK_IMPORT_COLUMN_MAP'),
        ),
      },
      {
        code: 'erp-accounting',
        label: 'ERP/accounting journal posting',
        source_types: ['JOURNAL'],
        modes: ['webhook'],
        env: [
          'PAYROLL_ERP_POST_URL',
          'PAYROLL_ERP_AUTH_TYPE',
          'PAYROLL_ERP_AUTH_TOKEN',
          'PAYROLL_ERP_API_KEY',
          'PAYROLL_ERP_BASIC_USERNAME',
          'PAYROLL_ERP_BASIC_PASSWORD',
        ],
        configured: Boolean(
          this.configService.get<string>('PAYROLL_ERP_POST_URL'),
        ),
      },
    ];
    return {
      module: 'payroll',
      strategy:
        'External applications are optional. Configure the relevant env values or keep manual/import-only workflows.',
      providers,
    };
  }

  notificationCatalog() {
    return [
      {
        code: 'payroll.run.created',
        channel: 'in-app/sms/email',
        required: true,
      },
      {
        code: 'payroll.run.validation_failed',
        channel: 'in-app/email',
        required: true,
      },
      {
        code: 'payroll.run.approved',
        channel: 'in-app/sms',
        required: true,
      },
      {
        code: 'payroll.run.locked',
        channel: 'in-app/email',
        required: true,
      },
      {
        code: 'payroll.payslip.published',
        channel: 'in-app/sms/email',
        required: true,
      },
      {
        code: 'payroll.payment.reconciled',
        channel: 'in-app/email',
        required: true,
      },
      {
        code: 'payroll.source.imported',
        channel: 'in-app',
        required: true,
      },
      {
        code: 'payroll.journal.posted',
        channel: 'in-app/email',
        required: true,
      },
    ];
  }

  deploymentReadiness() {
    const sourceMap = this.configService.get<string>(
      'PAYROLL_SOURCE_IMPORT_COLUMN_MAP',
    );
    const bankMap = this.configService.get<string>(
      'PAYROLL_BANK_IMPORT_COLUMN_MAP',
    );
    const bankEncryptionKey = this.configService.get<string>(
      'PAYROLL_BANK_ENCRYPTION_PUBLIC_KEY',
    );
    const erpUrl = this.configService.get<string>('PAYROLL_ERP_POST_URL');
    const passwordProtectedPayslips = this.configService.get<boolean>(
      'PAYROLL_PAYSLIP_PASSWORD_PROTECTED',
      false,
    );
    const payslipPasswordConfigured = Boolean(
      this.configService.get<string>('PAYROLL_PAYSLIP_PDF_PASSWORD')?.trim(),
    );
    const payslipRetentionYears = this.configService.get<number>(
      'PAYROLL_PAYSLIP_RETENTION_YEARS',
      5,
    );
    const requiredApprovals = ['HR', 'FINANCE', 'MANAGEMENT'];
    const checks = [
      {
        code: 'SOURCE_IMPORT_MAPPING',
        status: sourceMap ? 'CONFIGURED' : 'DEFAULT',
        detail:
          sourceMap ??
          'Using default aliases for employee, source type, reference, component, amount, quantity, and rate.',
      },
      {
        code: 'BANK_IMPORT_MAPPING',
        status: bankMap ? 'CONFIGURED' : 'DEFAULT',
        detail:
          bankMap ??
          'Using default aliases: employee_id/employee_no/account_number_masked/reference/amount/status.',
      },
      {
        code: 'BANK_ENCRYPTION_KEY',
        status: bankEncryptionKey ? 'CONFIGURED' : 'PENDING_ENV',
        detail: bankEncryptionKey
          ? 'RSA public key configured for encrypted bank payment batches.'
          : 'Set PAYROLL_BANK_ENCRYPTION_PUBLIC_KEY after confirming the bank key exchange and file specification.',
      },
      {
        code: 'BANK_FILE_FORMAT',
        status:
          this.configService.get<string>('PAYROLL_BANK_FORMAT_CODE') &&
          this.configService.get<string>('PAYROLL_BANK_FORMAT_CODE') !==
            'GENERIC_CSV_AES256_RSA_OAEP'
            ? 'CONFIGURED'
            : 'COMPANY_DATA_REQUIRED',
        detail:
          'Set PAYROLL_BANK_FORMAT_CODE to a bank-approved file specification after bank validation.',
      },
      {
        code: 'ERP_POSTING',
        status: erpUrl ? 'CONFIGURED' : 'OPTIONAL_UNCONFIGURED',
        detail: erpUrl
          ? 'Posting endpoint configured.'
          : 'ERP is optional. Payroll journals can be posted to the internal system ledger without an ERP endpoint.',
      },
      {
        code: 'ERP_AUTH',
        status: (
          this.configService.get<string>('PAYROLL_ERP_AUTH_TYPE') ?? 'none'
        ).toUpperCase(),
        detail: 'none, bearer, api-key, or basic',
      },
      {
        code: 'PAYSLIP_PASSWORD_PROTECTION',
        status: passwordProtectedPayslips
          ? payslipPasswordConfigured
            ? 'CONFIGURED'
            : 'PENDING_ENV'
          : 'DISABLED',
        detail: passwordProtectedPayslips
          ? payslipPasswordConfigured
            ? 'PDF encryption enabled; share the configured password with employees through a separate secure channel.'
            : 'Set PAYROLL_PAYSLIP_PDF_PASSWORD (8+ characters) or ensure employee numbers have at least 8 characters.'
          : 'Payslip PDFs use authenticated access controls; password encryption is disabled.',
      },
      {
        code: 'PAYSLIP_RETENTION_POLICY',
        status: payslipRetentionYears >= 5 ? 'CONFIGURED' : 'REVIEW',
        detail: `${payslipRetentionYears} year(s) after the recorded termination date; a longer period may be required by company policy or other laws.`,
      },
      {
        code: 'PAYROLL_APPROVAL_POLICY',
        status: requiredApprovals.length > 0 ? 'CONFIGURED' : 'REVIEW',
        detail: `${requiredApprovals.join(' → ')} approvals required; distinct approvers and maker-checker are enforced.`,
      },
      {
        code: 'LEAVE_OVERTIME_POLICY',
        status: 'CONFIGURABLE',
        detail:
          'Use payroll leave rules and overtime policies for company-specific paid, unpaid, partial-pay, weekend, and holiday behavior.',
      },
      {
        code: 'TAX_PENSION_WCF_MAPPINGS',
        status: 'COMPANY_DATA_REQUIRED',
        detail:
          'Enter statutory rules, component mappings, and accounting dimensions for the live company.',
      },
      {
        code: 'STATUTORY_OWNER_SIGN_OFF',
        status: 'PENDING_SIGN_OFF',
        detail:
          'Record authorized Finance approval for rates, bands, effective dates, and source evidence before production.',
      },
      {
        code: 'RETENTION_OWNER_SIGN_OFF',
        status: 'PENDING_SIGN_OFF',
        detail:
          'Record authorized Finance/legal approval for the configured payslip retention period.',
      },
      {
        code: 'CROSS_ROLE_UAT',
        status: 'PENDING_UAT',
        detail:
          'Complete HR, Finance, and Management UAT against independently reviewed expected payroll results.',
      },
      {
        code: 'NOTIFICATION_CATALOG',
        status: 'CONFIGURED',
        detail: `${this.notificationCatalog().length} payroll notification events registered.`,
      },
      {
        code: 'PLAYWRIGHT_E2E_USERS',
        status:
          this.configService.get<string>('HRMS_E2E_ADMIN_EMAIL') &&
          this.configService.get<string>('HRMS_E2E_ADMIN_PASSWORD')
            ? 'CONFIGURED'
            : 'PENDING_ENV',
        detail:
          'Set HRMS_E2E_* users and run Playwright against live frontend/backend.',
      },
    ];
    return {
      module: 'payroll',
      ready:
        checks.every((check) =>
          [
            'CONFIGURED',
            'DEFAULT',
            'COMPANY_DATA_REQUIRED',
            'OPTIONAL_UNCONFIGURED',
            'DISABLED',
            'PENDING_ENV',
            'NONE',
            'BEARER',
            'API-KEY',
            'BASIC',
            'CONFIGURABLE',
          ].includes(String(check.status)),
        ) &&
        checks.every(
          (check) =>
            !['PENDING_SIGN_OFF', 'PENDING_UAT'].includes(String(check.status)),
        ),
      checks,
      integrations: this.integrationCatalog().providers,
    };
  }

  async report(
    actor: AuthenticatedUser,
    code: string,
    query: PayrollReportQueryDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const runIds = await this.resolveReportRunIds(companyId, query);
    const results = runIds.length
      ? await this.resultRepository.find({
          where: { companyId, payrollRunId: In(runIds) },
          order: { employeeId: 'ASC' },
        })
      : [];
    const lines = runIds.length
      ? await this.lineRepository.find({
          where: { companyId, payrollRunId: In(runIds) },
          order: { employeeId: 'ASC', calculationOrder: 'ASC' },
        })
      : [];
    const normalizedCode = code.trim().toLowerCase();
    if (
      normalizedCode === 'statutory-liabilities' ||
      normalizedCode === 'closure-archive'
    ) {
      const rows =
        normalizedCode === 'statutory-liabilities'
          ? await statutoryLiabilities(
              this.runRepository.manager,
              companyId,
              runIds,
            )
          : (
              await this.runRepository.manager.query<
                { run_no: string; snapshot: Record<string, unknown> }[]
              >(
                `SELECT r.run_no,a.snapshot FROM payroll_closure_archives a
           JOIN payroll_runs r ON r.id=a.payroll_run_id AND r.company_id=a.company_id
           WHERE a.company_id=$1 AND a.payroll_run_id=ANY($2::int[]) ORDER BY r.id DESC`,
                [companyId, runIds],
              )
            ).map((item) => ({ run_no: item.run_no, ...item.snapshot }));
      return this.paginateReportResponse(
        { code: normalizedCode, rows, row_count: rows.length, run_ids: runIds },
        query,
      );
    }
    if (normalizedCode === 'payroll-run-reconciliation') {
      return this.paginateReportResponse(
        await this.buildRunReconciliationDetail(companyId, runIds),
        query,
      );
    }
    if (normalizedCode === 'deduction-shortfalls') {
      const rows = await this.buildShortfallRows(companyId, results);
      return this.paginateReportResponse(
        {
          code: normalizedCode,
          layout: this.reportLayout(normalizedCode),
          run_ids: runIds,
          row_count: rows.length,
          summary: this.summarizeReportRows(normalizedCode, rows),
          rows,
        },
        query,
      );
    }
    let rows: Array<Record<string, unknown>> = normalizedCode.startsWith('ytd-')
      ? await this.buildYtdRows(companyId, normalizedCode, query)
      : ['sdl', 'health-insurance'].includes(normalizedCode)
        ? await this.buildStatutorySchemeRows(
            companyId,
            normalizedCode === 'sdl'
              ? StatutorySchemeTypeEnum.EMPLOYER_LEVY
              : StatutorySchemeTypeEnum.HEALTH_INSURANCE,
            results,
            lines,
          )
        : this.buildReportRows(normalizedCode, results, lines);
    if (
      ['department-payroll', 'branch-payroll', 'cost-centre-payroll'].includes(
        normalizedCode,
      )
    ) {
      const ids = [
        ...new Set(
          rows
            .map((row) => Number(row.dimension_value))
            .filter((id) => Number.isInteger(id) && id > 0),
        ),
      ];
      const records: Array<{ id: number; name: string }> = ids.length
        ? normalizedCode === 'department-payroll'
          ? (
              await this.departmentRepository.find({
                where: { company_id: companyId, id: In(ids) },
              })
            ).map(({ id, name }) => ({ id, name }))
          : normalizedCode === 'branch-payroll'
            ? (
                await this.branchRepository.find({
                  where: { company_id: companyId, id: In(ids) },
                })
              ).map(({ id, name }) => ({ id, name }))
            : (
                await this.costCenterRepository.find({
                  where: { company_id: companyId, id: In(ids) },
                })
              ).map(({ id, name }) => ({ id, name }))
        : [];
      const names = new Map(records.map((record) => [record.id, record.name]));
      rows = rows.map((row) => ({
        ...row,
        dimension_name:
          (typeof row.dimension_name === 'string' && row.dimension_name) ||
          names.get(Number(row.dimension_value)) ||
          (row.dimension_value === 'unassigned' ? 'Unassigned' : 'Unknown'),
      }));
    }
    return this.paginateReportResponse(
      {
        code: normalizedCode,
        layout: this.reportLayout(normalizedCode),
        run_ids: runIds,
        row_count: rows.length,
        summary: this.summarizeReportRows(normalizedCode, rows),
        rows,
      },
      query,
    );
  }

  private paginateReportResponse(
    response: Record<string, unknown>,
    query: PayrollReportQueryDto,
  ) {
    const rows = Array.isArray(response.rows)
      ? (response.rows as Array<Record<string, unknown>>)
      : [];
    const search = query.search?.trim().toLocaleLowerCase();
    const searchableFields = [
      'employee_id',
      'employee_no',
      'employee_name',
      'component_code',
      'component_name',
      'dimension_value',
      'dimension_name',
      'department_id',
      'department_name',
      'branch_id',
      'branch_name',
      'cost_center_id',
      'cost_center_name',
      'population_change',
      'explanation_status',
      'status',
    ];
    const filteredRows = search
      ? rows.filter((row) =>
          searchableFields.some((field) => {
            const value = row[field];
            return (
              (typeof value === 'string' || typeof value === 'number') &&
              String(value).toLocaleLowerCase().includes(search)
            );
          }),
        )
      : rows;
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
    const page = Math.max(query.page ?? 1, 1);
    const paginationRequested =
      query.page !== undefined ||
      query.limit !== undefined ||
      query.search !== undefined;
    const paginatedRows =
      !paginationRequested || query.export_all
        ? filteredRows
        : filteredRows.slice((page - 1) * limit, page * limit);
    return {
      ...response,
      row_count: filteredRows.length,
      ...(search && response.code !== 'payroll-run-reconciliation'
        ? {
            summary: this.summarizeReportRows(
              typeof response.code === 'string' ? response.code : '',
              filteredRows,
            ),
          }
        : {}),
      rows: paginatedRows,
      ...(paginationRequested
        ? {
            pagination: {
              page,
              limit,
              total_rows: filteredRows.length,
              total_pages: Math.ceil(filteredRows.length / limit),
              has_previous: page > 1,
              has_next: page * limit < filteredRows.length,
              filtered: Boolean(search),
            },
          }
        : {}),
    };
  }

  private reportLayout(code: string) {
    const match = this.catalog().find((item) => item.code === code);
    return match?.layout ?? 'table';
  }

  private summarizeReportRows(code: string, rows: Record<string, unknown>[]) {
    const amountKeys =
      code === 'tax' || code === 'ytd-tax'
        ? ['amount']
        : code === 'pension' ||
            code === 'wcf' ||
            code === 'sdl' ||
            code === 'health-insurance' ||
            code === 'ytd-contributions'
          ? ['amount', 'employer_amount', 'employer_contributions']
          : ['gross_pay', 'deductions', 'net_pay', 'employer_cost', 'amount'];
    const summary: Record<string, unknown> = {
      rows: rows.length,
      unique_employees: new Set(
        rows
          .map((row) => row.employee_id)
          .filter(
            (value) =>
              typeof value === 'number' ||
              (typeof value === 'string' && value.trim()),
          )
          .map((value) => String(value)),
      ).size,
    };
    for (const key of amountKeys) {
      let total = '0.00';
      let found = false;
      for (const row of rows) {
        const value = row[key];
        if (typeof value === 'string' || typeof value === 'number') {
          total = PayrollMoney.add(total, String(value));
          found = true;
        }
      }
      if (found) summary[`total_${key}`] = total;
    }
    return summary;
  }

  /**
   * Statutory schedule for one scheme type (SDL = employer levy, NHIF =
   * health insurance), identified through the effective-dated rule version
   * recorded on each line rather than by component-name guessing. Each row
   * carries the basis and rate actually applied for the period.
   */
  private async buildStatutorySchemeRows(
    companyId: number,
    schemeType: StatutorySchemeTypeEnum,
    results: EmployeePayrollResult[],
    lines: EmployeePayrollLineItem[],
  ) {
    const statutoryLines = lines.filter(
      (line) => line.sourceType === 'STATUTORY',
    );
    const ruleIds = [
      ...new Set(
        statutoryLines
          .map((line) => Number(line.sourceReference))
          .filter((id) => Number.isFinite(id) && id > 0),
      ),
    ];
    if (ruleIds.length === 0) return [];
    const rules = await this.lineRepository.manager
      .getRepository(StatutoryRuleVersion)
      .find({ where: { companyId, id: In(ruleIds) } });
    const schemes = await this.lineRepository.manager
      .getRepository(StatutoryScheme)
      .find({
        where: {
          companyId,
          id: In([...new Set(rules.map((rule) => rule.schemeId))]),
        },
      });
    const schemeById = new Map(schemes.map((scheme) => [scheme.id, scheme]));
    const ruleById = new Map(rules.map((rule) => [rule.id, rule]));
    const resultByEmployee = new Map(
      results.map((result) => [result.employeeId, result]),
    );
    return statutoryLines
      .filter((line) => {
        const rule = ruleById.get(Number(line.sourceReference));
        return rule && schemeById.get(rule.schemeId)?.schemeType === schemeType;
      })
      .map((line) => {
        const rule = ruleById.get(Number(line.sourceReference))!;
        const scheme = schemeById.get(rule.schemeId)!;
        const snapshot = line.calculationSnapshot ?? {};
        const result = resultByEmployee.get(line.employeeId);
        return {
          employee_id: line.employeeId,
          employee_no: result?.employeeSnapshot?.['employee_no'] ?? null,
          employee_name: result?.employeeSnapshot?.['full_name'] ?? null,
          scheme_code: scheme.code,
          scheme_name: scheme.name,
          rule_version_id: rule.id,
          rule_version_number: rule.versionNumber,
          rule_effective_from: rule.effectiveFrom,
          basis: snapshot.basis ?? null,
          rate: snapshot.rate ?? null,
          component_code: line.componentCode,
          amount: line.amount,
          employer_amount: line.employerAmount,
        };
      });
  }

  private buildReportRows(
    code: string,
    results: EmployeePayrollResult[],
    lines: EmployeePayrollLineItem[],
  ) {
    if (code === 'payroll-register' || code === 'gross-to-net') {
      return results.map((result) => ({
        employee_id: result.employeeId,
        employee_no: result.employeeSnapshot?.['employee_no'] ?? null,
        employee_name: result.employeeSnapshot?.['full_name'] ?? null,
        gross_pay: result.grossPay,
        taxable_pay: result.taxablePay,
        deductions: result.employeeDeductions,
        employer_contributions: result.employerContributions,
        net_pay: result.netPay,
        employer_cost: result.employerCost,
        status: result.status,
      }));
    }
    if (code === 'payroll-summary' || code === 'payroll-cost') {
      return [
        results.reduce(
          (summary, result) => ({
            employees: summary.employees + 1,
            gross_pay: PayrollMoney.add(summary.gross_pay, result.grossPay),
            deductions: PayrollMoney.add(
              summary.deductions,
              result.employeeDeductions,
            ),
            employer_contributions: PayrollMoney.add(
              summary.employer_contributions,
              result.employerContributions,
            ),
            net_pay: PayrollMoney.add(summary.net_pay, result.netPay),
            employer_cost: PayrollMoney.add(
              summary.employer_cost,
              result.employerCost,
            ),
          }),
          {
            employees: 0,
            gross_pay: '0.00',
            deductions: '0.00',
            employer_contributions: '0.00',
            net_pay: '0.00',
            employer_cost: '0.00',
          },
        ),
      ];
    }
    if (
      [
        'department-payroll',
        'branch-payroll',
        'cost-centre-payroll',
        'headcount-vs-payroll',
      ].includes(code)
    ) {
      const dimension =
        code === 'department-payroll'
          ? 'department_id'
          : code === 'branch-payroll'
            ? 'branch_id'
            : 'cost_center_id';
      const grouped = new Map<string, Record<string, unknown>>();
      for (const result of results) {
        const snapshot = result.employeeSnapshot ?? {};
        const rawKey = snapshot[dimension];
        const dimensionNameKey = dimension.replace('_id', '_name');
        const dimensionName = snapshot[dimensionNameKey];
        const key =
          typeof rawKey === 'string' || typeof rawKey === 'number'
            ? String(rawKey)
            : 'unassigned';
        const current = grouped.get(key) ?? {
          dimension,
          dimension_value: key,
          dimension_name:
            typeof dimensionName === 'string' ? dimensionName : null,
          employees: 0,
          gross_pay: '0.00',
          deductions: '0.00',
          employer_contributions: '0.00',
          net_pay: '0.00',
          employer_cost: '0.00',
        };
        current.employees = Number(current.employees) + 1;
        if (
          typeof current.dimension_name !== 'string' &&
          typeof dimensionName === 'string'
        ) {
          current.dimension_name = dimensionName;
        }
        current.gross_pay = PayrollMoney.add(
          current.gross_pay as string,
          result.grossPay,
        );
        current.deductions = PayrollMoney.add(
          current.deductions as string,
          result.employeeDeductions,
        );
        current.employer_contributions = PayrollMoney.add(
          current.employer_contributions as string,
          result.employerContributions,
        );
        current.net_pay = PayrollMoney.add(
          current.net_pay as string,
          result.netPay,
        );
        current.employer_cost = PayrollMoney.add(
          current.employer_cost as string,
          result.employerCost,
        );
        grouped.set(key, current);
      }
      return [...grouped.values()];
    }
    if (code === 'bank-payment') {
      return results.map((result) => {
        const bank = result.bankAccountSnapshot ?? {};
        return {
          employee_id: result.employeeId,
          employee_no: result.employeeSnapshot?.['employee_no'] ?? null,
          employee_name: result.employeeSnapshot?.['full_name'] ?? null,
          bank_name: bank.bank_name ?? null,
          bank_code: bank.bank_code ?? null,
          branch_code: bank.bank_branch_code ?? null,
          account_name: bank.account_name ?? null,
          account_number: bank.account_number_masked ?? null,
          net_pay: result.netPay,
          status: result.status,
        };
      });
    }
    const matchers: Record<string, (line: EmployeePayrollLineItem) => boolean> =
      {
        allowances: (line) => String(line.componentType) === 'EARNING',
        deductions: (line) => String(line.componentType) === 'DEDUCTION',
        overtime: (line) => line.sourceType === 'ATTENDANCE_OVERTIME',
        loan: (line) => line.componentCode === 'STAFF_LOAN',
        advance: (line) => line.componentCode === 'SALARY_ADVANCE',
        'employer-contributions': (line) =>
          ['EMPLOYER_CONTRIBUTION', 'EMPLOYER_LEVY'].includes(
            String(line.componentType),
          ),
        tax: (line) => line.componentCode.includes('PAYE'),
        pension: (line) =>
          line.componentCode.includes('PENSION') ||
          line.componentCode.includes('NSSF') ||
          line.componentCode.includes('PSSSF'),
        wcf: (line) => line.componentCode.includes('WCF'),
        'bank-payment': () => false,
        'payroll-journal': () => true,
        'headcount-vs-payroll': () => false,
      };
    const matcher = matchers[code] ?? (() => true);
    const resultByEmployee = new Map(
      results.map((result) => [result.employeeId, result]),
    );
    return lines.filter(matcher).map((line) => ({
      employee_id: line.employeeId,
      employee_no:
        resultByEmployee.get(line.employeeId)?.employeeSnapshot?.[
          'employee_no'
        ] ?? null,
      employee_name:
        resultByEmployee.get(line.employeeId)?.employeeSnapshot?.[
          'full_name'
        ] ?? null,
      component_code: line.componentCode,
      component_name: line.componentName,
      component_type: line.componentType,
      amount: line.amount,
      employer_amount: line.employerAmount,
      source_type: line.sourceType,
      source_reference: line.sourceReference,
    }));
  }

  private async buildShortfallRows(
    companyId: number,
    results: EmployeePayrollResult[],
  ) {
    if (results.length === 0) return [];
    const resultMap = new Map(results.map((result) => [result.id, result]));
    const rows = await this.shortfallRepository.find({
      where: {
        companyId,
        employeePayrollResultId: In(results.map((result) => result.id)),
      },
      order: { employeePayrollResultId: 'ASC', id: 'ASC' },
    });
    return rows.map((row) => ({
      employee_id:
        resultMap.get(row.employeePayrollResultId)?.employeeId ?? null,
      employee_no:
        resultMap.get(row.employeePayrollResultId)?.employeeSnapshot?.[
          'employee_no'
        ] ?? null,
      employee_name:
        resultMap.get(row.employeePayrollResultId)?.employeeSnapshot?.[
          'full_name'
        ] ?? null,
      payroll_run_id:
        resultMap.get(row.employeePayrollResultId)?.payrollRunId ?? null,
      payroll_result_id: row.employeePayrollResultId,
      component_code: row.componentCode,
      requested_amount: row.requestedAmount,
      applied_amount: row.appliedAmount,
      deferred_amount: row.deferredAmount,
      status: row.status,
    }));
  }

  private async buildRunReconciliationDetail(
    companyId: number,
    runIds: number[],
  ) {
    const runId = runIds[0];
    if (!runId) {
      return {
        code: 'payroll-run-reconciliation',
        layout: this.reportLayout('payroll-run-reconciliation'),
        run_ids: [],
        row_count: 0,
        summary: {
          issue_count: 0,
          unresolved_issue_count: 0,
          shortfall_count: 0,
          deduction_preview_count: 0,
        },
        rows: [],
      };
    }
    const run = await this.runRepository.findOne({
      where: { id: runId, companyId },
    });
    if (!run) throw new NotFoundException('Payroll run not found.');

    const [results, lines, approvals, bankBatch, journalBatch, payments] =
      await Promise.all([
        this.resultRepository.find({
          where: { companyId, payrollRunId: run.id },
          order: { employeeId: 'ASC' },
        }),
        this.lineRepository.find({
          where: { companyId, payrollRunId: run.id },
          order: { employeeId: 'ASC', calculationOrder: 'ASC' },
        }),
        this.approvalRepository.find({
          where: { companyId, payrollRunId: run.id },
          order: { id: 'ASC' },
        }),
        this.bankBatchRepository.findOne({
          where: { companyId, payrollRunId: run.id },
        }),
        this.journalRepository.findOne({
          where: { companyId, payrollRunId: run.id },
        }),
        this.paymentReconciliationRepository.find({
          where: { companyId, payrollRunId: run.id },
          order: { id: 'DESC' },
        }),
      ]);

    const resultMap = new Map(results.map((result) => [result.id, result]));
    const shortfalls = results.length
      ? await this.shortfallRepository.find({
          where: {
            companyId,
            employeePayrollResultId: In(results.map((result) => result.id)),
          },
          order: { employeePayrollResultId: 'ASC', id: 'ASC' },
        })
      : [];
    const instructions = await this.financeInstructionRepository.find({
      where: { companyId, payrollRunId: run.id },
      order: { employeeId: 'ASC', id: 'ASC' },
    });
    const ledgerEntries = instructions.length
      ? await this.financeLedgerRepository.find({
          where: {
            companyId,
            idempotencyKey: In(
              instructions.map(
                (instruction) => `payroll:${run.id}:${instruction.id}`,
              ),
            ),
          },
          order: { id: 'ASC' },
        })
      : [];

    const financeLines = lines.filter(
      (line) => line.sourceType === 'EMPLOYEE_FINANCE',
    );
    const financeLineByInstructionId = new Map(
      financeLines.map((line) => [Number(line.sourceReference), line]),
    );
    const ledgerByInstructionId = new Map(
      ledgerEntries.map((entry) => {
        const parts = String(entry.idempotencyKey).split(':');
        return [Number(parts[parts.length - 1]), entry] as const;
      }),
    );

    const issues: Record<string, unknown>[] = [];
    const resultsNet = results.reduce(
      (sum, result) => PayrollMoney.add(sum, result.netPay),
      '0.00',
    );
    if (
      PayrollMoney.toCents(resultsNet) !== PayrollMoney.toCents(run.netPayTotal)
    ) {
      issues.push({
        code: 'RUN_TOTAL_DIFFERS_FROM_EMPLOYEE_RESULTS',
        severity: 'BLOCKER',
        expected_amount: run.netPayTotal,
        actual_amount: resultsNet,
      });
    }
    if (
      bankBatch &&
      PayrollMoney.toCents(bankBatch.totalAmount) !==
        PayrollMoney.toCents(run.netPayTotal)
    ) {
      issues.push({
        code: 'BANK_BATCH_TOTAL_DIFFERS_FROM_LOCKED_PAYROLL',
        severity: 'BLOCKER',
        bank_batch_id: bankBatch.id,
        expected_amount: run.netPayTotal,
        actual_amount: bankBatch.totalAmount,
      });
    }
    if (bankBatch && bankBatch.recordCount !== results.length) {
      issues.push({
        code: 'BANK_BATCH_RECORD_COUNT_DIFFERS_FROM_RESULTS',
        severity: 'WARNING',
        bank_batch_id: bankBatch.id,
        expected_count: results.length,
        actual_count: bankBatch.recordCount,
      });
    }
    if (
      journalBatch &&
      PayrollMoney.toCents(journalBatch.debitTotal) !==
        PayrollMoney.toCents(journalBatch.creditTotal)
    ) {
      issues.push({
        code: 'PAYROLL_JOURNAL_UNBALANCED',
        severity: 'BLOCKER',
        journal_batch_id: journalBatch.id,
        debit_total: journalBatch.debitTotal,
        credit_total: journalBatch.creditTotal,
      });
    }
    for (const payment of payments) {
      if (payment.status !== 'MATCHED') {
        issues.push({
          code: 'PAYROLL_PAYMENT_RECONCILIATION_NOT_MATCHED',
          severity: 'WARNING',
          reconciliation_id: payment.id,
          status: payment.status,
          variance_amount: payment.varianceAmount,
        });
      }
    }

    const deductionPreview = instructions.map((instruction) => {
      const line = financeLineByInstructionId.get(instruction.id);
      const ledger = ledgerByInstructionId.get(instruction.id);
      if (
        line &&
        PayrollMoney.toCents(line.amount) !==
          PayrollMoney.toCents(instruction.reservedAmount)
      ) {
        issues.push({
          code: 'EMPLOYEE_FINANCE_LINE_DIFFERS_FROM_RESERVED_AMOUNT',
          severity: 'BLOCKER',
          employee_id: instruction.employeeId,
          instruction_id: instruction.id,
          line_amount: line.amount,
          reserved_amount: instruction.reservedAmount,
        });
      }
      if (
        this.isLockedForReconciliation(run.status) &&
        PayrollMoney.toCents(instruction.reservedAmount) > 0n &&
        !ledger
      ) {
        issues.push({
          code: 'LOCKED_PAYROLL_FINANCE_LEDGER_ENTRY_MISSING',
          severity: 'BLOCKER',
          employee_id: instruction.employeeId,
          instruction_id: instruction.id,
        });
      }
      return {
        instruction_id: instruction.id,
        employee_id: instruction.employeeId,
        account_id: instruction.accountId,
        installment_id: instruction.installmentId,
        component_code: instruction.componentCode,
        requested_amount: instruction.amount,
        reserved_amount: instruction.reservedAmount,
        posted_amount: instruction.postedAmount,
        deferred_amount: PayrollMoney.add(
          instruction.amount,
          PayrollMoney.fromCents(
            -PayrollMoney.toCents(instruction.reservedAmount),
          ),
        ),
        status: instruction.status,
        payroll_line_id: line?.id ?? null,
        ledger_entry_id: ledger?.id ?? null,
      };
    });

    const shortfallRows = shortfalls.map((row) => {
      const result = resultMap.get(row.employeePayrollResultId);
      return {
        id: row.id,
        employee_id: result?.employeeId ?? null,
        payroll_result_id: row.employeePayrollResultId,
        component_code: row.componentCode,
        requested_amount: row.requestedAmount,
        applied_amount: row.appliedAmount,
        deferred_amount: row.deferredAmount,
        status: row.status,
      };
    });

    const latestPayment = payments[0] ?? null;
    const summary = {
      payroll_run_id: run.id,
      status: run.status,
      employee_count: results.length,
      gross_total: run.grossTotal,
      deduction_total: run.deductionTotal,
      net_pay_total: run.netPayTotal,
      employee_result_net_total: resultsNet,
      deduction_preview_count: deductionPreview.length,
      deduction_requested_total: deductionPreview.reduce(
        (sum, row) => PayrollMoney.add(sum, row.requested_amount),
        '0.00',
      ),
      deduction_reserved_total: deductionPreview.reduce(
        (sum, row) => PayrollMoney.add(sum, row.reserved_amount),
        '0.00',
      ),
      shortfall_count: shortfallRows.length,
      shortfall_total: shortfallRows.reduce(
        (sum, row) => PayrollMoney.add(sum, row.deferred_amount),
        '0.00',
      ),
      approval_count: approvals.length,
      bank_batch_id: bankBatch?.id ?? null,
      bank_batch_total: bankBatch?.totalAmount ?? null,
      journal_batch_id: journalBatch?.id ?? null,
      journal_debit_total: journalBatch?.debitTotal ?? null,
      journal_credit_total: journalBatch?.creditTotal ?? null,
      latest_payment_reconciliation_id: latestPayment?.id ?? null,
      latest_payment_reconciliation_status: latestPayment?.status ?? null,
      issue_count: issues.length,
      unresolved_issue_count: issues.filter(
        (issue) => issue.severity !== 'INFO',
      ).length,
    };

    return {
      code: 'payroll-run-reconciliation',
      layout: this.reportLayout('payroll-run-reconciliation'),
      run_ids: [run.id],
      row_count: deductionPreview.length,
      summary,
      rows: deductionPreview,
      approvals,
      shortfalls: shortfallRows,
      bank_batch: bankBatch,
      journal_batch: journalBatch,
      payment_reconciliations: payments,
      issues,
    };
  }

  private isLockedForReconciliation(status: PayrollRunStatusEnum) {
    return [
      PayrollRunStatusEnum.LOCKED,
      PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
      PayrollRunStatusEnum.PAID,
      PayrollRunStatusEnum.CLOSED,
    ].includes(status);
  }

  private async buildYtdRows(
    companyId: number,
    code: string,
    query: PayrollReportQueryDto,
  ) {
    const year = query.year ?? new Date().getUTCFullYear();
    const periods = await this.periodRepository.find({
      where: { companyId, periodYear: year },
      select: ['id'],
    });
    const periodIds = periods.map((period) => period.id);
    if (periodIds.length === 0) return [];
    const finalizedRuns = await this.runRepository.find({
      where: {
        companyId,
        payrollPeriodId: In(periodIds),
        runType: Not(PayrollRunTypeEnum.PARALLEL_TEST),
        status: In([PayrollRunStatusEnum.PAID, PayrollRunStatusEnum.CLOSED]),
      },
      select: { id: true },
    });
    if (!finalizedRuns.length) return [];
    const results = await this.resultRepository.find({
      where: {
        companyId,
        payrollRunId: In(finalizedRuns.map((run) => run.id)),
        status: EmployeePayrollResultStatusEnum.PAID,
        payrollPeriodId: In(periodIds),
        ...(query.employee_id ? { employeeId: query.employee_id } : {}),
      },
      order: { employeeId: 'ASC' },
    });
    const grouped = new Map<number, Record<string, unknown>>();
    for (const result of results) {
      const current = grouped.get(result.employeeId) ?? {
        employee_id: result.employeeId,
        gross_pay: '0.00',
        taxable_pay: '0.00',
        deductions: '0.00',
        employer_contributions: '0.00',
        net_pay: '0.00',
        employer_cost: '0.00',
      };
      current.gross_pay = PayrollMoney.add(
        current.gross_pay as string,
        result.grossPay,
      );
      current.taxable_pay = PayrollMoney.add(
        current.taxable_pay as string,
        result.taxablePay,
      );
      current.deductions = PayrollMoney.add(
        current.deductions as string,
        result.employeeDeductions,
      );
      current.employer_contributions = PayrollMoney.add(
        current.employer_contributions as string,
        result.employerContributions,
      );
      current.net_pay = PayrollMoney.add(
        current.net_pay as string,
        result.netPay,
      );
      current.employer_cost = PayrollMoney.add(
        current.employer_cost as string,
        result.employerCost,
      );
      grouped.set(result.employeeId, current);
    }
    return [...grouped.values()].map((row) => ({
      ...row,
      report_code: code,
      year,
    }));
  }

  private async resolveReportRunIds(
    companyId: number,
    query: PayrollReportQueryDto,
  ) {
    if (query.payroll_run_id) return [query.payroll_run_id];
    const yearPeriods =
      query.year && !query.payroll_period_id
        ? await this.periodRepository.find({
            where: { companyId, periodYear: query.year },
            select: { id: true },
          })
        : undefined;
    if (yearPeriods && !yearPeriods.length) return [];
    const runs = await this.runRepository.find({
      where: {
        companyId,
        runType: Not(PayrollRunTypeEnum.PARALLEL_TEST),
        ...(query.payroll_period_id
          ? { payrollPeriodId: query.payroll_period_id }
          : yearPeriods
            ? { payrollPeriodId: In(yearPeriods.map((p) => p.id)) }
            : {}),
      },
      order: { id: 'DESC' },
      take: query.payroll_period_id || query.year ? undefined : 1,
    });
    return runs.map((run) => run.id);
  }
}

@Injectable()
export class PayrollReconciliationService {
  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeePayrollProfile)
    private readonly profileRepository: Repository<EmployeePayrollProfile>,
    @InjectRepository(EmployeeCompensationVersion)
    private readonly compensationRepository: Repository<EmployeeCompensationVersion>,
    @InjectRepository(EmployeeBankAccount)
    private readonly bankRepository: Repository<EmployeeBankAccount>,
    @InjectRepository(StatutoryScheme)
    private readonly schemeRepository: Repository<StatutoryScheme>,
    @InjectRepository(StatutoryRuleVersion)
    private readonly ruleRepository: Repository<StatutoryRuleVersion>,
    @InjectRepository(PayrollRun)
    private readonly runRepository: Repository<PayrollRun>,
    @InjectRepository(EmployeePayrollResult)
    private readonly resultRepository: Repository<EmployeePayrollResult>,
    @InjectRepository(EmployeePayrollLineItem)
    private readonly lineRepository: Repository<EmployeePayrollLineItem>,
    @InjectRepository(EmployeeFinancePayrollInstruction)
    private readonly financeInstructionRepository: Repository<EmployeeFinancePayrollInstruction>,
    @InjectRepository(EmployeeFinanceLedgerEntry)
    private readonly financeLedgerRepository: Repository<EmployeeFinanceLedgerEntry>,
  ) {}

  @Cron(process.env.PAYROLL_RECONCILIATION_CRON || '0 30 2 * * *')
  async scheduledReconciliation() {
    const rows = await this.runRepository
      .createQueryBuilder('run')
      .select('DISTINCT run.companyId', 'company_id')
      .getRawMany<{ company_id: number }>();
    let checked = 0;
    for (const row of rows) {
      await this.reconcileCompany(Number(row.company_id));
      checked += 1;
    }
    return checked;
  }

  async reconcile(actor: AuthenticatedUser) {
    return this.reconcileCompany(
      this.hrAccessService.ensureActorCompanyId(actor),
      actor,
    );
  }

  private async reconcileCompany(companyId: number, actor?: AuthenticatedUser) {
    const issues: Record<string, unknown>[] = [];
    const activeEmployees = await this.employeeRepository.find({
      where: {
        company_id: companyId,
        employment_status: EmploymentStatusEnum.ACTIVE,
      },
      select: [
        'id',
        'company_id',
        'employee_no',
        'first_name',
        'middle_name',
        'last_name',
      ],
    });
    const employeeIds = activeEmployees.map((employee) => employee.id);

    if (employeeIds.length > 0) {
      const profiles = await this.profileRepository.find({
        where: { companyId, employeeId: In(employeeIds) },
      });
      const profileEmployeeIds = new Set(
        profiles.map((profile) => profile.employeeId),
      );
      for (const employee of activeEmployees) {
        if (!profileEmployeeIds.has(employee.id)) {
          issues.push({
            code: 'EMPLOYEE_PAYROLL_PROFILE_MISSING',
            employee_id: employee.id,
          });
        }
      }

      const compensations = await this.compensationRepository.find({
        where: {
          companyId,
          employeeId: In(employeeIds),
          status: 'ACTIVE' as never,
        },
      });
      const compensationCount = compensations.reduce<Record<number, number>>(
        (acc, item) => {
          acc[item.employeeId] = (acc[item.employeeId] ?? 0) + 1;
          return acc;
        },
        {},
      );
      for (const employee of activeEmployees) {
        if (!compensationCount[employee.id]) {
          issues.push({
            code: 'EMPLOYEE_COMPENSATION_MISSING',
            employee_id: employee.id,
          });
        }
        if ((compensationCount[employee.id] ?? 0) > 1) {
          issues.push({
            code: 'MULTIPLE_ACTIVE_COMPENSATION_VERSIONS',
            employee_id: employee.id,
          });
        }
      }

      const banks = await this.bankRepository.find({
        where: { employee_id: In(employeeIds), is_primary: true },
      });
      const bankEmployeeIds = new Set(
        banks
          .filter((bank) => bank.verification_status === 'VERIFIED')
          .map((bank) => bank.employee_id),
      );
      for (const employee of activeEmployees) {
        if (!bankEmployeeIds.has(employee.id)) {
          issues.push({
            code: 'MISSING_VERIFIED_BANK_ACCOUNT',
            employee_id: employee.id,
          });
        }
      }
    }

    for (const schemeType of [
      StatutorySchemeTypeEnum.PAYE,
      StatutorySchemeTypeEnum.PENSION,
    ]) {
      const schemes = await this.schemeRepository.find({
        where: { companyId, schemeType, status: 'ACTIVE' },
      });
      if (!schemes.length) {
        issues.push({ code: `MISSING_ACTIVE_${schemeType}_SCHEME` });
        continue;
      }
      const activeRules = await this.ruleRepository.find({
        where: {
          companyId,
          schemeId: In(schemes.map((scheme) => scheme.id)),
          status: 'APPROVED',
        },
      });
      if (!activeRules.length) {
        issues.push({ code: `MISSING_ACTIVE_${schemeType}_RULE` });
      }
    }

    const recentRuns = await this.runRepository.find({
      where: {
        companyId,
        runType: Not(PayrollRunTypeEnum.PARALLEL_TEST),
        status: In([
          PayrollRunStatusEnum.CALCULATED,
          PayrollRunStatusEnum.PENDING_HR_APPROVAL,
          PayrollRunStatusEnum.PENDING_FINANCE_APPROVAL,
          PayrollRunStatusEnum.PENDING_MANAGEMENT_APPROVAL,
          PayrollRunStatusEnum.APPROVED,
          PayrollRunStatusEnum.LOCKED,
          PayrollRunStatusEnum.PAYMENT_FILE_GENERATED,
          PayrollRunStatusEnum.PAID,
          PayrollRunStatusEnum.CLOSED,
        ]),
      },
      order: { id: 'DESC' },
      take: 5,
    });
    for (const run of recentRuns) {
      const results = await this.resultRepository.find({
        where: { companyId, payrollRunId: run.id },
      });
      const resultNet = results.reduce(
        (sum, result) => PayrollMoney.add(sum, result.netPay),
        '0.00',
      );
      if (
        PayrollMoney.toCents(resultNet) !==
        PayrollMoney.toCents(run.netPayTotal)
      ) {
        issues.push({
          code: 'RUN_TOTAL_DIFFERS_FROM_EMPLOYEE_RESULTS',
          payroll_run_id: run.id,
        });
      }
      for (const result of results) {
        const lines = await this.lineRepository.find({
          where: { companyId, employeePayrollResultId: result.id },
        });
        const { gross, deductions, netPay: net } = payrollLineTotals(lines);
        if (
          PayrollMoney.toCents(gross) !== PayrollMoney.toCents(result.grossPay)
        ) {
          issues.push({
            code: 'EMPLOYEE_GROSS_DIFFERS_FROM_LINE_ITEMS',
            payroll_result_id: result.id,
          });
        }
        if (
          PayrollMoney.toCents(deductions) !==
          PayrollMoney.toCents(result.employeeDeductions)
        ) {
          issues.push({
            code: 'EMPLOYEE_DEDUCTIONS_DIFFER_FROM_LINE_ITEMS',
            payroll_result_id: result.id,
          });
        }
        if (PayrollMoney.toCents(net) !== PayrollMoney.toCents(result.netPay)) {
          issues.push({
            code: 'EMPLOYEE_NET_DIFFERS_FROM_LINE_ITEMS',
            payroll_result_id: result.id,
          });
        }
        await this.reconcileEmployeeFinanceDeductions({
          companyId,
          run,
          result,
          lines,
          issues,
        });
      }
      await this.reconcileFinanceInstructionsHavePayrollLines({
        companyId,
        run,
        issues,
      });
    }

    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.reconciliation.completed',
      entityType: 'PAYROLL_RECONCILIATION',
      entityId: companyId,
      summary: { issue_count: issues.length },
    });

    return {
      company_id: companyId,
      issue_count: issues.length,
      issues,
    };
  }

  private async reconcileEmployeeFinanceDeductions(args: {
    companyId: number;
    run: PayrollRun;
    result: EmployeePayrollResult;
    lines: EmployeePayrollLineItem[];
    issues: Record<string, unknown>[];
  }) {
    const financeLines = args.lines.filter(
      (line) => line.sourceType === 'EMPLOYEE_FINANCE',
    );
    for (const line of financeLines) {
      const instructionId = Number(line.sourceReference);
      if (!Number.isFinite(instructionId)) {
        args.issues.push({
          code: 'EMPLOYEE_FINANCE_LINE_MISSING_INSTRUCTION',
          payroll_result_id: args.result.id,
          line_item_id: line.id,
        });
        continue;
      }
      const instruction = await this.financeInstructionRepository.findOne({
        where: {
          id: instructionId,
          companyId: args.companyId,
          payrollRunId: args.run.id,
        },
      });
      if (!instruction) {
        args.issues.push({
          code: 'EMPLOYEE_FINANCE_INSTRUCTION_NOT_FOUND',
          payroll_result_id: args.result.id,
          line_item_id: line.id,
          instruction_id: instructionId,
        });
        continue;
      }
      if (
        PayrollMoney.toCents(instruction.reservedAmount) !==
        PayrollMoney.toCents(line.amount)
      ) {
        args.issues.push({
          code: 'EMPLOYEE_FINANCE_LINE_DIFFERS_FROM_RESERVED_AMOUNT',
          payroll_result_id: args.result.id,
          instruction_id: instruction.id,
          line_amount: line.amount,
          reserved_amount: instruction.reservedAmount,
        });
      }
      if (args.run.status === PayrollRunStatusEnum.LOCKED) {
        if (
          instruction.status !==
          EmployeeFinancePayrollInstructionStatusEnum.POSTED
        ) {
          args.issues.push({
            code: 'LOCKED_PAYROLL_FINANCE_INSTRUCTION_NOT_POSTED',
            payroll_run_id: args.run.id,
            instruction_id: instruction.id,
            instruction_status: instruction.status,
          });
        }
        const ledger = await this.financeLedgerRepository.findOne({
          where: {
            companyId: args.companyId,
            accountId: instruction.accountId,
            idempotencyKey: `payroll:${args.run.id}:${instruction.id}`,
          },
        });
        if (!ledger) {
          args.issues.push({
            code: 'LOCKED_PAYROLL_FINANCE_LEDGER_ENTRY_MISSING',
            payroll_run_id: args.run.id,
            instruction_id: instruction.id,
          });
        } else if (
          PayrollMoney.toCents(ledger.totalAmount) !==
          PayrollMoney.toCents(line.amount)
        ) {
          args.issues.push({
            code: 'LOCKED_PAYROLL_FINANCE_LEDGER_AMOUNT_MISMATCH',
            payroll_run_id: args.run.id,
            instruction_id: instruction.id,
            line_amount: line.amount,
            ledger_amount: ledger.totalAmount,
          });
        }
      }
    }
  }

  private async reconcileFinanceInstructionsHavePayrollLines(args: {
    companyId: number;
    run: PayrollRun;
    issues: Record<string, unknown>[];
  }) {
    const instructions = await this.financeInstructionRepository.find({
      where: { companyId: args.companyId, payrollRunId: args.run.id },
      order: { id: 'ASC' },
    });
    if (instructions.length === 0) return;
    const financeLines = await this.lineRepository.find({
      where: {
        companyId: args.companyId,
        payrollRunId: args.run.id,
        sourceType: 'EMPLOYEE_FINANCE',
      },
    });
    const lineByInstructionId = new Map(
      financeLines.map((line) => [Number(line.sourceReference), line]),
    );
    for (const instruction of instructions) {
      if (PayrollMoney.toCents(instruction.reservedAmount) <= 0n) continue;
      if (!lineByInstructionId.has(instruction.id)) {
        args.issues.push({
          code: 'EMPLOYEE_FINANCE_INSTRUCTION_MISSING_PAYROLL_LINE',
          payroll_run_id: args.run.id,
          instruction_id: instruction.id,
          reserved_amount: instruction.reservedAmount,
        });
      }
    }
  }
}

@Injectable()
export class PayrollFinalSettlementService {
  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(OffboardingRequest)
    private readonly offboardingRepository: Repository<OffboardingRequest>,
    @InjectRepository(OffboardingSettlementItem)
    private readonly settlementItemRepository: Repository<OffboardingSettlementItem>,
    @InjectRepository(EmployeeFinanceAccount)
    private readonly financeAccountRepository: Repository<EmployeeFinanceAccount>,
    @InjectRepository(PayrollFinalSettlement)
    private readonly repository: Repository<PayrollFinalSettlement>,
    @InjectRepository(EmployeePayrollProfile)
    private readonly payrollProfileRepository: Repository<EmployeePayrollProfile>,
    @InjectRepository(EmployeeCompensationVersion)
    private readonly compensationRepository: Repository<EmployeeCompensationVersion>,
    private readonly prorationService: PayrollProrationService,
    private readonly configService: ConfigService,
    private readonly documents: HrDocumentsService,
    @Optional()
    private readonly eventEmitter?: EventEmitter2,
  ) {}

  async calculate(actor: AuthenticatedUser, offboardingRequestId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const existing = await this.repository.findOne({
      where: { offboardingRequestId, companyId },
    });
    if (
      existing &&
      !['DRAFT', 'CALCULATED', 'REJECTED'].includes(existing.status)
    ) {
      throw new ConflictException(
        'A submitted or finalized settlement cannot be recalculated.',
      );
    }
    const offboarding = await this.offboardingRepository.findOne({
      where: { id: offboardingRequestId, company_id: companyId },
    });
    if (!offboarding)
      throw new NotFoundException('Offboarding request not found.');
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (
      employeeIds !== null &&
      !employeeIds.includes(offboarding.employee_id)
    ) {
      throw new NotFoundException('Offboarding request not found.');
    }
    if (
      ![
        OffboardingRequestStatusEnum.READY_FOR_FINALIZATION,
        OffboardingRequestStatusEnum.COMPLETED,
      ].includes(offboarding.status)
    ) {
      throw new ConflictException(
        'Approved offboarding is required for final settlement.',
      );
    }
    const allItems = await this.settlementItemRepository.find({
      where: { company_id: companyId, offboarding_request_id: offboarding.id },
    });
    const otherSettlements = await this.repository.find({
      where: { companyId, employeeId: offboarding.employee_id },
    });
    const alreadySettledItemIds = new Set(
      otherSettlements
        .filter(
          (settlement) => settlement.offboardingRequestId !== offboarding.id,
        )
        .flatMap((settlement) => {
          const ids = settlement.snapshot?.['settlement_item_ids'];
          return Array.isArray(ids) ? ids.map(Number) : [];
        }),
    );
    const duplicateSettlementItems = allItems.filter((item) =>
      alreadySettledItemIds.has(item.id),
    );
    if (duplicateSettlementItems.length > 0) {
      throw new ConflictException(
        `Settlement items already belong to another final settlement: ${duplicateSettlementItems.map((item) => item.id).join(', ')}.`,
      );
    }
    const lastWorkingDate = offboarding.last_working_date;
    const overlappingPaidRuns: Array<{ id: number; period_code: string }> =
      await this.repository.manager.query(
        `SELECT run.id, period.period_code
         FROM payroll_runs run
         JOIN payroll_periods period
           ON period.id = run.payroll_period_id
          AND period.company_id = run.company_id
         JOIN employee_payroll_results result
           ON result.payroll_run_id = run.id
          AND result.company_id = run.company_id
        WHERE run.company_id = $1
          AND result.employee_id = $2
          AND run.offboarding_request_id IS NULL
          AND run.run_type = 'REGULAR'
          AND run.status IN ('PAID', 'CLOSED')
          AND $3::date BETWEEN period.start_date AND period.end_date
        ORDER BY run.id`,
        [companyId, offboarding.employee_id, lastWorkingDate],
      );
    if (overlappingPaidRuns.length > 0) {
      throw new ConflictException(
        `A regular payroll run is already paid or closed for the employee's final work period (${overlappingPaidRuns.map((run) => run.period_code).join(', ')}). Reconcile the regular payroll and settlement before calculating final pay.`,
      );
    }
    const settlementSourceReferences = allItems
      .filter(
        (item) =>
          item.status === OffboardingSettlementStatusEnum.COMPLETED &&
          Boolean(item.source_reference?.trim()),
      )
      .map((item) => item.source_reference!.trim());
    if (settlementSourceReferences.length > 0) {
      const duplicatedSources: Array<{
        settlement_item_id: number;
        payroll_run_id: number;
        source_reference: string;
        settlement_amount: string | null;
        payroll_amount: string;
        amounts_match: boolean;
      }> = await this.repository.manager.query(
        `SELECT item.id AS settlement_item_id,
                run.id AS payroll_run_id,
                item.source_reference,
                item.amount AS settlement_amount,
                line.amount AS payroll_amount,
                item.amount = line.amount AS amounts_match
           FROM offboarding_settlement_items item
           JOIN employee_payroll_line_items line
             ON line.company_id = item.company_id
            AND line.employee_id = $2
            AND line.source_reference = item.source_reference
            AND UPPER(line.source_type) = UPPER(item.source_type::text)
           JOIN payroll_runs run
             ON run.id = line.payroll_run_id
            AND run.company_id = line.company_id
          WHERE item.company_id = $1
            AND item.offboarding_request_id = $3
            AND item.status = $4
            AND item.source_reference = ANY($5::varchar[])
            AND run.offboarding_request_id IS NULL
            AND run.run_type = 'REGULAR'
            AND run.status IN ('PAID', 'CLOSED')
          ORDER BY item.id, run.id`,
        [
          companyId,
          offboarding.employee_id,
          offboarding.id,
          OffboardingSettlementStatusEnum.COMPLETED,
          settlementSourceReferences,
        ],
      );
      if (duplicatedSources.length > 0) {
        const details = duplicatedSources
          .map(
            (source) =>
              `item ${source.settlement_item_id} / run ${source.payroll_run_id} / ${source.source_reference} / settlement ${source.settlement_amount ?? 'null'} vs payroll ${source.payroll_amount} (${source.amounts_match ? 'amounts match' : 'amount mismatch'})`,
          )
          .join('; ');
        throw new ConflictException(
          `Settlement sources already appear in paid regular payroll: ${details}. Reconcile the paid line amount against the settlement item before recalculating.`,
        );
      }
    }
    const incompleteItems = allItems.filter(
      (item) =>
        item.status !== OffboardingSettlementStatusEnum.COMPLETED &&
        item.status !== OffboardingSettlementStatusEnum.WAIVED,
    );
    if (incompleteItems.length) {
      throw new ConflictException(
        'Complete or waive every offboarding settlement item before calculating final pay.',
      );
    }
    const items = allItems.filter(
      (item) => item.status === OffboardingSettlementStatusEnum.COMPLETED,
    );
    const payrollProfile = await this.payrollProfileRepository.findOne({
      where: { companyId, employeeId: offboarding.employee_id },
    });
    const finalSalaryItem = items.find(
      (item) =>
        item.item_type === OffboardingSettlementItemTypeEnum.FINAL_SALARY,
    );
    if (!payrollProfile?.currency) {
      throw new ConflictException(
        'An employee payroll profile currency is required for final settlement.',
      );
    }
    if (!finalSalaryItem) {
      throw new ConflictException(
        'A policy-calculated final salary item is required before settlement.',
      );
    }
    const employee = await this.offboardingRepository.manager
      .getRepository(Employee)
      .findOne({
        where: { id: offboarding.employee_id, company_id: companyId },
      });
    const compensation = await this.compensationRepository.findOne({
      where: [
        {
          companyId,
          employeeId: offboarding.employee_id,
          status: In([
            EmployeeCompensationVersionStatusEnum.ACTIVE,
            EmployeeCompensationVersionStatusEnum.SUPERSEDED,
          ]),
          effectiveFrom: LessThanOrEqual(lastWorkingDate),
          effectiveTo: IsNull(),
        },
        {
          companyId,
          employeeId: offboarding.employee_id,
          status: In([
            EmployeeCompensationVersionStatusEnum.ACTIVE,
            EmployeeCompensationVersionStatusEnum.SUPERSEDED,
          ]),
          effectiveFrom: LessThanOrEqual(lastWorkingDate),
          effectiveTo: MoreThanOrEqual(lastWorkingDate),
        },
      ],
      order: { effectiveFrom: 'DESC', id: 'DESC' },
    });
    if (
      !employee ||
      !compensation ||
      compensation.currency !== payrollProfile.currency
    ) {
      throw new ConflictException(
        'An effective compensation record matching the payroll currency is required for final salary calculation.',
      );
    }
    const prorationMethod = this.configService.get<string>(
      'PAYROLL_DEFAULT_PRORATION_METHOD',
      'CALENDAR_DAYS',
    );
    const finalPeriodEnd =
      lastWorkingDate.slice(0, 7) +
      '-' +
      new Date(
        Date.UTC(
          Number(lastWorkingDate.slice(0, 4)),
          Number(lastWorkingDate.slice(5, 7)),
          0,
        ),
      )
        .getUTCDate()
        .toString()
        .padStart(2, '0');
    const proration = this.prorationService.calculateRatio({
      periodStart: `${lastWorkingDate.slice(0, 7)}-01`,
      periodEnd: finalPeriodEnd,
      hireDate: employee.hire_date,
      exitDate: lastWorkingDate,
      compensationEffectiveFrom: compensation.effectiveFrom,
      method: prorationMethod,
    });
    const expectedSalary = PayrollMoney.multiplyRatio(
      compensation.baseSalary,
      proration.numerator,
      proration.denominator,
    );
    if (
      PayrollMoney.toCents(finalSalaryItem.amount ?? '0') !==
      PayrollMoney.toCents(expectedSalary)
    ) {
      throw new ConflictException(
        `Final salary must equal policy-prorated base salary ${expectedSalary} ${payrollProfile.currency}.`,
      );
    }
    if (finalSalaryItem.currency !== payrollProfile.currency) {
      throw new ConflictException(
        'Final salary currency must match the employee payroll profile currency.',
      );
    }
    for (const item of items) {
      if (item.currency && item.currency !== payrollProfile.currency) {
        throw new ConflictException(
          `Settlement item ${item.id} uses ${item.currency}; expected ${payrollProfile.currency}.`,
        );
      }
      if (
        item.item_type === OffboardingSettlementItemTypeEnum.FINAL_SALARY &&
        item.source_type !== OffboardingSettlementSourceEnum.PAYROLL_EXTERNAL
      ) {
        throw new ConflictException(
          'Final salary item must be generated from the payroll proration rule.',
        );
      }
      if (
        [
          OffboardingSettlementItemTypeEnum.LOAN_RECOVERY,
          OffboardingSettlementItemTypeEnum.SALARY_ADVANCE_RECOVERY,
        ].includes(item.item_type) &&
        !item.calculation_snapshot
      ) {
        throw new ConflictException(
          `Finance recovery item ${item.id} requires a reconciliation snapshot.`,
        );
      }
    }
    const recoveryTypes = [
      OffboardingSettlementItemTypeEnum.LOAN_RECOVERY,
      OffboardingSettlementItemTypeEnum.SALARY_ADVANCE_RECOVERY,
    ];
    const gross = items
      .filter(
        (item) =>
          !recoveryTypes.includes(item.item_type) &&
          PayrollMoney.toCents(item.amount ?? '0') > 0n,
      )
      .reduce((sum, item) => PayrollMoney.add(sum, item.amount), '0.00');
    const itemDeductions = items
      .filter(
        (item) =>
          recoveryTypes.includes(item.item_type) ||
          PayrollMoney.toCents(item.amount ?? '0') < 0n,
      )
      .reduce(
        (sum, item) =>
          PayrollMoney.add(
            sum,
            PayrollMoney.fromCents(
              -this.absoluteCents(PayrollMoney.toCents(item.amount ?? '0')),
            ),
          ),
        '0.00',
      );
    const employeeFinanceRecoveryItemIds = items
      .filter((item) => recoveryTypes.includes(item.item_type))
      .map((item) => item.id);
    const representedFinanceAccountRefs = new Set(
      items
        .filter((item) => recoveryTypes.includes(item.item_type))
        .flatMap((item) => {
          const snapshot =
            item.calculation_snapshot &&
            typeof item.calculation_snapshot === 'object' &&
            !Array.isArray(item.calculation_snapshot)
              ? item.calculation_snapshot
              : {};
          return [
            item.source_reference,
            typeof snapshot.account_id === 'number'
              ? String(snapshot.account_id)
              : null,
            typeof snapshot.account_no === 'string'
              ? snapshot.account_no
              : null,
          ].filter((value): value is string => Boolean(value));
        }),
    );
    const outstandingFinanceAccounts = await this.financeAccountRepository.find(
      {
        where: {
          companyId,
          employeeId: offboarding.employee_id,
          status: In([
            EmployeeFinanceAccountStatusEnum.ACTIVE,
            EmployeeFinanceAccountStatusEnum.DEFERRED,
            EmployeeFinanceAccountStatusEnum.IN_ARREARS,
            EmployeeFinanceAccountStatusEnum.RESTRUCTURED,
            EmployeeFinanceAccountStatusEnum.PENDING_DISBURSEMENT,
            EmployeeFinanceAccountStatusEnum.SETTLEMENT_PENDING,
            EmployeeFinanceAccountStatusEnum.EXIT_RECOVERY,
          ]),
        },
        order: { id: 'ASC' },
      },
    );
    const unrecoveredFinanceAccounts = outstandingFinanceAccounts.filter(
      (account) =>
        PayrollMoney.toCents(account.outstandingTotal) > 0n &&
        !representedFinanceAccountRefs.has(String(account.id)) &&
        !representedFinanceAccountRefs.has(account.accountNo),
    );
    const unrecoveredFinanceTotal = unrecoveredFinanceAccounts.reduce(
      (sum, account) =>
        PayrollMoney.add(
          sum,
          PayrollMoney.fromCents(
            -PayrollMoney.toCents(account.outstandingTotal),
          ),
        ),
      '0.00',
    );
    const deductions = PayrollMoney.add(
      itemDeductions,
      unrecoveredFinanceTotal,
    );
    const calculated = this.repository.create({
      companyId,
      offboardingRequestId: offboarding.id,
      employeeId: offboarding.employee_id,
      currency: payrollProfile.currency,
      grossSettlement: gross,
      deductionTotal: deductions,
      netSettlement: PayrollMoney.add(gross, deductions),
      snapshot: {
        offboarding_request_id: offboarding.id,
        last_working_date: offboarding.last_working_date,
        currency: payrollProfile.currency,
        final_salary: {
          item_id: finalSalaryItem.id,
          amount: finalSalaryItem.amount,
          currency: finalSalaryItem.currency,
          compensation_version_id: compensation.id,
          monthly_base_salary: compensation.baseSalary,
          pay_frequency: compensation.payFrequency,
          proration_method: prorationMethod,
          proration_ratio: proration,
        },
        settlement_item_ids: items.map((item) => item.id),
        employee_finance_recovery_item_ids: employeeFinanceRecoveryItemIds,
        employee_finance_recovery_item_total: itemDeductions,
        unrecovered_employee_finance_accounts: unrecoveredFinanceAccounts.map(
          (account) => ({
            account_id: account.id,
            account_no: account.accountNo,
            product_type: account.productType,
            status: account.status,
            outstanding_total: account.outstandingTotal,
          }),
        ),
        unrecovered_employee_finance_total: unrecoveredFinanceTotal,
        workflow_history: [
          ...((existing?.snapshot?.workflow_history as unknown[]) ?? []),
          {
            action: 'CALCULATED',
            actor_company_user_id: actor.companyMembershipId ?? actor.id,
            at: new Date().toISOString(),
          },
        ],
        created_by_company_user_id:
          existing?.snapshot?.created_by_company_user_id ??
          actor.companyMembershipId ??
          actor.id,
      },
      status: 'CALCULATED',
    });
    const settlement = existing
      ? await this.updateSettlement(existing, calculated)
      : await this.repository.save(calculated);
    await this.auditService.log({
      actor,
      action: 'payroll.final_settlement.calculated',
      entityType: 'PAYROLL_FINAL_SETTLEMENT',
      entityId: settlement.id,
      summary: { net_settlement: settlement.netSettlement },
    });
    return settlement;
  }

  async listEligibleOffboarding(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    const requests = await this.offboardingRepository.find({
      where: {
        company_id: companyId,
        status: In([
          OffboardingRequestStatusEnum.READY_FOR_FINALIZATION,
          OffboardingRequestStatusEnum.COMPLETED,
        ]),
        ...(employeeIds === null ? {} : { employee_id: In(employeeIds) }),
      },
      select: {
        id: true,
        offboarding_code: true,
        employee: { id: true, first_name: true, last_name: true },
      },
      relations: { employee: true },
      order: { id: 'DESC' },
    });
    return requests.map((request) => ({
      id: request.id,
      label: [
        request.offboarding_code,
        request.employee.first_name,
        request.employee.last_name,
      ]
        .filter(Boolean)
        .join(' '),
    }));
  }

  async list(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    return this.repository.find({
      where: {
        companyId,
        ...(employeeIds === null ? {} : { employeeId: In(employeeIds) }),
      },
      order: { id: 'DESC' },
    });
  }

  async get(actor: AuthenticatedUser, id: number) {
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    const settlement = await this.repository.findOne({
      where: {
        id,
        companyId: this.hrAccessService.ensureActorCompanyId(actor),
      },
    });
    if (
      !settlement ||
      (employeeIds !== null && !employeeIds.includes(settlement.employeeId))
    ) {
      throw new NotFoundException('Final settlement not found.');
    }
    return settlement;
  }

  async submit(actor: AuthenticatedUser, id: number) {
    const settlement = await this.get(actor, id);
    if (!['CALCULATED', 'REJECTED'].includes(settlement.status)) {
      throw new ConflictException(
        'Only calculated settlements can be submitted.',
      );
    }
    return this.transition(actor, settlement, 'SUBMITTED', 'SUBMITTED');
  }

  async decide(
    actor: AuthenticatedUser,
    id: number,
    dto: DecidePayrollFinalSettlementDto,
  ) {
    const settlement = await this.get(actor, id);
    if (settlement.status !== 'SUBMITTED') {
      throw new ConflictException('Only submitted settlements can be decided.');
    }
    const actorId = actor.companyMembershipId ?? actor.id;
    const preparedByActor =
      Number(settlement.snapshot.created_by_company_user_id) === actorId ||
      this.workflowHistory(settlement).some(
        (entry) =>
          ['CALCULATED', 'SUBMITTED'].includes(String(entry.action)) &&
          Number(entry.actor_company_user_id) === actorId,
      );
    if (preparedByActor) {
      throw new ForbiddenException(
        'The settlement preparer cannot approve their own settlement.',
      );
    }
    const status =
      dto.decision === PayrollFinalSettlementDecision.APPROVE
        ? 'APPROVED'
        : 'REJECTED';
    return this.transition(actor, settlement, status, dto.decision, {
      comments: dto.comments?.trim() || null,
      decided_by_company_user_id: actorId,
    });
  }

  async close(actor: AuthenticatedUser, id: number) {
    const settlement = await this.get(actor, id);
    if (settlement.status !== 'RECONCILED') {
      throw new ConflictException(
        'Only reconciled and paid settlements can be closed.',
      );
    }
    const evidence = this.verifiedSettlementPayment(settlement);
    await this.paymentEvidenceFile(settlement, Number(evidence.document_id));
    return this.transition(actor, settlement, 'CLOSED', 'CLOSED');
  }

  async recordPaymentEvidence(
    actor: AuthenticatedUser,
    id: number,
    dto: RecordFinalSettlementPaymentDto,
  ) {
    const settlement = await this.get(actor, id);
    const legacy =
      ['PAID', 'RECONCILED'].includes(settlement.status) &&
      !this.workflowHistory(settlement).some(
        (entry) =>
          entry.action === 'PAYMENT' && entry.verified_by_company_user_id,
      );
    if (settlement.status !== 'APPROVED' && !legacy) {
      throw new ConflictException(
        'Only an approved settlement or a legacy payment without verified evidence can submit payment evidence.',
      );
    }
    if (
      PayrollMoney.toCents(dto.amount) !==
        PayrollMoney.toCents(settlement.netSettlement) ||
      !dto.reference.trim()
    ) {
      throw new BadRequestException(
        'The amount must match the settlement net amount and a reference is required.',
      );
    }
    if (dto.paid_on > dateString(new Date())) {
      throw new BadRequestException('Evidence cannot be dated in the future.');
    }
    const document = await this.documents.upload({
      companyId: settlement.companyId,
      entityType: DocumentEntityTypeEnum.PAYROLL_SETTLEMENT,
      entityId: id,
      module: DocumentModuleEnum.PAYROLL,
      documentTypeCode: 'FINAL_SETTLEMENT_PAYMENT_EVIDENCE',
      title: 'Final settlement payment evidence',
      file: dto.file,
      uploadedByCompanyUserId: actor.companyMembershipId ?? null,
      directorySegments: [
        'documents',
        'payroll',
        'settlements',
        `company-${settlement.companyId}`,
      ],
      fileNamePrefix: `settlement-${id}`,
    });
    try {
      return await this.transition(
        actor,
        settlement,
        'PAYMENT_REVIEW',
        'PAYMENT_EVIDENCE_SUBMITTED',
        {
          document_id: document.id,
          document_name: document.original_file_name,
          payment_reference: dto.reference.trim(),
          paid_on: dto.paid_on,
          amount: dto.amount,
          currency: settlement.currency ?? settlement.snapshot.currency ?? null,
        },
      );
    } catch (error) {
      await this.documents
        .purgeDocumentForEntity(
          settlement.companyId,
          DocumentEntityTypeEnum.PAYROLL_SETTLEMENT,
          id,
          document.id,
        )
        .catch(() => undefined);
      throw error;
    }
  }

  async decidePaymentEvidence(
    actor: AuthenticatedUser,
    id: number,
    dto: DecideFinalSettlementEvidenceDto,
  ) {
    const settlement = await this.get(actor, id);
    const evidence = this.workflowHistory(settlement).at(-1);
    if (
      settlement.status !== 'PAYMENT_REVIEW' ||
      evidence?.action !== 'PAYMENT_EVIDENCE_SUBMITTED' ||
      evidence.document_id !== dto.document_id
    ) {
      throw new ConflictException(
        'This evidence changed. Reload the settlement before deciding.',
      );
    }
    const reviewer = actor.companyMembershipId ?? actor.id;
    if (evidence.actor_company_user_id === reviewer) {
      throw new ForbiddenException(
        'A different Finance user must verify the payment evidence.',
      );
    }
    if (dto.decision === PayrollFinalSettlementDecision.REJECT) {
      const reason = dto.comments?.trim();
      if (!reason)
        throw new BadRequestException(
          'Enter a reason for returning the payment evidence.',
        );
      return this.transition(
        actor,
        settlement,
        'APPROVED',
        'PAYMENT_EVIDENCE_RETURNED',
        { document_id: dto.document_id, reason },
      );
    }
    await this.paymentEvidenceFile(settlement, dto.document_id);
    return this.transition(actor, settlement, 'PAID', 'PAYMENT', {
      document_id: dto.document_id,
      payment_reference: evidence.payment_reference,
      paid_on: evidence.paid_on,
      amount: evidence.amount,
      currency: evidence.currency,
      outcome: 'SUCCESS',
      verified_by_company_user_id: reviewer,
    });
  }

  async downloadPaymentEvidence(
    actor: AuthenticatedUser,
    id: number,
    documentId: number,
  ) {
    const settlement = await this.get(actor, id);
    if (
      !this.workflowHistory(settlement).some(
        (entry) =>
          entry.action === 'PAYMENT_EVIDENCE_SUBMITTED' &&
          entry.document_id === documentId,
      )
    ) {
      throw new NotFoundException(
        'Payment evidence was not found for this settlement.',
      );
    }
    return this.paymentEvidenceFile(settlement, documentId);
  }

  private async paymentEvidenceFile(
    settlement: PayrollFinalSettlement,
    documentId: number,
  ) {
    const document = await this.documents.findOneForEntityOrFail(
      settlement.companyId,
      DocumentEntityTypeEnum.PAYROLL_SETTLEMENT,
      settlement.id,
      documentId,
    );
    const buffer = await this.documents.readFile(document);
    if (!buffer)
      throw new ConflictException('The payment evidence file is unavailable.');
    return { buffer, filename: document.original_file_name };
  }

  private verifiedSettlementPayment(settlement: PayrollFinalSettlement) {
    const record = this.workflowHistory(settlement)
      .reverse()
      .find((entry) => entry.action === 'PAYMENT');
    const amount =
      typeof record?.amount === 'string' || typeof record?.amount === 'number'
        ? String(record.amount)
        : null;
    if (
      !record ||
      record.outcome !== 'SUCCESS' ||
      !record.verified_by_company_user_id ||
      !Number.isInteger(record.document_id) ||
      !record.payment_reference ||
      !amount ||
      PayrollMoney.toCents(amount) !==
        PayrollMoney.toCents(settlement.netSettlement)
    ) {
      throw new ConflictException(
        'Verified evidence must match the payment reference and net settlement amount.',
      );
    }
    return record;
  }

  async reconcile(actor: AuthenticatedUser, id: number) {
    const settlement = await this.get(actor, id);
    if (settlement.status !== 'PAID') {
      throw new ConflictException(
        'Only successfully paid settlements can be reconciled.',
      );
    }
    const paymentRecord = this.verifiedSettlementPayment(settlement);
    return this.transition(actor, settlement, 'RECONCILED', 'RECONCILED', {
      payment_reference: paymentRecord.payment_reference,
      reconciled_amount: paymentRecord.amount,
      document_id: paymentRecord.document_id,
    });
  }

  async statement(actor: AuthenticatedUser, id: number) {
    const settlement = await this.get(actor, id);
    if (
      !['APPROVED', 'PAYMENT_REVIEW', 'PAID', 'RECONCILED', 'CLOSED'].includes(
        settlement.status,
      )
    ) {
      throw new ConflictException(
        'Settlement statement is available after approval.',
      );
    }
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const items = await this.settlementItemRepository.find({
      where: {
        company_id: companyId,
        offboarding_request_id: settlement.offboardingRequestId,
      },
      order: { id: 'ASC' },
    });
    const content = await new Promise<Buffer>((resolve, reject) => {
      const pdf = new PDFDocument({ size: 'A4', margin: 48 });
      const chunks: Buffer[] = [];
      pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
      pdf.on('error', reject);
      pdf.on('end', () => resolve(Buffer.concat(chunks)));
      pdf.fontSize(18).text('FINAL SETTLEMENT STATEMENT', { align: 'center' });
      pdf
        .moveDown()
        .fontSize(10)
        .text(
          `${settlement.snapshot.demo_data === true ? 'DEMO RECORD · ' : ''}Settlement ${settlement.id}`,
        );
      pdf.text(`Employee ID: ${settlement.employeeId}`);
      pdf.text(`Status: ${settlement.status}`);
      pdf.moveDown().fontSize(11).text('Settlement items');
      for (const item of items) {
        pdf
          .fontSize(9)
          .text(
            `${item.item_type} · ${item.title} · ${item.currency ?? 'TZS'} ${item.amount ?? '0.00'}`,
          );
      }
      pdf
        .moveDown()
        .fontSize(10)
        .text(`Gross settlement: TZS ${settlement.grossSettlement}`)
        .text(`Deductions: TZS ${settlement.deductionTotal}`)
        .fontSize(13)
        .text(`Net settlement: TZS ${settlement.netSettlement}`);
      pdf.end();
    });
    await this.auditService.log({
      actor,
      action: 'payroll.final_settlement.statement_downloaded',
      entityType: 'PAYROLL_FINAL_SETTLEMENT',
      entityId: settlement.id,
    });
    return {
      file_name: `${settlement.snapshot.demo_data === true ? 'DEMO-' : ''}SETTLEMENT-${settlement.id}.pdf`,
      mime_type: 'application/pdf',
      content,
    };
  }

  private async updateSettlement(
    previous: PayrollFinalSettlement,
    changes: Partial<PayrollFinalSettlement> &
      Pick<PayrollFinalSettlement, 'snapshot'>,
    repository = this.repository,
  ) {
    const updated = await repository
      .createQueryBuilder()
      .update(PayrollFinalSettlement)
      .set({ ...changes, snapshot: () => 'CAST(:updatedSnapshot AS jsonb)' })
      .setParameter('updatedSnapshot', JSON.stringify(changes.snapshot))
      .where('id = :id AND company_id = :companyId AND status = :status', {
        id: previous.id,
        companyId: previous.companyId,
        status: previous.status,
      })
      .andWhere('snapshot = CAST(:snapshot AS jsonb)', {
        snapshot: JSON.stringify(previous.snapshot),
      })
      .execute();
    if (updated.affected !== 1) {
      throw new ConflictException(
        'The settlement changed. Reload and try again.',
      );
    }
    return { ...previous, ...changes };
  }

  private workflowHistory(settlement: PayrollFinalSettlement) {
    const value: unknown = settlement.snapshot['workflow_history'];
    return Array.isArray(value)
      ? value.filter(
          (item): item is Record<string, unknown> =>
            item !== null && typeof item === 'object' && !Array.isArray(item),
        )
      : [];
  }

  private async transition(
    actor: AuthenticatedUser,
    settlement: PayrollFinalSettlement,
    status: string,
    action: string,
    details: Record<string, unknown> = {},
  ) {
    const history = this.workflowHistory(settlement);
    history.push({
      action,
      status,
      actor_company_user_id: actor.companyMembershipId ?? actor.id,
      at: new Date().toISOString(),
      ...details,
    });
    const snapshot = { ...settlement.snapshot, workflow_history: history };
    return this.repository.manager.transaction(async (manager) => {
      const saved = await this.updateSettlement(
        settlement,
        { status, snapshot },
        manager.getRepository(PayrollFinalSettlement),
      );
      await this.auditService.log(
        {
          actor,
          action: `payroll.final_settlement.${action.toLowerCase()}`,
          entityType: 'PAYROLL_FINAL_SETTLEMENT',
          entityId: saved.id,
          summary: { status, ...details },
        },
        manager,
      );
      return saved;
    });
  }

  private absoluteCents(value: bigint) {
    return value < 0n ? -value : value;
  }
}
