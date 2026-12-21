import { departmentSeatUsage } from '../shared/department-staffing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { createHash } from 'crypto';
import { CompaniesService } from '../../companies/companies.service';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
  MoreThan,
  Not,
  Repository,
} from 'typeorm';
import {
  hasAnyPermission,
  hasPermission,
} from '../../../common/utils/permission.util';
import { EmploymentHistoryService } from '../employment-history/employment-history.service';
import { EmploymentEventTypeEnum } from '../employment-history/enums/employment-event-type.enum';
import { MovementPolicy } from './entities/movement-policy.entity';
import { MovementPolicyDto } from './dtos/movement-policy.dto';
import {
  CreateMovementReturnDto,
  MovementCaseDecisionDto,
} from './dtos/movement-case-terms.dto';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { AttendanceRecalculationJob } from '../attendance/processing/entities/attendance-recalculation-job.entity';
import { AttendanceProcessingJobStatusEnum } from '../attendance/processing/enums/attendance-processing-job-status.enum';
import { CompanyUserBranchAccess } from '../branches/entities/company-user-branch-access.entity';
import { Employee } from '../employees/entities/employee.entity';
import { PerformanceEvaluation } from '../kpi/evaluation.entities';
import { LeaveRequest } from '../leave/entities/leave-request.entity';
import { LeaveType } from '../leave/entities/leave-type.entity';
import { LeaveStatusEnum } from '../leave/enums/leave-status.enum';
import { LeaveBalanceService } from '../leave/services/leave-balance.service';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { EmploymentTypeEnum } from '../employees/enums/employment-type.enum';
import { EmployeeAssignmentHistoryStatusEnum } from '../employees/enums/employee-assignment-history-status.enum';
import { EmployeePositionAssignmentTypeEnum } from '../employees/enums/employee-position-assignment-type.enum';
import { EmployeePositionStatusEnum } from '../employees/enums/employee-position-status.enum';
import { EmployeeBranchAssignment } from '../employees/entities/employee-branch-assignment.entity';
import { EmployeeDepartmentAssignmentHistory } from '../employees/entities/employee-department-assignment-history.entity';
import { EmployeeDepartment } from '../employees/entities/employee-department.entity';
import { EmployeeReportingLine } from '../employees/entities/employee-reporting-line.entity';
import { EmployeeGradeHistory } from '../employees/entities/employee-grade-history.entity';
import { EmployeeCostCenterHistory } from '../employees/entities/employee-cost-center-history.entity';
import { EmployeePosition } from '../employees/entities/employee-position.entity';
import { Branch } from '../branches/entities/branch.entity';
import { Department } from '../departments/entities/department.entity';
import { Position } from '../positions/entities/position.entity';
import { EmployeeGrade } from '../grades/entities/employee-grade.entity';
import { CostCenter } from '../cost-centers/entities/cost-center.entity';
import { Document } from '../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../documents/enums/document-module.enum';
import { HrDocumentsService } from '../documents/hr-documents.service';
import { UploadDocumentDto } from '../documents/dtos/upload-document.dto';
import { narrowActorToPermissions } from '../../../common/utils/access-grants.util';
import { HrAccessService } from '../shared/hr-access.service';
import { EmployeeSalaryService } from '../payroll/services/employee-salary.service';
import { PayrollAdjustmentJobsService } from '../payroll/services/payroll-adjustment-jobs.service';
import {
  assertSalaryChangeWindow,
  lockPayrollLifecycle,
} from '../payroll/services/payroll-change-window';
import { payrollBusinessDate } from '../payroll/services/payroll-setup.helpers';
import { PayrollMoney } from '../payroll/services/payroll-money.util';
import { SalaryComponent } from '../payroll/entities/salary-component.entity';
import {
  SalaryStructure,
  SalaryStructureLine,
} from '../payroll/entities/salary-structure.entities';
import { SalaryStructureStatusEnum } from '../payroll/payroll.enums';
import {
  fitSalaryOverridesToStructure,
  normalizeSalaryOverrideInputs,
} from '../payroll/services/salary-breakdown';
import { PositionAvailabilityService } from '../shared/position-availability.service';
import { structureEligibilityProblem } from '../payroll/services/salary-structures.service';
import {
  assertPayrollGradeSalary,
  gradeSalaryProblem,
  loadEmployeeGradeContext,
  loadGradeCatalog,
  salaryStepDueDate,
} from '../payroll/services/payroll-grade-timeline';
import { addDaysToDateOnly } from '../shared/hr.utils';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
  SalaryComponentOverride,
} from './entities/employee-compensation-version.entity';
import {
  MovementCompensationInputDto,
  MovementSalaryComponentOverrideDto,
} from './dtos/movement-compensation-input.dto';
import { EmployeeMovement } from './entities/employee-movement.entity';
import { EmployeeMovementChange } from './entities/employee-movement-change.entity';
import { EmployeeMovementNumberSequence } from './entities/employee-movement-number-sequence.entity';
import { EmployeeMovementTypeEnum } from './enums/employee-movement-type.enum';
import {
  EmployeeMovementStatusEnum,
  OPEN_EMPLOYEE_MOVEMENT_STATUSES,
} from './enums/employee-movement-status.enum';
import { EmployeeMovementFieldEnum } from './enums/employee-movement-field.enum';
import { EmployeeMovementLetterTypeEnum } from './enums/employee-movement-letter-type.enum';
import { EmployeeMovementLetterService } from './services/employee-movement-letter.service';
import { CreateEmployeeMovementDto } from './dtos/create-employee-movement.dto';
import { UpdateEmployeeMovementDto } from './dtos/update-employee-movement.dto';
import { ApproveEmployeeMovementDto } from './dtos/approve-employee-movement.dto';
import { EmployeeMovementOperation } from './entities/employee-movement-operation.entity';
import { EmployeeMovementOperationTypeEnum } from './enums/employee-movement-operation-type.enum';
import { EmployeeMovementOperationStatusEnum } from './enums/employee-movement-operation-status.enum';
import { ProbationCase } from '../probation/entities/probation-case.entity';
import { OPEN_PROBATION_CASE_STATUSES } from '../probation/enums/probation-case-status.enum';
import {
  EmployeeMovementApprovalRequiredEvent,
  EmployeeMovementApprovedEvent,
  EmployeeMovementRejectedEvent,
  EmployeeMovementAppliedEvent,
  type MovementApprovalStep,
  type NotificationRecipient,
} from '../notifications/events';
import {
  buildNotificationRecipient,
  findHrAlertRecipients,
} from '../notifications/notification-recipient.util';
import {
  SALARY_APPROVAL_OVERRIDE_PERMISSION,
  SALARY_PRIMARY_OVERRIDE_PERMISSION,
} from './employee-movement-permissions';

const MOVEMENT_APPROVAL_STEP_PERMISSIONS: Record<MovementApprovalStep, string> =
  {
    PRIMARY: 'employee_movements:approve',
    FINANCE: 'employee_movements:finance-approve',
    MANAGEMENT: 'employee_movements:management-approve',
  };

const SOURCE_TYPE = 'EMPLOYEE_MOVEMENT';

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }

  const keys = Object.keys(value).sort();
  const body = keys
    .map(
      (key) =>
        `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`,
    )
    .join(',');
  return `{${body}}`;
}

@Injectable()
export class EmployeeMovementsService {
  private readonly logger = new Logger(EmployeeMovementsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly hrAccessService: HrAccessService,
    private readonly positionAvailabilityService: PositionAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
    private readonly letterService: EmployeeMovementLetterService,
    @InjectRepository(EmployeeMovement)
    private readonly movementRepository: Repository<EmployeeMovement>,
    @InjectRepository(MovementPolicy)
    private readonly policyRepository: Repository<MovementPolicy>,
    private readonly employmentHistory: EmploymentHistoryService,
    private readonly salaryService: EmployeeSalaryService,
    private readonly hrDocuments: HrDocumentsService,
    private readonly companiesService: CompaniesService,
    @Optional() private readonly leaveBalances?: LeaveBalanceService,
    @Optional() private readonly adjustmentJobs?: PayrollAdjustmentJobsService,
  ) {}

  // ---------------------------------------------------------------------
  // Validation helpers
  // ---------------------------------------------------------------------

  private validateFieldsForType(dto: CreateEmployeeMovementDto): void {
    if (
      dto.case_terms?.temporary_end_date &&
      dto.case_terms.temporary_end_date < dto.effective_date
    ) {
      throw new BadRequestException(
        'The temporary assignment cannot end before it starts.',
      );
    }
    if (
      dto.salary_revision &&
      (PayrollMoney.toCents(dto.salary_revision.base_salary) <= 0n ||
        !/^[A-Z]{3}$/i.test(dto.salary_revision.currency))
    )
      throw new BadRequestException(
        'Enter a positive salary and a three-letter currency code.',
      );
    if (
      dto.salary_revision?.effective_to &&
      ((dto.movement_type !== EmployeeMovementTypeEnum.SALARY_REVISION &&
        dto.salary_revision.effective_to !==
          dto.case_terms?.temporary_end_date) ||
        dto.salary_revision.effective_to < dto.effective_date)
    )
      throw new BadRequestException(
        'A temporary salary revision requires an end date on or after its start date.',
      );

    const hasStructuralChange = Boolean(
      dto.new_branch_id ||
      dto.new_department_id ||
      dto.new_position_id ||
      dto.new_grade_id ||
      dto.new_cost_center_id ||
      dto.new_manager_employee_id ||
      dto.new_employment_type,
    );

    switch (dto.movement_type) {
      case EmployeeMovementTypeEnum.BRANCH_TRANSFER:
        if (!dto.new_branch_id) {
          throw new BadRequestException(
            'new_branch_id is required for a branch transfer.',
          );
        }
        break;
      case EmployeeMovementTypeEnum.DEPARTMENT_TRANSFER:
        if (!dto.new_department_id) {
          throw new BadRequestException(
            'new_department_id is required for a department transfer.',
          );
        }
        break;
      case EmployeeMovementTypeEnum.POSITION_CHANGE:
        if (!dto.new_position_id) {
          throw new BadRequestException(
            'new_position_id is required for a position change.',
          );
        }
        break;
      case EmployeeMovementTypeEnum.PROMOTION:
      case EmployeeMovementTypeEnum.DEMOTION:
        if (!dto.new_position_id && !dto.new_grade_id) {
          throw new BadRequestException(
            'A promotion or demotion requires a new position or grade.',
          );
        }
        break;
      case EmployeeMovementTypeEnum.REPORTING_MANAGER_CHANGE:
        if (!dto.new_manager_employee_id) {
          throw new BadRequestException('new_manager_employee_id is required.');
        }
        break;
      case EmployeeMovementTypeEnum.GRADE_CHANGE:
        if (!dto.new_grade_id) {
          throw new BadRequestException('new_grade_id is required.');
        }
        break;
      case EmployeeMovementTypeEnum.COST_CENTER_CHANGE:
        if (!dto.new_cost_center_id) {
          throw new BadRequestException('new_cost_center_id is required.');
        }
        break;
      case EmployeeMovementTypeEnum.EMPLOYMENT_TYPE_CHANGE:
        if (!dto.new_employment_type) {
          throw new BadRequestException('new_employment_type is required.');
        }
        break;
      case EmployeeMovementTypeEnum.SALARY_REVISION:
        if (!dto.salary_revision) {
          throw new BadRequestException('salary_revision is required.');
        }
        break;
      case EmployeeMovementTypeEnum.COMPOSITE:
        if (!hasStructuralChange && !dto.salary_revision) {
          throw new BadRequestException(
            'At least one movement change is required.',
          );
        }
        break;
    }
  }

  private requiresLegalReview(movement: EmployeeMovement) {
    return (
      movement.movementType === EmployeeMovementTypeEnum.DEMOTION ||
      movement.changes?.some(
        (change) =>
          change.field === EmployeeMovementFieldEnum.BASE_SALARY &&
          PayrollMoney.toCents(
            this.stringFromMovementValue(change.oldValue?.amount),
          ) >
            PayrollMoney.toCents(
              this.stringFromMovementValue(change.newValue?.amount),
            ),
      )
    );
  }

  private async assertCaseTerms(
    manager: EntityManager,
    movement: EmployeeMovement,
  ) {
    if (!this.requiresLegalReview(movement)) return;
    const terms = movement.caseTerms;
    if (
      !terms?.legal_basis?.trim() ||
      !terms.consultation_reference?.trim() ||
      (movement.movementType === EmployeeMovementTypeEnum.DEMOTION &&
        !terms.demotion_category) ||
      (['DISCIPLINARY', 'PERFORMANCE'].includes(
        terms.demotion_category ?? '',
      ) &&
        !terms.related_case_reference?.trim()) ||
      (terms.demotion_category === 'VOLUNTARY' &&
        !terms.agreement_reference?.trim())
    ) {
      throw new BadRequestException(
        'Record the employment basis, consultation and applicable case or agreement evidence before submitting this movement.',
      );
    }
    if (terms.demotion_category === 'PERFORMANCE') {
      if (!terms.performance_evaluation_id) {
        throw new BadRequestException(
          'Select a finalized performance evaluation for this employee.',
        );
      }
      const evaluations = manager.getRepository(PerformanceEvaluation);
      const evidence = await evaluations.findOne({
        where: {
          id: terms.performance_evaluation_id,
          companyId: movement.companyId,
          employeeId: movement.employeeId,
          status: 'finalized',
        },
        select: { id: true, cycleId: true, finalizedAt: true, ackStatus: true },
      });
      if (
        !evidence?.finalizedAt ||
        evidence.ackStatus === 'disputed' ||
        payrollBusinessDate(evidence.finalizedAt) > movement.effectiveDate
      ) {
        throw new BadRequestException(
          'The performance evaluation must be finalized for this employee before the movement takes effect and any dispute must be resolved.',
        );
      }
      const superseded = await evaluations.existsBy({
        companyId: movement.companyId,
        employeeId: movement.employeeId,
        cycleId: evidence.cycleId,
        amendedFromId: evidence.id,
        status: 'finalized',
      });
      if (superseded) {
        throw new BadRequestException(
          'Select the current finalized evaluation for this performance case.',
        );
      }
    }
  }

  private currentCaseDecisions(movement: EmployeeMovement) {
    const decisions = movement.caseDecisions ?? [];
    const lastRevision = decisions
      .map(({ action }) => action)
      .lastIndexOf('TERMS_REVISED');
    return decisions.slice(lastRevision + 1);
  }

  async recordCaseDecision(
    actor: AuthenticatedUser,
    id: number,
    dto: MovementCaseDecisionDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const permission =
      dto.action === 'LEGAL_APPROVED'
        ? 'employee_movements:legal-review'
        : 'employee_movements:appeal-review';
    if (
      !hasPermission(actor.permissions, permission) ||
      !actor.companyMembershipId
    )
      throw new ForbiddenException('An independent reviewer is required.');
    const reviewer = actor.companyMembershipId;
    const evidence = dto.evidence_reference.trim();
    if (!evidence)
      throw new BadRequestException('Record the decision evidence.');
    return this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, id, manager);
      await this.assertMovementAccess(
        narrowActorToPermissions(actor, [permission]),
        movement,
      );
      this.assertMakerChecker(movement, actor);
      const history = this.currentCaseDecisions(movement);
      if (
        [
          EmployeeMovementStatusEnum.DRAFT,
          EmployeeMovementStatusEnum.CANCELLED,
          EmployeeMovementStatusEnum.REJECTED,
        ].includes(movement.status)
      ) {
        throw new ConflictException('This movement is unavailable for review.');
      }
      if (dto.action === 'LEGAL_APPROVED') {
        await this.assertCaseTerms(manager, movement);
        const primaryDecisions = movement.metadata?.approval_history;
        if (
          !this.requiresLegalReview(movement) ||
          movement.appliedAt ||
          movement.approvedByCompanyUserId === reviewer ||
          (Array.isArray(primaryDecisions) &&
            primaryDecisions.some(
              (decision: unknown) =>
                typeof decision === 'object' &&
                decision !== null &&
                'approved_by_company_user_id' in decision &&
                decision.approved_by_company_user_id === reviewer,
            ))
        )
          throw new ConflictException(
            'A separate reviewer must record pre-application legal review.',
          );
        if (history.some(({ action }) => action === dto.action))
          return movement;
      } else {
        const appeal = history
          .filter(({ action }) => action.startsWith('APPEAL_'))
          .at(-1);
        if (
          dto.action === 'APPEAL_OPENED'
            ? appeal?.action === 'APPEAL_OPENED'
            : appeal?.action !== 'APPEAL_OPENED'
        ) {
          throw new ConflictException(
            'The requested appeal transition is unavailable.',
          );
        }
        if (
          dto.action !== 'APPEAL_OPENED' &&
          appeal?.company_user_id === reviewer
        )
          throw new ForbiddenException(
            'A different reviewer must decide the appeal.',
          );
      }
      movement.caseDecisions = [
        ...(movement.caseDecisions ?? []),
        {
          action: dto.action,
          recorded_at: new Date().toISOString(),
          company_user_id: reviewer,
          evidence_reference: evidence,
        },
      ];
      return manager.getRepository(EmployeeMovement).save(movement);
    });
  }

  private assertRestorable(
    original: EmployeeMovement,
    current: Record<string, unknown>,
  ) {
    const proposed = original.applicationSnapshot ?? original.proposedSnapshot;
    const prior = original.currentSnapshot;
    const scheduledSalaryReturn = original.changes?.some(
      ({ field, newValue }) =>
        field === EmployeeMovementFieldEnum.BASE_SALARY &&
        Boolean(newValue?.effective_to),
    );
    const salaryFields = [
      'base_salary',
      'salary_currency',
      'salary_structure_code',
    ];
    if (
      Object.keys(prior).some(
        (key) =>
          !(scheduledSalaryReturn && salaryFields.includes(key)) &&
          prior[key] !== proposed[key] &&
          current[key] !== proposed[key],
      )
    ) {
      throw new ConflictException(
        'The employee has a later change to the assignment. Review a new movement instead.',
      );
    }
  }

  async createRestoration(
    actor: AuthenticatedUser,
    id: number,
    dto: CreateMovementReturnDto,
  ) {
    const original = await this.findOne(actor, id);
    if (dto.effective_date <= original.effectiveDate)
      throw new BadRequestException(
        'Restoration must follow the original effective date.',
      );
    return this.create(
      actor,
      {
        ...this.restorationFields(original),
        employee_id: original.employeeId,
        movement_type: EmployeeMovementTypeEnum.COMPOSITE,
        title: `Restoration of ${original.movementNo}`,
        reason: dto.reason.trim(),
        effective_date: dto.effective_date,
        case_terms: dto.case_terms,
      },
      id,
    );
  }

  private restorationFields(original: EmployeeMovement) {
    const patch: Partial<CreateEmployeeMovementDto> = {};
    const keys = {
      BRANCH: 'new_branch_id',
      DEPARTMENT: 'new_department_id',
      POSITION: 'new_position_id',
      GRADE: 'new_grade_id',
      COST_CENTER: 'new_cost_center_id',
      REPORTING_MANAGER: 'new_manager_employee_id',
    } as const;
    for (const change of original.changes) {
      const key = keys[change.field as keyof typeof keys];
      if (key) {
        if (change.oldReferenceId === null)
          throw new ConflictException(
            'The source assignment is incomplete. Review an explicit replacement assignment.',
          );
        patch[key] = change.oldReferenceId;
      } else if (change.field === EmployeeMovementFieldEnum.EMPLOYMENT_TYPE) {
        patch.new_employment_type = change.oldValue
          ?.value as EmploymentTypeEnum;
      } else if (change.field === EmployeeMovementFieldEnum.BASE_SALARY) {
        if (change.newValue?.effective_to) continue;
        if (!change.oldValue?.amount || !change.oldValue?.currency)
          throw new ConflictException(
            'The previous salary version cannot be reconstructed.',
          );
        patch.salary_revision = {
          base_salary: this.stringFromMovementValue(change.oldValue.amount),
          currency: this.stringFromMovementValue(change.oldValue.currency),
          salary_structure_code: change.oldValue.salary_structure_code
            ? this.stringFromMovementValue(
                change.oldValue.salary_structure_code,
              )
            : undefined,
          justification: `Restoration of ${original.movementNo}`,
        };
      }
    }
    return patch;
  }

  private async scheduleTemporaryReturn(
    manager: EntityManager,
    movement: EmployeeMovement,
    employee: Employee,
  ) {
    if (!movement.temporaryEndDate || !movement.applicationSnapshot) return;
    const company = movement.companyId;
    const due = addDaysToDateOnly(movement.temporaryEndDate, 1);
    const repository = manager.getRepository(EmployeeMovement);
    let dto: CreateEmployeeMovementDto;
    try {
      const fields = this.restorationFields(movement);
      if (!Object.keys(fields).length) return;
      dto = {
        ...fields,
        employee_id: employee.id,
        movement_type: EmployeeMovementTypeEnum.COMPOSITE,
        title: `Scheduled restoration of ${movement.movementNo}`,
        reason: 'Return approved in the original temporary assignment',
        effective_date: due,
      };
      await this.assertMovementWindow(
        manager,
        company,
        employee.id,
        due,
        null,
        [movement.id],
      );
      await this.validateMovementReferences(
        company,
        employee,
        dto.new_branch_id ?? employee.primary_branch_id,
        dto.new_department_id ?? employee.primary_department_id,
        dto.new_position_id ?? employee.primary_position_id,
        dto,
        manager,
      );
    } catch (error) {
      if (
        !(
          error instanceof BadRequestException ||
          error instanceof ConflictException ||
          error instanceof NotFoundException
        )
      )
        throw error;
      movement.metadata = {
        ...(movement.metadata ?? {}),
        temporary_return_review: error.message,
      };
      await repository.save(movement);
      return;
    }
    const snapshot = movement.applicationSnapshot;
    const child = await repository.save(
      repository.create({
        companyId: company,
        employeeId: employee.id,
        movementNo: await this.allocateMovementNo(company, manager),
        movementType: dto.movement_type,
        title: dto.title,
        reason: dto.reason,
        effectiveDate: due,
        reversesMovementId: movement.id,
        status: EmployeeMovementStatusEnum.SCHEDULED,
        requestedByCompanyUserId: movement.requestedByCompanyUserId,
        approvedByCompanyUserId: movement.approvedByCompanyUserId,
        submittedAt: movement.submittedAt,
        approvedAt: movement.approvedAt,
        currentSnapshot: snapshot,
        proposedSnapshot: this.buildProposedSnapshot(snapshot, dto),
        snapshotHash: this.hashSnapshot(snapshot),
        employeeVersionAtCreation: employee.version,
        employeeAcknowledgementRequired: false,
      }),
    );
    await this.createMovementChanges(child, dto, snapshot, manager);
  }

  private async assertMovementWindow(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    start: string,
    end?: string | null,
    excluded: number[] = [],
  ) {
    const qb = manager
      .getRepository(EmployeeMovement)
      .createQueryBuilder('movement')
      .where(
        'movement.company_id = :companyId AND movement.employee_id = :employeeId',
        { companyId, employeeId },
      )
      .andWhere(
        '(movement.status IN (:...statuses) OR (movement.status = :applied AND movement.temporary_end_date IS NOT NULL))',
        {
          statuses: [
            ...OPEN_EMPLOYEE_MOVEMENT_STATUSES,
            EmployeeMovementStatusEnum.APPLICATION_FAILED,
          ],
          applied: EmployeeMovementStatusEnum.APPLIED,
        },
      )
      .andWhere(
        'movement.effective_date <= :end AND COALESCE(movement.temporary_end_date, movement.effective_date) >= :start',
        { start, end: end ?? start },
      );
    if (excluded.length)
      qb.andWhere('movement.id NOT IN (:...excluded)', { excluded });
    const conflict = await qb.getOne();
    if (conflict && !excluded.includes(conflict.id))
      throw new ConflictException(
        'A movement already occupies part of this effective date window.',
      );
  }

  private daysBetween(from: string, to: string): number {
    const fromDate = new Date(`${from}T00:00:00Z`).getTime();
    const toDate = new Date(`${to}T00:00:00Z`).getTime();
    return Math.round((toDate - fromDate) / (1000 * 60 * 60 * 24));
  }

  private installationPolicy(): MovementPolicyDto {
    return {
      require_management_approval:
        this.configService.get<boolean>(
          'MOVEMENT_REQUIRE_MANAGEMENT_APPROVAL_FOR_PROMOTION',
        ) ?? false,
      allow_backdating:
        this.configService.get<boolean>(
          'MOVEMENT_ALLOW_BACKDATED_APPLICATION',
        ) ?? false,
      max_backdate_days:
        this.configService.get<number>('MOVEMENT_MAX_BACKDATE_DAYS') ?? 30,
    };
  }

  private async resolvePolicy(companyId: number) {
    const saved = await this.policyRepository.findOneBy({
      company_id: companyId,
    });
    const { require_management_approval, allow_backdating, max_backdate_days } =
      saved ?? this.installationPolicy();
    return {
      require_management_approval,
      allow_backdating,
      max_backdate_days,
      source: saved ? 'company' : 'installation',
    };
  }

  getPolicy(actor: AuthenticatedUser) {
    return this.resolvePolicy(this.hrAccessService.ensureActorCompanyId(actor));
  }

  async savePolicy(actor: AuthenticatedUser, policy: MovementPolicyDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.policyRepository.upsert({ ...policy, company_id: companyId }, [
      'company_id',
    ]);
    return this.resolvePolicy(companyId);
  }

  async resetPolicy(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.policyRepository.delete({ company_id: companyId });
    return this.resolvePolicy(companyId);
  }

  private async validateEffectiveDate(
    employee: Employee,
    effectiveDate: string,
    actor: AuthenticatedUser,
  ): Promise<void> {
    if (employee.hire_date && effectiveDate < employee.hire_date) {
      throw new BadRequestException(
        'Movement effective date cannot be before the employee hire date.',
      );
    }

    if (employee.exit_date && effectiveDate > employee.exit_date) {
      throw new BadRequestException(
        'Movement effective date cannot be after the employee exit date.',
      );
    }

    const today = payrollBusinessDate();

    if (effectiveDate < today) {
      const policy = await this.resolvePolicy(employee.company_id);
      if (!policy.allow_backdating) {
        throw new BadRequestException(
          'Backdated employee movements are disabled.',
        );
      }

      if (!actor.permissions.includes('employee_movements:backdate')) {
        throw new ForbiddenException(
          'You do not have permission to create backdated employee movements.',
        );
      }

      const maximumDays = policy.max_backdate_days;

      if (this.daysBetween(effectiveDate, today) > maximumDays) {
        throw new BadRequestException(
          `Movement cannot be backdated by more than ${maximumDays} days.`,
        );
      }
    }
  }

  private async assertNoManagerCycle(
    companyId: number,
    employeeId: number,
    managerEmployeeId: number,
    manager: EntityManager,
  ): Promise<void> {
    if (employeeId === managerEmployeeId) {
      throw new BadRequestException('An employee cannot report to themselves.');
    }

    const result = await manager.query<Array<{ id: number }>>(
      `
      WITH RECURSIVE reporting_chain AS (
        SELECT id, reports_to FROM employees WHERE id = $1
        UNION ALL
        SELECT employee.id, employee.reports_to
        FROM employees employee
        INNER JOIN reporting_chain chain ON employee.id = chain.reports_to
        WHERE chain.reports_to IS NOT NULL
      )
      SELECT id FROM reporting_chain WHERE id = $2 LIMIT 1
      `,
      [managerEmployeeId, employeeId],
    );

    if (result.length) {
      throw new BadRequestException(
        'The manager change would create a reporting-line cycle.',
      );
    }

    const proposedManager = await manager.getRepository(Employee).findOne({
      where: { id: managerEmployeeId, company_id: companyId },
    });

    if (!proposedManager) {
      throw new NotFoundException('Proposed reporting manager was not found.');
    }
  }

  private async validatePositionChange(
    companyId: number,
    employee: Employee,
    branchId: number | null,
    departmentId: number | null,
    positionId: number | null,
    manager: EntityManager,
  ): Promise<Position | null> {
    if (!positionId) {
      return null;
    }

    const position = await manager.getRepository(Position).findOne({
      where: { id: positionId, company_id: companyId, is_active: true },
    });

    if (!position) {
      throw new NotFoundException(
        'Proposed position was not found or is inactive.',
      );
    }

    if (
      departmentId &&
      !(await this.positionAvailabilityService.isPositionAvailableForDepartment(
        companyId,
        position,
        departmentId,
      ))
    ) {
      throw new BadRequestException(
        'The proposed position is not available in the proposed department.',
      );
    }

    if (
      branchId &&
      !(await this.positionAvailabilityService.isPositionAvailableForBranch(
        companyId,
        position,
        branchId,
      ))
    ) {
      throw new BadRequestException(
        'The proposed position is not available in the proposed branch.',
      );
    }

    const usage = await departmentSeatUsage(
      manager,
      companyId,
      position,
      departmentId,
      employee.id,
    );
    const employeeAlreadyThere =
      employee.primary_position_id === positionId &&
      employee.primary_department_id === departmentId;
    if (!employeeAlreadyThere && usage.filled >= usage.headcount) {
      throw new ConflictException(
        `The proposed position has reached its configured headcount of ${usage.headcount} in this department.`,
      );
    }

    return position;
  }

  private async validateMovementReferences(
    companyId: number,
    employee: Employee,
    branchId: number | null,
    departmentId: number | null,
    positionId: number | null,
    dto: CreateEmployeeMovementDto,
    manager: EntityManager,
  ): Promise<void> {
    if (dto.new_branch_id) {
      const branch = await manager.getRepository(Branch).findOne({
        where: { id: dto.new_branch_id, company_id: companyId },
      });
      if (!branch || branch.status === 'inactive') {
        throw new NotFoundException('Proposed branch was not found.');
      }
    }

    if (dto.new_department_id) {
      const department = await manager.getRepository(Department).findOne({
        where: { id: dto.new_department_id, company_id: companyId },
      });
      if (!department || department.status === 'inactive') {
        throw new NotFoundException('Proposed department was not found.');
      }
    }

    await this.validatePositionChange(
      companyId,
      employee,
      branchId,
      departmentId,
      positionId,
      manager,
    );

    if (dto.new_grade_id) {
      const grade = await manager.getRepository(EmployeeGrade).findOne({
        where: { id: dto.new_grade_id, company_id: companyId },
      });
      if (!grade || grade.status === 'inactive') {
        throw new NotFoundException('Proposed grade was not found.');
      }
    }

    if (dto.new_cost_center_id) {
      const costCenter = await manager.getRepository(CostCenter).findOne({
        where: { id: dto.new_cost_center_id, company_id: companyId },
      });
      if (!costCenter) {
        throw new NotFoundException('Proposed cost center was not found.');
      }
    }

    if (dto.new_manager_employee_id) {
      await this.assertNoManagerCycle(
        companyId,
        employee.id,
        dto.new_manager_employee_id,
        manager,
      );
    }
  }

  // ---------------------------------------------------------------------
  // Snapshots
  // ---------------------------------------------------------------------

  private async getCurrentCompensation(
    companyId: number,
    employeeId: number,
    manager: EntityManager,
    date = payrollBusinessDate(),
  ): Promise<EmployeeCompensationVersion | null> {
    return manager
      .getRepository(EmployeeCompensationVersion)
      .createQueryBuilder('salary')
      .where({ companyId, employeeId })
      .andWhere('salary.status IN (:...statuses)', {
        statuses: [
          EmployeeCompensationVersionStatusEnum.ACTIVE,
          EmployeeCompensationVersionStatusEnum.SCHEDULED,
          EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        ],
      })
      .andWhere(
        'salary.effectiveFrom <= :date AND (salary.effectiveTo IS NULL OR salary.effectiveTo >= :date)',
        { date },
      )
      .orderBy('salary.effectiveFrom', 'DESC')
      .addOrderBy('salary.id', 'DESC')
      .getOne();
  }

  private buildCurrentSnapshot(
    employee: Employee,
    compensation: EmployeeCompensationVersion | null,
  ): Record<string, unknown> {
    return {
      branch_id: employee.primary_branch_id,
      department_id: employee.primary_department_id,
      position_id: employee.primary_position_id,
      grade_id: employee.grade_id,
      cost_center_id: employee.cost_center_id,
      reporting_manager_employee_id: employee.reports_to,
      employment_type: employee.employment_type,
      base_salary: compensation?.baseSalary ?? null,
      salary_currency: compensation?.currency ?? null,
      salary_structure_code: compensation?.salaryStructureCode ?? null,
    };
  }

  private buildProposedSnapshot(
    current: Record<string, unknown>,
    dto: CreateEmployeeMovementDto,
  ): Record<string, unknown> {
    return {
      ...current,
      branch_id: dto.new_branch_id ?? current.branch_id,
      department_id: dto.new_department_id ?? current.department_id,
      position_id: dto.new_position_id ?? current.position_id,
      grade_id: dto.new_grade_id ?? current.grade_id,
      cost_center_id: dto.new_cost_center_id ?? current.cost_center_id,
      reporting_manager_employee_id:
        dto.new_manager_employee_id ?? current.reporting_manager_employee_id,
      employment_type: dto.new_employment_type ?? current.employment_type,
      base_salary: dto.salary_revision?.base_salary ?? current.base_salary,
      salary_currency: dto.salary_revision?.currency ?? current.salary_currency,
      salary_structure_code:
        dto.salary_revision?.salary_structure_code ??
        current.salary_structure_code,
    };
  }

  private hashSnapshot(snapshot: Record<string, unknown>): string {
    return createHash('sha256').update(stableStringify(snapshot)).digest('hex');
  }

  /**
   * The active version of a salary structure in effect on a date, with the
   * components of its lines keyed by code. `includeRetired` matches the
   * payroll resolver, which still pays from a retired version in its range.
   */
  private async findEffectiveSalaryStructure(
    companyId: number,
    code: string,
    onDate: string,
    manager: EntityManager,
    includeRetired = false,
  ): Promise<{
    structure: SalaryStructure;
    components: Map<string, SalaryComponent>;
  } | null> {
    const base = {
      companyId,
      code: code.trim().toUpperCase(),
      status: includeRetired
        ? In([
            SalaryStructureStatusEnum.ACTIVE,
            SalaryStructureStatusEnum.RETIRED,
          ])
        : SalaryStructureStatusEnum.ACTIVE,
      effectiveFrom: LessThanOrEqual(onDate),
    };
    const structure = await manager.getRepository(SalaryStructure).findOne({
      where: [
        { ...base, effectiveTo: IsNull() },
        { ...base, effectiveTo: MoreThanOrEqual(onDate) },
      ],
      order: { effectiveFrom: 'DESC', versionNumber: 'DESC' },
    });
    if (!structure) return null;
    const lines = await manager.getRepository(SalaryStructureLine).find({
      where: { companyId, structureId: structure.id },
      relations: { component: true },
    });
    return {
      structure,
      components: new Map(
        lines.map((line) => [line.component.code, line.component]),
      ),
    };
  }

  /**
   * Validates the salary part of a revision: the structure code must have a
   * version in effect on the effective date (ACTIVE for a new code; ACTIVE or
   * RETIRED when keeping the current one, as payroll does), and explicit
   * overrides must match that version's components. `componentOverrides` is
   * undefined when the revision does not set overrides (they then carry over
   * on apply); null or [] clears them. Overrides kept from the saved movement
   * on an edit are trimmed to the target structure instead of rejected.
   */
  private async resolveSalaryRevisionStructure(
    movement: EmployeeMovement,
    revision: MovementCompensationInputDto,
    currentCompensation: EmployeeCompensationVersion | null,
    manager: EntityManager,
    savedOverridesKept = false,
  ): Promise<{
    salaryStructureCode: string | undefined;
    componentOverrides:
      | Record<string, SalaryComponentOverride>
      | null
      | undefined;
  }> {
    const requestedCode =
      revision.salary_structure_code?.trim().toUpperCase() || undefined;
    const targetCode =
      requestedCode ?? currentCompensation?.salaryStructureCode ?? undefined;
    const overrides =
      revision.component_overrides === null ? [] : revision.component_overrides;
    const needsStructure = Boolean(requestedCode) || overrides !== undefined;
    if (!targetCode && !needsStructure) {
      return { salaryStructureCode: undefined, componentOverrides: undefined };
    }
    if (!targetCode) {
      if (!requestedCode && !overrides?.length) {
        // Clearing overrides for an employee without a structure is a no-op.
        return { salaryStructureCode: undefined, componentOverrides: null };
      }
      throw new BadRequestException(
        'Component overrides need a salary structure. Choose one for this revision.',
      );
    }
    const keepsCurrentCode =
      !requestedCode ||
      requestedCode === currentCompensation?.salaryStructureCode;
    const target = await this.findEffectiveSalaryStructure(
      movement.companyId,
      targetCode,
      movement.effectiveDate,
      manager,
      keepsCurrentCode,
    );
    if (!target) {
      throw new BadRequestException(
        `Salary structure ${targetCode} has no ${keepsCurrentCode ? '' : 'active '}version effective on ${movement.effectiveDate}.`,
      );
    }
    const { currency, minimumBasic, maximumBasic } = target.structure;
    const basic = PayrollMoney.toCents(revision.base_salary);
    if (
      currency !== revision.currency.toUpperCase() ||
      (minimumBasic && basic < PayrollMoney.toCents(minimumBasic)) ||
      (maximumBasic && basic > PayrollMoney.toCents(maximumBasic))
    )
      throw new BadRequestException(
        'The salary must use the structure currency and fit its basic salary range.',
      );
    if (overrides === undefined) {
      return {
        salaryStructureCode: requestedCode,
        componentOverrides: undefined,
      };
    }
    const inputs = savedOverridesKept
      ? overrides.filter((item) =>
          target.components.has(item.component_code.trim().toUpperCase()),
        )
      : overrides;
    return {
      salaryStructureCode: requestedCode,
      componentOverrides: normalizeSalaryOverrideInputs(
        inputs,
        target.components,
        targetCode,
      ),
    };
  }

  private async createMovementChanges(
    movement: EmployeeMovement,
    dto: CreateEmployeeMovementDto,
    current: Record<string, unknown>,
    manager: EntityManager,
    savedOverridesKept = false,
  ): Promise<void> {
    const changes: Partial<EmployeeMovementChange>[] = [];

    const code =
      dto.salary_revision?.salary_structure_code ??
      current.salary_structure_code;
    if (
      typeof code === 'string' &&
      (dto.salary_revision ||
        dto.new_position_id ||
        dto.new_grade_id ||
        dto.new_employment_type)
    ) {
      const target = await this.findEffectiveSalaryStructure(
        movement.companyId,
        code,
        movement.effectiveDate,
        manager,
        true,
      );
      if (!target)
        throw new BadRequestException(
          `Salary structure ${code} has no approved version on ${movement.effectiveDate}.`,
        );
      const problem = structureEligibilityProblem(
        target.structure,
        (dto.new_employment_type ??
          current.employment_type) as EmploymentTypeEnum,
        (dto.new_position_id ?? current.position_id ?? null) as number | null,
      );
      if (problem) throw new BadRequestException(problem);
      const amount = dto.salary_revision?.base_salary ?? current.base_salary;
      const currency = dto.salary_revision?.currency ?? current.salary_currency;
      if (typeof amount === 'string' && typeof currency === 'string') {
        const employee = await manager.getRepository(Employee).findOneByOrFail({
          company_id: movement.companyId,
          id: movement.employeeId,
        });
        await assertPayrollGradeSalary(
          manager,
          employee,
          movement.effectiveDate,
          target.structure.salaryGradeId,
          {
            amount,
            currency: currency.toUpperCase(),
            step: dto.salary_revision?.salary_step_number,
          },
          {
            positionId: dto.new_position_id,
            employmentGradeId: dto.new_grade_id,
          },
        );
      }
    }

    if (dto.new_branch_id && dto.new_branch_id !== current.branch_id) {
      changes.push({
        field: EmployeeMovementFieldEnum.BRANCH,
        oldReferenceId: current.branch_id as number | null,
        newReferenceId: dto.new_branch_id,
      });
    }

    if (
      dto.new_department_id &&
      dto.new_department_id !== current.department_id
    ) {
      changes.push({
        field: EmployeeMovementFieldEnum.DEPARTMENT,
        oldReferenceId: current.department_id as number | null,
        newReferenceId: dto.new_department_id,
      });
    }

    if (dto.new_position_id && dto.new_position_id !== current.position_id) {
      changes.push({
        field: EmployeeMovementFieldEnum.POSITION,
        oldReferenceId: current.position_id as number | null,
        newReferenceId: dto.new_position_id,
      });
    }

    if (dto.new_grade_id && dto.new_grade_id !== current.grade_id) {
      changes.push({
        field: EmployeeMovementFieldEnum.GRADE,
        oldReferenceId: current.grade_id as number | null,
        newReferenceId: dto.new_grade_id,
      });
    }

    if (
      dto.new_cost_center_id &&
      dto.new_cost_center_id !== current.cost_center_id
    ) {
      changes.push({
        field: EmployeeMovementFieldEnum.COST_CENTER,
        oldReferenceId: current.cost_center_id as number | null,
        newReferenceId: dto.new_cost_center_id,
      });
    }

    if (
      dto.new_manager_employee_id &&
      dto.new_manager_employee_id !== current.reporting_manager_employee_id
    ) {
      changes.push({
        field: EmployeeMovementFieldEnum.REPORTING_MANAGER,
        oldReferenceId: current.reporting_manager_employee_id as number | null,
        newReferenceId: dto.new_manager_employee_id,
      });
    }

    if (
      dto.new_employment_type &&
      dto.new_employment_type !== current.employment_type
    ) {
      changes.push({
        field: EmployeeMovementFieldEnum.EMPLOYMENT_TYPE,
        oldValue: { value: current.employment_type },
        newValue: { value: dto.new_employment_type },
      });
    }

    if (dto.salary_revision) {
      const currentCompensation = await this.getCurrentCompensation(
        movement.companyId,
        movement.employeeId,
        manager,
        movement.effectiveDate,
      );
      const { salaryStructureCode, componentOverrides } =
        await this.resolveSalaryRevisionStructure(
          movement,
          dto.salary_revision,
          currentCompensation,
          manager,
          savedOverridesKept,
        );
      changes.push({
        field: EmployeeMovementFieldEnum.BASE_SALARY,
        oldValue: {
          amount: current.base_salary,
          currency: current.salary_currency,
          salary_structure_code: current.salary_structure_code,
          component_overrides: currentCompensation?.componentOverrides ?? null,
        },
        newValue: {
          amount: dto.salary_revision.base_salary,
          currency: dto.salary_revision.currency.toUpperCase(),
          salary_structure_code: salaryStructureCode,
          ...(dto.salary_revision.salary_step_number === undefined
            ? {}
            : {
                salary_step_number: dto.salary_revision.salary_step_number,
              }),
          // Present only when the revision sets overrides; null clears them.
          ...(componentOverrides !== undefined
            ? { component_overrides: componentOverrides }
            : {}),
          revision_reference: dto.salary_revision.revision_reference,
          justification: dto.salary_revision.justification,
          effective_to: dto.salary_revision.effective_to ?? null,
        },
      });
    }

    if (!changes.length) {
      throw new BadRequestException(
        'This movement would not change any field from the employee current values.',
      );
    }

    await manager.getRepository(EmployeeMovementChange).save(
      changes.map((change) =>
        manager.getRepository(EmployeeMovementChange).create({
          movementId: movement.id,
          ...change,
        }),
      ),
    );
  }

  private dtoFromMovement(
    movement: EmployeeMovement,
  ): CreateEmployeeMovementDto {
    const dto: CreateEmployeeMovementDto = {
      employee_id: movement.employeeId,
      movement_type: movement.movementType,
      title: movement.title,
      reason: movement.reason,
      effective_date: movement.effectiveDate,
      employee_acknowledgement_required:
        movement.employeeAcknowledgementRequired,
      case_terms: movement.caseTerms ?? undefined,
      metadata: movement.metadata ?? undefined,
    };

    for (const change of movement.changes ?? []) {
      switch (change.field) {
        case EmployeeMovementFieldEnum.BRANCH:
          dto.new_branch_id = change.newReferenceId ?? undefined;
          break;
        case EmployeeMovementFieldEnum.DEPARTMENT:
          dto.new_department_id = change.newReferenceId ?? undefined;
          break;
        case EmployeeMovementFieldEnum.POSITION:
          dto.new_position_id = change.newReferenceId ?? undefined;
          break;
        case EmployeeMovementFieldEnum.GRADE:
          dto.new_grade_id = change.newReferenceId ?? undefined;
          break;
        case EmployeeMovementFieldEnum.COST_CENTER:
          dto.new_cost_center_id = change.newReferenceId ?? undefined;
          break;
        case EmployeeMovementFieldEnum.REPORTING_MANAGER:
          dto.new_manager_employee_id = change.newReferenceId ?? undefined;
          break;
        case EmployeeMovementFieldEnum.EMPLOYMENT_TYPE:
          dto.new_employment_type = change.newValue?.value as
            | EmploymentTypeEnum
            | undefined;
          break;
        case EmployeeMovementFieldEnum.BASE_SALARY:
          dto.salary_revision = {
            base_salary: this.stringFromMovementValue(change.newValue?.amount),
            currency: this.stringFromMovementValue(change.newValue?.currency),
            salary_structure_code:
              typeof change.newValue?.salary_structure_code === 'string'
                ? change.newValue.salary_structure_code
                : undefined,
            ...(Object.prototype.hasOwnProperty.call(
              change.newValue ?? {},
              'salary_step_number',
            )
              ? {
                  salary_step_number: change.newValue?.salary_step_number as
                    | number
                    | null,
                }
              : {}),
            component_overrides: this.overridesFromMovementValue(
              change.newValue,
            ),
            revision_reference:
              typeof change.newValue?.revision_reference === 'string'
                ? change.newValue.revision_reference
                : undefined,
            justification: this.stringFromMovementValue(
              change.newValue?.justification,
            ),
            effective_to:
              typeof change.newValue?.effective_to === 'string'
                ? change.newValue.effective_to
                : undefined,
          };
          break;
      }
    }

    return dto;
  }

  /** Stored override map -> DTO list, so edits re-validate what was saved. */
  private overridesFromMovementValue(
    value: Record<string, unknown> | null | undefined,
  ): MovementSalaryComponentOverrideDto[] | undefined {
    if (
      !value ||
      !Object.prototype.hasOwnProperty.call(value, 'component_overrides')
    ) {
      return undefined;
    }
    const raw = value.component_overrides;
    if (!raw || typeof raw !== 'object') return [];
    return Object.entries(raw as Record<string, SalaryComponentOverride>).map(
      ([code, override]) => ({
        component_code: code,
        ...(override.amount ? { amount: override.amount } : {}),
        ...(override.rate ? { rate: override.rate } : {}),
        ...(override.excluded ? { excluded: true } : {}),
      }),
    );
  }

  private stringFromMovementValue(value: unknown): string {
    if (typeof value === 'string') {
      return value;
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }

    return '';
  }

  /**
   * Saved values fill in what the update leaves out. A salary_revision that
   * omits component_overrides keeps the overrides saved on the movement, so
   * an edit made without the overrides editor cannot silently drop them.
   */
  private mergeUpdateDto(
    movement: EmployeeMovement,
    dto: UpdateEmployeeMovementDto,
  ): { mergedDto: CreateEmployeeMovementDto; savedOverridesKept: boolean } {
    const saved = this.dtoFromMovement(movement);
    const mergedDto: CreateEmployeeMovementDto = { ...saved, ...dto };
    const savedOverrides = saved.salary_revision?.component_overrides;
    if (
      dto.salary_revision &&
      dto.salary_revision.component_overrides === undefined &&
      savedOverrides !== undefined
    ) {
      mergedDto.salary_revision = {
        ...dto.salary_revision,
        component_overrides: savedOverrides,
      };
      return { mergedDto, savedOverridesKept: true };
    }
    return { mergedDto, savedOverridesKept: false };
  }

  private assertMovementCanBeEdited(movement: EmployeeMovement): void {
    if (
      ![
        EmployeeMovementStatusEnum.DRAFT,
        EmployeeMovementStatusEnum.RETURNED_FOR_CORRECTION,
      ].includes(movement.status)
    ) {
      throw new ConflictException(
        'Only draft or returned movements can be edited.',
      );
    }
  }

  private movementHasSalaryChange(
    changes: EmployeeMovementChange[] | undefined,
  ): boolean {
    return (changes ?? []).some(
      (change) => change.field === EmployeeMovementFieldEnum.BASE_SALARY,
    );
  }

  private movementHasSeniorChange(
    movementType: EmployeeMovementTypeEnum,
  ): boolean {
    return (
      movementType === EmployeeMovementTypeEnum.PROMOTION ||
      movementType === EmployeeMovementTypeEnum.DEMOTION
    );
  }

  private async allocateMovementNo(
    companyId: number,
    manager: EntityManager,
  ): Promise<string> {
    const year = new Date().getFullYear();
    const repository = manager.getRepository(EmployeeMovementNumberSequence);

    let sequence = await repository
      .createQueryBuilder('sequence')
      .setLock('pessimistic_write')
      .where('sequence.company_id = :companyId', { companyId })
      .andWhere('sequence.sequence_year = :year', { year })
      .getOne();

    if (!sequence) {
      try {
        sequence = await repository.save(
          repository.create({ companyId, sequenceYear: year, nextNumber: 1 }),
        );
      } catch {
        sequence = await repository
          .createQueryBuilder('sequence')
          .setLock('pessimistic_write')
          .where('sequence.company_id = :companyId', { companyId })
          .andWhere('sequence.sequence_year = :year', { year })
          .getOneOrFail();
      }
    }

    const number = sequence.nextNumber;
    sequence.nextNumber = number + 1;
    await repository.save(sequence);

    return `MOV-${year}-${String(number).padStart(6, '0')}`;
  }

  // ---------------------------------------------------------------------
  // Create
  // ---------------------------------------------------------------------

  private static readonly retryableProgressionStatuses = [
    EmployeeMovementStatusEnum.REJECTED,
    EmployeeMovementStatusEnum.CANCELLED,
  ];

  async salaryProgressions(
    actor: AuthenticatedUser,
    effectiveFrom = payrollBusinessDate(),
    employeeId?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const perms = ['employee_salary:read', 'payroll:profiles-read'];
    if (!hasAnyPermission(actor.permissions, perms))
      throw new ForbiddenException('Employee salary access is required.');
    const date = new Date(`${effectiveFrom}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) ||
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== effectiveFrom ||
      effectiveFrom < payrollBusinessDate()
    )
      throw new BadRequestException(
        'Choose today or a future progression date.',
      );
    const scope = await this.hrAccessService.getAccessibleEmployeeIds(
      narrowActorToPermissions(actor, perms),
    );
    if (
      scope !== null &&
      (scope.length === 0 || (employeeId && !scope.includes(employeeId)))
    )
      return [];
    const manager = this.dataSource.manager;
    const catalog = await loadGradeCatalog(manager, companyId);
    const source = manager
      .getRepository(EmployeeCompensationVersion)
      .createQueryBuilder('salary')
      .innerJoinAndSelect('salary.employee', 'employee')
      .where(
        'salary.companyId = :companyId AND employee.employment_status = :status',
        {
          companyId,
          status: EmploymentStatusEnum.ACTIVE,
        },
      )
      .andWhere('salary.salaryStepNumber IS NOT NULL')
      .andWhere('salary.status IN (:...statuses)', {
        statuses: [
          EmployeeCompensationVersionStatusEnum.ACTIVE,
          EmployeeCompensationVersionStatusEnum.SCHEDULED,
          EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        ],
      })
      .andWhere(
        'salary.effectiveFrom <= :date AND (salary.effectiveTo IS NULL OR salary.effectiveTo >= :date)',
        { date: effectiveFrom },
      )
      .orderBy('salary.employeeId', 'ASC')
      .addOrderBy('salary.effectiveFrom', 'DESC')
      .addOrderBy('salary.id', 'DESC');
    if (employeeId)
      source.andWhere('salary.employeeId = :employeeId', { employeeId });
    if (scope !== null)
      source.andWhere('salary.employeeId IN (:...scope)', { scope });
    const salaries = await source.getMany();
    const movements = salaries.length
      ? await manager.getRepository(EmployeeMovement).find({
          where: {
            companyId,
            salaryProgressionSourceId: In(salaries.map(({ id }) => id)),
          },
          select: { id: true, salaryProgressionSourceId: true, status: true },
          order: { id: 'DESC' },
        })
      : [];
    const latestBySource = new Map<number | null, (typeof movements)[number]>();
    for (const movement of movements) {
      if (!latestBySource.has(movement.salaryProgressionSourceId))
        latestBySource.set(movement.salaryProgressionSourceId, movement);
    }
    const result: {
      employeeId: number;
      employeeNumber: string;
      salaryId: number;
      structureCode: string;
      gradeCode: string;
      currentStep: number;
      nextStep: number;
      amount: string;
      currency: string;
      dueDate: string;
      effectiveFrom: string;
      movementId: number | null;
      movementStatus: string | null;
      canRetry: boolean;
      problem: string | null;
    }[] = [];
    const seen = new Set<number>();
    for (const salary of salaries) {
      if (
        seen.has(salary.employeeId) ||
        !salary.salaryStructureCode ||
        !salary.salaryStepNumber
      )
        continue;
      seen.add(salary.employeeId);
      const structure = await this.findEffectiveSalaryStructure(
        companyId,
        salary.salaryStructureCode,
        effectiveFrom,
        manager,
        true,
      );
      if (!structure) continue;
      const assignment = (
        await loadEmployeeGradeContext(manager, salary.employee, catalog)
      ).on(effectiveFrom, structure.structure.salaryGradeId);
      const grade = assignment.grade;
      const amount = grade?.steps[salary.salaryStepNumber];
      if (
        !grade?.progressionMonths ||
        !amount ||
        grade.id !== salary.salaryStepGradeId
      )
        continue;
      const dueDate = salaryStepDueDate(
        salary.salaryStepSince ?? salary.effectiveFrom,
        grade.progressionMonths,
      );
      if (dueDate > effectiveFrom) continue;
      const existing = latestBySource.get(salary.id);
      const basic = PayrollMoney.toCents(amount);
      const outside =
        (structure.structure.minimumBasic &&
          basic < PayrollMoney.toCents(structure.structure.minimumBasic)) ||
        (structure.structure.maximumBasic &&
          basic > PayrollMoney.toCents(structure.structure.maximumBasic));
      const problem = assignment.conflict
        ? 'Reconcile the position, employment grade and salary structure.'
        : (gradeSalaryProblem(grade, { amount, currency: salary.currency }) ??
          (outside
            ? 'The next step is outside the approved salary structure range.'
            : basic <= PayrollMoney.toCents(salary.baseSalary)
              ? 'Review the approved salary before progressing to the next step.'
              : null));
      result.push({
        employeeId: salary.employeeId,
        employeeNumber: salary.employee.employee_no,
        salaryId: salary.id,
        structureCode: salary.salaryStructureCode,
        gradeCode: grade.code,
        currentStep: salary.salaryStepNumber,
        nextStep: salary.salaryStepNumber + 1,
        amount,
        currency: salary.currency,
        dueDate,
        effectiveFrom,
        movementId: existing?.id ?? null,
        movementStatus: existing?.status ?? null,
        canRetry:
          !!existing &&
          EmployeeMovementsService.retryableProgressionStatuses.includes(
            existing.status,
          ),
        problem,
      });
    }
    return result;
  }

  async prepareSalaryProgression(
    actor: AuthenticatedUser,
    employeeId: number,
    effectiveFrom = payrollBusinessDate(),
    retry = false,
  ) {
    const [proposal] = await this.salaryProgressions(
      actor,
      effectiveFrom,
      employeeId,
    );
    if (!proposal)
      throw new BadRequestException(
        'This employee has no eligible step progression on the selected date.',
      );
    if (proposal.movementId && !(retry && proposal.canRetry))
      return this.findOne(actor, proposal.movementId);
    if (proposal.problem) throw new BadRequestException(proposal.problem);
    const reason = `Salary grade ${proposal.gradeCode} step ${proposal.nextStep} due since ${proposal.dueDate}`;
    return this.create(
      actor,
      {
        employee_id: employeeId,
        effective_date: effectiveFrom,
        movement_type: EmployeeMovementTypeEnum.SALARY_REVISION,
        title: `Salary step ${proposal.currentStep} to ${proposal.nextStep}`,
        reason,
        salary_revision: {
          base_salary: proposal.amount,
          currency: proposal.currency,
          salary_structure_code: proposal.structureCode,
          salary_step_number: proposal.nextStep,
          justification: reason,
        },
      },
      undefined,
      proposal.salaryId,
      retry,
    );
  }

  async create(
    actor: AuthenticatedUser,
    dto: CreateEmployeeMovementDto,
    reversesMovementId?: number,
    progressionSourceId?: number,
    retryProgression = false,
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (
      dto.case_terms?.temporary_end_date &&
      dto.salary_revision &&
      !dto.salary_revision.effective_to
    ) {
      dto = {
        ...dto,
        salary_revision: {
          ...dto.salary_revision,
          effective_to: dto.case_terms.temporary_end_date,
        },
      };
    }
    this.validateFieldsForType(dto);

    return this.dataSource.transaction(async (manager) => {
      const original = reversesMovementId
        ? await this.lockMovement(companyId, reversesMovementId, manager)
        : null;
      if (
        original &&
        (original.status !== EmployeeMovementStatusEnum.APPLIED ||
          original.employeeId !== dto.employee_id)
      ) {
        throw new ConflictException(
          'Only an applied movement for the same employee can be reversed.',
        );
      }
      const employee = await manager
        .getRepository(Employee)
        .createQueryBuilder('employee')
        .setLock('pessimistic_read')
        .where('employee.id = :employeeId', { employeeId: dto.employee_id })
        .andWhere('employee.company_id = :companyId', { companyId })
        .getOne();

      if (!employee) {
        throw new NotFoundException('Employee not found.');
      }

      await this.hrAccessService.assertCanAccessEmployee(actor, employee);
      if (dto.salary_revision) await this.assertSalaryAccess(actor, employee);
      if (progressionSourceId) {
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtext($1), $2::int)',
          ['salary-grade-progression', progressionSourceId],
        );
        const prepared = await manager.getRepository(EmployeeMovement).findOne({
          where: {
            companyId,
            employeeId: employee.id,
            salaryProgressionSourceId: progressionSourceId,
            ...(retryProgression && {
              status: Not(
                In(EmployeeMovementsService.retryableProgressionStatuses),
              ),
            }),
          },
          order: { id: 'DESC' },
        });
        if (prepared) return prepared;
        const source = await this.getCurrentCompensation(
          companyId,
          employee.id,
          manager,
          dto.effective_date,
        );
        if (source?.id !== progressionSourceId)
          throw new ConflictException(
            'An updated salary already applies. Refresh the step progression preview.',
          );
      }

      if (employee.employment_status !== EmploymentStatusEnum.ACTIVE) {
        throw new BadRequestException(
          'Only active employees can have an organizational movement.',
        );
      }

      await this.validateEffectiveDate(employee, dto.effective_date, actor);

      const branchId = dto.new_branch_id ?? employee.primary_branch_id;
      const departmentId =
        dto.new_department_id ?? employee.primary_department_id;
      const positionId = dto.new_position_id ?? employee.primary_position_id;

      await this.validateMovementReferences(
        companyId,
        employee,
        branchId,
        departmentId,
        positionId,
        dto,
        manager,
      );

      await this.assertMovementWindow(
        manager,
        companyId,
        employee.id,
        dto.effective_date,
        dto.case_terms?.temporary_end_date,
        original ? [original.id] : [],
      );

      const currentCompensation = await this.getCurrentCompensation(
        companyId,
        employee.id,
        manager,
      );

      const currentSnapshot = this.buildCurrentSnapshot(
        employee,
        currentCompensation,
      );
      if (original) this.assertRestorable(original, currentSnapshot);
      const proposedSnapshot = this.buildProposedSnapshot(currentSnapshot, dto);

      const movementNo = await this.allocateMovementNo(companyId, manager);

      const movement = await manager.getRepository(EmployeeMovement).save(
        manager.getRepository(EmployeeMovement).create({
          companyId,
          employeeId: employee.id,
          movementNo,
          ...(progressionSourceId && {
            salaryProgressionSourceId: progressionSourceId,
          }),
          movementType: dto.movement_type,
          status: EmployeeMovementStatusEnum.DRAFT,
          title: dto.title.trim(),
          reason: dto.reason.trim(),
          effectiveDate: dto.effective_date,
          temporaryEndDate: dto.case_terms?.temporary_end_date ?? null,
          caseTerms: dto.case_terms ?? null,
          reversesMovementId: original?.id ?? null,
          requestedByCompanyUserId: actor.companyMembershipId ?? null,
          employeeAcknowledgementRequired: Boolean(
            dto.employee_acknowledgement_required ||
            dto.case_terms?.require_pre_effective_acknowledgement,
          ),
          currentSnapshot,
          proposedSnapshot,
          employeeVersionAtCreation: employee.version ?? null,
          snapshotHash: this.hashSnapshot(currentSnapshot),
          metadata: dto.metadata ?? null,
        }),
      );

      await this.createMovementChanges(movement, dto, currentSnapshot, manager);

      return movement;
    });
  }

  // ---------------------------------------------------------------------
  // Retrieval
  // ---------------------------------------------------------------------

  private managerOnly(actor: AuthenticatedUser): boolean {
    return (
      !hasPermission(actor.permissions, 'employee_movements:read') &&
      hasAnyPermission(actor.permissions, [
        'manager_team:read',
        'manager_self_service:read',
        'manager:read',
      ])
    );
  }

  private async visibleEmployeeIds(actor: AuthenticatedUser, team: boolean) {
    const accessible =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (!team && !this.managerOnly(actor)) return accessible;
    const reports = await this.hrAccessService.getReportingEmployeeIds(actor);
    if (accessible === null) return reports;
    const allowed = new Set(accessible);
    return reports.filter((id) => allowed.has(id));
  }

  private async assertMovementAccess(
    actor: AuthenticatedUser,
    movement: EmployeeMovement,
  ) {
    await this.hrAccessService.assertCanAccessEmployee(
      actor,
      movement.employee,
    );
    if (
      this.managerOnly(actor) &&
      !(await this.hrAccessService.getReportingEmployeeIds(actor)).includes(
        movement.employeeId,
      )
    ) {
      throw new ForbiddenException('Movement is outside your reporting team.');
    }
  }

  private teamSummary(movement: EmployeeMovement) {
    const employee = movement.employee;
    return {
      id: movement.id,
      movementNo: movement.movementNo,
      movementType: movement.movementType,
      employeeId: movement.employeeId,
      employee: {
        id: employee.id,
        first_name: employee.first_name,
        last_name: employee.last_name,
        employee_no: employee.employee_no,
      },
      title: this.isSalaryMovement(movement)
        ? 'Salary adjustment'
        : movement.title,
      status: movement.status,
      effectiveDate: movement.effectiveDate,
      appliedAt: movement.appliedAt,
      employeeAcknowledgementRequired: movement.employeeAcknowledgementRequired,
      employeeAcknowledgedAt: movement.employeeAcknowledgedAt,
    };
  }

  private isSalaryMovement(movement: EmployeeMovement) {
    return (
      movement.movementType === EmployeeMovementTypeEnum.SALARY_REVISION ||
      this.movementHasSalaryChange(movement.changes) ||
      movement.metadata?.salary_adjustment === true ||
      movement.currentSnapshot?.base_salary !==
        movement.proposedSnapshot?.base_salary
    );
  }

  private async salaryEmployeeIds(
    actor: AuthenticatedUser,
  ): Promise<number[] | null> {
    const permissions = ['employee_salary:read', 'payroll:profiles-read'];
    return hasAnyPermission(actor.permissions, permissions)
      ? this.hrAccessService.getAccessibleEmployeeIds(
          narrowActorToPermissions(actor, permissions),
        )
      : [];
  }

  private async salaryOverrideEmployeeIds(actor: AuthenticatedUser) {
    const employeeIdsFor = async (permission: string) =>
      actor.companyMembershipId && hasPermission(actor.permissions, permission)
        ? this.hrAccessService.getAccessibleEmployeeIds(
            narrowActorToPermissions(actor, [permission]),
          )
        : [];
    const [all, primary] = await Promise.all([
      employeeIdsFor(SALARY_APPROVAL_OVERRIDE_PERMISSION),
      employeeIdsFor(SALARY_PRIMARY_OVERRIDE_PERMISSION),
    ]);
    return { all, primary };
  }

  private withSalaryOverrides(
    actor: AuthenticatedUser,
    movement: EmployeeMovement,
    overrideEmployeeIds: { all: number[] | null; primary: number[] | null },
  ) {
    const inScope = (ids: number[] | null) =>
      ids === null || ids.includes(movement.employeeId);
    const canOverrideAll = inScope(overrideEmployeeIds.all);
    const canOverridePrimary =
      inScope(overrideEmployeeIds.primary) &&
      movement.requestedByCompanyUserId !== actor.companyMembershipId;
    if (
      (!canOverrideAll && !canOverridePrimary) ||
      this.isOwnMovement(movement, actor)
    )
      return movement;

    const pending =
      movement.status === EmployeeMovementStatusEnum.PENDING_APPROVAL;
    const submitted = movement.status === EmployeeMovementStatusEnum.SUBMITTED;
    if (!pending && !(canOverrideAll && submitted)) return movement;

    const { steps, completed } = this.getApprovalProgress(movement);
    const isSalaryApproval = movement.changes
      ? this.movementHasSalaryChange(movement.changes)
      : steps.includes('FINANCE') ||
        (!Array.isArray(movement.metadata?.approval_steps) &&
          this.isSalaryMovement(movement));
    const currentStep = steps.find((step) => !completed.includes(step));
    if (!isSalaryApproval || !currentStep) return movement;
    if (canOverrideAll) return { ...movement, canOverrideSalaryApproval: true };
    return canOverridePrimary &&
      steps.includes('FINANCE') &&
      currentStep === 'PRIMARY'
      ? { ...movement, canOverrideSalaryPrimary: true }
      : movement;
  }

  private redactMovementSalary(movement: EmployeeMovement) {
    const mask = (snapshot: Record<string, unknown> | undefined) =>
      Object.fromEntries(
        Object.entries(snapshot ?? {}).filter(
          ([key]) => !key.includes('salary'),
        ),
      );
    const salaryMovement = this.isSalaryMovement(movement);
    return {
      ...movement,
      ...(salaryMovement
        ? {
            title: 'Salary adjustment',
            reason: '',
            metadata: null,
            applicationError: null,
          }
        : {}),
      currentSnapshot: mask(movement.currentSnapshot),
      proposedSnapshot: mask(movement.proposedSnapshot),
      ...(movement.changes
        ? {
            changes: movement.changes.filter(
              (change) =>
                change.field !== EmployeeMovementFieldEnum.BASE_SALARY,
            ),
          }
        : {}),
    };
  }

  async visibleMovement(actor: AuthenticatedUser, movement: EmployeeMovement) {
    if (this.managerOnly(actor) && movement.employee)
      return this.teamSummary(movement);
    const [scopedSalaryEmployees, evidenceEmployeeIds] = await Promise.all([
      this.salaryEmployeeIds(actor),
      this.caseEvidenceEmployeeIds(actor),
    ]);
    if (
      scopedSalaryEmployees !== null &&
      !scopedSalaryEmployees.includes(movement.employeeId)
    ) {
      return this.redactCaseEvidence(
        actor,
        this.redactMovementSalary(movement),
        evidenceEmployeeIds,
      );
    }
    const overrideEmployeeIds = await this.salaryOverrideEmployeeIds(actor);
    return this.redactCaseEvidence(
      actor,
      this.withSalaryOverrides(actor, movement, overrideEmployeeIds),
      evidenceEmployeeIds,
    );
  }

  private async caseEvidenceEmployeeIds(actor: AuthenticatedUser) {
    const permissions = [
      'employee_movements:legal-review',
      'employee_movements:appeal-review',
    ];
    return hasAnyPermission(actor.permissions, permissions)
      ? this.hrAccessService.getAccessibleEmployeeIds(
          narrowActorToPermissions(actor, permissions),
        )
      : [];
  }

  private redactCaseEvidence<T extends Partial<EmployeeMovement>>(
    actor: AuthenticatedUser,
    movement: T,
    evidenceEmployeeIds: number[] | null,
  ) {
    if (
      actor.companyMembershipId &&
      actor.companyMembershipId === movement.requestedByCompanyUserId
    )
      return movement;
    if (
      evidenceEmployeeIds === null ||
      (movement.employeeId !== undefined &&
        evidenceEmployeeIds.includes(movement.employeeId))
    )
      return movement;
    if (!movement.caseTerms && !movement.caseDecisions) return movement;
    const { caseTerms, caseDecisions, ...view } = movement;
    return {
      ...view,
      caseTerms: caseTerms
        ? {
            demotion_category: caseTerms.demotion_category,
            require_pre_effective_acknowledgement:
              caseTerms.require_pre_effective_acknowledgement,
          }
        : null,
      caseDecisions:
        caseDecisions?.map(({ action, recorded_at }) => ({
          action,
          recorded_at,
        })) ?? null,
    };
  }

  async findAll(
    actor: AuthenticatedUser,
    query: { employee_id?: number; status?: string; movement_type?: string },
    team = false,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const accessibleEmployeeIds = await this.visibleEmployeeIds(actor, team);

    if (accessibleEmployeeIds !== null) {
      if (query.employee_id) {
        if (!accessibleEmployeeIds.includes(query.employee_id)) {
          return [];
        }
      } else if (accessibleEmployeeIds.length === 0) {
        return [];
      }
    }

    const rows = await this.movementRepository.find({
      where: {
        companyId,
        ...(query.status
          ? { status: query.status as EmployeeMovementStatusEnum }
          : {}),
        ...(query.movement_type
          ? { movementType: query.movement_type as EmployeeMovementTypeEnum }
          : {}),
        ...(query.employee_id
          ? { employeeId: query.employee_id }
          : accessibleEmployeeIds !== null
            ? { employeeId: In(accessibleEmployeeIds) }
            : {}),
      },
      relations: { employee: true },
      order: { createdAt: 'DESC' },
    });
    if (team || this.managerOnly(actor))
      return rows.map((row) => this.teamSummary(row));
    const [scopedSalaryEmployees, overrideEmployeeIds, evidenceEmployeeIds] =
      await Promise.all([
        this.salaryEmployeeIds(actor),
        this.salaryOverrideEmployeeIds(actor),
        this.caseEvidenceEmployeeIds(actor),
      ]);
    return rows.map((row) =>
      this.redactCaseEvidence(
        actor,
        scopedSalaryEmployees === null ||
          scopedSalaryEmployees.includes(row.employeeId)
          ? this.withSalaryOverrides(actor, row, overrideEmployeeIds)
          : this.redactMovementSalary(row),
        evidenceEmployeeIds,
      ),
    );
  }

  async findOne(
    actor: AuthenticatedUser,
    id: number,
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    const movement = await this.movementRepository.findOne({
      where: { id, companyId },
      relations: { employee: true, changes: true },
    });

    if (!movement) {
      throw new NotFoundException('Employee movement not found.');
    }

    await this.assertMovementAccess(actor, movement);

    return movement;
  }

  private async assertSalaryAccess(
    actor: AuthenticatedUser,
    employee: Employee,
  ) {
    const access = ['employee_salary:read', 'payroll:profiles-read'];
    if (!hasAnyPermission(actor.permissions, access))
      throw new ForbiddenException('Employee salary access is required.');
    await this.hrAccessService.assertCanAccessEmployee(
      narrowActorToPermissions(actor, access),
      employee,
    );
  }

  private async salaryAttachmentMovement(actor: AuthenticatedUser, id: number) {
    const movement = await this.findOne(actor, id);
    await this.assertSalaryAccess(actor, movement.employee);
    if (!this.movementHasSalaryChange(movement.changes))
      throw new NotFoundException('Salary adjustment not found.');
    return movement;
  }

  async salaryAttachments(actor: AuthenticatedUser, id: number) {
    const movement = await this.salaryAttachmentMovement(actor, id);
    const documents = await this.hrDocuments.findForEntity(
      movement.companyId,
      DocumentEntityTypeEnum.EMPLOYEE_MOVEMENT,
      id,
    );
    return documents.filter(
      (document) => document.document_type === 'SALARY_ADJUSTMENT_SUPPORT',
    );
  }

  async uploadSalaryAttachment(
    actor: AuthenticatedUser,
    id: number,
    dto: UploadDocumentDto,
  ) {
    const movement = await this.salaryAttachmentMovement(actor, id);
    if (
      movement.requestedByCompanyUserId !== actor.companyMembershipId ||
      ![
        EmployeeMovementStatusEnum.DRAFT,
        EmployeeMovementStatusEnum.RETURNED_FOR_CORRECTION,
      ].includes(movement.status)
    )
      throw new ForbiddenException(
        'Supporting documents can be added by the requester before submission.',
      );
    return this.hrDocuments.upload({
      companyId: movement.companyId,
      entityType: DocumentEntityTypeEnum.EMPLOYEE_MOVEMENT,
      entityId: id,
      module: DocumentModuleEnum.PAYROLL,
      documentTypeCode: 'SALARY_ADJUSTMENT_SUPPORT',
      title: dto.title,
      file: dto.file,
      directorySegments: [
        'payroll',
        String(movement.companyId),
        'adjustments',
        String(id),
      ],
      fileNamePrefix: 'salary-support',
      uploadedByCompanyUserId: actor.companyMembershipId ?? null,
    });
  }

  async downloadSalaryAttachment(
    actor: AuthenticatedUser,
    id: number,
    documentId: number,
  ) {
    const movement = await this.salaryAttachmentMovement(actor, id);
    const document = await this.hrDocuments.findOneForEntityOrFail(
      movement.companyId,
      DocumentEntityTypeEnum.EMPLOYEE_MOVEMENT,
      id,
      documentId,
    );
    if (document.document_type !== 'SALARY_ADJUSTMENT_SUPPORT')
      throw new NotFoundException('Supporting document not found.');
    const file = await this.hrDocuments.readFile(document);
    if (!file)
      throw new NotFoundException('Supporting document file not found.');
    return {
      file,
      mimeType: document.mime_type,
      filename: document.original_file_name,
    };
  }

  async generateLetter(
    actor: AuthenticatedUser,
    movementId: number,
    letterType: EmployeeMovementLetterTypeEnum,
  ): Promise<Document> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    const movement = await this.movementRepository.findOne({
      where: { id: movementId, companyId },
      relations: { employee: true },
    });

    if (!movement) {
      throw new NotFoundException('Employee movement not found.');
    }

    await this.assertMovementAccess(actor, movement);

    if (
      ![
        EmployeeMovementStatusEnum.APPROVED,
        EmployeeMovementStatusEnum.SCHEDULED,
        EmployeeMovementStatusEnum.APPLIED,
      ].includes(movement.status)
    ) {
      throw new ConflictException(
        'Letters can only be generated for approved, scheduled, or applied movements.',
      );
    }

    return this.letterService.generateAndStore(
      companyId,
      movementId,
      letterType,
    );
  }

  async update(
    actor: AuthenticatedUser,
    movementId: number,
    dto: UpdateEmployeeMovementDto,
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    return this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, movementId, manager);
      this.assertMovementCanBeEdited(movement);

      const { mergedDto, savedOverridesKept } = this.mergeUpdateDto(
        movement,
        dto,
      );
      if (
        mergedDto.case_terms?.temporary_end_date &&
        mergedDto.salary_revision &&
        !mergedDto.salary_revision.effective_to
      ) {
        mergedDto.salary_revision = {
          ...mergedDto.salary_revision,
          effective_to: mergedDto.case_terms.temporary_end_date,
        };
      }
      this.validateFieldsForType(mergedDto);
      if (mergedDto.salary_revision)
        await this.assertSalaryAccess(actor, movement.employee);

      const employee = await manager
        .getRepository(Employee)
        .createQueryBuilder('employee')
        .setLock('pessimistic_read')
        .where('employee.id = :employeeId', {
          employeeId: mergedDto.employee_id,
        })
        .andWhere('employee.company_id = :companyId', { companyId })
        .getOne();

      if (!employee) {
        throw new NotFoundException('Employee not found.');
      }

      await this.hrAccessService.assertCanAccessEmployee(actor, employee);

      if (employee.employment_status !== EmploymentStatusEnum.ACTIVE) {
        throw new BadRequestException(
          'Only active employees can have an organizational movement.',
        );
      }

      await this.validateEffectiveDate(
        employee,
        mergedDto.effective_date,
        actor,
      );

      const branchId = mergedDto.new_branch_id ?? employee.primary_branch_id;
      const departmentId =
        mergedDto.new_department_id ?? employee.primary_department_id;
      const positionId =
        mergedDto.new_position_id ?? employee.primary_position_id;

      await this.validateMovementReferences(
        companyId,
        employee,
        branchId,
        departmentId,
        positionId,
        mergedDto,
        manager,
      );

      if (movement.reversesMovementId)
        throw new ConflictException(
          'Cancel and recreate a linked restoration to change its approved source values.',
        );
      await this.assertMovementWindow(
        manager,
        companyId,
        employee.id,
        mergedDto.effective_date,
        mergedDto.case_terms?.temporary_end_date,
        [movement.id],
      );

      const currentCompensation = await this.getCurrentCompensation(
        companyId,
        employee.id,
        manager,
      );
      const currentSnapshot = this.buildCurrentSnapshot(
        employee,
        currentCompensation,
      );
      const proposedSnapshot = this.buildProposedSnapshot(
        currentSnapshot,
        mergedDto,
      );

      movement.employeeId = employee.id;
      movement.movementType = mergedDto.movement_type;
      movement.title = mergedDto.title.trim();
      movement.reason = mergedDto.reason.trim();
      movement.effectiveDate = mergedDto.effective_date;
      movement.temporaryEndDate =
        mergedDto.case_terms?.temporary_end_date ?? null;
      movement.caseTerms = mergedDto.case_terms ?? null;
      if (movement.caseDecisions?.length && actor.companyMembershipId) {
        movement.caseDecisions = [
          ...movement.caseDecisions,
          {
            action: 'TERMS_REVISED',
            recorded_at: new Date().toISOString(),
            company_user_id: actor.companyMembershipId,
            evidence_reference: 'Draft revision',
          },
        ];
      }
      movement.employeeAcknowledgementRequired = Boolean(
        mergedDto.employee_acknowledgement_required ||
        mergedDto.case_terms?.require_pre_effective_acknowledgement,
      );
      movement.currentSnapshot = currentSnapshot;
      movement.proposedSnapshot = proposedSnapshot;
      movement.employeeVersionAtCreation = employee.version ?? null;
      movement.snapshotHash = this.hashSnapshot(currentSnapshot);
      movement.metadata = mergedDto.metadata ?? null;

      const repository = manager.getRepository(EmployeeMovement);
      await repository.save(movement);
      await manager
        .getRepository(EmployeeMovementChange)
        .delete({ movementId });
      await this.createMovementChanges(
        movement,
        mergedDto,
        currentSnapshot,
        manager,
        savedOverridesKept,
      );

      return repository.findOneOrFail({
        where: { id: movement.id, companyId },
        relations: { employee: true, changes: true },
      });
    });
  }

  async remove(
    actor: AuthenticatedUser,
    movementId: number,
  ): Promise<{ message: string }> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    await this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, movementId, manager);
      this.assertMovementCanBeEdited(movement);
      await this.hrAccessService.assertCanAccessEmployee(
        actor,
        movement.employee,
      );
      await manager.getRepository(EmployeeMovement).remove(movement);
    });

    return { message: 'Employee movement deleted.' };
  }

  private async lockMovement(
    companyId: number,
    movementId: number,
    manager: EntityManager,
  ): Promise<EmployeeMovement> {
    const movement = await manager
      .getRepository(EmployeeMovement)
      .createQueryBuilder('movement')
      .setLock('pessimistic_write', undefined, ['movement'])
      .leftJoinAndSelect('movement.changes', 'change')
      .leftJoinAndSelect('movement.employee', 'employee')
      .where('movement.id = :movementId', { movementId })
      .andWhere('movement.company_id = :companyId', { companyId })
      .getOne();

    if (!movement) {
      throw new NotFoundException('Employee movement not found.');
    }

    return movement;
  }

  // ---------------------------------------------------------------------
  // Submit / maker-checker / approve / reject / cancel
  // ---------------------------------------------------------------------

  private isOwnMovement(movement: EmployeeMovement, actor: AuthenticatedUser) {
    return (
      (actor.companyMembershipId != null &&
        movement.employee?.company_user_id === actor.companyMembershipId) ||
      (actor.employeeId != null && movement.employeeId === actor.employeeId)
    );
  }

  private assertMakerChecker(
    movement: EmployeeMovement,
    actor: AuthenticatedUser,
    allowCreator = false,
  ): void {
    if (
      !allowCreator &&
      movement.requestedByCompanyUserId === actor.companyMembershipId
    ) {
      throw new ForbiddenException(
        'The movement creator cannot approve the same movement.',
      );
    }

    if (this.isOwnMovement(movement, actor)) {
      throw new ForbiddenException(
        'An employee cannot approve their own movement.',
      );
    }
  }

  private computeRequiredApprovalSteps(
    movement: EmployeeMovement,
    requireManagement: boolean,
  ): MovementApprovalStep[] {
    const steps: MovementApprovalStep[] = ['PRIMARY'];

    if (this.movementHasSalaryChange(movement.changes)) {
      steps.push('FINANCE');
    }

    if (
      requireManagement &&
      this.movementHasSeniorChange(movement.movementType)
    ) {
      steps.push('MANAGEMENT');
    }

    return steps;
  }

  private getApprovalProgress(movement: EmployeeMovement): {
    steps: MovementApprovalStep[];
    completed: MovementApprovalStep[];
  } {
    const metadata = movement.metadata ?? {};
    const steps = Array.isArray(metadata.approval_steps)
      ? (metadata.approval_steps as MovementApprovalStep[])
      : this.computeRequiredApprovalSteps(
          movement,
          this.installationPolicy().require_management_approval,
        );
    const completed = Array.isArray(metadata.completed_approval_steps)
      ? (metadata.completed_approval_steps as MovementApprovalStep[])
      : [];

    return { steps, completed };
  }

  private async resolveEmployeeRecipient(
    movement: EmployeeMovement,
    manager: EntityManager,
  ) {
    const employee = await manager.getRepository(Employee).findOne({
      where: { id: movement.employeeId },
      relations: { company_user: { user: true } },
    });

    return buildNotificationRecipient(
      (employee?.company_user as unknown as { user?: unknown })?.user as
        | {
            first_name?: string | null;
            last_name?: string | null;
            email?: string | null;
          }
        | null
        | undefined,
      { employeeId: employee?.id ?? null },
    );
  }

  private async findSalaryApprovers(
    movement: EmployeeMovement,
    step: MovementApprovalStep,
    isLastStep: boolean,
    overridePermission?: string,
  ) {
    const primaryPermission =
      overridePermission ?? MOVEMENT_APPROVAL_STEP_PERMISSIONS.PRIMARY;
    const stepPermission =
      overridePermission ?? MOVEMENT_APPROVAL_STEP_PERMISSIONS[step];
    const members =
      await this.companiesService.listActiveMembershipsWithPermission(
        movement.companyId,
        primaryPermission,
      );
    const approvers: {
      membershipId: number;
      name: string;
      recipient: NotificationRecipient | null;
    }[] = [];

    for (const member of members) {
      if (!member.permissions.includes(stepPermission)) continue;

      const actor = narrowActorToPermissions(
        {
          id: member.userId,
          email: member.email,
          scope: 'company',
          userType: 'COMPANY_USER',
          companyId: movement.companyId,
          companyMembershipId: member.membershipId,
          employeeId: member.employeeId ?? undefined,
          permissions: member.permissions,
          roles: member.roles,
          grants: member.grants,
        },
        [primaryPermission],
      );

      try {
        this.assertMakerChecker(
          movement,
          actor,
          overridePermission === SALARY_APPROVAL_OVERRIDE_PERMISSION,
        );
        await this.assertMovementAccess(actor, movement);
        if (isLastStep || overridePermission)
          await this.assertSalaryAccess(actor, movement.employee);
      } catch (error) {
        if (error instanceof ForbiddenException) continue;
        throw error;
      }

      approvers.push({
        membershipId: member.membershipId,
        name: `${member.firstName} ${member.lastName}`.trim(),
        recipient: buildNotificationRecipient(
          {
            email: member.email,
            first_name: member.firstName,
            last_name: member.lastName,
          },
          { companyUserId: member.membershipId },
        ),
      });
    }

    return approvers.sort((a, b) => a.name.localeCompare(b.name));
  }

  private async notifyApprovalRequired(
    movement: EmployeeMovement,
    step: MovementApprovalStep,
    isLastStep = false,
  ) {
    try {
      const approvers = this.movementHasSalaryChange(movement.changes)
        ? await this.findSalaryApprovers(movement, step, isLastStep)
        : null;

      let overrideApprovers =
        approvers?.length === 0
          ? await this.findSalaryApprovers(
              movement,
              step,
              isLastStep,
              SALARY_APPROVAL_OVERRIDE_PERMISSION,
            )
          : [];
      if (
        approvers?.length === 0 &&
        step === 'PRIMARY' &&
        !overrideApprovers.some(({ recipient }) => recipient)
      ) {
        overrideApprovers = await this.findSalaryApprovers(
          movement,
          step,
          isLastStep,
          SALARY_PRIMARY_OVERRIDE_PERMISSION,
        );
      }
      const overrideRecipients = overrideApprovers.flatMap(({ recipient }) =>
        recipient ? [recipient] : [],
      );
      const hrRecipients: NotificationRecipient[] = [];
      if (approvers?.length === 0 && overrideRecipients.length === 0) {
        const hrUsers = await findHrAlertRecipients(
          this.dataSource.manager,
          movement.companyId,
        );
        for (const user of hrUsers) {
          const recipient = buildNotificationRecipient(user, {
            companyUserId: user.id,
          });
          if (recipient) hrRecipients.push(recipient);
        }
        if (hrRecipients.length === 0) {
          this.logger.warn(
            `No HR alert recipient could be reached for movement ${movement.id} at the ${step} approval step`,
          );
        }
      }

      const escalatedToHr = hrRecipients.length > 0;
      const manager =
        escalatedToHr || overrideRecipients.length > 0
          ? null
          : await this.resolveReportingManagerRecipient(movement);
      const recipients = manager
        ? [manager]
        : [...overrideRecipients, ...hrRecipients];
      if (!recipients.length) return;

      const salaryApproval = approvers
        ? {
            step,
            eligibleApproverNames: [...approvers, ...overrideApprovers].map(
              ({ name }) => name,
            ),
            recipientCanApprove:
              overrideRecipients.length > 0 ||
              approvers.some(
                ({ membershipId }) => membershipId === manager?.companyUserId,
              ),
            escalatedToHr,
          }
        : undefined;
      const reviewUrl = salaryApproval
        ? `${this.configService.get<string>('APP_FRONTEND_URL')!.replace(/\/$/, '')}/dashboard/movements/cases`
        : this.buildMovementDashboardUrl(movement);

      this.eventEmitter.emit(
        EmployeeMovementApprovalRequiredEvent.EVENT,
        new EmployeeMovementApprovalRequiredEvent(
          movement.companyId,
          movement.id,
          movement.movementNo,
          movement.movementType,
          `${movement.employee.first_name} ${movement.employee.last_name}`,
          movement.effectiveDate,
          reviewUrl,
          recipients,
          salaryApproval,
        ),
      );
    } catch (error) {
      this.logger.error(
        `Could not prepare the ${step} approval notification for movement ${movement.id}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  private async resolveReportingManagerRecipient(movement: EmployeeMovement) {
    const managerId = movement.employee.reports_to;
    if (!managerId) return null;

    const manager = await this.dataSource.manager
      .getRepository(Employee)
      .findOne({
        where: { id: managerId, company_id: movement.companyId },
        relations: { company_user: { user: true } },
      });
    return buildNotificationRecipient(manager?.company_user?.user, {
      employeeId: manager?.id,
      companyUserId: manager?.company_user_id,
    });
  }

  private buildMovementDashboardUrl(movement: EmployeeMovement): string {
    const appUrl = this.configService.get<string>('APP_FRONTEND_URL')!;
    return `${appUrl}/employee-movements/${movement.id}`;
  }

  async submit(
    actor: AuthenticatedUser,
    movementId: number,
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    const movement = await this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, movementId, manager);
      await this.assertMovementAccess(actor, movement);

      if (
        ![
          EmployeeMovementStatusEnum.DRAFT,
          EmployeeMovementStatusEnum.RETURNED_FOR_CORRECTION,
        ].includes(movement.status)
      ) {
        throw new ConflictException(
          'Only draft or returned movements can be submitted.',
        );
      }

      const policy = await this.resolvePolicy(companyId);
      await this.assertCaseTerms(manager, movement);
      await manager.getRepository(Employee).findOne({
        where: { id: movement.employeeId, company_id: companyId },
        lock: { mode: 'pessimistic_write' },
      });
      await this.assertMovementWindow(
        manager,
        companyId,
        movement.employeeId,
        movement.effectiveDate,
        movement.temporaryEndDate,
        [
          movement.id,
          ...(movement.reversesMovementId ? [movement.reversesMovementId] : []),
        ],
      );
      const steps = this.computeRequiredApprovalSteps(
        movement,
        policy.require_management_approval,
      );

      movement.submittedAt = new Date();
      movement.status = EmployeeMovementStatusEnum.PENDING_APPROVAL;
      movement.metadata = {
        ...(movement.metadata ?? {}),
        approval_steps: steps,
        completed_approval_steps: [],
      };

      await manager.getRepository(EmployeeMovement).save(movement);

      return movement;
    });

    await this.notifyApprovalRequired(movement, 'PRIMARY');
    return movement;
  }

  async cancel(
    actor: AuthenticatedUser,
    movementId: number,
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    return this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, movementId, manager);
      await this.assertMovementAccess(actor, movement);

      if (
        [
          EmployeeMovementStatusEnum.APPLIED,
          EmployeeMovementStatusEnum.CANCELLED,
          EmployeeMovementStatusEnum.REJECTED,
        ].includes(movement.status)
      ) {
        throw new ConflictException(
          'This movement can no longer be cancelled.',
        );
      }

      movement.status = EmployeeMovementStatusEnum.CANCELLED;
      movement.cancelledAt = new Date();

      await manager.getRepository(EmployeeMovement).save(movement);

      return movement;
    });
  }

  async reject(
    actor: AuthenticatedUser,
    movementId: number,
    comments: string,
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    const movement = await this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, movementId, manager);
      await this.assertMovementAccess(actor, movement);
      this.assertMakerChecker(movement, actor);

      if (movement.status !== EmployeeMovementStatusEnum.PENDING_APPROVAL) {
        throw new ConflictException(
          'Only movements pending approval can be rejected.',
        );
      }

      movement.status = EmployeeMovementStatusEnum.REJECTED;
      movement.rejectedAt = new Date();
      movement.metadata = {
        ...(movement.metadata ?? {}),
        rejection_comments: comments,
      };

      await manager.getRepository(EmployeeMovement).save(movement);

      const employeeRecipient = await this.resolveEmployeeRecipient(
        movement,
        manager,
      );

      if (employeeRecipient) {
        this.eventEmitter.emit(
          EmployeeMovementRejectedEvent.EVENT,
          new EmployeeMovementRejectedEvent(
            movement.companyId,
            movement.id,
            movement.movementNo,
            movement.movementType,
            `${movement.employee.first_name} ${movement.employee.last_name}`,
            employeeRecipient.email,
            comments,
            this.buildMovementDashboardUrl(movement),
          ),
        );
      }

      return movement;
    });

    return movement;
  }

  async returnForCorrection(
    actor: AuthenticatedUser,
    movementId: number,
    comments: string,
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    return this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, movementId, manager);
      await this.assertMovementAccess(actor, movement);
      this.assertMakerChecker(movement, actor);

      if (movement.status !== EmployeeMovementStatusEnum.PENDING_APPROVAL) {
        throw new ConflictException(
          'Only movements pending approval can be returned for correction.',
        );
      }

      movement.status = EmployeeMovementStatusEnum.RETURNED_FOR_CORRECTION;
      movement.metadata = {
        ...(movement.metadata ?? {}),
        return_comments: comments,
      };

      await manager.getRepository(EmployeeMovement).save(movement);

      return movement;
    });
  }

  private assertStepApproverAuthorized(
    step: MovementApprovalStep,
    actor: AuthenticatedUser,
  ): void {
    const requiredPermission = MOVEMENT_APPROVAL_STEP_PERMISSIONS[step];

    if (!actor.permissions.includes(requiredPermission)) {
      throw new ForbiddenException(
        `You do not have the required permission (${requiredPermission}) to approve this step of the movement.`,
      );
    }
  }

  async approve(
    actor: AuthenticatedUser,
    movementId: number,
    dto: ApproveEmployeeMovementDto,
    approvalMode?: 'HR_OVERRIDE' | 'HR_FINAL_OVERRIDE',
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const overrideAll = approvalMode === 'HR_FINAL_OVERRIDE';
    const overridePermission = overrideAll
      ? SALARY_APPROVAL_OVERRIDE_PERMISSION
      : approvalMode === 'HR_OVERRIDE'
        ? SALARY_PRIMARY_OVERRIDE_PERMISSION
        : null;
    if (
      overridePermission &&
      (!actor.companyMembershipId ||
        !hasPermission(actor.permissions, overridePermission))
    ) {
      throw new ForbiddenException(
        'You do not have permission to override salary approval.',
      );
    }
    const approvalActor = overridePermission
      ? narrowActorToPermissions(actor, [overridePermission])
      : actor;

    const result = await this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, movementId, manager);
      await this.assertMovementAccess(approvalActor, movement);
      this.assertMakerChecker(movement, actor, overrideAll);

      if (
        movement.status !== EmployeeMovementStatusEnum.PENDING_APPROVAL &&
        !(
          overrideAll &&
          movement.status === EmployeeMovementStatusEnum.SUBMITTED
        )
      ) {
        throw new ConflictException('This movement is not pending approval.');
      }

      const { steps, completed } = this.getApprovalProgress(movement);
      const pendingSteps = steps.filter((step) => !completed.includes(step));
      const [currentStep] = pendingSteps;

      if (!currentStep) {
        throw new ConflictException(
          'All required approval steps have already been completed.',
        );
      }

      const hasSalaryChange = this.movementHasSalaryChange(movement.changes);
      if (overridePermission) {
        if (this.requiresLegalReview(movement))
          throw new ForbiddenException(
            'Regulated compensation changes require independent Finance review.',
          );
        if (!hasSalaryChange) {
          throw new ConflictException(
            'Only salary approvals can be overridden.',
          );
        }
        if (
          !overrideAll &&
          (currentStep !== 'PRIMARY' || !steps.includes('FINANCE'))
        ) {
          throw new ConflictException(
            'Only a pending primary salary approval can be overridden.',
          );
        }
      } else {
        this.assertStepApproverAuthorized(currentStep, actor);
      }

      const approvedSteps = overrideAll ? pendingSteps : [currentStep];
      const remainingSteps = pendingSteps.slice(approvedSteps.length);
      const isFullyApproved = remainingSteps.length === 0;
      if (
        this.currentCaseDecisions(movement).some(
          ({ action, company_user_id }) =>
            action === 'LEGAL_APPROVED' &&
            company_user_id === actor.companyMembershipId,
        )
      ) {
        throw new ForbiddenException(
          'The legal reviewer cannot also approve the movement.',
        );
      }
      if (hasSalaryChange && (overridePermission || isFullyApproved)) {
        await this.assertSalaryAccess(actor, movement.employee);
      }
      const approvalHistory = Array.isArray(
        (movement.metadata ?? {}).approval_history,
      )
        ? ((movement.metadata as { approval_history: unknown[] })
            .approval_history as Record<string, unknown>[])
        : [];
      const approvedAt = new Date();
      if (
        currentStep === 'FINANCE' &&
        this.requiresLegalReview(movement) &&
        approvalHistory.some(
          (decision) =>
            decision.approved_by_company_user_id === actor.companyMembershipId,
        )
      ) {
        throw new ForbiddenException(
          'A different Finance reviewer must approve this compensation change.',
        );
      }

      movement.metadata = {
        ...(movement.metadata ?? {}),
        approval_steps: steps,
        completed_approval_steps: [...completed, ...approvedSteps],
        approval_history: [
          ...approvalHistory,
          ...approvedSteps.map((step) => ({
            step,
            ...(overridePermission ? { approved_via: 'HR_OVERRIDE' } : {}),
            approved_by_company_user_id: actor.companyMembershipId ?? null,
            comments: dto.comments ?? null,
            approved_at: approvedAt.toISOString(),
          })),
        ],
      };

      if (isFullyApproved) {
        if (hasSalaryChange) {
          await lockPayrollLifecycle(manager, companyId);
          await assertSalaryChangeWindow(
            manager,
            companyId,
            movement.employeeId,
            movement.effectiveDate,
          );
        }
        const today = payrollBusinessDate(approvedAt);

        movement.status =
          movement.effectiveDate > today ||
          this.requiresLegalReview(movement) ||
          movement.caseTerms?.require_pre_effective_acknowledgement
            ? EmployeeMovementStatusEnum.SCHEDULED
            : EmployeeMovementStatusEnum.APPROVED;
        movement.approvedAt = approvedAt;
        movement.approvedByCompanyUserId = actor.companyMembershipId ?? null;
      }

      await manager.getRepository(EmployeeMovement).save(movement);

      if (isFullyApproved) {
        const employeeRecipient = await this.resolveEmployeeRecipient(
          movement,
          manager,
        );

        if (employeeRecipient) {
          this.eventEmitter.emit(
            EmployeeMovementApprovedEvent.EVENT,
            new EmployeeMovementApprovedEvent(
              movement.companyId,
              movement.id,
              movement.movementNo,
              movement.movementType,
              `${movement.employee.first_name} ${movement.employee.last_name}`,
              employeeRecipient.email,
              movement.effectiveDate,
              this.buildMovementDashboardUrl(movement),
            ),
          );
        }
      }

      return {
        movement,
        nextStep: remainingSteps[0],
        isLastStep: remainingSteps.length === 1,
      };
    });

    const { movement, nextStep, isLastStep } = result;
    if (nextStep && this.movementHasSalaryChange(movement.changes)) {
      await this.notifyApprovalRequired(movement, nextStep, isLastStep);
    }
    return movement;
  }

  // ---------------------------------------------------------------------
  // Apply
  // ---------------------------------------------------------------------

  private async assertMovementStillApplicable(
    movement: EmployeeMovement,
    employee: Employee,
    manager: EntityManager,
  ): Promise<void> {
    const currentCompensation = await this.getCurrentCompensation(
      movement.companyId,
      employee.id,
      manager,
    );
    const currentSnapshot = this.buildCurrentSnapshot(
      employee,
      currentCompensation,
    );
    const currentHash = this.hashSnapshot(currentSnapshot);

    if (currentHash !== movement.snapshotHash) {
      const affectedFields = new Set(
        (movement.changes ?? []).map((change) => change.field),
      );

      const structuralKeys: Array<[EmployeeMovementFieldEnum, string]> = [
        [EmployeeMovementFieldEnum.BRANCH, 'branch_id'],
        [EmployeeMovementFieldEnum.DEPARTMENT, 'department_id'],
        [EmployeeMovementFieldEnum.POSITION, 'position_id'],
        [EmployeeMovementFieldEnum.GRADE, 'grade_id'],
        [EmployeeMovementFieldEnum.COST_CENTER, 'cost_center_id'],
        [
          EmployeeMovementFieldEnum.REPORTING_MANAGER,
          'reporting_manager_employee_id',
        ],
        [EmployeeMovementFieldEnum.EMPLOYMENT_TYPE, 'employment_type'],
      ];

      const conflicts = structuralKeys
        .filter(([field]) => affectedFields.has(field))
        .filter(
          ([, key]) => movement.currentSnapshot[key] !== currentSnapshot[key],
        )
        .map(([field]) => field);

      if (conflicts.length) {
        throw new ConflictException({
          message: 'Employee data changed after this movement was submitted.',
          conflicting_fields: conflicts,
          current_snapshot: currentSnapshot,
          submitted_snapshot: movement.currentSnapshot,
        });
      }
    }
  }

  private previousDate(effectiveDate: string): string {
    return addDaysToDateOnly(effectiveDate, -1);
  }

  private async applyBranchChange(
    movement: EmployeeMovement,
    employee: Employee,
    branchId: number,
    manager: EntityManager,
  ): Promise<void> {
    const endDate = this.previousDate(movement.effectiveDate);

    await manager
      .getRepository(EmployeeBranchAssignment)
      .createQueryBuilder()
      .update(EmployeeBranchAssignment)
      .set({
        effective_to: endDate,
        status: EmployeeAssignmentHistoryStatusEnum.ENDED,
        ended_by_company_user_id: movement.approvedByCompanyUserId,
      })
      .where('company_id = :companyId', { companyId: movement.companyId })
      .andWhere('employee_id = :employeeId', { employeeId: employee.id })
      .andWhere('status = :status', {
        status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      })
      .execute();

    await manager.getRepository(EmployeeBranchAssignment).save({
      company_id: movement.companyId,
      employee_id: employee.id,
      branch_id: branchId,
      effective_from: movement.effectiveDate,
      effective_to: null,
      status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      assignment_reason: movement.reason,
      assigned_by_company_user_id: movement.approvedByCompanyUserId,
      ended_by_company_user_id: null,
    });

    employee.primary_branch_id = branchId;
  }

  private async applyDepartmentChange(
    movement: EmployeeMovement,
    employee: Employee,
    departmentId: number,
    manager: EntityManager,
  ): Promise<void> {
    const endDate = this.previousDate(movement.effectiveDate);

    await manager
      .getRepository(EmployeeDepartmentAssignmentHistory)
      .createQueryBuilder()
      .update(EmployeeDepartmentAssignmentHistory)
      .set({
        effective_to: endDate,
        status: EmployeeAssignmentHistoryStatusEnum.ENDED,
        ended_by_company_user_id: movement.approvedByCompanyUserId,
      })
      .where('company_id = :companyId', { companyId: movement.companyId })
      .andWhere('employee_id = :employeeId', { employeeId: employee.id })
      .andWhere('status = :status', {
        status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      })
      .execute();

    await manager.getRepository(EmployeeDepartmentAssignmentHistory).save({
      company_id: movement.companyId,
      employee_id: employee.id,
      department_id: departmentId,
      is_primary: true,
      effective_from: movement.effectiveDate,
      effective_to: null,
      status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      assignment_reason: movement.reason,
      assigned_by_company_user_id: movement.approvedByCompanyUserId,
      ended_by_company_user_id: null,
    });

    const projectionRepository = manager.getRepository(EmployeeDepartment);
    await projectionRepository.update(
      { employee_id: employee.id, is_primary: true },
      { is_primary: false },
    );

    let projection = await projectionRepository.findOne({
      where: { employee_id: employee.id, department_id: departmentId },
    });

    if (!projection) {
      projection = projectionRepository.create({
        employee_id: employee.id,
        department_id: departmentId,
        is_primary: true,
      });
    } else {
      projection.is_primary = true;
    }

    await projectionRepository.save(projection);

    employee.primary_department_id = departmentId;
  }

  private async applyPrimaryPositionChange(
    movement: EmployeeMovement,
    employee: Employee,
    positionId: number,
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(EmployeePosition);
    const endDate = this.previousDate(movement.effectiveDate);

    if (employee.primary_position_id !== positionId) {
      const position = await manager
        .getRepository(Position)
        .createQueryBuilder('position')
        .setLock('pessimistic_write')
        .where('position.id = :positionId', { positionId })
        .getOne();

      if (position) {
        const usage = await departmentSeatUsage(
          manager,
          movement.companyId,
          position,
          employee.primary_department_id,
          employee.id,
        );
        if (usage.filled >= usage.headcount) {
          throw new ConflictException(
            `The proposed position has reached its configured headcount of ${usage.headcount} in this department.`,
          );
        }
      }
    }

    await repository
      .createQueryBuilder()
      .update(EmployeePosition)
      .set({
        is_primary: false,
        end_date: endDate,
        status: EmployeePositionStatusEnum.COMPLETED,
        ended_by_company_user_id: movement.approvedByCompanyUserId,
      })
      .where('company_id = :companyId', { companyId: movement.companyId })
      .andWhere('employee_id = :employeeId', { employeeId: employee.id })
      .andWhere('is_primary = true')
      .andWhere('status = :status', {
        status: EmployeePositionStatusEnum.ACTIVE,
      })
      .execute();

    await repository.save({
      company_id: movement.companyId,
      employee_id: employee.id,
      position_id: positionId,
      is_primary: true,
      start_date: movement.effectiveDate,
      end_date: null,
      assignment_type: EmployeePositionAssignmentTypeEnum.PRIMARY,
      status: EmployeePositionStatusEnum.ACTIVE,
      notes: movement.reason,
      assignment_reason: movement.reason,
      assigned_by_company_user_id: movement.approvedByCompanyUserId,
      ended_by_company_user_id: null,
    });

    employee.primary_position_id = positionId;
  }

  private async applyManagerChange(
    movement: EmployeeMovement,
    employee: Employee,
    managerEmployeeId: number,
    manager: EntityManager,
  ): Promise<void> {
    await this.assertNoManagerCycle(
      movement.companyId,
      employee.id,
      managerEmployeeId,
      manager,
    );

    const endDate = this.previousDate(movement.effectiveDate);
    const repository = manager.getRepository(EmployeeReportingLine);

    await repository
      .createQueryBuilder()
      .update(EmployeeReportingLine)
      .set({
        effective_to: endDate,
        status: EmployeeAssignmentHistoryStatusEnum.ENDED,
        ended_by_company_user_id: movement.approvedByCompanyUserId,
      })
      .where('company_id = :companyId', { companyId: movement.companyId })
      .andWhere('employee_id = :employeeId', { employeeId: employee.id })
      .andWhere('status = :status', {
        status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      })
      .execute();

    await repository.save({
      company_id: movement.companyId,
      employee_id: employee.id,
      manager_employee_id: managerEmployeeId,
      effective_from: movement.effectiveDate,
      effective_to: null,
      status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      assignment_reason: movement.reason,
      assigned_by_company_user_id: movement.approvedByCompanyUserId,
      ended_by_company_user_id: null,
    });

    employee.reports_to = managerEmployeeId;
  }

  private async applyGradeChange(
    movement: EmployeeMovement,
    employee: Employee,
    gradeId: number,
    manager: EntityManager,
  ): Promise<void> {
    const endDate = this.previousDate(movement.effectiveDate);
    const repository = manager.getRepository(EmployeeGradeHistory);

    await repository
      .createQueryBuilder()
      .update(EmployeeGradeHistory)
      .set({
        effective_to: endDate,
        status: EmployeeAssignmentHistoryStatusEnum.ENDED,
        ended_by_company_user_id: movement.approvedByCompanyUserId,
      })
      .where('company_id = :companyId', { companyId: movement.companyId })
      .andWhere('employee_id = :employeeId', { employeeId: employee.id })
      .andWhere('status = :status', {
        status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      })
      .execute();

    await repository.save({
      company_id: movement.companyId,
      employee_id: employee.id,
      grade_id: gradeId,
      effective_from: movement.effectiveDate,
      effective_to: null,
      status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      source_type: SOURCE_TYPE,
      source_id: movement.id,
      assignment_reason: movement.reason,
      assigned_by_company_user_id: movement.approvedByCompanyUserId,
      ended_by_company_user_id: null,
    });

    employee.grade_id = gradeId;
  }

  private async applyCostCenterChange(
    movement: EmployeeMovement,
    employee: Employee,
    costCenterId: number,
    manager: EntityManager,
  ): Promise<void> {
    const endDate = this.previousDate(movement.effectiveDate);
    const repository = manager.getRepository(EmployeeCostCenterHistory);

    await repository
      .createQueryBuilder()
      .update(EmployeeCostCenterHistory)
      .set({
        effective_to: endDate,
        status: EmployeeAssignmentHistoryStatusEnum.ENDED,
        ended_by_company_user_id: movement.approvedByCompanyUserId,
      })
      .where('company_id = :companyId', { companyId: movement.companyId })
      .andWhere('employee_id = :employeeId', { employeeId: employee.id })
      .andWhere('status = :status', {
        status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      })
      .execute();

    await repository.save({
      company_id: movement.companyId,
      employee_id: employee.id,
      cost_center_id: costCenterId,
      effective_from: movement.effectiveDate,
      effective_to: null,
      status: EmployeeAssignmentHistoryStatusEnum.ACTIVE,
      source_type: SOURCE_TYPE,
      source_id: movement.id,
      assignment_reason: movement.reason,
      assigned_by_company_user_id: movement.approvedByCompanyUserId,
      ended_by_company_user_id: null,
    });

    employee.cost_center_id = costCenterId;
  }

  private async applySalaryRevision(
    movement: EmployeeMovement,
    employee: Employee,
    change: EmployeeMovementChange,
    manager: EntityManager,
  ): Promise<void> {
    const value = change.newValue as {
      amount: string;
      currency: string;
      salary_structure_code?: string;
      salary_step_number?: number | null;
      component_overrides?: Record<string, SalaryComponentOverride> | null;
      revision_reference?: string;
      justification: string;
      effective_to?: string | null;
    };

    const repository = manager.getRepository(EmployeeCompensationVersion);

    const approved = [
      EmployeeCompensationVersionStatusEnum.ACTIVE,
      EmployeeCompensationVersionStatusEnum.SCHEDULED,
      EmployeeCompensationVersionStatusEnum.SUPERSEDED,
    ];
    const current = await repository
      .createQueryBuilder('version')
      .setLock('pessimistic_write')
      .where(
        'version.companyId = :companyId AND version.employeeId = :employeeId',
        { companyId: movement.companyId, employeeId: employee.id },
      )
      .andWhere('version.status IN (:...approved)', { approved })
      .andWhere(
        'version.effectiveFrom <= :date AND (version.effectiveTo IS NULL OR version.effectiveTo >= :date)',
        { date: movement.effectiveDate },
      )
      .orderBy('version.effectiveFrom', 'DESC')
      .addOrderBy('version.id', 'DESC')
      .getOne();
    const next = await repository.findOne({
      where: {
        companyId: movement.companyId,
        employeeId: employee.id,
        effectiveFrom: MoreThan(movement.effectiveDate),
        status: In(approved),
      },
      order: { effectiveFrom: 'ASC', id: 'DESC' },
    });
    const previousEnd = current?.effectiveTo;
    const nextBoundary = next ? this.previousDate(next.effectiveFrom) : null;
    const effectiveTo =
      previousEnd && (!nextBoundary || previousEnd < nextBoundary)
        ? previousEnd
        : nextBoundary;
    const temporaryEnd = value.effective_to ?? null;
    if (
      temporaryEnd &&
      (!current || (effectiveTo && temporaryEnd > effectiveTo))
    )
      throw new ConflictException(
        'A temporary salary requires an approved salary to restore and cannot overlap another salary version.',
      );

    if (current) {
      if (current.effectiveFrom === movement.effectiveDate) {
        current.status = EmployeeCompensationVersionStatusEnum.CANCELLED;
      } else {
        current.status = EmployeeCompensationVersionStatusEnum.SUPERSEDED;
        current.effectiveTo = this.previousDate(movement.effectiveDate);
      }
      await repository.save(current);
    }

    // A revision without a structure code keeps the current structure.
    const salaryStructureCode =
      value.salary_structure_code?.trim().toUpperCase() ||
      current?.salaryStructureCode ||
      null;
    const step =
      value.salary_step_number !== undefined
        ? value.salary_step_number
        : current &&
            PayrollMoney.toCents(current.baseSalary) ===
              PayrollMoney.toCents(value.amount)
          ? current.salaryStepNumber
          : null;
    const target = salaryStructureCode
      ? await this.findEffectiveSalaryStructure(
          movement.companyId,
          salaryStructureCode,
          movement.effectiveDate,
          manager,
          true,
        )
      : null;
    const grade =
      target || step
        ? await assertPayrollGradeSalary(
            manager,
            employee,
            movement.effectiveDate,
            target?.structure.salaryGradeId ?? null,
            {
              amount: value.amount,
              currency: value.currency.toUpperCase(),
              step,
            },
            {
              positionId: employee.primary_position_id,
              employmentGradeId: employee.grade_id,
            },
          )
        : null;
    const stepSince =
      step &&
      current?.salaryStepNumber === step &&
      current.salaryStepGradeId === grade?.id
        ? (current.salaryStepSince ?? movement.effectiveDate)
        : movement.effectiveDate;
    // Overrides set on the revision win; otherwise the current ones carry
    // over. Either way only components in the target structure are kept, so a
    // structure switch preserves custom amounts for shared components.
    const sourceOverrides = Object.prototype.hasOwnProperty.call(
      value,
      'component_overrides',
    )
      ? (value.component_overrides ?? null)
      : (current?.componentOverrides ?? null);
    let componentOverrides: Record<string, SalaryComponentOverride> | null =
      null;
    if (sourceOverrides && salaryStructureCode) {
      componentOverrides = target
        ? fitSalaryOverridesToStructure(sourceOverrides, target.components)
        : sourceOverrides;
    }

    const revision = repository.create({
      companyId: movement.companyId,
      employeeId: employee.id,
      movementId: movement.id,
      baseSalary: value.amount,
      currency: value.currency.toUpperCase(),
      salaryStructureCode,
      salaryStepNumber: step ?? null,
      salaryStepGradeId: step ? grade!.id : null,
      salaryStepSince: step ? stepSince : null,
      componentOverrides,
      payFrequency: current?.payFrequency ?? 'MONTHLY',
      effectiveFrom: movement.effectiveDate,
      effectiveTo: temporaryEnd ?? effectiveTo,
      status:
        (temporaryEnd ?? effectiveTo) &&
        (temporaryEnd ?? effectiveTo)! < payrollBusinessDate()
          ? EmployeeCompensationVersionStatusEnum.SUPERSEDED
          : EmployeeCompensationVersionStatusEnum.ACTIVE,
      revisionReference: value.revision_reference ?? null,
      justification: value.justification,
      approvedByCompanyUserId: movement.approvedByCompanyUserId,
      createdByCompanyUserId: movement.requestedByCompanyUserId,
      payrollSyncStatus: 'READY',
    });
    revision.salarySnapshot = await this.salaryService.snapshot(
      manager,
      revision,
    );
    await repository.save(revision);
    await this.adjustmentJobs?.enqueueApprovedCompensation(manager, revision);

    if (
      temporaryEnd &&
      current &&
      (!effectiveTo || temporaryEnd < effectiveTo)
    ) {
      const restored = repository.create({
        companyId: movement.companyId,
        employeeId: employee.id,
        movementId: movement.id,
        baseSalary: current.baseSalary,
        currency: current.currency,
        salaryStructureCode: current.salaryStructureCode,
        salaryStepNumber: current.salaryStepNumber,
        salaryStepGradeId: current.salaryStepGradeId,
        salaryStepSince: current.salaryStepSince,
        componentOverrides: current.componentOverrides,
        payFrequency: current.payFrequency,
        effectiveFrom: addDaysToDateOnly(temporaryEnd, 1),
        effectiveTo,
        status: EmployeeCompensationVersionStatusEnum.SCHEDULED,
        justification: 'Restore previous salary after temporary adjustment',
        revisionReference: revision.revisionReference,
        approvedByCompanyUserId: movement.approvedByCompanyUserId,
        createdByCompanyUserId: movement.requestedByCompanyUserId,
        payrollSyncStatus: 'READY',
      });
      restored.salarySnapshot = await this.salaryService.snapshot(
        manager,
        restored,
      );
      await repository.save(restored);
    }
  }

  private async applyStructuralChanges(
    movement: EmployeeMovement,
    employee: Employee,
    manager: EntityManager,
  ): Promise<void> {
    const relevant = (movement.changes ?? []).filter(
      ({ field }) =>
        field === EmployeeMovementFieldEnum.POSITION ||
        field === EmployeeMovementFieldEnum.GRADE ||
        field === EmployeeMovementFieldEnum.EMPLOYMENT_TYPE ||
        field === EmployeeMovementFieldEnum.BASE_SALARY,
    );
    if (relevant.length) {
      const salary = relevant.find(
        ({ field }) => field === EmployeeMovementFieldEnum.BASE_SALARY,
      );
      const existing = await this.getCurrentCompensation(
        movement.companyId,
        employee.id,
        manager,
        movement.effectiveDate,
      );
      const code =
        typeof salary?.newValue?.salary_structure_code === 'string'
          ? salary.newValue.salary_structure_code
          : existing?.salaryStructureCode;
      if (code) {
        const target = await this.findEffectiveSalaryStructure(
          movement.companyId,
          code,
          movement.effectiveDate,
          manager,
          true,
        );
        if (!target)
          throw new BadRequestException(
            `Salary structure ${code} has no approved version on ${movement.effectiveDate}.`,
          );
        const position = relevant.find(
          ({ field }) => field === EmployeeMovementFieldEnum.POSITION,
        );
        const type = relevant.find(
          ({ field }) => field === EmployeeMovementFieldEnum.EMPLOYMENT_TYPE,
        );
        const problem = structureEligibilityProblem(
          target.structure,
          (type?.newValue?.value ??
            employee.employment_type) as EmploymentTypeEnum,
          position?.newReferenceId ?? employee.primary_position_id,
        );
        if (problem) throw new BadRequestException(problem);
        const employmentGrade = relevant.find(
          ({ field }) => field === EmployeeMovementFieldEnum.GRADE,
        );
        if (!salary && existing) {
          const grade = await assertPayrollGradeSalary(
            manager,
            employee,
            movement.effectiveDate,
            target.structure.salaryGradeId,
            { amount: existing.baseSalary, currency: existing.currency },
            {
              positionId: position?.newReferenceId ?? undefined,
              employmentGradeId: employmentGrade?.newReferenceId ?? undefined,
            },
          );
          if (
            existing.salaryStepNumber &&
            (grade?.id !== existing.salaryStepGradeId ||
              !grade.steps[existing.salaryStepNumber - 1])
          )
            throw new BadRequestException(
              'Include a salary revision assigning a valid step for the new grade.',
            );
        }
      }
    }
    for (const change of movement.changes ?? []) {
      switch (change.field) {
        case EmployeeMovementFieldEnum.BRANCH:
          await this.applyBranchChange(
            movement,
            employee,
            change.newReferenceId as number,
            manager,
          );
          break;
        case EmployeeMovementFieldEnum.DEPARTMENT:
          await this.applyDepartmentChange(
            movement,
            employee,
            change.newReferenceId as number,
            manager,
          );
          break;
        case EmployeeMovementFieldEnum.POSITION:
          await this.applyPrimaryPositionChange(
            movement,
            employee,
            change.newReferenceId as number,
            manager,
          );
          break;
        case EmployeeMovementFieldEnum.REPORTING_MANAGER:
          await this.applyManagerChange(
            movement,
            employee,
            change.newReferenceId as number,
            manager,
          );
          break;
        case EmployeeMovementFieldEnum.GRADE:
          await this.applyGradeChange(
            movement,
            employee,
            change.newReferenceId as number,
            manager,
          );
          break;
        case EmployeeMovementFieldEnum.COST_CENTER:
          await this.applyCostCenterChange(
            movement,
            employee,
            change.newReferenceId as number,
            manager,
          );
          break;
        case EmployeeMovementFieldEnum.EMPLOYMENT_TYPE: {
          const value = change.newValue as { value: EmploymentTypeEnum };
          employee.employment_type = value.value;
          break;
        }
        case EmployeeMovementFieldEnum.BASE_SALARY:
          await this.applySalaryRevision(movement, employee, change, manager);
          break;
      }
    }

    await manager.getRepository(Employee).save(employee);
  }

  async apply(
    actor: AuthenticatedUser,
    movementId: number,
  ): Promise<EmployeeMovement> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);

    return this.applyMovementById(companyId, movementId, actor);
  }

  async applyScheduled(
    companyId: number,
    movementId: number,
  ): Promise<EmployeeMovement> {
    return this.applyMovementById(companyId, movementId);
  }

  private async applyMovementById(
    companyId: number,
    movementId: number,
    actor?: AuthenticatedUser,
  ): Promise<EmployeeMovement> {
    let attempted = false;
    try {
      return await this.dataSource.transaction(
        'SERIALIZABLE',
        async (manager) => {
          const movement = await this.lockMovement(
            companyId,
            movementId,
            manager,
          );

          if (actor) await this.assertMovementAccess(actor, movement);
          if (
            movement.status === EmployeeMovementStatusEnum.APPLIED ||
            movement.appliedAt
          ) {
            return movement;
          }

          const allowedStatuses = [
            EmployeeMovementStatusEnum.APPROVED,
            EmployeeMovementStatusEnum.SCHEDULED,
            EmployeeMovementStatusEnum.APPLICATION_FAILED,
          ];

          if (!allowedStatuses.includes(movement.status)) {
            throw new ConflictException(
              'Movement is not ready for application.',
            );
          }

          if (movement.effectiveDate > payrollBusinessDate()) {
            throw new BadRequestException(
              'Movement effective date has not been reached yet.',
            );
          }

          await this.assertCaseTerms(manager, movement);
          const decisions = this.currentCaseDecisions(movement);
          if (
            this.requiresLegalReview(movement) &&
            !decisions.some(({ action }) => action === 'LEGAL_APPROVED')
          ) {
            throw new ConflictException(
              'Independent legal review is required before applying this movement.',
            );
          }
          const lastAppeal = decisions
            .filter(({ action }) => action.startsWith('APPEAL_'))
            .at(-1);
          if (lastAppeal && lastAppeal.action !== 'APPEAL_DISMISSED')
            throw new ConflictException(
              'An appeal prevents this employment change from taking effect.',
            );
          if (
            movement.caseTerms?.require_pre_effective_acknowledgement &&
            !movement.employeeAcknowledgedAt
          ) {
            throw new ConflictException(
              'Employee acknowledgment is required before application.',
            );
          }

          attempted = true;
          if (this.movementHasSalaryChange(movement.changes)) {
            if (actor) await this.assertSalaryAccess(actor, movement.employee);
            await lockPayrollLifecycle(manager, companyId);
            await assertSalaryChangeWindow(
              manager,
              companyId,
              movement.employeeId,
              movement.effectiveDate,
              movement.approvedAt ?? new Date(),
            );
          }
          const employee = await manager
            .getRepository(Employee)
            .createQueryBuilder('employee')
            .setLock('pessimistic_write')
            .where('employee.id = :employeeId', {
              employeeId: movement.employeeId,
            })
            .andWhere('employee.company_id = :companyId', { companyId })
            .getOneOrFail();

          await this.assertMovementStillApplicable(movement, employee, manager);
          if (movement.reversesMovementId) {
            const original = await manager
              .getRepository(EmployeeMovement)
              .findOneOrFail({
                where: {
                  id: movement.reversesMovementId,
                  companyId,
                  employeeId: employee.id,
                  status: EmployeeMovementStatusEnum.APPLIED,
                },
                relations: { changes: true },
              });
            const current = this.buildCurrentSnapshot(
              employee,
              await this.getCurrentCompensation(
                companyId,
                employee.id,
                manager,
              ),
            );
            this.assertRestorable(original, current);
            const restore = this.dtoFromMovement(movement);
            await this.validateMovementReferences(
              companyId,
              employee,
              restore.new_branch_id ?? employee.primary_branch_id,
              restore.new_department_id ?? employee.primary_department_id,
              restore.new_position_id ?? employee.primary_position_id,
              restore,
              manager,
            );
          }

          movement.status = EmployeeMovementStatusEnum.APPLYING;
          movement.applicationAttemptCount += 1;
          movement.applicationError = null;

          await manager.getRepository(EmployeeMovement).save(movement);

          await manager.query(
            "SELECT set_config('hrms.workforce_effective_date', $1, true)",
            [movement.effectiveDate],
          );
          await this.applyStructuralChanges(movement, employee, manager);
          await this.createMovementOperations(movement, manager);
          await this.processImmediateOperations(movement, manager);
          await manager.query(
            "SELECT set_config('hrms.workforce_effective_date', '', true)",
          );

          const finalCompensation = await this.getCurrentCompensation(
            companyId,
            employee.id,
            manager,
          );

          movement.status = EmployeeMovementStatusEnum.APPLIED;
          movement.appliedAt = new Date();
          movement.applicationSnapshot = this.buildCurrentSnapshot(
            employee,
            finalCompensation,
          );

          await manager.getRepository(EmployeeMovement).save(movement);
          await this.scheduleTemporaryReturn(manager, movement, employee);
          await this.employmentHistory.record(
            {
              companyId,
              employeeId: movement.employeeId,
              eventType: EmploymentEventTypeEnum.MOVEMENT_APPLIED,
              effectiveDate: movement.effectiveDate,
              title: 'Movement applied',
              description:
                movement.movementType
                  .toLowerCase()
                  .split('_')
                  .map((word) => word[0].toUpperCase() + word.slice(1))
                  .join(' ') +
                ' (' +
                movement.movementNo +
                ')',
              sourceModule: 'employee_movements',
              sourceEntityType: 'employee_movement',
              sourceEntityId: movement.id,
              dedupeKey: 'movement:applied:' + movement.id,
              actorCompanyUserId: actor?.companyMembershipId ?? null,
            },
            manager,
          );

          const employeeRecipient = await this.resolveEmployeeRecipient(
            movement,
            manager,
          );

          if (employeeRecipient) {
            this.eventEmitter.emit(
              EmployeeMovementAppliedEvent.EVENT,
              new EmployeeMovementAppliedEvent(
                movement.companyId,
                movement.id,
                movement.movementNo,
                movement.movementType,
                `${movement.employee.first_name} ${movement.employee.last_name}`,
                employeeRecipient.email,
                movement.effectiveDate,
                this.buildMovementDashboardUrl(movement),
              ),
            );
          }

          return movement;
        },
      );
    } catch (error) {
      if (!attempted) throw error;
      await this.movementRepository.update(
        {
          id: movementId,
          companyId,
          appliedAt: IsNull(),
          status: In([
            EmployeeMovementStatusEnum.APPROVED,
            EmployeeMovementStatusEnum.SCHEDULED,
            EmployeeMovementStatusEnum.APPLICATION_FAILED,
          ]),
        },
        {
          status: EmployeeMovementStatusEnum.APPLICATION_FAILED,
          applicationFailedAt: new Date(),
          applicationError:
            error instanceof Error
              ? error.message
              : 'Movement application failed',
        },
      );

      throw error;
    }
  }

  // ---------------------------------------------------------------------
  // Operations / outbox for downstream side effects
  // ---------------------------------------------------------------------

  private async createMovementOperations(
    movement: EmployeeMovement,
    manager: EntityManager,
  ): Promise<void> {
    const changedFields = new Set(
      (movement.changes ?? []).map((change) => change.field),
    );
    const repository = manager.getRepository(EmployeeMovementOperation);

    const structuralFieldsAffectingAttendance = [
      EmployeeMovementFieldEnum.BRANCH,
      EmployeeMovementFieldEnum.DEPARTMENT,
      EmployeeMovementFieldEnum.POSITION,
    ];

    if (
      structuralFieldsAffectingAttendance.some((field) =>
        changedFields.has(field),
      )
    ) {
      await this.createOperationIfMissing(
        repository,
        movement,
        EmployeeMovementOperationTypeEnum.RECALCULATE_ATTENDANCE_ASSIGNMENT,
        `employee:${movement.employeeId}`,
        {
          employee_id: movement.employeeId,
          movement_no: movement.movementNo,
          effective_date: movement.effectiveDate,
        },
      );
    }

    if (changedFields.has(EmployeeMovementFieldEnum.BRANCH)) {
      const branchChange = (movement.changes ?? []).find(
        (change) => change.field === EmployeeMovementFieldEnum.BRANCH,
      );
      await this.createOperationIfMissing(
        repository,
        movement,
        EmployeeMovementOperationTypeEnum.UPDATE_BRANCH_ACCESS,
        `employee:${movement.employeeId}`,
        {
          employee_id: movement.employeeId,
          branch_id: branchChange?.newReferenceId ?? null,
        },
      );
    }

    const fieldsAffectingLeave = [
      EmployeeMovementFieldEnum.BRANCH,
      EmployeeMovementFieldEnum.DEPARTMENT,
      EmployeeMovementFieldEnum.POSITION,
      EmployeeMovementFieldEnum.GRADE,
      EmployeeMovementFieldEnum.EMPLOYMENT_TYPE,
      EmployeeMovementFieldEnum.REPORTING_MANAGER,
    ];

    if (fieldsAffectingLeave.some((field) => changedFields.has(field))) {
      await this.createOperationIfMissing(
        repository,
        movement,
        EmployeeMovementOperationTypeEnum.REEVALUATE_LEAVE_POLICY,
        `employee:${movement.employeeId}`,
        { employee_id: movement.employeeId },
      );
    }

    if (changedFields.has(EmployeeMovementFieldEnum.REPORTING_MANAGER)) {
      await this.createOperationIfMissing(
        repository,
        movement,
        EmployeeMovementOperationTypeEnum.REEVALUATE_PROBATION_REVIEWER,
        `employee:${movement.employeeId}`,
        {
          employee_id: movement.employeeId,
          new_manager_employee_id: movement.employee?.reports_to ?? null,
        },
      );
    }
  }

  private async createOperationIfMissing(
    repository: Repository<EmployeeMovementOperation>,
    movement: EmployeeMovement,
    operationType: EmployeeMovementOperationTypeEnum,
    resourceKey: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const existing = await repository.findOne({
      where: {
        movementId: movement.id,
        operationType,
        resourceKey,
      },
    });

    if (existing) {
      return;
    }

    await repository.save(
      repository.create({
        companyId: movement.companyId,
        movementId: movement.id,
        operationType,
        resourceKey,
        status: EmployeeMovementOperationStatusEnum.PENDING,
        payload,
      }),
    );
  }

  private async processProbationReviewerReassignment(
    companyId: number,
    employeeId: number,
    newManagerEmployeeId: number | null,
    manager: EntityManager,
  ): Promise<Record<string, unknown>> {
    if (!newManagerEmployeeId) {
      return { updated_cases: 0, reason: 'No new manager on the movement.' };
    }

    const repository = manager.getRepository(ProbationCase);
    const result = await repository
      .createQueryBuilder()
      .update(ProbationCase)
      .set({ managerEmployeeId: newManagerEmployeeId })
      .where('company_id = :companyId', { companyId })
      .andWhere('employee_id = :employeeId', { employeeId })
      .andWhere('status IN (:...statuses)', {
        statuses: OPEN_PROBATION_CASE_STATUSES,
      })
      .execute();

    return { updated_cases: result.affected ?? 0 };
  }

  private async queueAttendanceRefreshForMovement(
    movement: EmployeeMovement,
    manager: EntityManager,
  ): Promise<Record<string, unknown>> {
    const repository = manager.getRepository(AttendanceRecalculationJob);
    const today = payrollBusinessDate();
    const dateTo =
      movement.effectiveDate > today ? movement.effectiveDate : today;
    const reason = `Employee movement ${movement.movementNo} attendance refresh`;

    let job = await repository.findOne({
      where: {
        companyId: movement.companyId,
        employeeId: movement.employeeId,
        dateFrom: movement.effectiveDate,
        dateTo,
        reason,
      },
    });

    if (!job) {
      job = await repository.save(
        repository.create({
          companyId: movement.companyId,
          employeeId: movement.employeeId,
          dateFrom: movement.effectiveDate,
          dateTo,
          reason,
          status: AttendanceProcessingJobStatusEnum.PENDING,
          attempts: 0,
          requestedByCompanyUserId:
            movement.approvedByCompanyUserId ??
            movement.requestedByCompanyUserId ??
            null,
          metadata: {
            source: SOURCE_TYPE,
            movement_id: movement.id,
            movement_no: movement.movementNo,
            operation_type:
              EmployeeMovementOperationTypeEnum.RECALCULATE_ATTENDANCE_ASSIGNMENT,
          },
        }),
      );

      return {
        queued: true,
        job_id: job.id,
        status: job.status,
        date_from: job.dateFrom,
        date_to: job.dateTo,
      };
    }

    if (job.status === AttendanceProcessingJobStatusEnum.FAILED) {
      job.status = AttendanceProcessingJobStatusEnum.PENDING;
      job.lastError = null;
      job.processedAt = null;
      job.requestedByCompanyUserId =
        movement.approvedByCompanyUserId ??
        movement.requestedByCompanyUserId ??
        job.requestedByCompanyUserId;
      job.metadata = {
        ...(job.metadata ?? {}),
        source: SOURCE_TYPE,
        movement_id: movement.id,
        movement_no: movement.movementNo,
        operation_type:
          EmployeeMovementOperationTypeEnum.RECALCULATE_ATTENDANCE_ASSIGNMENT,
      };
      job = await repository.save(job);
    }

    return {
      queued: false,
      job_id: job.id,
      status: job.status,
      date_from: job.dateFrom,
      date_to: job.dateTo,
    };
  }

  private async ensureMovementBranchAccess(
    movement: EmployeeMovement,
    branchId: number | null,
    manager: EntityManager,
  ): Promise<Record<string, unknown>> {
    if (!branchId) {
      return {
        granted: false,
        reason: 'Movement did not specify a target branch.',
      };
    }

    const employee = await manager.getRepository(Employee).findOne({
      where: { id: movement.employeeId, company_id: movement.companyId },
      select: ['id', 'company_user_id'],
    });

    if (!employee?.company_user_id) {
      return {
        granted: false,
        reason:
          'Employee has no linked company user for branch access assignment.',
      };
    }

    const repository = manager.getRepository(CompanyUserBranchAccess);
    let assignment = await repository.findOne({
      where: {
        company_user_id: employee.company_user_id,
        branch_id: branchId,
      },
    });

    if (!assignment) {
      assignment = await repository.save(
        repository.create({
          company_user_id: employee.company_user_id,
          branch_id: branchId,
        }),
      );

      return {
        granted: true,
        assignment_id: assignment.id,
        branch_id: branchId,
        company_user_id: employee.company_user_id,
      };
    }

    return {
      granted: false,
      assignment_id: assignment.id,
      branch_id: branchId,
      company_user_id: employee.company_user_id,
      reason: 'Branch access assignment already exists.',
    };
  }

  private async processImmediateOperations(
    movement: EmployeeMovement,
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(EmployeeMovementOperation);
    const pendingOperations = await repository.find({
      where: {
        movementId: movement.id,
        status: EmployeeMovementOperationStatusEnum.PENDING,
      },
      order: { createdAt: 'ASC' },
    });

    for (const operation of pendingOperations) {
      try {
        await this.processOperation(operation, manager);
      } catch (error) {
        operation.status = EmployeeMovementOperationStatusEnum.FAILED;
        operation.lastError =
          error instanceof Error
            ? error.message
            : 'Operation failed during movement application';
      }

      await repository.save(operation);
    }
  }

  private async processOperation(
    operation: EmployeeMovementOperation,
    manager: EntityManager,
  ): Promise<void> {
    operation.lastError = null;

    switch (operation.operationType) {
      case EmployeeMovementOperationTypeEnum.REEVALUATE_PROBATION_REVIEWER: {
        const payload = operation.payload as {
          employee_id: number;
          new_manager_employee_id: number | null;
        };
        operation.result = await this.processProbationReviewerReassignment(
          operation.companyId,
          payload.employee_id,
          payload.new_manager_employee_id,
          manager,
        );
        operation.status = EmployeeMovementOperationStatusEnum.COMPLETED;
        operation.completedAt = new Date();
        break;
      }
      case EmployeeMovementOperationTypeEnum.RECALCULATE_ATTENDANCE_ASSIGNMENT: {
        const movement = await manager
          .getRepository(EmployeeMovement)
          .findOneOrFail({
            where: { id: operation.movementId, companyId: operation.companyId },
          });
        operation.result = await this.queueAttendanceRefreshForMovement(
          movement,
          manager,
        );
        operation.status = EmployeeMovementOperationStatusEnum.COMPLETED;
        operation.completedAt = new Date();
        break;
      }
      case EmployeeMovementOperationTypeEnum.UPDATE_BRANCH_ACCESS: {
        const movement = await manager.getRepository(EmployeeMovement).findOne({
          where: { id: operation.movementId, companyId: operation.companyId },
          relations: { changes: true },
        });
        const payload = operation.payload as {
          branch_id?: number | null;
        } | null;
        const branchId =
          payload?.branch_id ??
          movement?.changes?.find(
            (change) => change.field === EmployeeMovementFieldEnum.BRANCH,
          )?.newReferenceId ??
          null;

        if (!movement) {
          throw new NotFoundException('Employee movement not found.');
        }

        operation.result = await this.ensureMovementBranchAccess(
          movement,
          branchId,
          manager,
        );
        operation.status = EmployeeMovementOperationStatusEnum.COMPLETED;
        operation.completedAt = new Date();
        break;
      }
      case EmployeeMovementOperationTypeEnum.REEVALUATE_LEAVE_POLICY:
        operation.result = await this.evaluateLeaveImpact(operation, manager);
        operation.status = EmployeeMovementOperationStatusEnum.COMPLETED;
        operation.completedAt = new Date();
        break;
    }
  }

  private async evaluateLeaveImpact(
    operation: EmployeeMovementOperation,
    manager: EntityManager,
  ) {
    if (!this.leaveBalances)
      throw new ConflictException(
        'Leave policy reconciliation is unavailable.',
      );
    const companyId = operation.companyId;
    const movement = await manager
      .getRepository(EmployeeMovement)
      .findOneByOrFail({ id: operation.movementId, companyId });
    const employee = await manager
      .getRepository(Employee)
      .findOneByOrFail({ id: movement.employeeId, company_id: companyId });
    const old = movement.currentSnapshot;
    const previous = {
      ...employee,
      primary_branch_id: old.branch_id,
      primary_department_id: old.department_id,
      primary_position_id: old.position_id,
      grade_id: old.grade_id,
      employment_type: old.employment_type,
    } as Employee;
    const policies = await this.leaveBalances.findActivePolicies(
      companyId,
      manager,
      movement.effectiveDate,
    );
    const types = await manager
      .getRepository(LeaveType)
      .findBy({ company_id: companyId });
    const policyChanges = types.flatMap((type) => {
      const before =
        this.leaveBalances!.selectPolicyAssignment(policies, previous, type.id)
          ?.policy.id ?? null;
      const after =
        this.leaveBalances!.selectPolicyAssignment(policies, employee, type.id)
          ?.policy.id ?? null;
      return before === after
        ? []
        : [
            {
              leave_type_id: type.id,
              previous_policy_id: before,
              effective_policy_id: after,
            },
          ];
    });
    const requests = await manager.getRepository(LeaveRequest).find({
      where: {
        company_id: companyId,
        employee_id: employee.id,
        end_date: MoreThanOrEqual(movement.effectiveDate),
        status: In([
          LeaveStatusEnum.APPROVED,
          LeaveStatusEnum.IN_REVIEW,
          LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER,
          LeaveStatusEnum.PENDING_HR,
        ]),
      },
      select: { id: true, status: true },
    });
    return {
      effective_date: movement.effectiveDate,
      policy_changes: policyChanges,
      approved_requests_preserved: requests
        .filter(({ status }) => status === LeaveStatusEnum.APPROVED)
        .map(({ id }) => id),
      pending_approval_review: requests
        .filter(({ status }) => status !== LeaveStatusEnum.APPROVED)
        .map(({ id }) => id),
    };
  }

  async findOperations(actor: AuthenticatedUser, movementId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.findOne(actor, movementId);

    const operations = await this.dataSource
      .getRepository(EmployeeMovementOperation)
      .find({
        where: { companyId, movementId },
        order: { createdAt: 'ASC' },
      });
    return this.managerOnly(actor)
      ? operations.map(({ id, operationType, status, completedAt }) => ({
          id,
          operationType,
          status,
          completedAt,
        }))
      : operations;
  }

  async retryOperation(
    actor: AuthenticatedUser,
    movementId: number,
    operationId: number,
  ): Promise<EmployeeMovementOperation> {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.findOne(actor, movementId);

    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(EmployeeMovementOperation);
      const operation = await repository
        .createQueryBuilder('operation')
        .setLock('pessimistic_write')
        .where('operation.id = :operationId', { operationId })
        .andWhere('operation.movement_id = :movementId', { movementId })
        .andWhere('operation.company_id = :companyId', { companyId })
        .getOne();

      if (!operation) {
        throw new NotFoundException('Movement operation not found.');
      }

      if (operation.status !== EmployeeMovementOperationStatusEnum.FAILED) {
        throw new ConflictException('Only failed operations can be retried.');
      }

      operation.attemptCount += 1;
      operation.status = EmployeeMovementOperationStatusEnum.PROCESSING;
      operation.lastError = null;

      try {
        await this.processOperation(operation, manager);
      } catch (error) {
        operation.status = EmployeeMovementOperationStatusEnum.FAILED;
        operation.lastError =
          error instanceof Error ? error.message : 'Operation retry failed';
      }

      return repository.save(operation);
    });
  }

  // ---------------------------------------------------------------------
  // Employee self-service
  // ---------------------------------------------------------------------

  private readonly sensitiveMovementFields = new Set([
    EmployeeMovementFieldEnum.BASE_SALARY,
  ]);

  private mapMovementForSelfService(movement: EmployeeMovement) {
    const appeal = this.currentCaseDecisions(movement)
      .filter(({ action }) => action.startsWith('APPEAL_'))
      .at(-1);
    return {
      id: movement.id,
      movement_no: movement.movementNo,
      movement_type: movement.movementType,
      status: movement.status,
      title: movement.title,
      effective_date: movement.effectiveDate,
      submitted_at: movement.submittedAt,
      approved_at: movement.approvedAt,
      applied_at: movement.appliedAt,
      cancelled_at: movement.cancelledAt,
      rejected_at: movement.rejectedAt,
      employee_acknowledgement_required:
        movement.employeeAcknowledgementRequired,
      employee_acknowledged_at: movement.employeeAcknowledgedAt,
      pre_effective_acknowledgement:
        movement.caseTerms?.require_pre_effective_acknowledgement ?? false,
      appeal_status: appeal?.action ?? null,
      appeal_available:
        movement.movementType === EmployeeMovementTypeEnum.DEMOTION &&
        [
          EmployeeMovementStatusEnum.APPROVED,
          EmployeeMovementStatusEnum.SCHEDULED,
          EmployeeMovementStatusEnum.APPLIED,
        ].includes(movement.status) &&
        !appeal,
      changes: (movement.changes ?? [])
        .filter((change) => !this.sensitiveMovementFields.has(change.field))
        .map((change) => ({
          field: change.field,
          old_reference_id: change.oldReferenceId ?? null,
          new_reference_id: change.newReferenceId ?? null,
          old_value: change.oldValue ?? null,
          new_value: change.newValue ?? null,
        })),
    };
  }

  private async findEmployeeForActorOrFail(
    actor: AuthenticatedUser,
  ): Promise<Employee> {
    if (!actor.companyMembershipId) {
      throw new ForbiddenException('Active company membership is required');
    }

    const employee = await this.dataSource.getRepository(Employee).findOne({
      where: {
        company_user_id: actor.companyMembershipId,
        company_id: this.hrAccessService.ensureActorCompanyId(actor),
      },
    });

    if (!employee) {
      throw new NotFoundException(
        'No employee record is linked to the current user.',
      );
    }

    return employee;
  }

  async findMyMovements(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployeeForActorOrFail(actor);

    const movements = await this.movementRepository.find({
      where: { companyId, employeeId: employee.id },
      relations: { changes: true },
      order: { createdAt: 'DESC' },
    });

    return movements.map((movement) =>
      this.mapMovementForSelfService(movement),
    );
  }

  async findMyMovement(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployeeForActorOrFail(actor);

    const movement = await this.movementRepository.findOne({
      where: { id, companyId, employeeId: employee.id },
      relations: { changes: true },
    });

    if (!movement) {
      throw new NotFoundException('Employee movement not found.');
    }

    return this.mapMovementForSelfService(movement);
  }

  async acknowledgeMyMovement(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployeeForActorOrFail(actor);

    const movement = await this.movementRepository.findOne({
      where: { id, companyId, employeeId: employee.id },
      relations: { changes: true },
    });

    if (!movement) {
      throw new NotFoundException('Employee movement not found.');
    }

    if (!movement.employeeAcknowledgementRequired) {
      throw new BadRequestException(
        'This movement does not require employee acknowledgement.',
      );
    }

    const canAcknowledge =
      movement.status === EmployeeMovementStatusEnum.APPLIED ||
      Boolean(
        movement.caseTerms?.require_pre_effective_acknowledgement &&
        [
          EmployeeMovementStatusEnum.APPROVED,
          EmployeeMovementStatusEnum.SCHEDULED,
        ].includes(movement.status),
      );
    if (!canAcknowledge) {
      throw new ConflictException(
        'Only an applied movement can be acknowledged.',
      );
    }

    if (!movement.employeeAcknowledgedAt) {
      await this.movementRepository.update(
        {
          id,
          companyId,
          employeeId: employee.id,
          status: movement.status,
          employeeAcknowledgementRequired: true,
          employeeAcknowledgedAt: IsNull(),
        },
        { employeeAcknowledgedAt: new Date() },
      );
      return this.findMyMovement(actor, id);
    }

    return this.mapMovementForSelfService(movement);
  }

  async appealMyMovement(actor: AuthenticatedUser, id: number, reason: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployeeForActorOrFail(actor);
    const reference = reason.trim();
    if (!reference)
      throw new BadRequestException('Enter the reason for your appeal.');
    return this.dataSource.transaction(async (manager) => {
      const movement = await this.lockMovement(companyId, id, manager);
      if (movement.employeeId !== employee.id)
        throw new NotFoundException('Employee movement not found.');
      if (!this.mapMovementForSelfService(movement).appeal_available)
        throw new ConflictException(
          'An appeal cannot be filed against this movement at its current stage.',
        );
      movement.caseDecisions = [
        ...(movement.caseDecisions ?? []),
        {
          action: 'APPEAL_OPENED',
          recorded_at: new Date().toISOString(),
          company_user_id: actor.companyMembershipId!,
          evidence_reference: reference,
        },
      ];
      await manager.getRepository(EmployeeMovement).save(movement);
      return this.mapMovementForSelfService(movement);
    });
  }
}
