import { writeWorkforceAssignment } from '../attendance/shared/write-workforce-assignment';
import { allowStaffingIntake } from '../shared/department-staffing';
import { ReopenOnboardingRequestDto } from './dtos/reopen-onboarding-request.dto';
import { recordEmployeeReconciliation } from '../../access-control/service/record-employee-reconciliation';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { buildOnboardingOverview } from './utils/onboarding-overview';
import { OnboardingActivationReadyEvent } from '../notifications/events';
import { OnboardingProvisioningOperation } from './entities/onboarding-provisioning-operation.entity';
import { OnboardingProvisioningOperationStatusEnum as ProvisioningStatus } from './enums/onboarding-provisioning-operation-status.enum';
import { OnboardingProvisioningOperationTypeEnum as ProvisioningType } from './enums/onboarding-provisioning-operation-type.enum';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { createHash } from 'crypto';
import { SortDirection } from '../../../common/dto/pagination.dto';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import type { AuditRequestContext } from '../../../common/interfaces/audit-request-context.interface';
import { hasPermission } from '../../../common/utils/permission.util';
import { roleDelegatedPermissions } from '../../../common/utils/access-grants.util';
import { assertCanDelegateCompanyReach } from '../../../common/utils/permission-scope.util';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import {
  onboardingPositionId,
  resolvePositionMembers,
} from './utils/position-assignment';
import { Position } from '../positions/entities/position.entity';
import { buildActivationReadiness } from './utils/activation-readiness';
import { CompanyUserRole } from '../../companies/entities/company-user-role.entity';
import {
  hasRoleAssignmentScope,
  mergeRoleAssignmentScope,
  normalizeRoleAssignmentScope,
  roleAssignmentScopeSnapshot,
  type RoleAssignmentScopeValues,
} from '../../companies/role-assignment-scope';
import {
  evaluateRoleConflicts,
  getRoleAssignmentWarnings,
} from '../../companies/role-conflicts';
import {
  roleScopesById,
  type OnboardingRoleScopeDto,
} from './dtos/onboarding-provisioning.dto';
import { Role } from '../../roles/entities/role.entity';
import { AttendancePolicy } from '../attendance/policies/entities/attendance-policy.entity';
import { Branch } from '../branches/entities/branch.entity';
import { CompanyUserBranchAccess } from '../branches/entities/company-user-branch-access.entity';
import { Document } from '../documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../documents/enums/document-entity-type.enum';
import { DocumentModuleEnum } from '../documents/enums/document-module.enum';
import { Department } from '../departments/entities/department.entity';
import { EmploymentStatusEnum } from '../employees/enums/employment-status.enum';
import { Employee } from '../employees/entities/employee.entity';
import {
  EmployeeAsset,
  EmployeeAssetStatusEnum,
} from '../employees/entities/employee-asset.entity';
import { OffboardingAssetTypeEnum } from '../offboarding/enums/offboarding-asset-type.enum';
import { FamilyContactsService } from '../employees/family-contacts.service';
import {
  contactDesignations,
  isActiveFamilyContact,
} from '../employees/family-contact-rules';
import {
  resolveEmployeePayrollData,
  selectEmployeePayrollBank,
} from '../employees/employee-payroll-source';
import { employeeStatutoryReadiness } from '../payroll/services/employee-statutory-readiness';
import { loadEffectiveStatutorySchemes } from '../payroll/services/statutory-configuration.service';
import {
  employeeBranchPayrollJurisdiction,
  usesBranchPayrollJurisdiction,
} from '../payroll/services/payroll-paye-jurisdiction';
import { statutorySkipReason } from '../payroll/services/statutory-calculator';
import {
  StatutoryApplicabilityEnum,
  StatutorySchemeTypeEnum,
} from '../payroll/payroll.enums';
import { PayrollSettings } from '../payroll/entities/payroll-settings.entity';
import { EmployeePayrollProfile } from '../payroll/entities/employee-payroll-profile.entity';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../employee-movements/entities/employee-compensation-version.entity';
import {
  EmploymentContract,
  EmploymentContractStatus,
} from '../contracts/entities/employment-contract.entity';
import { RecruitmentCandidate } from '../recruitment/entities/recruitment-candidate.entity';
import { EmployeeInvitation } from '../employee-invitations/entities/employee-invitation.entity';
import { EmployeeInvitationStatus } from '../employee-invitations/enums/employee-invitation.enum';
import { LeaveType } from '../leave/entities/leave-type.entity';
import { LeavePolicy } from '../leave/entities/leave-policy.entity';
import { LeaveRecordStatusEnum } from '../leave/enums/leave-record-status.enum';
import { LeaveBalanceService } from '../leave/services/leave-balance.service';
import { EmployeeDeviceAssignmentsService } from '../../access-control/employee-device-assignments/service/employee-device-assignments.service';
import { EmployeeDeviceAssignment } from '../../access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { HrAccessService } from '../shared/hr-access.service';
import {
  buildPaginationMeta,
  formatDateOnly,
  hasHrRole,
} from '../shared/hr.utils';
import { CancelOnboardingRequestDto } from './dtos/cancel-onboarding-request.dto';
import { AcknowledgeOnboardingDto } from './dtos/acknowledge-onboarding.dto';
import { CloneOnboardingWorkflowDto } from './dtos/clone-onboarding-workflow.dto';
import { CompleteOnboardingTaskDto } from './dtos/complete-onboarding-task.dto';
import { CreateOnboardingRequestDto } from './dtos/create-onboarding-request.dto';
import { CreateOnboardingTaskDto } from './dtos/create-onboarding-task.dto';
import { CreateOnboardingWorkflowStepDto } from './dtos/create-onboarding-workflow-step.dto';
import { CreateOnboardingWorkflowDto } from './dtos/create-onboarding-workflow.dto';
import { DelegateOnboardingApprovalDto } from './dtos/delegate-onboarding-approval.dto';
import { OnboardingProvisioningDto } from './dtos/onboarding-provisioning.dto';
import { OnboardingApprovalActionDto } from './dtos/onboarding-approval-action.dto';
import { OnboardingRequestQueryDto } from './dtos/onboarding-request-query.dto';
import { ReviewOnboardingEmployeeDetailsDto } from './dtos/review-onboarding-employee-details.dto';
import { SubmitOnboardingEmployeeDetailsDto } from './dtos/submit-onboarding-employee-details.dto';
import { StartOnboardingWorkflowDto } from './dtos/start-onboarding-workflow.dto';
import { OnboardingWorkflowQueryDto } from './dtos/onboarding-workflow-query.dto';
import { OnboardingWorkflowStepInputDto } from './dtos/onboarding-workflow-step-input.dto';
import { UpdateOnboardingRequestDto } from './dtos/update-onboarding-request.dto';
import { UpdateOnboardingWorkflowStepDto } from './dtos/update-onboarding-workflow-step.dto';
import { UpdateOnboardingWorkflowDto } from './dtos/update-onboarding-workflow.dto';
import { UploadDocumentDto } from './dtos/upload-document.dto';
import { VerifyDocumentDto } from './dtos/verify-document.dto';
import { OnboardingApprovalStatusEnum } from './enums/onboarding-approval-status.enum';
import { OnboardingAttendanceModeEnum } from './enums/onboarding-attendance-mode.enum';
import { OnboardingStepTypeEnum } from './enums/onboarding-step-type.enum';
import { OnboardingRecordStatusEnum } from './enums/onboarding-record-status.enum';
import { OnboardingRequestStatusEnum } from './enums/onboarding-request-status.enum';
import { OnboardingTaskStatusEnum } from './enums/onboarding-task-status.enum';
import { OnboardingTaskTypeEnum } from './enums/onboarding-task-type.enum';
import { OnboardingApproval } from './entities/onboarding-approval.entity';
import { OnboardingAuditLog } from './entities/onboarding-audit-log.entity';
import { OnboardingNumberSequence } from './entities/onboarding-number-sequence.entity';
import { OnboardingRequest } from './entities/onboarding-request.entity';
import { OnboardingTask } from './entities/onboarding-task.entity';
import {
  isOnboardingStepReady,
  isOnboardingTaskReady,
} from './utils/workflow-readiness';
import { OnboardingWorkflowStep } from './entities/onboarding-workflow-step.entity';
import { OnboardingWorkflow } from './entities/onboarding-workflow.entity';
import { OnboardingAuditService } from './services/onboarding-audit.service';
import {
  OnboardingApproverFailure,
  OnboardingWorkflowService,
} from './services/onboarding-workflow.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import {
  activeRoleAssignmentSql,
  isAssignmentActive,
} from '../../../common/utils/access-grants.util';
import {
  NotificationRecipient,
  OnboardingCancelledEvent,
  OnboardingCompletedEvent,
  OnboardingApprovalRequiredEvent,
  OnboardingEmployeeDetailsReviewedEvent,
  OnboardingEmployeeDetailsReturnedEvent,
  OnboardingEmployeeDetailsSubmittedEvent,
  OnboardingSubmittedEvent,
  OnboardingTaskAssignedEvent,
  OnboardingTaskCompletedEvent,
} from '../notifications/events';
import { buildNotificationRecipient } from '../notifications/notification-recipient.util';
import { FilesService } from '../../files/files.service';
import { ProbationService } from '../probation/probation.service';
import {
  HR_PRIVATE_DOCUMENT_MAX_BYTES,
  HR_PRIVATE_DOCUMENT_MIME_TYPES,
} from '../../files/file-policy';

type ProgressSummary = {
  total_tasks: number;
  completed_tasks: number;
  total_approvals: number;
  approved_approvals: number;
  progress_percentage: string;
};

type ActivationOutcome = {
  status: 'hr_review_required' | 'pending' | 'completed' | 'failed';
  message: string;
};

type EmployeeDetailReviewDecision = {
  reviewed_fields?: Array<{ label: string; value: string }>;
  status: 'pending' | 'approved' | 'changes_requested';
  comment: string | null;
  reviewed_at: string | null;
  reviewed_by_company_user_id: number | null;
};

const EMPLOYEE_DETAIL_SECTIONS = [
  ['personal', 'Personal details'],
  ['assignment', 'Employment assignment'],
  ['contacts', 'Contacts and addresses'],
  ['family', 'Emergency contacts and relatives'],
  ['identification', 'Identification'],
  ['banking', 'Banking details'],
  ['education', 'Education and qualifications'],
  ['experience', 'Work experience'],
] as const;

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export type OnboardingProvisioningPayload = {
  role_ids?: number[];
  role_scopes?: OnboardingRoleScopeDto[];
  branch_access_ids?: number[];
  attendance_mode?: OnboardingAttendanceModeEnum;
  attendance_policy_id?: number;
  leave_policy_id?: number;
  shift_assignment?: {
    shift_id: number;
    effective_from?: string;
    effective_to?: string | null;
    rotation_group_id?: number | null;
    is_primary?: boolean;
  };
  timetable_assignment?: {
    timetable_id: number;
    effective_from?: string;
    effective_to?: string | null;
  };
  device_assignment?: {
    employee_no?: string;
    access_group_id: number;
    organization_id?: number;
    valid_enabled?: boolean;
    valid_begin_time?: string;
    valid_end_time?: string;
    local_ui_right?: boolean;
    close_delay_enabled?: boolean;
    max_open_door_time?: number;
    open_door_time?: number;
    user_verify_mode?: string;
    metadata?: Record<string, unknown>;
    device_ids: number[];
    sync_now?: boolean;
    continue_on_error?: boolean;
  };
};

const EMPTY_AUDIT_CONTEXT: AuditRequestContext = {
  ipAddress: null,
  userAgent: null,
  requestId: null,
};

export type OnboardingCreationResult = OnboardingRequest & {
  warning: string | null;
  warning_details: OnboardingApproverFailure[];
};

@Injectable()
export class OnboardingService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(OnboardingWorkflow)
    private readonly onboardingWorkflowRepository: Repository<OnboardingWorkflow>,
    @InjectRepository(OnboardingWorkflowStep)
    private readonly onboardingWorkflowStepRepository: Repository<OnboardingWorkflowStep>,
    @InjectRepository(OnboardingRequest)
    private readonly onboardingRequestRepository: Repository<OnboardingRequest>,
    @InjectRepository(OnboardingTask)
    private readonly onboardingTaskRepository: Repository<OnboardingTask>,
    @InjectRepository(OnboardingApproval)
    private readonly onboardingApprovalRepository: Repository<OnboardingApproval>,
    @InjectRepository(OnboardingAuditLog)
    private readonly onboardingAuditLogRepository: Repository<OnboardingAuditLog>,
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(Department)
    private readonly departmentRepository: Repository<Department>,
    @InjectRepository(Branch)
    private readonly branchRepository: Repository<Branch>,
    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,
    @InjectRepository(CompanyUserRole)
    private readonly companyUserRoleRepository: Repository<CompanyUserRole>,
    @InjectRepository(CompanyUserBranchAccess)
    private readonly branchAccessRepository: Repository<CompanyUserBranchAccess>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    @InjectRepository(EmployeeDeviceAssignment)
    private readonly employeeDeviceAssignmentRepository: Repository<EmployeeDeviceAssignment>,
    private readonly hrAccessService: HrAccessService,
    private readonly onboardingAuditService: OnboardingAuditService,
    private readonly onboardingWorkflowService: OnboardingWorkflowService,
    private readonly leaveBalanceService: LeaveBalanceService,
    private readonly employeeDeviceAssignmentsService: EmployeeDeviceAssignmentsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly configService: ConfigService,
    private readonly filesService: FilesService,
    private readonly probationService: ProbationService,
    private readonly familyContacts: FamilyContactsService,
  ) {}

  private getOnboardingWorkflowRepository(
    manager?: EntityManager,
  ): Repository<OnboardingWorkflow> {
    return (
      manager?.getRepository(OnboardingWorkflow) ??
      this.onboardingWorkflowRepository
    );
  }

  private getOnboardingWorkflowStepRepository(
    manager?: EntityManager,
  ): Repository<OnboardingWorkflowStep> {
    return (
      manager?.getRepository(OnboardingWorkflowStep) ??
      this.onboardingWorkflowStepRepository
    );
  }

  private getOnboardingRequestRepository(
    manager?: EntityManager,
  ): Repository<OnboardingRequest> {
    return (
      manager?.getRepository(OnboardingRequest) ??
      this.onboardingRequestRepository
    );
  }

  private getOnboardingTaskRepository(
    manager?: EntityManager,
  ): Repository<OnboardingTask> {
    return (
      manager?.getRepository(OnboardingTask) ?? this.onboardingTaskRepository
    );
  }

  private getOnboardingApprovalRepository(
    manager?: EntityManager,
  ): Repository<OnboardingApproval> {
    return (
      manager?.getRepository(OnboardingApproval) ??
      this.onboardingApprovalRepository
    );
  }

  private getEmployeeRepository(manager?: EntityManager): Repository<Employee> {
    return manager?.getRepository(Employee) ?? this.employeeRepository;
  }

  private getDepartmentRepository(
    manager?: EntityManager,
  ): Repository<Department> {
    return manager?.getRepository(Department) ?? this.departmentRepository;
  }

  private getBranchRepository(manager?: EntityManager): Repository<Branch> {
    return manager?.getRepository(Branch) ?? this.branchRepository;
  }

  private getCompanyUserRepository(
    manager?: EntityManager,
  ): Repository<CompanyUser> {
    return manager?.getRepository(CompanyUser) ?? this.companyUserRepository;
  }

  private getRoleRepository(manager?: EntityManager): Repository<Role> {
    return manager?.getRepository(Role) ?? this.roleRepository;
  }

  private getCompanyUserRoleRepository(
    manager?: EntityManager,
  ): Repository<CompanyUserRole> {
    return (
      manager?.getRepository(CompanyUserRole) ?? this.companyUserRoleRepository
    );
  }

  private getBranchAccessRepository(
    manager?: EntityManager,
  ): Repository<CompanyUserBranchAccess> {
    return (
      manager?.getRepository(CompanyUserBranchAccess) ??
      this.branchAccessRepository
    );
  }

  private getEmployeeDeviceAssignmentRepository(
    manager?: EntityManager,
  ): Repository<EmployeeDeviceAssignment> {
    return (
      manager?.getRepository(EmployeeDeviceAssignment) ??
      this.employeeDeviceAssignmentRepository
    );
  }

  private getDocumentRepository(manager?: EntityManager): Repository<Document> {
    return manager?.getRepository(Document) ?? this.documentRepository;
  }

  private getOnboardingNumberSequenceRepository(
    manager?: EntityManager,
  ): Repository<OnboardingNumberSequence> {
    return (
      manager?.getRepository(OnboardingNumberSequence) ??
      this.dataSource.getRepository(OnboardingNumberSequence)
    );
  }

  private resolveWorkflowTaskType(
    stepType: OnboardingStepTypeEnum,
    taskType?: OnboardingTaskTypeEnum | null,
  ): OnboardingTaskTypeEnum {
    switch (stepType) {
      case OnboardingStepTypeEnum.DOCUMENT:
        return OnboardingTaskTypeEnum.DOCUMENT;
      case OnboardingStepTypeEnum.ACKNOWLEDGEMENT:
        return OnboardingTaskTypeEnum.ACKNOWLEDGEMENT;
      case OnboardingStepTypeEnum.SYSTEM_ACTION:
        return OnboardingTaskTypeEnum.SYSTEM;
      default:
        return taskType ?? OnboardingTaskTypeEnum.GENERAL;
    }
  }

  private readWorkflowChecklistItems(
    metadata: Record<string, unknown> | null | undefined,
  ): Array<{ name: string; description: string }> {
    const raw = metadata?.checklist_items ?? metadata?.checklistItems;
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw
      .map((item) => {
        if (typeof item === 'string') {
          const name = item.trim();
          return name ? { name, description: '' } : null;
        }
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return null;
        }
        const record = item as Record<string, unknown>;
        const name = typeof record.name === 'string' ? record.name.trim() : '';
        const description =
          typeof record.description === 'string'
            ? record.description.trim()
            : '';
        return name ? { name, description } : null;
      })
      .filter(
        (item): item is { name: string; description: string } => item !== null,
      );
  }

  private validateWorkflowStepRules(
    step: OnboardingWorkflowStepInputDto,
  ): void {
    if (
      !step.assigned_role_id &&
      !step.assigned_user_id &&
      !step.assigned_department_id &&
      !onboardingPositionId(step.metadata)
    ) {
      throw new BadRequestException(
        `Step "${step.name}" must have a user, role, position, or department assignment`,
      );
    }

    const rawChecklist =
      step.metadata?.checklist_items ?? step.metadata?.checklistItems;
    if (rawChecklist !== undefined) {
      const checklistItems = this.readWorkflowChecklistItems(step.metadata);
      if (
        !Array.isArray(rawChecklist) ||
        rawChecklist.length === 0 ||
        rawChecklist.length > 50 ||
        checklistItems.length !== rawChecklist.length ||
        checklistItems.some(
          (item) => item.name.length > 120 || item.description.length > 1000,
        )
      ) {
        throw new BadRequestException(
          `Step "${step.name}" checklist must contain 1 to 50 named items; names may be at most 120 characters and descriptions at most 1000 characters`,
        );
      }
    }

    if (
      step.step_type === OnboardingStepTypeEnum.DOCUMENT &&
      !this.normalizeOptionalString(step.required_document_type_code)
    ) {
      throw new BadRequestException(
        `Document step "${step.name}" must define required_document_type_code`,
      );
    }

    if (
      step.step_type === OnboardingStepTypeEnum.SIGN_OFF &&
      (step.required_document_type_code ||
        step.requires_verified_document ||
        step.completion_evidence_required ||
        step.requires_employee_acknowledgement)
    ) {
      throw new BadRequestException(
        `Sign-off step "${step.name}" cannot require task-side document or acknowledgement metadata`,
      );
    }
  }

  private buildWorkflowSnapshot(
    workflow: OnboardingWorkflow,
  ): Record<string, unknown> {
    return {
      id: workflow.id,
      root_workflow_id: workflow.root_workflow_id ?? workflow.id,
      version: workflow.version,
      name: workflow.name,
      description: workflow.description,
      steps: workflow.steps.map((step) => ({
        id: step.id,
        step_order: step.step_order,
        name: step.name,
        description: step.description,
        step_type: step.step_type,
        task_type: step.task_type,
        assigned_role_id: step.assigned_role_id,
        assigned_user_id: step.assigned_user_id,
        assigned_department_id: step.assigned_department_id,
        is_required: step.is_required,
        due_days: step.due_days,
        required_document_type_code: step.required_document_type_code,
        requires_verified_document: step.requires_verified_document,
        completion_evidence_required: step.completion_evidence_required,
        requires_employee_acknowledgement:
          step.requires_employee_acknowledgement,
        metadata: step.metadata,
      })),
    };
  }

  private normalizeOptionalString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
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

  private async findEmployeeOrFail(
    companyId: number,
    employeeId: number,
    manager?: EntityManager,
  ): Promise<Employee> {
    const repository = this.getEmployeeRepository(manager);
    const employee = await repository.findOne({
      where: { id: employeeId },
      relations: {
        company_user: true,
        primary_department: true,
        primary_position: true,
      },
    });

    if (
      !employee ||
      (employee.company_id ?? employee.company_user?.company_id) !== companyId
    ) {
      throw new NotFoundException('Employee not found');
    }

    return employee;
  }

  private async initializeLeaveBalancesForEmployee(
    companyId: number,
    employee: Employee,
    manager: EntityManager,
    preferredPolicyId?: number,
  ): Promise<void> {
    const leaveTypeRepository = manager.getRepository(LeaveType);
    const leaveTypes = await leaveTypeRepository.find({
      where: {
        company_id: companyId,
        status: LeaveRecordStatusEnum.ACTIVE,
      },
    });

    if (!leaveTypes.length) {
      return;
    }

    const fiscalYear = this.leaveBalanceService.getFiscalYearFromDate(
      employee.hire_date ?? formatDateOnly(new Date()),
    );

    for (const leaveType of leaveTypes) {
      await this.leaveBalanceService.ensureBalanceForEmployee(
        companyId,
        employee,
        leaveType.id,
        fiscalYear,
        manager,
        { preferredPolicyId },
      );
    }
  }

  private async ensureNoActiveOnboarding(
    companyId: number,
    employeeId: number,
    manager?: EntityManager,
    ignoreOnboardingRequestId?: number,
  ): Promise<void> {
    const repository = this.getOnboardingRequestRepository(manager);
    const qb = repository
      .createQueryBuilder('onboardingRequest')
      .where('onboardingRequest.company_id = :companyId', { companyId })
      .andWhere('onboardingRequest.employee_id = :employeeId', { employeeId })
      .andWhere('onboardingRequest.status IN (:...statuses)', {
        statuses: [
          OnboardingRequestStatusEnum.DRAFT,
          OnboardingRequestStatusEnum.SUBMITTED,
          OnboardingRequestStatusEnum.IN_REVIEW,
          OnboardingRequestStatusEnum.IN_PROGRESS,
          OnboardingRequestStatusEnum.READY_FOR_ACTIVATION,
          OnboardingRequestStatusEnum.ACTIVATING,
          OnboardingRequestStatusEnum.ACTIVATION_FAILED,
        ],
      });

    if (ignoreOnboardingRequestId) {
      qb.andWhere('onboardingRequest.id != :ignoreOnboardingRequestId', {
        ignoreOnboardingRequestId,
      });
    }

    const existing = await qb.getOne();
    if (existing) {
      throw new ConflictException({
        message: `Employee already has active onboarding request ${existing.onboarding_no}`,
        onboarding_request_id: existing.id,
        onboarding_request: {
          id: existing.id,
          employee_id: existing.employee_id,
          onboarding_no: existing.onboarding_no,
          status: existing.status,
        },
      });
    }
  }

  private async generateOnboardingNo(
    companyId: number,
    manager?: EntityManager,
  ): Promise<string> {
    const repository = this.getOnboardingNumberSequenceRepository(manager);
    const year = new Date().getFullYear();
    const prefix = `ONB-${year}-`;
    let sequence = await repository
      .createQueryBuilder('sequence')
      .setLock('pessimistic_write')
      .where('sequence.company_id = :companyId', { companyId })
      .andWhere('sequence.sequence_year = :year', { year })
      .getOne();

    if (!sequence) {
      try {
        sequence = await repository.save(
          repository.create({
            company_id: companyId,
            sequence_year: year,
            next_number: 2,
          }),
        );
        return `${prefix}${String(1).padStart(6, '0')}`;
      } catch {
        sequence = await repository
          .createQueryBuilder('sequence')
          .setLock('pessimistic_write')
          .where('sequence.company_id = :companyId', { companyId })
          .andWhere('sequence.sequence_year = :year', { year })
          .getOneOrFail();
      }
    }

    const currentNumber = sequence.next_number;
    sequence.next_number += 1;
    await repository.save(sequence);

    return `${prefix}${String(currentNumber).padStart(6, '0')}`;
  }

  private buildDefaultOnboardingTitle(employee: Employee): string {
    return `Onboarding - ${employee.first_name} ${employee.last_name}`.trim();
  }

  private normalizeProvisioning(
    provisioning?:
      | OnboardingProvisioningDto
      | OnboardingProvisioningPayload
      | null,
  ): OnboardingProvisioningPayload | null {
    if (!provisioning) {
      return null;
    }

    const uniqueNumbers = (values?: number[]) =>
      values?.length
        ? [
            ...new Set(
              values.filter((value) => Number.isInteger(value) && value > 0),
            ),
          ]
        : undefined;

    const normalized: OnboardingProvisioningPayload = {};
    const roleIds = uniqueNumbers(provisioning.role_ids);
    if (roleIds?.length) {
      normalized.role_ids = roleIds;
      // Keep reach/dates only for picked roles, one entry per role.
      const scopes = roleScopesById(provisioning.role_scopes);
      const roleScopes = roleIds.flatMap((roleId) => {
        const scope = scopes?.[roleId];
        if (!hasRoleAssignmentScope(scope)) return [];
        return [
          {
            role_id: roleId,
            ...scope,
          },
        ];
      });
      if (roleScopes.length) normalized.role_scopes = roleScopes;
    }

    const branchAccessIds = uniqueNumbers(provisioning.branch_access_ids);
    if (branchAccessIds?.length) {
      normalized.branch_access_ids = branchAccessIds;
    }

    if (provisioning.attendance_mode) {
      normalized.attendance_mode = provisioning.attendance_mode;
    }

    if (provisioning.shift_assignment) {
      normalized.shift_assignment = {
        shift_id: provisioning.shift_assignment.shift_id,
        effective_from: provisioning.shift_assignment.effective_from,
        effective_to: provisioning.shift_assignment.effective_to ?? null,
        rotation_group_id:
          provisioning.shift_assignment.rotation_group_id ?? null,
        is_primary: provisioning.shift_assignment.is_primary ?? false,
      };
    }

    if (provisioning.timetable_assignment) {
      normalized.timetable_assignment = {
        timetable_id: provisioning.timetable_assignment.timetable_id,
        effective_from: provisioning.timetable_assignment.effective_from,
        effective_to: provisioning.timetable_assignment.effective_to ?? null,
      };
    }

    if (provisioning.device_assignment) {
      normalized.device_assignment = {
        employee_no:
          this.normalizeOptionalString(
            provisioning.device_assignment.employee_no,
          ) ?? undefined,
        access_group_id: provisioning.device_assignment.access_group_id,
        organization_id:
          provisioning.device_assignment.organization_id ?? undefined,
        valid_enabled: provisioning.device_assignment.valid_enabled,
        valid_begin_time: provisioning.device_assignment.valid_begin_time,
        valid_end_time: provisioning.device_assignment.valid_end_time,
        local_ui_right: provisioning.device_assignment.local_ui_right,
        close_delay_enabled: provisioning.device_assignment.close_delay_enabled,
        max_open_door_time: provisioning.device_assignment.max_open_door_time,
        open_door_time: provisioning.device_assignment.open_door_time,
        user_verify_mode:
          this.normalizeOptionalString(
            provisioning.device_assignment.user_verify_mode,
          ) ?? undefined,
        metadata: provisioning.device_assignment.metadata ?? undefined,
        device_ids:
          uniqueNumbers(provisioning.device_assignment.device_ids) ?? [],
        sync_now: provisioning.device_assignment.sync_now,
        continue_on_error: provisioning.device_assignment.continue_on_error,
      };
    }

    if (!Object.keys(normalized).length) {
      return null;
    }

    const hasShift = Boolean(normalized.shift_assignment);
    const hasTimetable = Boolean(normalized.timetable_assignment);

    if (hasShift && hasTimetable) {
      throw new BadRequestException(
        'Select only one attendance setup: shift_assignment or timetable_assignment',
      );
    }

    if (!normalized.attendance_mode) {
      if (hasShift) {
        normalized.attendance_mode = OnboardingAttendanceModeEnum.SHIFT;
      } else if (hasTimetable) {
        normalized.attendance_mode = OnboardingAttendanceModeEnum.TIMETABLE;
      }
    }

    if (
      normalized.attendance_mode === OnboardingAttendanceModeEnum.SHIFT &&
      !normalized.shift_assignment
    ) {
      throw new BadRequestException(
        'shift_assignment is required when attendance_mode is shift',
      );
    }

    if (
      normalized.attendance_mode === OnboardingAttendanceModeEnum.TIMETABLE &&
      !normalized.timetable_assignment
    ) {
      throw new BadRequestException(
        'timetable_assignment is required when attendance_mode is timetable',
      );
    }

    return normalized;
  }

  private withProvisioningMetadata(
    metadata: Record<string, unknown> | null | undefined,
    provisioning?:
      | OnboardingProvisioningDto
      | OnboardingProvisioningPayload
      | null,
  ): Record<string, unknown> | null {
    const normalizedProvisioning = this.normalizeProvisioning(provisioning);
    const nextMetadata = { ...(metadata ?? {}) };

    if (normalizedProvisioning) {
      nextMetadata.provisioning = normalizedProvisioning;
    } else {
      delete nextMetadata.provisioning;
    }

    return Object.keys(nextMetadata).length ? nextMetadata : null;
  }

  private readProvisioningMetadata(
    request: Pick<OnboardingRequest, 'metadata'>,
  ): OnboardingProvisioningPayload | null {
    return this.normalizeProvisioning(
      (request.metadata?.provisioning as
        | OnboardingProvisioningPayload
        | undefined) ?? null,
    );
  }

  private resolveProvisioningEffectiveFrom(
    request: Pick<OnboardingRequest, 'planned_start_date'>,
    employee: Pick<Employee, 'hire_date'>,
    explicitDate?: string,
  ): string {
    return (
      explicitDate ??
      request.planned_start_date ??
      employee.hire_date ??
      formatDateOnly(new Date())
    );
  }

  async listEmployeeProvisioningRoles(
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    if (employee.company_user_id == null) return [];
    const current = await this.getCompanyUserRoleRepository().findBy({
      company_user_id: employee.company_user_id,
    });
    return current.map((assignment) => ({
      role_id: assignment.role_id,
      ...roleAssignmentScopeSnapshot(assignment),
    }));
  }

  async previewProvisioningRoles(
    companyId: number,
    employeeId: number,
    provisioning: OnboardingProvisioningPayload,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const conflicts = await this.assignProvisioningRoles(
      companyId,
      employee,
      this.normalizeProvisioning(provisioning) ?? {},
      this.dataSource.manager,
      actor,
      true,
    );
    return { conflicts };
  }

  private async checkProvisioningRoles(
    companyId: number,
    employee: Employee,
    provisioning: OnboardingProvisioningPayload | null | undefined,
    manager: EntityManager,
    actor: AuthenticatedUser,
  ) {
    const normalized = this.normalizeProvisioning(provisioning);
    if (!normalized?.role_ids?.length) return;
    await this.assignProvisioningRoles(
      companyId,
      employee,
      normalized,
      manager,
      actor,
      true,
    );
  }

  private async assignProvisioningRoles(
    companyId: number,
    employee: Employee,
    provisioning: OnboardingProvisioningPayload,
    manager: EntityManager,
    actor?: AuthenticatedUser,
    preview = false,
  ) {
    if (!provisioning.role_ids?.length) {
      return [];
    }
    const companyUserId = employee.company_user_id;
    if (!preview) {
      const membership =
        companyUserId == null
          ? null
          : await manager.findOne(CompanyUser, {
              where: { id: companyUserId, company_id: companyId },
              lock: { mode: 'pessimistic_write' },
            });
      if (!membership)
        throw new BadRequestException(
          'Employee must have a linked company account before assigning roles',
        );
    }

    const roleRepository = this.getRoleRepository(manager);
    const roles = await roleRepository.find({
      where: { id: In(provisioning.role_ids) },
      relations: { permissions: true },
    });

    if (roles.length !== provisioning.role_ids.length) {
      throw new BadRequestException('One or more selected roles are invalid');
    }

    const invalidRole = roles.find((role) => role.company_id !== companyId);
    if (invalidRole) {
      throw new BadRequestException(
        `Role ${invalidRole.id} is not available in this company`,
      );
    }

    const roleAssignmentRepository = this.getCompanyUserRoleRepository(manager);
    const scopesByRole = roleScopesById(provisioning.role_scopes);
    const existing = new Map<number, CompanyUserRole>();
    const normalizedScopes = new Map<number, RoleAssignmentScopeValues>();
    for (const roleId of provisioning.role_ids) {
      const assignment =
        companyUserId == null
          ? null
          : await roleAssignmentRepository.findOne({
              where: { company_user_id: companyUserId, role_id: roleId },
            });
      if (assignment) {
        existing.set(roleId, assignment);
      }
      const scope = scopesByRole?.[roleId];
      if (hasRoleAssignmentScope(scope)) {
        normalizedScopes.set(
          roleId,
          await normalizeRoleAssignmentScope(
            manager,
            companyId,
            mergeRoleAssignmentScope(assignment, scope),
            actor,
          ),
        );
      }
    }

    const candidates = roles
      .filter((role) => !existing.has(role.id) || normalizedScopes.has(role.id))
      .map((role) => {
        const window = normalizedScopes.get(role.id) ?? existing.get(role.id);
        return {
          roleId: role.id,
          name: role.name,
          displayName: role.display_name,
          permissions: (role.permissions ?? []).map((p) => p.name),
          validFrom: window?.valid_from ?? null,
          validTo: window?.valid_to ?? null,
        };
      });
    const conflicts =
      companyUserId == null
        ? evaluateRoleConflicts(candidates)
        : await getRoleAssignmentWarnings(manager, companyUserId, candidates);
    for (const role of roles) {
      if (actor && (!existing.has(role.id) || normalizedScopes.has(role.id))) {
        const scope = normalizedScopes.get(role.id) ?? existing.get(role.id);
        assertCanDelegateCompanyReach(
          actor,
          roleDelegatedPermissions(role),
          companyId,
          scope?.scope_type ?? role.default_scope_type,
          scope?.scope_ids,
        );
      }
    }
    if (preview || companyUserId == null) return conflicts;

    for (const roleId of provisioning.role_ids) {
      const scope = normalizedScopes.get(roleId);
      const prior = existing.get(roleId);
      if (prior) {
        if (scope) {
          Object.assign(prior, scope);
          if (actor) prior.assigned_by_user_id = actor.id;
          await roleAssignmentRepository.save(prior);
        }
        continue;
      }
      await roleAssignmentRepository.save(
        roleAssignmentRepository.create({
          company_user_id: companyUserId,
          role_id: roleId,
          ...(scope ?? {}),
          ...(scope && actor ? { assigned_by_user_id: actor.id } : {}),
        }),
      );
    }
    return conflicts;
  }

  private async assignProvisioningBranchAccess(
    companyId: number,
    employee: Employee,
    provisioning: OnboardingProvisioningPayload,
    manager: EntityManager,
  ): Promise<void> {
    if (!provisioning.branch_access_ids?.length) {
      return;
    }
    if (employee.company_user_id === null) {
      throw new BadRequestException(
        'Employee must have a linked company account before assigning branch access',
      );
    }

    const branchIds = provisioning.branch_access_ids;
    const branches = await this.getBranchRepository(manager).count({
      where: {
        id: In(branchIds),
        company_id: companyId,
      },
    });

    if (branches !== branchIds.length) {
      throw new BadRequestException(
        'One or more selected branch access assignments are invalid',
      );
    }

    const branchAccessRepository = this.getBranchAccessRepository(manager);
    for (const branchId of branchIds) {
      const existing = await branchAccessRepository.findOne({
        where: {
          company_user_id: employee.company_user_id,
          branch_id: branchId,
        },
      });

      if (!existing) {
        await branchAccessRepository.save(
          branchAccessRepository.create({
            company_user_id: employee.company_user_id,
            branch_id: branchId,
          }),
        );
      }
    }
  }

  private async assignProvisioningSchedule(
    companyId: number,
    request: Pick<OnboardingRequest, 'planned_start_date'>,
    employee: Employee,
    provisioning: OnboardingProvisioningPayload,
    actor: AuthenticatedUser,
    manager: EntityManager,
  ): Promise<void> {
    const shift =
      provisioning.attendance_mode === OnboardingAttendanceModeEnum.SHIFT
        ? provisioning.shift_assignment
        : undefined;
    const timetable =
      provisioning.attendance_mode === OnboardingAttendanceModeEnum.TIMETABLE
        ? provisioning.timetable_assignment
        : undefined;
    const assignment = shift ?? timetable;
    if (!assignment) return;

    await writeWorkforceAssignment(
      manager,
      companyId,
      actor.companyMembershipId ?? null,
      {
        scope_type: 'EMPLOYEE',
        scope_id: employee.id,
        shift_id: shift?.shift_id,
        timetable_id: timetable?.timetable_id,
        effective_from: this.resolveProvisioningEffectiveFrom(
          request,
          employee,
          assignment.effective_from,
        ),
        effective_to: assignment.effective_to ?? undefined,
        reason: 'Provisioned during onboarding',
      },
      'onboarding',
    );
  }

  private async assignProvisioningDevices(
    companyId: number,
    employee: Employee,
    provisioning: OnboardingProvisioningPayload,
  ): Promise<void> {
    if (!provisioning.device_assignment?.device_ids.length) {
      return;
    }

    const missingDeviceIds: number[] = [];
    for (const deviceId of provisioning.device_assignment.device_ids) {
      const existing =
        await this.getEmployeeDeviceAssignmentRepository().findOne({
          where: {
            companyId,
            employeeId: employee.id,
            deviceId,
          },
        });

      if (!existing) {
        missingDeviceIds.push(deviceId);
      }
    }

    if (!missingDeviceIds.length) {
      return;
    }

    const result = await this.employeeDeviceAssignmentsService.assignDevices(
      companyId,
      employee.id,
      {
        employee_no: provisioning.device_assignment.employee_no,
        access_group_id: provisioning.device_assignment.access_group_id,
        organization_id: provisioning.device_assignment.organization_id,
        valid_enabled: provisioning.device_assignment.valid_enabled,
        valid_begin_time: provisioning.device_assignment.valid_begin_time,
        valid_end_time: provisioning.device_assignment.valid_end_time,
        local_ui_right: provisioning.device_assignment.local_ui_right,
        close_delay_enabled: provisioning.device_assignment.close_delay_enabled,
        max_open_door_time: provisioning.device_assignment.max_open_door_time,
        open_door_time: provisioning.device_assignment.open_door_time,
        user_verify_mode: provisioning.device_assignment.user_verify_mode,
        metadata: provisioning.device_assignment.metadata,
        device_ids: missingDeviceIds,
        sync_now: provisioning.device_assignment.sync_now ?? true,
        continue_on_error:
          provisioning.device_assignment.continue_on_error ?? false,
      },
    );
    if (result.failure_count) {
      throw new Error(
        'Some onboarding device assignments failed; provisioning will retry',
      );
    }
  }

  private async applyProvisioningSelections(
    companyId: number,
    request: OnboardingRequest,
    actor: AuthenticatedUser,
    manager: EntityManager,
  ): Promise<void> {
    const provisioning = this.readProvisioningMetadata(request);
    if (!provisioning) {
      return;
    }

    const employee = await this.getEmployeeRepository(manager).findOneOrFail({
      where: { id: request.employee_id },
      relations: { company_user: true },
    });

    if (provisioning.attendance_policy_id) {
      const policy = await manager.getRepository(AttendancePolicy).findOne({
        where: {
          id: provisioning.attendance_policy_id,
          company_id: companyId,
        },
      });
      if (!policy)
        throw new BadRequestException(
          'Selected attendance policy does not exist for this company',
        );
      employee.metadata = {
        ...(employee.metadata ?? {}),
        attendance_policy_id: policy.id,
      };
      await this.getEmployeeRepository(manager).save(employee);
    }

    if (provisioning.leave_policy_id) {
      const leavePolicy = await manager.getRepository(LeavePolicy).findOne({
        where: {
          id: provisioning.leave_policy_id,
          company_id: companyId,
          status: LeaveRecordStatusEnum.ACTIVE,
        },
      });
      if (!leavePolicy)
        throw new BadRequestException(
          'Selected leave policy is missing or inactive',
        );
    }

    await this.assignProvisioningRoles(
      companyId,
      employee,
      provisioning,
      manager,
      actor,
    );
    await this.assignProvisioningBranchAccess(
      companyId,
      employee,
      provisioning,
      manager,
    );

    await this.assignProvisioningSchedule(
      companyId,
      request,
      employee,
      provisioning,
      actor,
      manager,
    );

    if (provisioning.device_assignment?.device_ids.length) {
      const operations = manager.getRepository(OnboardingProvisioningOperation);
      await operations.upsert(
        {
          company_id: companyId,
          onboarding_request_id: request.id,
          operation_type: ProvisioningType.ASSIGN_DEVICES,
          resource_key: 'devices',
          status: ProvisioningStatus.PENDING,
          payload: { employee_id: employee.id, provisioning },
        },
        ['onboarding_request_id', 'operation_type', 'resource_key'],
      );
    }
  }

  /** After this many failed attempts the operation stops retrying and HR is told via the audit trail. */
  static readonly MAX_DEVICE_PROVISIONING_ATTEMPTS = 8;

  /** 5, 10, 20, 40 ... minutes, capped at 6 hours. */
  static deviceProvisioningBackoffMs(attempt: number): number {
    return Math.min(5 * 60_000 * 2 ** Math.max(attempt - 1, 0), 6 * 3_600_000);
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async retryDeviceProvisioning(): Promise<void> {
    const maxAttempts = OnboardingService.MAX_DEVICE_PROVISIONING_ATTEMPTS;
    const operations = await this.dataSource
      .getRepository(OnboardingProvisioningOperation)
      .createQueryBuilder('operation')
      .where('operation.operation_type = :type', {
        type: ProvisioningType.ASSIGN_DEVICES,
      })
      .andWhere('operation.status IN (:...statuses)', {
        statuses: [ProvisioningStatus.PENDING, ProvisioningStatus.FAILED],
      })
      .andWhere(
        '(operation.next_retry_at IS NULL OR operation.next_retry_at <= NOW())',
      )
      .andWhere('operation.attempt_count < :maxAttempts', { maxAttempts })
      .orderBy('operation.id', 'ASC')
      .take(25)
      .getMany();
    for (const operation of operations) {
      try {
        await this.attemptDeviceProvisioning(operation.id);
      } catch (error) {
        Logger.error(
          'Onboarding device provisioning retry failed',
          error,
          OnboardingService.name,
        );
      }
    }
  }

  /** One locked attempt at an ASSIGN_DEVICES operation (used by the cron and "Retry now"). */
  private async attemptDeviceProvisioning(operationId: number): Promise<void> {
    const maxAttempts = OnboardingService.MAX_DEVICE_PROVISIONING_ATTEMPTS;
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(OnboardingProvisioningOperation);
      // Serialize workers; this is a separate transaction after activation commits.
      const current = await repository.findOne({
        where: { id: operationId },
        lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
      });
      if (
        !current ||
        ![ProvisioningStatus.PENDING, ProvisioningStatus.FAILED].includes(
          current.status,
        ) ||
        (current.next_retry_at && current.next_retry_at > new Date()) ||
        current.attempt_count >= maxAttempts
      )
        return;
      current.attempt_count += 1;
      current.started_at = new Date();
      try {
        const employee = await manager.getRepository(Employee).findOneOrFail({
          where: {
            id: Number(current.payload?.employee_id),
            company_id: current.company_id,
          },
        });
        await this.assignProvisioningDevices(
          current.company_id,
          employee,
          current.payload?.provisioning as OnboardingProvisioningPayload,
        );
        current.status = ProvisioningStatus.COMPLETED;
        current.completed_at = new Date();
        current.last_error = null;
        current.next_retry_at = null;
      } catch (error) {
        current.status = ProvisioningStatus.FAILED;
        current.failed_at = new Date();
        current.last_error =
          error instanceof Error ? error.message : String(error);
        const exhausted = current.attempt_count >= maxAttempts;
        current.next_retry_at = exhausted
          ? null
          : new Date(
              Date.now() +
                OnboardingService.deviceProvisioningBackoffMs(
                  current.attempt_count,
                ),
            );
        if (exhausted) {
          Logger.error(
            `Device provisioning for onboarding request ${current.onboarding_request_id} gave up after ${current.attempt_count} attempts: ${current.last_error}`,
            undefined,
            OnboardingService.name,
          );
          await this.onboardingAuditService.log(
            {
              company_id: current.company_id,
              onboarding_request_id: current.onboarding_request_id,
              action: 'onboarding_request.device_provisioning_failed',
              entity_name: 'onboarding_provisioning_operation',
              entity_id: current.id,
              payload: {
                attempts: current.attempt_count,
                last_error: current.last_error,
                message:
                  'Automatic device assignment stopped retrying. Fix the device issue, then use Retry now on the onboarding request.',
              },
            },
            manager,
          );
        }
      }
      await repository.save(current);
    });
  }

  private mapDeviceProvisioning(operation: OnboardingProvisioningOperation) {
    const maxAttempts = OnboardingService.MAX_DEVICE_PROVISIONING_ATTEMPTS;
    return {
      id: operation.id,
      status: operation.status,
      attempt_count: operation.attempt_count,
      max_attempts: maxAttempts,
      exhausted:
        operation.status === ProvisioningStatus.FAILED &&
        operation.attempt_count >= maxAttempts,
      last_error: operation.last_error,
      next_retry_at: operation.next_retry_at,
      failed_at: operation.failed_at,
      completed_at: operation.completed_at,
      device_count: Array.isArray(
        (operation.payload?.provisioning as OnboardingProvisioningPayload)
          ?.device_assignment?.device_ids,
      )
        ? (operation.payload?.provisioning as OnboardingProvisioningPayload)
            .device_assignment!.device_ids.length
        : 0,
    };
  }

  private findDeviceProvisioningOperation(
    companyId: number,
    onboardingRequestId: number,
  ) {
    return this.dataSource
      .getRepository(OnboardingProvisioningOperation)
      .findOne({
        where: {
          company_id: companyId,
          onboarding_request_id: onboardingRequestId,
          operation_type: ProvisioningType.ASSIGN_DEVICES,
        },
      });
  }

  async getDeviceProvisioningStatus(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);
    const operation = await this.findDeviceProvisioningOperation(
      companyId,
      onboardingRequestId,
    );
    return { data: operation ? this.mapDeviceProvisioning(operation) : null };
  }

  /** HR-triggered retry: gives a failed operation a fresh set of attempts and tries once now. */
  async retryDeviceProvisioningNow(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);
    const existing = await this.findDeviceProvisioningOperation(
      companyId,
      onboardingRequestId,
    );
    if (!existing) {
      throw new NotFoundException(
        'This onboarding request has no device assignment to retry',
      );
    }

    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(OnboardingProvisioningOperation);
      const current = await repository.findOne({
        where: { id: existing.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!current || current.status !== ProvisioningStatus.FAILED) {
        throw new ConflictException(
          current?.status === ProvisioningStatus.COMPLETED
            ? 'Devices are already assigned'
            : 'Device assignment is already queued or running',
        );
      }
      const previousAttempts = current.attempt_count;
      current.attempt_count = 0;
      current.next_retry_at = null;
      current.result = {
        ...(current.result ?? {}),
        manual_retries: Number(current.result?.manual_retries ?? 0) + 1,
        attempts_before_last_manual_retry: previousAttempts,
      };
      await repository.save(current);
      await this.onboardingAuditService.log(
        {
          company_id: companyId,
          onboarding_request_id: onboardingRequestId,
          action: 'onboarding_request.device_provisioning_retried',
          entity_name: 'onboarding_provisioning_operation',
          entity_id: current.id,
          actor,
          payload: { previous_attempts: previousAttempts },
        },
        manager,
      );
    });

    // Try once immediately so HR sees the outcome; later failures fall back
    // to the normal backoff schedule.
    try {
      await this.attemptDeviceProvisioning(existing.id);
    } catch (error) {
      Logger.error(
        `Manual device provisioning retry failed for request ${onboardingRequestId}`,
        error instanceof Error ? error.stack : String(error),
        OnboardingService.name,
      );
    }
    const after = await this.findDeviceProvisioningOperation(
      companyId,
      onboardingRequestId,
    );
    const data = after ? this.mapDeviceProvisioning(after) : null;
    return {
      message:
        data?.status === ProvisioningStatus.COMPLETED
          ? 'Devices assigned successfully.'
          : 'Retry attempted but devices are not assigned yet. It will keep retrying automatically.',
      data,
    };
  }

  private async generateTaskNo(
    onboardingRequestId: number,
    manager?: EntityManager,
  ): Promise<string> {
    const repository = this.getOnboardingTaskRepository(manager);
    const total = await repository.count({
      where: { onboarding_request_id: onboardingRequestId },
    });
    return `TASK-${onboardingRequestId}-${String(total + 1).padStart(3, '0')}`;
  }

  private async validateWorkflowStepReferences(
    companyId: number,
    steps: OnboardingWorkflowStepInputDto[],
    manager?: EntityManager,
  ): Promise<void> {
    const userIds = steps
      .map((s) => s.assigned_user_id)
      .filter((v): v is number => typeof v === 'number');
    const roleIds = steps
      .map((s) => s.assigned_role_id)
      .filter((v): v is number => typeof v === 'number');
    const positionIds = steps
      .map((step) => onboardingPositionId(step.metadata))
      .filter((id): id is number => id !== null);
    for (const step of steps) {
      if (
        step.metadata?.assigned_position_id != null &&
        !onboardingPositionId(step.metadata)
      ) {
        throw new BadRequestException(
          'Assigned position must be a positive integer',
        );
      }
      if (
        onboardingPositionId(step.metadata) &&
        (step.assigned_role_id ||
          step.assigned_user_id ||
          step.assigned_department_id)
      ) {
        throw new BadRequestException(
          'Choose one assignment type for a position-assigned step',
        );
      }
    }
    if (positionIds.length) {
      const repository = (manager ?? this.dataSource.manager).getRepository(
        Position,
      );
      const count = await repository.count({
        where: { id: In([...new Set(positionIds)]), company_id: companyId },
      });
      if (count !== new Set(positionIds).size)
        throw new BadRequestException(
          'One or more assigned positions are invalid',
        );
    }
    const departmentIds = steps
      .map((s) => s.assigned_department_id)
      .filter((v): v is number => typeof v === 'number');

    if (userIds.length) {
      const uniqueUserIds = [...new Set(userIds)];
      const memberships = await this.getCompanyUserRepository(manager).find({
        where: {
          id: In(uniqueUserIds),
          company_id: companyId,
          status: 'active',
        },
        relations: {
          user: true,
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
      if (memberships.length !== uniqueUserIds.length) {
        throw new BadRequestException('One or more assigned users are invalid');
      }

      const membershipById = new Map(
        memberships.map((membership) => [membership.id, membership]),
      );

      for (const step of steps) {
        if (!step.assigned_user_id) {
          continue;
        }

        const membership = membershipById.get(step.assigned_user_id);
        if (!membership) {
          continue;
        }

        const requiredPermission =
          step.step_type === OnboardingStepTypeEnum.SIGN_OFF
            ? 'onboarding_requests:approve'
            : 'onboarding_tasks:complete';
        const permissionNames = new Set<string>();

        membership.permission_assignments?.forEach((assignment) => {
          if (assignment.permission?.name) {
            permissionNames.add(assignment.permission.name);
          }
        });
        membership.role_assignments?.forEach((assignment) => {
          if (!isAssignmentActive(assignment)) return;
          assignment.role?.permissions?.forEach((permission) => {
            if (permission?.name) {
              permissionNames.add(permission.name);
            }
          });
        });

        if (!hasPermission(Array.from(permissionNames), requiredPermission)) {
          const assigneeName = [
            membership.user?.first_name,
            membership.user?.last_name,
          ]
            .filter(Boolean)
            .join(' ')
            .trim();
          throw new BadRequestException({
            statusCode: 400,
            code: 'ONBOARDING_ASSIGNEE_PERMISSION_REQUIRED',
            message: `${assigneeName || `User #${membership.user_id}`} cannot be assigned to "${step.name}" because they do not have ${requiredPermission}.`,
            assigned_user_id: membership.id,
            required_permission: requiredPermission,
            permission_fix_path: `/dashboard/companies?membership_id=${membership.id}&permission=${encodeURIComponent(requiredPermission)}`,
          });
        }
      }
    }

    if (roleIds.length) {
      const count = await this.getRoleRepository(manager).count({
        where: [
          { id: In([...new Set(roleIds)]), company_id: companyId },
          { id: In([...new Set(roleIds)]), company_id: IsNull() },
        ],
      });
      if (count !== new Set(roleIds).size) {
        throw new BadRequestException('One or more assigned roles are invalid');
      }
    }

    if (departmentIds.length) {
      const count = await this.getDepartmentRepository(manager).count({
        where: {
          id: In([...new Set(departmentIds)]),
          company_id: companyId,
        },
      });
      if (count !== new Set(departmentIds).size) {
        throw new BadRequestException(
          'One or more assigned departments are invalid',
        );
      }
    }

    for (const step of steps) {
      this.validateWorkflowStepRules(step);
    }
  }

  private mapWorkflow(entity: OnboardingWorkflow) {
    return {
      id: entity.id,
      company_id: entity.company_id,
      name: entity.name,
      description: entity.description,
      version: entity.version,
      root_workflow_id: entity.root_workflow_id,
      is_default: entity.is_default,
      is_locked: entity.is_locked,
      locked_at: entity.locked_at,
      created_by_company_user_id: entity.created_by_company_user_id,
      status: entity.status,
      created_at: entity.created_at,
      updated_at: entity.updated_at,
      steps: entity.steps?.map((step) => this.mapWorkflowStep(step)) ?? [],
    };
  }

  private mapWorkflowStep(entity: OnboardingWorkflowStep) {
    return {
      id: entity.id,
      workflow_id: entity.workflow_id,
      step_order: entity.step_order,
      name: entity.name,
      description: entity.description,
      step_type: entity.step_type,
      task_type: entity.task_type,
      assigned_role_id: entity.assigned_role_id,
      assigned_user_id: entity.assigned_user_id,
      assigned_department_id: entity.assigned_department_id,
      is_required: entity.is_required,
      due_days: entity.due_days,
      required_document_type_code: entity.required_document_type_code,
      requires_verified_document: entity.requires_verified_document,
      completion_evidence_required: entity.completion_evidence_required,
      requires_employee_acknowledgement:
        entity.requires_employee_acknowledgement,
      metadata: entity.metadata,
      created_at: entity.created_at,
    };
  }

  private async findOnboardingWorkflowOrFail(
    companyId: number,
    workflowId: number,
    manager?: EntityManager,
  ): Promise<OnboardingWorkflow> {
    const repository = this.getOnboardingWorkflowRepository(manager);
    const workflow = await repository.findOne({
      where: {
        id: workflowId,
        company_id: companyId,
      },
      relations: {
        steps: true,
      },
      order: {
        steps: {
          step_order: 'ASC',
          id: 'ASC',
        },
      },
    });

    if (!workflow) {
      throw new NotFoundException('Onboarding workflow not found');
    }

    return workflow;
  }

  private async assertWorkflowStepsUnused(
    workflowId: number,
    manager: EntityManager,
  ): Promise<void> {
    const [tasks, approvals] = await Promise.all([
      this.getOnboardingTaskRepository(manager).count({
        where: { workflow_step: { workflow_id: workflowId } },
      }),
      this.getOnboardingApprovalRepository(manager).count({
        where: { workflow_step: { workflow_id: workflowId } },
      }),
    ]);
    if (tasks || approvals) {
      throw new ConflictException(
        'This workflow has been used. Clone it before changing its steps; existing assignments must be preserved.',
      );
    }
  }

  private async findOnboardingWorkflowStepOrFail(
    workflowId: number,
    stepId: number,
    manager?: EntityManager,
  ): Promise<OnboardingWorkflowStep> {
    const repository = this.getOnboardingWorkflowStepRepository(manager);
    const step = await repository.findOne({
      where: {
        id: stepId,
        workflow_id: workflowId,
      },
    });

    if (!step) {
      throw new NotFoundException('Onboarding workflow step not found');
    }

    return step;
  }

  private async shiftWorkflowStepLevelsDown(
    workflowId: number,
    fromOrder: number,
    manager?: EntityManager,
  ): Promise<void> {
    const repository = this.getOnboardingWorkflowStepRepository(manager);
    const candidates = await repository.find({
      where: { workflow_id: workflowId },
      order: { step_order: 'ASC', id: 'ASC' },
    });

    for (const candidate of candidates) {
      if (candidate.step_order > fromOrder) {
        candidate.step_order -= 1;
        await repository.save(candidate);
      }
    }
  }

  private async moveWorkflowStepLevel(
    workflowId: number,
    stepId: number,
    currentOrder: number,
    targetOrder: number,
    manager?: EntityManager,
  ): Promise<void> {
    if (currentOrder === targetOrder) return;

    const repository = this.getOnboardingWorkflowStepRepository(manager);
    const allSteps = await repository.find({
      where: { workflow_id: workflowId },
      order: { step_order: 'ASC', id: 'ASC' },
    });

    if (targetOrder > currentOrder) {
      const range = allSteps
        .filter(
          (step) =>
            step.id !== stepId &&
            step.step_order > currentOrder &&
            step.step_order <= targetOrder,
        )
        .sort((l, r) => l.step_order - r.step_order);

      for (const candidate of range) {
        candidate.step_order -= 1;
        await repository.save(candidate);
      }
      return;
    }

    const range = allSteps
      .filter(
        (step) =>
          step.id !== stepId &&
          step.step_order >= targetOrder &&
          step.step_order < currentOrder,
      )
      .sort((l, r) => r.step_order - l.step_order);

    for (const candidate of range) {
      candidate.step_order += 1;
      await repository.save(candidate);
    }
  }

  private buildStepValidationPayload(
    existingStep: OnboardingWorkflowStep,
    dto: UpdateOnboardingWorkflowStepDto,
  ): OnboardingWorkflowStepInputDto {
    return {
      name: dto.name ?? existingStep.name,
      description: dto.description ?? existingStep.description ?? undefined,
      step_type: dto.step_type ?? existingStep.step_type,
      task_type: dto.task_type ?? existingStep.task_type,
      assigned_role_id:
        (dto.assigned_role_id !== undefined
          ? dto.assigned_role_id
          : existingStep.assigned_role_id) ?? undefined,
      assigned_user_id:
        (dto.assigned_user_id !== undefined
          ? dto.assigned_user_id
          : existingStep.assigned_user_id) ?? undefined,
      assigned_department_id:
        (dto.assigned_department_id !== undefined
          ? dto.assigned_department_id
          : existingStep.assigned_department_id) ?? undefined,
      is_required: dto.is_required ?? existingStep.is_required,
      due_days: dto.due_days ?? existingStep.due_days ?? undefined,
      required_document_type_code:
        dto.required_document_type_code ??
        existingStep.required_document_type_code ??
        undefined,
      requires_verified_document:
        dto.requires_verified_document ??
        existingStep.requires_verified_document,
      completion_evidence_required:
        dto.completion_evidence_required ??
        existingStep.completion_evidence_required,
      requires_employee_acknowledgement:
        dto.requires_employee_acknowledgement ??
        existingStep.requires_employee_acknowledgement,
      metadata: dto.metadata ?? existingStep.metadata ?? undefined,
    };
  }

  private mapTask(entity: OnboardingTask) {
    return {
      id: entity.id,
      onboarding_request_id: entity.onboarding_request_id,
      workflow_step_id: entity.workflow_step_id,
      task_no: entity.task_no,
      title: entity.title,
      description: entity.description,
      task_type: entity.task_type,
      status: entity.status,
      is_required: entity.is_required,
      assigned_department_id: entity.assigned_department_id,
      assigned_company_user_id: entity.assigned_company_user_id,
      required_document_type_code: entity.required_document_type_code,
      requires_verified_document: entity.requires_verified_document,
      completion_evidence_required: entity.completion_evidence_required,
      evidence_document_id: entity.evidence_document_id,
      completion_data: entity.completion_data,
      due_date: entity.due_date,
      started_at: entity.started_at,
      completed_at: entity.completed_at,
      cancelled_at: entity.cancelled_at,
      completion_notes: entity.completion_notes,
      last_reminder_at: entity.last_reminder_at,
      reminder_count: entity.reminder_count,
      last_escalated_at: entity.last_escalated_at,
      escalation_count: entity.escalation_count,
      version: entity.version,
    };
  }

  private mapApproval(entity: OnboardingApproval) {
    return {
      id: entity.id,
      onboarding_request_id: entity.onboarding_request_id,
      workflow_step_id: entity.workflow_step_id,
      approval_level: entity.approval_level,
      approver_company_user_id: entity.approver_company_user_id,
      original_approver_company_user_id:
        entity.original_approver_company_user_id,
      delegated_from_company_user_id: entity.delegated_from_company_user_id,
      status: entity.status,
      comments: entity.comments,
      signature_url: entity.signature_url,
      acted_at: entity.acted_at,
      delegated_at: entity.delegated_at,
      delegation_reason: entity.delegation_reason,
      due_at: entity.due_at,
      last_reminder_at: entity.last_reminder_at,
      reminder_count: entity.reminder_count,
      last_escalated_at: entity.last_escalated_at,
      escalation_count: entity.escalation_count,
      version: entity.version,
      approver: entity.approver?.user
        ? {
            id: entity.approver.user.id,
            first_name: entity.approver.user.first_name,
            last_name: entity.approver.user.last_name,
            email: entity.approver.user.email,
          }
        : null,
      workflow_step: entity.workflow_step
        ? {
            id: entity.workflow_step.id,
            name: entity.workflow_step.name,
            step_type: entity.workflow_step.step_type,
          }
        : null,
    };
  }

  private mapDocument(entity: Document) {
    return {
      id: entity.id,
      company_id: entity.company_id,
      entity_type: entity.entity_type,
      entity_id: entity.entity_id,
      module: entity.module,
      document_type: entity.document_type,
      title: entity.title,
      description: entity.description,
      file_name: entity.file_name,
      original_file_name: entity.original_file_name,
      mime_type: entity.mime_type,
      file_extension: entity.file_extension,
      file_size: entity.file_size,
      file_path:
        `/api/onboarding/requests/${entity.entity_id}` +
        `/documents/${entity.id}/download`,
      is_verified: entity.is_verified,
      verified_at: entity.verified_at,
      verified_by_company_user_id: entity.verified_by_company_user_id,
      uploaded_by_company_user_id: entity.uploaded_by_company_user_id,
      expiry_date: entity.expiry_date,
      review_status:
        typeof entity.metadata?.onboarding_review_status === 'string'
          ? entity.metadata.onboarding_review_status
          : entity.is_verified
            ? 'approved'
            : 'submitted',
      review_comment:
        typeof entity.metadata?.onboarding_review_comment === 'string'
          ? entity.metadata.onboarding_review_comment
          : null,
      metadata: entity.metadata,
      created_at: entity.created_at,
      updated_at: entity.updated_at,
    };
  }

  private reviewDisplayValue(value: unknown): string {
    if (value === null || value === undefined || value === '') return '-';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'string' || typeof value === 'number') {
      return String(value);
    }
    return JSON.stringify(value);
  }

  private reviewList(values: string[]): string {
    return values.filter((value) => value.trim()).join('; ') || '-';
  }

  private resolveEmployeeReviewDocumentSection(
    documentType: string | null | undefined,
    metadata?: Record<string, unknown> | null,
  ): (typeof EMPLOYEE_DETAIL_SECTIONS)[number][0] | null {
    const explicitSection =
      typeof metadata?.onboarding_section === 'string'
        ? metadata.onboarding_section.trim().toLowerCase()
        : '';
    if (EMPLOYEE_DETAIL_SECTIONS.some(([key]) => key === explicitSection)) {
      return explicitSection as (typeof EMPLOYEE_DETAIL_SECTIONS)[number][0];
    }

    const normalizedType = (documentType ?? '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    if (
      ['id', 'identity', 'identity_document', 'passport'].includes(
        normalizedType,
      )
    ) {
      return 'identification';
    }
    if (
      [
        'certificate',
        'academic_certificate',
        'professional_certificate',
      ].includes(normalizedType)
    ) {
      return 'education';
    }
    if (['cv', 'curriculum_vitae', 'resume'].includes(normalizedType)) {
      return 'experience';
    }
    if (
      ['offer_letter', 'contract', 'employment_contract'].includes(
        normalizedType,
      )
    ) {
      return 'assignment';
    }
    if (['bank_document', 'bank_statement'].includes(normalizedType)) {
      return 'banking';
    }
    return null;
  }

  private buildEmployeeDetailReview(
    entity: OnboardingRequest,
    onboardingDocuments: Document[] = [],
  ) {
    const employee = entity.employee;
    const metadata = recordValue(entity.metadata);
    const review = recordValue(metadata.employee_details_review);
    const decisions = recordValue(review.sections);
    const field = (label: string, value: unknown) => ({
      label,
      value: this.reviewDisplayValue(value),
    });
    const attachmentsBySection: Record<
      (typeof EMPLOYEE_DETAIL_SECTIONS)[number][0],
      Array<Record<string, unknown>>
    > = {
      personal: [],
      assignment: [],
      contacts: [],
      family: [],
      identification: [],
      banking: [],
      education: [],
      experience: [],
    };

    onboardingDocuments.forEach((document) => {
      const section = this.resolveEmployeeReviewDocumentSection(
        document.document_type,
      );
      if (!section) return;
      attachmentsBySection[section].push({
        id: document.id,
        source: 'onboarding',
        title: document.title,
        original_file_name: document.original_file_name,
        mime_type: document.mime_type,
        file_size: document.file_size,
        document_type: document.document_type,
        download_url: `/api/onboarding/requests/${entity.id}/documents/${document.id}/download`,
      });
    });

    employee?.documents?.forEach((document) => {
      const metadata = recordValue(document.metadata);
      if (metadata.archived === true) return;
      if (document.retention_until && document.retention_until <= new Date()) {
        return;
      }
      const section = this.resolveEmployeeReviewDocumentSection(
        document.type,
        metadata,
      );
      if (!section) return;
      attachmentsBySection[section].push({
        id: document.id,
        source: 'employee_profile',
        title: document.title,
        original_file_name: document.original_file_name,
        mime_type: document.mime_type,
        file_size: document.file_size,
        document_type: document.type,
        download_url: `/api/employees/${employee.id}/documents/${document.id}/download`,
      });
    });
    const fieldsBySection: Record<
      (typeof EMPLOYEE_DETAIL_SECTIONS)[number][0],
      Array<{ label: string; value: string }>
    > = {
      personal: [
        field('First name', employee?.first_name),
        field('Middle name', employee?.middle_name),
        field('Last name', employee?.last_name),
        field('Preferred name', employee?.preferred_name),
        field('Gender', employee?.gender),
        field('Date of birth', employee?.date_of_birth),
        field('Marital status', employee?.marital_status),
        field('Nationality', employee?.nationality),
      ],
      assignment: [
        field('Employee number', employee?.employee_no),
        field('Branch', employee?.primary_branch?.name),
        field('Department', employee?.primary_department?.name),
        field('Position', employee?.primary_position?.name),
        field('Employment type', employee?.employment_type),
        field('Hire date', employee?.hire_date),
        field(
          'Reports to',
          employee?.manager
            ? `${employee.manager.first_name} ${employee.manager.last_name}`.trim()
            : null,
        ),
      ],
      contacts: [
        field(
          'Contacts',
          this.reviewList(
            employee?.contacts?.map((contact) =>
              [
                contact.contact_type,
                contact.email,
                contact.phone_number,
                contact.is_primary ? 'primary' : '',
              ]
                .filter(Boolean)
                .join(' · '),
            ) ?? [],
          ),
        ),
        field(
          'Addresses',
          this.reviewList(
            employee?.addresses?.map((address) =>
              [
                address.address_type,
                address.address_line_1,
                address.address_line_2,
                address.city,
                address.state,
                address.country,
                address.postal_code,
              ]
                .filter(Boolean)
                .join(', '),
            ) ?? [],
          ),
        ),
      ],
      family: [
        field(
          'Family & Contacts',
          this.reviewList(
            (employee?.relatives ?? [])
              .filter(isActiveFamilyContact)
              .map((contact) =>
                contactDesignations(contact)
                  .map(
                    (role) =>
                      ({
                        relative: 'Relative',
                        next_of_kin: 'Next of kin',
                        emergency_contact: 'Emergency contact',
                      })[role],
                  )
                  .join(' · '),
              )
              .filter(Boolean),
          ),
        ),
      ],
      identification: [
        field(
          'Identification documents',
          this.reviewList(
            employee?.identifications?.map((identification) =>
              [
                identification.identification_type,
                identification.identification_number,
                identification.issued_country,
                identification.expiry_date
                  ? `expires ${identification.expiry_date}`
                  : '',
              ]
                .filter(Boolean)
                .join(' · '),
            ) ?? [],
          ),
        ),
      ],
      banking: [
        field(
          'Bank and mobile money accounts',
          this.reviewList(
            employee?.bank_accounts?.map((account) =>
              [
                account.bank_name ?? account.mobile_money_provider,
                account.account_name,
                account.account_number,
                account.branch_name,
                account.account_currency,
              ]
                .filter(Boolean)
                .join(' · '),
            ) ?? [],
          ),
        ),
      ],
      education: [
        field(
          'Academic qualifications',
          this.reviewList(
            employee?.academic_qualifications?.map((qualification) =>
              [
                qualification.education_level,
                qualification.degree_or_certificate,
                qualification.field_of_study,
                qualification.institution_name,
              ]
                .filter(Boolean)
                .join(' · '),
            ) ?? [],
          ),
        ),
        field(
          'Professional qualifications',
          this.reviewList(
            employee?.professional_qualifications?.map((qualification) =>
              [
                qualification.programme_name,
                qualification.issuing_organization,
                qualification.institution_name,
                qualification.issue_date,
              ]
                .filter(Boolean)
                .join(' · '),
            ) ?? [],
          ),
        ),
      ],
      experience: [
        field(
          'Previous employment',
          this.reviewList(
            employee?.experience_details?.map((experience) =>
              [
                experience.company_name,
                experience.job_title,
                experience.start_date,
                experience.currently_working ? 'current' : experience.end_date,
                experience.responsibilities_description,
              ]
                .filter(Boolean)
                .join(' · '),
            ) ?? [],
          ),
        ),
      ],
    };

    return {
      status:
        typeof review.status === 'string' ? review.status : 'not_submitted',
      not_provided_items: Array.isArray(review.not_provided_items)
        ? review.not_provided_items.filter(
            (item): item is string => typeof item === 'string',
          )
        : [],
      submitted_at:
        typeof review.submitted_at === 'string' ? review.submitted_at : null,
      reviewed_at:
        typeof review.reviewed_at === 'string' ? review.reviewed_at : null,
      workflow_started_before_approval:
        recordValue(metadata.workflow_start).incomplete_details_override ===
        true,
      sections: EMPLOYEE_DETAIL_SECTIONS.map(([key, label]) => {
        const decision = recordValue(decisions[key]);
        return {
          key,
          label,
          status:
            typeof decision.status === 'string' ? decision.status : 'pending',
          comment:
            typeof decision.comment === 'string' ? decision.comment : null,
          reviewed_at:
            typeof decision.reviewed_at === 'string'
              ? decision.reviewed_at
              : null,
          fields: fieldsBySection[key],
          previous_fields: Array.isArray(decision.reviewed_fields)
            ? decision.reviewed_fields
            : [],
          attachments: attachmentsBySection[key],
        };
      }),
    };
  }

  private mapRequest(entity: OnboardingRequest, documents: Document[] = []) {
    return {
      id: entity.id,
      company_id: entity.company_id,
      employee_id: entity.employee_id,
      candidate_id: entity.candidate_id ?? null,
      workflow_id: entity.workflow_id,
      workflow_version: entity.workflow_version,
      onboarding_no: entity.onboarding_no,
      title: entity.title,
      description: entity.description,
      planned_start_date: entity.planned_start_date,
      planned_completion_date: entity.planned_completion_date,
      current_approval_level: entity.current_approval_level,
      status: entity.status,
      progress_percentage: entity.progress_percentage,
      rejection_reason: entity.rejection_reason,
      submitted_at: entity.submitted_at,
      started_at: entity.started_at,
      completed_at: entity.completed_at,
      cancelled_at: entity.cancelled_at,
      created_by_company_user_id: entity.created_by_company_user_id,
      finalized_by_company_user_id: entity.finalized_by_company_user_id,
      workflow_snapshot: entity.workflow_snapshot,
      readiness_snapshot: entity.readiness_snapshot,
      readiness_checked_at: entity.readiness_checked_at,
      employee_acknowledged_at: entity.employee_acknowledged_at,
      employee_acknowledged_by_user_id: entity.employee_acknowledged_by_user_id,
      employee_acknowledgement_version: entity.employee_acknowledgement_version,
      employee_acknowledgement_document_id:
        entity.employee_acknowledgement_document_id,
      employee_acknowledgement_document_hash:
        entity.employee_acknowledgement_document_hash,
      employee_acknowledgement_ip: entity.employee_acknowledgement_ip,
      activation_requested_at: entity.activation_requested_at,
      activation_started_at: entity.activation_started_at,
      activation_failed_at: entity.activation_failed_at,
      activation_failure_reason: entity.activation_failure_reason,
      activation_attempt_count: entity.activation_attempt_count,
      activation_worker_id: entity.activation_worker_id,
      metadata: entity.metadata,
      provisioning: this.readProvisioningMetadata(entity),
      employee_details_review: this.buildEmployeeDetailReview(
        entity,
        documents,
      ),
      version: entity.version,
      created_at: entity.created_at,
      updated_at: entity.updated_at,
      employee: entity.employee
        ? {
            id: entity.employee.id,
            employee_no: entity.employee.employee_no,
            first_name: entity.employee.first_name,
            last_name: entity.employee.last_name,
            employment_status: entity.employee.employment_status,
            primary_department: entity.employee.primary_department
              ? {
                  id: entity.employee.primary_department.id,
                  name: entity.employee.primary_department.name,
                }
              : null,
            position: entity.employee.primary_position
              ? {
                  id: entity.employee.primary_position.id,
                  name: entity.employee.primary_position.name,
                }
              : null,
          }
        : null,
      employee_documents:
        entity.employee?.documents?.map((document) => ({
          id: document.id,
          employee_id: document.employee_id,
          source: 'employee_profile',
          type: document.type,
          title: document.title,
          original_file_name: document.original_file_name,
          mime_type: document.mime_type,
          file_size: document.file_size,
          classification: document.classification,
          notes: document.notes,
          metadata: document.metadata,
          retention_until: document.retention_until,
          uploaded_at: document.uploaded_at,
          download_url: `/api/employees/${document.employee_id}/documents/${document.id}/download`,
        })) ?? [],
      workflow: entity.workflow
        ? {
            id: entity.workflow.id,
            name: entity.workflow.name,
            status: entity.workflow.status,
          }
        : null,
      tasks: entity.tasks?.map((task) => this.mapTask(task)) ?? [],
      approvals:
        entity.approvals?.map((approval) => this.mapApproval(approval)) ?? [],
      documents: documents.map((document) => this.mapDocument(document)),
    };
  }

  private async calculateProgressSummary(
    onboardingRequestId: number,
    manager?: EntityManager,
  ): Promise<ProgressSummary> {
    const taskRepository = this.getOnboardingTaskRepository(manager);
    const approvalRepository = this.getOnboardingApprovalRepository(manager);

    const tasks = await taskRepository.find({
      where: { onboarding_request_id: onboardingRequestId },
    });
    const approvals = await approvalRepository.find({
      where: { onboarding_request_id: onboardingRequestId },
    });

    const totalTasks = tasks.length;
    const completedTasks = tasks.filter(
      (task) => task.status === OnboardingTaskStatusEnum.COMPLETED,
    ).length;

    const actionableApprovals = approvals.filter(
      (approval) => approval.status !== OnboardingApprovalStatusEnum.SKIPPED,
    );
    const totalApprovals = actionableApprovals.length;
    const approvedApprovals = actionableApprovals.filter(
      (approval) => approval.status === OnboardingApprovalStatusEnum.APPROVED,
    ).length;

    const totalUnits = totalTasks + totalApprovals;
    const completedUnits = completedTasks + approvedApprovals;
    const progress = totalUnits ? (completedUnits / totalUnits) * 100 : 0;

    return {
      total_tasks: totalTasks,
      completed_tasks: completedTasks,
      total_approvals: totalApprovals,
      approved_approvals: approvedApprovals,
      progress_percentage: progress.toFixed(2),
    };
  }

  private async updateRequestProgress(
    onboardingRequest: OnboardingRequest,
    manager?: EntityManager,
  ): Promise<ProgressSummary> {
    if (onboardingRequest.status === OnboardingRequestStatusEnum.COMPLETED) {
      onboardingRequest.progress_percentage = '100.00';
      await this.getOnboardingRequestRepository(manager).save(
        onboardingRequest,
      );
      return {
        total_tasks: 0,
        completed_tasks: 0,
        total_approvals: 0,
        approved_approvals: 0,
        progress_percentage: onboardingRequest.progress_percentage,
      };
    }

    const summary = await this.calculateProgressSummary(
      onboardingRequest.id,
      manager,
    );
    onboardingRequest.progress_percentage = summary.progress_percentage;
    await this.getOnboardingRequestRepository(manager).save(onboardingRequest);
    return summary;
  }

  private async loadOnboardingDocuments(
    companyId: number,
    onboardingRequestId: number,
    manager?: EntityManager,
  ): Promise<Document[]> {
    return this.getDocumentRepository(manager).find({
      where: {
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: onboardingRequestId,
      },
      order: { created_at: 'DESC' },
    });
  }

  private async assertCanCompleteTask(
    actor: AuthenticatedUser,
    task: OnboardingTask,
    onboardingEmployeeCompanyUserId?: number | null,
  ): Promise<void> {
    const assignedDepartmentId = task.assigned_department_id;

    if (
      task.assigned_company_user_id &&
      actor.companyMembershipId === task.assigned_company_user_id
    ) {
      return;
    }

    // A department assignment is work performed for the new employee, not by
    // the new employee. Even when they belong to that department, the subject
    // of the onboarding request must not receive or complete its team task.
    if (
      assignedDepartmentId &&
      onboardingEmployeeCompanyUserId &&
      actor.companyMembershipId === onboardingEmployeeCompanyUserId
    ) {
      throw new ForbiddenException(
        'The onboarding employee cannot complete their own department task',
      );
    }

    if (
      this.hrAccessService.hasCompanyScope(actor) &&
      hasPermission(actor.permissions, 'onboarding_tasks:complete')
    ) {
      return;
    }

    const positionId = onboardingPositionId(task.workflow_step?.metadata);
    if (positionId) {
      const members = await resolvePositionMembers(
        this.companyUserRepository,
        actor.companyId!,
        positionId,
      );
      if (members.some((member) => member.id === actor.companyMembershipId))
        return;
      throw new ForbiddenException(
        'This task is assigned to a different position',
      );
    }

    if (assignedDepartmentId && actor.employeeId) {
      const belongsToDepartment = await this.employeeRepository
        .createQueryBuilder('employee')
        .leftJoin('employee.department_assignments', 'departmentAssignment')
        .where('employee.id = :employeeId', { employeeId: actor.employeeId })
        .andWhere(
          '(employee.primary_department_id = :departmentId OR departmentAssignment.department_id = :departmentId)',
          { departmentId: assignedDepartmentId },
        )
        .getExists();

      if (belongsToDepartment) {
        return;
      }
    }

    if (
      assignedDepartmentId &&
      (await this.hrAccessService
        .getAccessibleDepartmentIds(actor)
        .then((ids) => ids?.includes(assignedDepartmentId) ?? false))
    ) {
      return;
    }

    const assignedRoleId =
      task.assigned_company_user_id || task.assigned_department_id
        ? null
        : (task.workflow_step?.assigned_role_id ?? null);
    if (assignedRoleId && actor.companyMembershipId) {
      const hasAssignedRole = await this.companyUserRoleRepository.exists({
        where: {
          company_user_id: actor.companyMembershipId,
          role_id: assignedRoleId,
        },
      });
      if (hasAssignedRole) {
        return;
      }
    }

    if (
      !task.assigned_company_user_id &&
      !task.assigned_department_id &&
      !assignedRoleId &&
      hasPermission(actor.permissions, 'onboarding_tasks:complete')
    ) {
      return;
    }

    throw new ForbiddenException(
      'You are not allowed to complete this onboarding task',
    );
  }

  private async resolveTaskRecipients(
    companyId: number,
    assignment: {
      assigned_user_id?: number | null;
      assigned_role_id?: number | null;
      assigned_department_id?: number | null;
      metadata?: Record<string, unknown> | null;
    },
    excludedCompanyUserId?: number | null,
    manager?: EntityManager,
  ): Promise<CompanyUser[]> {
    const positionId = onboardingPositionId(assignment.metadata);
    if (positionId) {
      const members = await resolvePositionMembers(
        manager?.getRepository(CompanyUser) ?? this.companyUserRepository,
        companyId,
        positionId,
      );
      return excludedCompanyUserId
        ? members.filter((member) => member.id !== excludedCompanyUserId)
        : members;
    }
    const conditions: string[] = [];
    const parameters: Record<string, number> = { companyId };
    const repository =
      manager?.getRepository(CompanyUser) ?? this.companyUserRepository;
    const query = repository
      .createQueryBuilder('companyUser')
      .innerJoinAndSelect('companyUser.user', 'user')
      .where('companyUser.company_id = :companyId', { companyId })
      .andWhere("LOWER(companyUser.status) = 'active'")
      .distinct(true);

    if (assignment.assigned_user_id) {
      conditions.push('companyUser.id = :assignedUserId');
      parameters.assignedUserId = assignment.assigned_user_id;
    } else if (assignment.assigned_department_id) {
      query
        .leftJoin('companyUser.employee', 'employee')
        .leftJoin('employee.department_assignments', 'departmentAssignment');
      conditions.push('employee.primary_department_id = :assignedDepartmentId');
      conditions.push(
        'departmentAssignment.department_id = :assignedDepartmentId',
      );
      parameters.assignedDepartmentId = assignment.assigned_department_id;
    } else if (assignment.assigned_role_id) {
      query.leftJoin(
        'companyUser.role_assignments',
        'roleAssignment',
        activeRoleAssignmentSql('roleAssignment'),
      );
      conditions.push('roleAssignment.role_id = :assignedRoleId');
      parameters.assignedRoleId = assignment.assigned_role_id;
    }

    if (!conditions.length) {
      return [];
    }

    if (!assignment.assigned_user_id && excludedCompanyUserId) {
      query.andWhere('companyUser.id != :excludedCompanyUserId', {
        excludedCompanyUserId,
      });
    }

    return query.andWhere(`(${conditions.join(' OR ')})`, parameters).getMany();
  }

  private emitTaskAssignedToRecipients(input: {
    recipients: CompanyUser[];
    employeeName: string;
    task: OnboardingTask;
    companyId: number;
    onboardingRequestId: number;
    senderCompanyUserId: number | null;
  }): void {
    const frontendUrl = this.configService.get<string>('APP_FRONTEND_URL')!;
    const taskUrl = `${frontendUrl.replace(/\/$/, '')}/dashboard/me/requests/actions`;

    for (const companyUser of input.recipients) {
      const assignee = companyUser.user;
      const assigneeName =
        `${assignee.first_name ?? ''} ${assignee.last_name ?? ''}`.trim() ||
        assignee.email ||
        'Team member';

      this.eventEmitter.emit(
        OnboardingTaskAssignedEvent.EVENT,
        new OnboardingTaskAssignedEvent(
          assigneeName,
          assignee.email?.trim() ?? '',
          input.employeeName,
          input.task.title,
          input.task.description,
          input.task.due_date,
          taskUrl,
          input.companyId,
          input.onboardingRequestId,
          input.task.id,
          companyUser.id,
          input.senderCompanyUserId,
          input.task.task_no,
        ),
      );
    }
  }

  private async synchronizeDocumentTasks(
    companyId: number,
    onboardingRequestId: number,
    manager?: EntityManager,
  ): Promise<void> {
    const taskRepository = this.getOnboardingTaskRepository(manager);
    const tasks = await taskRepository.find({
      where: {
        onboarding_request_id: onboardingRequestId,
        task_type: OnboardingTaskTypeEnum.DOCUMENT,
      },
    });

    if (!tasks.length) {
      return;
    }

    const documents = await this.loadOnboardingDocuments(
      companyId,
      onboardingRequestId,
      manager,
    );

    for (const task of tasks) {
      const matchingDocuments = documents.filter((document) => {
        if (
          document.metadata?.onboarding_review_status === 'rejected' ||
          document.metadata?.onboarding_review_status === 'superseded'
        ) {
          return false;
        }
        if (
          task.required_document_type_code &&
          document.document_type !== task.required_document_type_code
        ) {
          return false;
        }

        if (task.requires_verified_document && !document.is_verified) {
          return false;
        }

        return true;
      });

      const matchedDocument = matchingDocuments[0] ?? null;
      const shouldBeCompleted = Boolean(matchedDocument);

      if (
        shouldBeCompleted &&
        task.status !== OnboardingTaskStatusEnum.COMPLETED
      ) {
        task.status = OnboardingTaskStatusEnum.COMPLETED;
        task.started_at = task.started_at ?? new Date();
        task.completed_at = new Date();
        task.completion_notes =
          task.completion_notes ??
          'Completed automatically from onboarding documents';
        task.evidence_document_id = matchedDocument?.id ?? null;
        await taskRepository.save(task);
        continue;
      }

      if (
        !shouldBeCompleted &&
        task.status === OnboardingTaskStatusEnum.COMPLETED
      ) {
        task.status = OnboardingTaskStatusEnum.PENDING;
        task.completed_at = null;
        task.completed_by_company_user_id = null;
        task.completion_notes = null;
        task.evidence_document_id = null;
        await taskRepository.save(task);
      }
    }
  }

  private async createTasksFromWorkflowSteps(
    onboardingRequest: OnboardingRequest,
    steps: OnboardingWorkflowStep[],
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<void> {
    const taskRepository = this.getOnboardingTaskRepository(manager);
    for (const step of steps) {
      if (step.step_type === OnboardingStepTypeEnum.SIGN_OFF) {
        continue;
      }

      const dueDate = step.due_days
        ? new Date(Date.now() + step.due_days * 86400000)
        : null;
      const checklistItems = this.readWorkflowChecklistItems(step.metadata);
      const taskDefinitions = checklistItems.length
        ? checklistItems.map((item, index) => ({
            title: `${step.name} — ${index + 1}. ${item.name}`,
            description:
              [step.description, item.description]
                .filter((value): value is string => Boolean(value?.trim()))
                .join('\n\n') || null,
          }))
        : [{ title: step.name, description: step.description }];

      for (const taskDefinition of taskDefinitions) {
        const taskNo = await this.generateTaskNo(onboardingRequest.id, manager);
        await taskRepository.save(
          taskRepository.create({
            onboarding_request_id: onboardingRequest.id,
            workflow_step_id: step.id,
            task_no: taskNo,
            title: taskDefinition.title,
            description: taskDefinition.description,
            task_type: this.resolveWorkflowTaskType(
              step.step_type,
              step.task_type,
            ),
            status: OnboardingTaskStatusEnum.PENDING,
            is_required: step.is_required,
            assigned_department_id: step.assigned_department_id ?? null,
            assigned_company_user_id: step.assigned_user_id ?? null,
            required_document_type_code:
              step.required_document_type_code ?? null,
            requires_verified_document: step.requires_verified_document,
            completion_evidence_required: step.completion_evidence_required,
            due_date: dueDate,
            created_by_company_user_id: actor.companyMembershipId ?? null,
          }),
        );
      }
    }

    await this.synchronizeDocumentTasks(
      onboardingRequest.company_id,
      onboardingRequest.id,
      manager,
    );
    const execution = await this.getOnboardingRequestRepository(
      manager,
    ).findOneOrFail({
      where: {
        id: onboardingRequest.id,
        company_id: onboardingRequest.company_id,
      },
      relations: { tasks: { workflow_step: true }, approvals: true },
    });
    for (const task of execution.tasks) {
      if (!isOnboardingTaskReady(execution, task)) continue;
      const step = steps.find((entry) => entry.id === task.workflow_step_id);
      if (!step) continue;
      const recipients = await this.resolveTaskRecipients(
        onboardingRequest.company_id,
        step,
        onboardingRequest.employee?.company_user_id ?? null,
        manager,
      );
      this.emitTaskAssignedToRecipients({
        recipients,
        employeeName:
          `${onboardingRequest.employee?.first_name ?? ''} ${onboardingRequest.employee?.last_name ?? ''}`.trim() ||
          'Employee',
        task,
        companyId: onboardingRequest.company_id,
        onboardingRequestId: onboardingRequest.id,
        senderCompanyUserId: actor.companyMembershipId ?? null,
      });
    }
  }

  private async findOnboardingRequestOrFail(
    companyId: number,
    onboardingRequestId: number,
    manager?: EntityManager,
  ): Promise<OnboardingRequest> {
    const repository = this.getOnboardingRequestRepository(manager);
    const request = await repository.findOne({
      where: {
        id: onboardingRequestId,
        company_id: companyId,
      },
      relations: {
        employee: {
          company_user: true,
          primary_branch: true,
          primary_department: true,
          primary_position: true,
          manager: true,
          contacts: true,
          addresses: true,
          relatives: true,
          identifications: true,
          bank_accounts: true,
          academic_qualifications: true,
          professional_qualifications: true,
          experience_details: true,
          documents: true,
        },
        workflow: true,
        tasks: { workflow_step: true },
        approvals: { approver: { user: true }, workflow_step: true },
      },
    });

    if (!request) {
      throw new NotFoundException('Onboarding request not found');
    }

    return request;
  }

  async createOnboardingWorkflow(
    companyId: number,
    dto: CreateOnboardingWorkflowDto,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);
    await this.validateWorkflowStepReferences(companyId, dto.steps);

    const created = await this.dataSource.transaction(async (manager) => {
      const workflowRepository = this.getOnboardingWorkflowRepository(manager);
      const workflowStepRepository =
        this.getOnboardingWorkflowStepRepository(manager);

      if (dto.is_default) {
        await workflowRepository.update(
          { company_id: companyId, is_default: true },
          { is_default: false },
        );
      }

      const workflow = await workflowRepository.save(
        workflowRepository.create({
          company_id: companyId,
          name: dto.name.trim(),
          description: this.normalizeOptionalString(dto.description),
          version: 1,
          root_workflow_id: null,
          is_default: dto.is_default ?? false,
          is_locked: false,
          locked_at: null,
          created_by_company_user_id: actor.companyMembershipId ?? null,
          status: dto.status ?? OnboardingRecordStatusEnum.ACTIVE,
        }),
      );

      await workflowStepRepository.save(
        dto.steps.map((step, index) =>
          workflowStepRepository.create({
            workflow_id: workflow.id,
            step_order: index + 1,
            name: step.name.trim(),
            description: this.normalizeOptionalString(step.description),
            step_type: step.step_type,
            task_type: this.resolveWorkflowTaskType(
              step.step_type,
              step.task_type,
            ),
            assigned_role_id: step.assigned_role_id ?? null,
            assigned_user_id: step.assigned_user_id ?? null,
            assigned_department_id: step.assigned_department_id ?? null,
            is_required: step.is_required ?? true,
            due_days: step.due_days ?? null,
            required_document_type_code: this.normalizeOptionalString(
              step.required_document_type_code,
            ),
            requires_verified_document:
              step.requires_verified_document ?? false,
            completion_evidence_required:
              step.completion_evidence_required ?? false,
            requires_employee_acknowledgement:
              step.requires_employee_acknowledgement ?? false,
            metadata: step.metadata ?? null,
          }),
        ),
      );

      return workflowRepository.findOneOrFail({
        where: { id: workflow.id },
        relations: { steps: true },
      });
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      action: 'onboarding_workflow.created',
      entity_name: 'onboarding_workflow',
      entity_id: created.id,
      actor,
    });

    return this.mapWorkflow(created);
  }

  async findAllOnboardingWorkflows(
    companyId: number,
    query: OnboardingWorkflowQueryDto,
  ) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'created_at',
      sortOrder,
      search,
      status,
    } = query;

    const qb = this.onboardingWorkflowRepository
      .createQueryBuilder('workflow')
      .leftJoinAndSelect('workflow.steps', 'steps')
      .where('workflow.company_id = :companyId', { companyId });

    if (status?.trim()) {
      qb.andWhere('workflow.status = :status', { status: status.trim() });
    }

    if (search?.trim()) {
      qb.andWhere(
        '(workflow.name LIKE :term OR workflow.description LIKE :term)',
        {
          term: `%${search.trim()}%`,
        },
      );
    }

    const allowedSortFields = [
      'id',
      'name',
      'status',
      'created_at',
      'updated_at',
    ];
    const safeSortBy = allowedSortFields.includes(sortBy)
      ? sortBy
      : 'created_at';
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';
    const skip = (page - 1) * limit;

    const [items, total] = await qb
      .orderBy(`workflow.${safeSortBy}`, direction)
      .addOrderBy('steps.step_order', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    return {
      data: items.map((item) => this.mapWorkflow(item)),
      meta: buildPaginationMeta(total, items.length, limit, page),
    };
  }

  async findOneOnboardingWorkflow(companyId: number, workflowId: number) {
    const workflow = await this.onboardingWorkflowRepository.findOne({
      where: {
        id: workflowId,
        company_id: companyId,
      },
      relations: { steps: true },
      order: { steps: { step_order: 'ASC' } },
    });

    if (!workflow) {
      throw new NotFoundException('Onboarding workflow not found');
    }

    return this.mapWorkflow(workflow);
  }

  async updateOnboardingWorkflow(
    companyId: number,
    workflowId: number,
    dto: UpdateOnboardingWorkflowDto,
    actor: AuthenticatedUser,
  ) {
    const updated = await this.dataSource.transaction(async (manager) => {
      const workflowRepository = this.getOnboardingWorkflowRepository(manager);
      const stepRepository = this.getOnboardingWorkflowStepRepository(manager);
      const workflow = await workflowRepository.findOne({
        where: {
          id: workflowId,
          company_id: companyId,
        },
        relations: { steps: true },
      });

      if (!workflow) {
        throw new NotFoundException('Onboarding workflow not found');
      }

      if (dto.steps) {
        await this.assertWorkflowStepsUnused(workflowId, manager);
        await this.validateWorkflowStepReferences(
          companyId,
          dto.steps,
          manager,
        );
      }

      if (dto.name !== undefined) {
        workflow.name = dto.name.trim();
      }
      if (dto.description !== undefined) {
        workflow.description = this.normalizeOptionalString(dto.description);
      }
      if (dto.status !== undefined) {
        workflow.status = dto.status;
      }

      if (dto.is_default !== undefined) {
        workflow.is_default = dto.is_default;
        if (dto.is_default) {
          await workflowRepository.update(
            { company_id: companyId, is_default: true },
            { is_default: false },
          );
          workflow.is_default = true;
        }
      }

      await workflowRepository.save(workflow);

      if (dto.steps) {
        await stepRepository.delete({ workflow_id: workflow.id });
        await stepRepository.save(
          dto.steps.map((step, index) =>
            stepRepository.create({
              workflow_id: workflow.id,
              step_order: index + 1,
              name: step.name.trim(),
              description: this.normalizeOptionalString(step.description),
              step_type: step.step_type,
              task_type: this.resolveWorkflowTaskType(
                step.step_type,
                step.task_type,
              ),
              assigned_role_id: step.assigned_role_id ?? null,
              assigned_user_id: step.assigned_user_id ?? null,
              assigned_department_id: step.assigned_department_id ?? null,
              is_required: step.is_required ?? true,
              due_days: step.due_days ?? null,
              required_document_type_code: this.normalizeOptionalString(
                step.required_document_type_code,
              ),
              requires_verified_document:
                step.requires_verified_document ?? false,
              completion_evidence_required:
                step.completion_evidence_required ?? false,
              requires_employee_acknowledgement:
                step.requires_employee_acknowledgement ?? false,
              metadata: step.metadata ?? null,
            }),
          ),
        );
      }

      return workflowRepository.findOneOrFail({
        where: { id: workflow.id },
        relations: { steps: true },
      });
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      action: 'onboarding_workflow.updated',
      entity_name: 'onboarding_workflow',
      entity_id: updated.id,
      actor,
    });

    return this.mapWorkflow(updated);
  }

  async createOnboardingWorkflowStep(
    companyId: number,
    workflowId: number,
    dto: CreateOnboardingWorkflowStepDto,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);
    await this.validateWorkflowStepReferences(companyId, [dto]);

    const createdStep = await this.dataSource.transaction(async (manager) => {
      const workflow = await this.findOnboardingWorkflowOrFail(
        companyId,
        workflowId,
        manager,
      );
      const repository = this.getOnboardingWorkflowStepRepository(manager);

      await this.assertWorkflowStepsUnused(workflowId, manager);
      const targetOrder = workflow.steps.length + 1;

      return repository.save(
        repository.create({
          workflow_id: workflowId,
          step_order: targetOrder,
          name: dto.name.trim(),
          description: this.normalizeOptionalString(dto.description),
          step_type: dto.step_type,
          task_type: this.resolveWorkflowTaskType(dto.step_type, dto.task_type),
          assigned_role_id: dto.assigned_role_id ?? null,
          assigned_user_id: dto.assigned_user_id ?? null,
          assigned_department_id: dto.assigned_department_id ?? null,
          is_required: dto.is_required ?? true,
          due_days: dto.due_days ?? null,
          required_document_type_code: this.normalizeOptionalString(
            dto.required_document_type_code,
          ),
          requires_verified_document: dto.requires_verified_document ?? false,
          completion_evidence_required:
            dto.completion_evidence_required ?? false,
          requires_employee_acknowledgement:
            dto.requires_employee_acknowledgement ?? false,
          metadata: dto.metadata ?? null,
        }),
      );
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      action: 'onboarding_workflow.step_created',
      entity_name: 'onboarding_workflow_step',
      entity_id: createdStep.id,
      actor,
      payload: {
        workflow_id: workflowId,
        step_order: createdStep.step_order,
      },
    });

    return this.mapWorkflowStep(createdStep);
  }

  async updateOnboardingWorkflowStep(
    companyId: number,
    workflowId: number,
    stepId: number,
    dto: UpdateOnboardingWorkflowStepDto,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);

    const updatedStep = await this.dataSource.transaction(async (manager) => {
      const workflow = await this.findOnboardingWorkflowOrFail(
        companyId,
        workflowId,
        manager,
      );
      const existingStep = await this.findOnboardingWorkflowStepOrFail(
        workflowId,
        stepId,
        manager,
      );

      const validationPayload = this.buildStepValidationPayload(
        existingStep,
        dto,
      );
      await this.assertWorkflowStepsUnused(workflowId, manager);
      await this.validateWorkflowStepReferences(
        companyId,
        [validationPayload],
        manager,
      );

      const totalSteps = workflow.steps.length;
      const targetOrder = dto.step_order ?? existingStep.step_order;
      if (targetOrder < 1 || targetOrder > totalSteps) {
        throw new BadRequestException(
          `step_order must be between 1 and ${totalSteps} for this workflow`,
        );
      }

      await this.moveWorkflowStepLevel(
        workflowId,
        stepId,
        existingStep.step_order,
        targetOrder,
        manager,
      );

      existingStep.step_order = targetOrder;
      if (dto.name !== undefined) {
        existingStep.name = dto.name.trim();
      }
      if (dto.description !== undefined) {
        existingStep.description = this.normalizeOptionalString(
          dto.description,
        );
      }
      if (dto.step_type !== undefined) {
        existingStep.step_type = dto.step_type;
        existingStep.task_type = this.resolveWorkflowTaskType(
          dto.step_type,
          dto.task_type ?? existingStep.task_type,
        );
      }
      if (dto.task_type !== undefined && dto.step_type === undefined) {
        existingStep.task_type = this.resolveWorkflowTaskType(
          existingStep.step_type,
          dto.task_type,
        );
      }
      if (dto.assigned_role_id !== undefined) {
        existingStep.assigned_role_id = dto.assigned_role_id ?? null;
      }
      if (dto.assigned_user_id !== undefined) {
        existingStep.assigned_user_id = dto.assigned_user_id ?? null;
      }
      if (dto.assigned_department_id !== undefined) {
        existingStep.assigned_department_id =
          dto.assigned_department_id ?? null;
      }
      if (dto.is_required !== undefined) {
        existingStep.is_required = dto.is_required;
      }
      if (dto.due_days !== undefined) {
        existingStep.due_days = dto.due_days ?? null;
      }
      if (dto.required_document_type_code !== undefined) {
        existingStep.required_document_type_code = this.normalizeOptionalString(
          dto.required_document_type_code,
        );
      }
      if (dto.requires_verified_document !== undefined) {
        existingStep.requires_verified_document =
          dto.requires_verified_document;
      }
      if (dto.completion_evidence_required !== undefined) {
        existingStep.completion_evidence_required =
          dto.completion_evidence_required;
      }
      if (dto.requires_employee_acknowledgement !== undefined) {
        existingStep.requires_employee_acknowledgement =
          dto.requires_employee_acknowledgement;
      }
      if (dto.metadata !== undefined) {
        existingStep.metadata = dto.metadata ?? null;
      }

      return this.getOnboardingWorkflowStepRepository(manager).save(
        existingStep,
      );
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      action: 'onboarding_workflow.step_updated',
      entity_name: 'onboarding_workflow_step',
      entity_id: updatedStep.id,
      actor,
      payload: {
        workflow_id: workflowId,
        step_order: updatedStep.step_order,
      },
    });

    return this.mapWorkflowStep(updatedStep);
  }

  async removeOnboardingWorkflowStep(
    companyId: number,
    workflowId: number,
    stepId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    this.hrAccessService.assertCompanyScopedActor(actor);

    const deletedPayload = await this.dataSource.transaction(
      async (manager) => {
        const workflow = await this.findOnboardingWorkflowOrFail(
          companyId,
          workflowId,
          manager,
        );
        if (workflow.steps.length <= 1) {
          throw new BadRequestException(
            'Workflow must contain at least one step',
          );
        }

        const step = await this.findOnboardingWorkflowStepOrFail(
          workflowId,
          stepId,
          manager,
        );
        const deletedLevel = step.step_order;

        await this.assertWorkflowStepsUnused(workflowId, manager);
        await this.getOnboardingWorkflowStepRepository(manager).delete({
          id: step.id,
        });
        await this.shiftWorkflowStepLevelsDown(
          workflowId,
          deletedLevel,
          manager,
        );

        return {
          stepId: step.id,
          deletedLevel,
        };
      },
    );

    await this.onboardingAuditService.log({
      company_id: companyId,
      action: 'onboarding_workflow.step_deleted',
      entity_name: 'onboarding_workflow_step',
      entity_id: deletedPayload.stepId,
      actor,
      payload: {
        workflow_id: workflowId,
        deleted_level: deletedPayload.deletedLevel,
      },
    });

    return { message: 'Onboarding workflow step deleted successfully' };
  }

  async removeOnboardingWorkflow(
    companyId: number,
    workflowId: number,
    actor: AuthenticatedUser,
  ): Promise<{ message: string }> {
    const workflow = await this.onboardingWorkflowRepository.findOne({
      where: {
        id: workflowId,
        company_id: companyId,
      },
    });
    if (!workflow) {
      throw new NotFoundException('Onboarding workflow not found');
    }

    workflow.status = OnboardingRecordStatusEnum.INACTIVE;
    workflow.is_default = false;
    await this.onboardingWorkflowRepository.save(workflow);

    await this.onboardingAuditService.log({
      company_id: companyId,
      action: 'onboarding_workflow.deactivated',
      entity_name: 'onboarding_workflow',
      entity_id: workflow.id,
      actor,
    });

    return { message: 'Onboarding workflow deactivated successfully' };
  }

  async cloneOnboardingWorkflow(
    companyId: number,
    workflowId: number,
    dto: CloneOnboardingWorkflowDto,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);

    const cloned = await this.dataSource.transaction(async (manager) => {
      const workflowRepository = this.getOnboardingWorkflowRepository(manager);
      const stepRepository = this.getOnboardingWorkflowStepRepository(manager);
      const source = await this.findOnboardingWorkflowOrFail(
        companyId,
        workflowId,
        manager,
      );

      const rootWorkflowId = source.root_workflow_id ?? source.id;
      const familyVersions = await workflowRepository.find({
        where: [
          { company_id: companyId, id: rootWorkflowId },
          { company_id: companyId, root_workflow_id: rootWorkflowId },
        ],
        select: ['version'],
      });
      const nextVersion =
        Math.max(
          source.version,
          ...familyVersions.map((item) => item.version),
        ) + 1;

      if (dto.is_default) {
        await workflowRepository.update(
          { company_id: companyId, is_default: true },
          { is_default: false },
        );
      }

      const clone = await workflowRepository.save(
        workflowRepository.create({
          company_id: companyId,
          name:
            this.normalizeOptionalString(dto.name) ??
            `${source.name} v${nextVersion}`,
          description: source.description,
          version: nextVersion,
          root_workflow_id: rootWorkflowId,
          is_default: dto.is_default ?? false,
          is_locked: false,
          locked_at: null,
          created_by_company_user_id: actor.companyMembershipId ?? null,
          status: OnboardingRecordStatusEnum.ACTIVE,
        }),
      );

      await stepRepository.save(
        source.steps.map((step) =>
          stepRepository.create({
            workflow_id: clone.id,
            step_order: step.step_order,
            name: step.name,
            description: step.description,
            step_type: step.step_type,
            task_type: step.task_type,
            assigned_role_id: step.assigned_role_id,
            assigned_user_id: step.assigned_user_id,
            assigned_department_id: step.assigned_department_id,
            is_required: step.is_required,
            due_days: step.due_days,
            required_document_type_code: step.required_document_type_code,
            requires_verified_document: step.requires_verified_document,
            completion_evidence_required: step.completion_evidence_required,
            requires_employee_acknowledgement:
              step.requires_employee_acknowledgement,
            metadata: step.metadata,
          }),
        ),
      );

      return workflowRepository.findOneOrFail({
        where: { id: clone.id },
        relations: { steps: true },
        order: { steps: { step_order: 'ASC', id: 'ASC' } },
      });
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      action: 'onboarding_workflow.cloned',
      entity_name: 'onboarding_workflow',
      entity_id: cloned.id,
      actor,
      payload: {
        source_workflow_id: workflowId,
        version: cloned.version,
      },
    });

    return this.mapWorkflow(cloned);
  }

  async startOnboardingForEmployee(
    companyId: number,
    dto: CreateOnboardingRequestDto,
    actor: AuthenticatedUser,
    manager?: EntityManager,
  ): Promise<OnboardingCreationResult> {
    const employee = await this.findEmployeeOrFail(
      companyId,
      dto.employee_id,
      manager,
    );
    this.hrAccessService.assertCompanyScopedActor(actor);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    await this.ensureNoActiveOnboarding(companyId, dto.employee_id, manager);

    if (employee.employment_status === EmploymentStatusEnum.ACTIVE) {
      throw new ConflictException(
        'Cannot create onboarding for an active employee',
      );
    }

    if (dto.planned_start_date && dto.planned_completion_date) {
      this.assertDateOrder(
        dto.planned_start_date,
        dto.planned_completion_date,
        'planned_completion_date cannot be before planned_start_date',
      );
    }

    const run = async (transactionManager: EntityManager) => {
      const requestRepository =
        this.getOnboardingRequestRepository(transactionManager);
      await this.checkProvisioningRoles(
        companyId,
        employee,
        dto.provisioning,
        transactionManager,
        actor,
      );
      if (dto.candidate_id) {
        const candidate = await transactionManager
          .getRepository(RecruitmentCandidate)
          .findOne({ where: { id: dto.candidate_id, companyId } });
        if (!candidate) {
          throw new NotFoundException('Recruitment candidate not found');
        }
        if (!candidate.invitationId) {
          throw new BadRequestException(
            'Candidate must be linked to an employee invitation before onboarding',
          );
        }
        const invitation = await transactionManager
          .getRepository(EmployeeInvitation)
          .findOne({
            where: {
              id: candidate.invitationId,
              companyId,
              sourceCandidateId: candidate.id,
              status: EmployeeInvitationStatus.ACCEPTED,
            },
          });
        if (
          !invitation ||
          (invitation.acceptedEmployeeId !== null &&
            invitation.acceptedEmployeeId !== dto.employee_id)
        ) {
          throw new BadRequestException(
            'Candidate invitation must be accepted by this employee before onboarding',
          );
        }
        const existingCandidateRequest = await requestRepository.findOne({
          where: { company_id: companyId, candidate_id: dto.candidate_id },
        });
        if (existingCandidateRequest) {
          throw new ConflictException(
            'Recruitment candidate already has an onboarding request',
          );
        }
      }
      const workflow = await this.findOnboardingWorkflowOrFail(
        companyId,
        (
          await this.onboardingWorkflowService.resolveWorkflow(
            companyId,
            dto.workflow_id ?? null,
            transactionManager,
          )
        ).id,
        transactionManager,
      );
      const onboardingNo = await this.generateOnboardingNo(
        companyId,
        transactionManager,
      );

      // Resolve every step before writing approvals; drafts never need approvers.
      const approvers =
        (dto.submit ?? true)
          ? await this.onboardingWorkflowService.prepareApprovers(
              companyId,
              workflow.steps,
              transactionManager,
            )
          : null;
      const failures = approvers?.failures ?? [];
      const shouldSubmit =
        !!approvers &&
        !failures.length &&
        approvers.assignments.some(({ membershipIds }) => membershipIds.length);
      const warning = failures.length
        ? `Required workflow step at order ${failures[0].step_order} has no eligible approver. Onboarding saved as draft.`
        : approvers && !shouldSubmit
          ? 'Workflow has no eligible approvers. Onboarding saved as draft.'
          : null;

      const created = await requestRepository.save(
        requestRepository.create({
          company_id: companyId,
          employee_id: dto.employee_id,
          candidate_id: dto.candidate_id ?? null,
          workflow_id: workflow.id,
          workflow_version: workflow.version,
          onboarding_no: onboardingNo,
          title:
            this.normalizeOptionalString(dto.title) ??
            this.buildDefaultOnboardingTitle(employee),
          description: this.normalizeOptionalString(dto.description),
          planned_start_date: dto.planned_start_date ?? null,
          planned_completion_date: dto.planned_completion_date ?? null,
          current_approval_level: 0,
          status: shouldSubmit
            ? OnboardingRequestStatusEnum.SUBMITTED
            : OnboardingRequestStatusEnum.DRAFT,
          progress_percentage: '0.00',
          submitted_at: shouldSubmit ? new Date() : null,
          started_at: shouldSubmit ? new Date() : null,
          created_by_company_user_id: actor.companyMembershipId!,
          workflow_snapshot: this.buildWorkflowSnapshot(workflow),
          metadata: this.withProvisioningMetadata(null, dto.provisioning),
        }),
      );

      if (shouldSubmit) {
        const init =
          await this.onboardingWorkflowService.initializeApprovalsForRequest(
            companyId,
            created,
            workflow.id,
            transactionManager,
            approvers,
          );
        await this.createTasksFromWorkflowSteps(
          created,
          init.steps,
          actor,
          transactionManager,
        );
        created.status = OnboardingRequestStatusEnum.SUBMITTED;
      }

      await this.updateRequestProgress(created, transactionManager);

      await this.onboardingAuditService.log(
        {
          company_id: companyId,
          onboarding_request_id: created.id,
          action: 'onboarding_request.created',
          entity_name: 'onboarding_request',
          entity_id: created.id,
          actor,
          payload: {
            onboarding_no: created.onboarding_no,
            status: created.status,
          },
        },
        transactionManager,
      );

      const request = await requestRepository.findOneOrFail({
        where: { id: created.id },
        relations: {
          employee: {
            company_user: true,
            primary_department: true,
            primary_position: true,
          },
          workflow: true,
          tasks: true,
          approvals: { approver: { user: true }, workflow_step: true },
        },
      });
      return Object.assign(request, { warning, warning_details: failures });
    };

    if (manager) {
      return run(manager);
    }

    return this.dataSource.transaction(run);
  }

  async createOnboardingRequest(
    companyId: number,
    dto: CreateOnboardingRequestDto,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);
    const employee = await this.findEmployeeOrFail(companyId, dto.employee_id);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const request = await this.startOnboardingForEmployee(
      companyId,
      dto,
      actor,
    );

    if (request.submitted_at) {
      this.emitOnboardingSubmitted(companyId, request, actor).catch(() => {});
    }

    return {
      ...this.mapRequest(request),
      warning: request.warning,
      warning_details: request.warning_details,
    };
  }

  async updateOnboardingRequest(
    companyId: number,
    onboardingRequestId: number,
    dto: UpdateOnboardingRequestDto,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);
    this.assertNotOwnOnboardingRequest(
      actor,
      request,
      'You cannot update your own onboarding request',
    );

    if (
      request.status === OnboardingRequestStatusEnum.CANCELLED ||
      request.status === OnboardingRequestStatusEnum.COMPLETED
    ) {
      throw new BadRequestException(
        'Cannot update a closed onboarding request',
      );
    }

    if (dto.planned_start_date && dto.planned_completion_date) {
      this.assertDateOrder(
        dto.planned_start_date,
        dto.planned_completion_date,
        'planned_completion_date cannot be before planned_start_date',
      );
    }

    let workflowRestarted = false;
    let previousWorkflowId: number | null = null;
    const updated = await this.dataSource.transaction(async (manager) => {
      const repository = this.getOnboardingRequestRepository(manager);
      const taskRepository = this.getOnboardingTaskRepository(manager);
      const approvalRepository = this.getOnboardingApprovalRepository(manager);

      const current = await repository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });

      if (dto.title !== undefined) {
        current.title = dto.title.trim();
      }
      if (dto.description !== undefined) {
        current.description = this.normalizeOptionalString(dto.description);
      }
      if (dto.planned_start_date !== undefined) {
        current.planned_start_date = dto.planned_start_date ?? null;
      }
      if (dto.planned_completion_date !== undefined) {
        current.planned_completion_date = dto.planned_completion_date ?? null;
      }
      if (dto.provisioning !== undefined) {
        await this.checkProvisioningRoles(
          companyId,
          request.employee,
          dto.provisioning,
          manager,
          actor,
        );
        current.metadata = this.withProvisioningMetadata(
          current.metadata,
          dto.provisioning,
        );
      }

      const workflowChanged =
        dto.workflow_id !== undefined &&
        dto.workflow_id !== current.workflow_id;
      if (workflowChanged) {
        if (
          ![
            OnboardingRequestStatusEnum.DRAFT,
            OnboardingRequestStatusEnum.SUBMITTED,
            OnboardingRequestStatusEnum.IN_REVIEW,
          ].includes(current.status)
        ) {
          throw new ConflictException(
            'The workflow cannot be changed after onboarding work has started',
          );
        }
        const wasStarted = current.status !== OnboardingRequestStatusEnum.DRAFT;
        if (wasStarted) {
          const [existingApprovals, existingTasks] = await Promise.all([
            approvalRepository.find({
              where: { onboarding_request_id: current.id },
            }),
            taskRepository.find({
              where: { onboarding_request_id: current.id },
            }),
          ]);
          const approvalHasProgress = existingApprovals.some(
            (approval) =>
              approval.status === OnboardingApprovalStatusEnum.APPROVED ||
              approval.status === OnboardingApprovalStatusEnum.REJECTED,
          );
          const taskHasProgress = existingTasks.some(
            (task) => task.status !== OnboardingTaskStatusEnum.PENDING,
          );
          if (approvalHasProgress || taskHasProgress) {
            throw new ConflictException(
              'The workflow cannot be changed after an approval or task has been actioned. Reassign a pending approver instead.',
            );
          }
        }
        const workflow = await this.findOnboardingWorkflowOrFail(
          companyId,
          (
            await this.onboardingWorkflowService.resolveWorkflow(
              companyId,
              dto.workflow_id ?? null,
              manager,
            )
          ).id,
          manager,
        );
        const approvers = wasStarted
          ? await this.onboardingWorkflowService.prepareApprovers(
              companyId,
              workflow.steps,
              manager,
            )
          : null;
        if (approvers?.failures.length) {
          throw new BadRequestException(
            `Required workflow step at order ${approvers.failures[0].step_order} has no eligible assignee`,
          );
        }
        if (
          approvers &&
          !approvers.assignments.some(
            ({ membershipIds }) => membershipIds.length,
          )
        ) {
          throw new BadRequestException('Workflow has no eligible assignees');
        }

        previousWorkflowId = current.workflow_id;
        current.workflow_id = workflow.id;
        current.workflow_version = workflow.version;
        current.workflow_snapshot = this.buildWorkflowSnapshot(workflow);
        await approvalRepository.delete({ onboarding_request_id: current.id });
        await taskRepository.delete({ onboarding_request_id: current.id });
        if (wasStarted && approvers) {
          current.employee = request.employee;
          const initialized =
            await this.onboardingWorkflowService.initializeApprovalsForRequest(
              companyId,
              current,
              workflow.id,
              manager,
              approvers,
            );
          await this.createTasksFromWorkflowSteps(
            current,
            initialized.steps,
            actor,
            manager,
          );
          current.status = OnboardingRequestStatusEnum.SUBMITTED;
          current.current_approval_level = initialized.initialLevel;
          workflowRestarted = true;
        }
      }

      await repository.save(current);
      await this.updateRequestProgress(current, manager);

      return repository.findOneOrFail({
        where: { id: current.id },
        relations: {
          employee: {
            company_user: true,
            primary_department: true,
            primary_position: true,
          },
          workflow: true,
          tasks: true,
          approvals: { approver: { user: true }, workflow_step: true },
        },
      });
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: updated.id,
      action: 'onboarding_request.updated',
      entity_name: 'onboarding_request',
      entity_id: updated.id,
      actor,
      payload: {
        status: updated.status,
        previous_workflow_id: previousWorkflowId,
        workflow_id: updated.workflow_id,
        workflow_restarted: workflowRestarted,
      },
    });

    if (workflowRestarted) {
      this.emitOnboardingSubmitted(companyId, updated, actor).catch(() => {});
    }

    const documents = await this.loadOnboardingDocuments(companyId, updated.id);

    return this.mapRequest(updated, documents);
  }

  async submitEmployeeDetailsForReview(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
    dto: SubmitOnboardingEmployeeDetailsDto = {},
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    if (
      actor.employeeId !== request.employee_id &&
      actor.companyMembershipId !== request.employee.company_user_id
    ) {
      throw new ForbiddenException(
        'Only the employee on this onboarding request can submit these details',
      );
    }
    if (
      [
        OnboardingRequestStatusEnum.CANCELLED,
        OnboardingRequestStatusEnum.COMPLETED,
        OnboardingRequestStatusEnum.ACTIVATING,
      ].includes(request.status)
    ) {
      throw new ConflictException(
        'Employee details cannot be submitted after onboarding is closed',
      );
    }

    const submittedAt = new Date();
    const metadata = { ...(request.metadata ?? {}) };
    const previousReview = recordValue(metadata.employee_details_review);
    const notProvidedItems = Array.from(
      new Set(
        (dto.not_provided_items ?? []).filter((item) =>
          ['professional_qualifications', 'experience_details'].includes(item),
        ),
      ),
    );
    const previousSections = recordValue(previousReview.sections);
    const sections = Object.fromEntries(
      EMPLOYEE_DETAIL_SECTIONS.map(([key]) => {
        const previous = recordValue(previousSections[key]);
        const wasApproved = previous.status === 'approved';
        return [
          key,
          {
            ...previous,
            status: wasApproved ? 'approved' : 'pending',
            comment:
              typeof previous.comment === 'string' ? previous.comment : null,
            reviewed_at:
              wasApproved && typeof previous.reviewed_at === 'string'
                ? previous.reviewed_at
                : null,
            reviewed_by_company_user_id:
              wasApproved &&
              typeof previous.reviewed_by_company_user_id === 'number'
                ? previous.reviewed_by_company_user_id
                : null,
          } satisfies EmployeeDetailReviewDecision,
        ];
      }),
    );
    metadata.employee_details_review = {
      status: 'submitted',
      submitted_at: submittedAt.toISOString(),
      submitted_by_user_id: actor.id,
      not_provided_items: notProvidedItems,
      reviewed_at: null,
      sections,
    };
    request.metadata = metadata;
    await this.onboardingRequestRepository.save(request);

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: request.id,
      action: 'onboarding_employee_details.submitted',
      entity_name: 'onboarding_request',
      entity_id: request.id,
      actor,
      payload: {
        submitted_at: submittedAt.toISOString(),
        not_provided_items: notProvidedItems,
      },
    });

    if (
      request.created_by_company_user_id &&
      request.employee.company_user_id
    ) {
      const frontendUrl = this.configService.get<string>('APP_FRONTEND_URL')!;
      this.eventEmitter.emit(
        OnboardingEmployeeDetailsSubmittedEvent.EVENT,
        new OnboardingEmployeeDetailsSubmittedEvent(
          companyId,
          request.id,
          request.onboarding_no,
          `${request.employee.first_name} ${request.employee.last_name}`.trim(),
          request.created_by_company_user_id,
          request.employee.company_user_id,
          `${frontendUrl}/dashboard/employees/onboarding?tab=requests&request_id=${request.id}`,
        ),
      );
    }

    return this.findOneOnboardingRequest(companyId, request.id, actor);
  }

  async reviewEmployeeDetails(
    companyId: number,
    onboardingRequestId: number,
    dto: ReviewOnboardingEmployeeDetailsDto,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);
    if (!hasHrRole(actor)) {
      this.assertNotOwnOnboardingRequest(
        actor,
        request,
        'You cannot review your own employee details',
      );
    }
    if (
      [
        OnboardingRequestStatusEnum.CANCELLED,
        OnboardingRequestStatusEnum.COMPLETED,
        OnboardingRequestStatusEnum.ACTIVATING,
      ].includes(request.status)
    ) {
      throw new ConflictException(
        'Employee details cannot be reviewed after onboarding is closed',
      );
    }

    const validKeys = new Set(EMPLOYEE_DETAIL_SECTIONS.map(([key]) => key));
    if (
      dto.expected_version !== undefined &&
      dto.expected_version !== request.version
    ) {
      throw new ConflictException(
        'This request changed while you were reviewing it. Refresh and review the latest details before saving.',
      );
    }
    const metadata = { ...(request.metadata ?? {}) };
    const previousReview = recordValue(metadata.employee_details_review);
    const previousSections = recordValue(previousReview.sections);
    const reviewedAt = new Date();

    for (const section of dto.sections) {
      if (
        !validKeys.has(
          section.section_key as (typeof EMPLOYEE_DETAIL_SECTIONS)[number][0],
        )
      ) {
        throw new BadRequestException(
          `Unknown employee detail section: ${section.section_key}`,
        );
      }
      const comment = section.comment?.trim() || null;
      if (section.status === 'changes_requested' && !comment) {
        throw new BadRequestException(
          `A reason is required when returning ${section.section_key} for changes`,
        );
      }
      previousSections[section.section_key] = {
        reviewed_fields: this.buildEmployeeDetailReview(request).sections.find(
          (item) => item.key === section.section_key,
        )?.fields,
        status: section.status,
        comment,
        reviewed_at: reviewedAt.toISOString(),
        reviewed_by_company_user_id: actor.companyMembershipId ?? null,
      } satisfies EmployeeDetailReviewDecision;
    }

    const decisions = EMPLOYEE_DETAIL_SECTIONS.map(([key]) =>
      recordValue(previousSections[key]),
    );
    const hasChangesRequested = decisions.some(
      (section) => section.status === 'changes_requested',
    );
    const allApproved = decisions.every(
      (section) => section.status === 'approved',
    );
    const reviewStatus = hasChangesRequested
      ? 'changes_requested'
      : allApproved
        ? 'approved'
        : 'in_review';
    metadata.employee_details_review = {
      ...previousReview,
      status: reviewStatus,
      reviewed_at: reviewedAt.toISOString(),
      sections: previousSections,
    };
    request.metadata = metadata;
    const updated = await this.onboardingRequestRepository
      .createQueryBuilder()
      .update()
      .set({ metadata: () => ':reviewMetadata' })
      .where({
        id: request.id,
        company_id: companyId,
        version: request.version,
      })
      .setParameter('reviewMetadata', JSON.stringify(metadata))
      .execute();
    if (updated.affected !== 1)
      throw new ConflictException(
        'Another reviewer updated this request. Refresh before saving your decision.',
      );

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: request.id,
      action: hasChangesRequested
        ? 'onboarding_employee_details.changes_requested'
        : 'onboarding_employee_details.reviewed',
      entity_name: 'onboarding_request',
      entity_id: request.id,
      actor,
      payload: { status: reviewStatus, sections: dto.sections },
    });

    if (hasChangesRequested && request.employee.company_user_id) {
      const changedKeys = new Set(
        dto.sections
          .filter((section) => section.status === 'changes_requested')
          .map((section) => section.section_key),
      );
      const returnedLabels = EMPLOYEE_DETAIL_SECTIONS.filter(([key]) =>
        changedKeys.has(key),
      ).map(([, label]) => label);
      const frontendUrl = this.configService.get<string>('APP_FRONTEND_URL')!;
      if (returnedLabels.length > 0) {
        this.eventEmitter.emit(
          OnboardingEmployeeDetailsReturnedEvent.EVENT,
          new OnboardingEmployeeDetailsReturnedEvent(
            companyId,
            request.id,
            request.onboarding_no,
            `${request.employee.first_name} ${request.employee.last_name}`.trim(),
            request.employee.company_user_id,
            actor.companyMembershipId ?? null,
            returnedLabels,
            `${frontendUrl}/dashboard/me/onboarding`,
          ),
        );
      }
    }

    if (request.employee.company_user_id) {
      const approvedKeys = new Set(
        dto.sections
          .filter((section) => section.status === 'approved')
          .map((section) => section.section_key),
      );
      const approvedLabels = EMPLOYEE_DETAIL_SECTIONS.filter(([key]) =>
        approvedKeys.has(key),
      ).map(([, label]) => label);
      if (approvedLabels.length > 0) {
        const frontendUrl = this.configService.get<string>('APP_FRONTEND_URL')!;
        this.eventEmitter.emit(
          OnboardingEmployeeDetailsReviewedEvent.EVENT,
          new OnboardingEmployeeDetailsReviewedEvent(
            companyId,
            request.id,
            request.onboarding_no,
            `${request.employee.first_name} ${request.employee.last_name}`.trim(),
            request.employee.company_user_id,
            actor.companyMembershipId ?? null,
            approvedLabels,
            `${frontendUrl}/dashboard/me/onboarding`,
          ),
        );
      }
    }

    return this.findOneOnboardingRequest(companyId, request.id, actor);
  }

  async submitDraftOnboardingRequest(
    companyId: number,
    onboardingRequestId: number,
    dto: StartOnboardingWorkflowDto,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);
    this.assertNotOwnOnboardingRequest(
      actor,
      request,
      'You cannot start your own onboarding request',
    );
    if (request.status !== OnboardingRequestStatusEnum.DRAFT) {
      throw new ConflictException(
        'Only a draft onboarding request can be started',
      );
    }

    const review = recordValue(request.metadata?.employee_details_review);
    const detailsApproved = review.status === 'approved';
    if (!detailsApproved && !dto.allow_incomplete_employee_details) {
      throw new BadRequestException(
        'Employee details must be submitted and approved before starting the workflow. Enable the incomplete-details override to start it early.',
      );
    }

    const submitted = await this.dataSource.transaction(async (manager) => {
      const repository = this.getOnboardingRequestRepository(manager);
      const current = await repository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      if (current.status !== OnboardingRequestStatusEnum.DRAFT) {
        throw new ConflictException(
          'This onboarding request has already been started',
        );
      }
      if (!current.workflow_id) {
        throw new BadRequestException(
          'Select an onboarding workflow before starting this request',
        );
      }

      const workflow = await this.findOnboardingWorkflowOrFail(
        companyId,
        current.workflow_id,
        manager,
      );
      const approvers = await this.onboardingWorkflowService.prepareApprovers(
        companyId,
        workflow.steps,
        manager,
      );
      if (approvers.failures.length) {
        throw new BadRequestException(
          `Required workflow step at order ${approvers.failures[0].step_order} has no eligible assignee`,
        );
      }
      if (
        !approvers.assignments.some(({ membershipIds }) => membershipIds.length)
      ) {
        throw new BadRequestException('Workflow has no eligible assignees');
      }

      await this.getOnboardingApprovalRepository(manager).delete({
        onboarding_request_id: current.id,
      });
      await this.getOnboardingTaskRepository(manager).delete({
        onboarding_request_id: current.id,
      });
      const initialized =
        await this.onboardingWorkflowService.initializeApprovalsForRequest(
          companyId,
          current,
          workflow.id,
          manager,
          approvers,
        );
      await this.createTasksFromWorkflowSteps(
        current,
        initialized.steps,
        actor,
        manager,
      );

      current.status = OnboardingRequestStatusEnum.SUBMITTED;
      current.submitted_at = new Date();
      current.started_at = current.submitted_at;
      current.metadata = {
        ...(current.metadata ?? {}),
        workflow_start: {
          started_at: current.submitted_at.toISOString(),
          started_by_company_user_id: actor.companyMembershipId ?? null,
          employee_details_approved: detailsApproved,
          incomplete_details_override: !detailsApproved,
        },
      };
      await repository.save(current);
      await this.updateRequestProgress(current, manager);

      return repository.findOneOrFail({
        where: { id: current.id },
        relations: {
          employee: {
            company_user: true,
            primary_department: true,
            primary_position: true,
          },
          workflow: true,
          tasks: true,
          approvals: { approver: { user: true }, workflow_step: true },
        },
      });
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: submitted.id,
      action: 'onboarding_request.submitted',
      entity_name: 'onboarding_request',
      entity_id: submitted.id,
      actor,
      payload: {
        employee_details_approved: detailsApproved,
        incomplete_details_override: !detailsApproved,
      },
    });
    this.emitOnboardingSubmitted(companyId, submitted, actor).catch(() => {});

    return this.mapRequest(submitted);
  }

  async findAllOnboardingRequests(
    companyId: number,
    query: OnboardingRequestQueryDto,
    actor: AuthenticatedUser,
  ) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'created_at',
      sortOrder,
      search,
      employee_id,
      status,
    } = query;

    const qb = this.onboardingRequestRepository
      .createQueryBuilder('request')
      .leftJoinAndSelect('request.employee', 'employee')
      .leftJoinAndSelect('employee.company_user', 'membership')
      .leftJoinAndSelect('employee.primary_department', 'department')
      .leftJoinAndSelect('employee.primary_position', 'position')
      .leftJoinAndSelect('request.workflow', 'workflow')
      .leftJoinAndSelect('request.tasks', 'tasks')
      .leftJoinAndSelect('request.approvals', 'approvals')
      .leftJoinAndSelect('approvals.approver', 'approvalMembership')
      .leftJoinAndSelect('approvalMembership.user', 'approvalUser')
      .leftJoinAndSelect('approvals.workflow_step', 'workflowStep')
      .where('request.company_id = :companyId', { companyId });

    const accessibleEmployeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (accessibleEmployeeIds !== null) {
      if (accessibleEmployeeIds.length === 0) {
        qb.andWhere('1 = 0');
      } else {
        qb.andWhere('request.employee_id IN (:...accessibleEmployeeIds)', {
          accessibleEmployeeIds,
        });
      }
    }

    if (typeof employee_id === 'number') {
      qb.andWhere('request.employee_id = :employeeId', {
        employeeId: employee_id,
      });
    }

    if (status?.trim()) {
      qb.andWhere('request.status = :status', { status: status.trim() });
    }

    if (search?.trim()) {
      qb.andWhere(
        '(request.onboarding_no LIKE :term OR employee.employee_no LIKE :term)',
        {
          term: `%${search.trim()}%`,
        },
      );
    }

    const allowedSortFields = [
      'id',
      'onboarding_no',
      'status',
      'progress_percentage',
      'created_at',
      'updated_at',
    ];
    const safeSortBy = allowedSortFields.includes(sortBy)
      ? sortBy
      : 'created_at';
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';
    const skip = (page - 1) * limit;

    const [items, total] = await qb
      .orderBy(`request.${safeSortBy}`, direction)
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    if (typeof employee_id === 'number') {
      const employee = await this.findEmployeeOrFail(companyId, employee_id);
      await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    }

    const documents = await this.documentRepository.find({
      where: {
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: In(items.map((item) => item.id)),
      },
    });
    const documentsMap = new Map<number, Document[]>();
    documents.forEach((document) => {
      const current = documentsMap.get(document.entity_id) ?? [];
      current.push(document);
      documentsMap.set(document.entity_id, current);
    });

    return {
      data: items.map((item) =>
        this.mapRequest(item, documentsMap.get(item.id) ?? []),
      ),
      meta: buildPaginationMeta(total, items.length, limit, page),
    };
  }

  async findOneOnboardingRequest(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const documents = await this.documentRepository.find({
      where: {
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: request.id,
      },
      order: { created_at: 'DESC' },
    });

    return this.mapRequest(request, documents);
  }

  async completeOnboarding(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    if (request.status === OnboardingRequestStatusEnum.CANCELLED) {
      throw new BadRequestException('Onboarding request is already closed');
    }
    if (request.status === OnboardingRequestStatusEnum.COMPLETED) {
      return { message: 'Onboarding already completed', data: null };
    }
    this.assertOnboardingStarted(request);

    const hasOpenTasks = request.tasks.some(
      (task) =>
        task.is_required !== false &&
        task.status !== OnboardingTaskStatusEnum.COMPLETED,
    );
    if (hasOpenTasks) {
      throw new BadRequestException(
        'All required onboarding tasks must be completed before finalizing',
      );
    }

    const hasRejectedApproval = request.approvals.some(
      (approval) => approval.status === OnboardingApprovalStatusEnum.REJECTED,
    );
    if (hasRejectedApproval) {
      throw new BadRequestException(
        'Cannot complete onboarding with rejected approval decisions',
      );
    }

    const hasPendingApproval = request.approvals.some(
      (approval) => approval.status === OnboardingApprovalStatusEnum.PENDING,
    );
    if (hasPendingApproval) {
      throw new BadRequestException(
        'All onboarding approvals must be completed before finalizing',
      );
    }

    // Precondition failures (open tasks, missing payroll, ...) are ordinary
    // validation errors. Anything thrown once provisioning has begun is an
    // activation failure: the transaction rolls back, and we record it so HR
    // can see what went wrong and retry.
    let activationStarted = false;
    let completed: OnboardingRequest | null;
    try {
      completed = await this.dataSource.transaction((manager) =>
        this.finalizeOnboardingInTransaction(
          manager,
          companyId,
          onboardingRequestId,
          actor,
          {
            onActivationStarted: () => {
              activationStarted = true;
            },
          },
        ),
      );
    } catch (error) {
      if (activationStarted) {
        await this.recordActivationFailure(
          companyId,
          onboardingRequestId,
          error,
          actor,
        );
      }
      throw error;
    }

    if (!completed) {
      return { message: 'Onboarding already completed', data: null };
    }

    await this.afterOnboardingCompleted(companyId, completed, actor);

    return {
      message: 'Onboarding completed successfully',
      data: this.mapRequest(completed),
    };
  }

  /** Post-commit side effects of a completed onboarding (audit + events). */
  async afterOnboardingCompleted(
    companyId: number,
    completed: OnboardingRequest,
    actor: AuthenticatedUser,
  ): Promise<void> {
    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: completed.id,
      action: 'onboarding_request.completed',
      entity_name: 'onboarding_request',
      entity_id: completed.id,
      actor,
    });

    this.emitOnboardingCompleted(companyId, completed, actor).catch(() => {});
  }

  /**
   * Read-only preview of what still blocks onboarding completion for an
   * employee, using the same rules completeOnboarding enforces.
   */
  async getEmployeeActivationBlockers(companyId: number, employeeId: number) {
    const request = await this.getOnboardingRequestRepository().findOne({
      where: {
        company_id: companyId,
        employee_id: employeeId,
        status: In([
          OnboardingRequestStatusEnum.DRAFT,
          OnboardingRequestStatusEnum.SUBMITTED,
          OnboardingRequestStatusEnum.IN_REVIEW,
          OnboardingRequestStatusEnum.IN_PROGRESS,
          OnboardingRequestStatusEnum.READY_FOR_ACTIVATION,
          OnboardingRequestStatusEnum.ACTIVATING,
          OnboardingRequestStatusEnum.ACTIVATION_FAILED,
        ]),
      },
      order: { created_at: 'DESC' },
    });
    const blockers: Array<{ key: string; label: string; link?: string }> = [];
    if (!request) {
      blockers.push({
        key: 'onboarding_request',
        label: 'No open onboarding request exists for this employee',
      });
      return { request: null, blockers, provisioning: null };
    }
    const started = [
      OnboardingRequestStatusEnum.SUBMITTED,
      OnboardingRequestStatusEnum.IN_REVIEW,
      OnboardingRequestStatusEnum.IN_PROGRESS,
      OnboardingRequestStatusEnum.ACTIVATION_FAILED,
    ].includes(request.status);
    if (!started) {
      blockers.push({
        key: 'onboarding_started',
        label: `Onboarding request is ${request.status.replace(/_/g, ' ')}; it must be started before activation`,
      });
    }
    const [tasks, approvals] = await Promise.all([
      this.getOnboardingTaskRepository().find({
        where: { onboarding_request_id: request.id },
        order: { id: 'ASC' },
      }),
      this.getOnboardingApprovalRepository().find({
        where: { onboarding_request_id: request.id },
        order: { id: 'ASC' },
      }),
    ]);
    for (const task of tasks) {
      if (
        task.is_required !== false &&
        task.status !== OnboardingTaskStatusEnum.COMPLETED
      ) {
        blockers.push({ key: `onboarding_task:${task.id}`, label: task.title });
      }
    }
    for (const approval of approvals) {
      if (approval.status === OnboardingApprovalStatusEnum.PENDING) {
        blockers.push({
          key: `onboarding_approval:${approval.id}`,
          label: 'Pending onboarding approval',
        });
      } else if (approval.status === OnboardingApprovalStatusEnum.REJECTED) {
        blockers.push({
          key: `onboarding_approval:${approval.id}`,
          label: 'Rejected onboarding approval',
        });
      }
    }
    const missing = await this.getPayrollAndContractReadiness(
      companyId,
      employeeId,
      this.dataSource.manager,
    );
    for (const item of missing) {
      if (item === 'signed employment contract') {
        const [employee, contract] = await Promise.all([
          this.dataSource.manager
            .getRepository(Employee)
            .findOneByOrFail({ id: employeeId, company_id: companyId }),
          this.dataSource.manager.getRepository(EmploymentContract).findOne({
            where: {
              companyId,
              employeeId,
              status: EmploymentContractStatus.SIGNED,
            },
            order: { version: 'DESC' },
          }),
        ]);
        const date =
          employee.hire_date ?? new Date().toISOString().slice(0, 10);
        const label = !contract
          ? 'No completed signed employment contract found'
          : !contract.signedAt ||
              !contract.signedByUserId ||
              !contract.signedName?.trim() ||
              !contract.documentId
            ? `Contract ${contract.referenceNo} is missing signature or document evidence`
            : `Contract ${contract.referenceNo} covers ${contract.startDate} to ${contract.endDate ?? 'no end date'}, but the hire date is ${date}`;
        blockers.push({
          key: `readiness:${item}`,
          label,
          link: contract
            ? `/dashboard/employees/contracts/${contract.id}`
            : `/dashboard/employees/contracts?employee_id=${employeeId}`,
        });
      } else {
        blockers.push({ key: `readiness:${item}`, label: `Missing ${item}` });
      }
    }
    return {
      request: {
        id: request.id,
        status: request.status,
        planned_start_date: request.planned_start_date ?? null,
      },
      blockers,
      provisioning: this.readProvisioningMetadata(request),
    };
  }

  /**
   * Transaction body of onboarding completion. Runs inside the caller's
   * transaction so other flows (the employee status modal) can combine it
   * with their own writes atomically. Returns null when already completed.
   */
  async finalizeOnboardingInTransaction(
    manager: EntityManager,
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
    hooks: {
      onActivationStarted?: () => void;
      provisioningOverride?: Partial<OnboardingProvisioningPayload>;
    } = {},
  ): Promise<OnboardingRequest | null> {
    const requestRepository = this.getOnboardingRequestRepository(manager);
    const employeeRepository = this.getEmployeeRepository(manager);

    const current = await requestRepository.findOneOrFail({
      where: { id: onboardingRequestId, company_id: companyId },
      lock: { mode: 'pessimistic_write' },
    });

    if (current.status === OnboardingRequestStatusEnum.COMPLETED) return null;
    this.assertOnboardingStarted(current);
    const [tasks, approvals] = await Promise.all([
      this.getOnboardingTaskRepository(manager).find({
        where: { onboarding_request_id: current.id },
      }),
      this.getOnboardingApprovalRepository(manager).find({
        where: { onboarding_request_id: current.id },
      }),
    ]);
    if (
      tasks.some(
        (task) =>
          task.is_required !== false &&
          task.status !== OnboardingTaskStatusEnum.COMPLETED,
      ) ||
      approvals.some((approval) =>
        [
          OnboardingApprovalStatusEnum.PENDING,
          OnboardingApprovalStatusEnum.REJECTED,
        ].includes(approval.status),
      )
    ) {
      throw new BadRequestException(
        'Required tasks and approvals must be completed before finalizing',
      );
    }

    const readiness = await this.getPayrollAndContractReadiness(
      companyId,
      current.employee_id,
      manager,
    );
    if (readiness.length) {
      throw new BadRequestException(
        `Employee is not ready for activation: ${readiness.join(', ')}`,
      );
    }

    hooks.onActivationStarted?.();
    current.activation_started_at = new Date();
    if (hooks.provisioningOverride) {
      // Selections made inline (e.g. from the employee status modal) are
      // merged into the request's provisioning before it is applied, so the
      // normal completion path assigns them in this same transaction.
      current.metadata = {
        ...(current.metadata ?? {}),
        provisioning: this.normalizeProvisioning({
          ...(this.readProvisioningMetadata(current) ?? {}),
          ...hooks.provisioningOverride,
        }),
      };
    }
    await this.applyProvisioningSelections(companyId, current, actor, manager);

    if (current.metadata?.activation_failure) {
      const rest = { ...current.metadata };
      delete rest.activation_failure;
      current.metadata = rest;
    }
    current.status = OnboardingRequestStatusEnum.COMPLETED;
    current.completed_at = new Date();
    current.finalized_by_company_user_id = actor.companyMembershipId ?? null;
    current.progress_percentage = '100.00';
    current.current_approval_level = 0;
    await requestRepository.save(current);

    const employee = await employeeRepository.findOneOrFail({
      where: { id: current.employee_id },
    });
    if (employee.employment_status !== EmploymentStatusEnum.ACTIVE) {
      await recordEmployeeReconciliation(
        manager,
        companyId,
        employee.id,
        actor.companyMembershipId ?? null,
        'EMPLOYEE_STATUS',
        formatDateOnly(new Date()),
      );
      await allowStaffingIntake(manager);
    }
    employee.employment_status = EmploymentStatusEnum.ACTIVE;
    if (!employee.hire_date) {
      employee.hire_date = formatDateOnly(new Date());
    }
    await employeeRepository.save(employee);
    await this.initializeLeaveBalancesForEmployee(
      companyId,
      employee,
      manager,
      this.readProvisioningMetadata(current)?.leave_policy_id,
    );
    await this.probationService.ensureCaseForEmployee(
      companyId,
      employee,
      actor,
      manager,
    );

    return requestRepository.findOneOrFail({
      where: { id: current.id },
      relations: {
        employee: {
          company_user: true,
          primary_department: true,
          primary_position: true,
        },
        workflow: true,
        tasks: true,
        approvals: { approver: { user: true }, workflow_step: true },
      },
    });
  }

  private async recordActivationFailure(
    companyId: number,
    onboardingRequestId: number,
    error: unknown,
    actor: AuthenticatedUser,
  ): Promise<void> {
    const message =
      error instanceof Error && error.message
        ? error.message.slice(0, 500)
        : 'Unknown activation error';
    try {
      await this.dataSource.transaction(async (manager) => {
        const repository = this.getOnboardingRequestRepository(manager);
        const current = await repository.findOne({
          where: { id: onboardingRequestId, company_id: companyId },
          lock: { mode: 'pessimistic_write' },
        });
        // Only a still-open request can be marked failed (never overwrite
        // a completion or cancellation that happened meanwhile).
        if (
          !current ||
          ![
            OnboardingRequestStatusEnum.SUBMITTED,
            OnboardingRequestStatusEnum.IN_REVIEW,
            OnboardingRequestStatusEnum.IN_PROGRESS,
            OnboardingRequestStatusEnum.ACTIVATION_FAILED,
          ].includes(current.status)
        ) {
          return;
        }
        current.status = OnboardingRequestStatusEnum.ACTIVATION_FAILED;
        current.activation_failed_at = new Date();
        current.metadata = {
          ...(current.metadata ?? {}),
          activation_failure: {
            message,
            failed_at: new Date().toISOString(),
            attempted_by_company_user_id: actor.companyMembershipId ?? null,
          },
        };
        await repository.save(current);
        await this.onboardingAuditService.log(
          {
            company_id: companyId,
            onboarding_request_id: current.id,
            action: 'onboarding_request.activation_failed',
            entity_name: 'onboarding_request',
            entity_id: current.id,
            actor,
            payload: { message },
          },
          manager,
        );
      });
    } catch (recordError) {
      Logger.error(
        `Failed to record activation failure for onboarding request ${onboardingRequestId}`,
        recordError instanceof Error ? recordError.stack : String(recordError),
        OnboardingService.name,
      );
    }
  }

  private assertNotOwnOnboardingRequest(
    actor: AuthenticatedUser,
    request: OnboardingRequest,
    message: string,
  ): void {
    const isOwnRequest =
      (actor.employeeId != null && actor.employeeId === request.employee_id) ||
      (actor.companyMembershipId != null &&
        request.employee?.company_user_id != null &&
        actor.companyMembershipId === request.employee.company_user_id);
    if (isOwnRequest) {
      throw new ForbiddenException(message);
    }
  }

  private assertOnboardingStarted(request: OnboardingRequest): void {
    if (
      ![
        OnboardingRequestStatusEnum.SUBMITTED,
        OnboardingRequestStatusEnum.IN_REVIEW,
        OnboardingRequestStatusEnum.IN_PROGRESS,
        OnboardingRequestStatusEnum.ACTIVATION_FAILED,
      ].includes(request.status)
    ) {
      throw new BadRequestException(
        'Only started onboarding requests can be completed',
      );
    }
  }

  private async getPayrollAndContractReadiness(
    companyId: number,
    employeeId: number,
    manager: EntityManager,
  ): Promise<string[]> {
    const employee = await manager.getRepository(Employee).findOneOrFail({
      where: { id: employeeId, company_id: companyId },
    });
    const effectiveDate =
      employee.hire_date ?? new Date().toISOString().slice(0, 10);
    const [profile, salary, contract, source, branch, settings] =
      await Promise.all([
        manager.getRepository(EmployeePayrollProfile).findOne({
          where: {
            companyId,
            employeeId,
            payrollEnabled: true,
            payrollHold: false,
          },
        }),
        manager.getRepository(EmployeeCompensationVersion).findOne({
          where: {
            companyId,
            employeeId,
            status: EmployeeCompensationVersionStatusEnum.ACTIVE,
          },
          order: { effectiveFrom: 'DESC' },
        }),
        manager.getRepository(EmploymentContract).findOne({
          where: {
            companyId,
            employeeId,
            status: EmploymentContractStatus.SIGNED,
          },
          order: { version: 'DESC' },
        }),
        resolveEmployeePayrollData(manager, employee, effectiveDate),
        employeeBranchPayrollJurisdiction(manager, employee, effectiveDate),
        manager
          .getRepository(PayrollSettings)
          .findOne({ where: { companyId } }),
      ]);
    const companyJurisdiction = settings?.jurisdictionCode ?? 'TZ_MAINLAND';
    const employeeJurisdiction = branch.jurisdiction ?? companyJurisdiction;
    const effectiveSchemes = await loadEffectiveStatutorySchemes(
      manager,
      companyId,
      effectiveDate,
      companyJurisdiction,
      employeeJurisdiction,
    );
    const schemes = branch.problem
      ? effectiveSchemes.filter(
          ({ schemeType }) => !usesBranchPayrollJurisdiction(schemeType),
        )
      : effectiveSchemes;
    const missing: string[] = [];
    if (branch.problem) missing.push('employee branch payroll jurisdiction');
    if (!employee.primary_position_id) missing.push('position');
    if (!employee.reports_to) missing.push('reporting manager');
    if (!profile) missing.push('payroll profile');
    const membershipCodes = source.memberships.map((item) => item.schemeCode);
    const statutoryContext = {
      memberships: membershipCodes,
      pensionJurisdiction: branch.problem
        ? undefined
        : (branch.jurisdiction ?? settings?.jurisdictionCode),
      loanBeneficiary: source.memberships.some(
        (item) =>
          item.schemeCode === 'HESLB' ||
          schemes.some(
            (scheme) =>
              scheme.schemeCode === item.schemeCode &&
              (scheme.schemeType === StatutorySchemeTypeEnum.STUDENT_LOAN ||
                scheme.applicability ===
                  StatutoryApplicabilityEnum.LOAN_BENEFICIARIES),
          ),
      ),
      employmentType: employee.employment_type?.toUpperCase(),
      taxResidencyCode: source.tax?.taxResidencyCode,
      employerSector: settings?.employerSector,
    };
    const incomeTaxApplies = schemes.some(
      (scheme) =>
        scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
        !statutorySkipReason(scheme, statutoryContext),
    );
    if (!source.taxId && (incomeTaxApplies || !schemes.length))
      missing.push('TIN');
    if (!source.tax) missing.push('tax details');
    const memberships = employeeStatutoryReadiness(
      schemes,
      source.memberships,
      statutoryContext,
    );
    if (!memberships.pensionReady) missing.push('pension enrollment');
    if (!memberships.healthReady) missing.push('health enrollment');
    if (!memberships.studentLoanReady || !memberships.schemesReady)
      missing.push('statutory memberships');
    if (
      (profile?.paymentMethod ?? settings?.paymentMethod ?? 'BANK_TRANSFER') ===
        'BANK_TRANSFER' &&
      !selectEmployeePayrollBank(
        source.accounts,
        salary?.currency ?? settings?.currency ?? profile?.currency,
      )
    )
      missing.push('bank account');
    if (
      !salary ||
      !salary.approvedByCompanyUserId ||
      salary.approvedByCompanyUserId === salary.createdByCompanyUserId
    ) {
      missing.push('independently approved starting salary');
    }
    const hasSignatureEvidence =
      !!contract?.signedAt &&
      !!contract.signedByUserId &&
      !!contract.signedName?.trim() &&
      !!contract.documentId;
    if (
      !contract ||
      !hasSignatureEvidence ||
      contract.startDate > effectiveDate ||
      (contract.endDate && contract.endDate < effectiveDate)
    )
      missing.push('signed employment contract');
    const family = await this.familyContacts.summary(
      companyId,
      employeeId,
      manager,
    );
    if (!family.complete && !family.exception) {
      missing.push(
        ...Object.values(family.missing).map(
          (item) => `Family & Contacts — ${item.label}`,
        ),
      );
    }
    return missing;
  }

  async reopenOnboardingRequest(
    companyId: number,
    onboardingRequestId: number,
    dto: ReopenOnboardingRequestDto,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);
    this.assertNotOwnOnboardingRequest(
      actor,
      request,
      'You cannot reopen your own onboarding request',
    );
    if (request.status !== OnboardingRequestStatusEnum.REJECTED) {
      throw new ConflictException(
        'Only a rejected onboarding request can be reopened',
      );
    }
    if (request.employee?.employment_status === EmploymentStatusEnum.ACTIVE) {
      throw new ConflictException(
        'Cannot reopen onboarding for an employee who is already active',
      );
    }

    const reason = dto.reason?.trim() || null;
    const reopened = await this.dataSource.transaction(async (manager) => {
      const repository = this.getOnboardingRequestRepository(manager);
      const current = await repository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (current.status !== OnboardingRequestStatusEnum.REJECTED) {
        throw new ConflictException(
          'Only a rejected onboarding request can be reopened',
        );
      }
      // Another request may have been raised for this employee after the
      // rejection; reopening must not create a second active onboarding.
      await this.ensureNoActiveOnboarding(
        companyId,
        current.employee_id,
        manager,
        current.id,
      );

      // Submitting the draft rebuilds approvals and tasks from the workflow,
      // so keep the rejected round on the request for history.
      const history = Array.isArray(current.metadata?.rejection_history)
        ? (current.metadata.rejection_history as unknown[])
        : [];
      current.metadata = {
        ...(current.metadata ?? {}),
        rejection_history: [
          ...history,
          {
            rejection_reason: current.rejection_reason ?? null,
            rejected_round_submitted_at:
              current.submitted_at?.toISOString() ?? null,
            reopened_at: new Date().toISOString(),
            reopened_by_company_user_id: actor.companyMembershipId ?? null,
            reopen_reason: reason,
          },
        ],
      };
      current.status = OnboardingRequestStatusEnum.DRAFT;
      current.rejection_reason = null;
      current.current_approval_level = 0;
      await repository.save(current);

      await this.onboardingAuditService.log(
        {
          company_id: companyId,
          onboarding_request_id: current.id,
          action: 'onboarding_request.reopened',
          entity_name: 'onboarding_request',
          entity_id: current.id,
          actor,
          payload: { reason },
        },
        manager,
      );
      return current;
    });

    return {
      message:
        'Onboarding request reopened as a draft. Review it and submit to restart approvals.',
      data: { id: reopened.id, status: reopened.status },
    };
  }

  async cancelOnboarding(
    companyId: number,
    onboardingRequestId: number,
    dto: CancelOnboardingRequestDto,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    if (
      request.status === OnboardingRequestStatusEnum.CANCELLED ||
      request.status === OnboardingRequestStatusEnum.COMPLETED
    ) {
      throw new BadRequestException('Onboarding request is already closed');
    }

    const outcome = await this.dataSource.transaction(async (manager) => {
      const requestRepository = this.getOnboardingRequestRepository(manager);
      const taskRepository = this.getOnboardingTaskRepository(manager);
      const current = await requestRepository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
        lock: { mode: 'pessimistic_write' },
      });
      // Re-check under the row lock: a concurrent completion may have won.
      if (
        current.status === OnboardingRequestStatusEnum.CANCELLED ||
        current.status === OnboardingRequestStatusEnum.COMPLETED
      ) {
        throw new ConflictException('Onboarding request is already closed');
      }

      const pendingApprovals = await this.getOnboardingApprovalRepository(
        manager,
      ).find({
        where: {
          onboarding_request_id: current.id,
          status: OnboardingApprovalStatusEnum.PENDING,
        },
      });

      await this.onboardingWorkflowService.closeAllPendingApprovals(
        current.id,
        'Skipped after onboarding cancellation',
        manager,
      );

      const openTasks = await taskRepository.find({
        where: {
          onboarding_request_id: current.id,
          status: In([
            OnboardingTaskStatusEnum.PENDING,
            OnboardingTaskStatusEnum.IN_PROGRESS,
          ]),
        },
      });
      if (openTasks.length) {
        openTasks.forEach((task) => {
          task.status = OnboardingTaskStatusEnum.CANCELLED;
          task.cancelled_at = new Date();
          task.completion_notes =
            task.completion_notes ?? 'Task cancelled with onboarding';
        });
        await taskRepository.save(openTasks);
      }

      current.status = OnboardingRequestStatusEnum.CANCELLED;
      current.cancelled_at = new Date();
      current.rejection_reason = dto.reason?.trim() || null;
      await requestRepository.save(current);
      await this.updateRequestProgress(current, manager);

      await this.onboardingAuditService.log(
        {
          company_id: companyId,
          onboarding_request_id: current.id,
          action: 'onboarding_request.cancelled',
          entity_name: 'onboarding_request',
          entity_id: current.id,
          actor,
          payload: { reason: dto.reason ?? null },
        },
        manager,
      );

      return {
        request: current,
        approverIds: pendingApprovals.map((a) => a.approver_company_user_id),
        assigneeIds: openTasks.map((t) => t.assigned_company_user_id),
        taskIds: openTasks.map((t) => t.id),
      };
    });

    this.emitOnboardingCancelled(
      companyId,
      request,
      outcome,
      dto.reason?.trim() || null,
      actor,
    );

    return { message: 'Onboarding request cancelled successfully' };
  }

  async createTask(
    companyId: number,
    onboardingRequestId: number,
    dto: CreateOnboardingTaskDto,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    if (
      request.status === OnboardingRequestStatusEnum.CANCELLED ||
      request.status === OnboardingRequestStatusEnum.COMPLETED
    ) {
      throw new BadRequestException(
        'Cannot add task to closed onboarding request',
      );
    }

    if (dto.assigned_department_id) {
      const department = await this.departmentRepository.findOne({
        where: {
          id: dto.assigned_department_id,
          company_id: companyId,
        },
      });
      if (!department) {
        throw new NotFoundException('Department not found');
      }
    }

    if (dto.assigned_company_user_id) {
      const membership = await this.companyUserRepository.findOne({
        where: {
          id: dto.assigned_company_user_id,
          company_id: companyId,
        },
      });
      if (!membership) {
        throw new NotFoundException('Assigned company user not found');
      }
    }

    const created = await this.dataSource.transaction(async (manager) => {
      const taskRepository = this.getOnboardingTaskRepository(manager);
      const requestRepository = this.getOnboardingRequestRepository(manager);

      const task = await taskRepository.save(
        taskRepository.create({
          onboarding_request_id: onboardingRequestId,
          workflow_step_id: null,
          task_no: await this.generateTaskNo(onboardingRequestId, manager),
          title: dto.title.trim(),
          description: this.normalizeOptionalString(dto.description),
          task_type: dto.task_type ?? OnboardingTaskTypeEnum.GENERAL,
          status: OnboardingTaskStatusEnum.PENDING,
          assigned_department_id: dto.assigned_department_id ?? null,
          assigned_company_user_id: dto.assigned_company_user_id ?? null,
          due_date: dto.due_date ? new Date(dto.due_date) : null,
          created_by_company_user_id: actor.companyMembershipId ?? null,
        }),
      );

      const currentRequest = await requestRepository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      await this.updateRequestProgress(currentRequest, manager);

      return task;
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_task.created',
      entity_name: 'onboarding_task',
      entity_id: created.id,
      actor,
    });

    this.emitOnboardingTaskAssigned(
      companyId,
      onboardingRequestId,
      created,
      actor,
    ).catch(() => {});

    return this.mapTask(created);
  }

  async completeTask(
    companyId: number,
    onboardingRequestId: number,
    taskId: number,
    dto: CompleteOnboardingTaskDto,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );

    const task = await this.onboardingTaskRepository.findOne({
      where: {
        id: taskId,
        onboarding_request_id: onboardingRequestId,
      },
      relations: { workflow_step: true },
    });
    if (!task) {
      throw new NotFoundException('Onboarding task not found');
    }

    if (task.status === OnboardingTaskStatusEnum.COMPLETED) {
      throw new BadRequestException('Task is already completed');
    }
    if (task.status === OnboardingTaskStatusEnum.CANCELLED) {
      throw new BadRequestException('Task is cancelled');
    }

    await this.assertCanCompleteTask(
      actor,
      task,
      request.employee.company_user_id,
    );
    if (
      task.task_type === OnboardingTaskTypeEnum.ASSET &&
      request.employee.company_user_id &&
      actor.companyMembershipId === request.employee.company_user_id
    ) {
      throw new ForbiddenException(
        'Employees cannot issue assets to themselves',
      );
    }

    if (
      task.task_type === OnboardingTaskTypeEnum.DOCUMENT ||
      task.task_type === OnboardingTaskTypeEnum.ACKNOWLEDGEMENT ||
      task.task_type === OnboardingTaskTypeEnum.SYSTEM
    ) {
      throw new BadRequestException(
        'This task type is managed automatically and cannot be completed manually',
      );
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const taskRepository = this.getOnboardingTaskRepository(manager);
      const requestRepository = this.getOnboardingRequestRepository(manager);
      const documentRepository = this.getDocumentRepository(manager);

      await requestRepository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
        lock: { mode: 'pessimistic_write' },
      });
      const execution = await this.findOnboardingRequestOrFail(
        companyId,
        onboardingRequestId,
        manager,
      );

      const currentTask = await taskRepository.findOneOrFail({
        where: { id: taskId, onboarding_request_id: onboardingRequestId },
        relations: { workflow_step: true },
      });
      if (
        currentTask.status !== OnboardingTaskStatusEnum.PENDING &&
        currentTask.status !== OnboardingTaskStatusEnum.IN_PROGRESS
      ) {
        throw new BadRequestException(
          'Task is no longer available for completion',
        );
      }

      if (!isOnboardingTaskReady(execution, currentTask)) {
        throw new BadRequestException(
          'Complete the preceding workflow steps before completing this task',
        );
      }

      if (
        currentTask.completion_evidence_required &&
        !dto.evidence_document_id
      ) {
        throw new BadRequestException(
          'evidence_document_id is required to complete this task',
        );
      }

      if (dto.evidence_document_id) {
        const evidenceDocument = await documentRepository.findOne({
          where: {
            id: dto.evidence_document_id,
            company_id: companyId,
            entity_type: DocumentEntityTypeEnum.ONBOARDING,
            entity_id: onboardingRequestId,
          },
        });

        if (!evidenceDocument) {
          throw new NotFoundException('Evidence document not found');
        }

        if (
          currentTask.required_document_type_code &&
          evidenceDocument.document_type !==
            currentTask.required_document_type_code
        ) {
          throw new BadRequestException(
            'Evidence document type does not satisfy this task requirement',
          );
        }

        if (
          currentTask.requires_verified_document &&
          !evidenceDocument.is_verified
        ) {
          throw new BadRequestException(
            'A verified onboarding document is required to complete this task',
          );
        }
      }

      if (currentTask.task_type === OnboardingTaskTypeEnum.ASSET) {
        const details = recordValue(dto.completion_data);
        const assetType =
          typeof details.asset_type === 'string'
            ? details.asset_type.trim().toLowerCase()
            : '';
        const identifier =
          typeof details.asset_identifier === 'string'
            ? details.asset_identifier.trim()
            : '';
        const condition =
          typeof details.condition_at_issue === 'string'
            ? details.condition_at_issue.trim()
            : '';
        const label = currentTask.title.trim();
        if (
          !Object.values(OffboardingAssetTypeEnum).includes(
            assetType as OffboardingAssetTypeEnum,
          )
        ) {
          throw new BadRequestException(
            'Select a valid asset type before marking the item as given',
          );
        }
        if (
          !label ||
          label.length > 180 ||
          identifier.length > 120 ||
          condition.length > 50
        ) {
          throw new BadRequestException(
            'Asset label, identifier, or condition exceeds the supported length',
          );
        }
        const assetRepository = manager.getRepository(EmployeeAsset);
        if (identifier) {
          await manager.query(
            'SELECT pg_advisory_xact_lock($1, hashtext($2))',
            [companyId, identifier],
          );
          const duplicate = await assetRepository.findOne({
            where: { company_id: companyId, asset_identifier: identifier },
          });
          if (duplicate) {
            throw new ConflictException(
              'Asset identifier is already registered for this company',
            );
          }
        }
        const issued = await assetRepository.save(
          assetRepository.create({
            company_id: companyId,
            employee_id: execution.employee_id,
            asset_type: assetType,
            asset_label: label,
            asset_identifier: identifier || null,
            issued_at: formatDateOnly(new Date()),
            condition_at_issue: condition || null,
            issued_by_company_user_id: actor.companyMembershipId ?? null,
            status: EmployeeAssetStatusEnum.ACTIVE,
            metadata: {
              source: 'ONBOARDING_TASK',
              onboarding_request_id: onboardingRequestId,
              onboarding_task_id: currentTask.id,
            },
          }),
        );
        currentTask.completion_data = {
          employee_asset_id: issued.id,
          asset_type: issued.asset_type,
          asset_identifier: issued.asset_identifier,
          condition_at_issue: issued.condition_at_issue,
        };
      } else {
        currentTask.completion_data = dto.completion_data ?? null;
      }

      currentTask.status = OnboardingTaskStatusEnum.COMPLETED;
      currentTask.started_at = currentTask.started_at ?? new Date();
      currentTask.completed_at = new Date();
      currentTask.completed_by_company_user_id =
        actor.companyMembershipId ?? null;
      currentTask.completion_notes = dto.completion_notes?.trim() || null;
      currentTask.evidence_document_id = dto.evidence_document_id ?? null;
      await taskRepository.save(currentTask);

      const currentRequest = await requestRepository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      await this.updateRequestProgress(currentRequest, manager);

      return currentTask;
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_task.completed',
      entity_name: 'onboarding_task',
      entity_id: updated.id,
      actor,
    });
    const issuedAssetId = updated.completion_data?.employee_asset_id;
    if (typeof issuedAssetId === 'number') {
      await this.onboardingAuditService.log({
        company_id: companyId,
        onboarding_request_id: onboardingRequestId,
        action: 'onboarding_asset.issued',
        entity_name: 'employee_asset',
        entity_id: issuedAssetId,
        actor,
      });
    }

    await this.eventEmitter.emitAsync(
      OnboardingTaskCompletedEvent.EVENT,
      new OnboardingTaskCompletedEvent(
        companyId,
        request.id,
        updated.id,
        updated.title,
        `${request.employee.first_name} ${request.employee.last_name}`.trim(),
        actor.companyMembershipId ?? null,
        actor.employeeNo || actor.email,
        request.employee.company_user_id ?? null,
        request.created_by_company_user_id ?? null,
        request.onboarding_no ?? null,
        updated.task_no ?? null,
        `${this.configService.get<string>('APP_FRONTEND_URL') ?? ''}/dashboard/employees/onboarding?tab=requests&request_id=${request.id}`,
      ),
    );

    const activation = await this.emitNewlyReadyWorkflowActions(
      companyId,
      request,
      actor,
    );
    return { ...this.mapTask(updated), activation };
  }

  async findAllTasks(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const tasks = await this.onboardingTaskRepository.find({
      where: { onboarding_request_id: onboardingRequestId },
      relations: {
        assigned_department: true,
        assigned_company_user: { user: true },
        completed_by_company_user: { user: true },
        workflow_step: true,
      },
      order: { task_no: 'ASC' },
    });

    return tasks.map((t) => ({
      ...this.mapTask(t),
      is_actionable: isOnboardingTaskReady(request, t),
    }));
  }

  async findOneTask(
    companyId: number,
    onboardingRequestId: number,
    taskId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const task = await this.onboardingTaskRepository.findOne({
      where: { id: taskId, onboarding_request_id: onboardingRequestId },
      relations: {
        assigned_department: true,
        assigned_company_user: { user: true },
        completed_by_company_user: { user: true },
      },
    });
    if (!task) throw new NotFoundException('Task not found');

    return this.mapTask(task);
  }

  async reassignTask(
    companyId: number,
    onboardingRequestId: number,
    taskId: number,
    dto: {
      assigned_company_user_id?: number;
      assigned_department_id?: number;
      due_date?: string;
    },
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const task = await this.onboardingTaskRepository.findOneOrFail({
      where: { id: taskId, onboarding_request_id: onboardingRequestId },
    });

    if (dto.assigned_company_user_id !== undefined) {
      task.assigned_company_user_id = dto.assigned_company_user_id;
    }
    if (dto.assigned_department_id !== undefined) {
      task.assigned_department_id = dto.assigned_department_id;
    }
    if (dto.due_date !== undefined) {
      task.due_date = dto.due_date ? new Date(dto.due_date) : null;
    }

    const updated = await this.onboardingTaskRepository.save(task);

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_task.reassigned',
      entity_name: 'onboarding_task',
      entity_id: taskId,
      actor,
      payload: {
        assigned_company_user_id: updated.assigned_company_user_id,
        assigned_department_id: updated.assigned_department_id,
        due_date: updated.due_date,
      },
    });

    if (
      dto.assigned_company_user_id !== undefined &&
      updated.assigned_company_user_id
    ) {
      this.emitOnboardingTaskAssigned(
        companyId,
        onboardingRequestId,
        updated,
        actor,
      ).catch(() => {});
    }

    return this.mapTask(updated);
  }

  async applyApprovalAction(
    companyId: number,
    onboardingRequestId: number,
    dto: OnboardingApprovalActionDto,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);
    const membershipId = await this.resolveActiveCompanyMembershipId(
      companyId,
      actor,
    );

    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const updated = await this.dataSource.transaction(async (manager) => {
      const current = await this.onboardingWorkflowService.applyApprovalAction(
        onboardingRequestId,
        membershipId,
        dto,
        manager,
      );
      if (
        (current as OnboardingRequest & { approval_action_replay?: boolean })
          .approval_action_replay
      ) {
        return current;
      }
      await this.updateRequestProgress(current, manager);

      return this.getOnboardingRequestRepository(manager).findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
        relations: {
          employee: {
            company_user: true,
            primary_department: true,
            primary_position: true,
          },
          workflow: true,
          tasks: true,
          approvals: { approver: { user: true }, workflow_step: true },
        },
      });
    });

    if (
      (updated as OnboardingRequest & { approval_action_replay?: boolean })
        .approval_action_replay
    ) {
      const latest = await this.findOnboardingRequestOrFail(
        companyId,
        onboardingRequestId,
      );
      return this.mapRequest(
        latest,
        await this.loadOnboardingDocuments(companyId, onboardingRequestId),
      );
    }

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: updated.id,
      action: dto.approve
        ? 'onboarding_request.approved_step'
        : 'onboarding_request.rejected',
      entity_name: 'onboarding_request',
      entity_id: updated.id,
      actor,
      payload: {
        status: updated.status,
        current_approval_level: updated.current_approval_level,
      },
    });

    const activation = await this.emitNewlyReadyWorkflowActions(
      companyId,
      request,
      actor,
    );
    const documents = await this.loadOnboardingDocuments(companyId, updated.id);
    const latest =
      activation.status === 'completed'
        ? await this.findOnboardingRequestOrFail(companyId, onboardingRequestId)
        : updated;
    return { ...this.mapRequest(latest, documents), activation };
  }

  private async resolveActiveCompanyMembershipId(
    companyId: number,
    actor: AuthenticatedUser,
  ): Promise<number> {
    const membership = await this.companyUserRepository.findOne({
      where: {
        company_id: companyId,
        user_id: actor.id,
        status: 'active',
      },
      select: ['id'],
    });

    if (!membership) {
      throw new ForbiddenException(
        'Your active company membership could not be verified',
      );
    }

    return membership.id;
  }

  async delegateApproval(
    companyId: number,
    onboardingRequestId: number,
    approvalId: number,
    dto: DelegateOnboardingApprovalDto,
    actor: AuthenticatedUser,
  ) {
    this.hrAccessService.assertCompanyScopedActor(actor);
    // Changing who approves is an HR administration action (update) that
    // also hands over approval authority (approve): require both, so neither
    // a plain approver nor a non-approving editor can redirect approvals.
    if (
      !hasPermission(actor.permissions, 'onboarding_requests:update') ||
      !hasPermission(actor.permissions, 'onboarding_requests:approve')
    ) {
      throw new ForbiddenException(
        'You do not have permission to change onboarding approvers',
      );
    }

    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const delegated = await this.dataSource.transaction(async (manager) => {
      const approvalRepository = this.getOnboardingApprovalRepository(manager);
      const companyUserRepository = this.getCompanyUserRepository(manager);

      const approval = await approvalRepository.findOneOrFail({
        where: {
          id: approvalId,
          onboarding_request_id: onboardingRequestId,
        },
      });

      if (
        approval.status !== OnboardingApprovalStatusEnum.PENDING ||
        approval.approval_level !== request.current_approval_level
      ) {
        throw new BadRequestException(
          'Only approvals at the current workflow level can be delegated',
        );
      }

      const delegate = await companyUserRepository.findOne({
        where: {
          id: dto.delegate_company_user_id,
          company_id: companyId,
          status: 'active',
        },
        relations: {
          user: true,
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

      if (!delegate) {
        throw new NotFoundException('Delegate company user not found');
      }

      if (delegate.id === approval.approver_company_user_id) {
        throw new BadRequestException(
          'The delegate must be different from the current approver',
        );
      }

      const delegatePermissions = new Set<string>();
      delegate.permission_assignments?.forEach((assignment) => {
        if (assignment.permission?.name) {
          delegatePermissions.add(assignment.permission.name);
        }
      });
      delegate.role_assignments?.forEach((assignment) => {
        if (!isAssignmentActive(assignment)) return;
        assignment.role?.permissions?.forEach((permission) => {
          if (permission?.name) {
            delegatePermissions.add(permission.name);
          }
        });
      });
      if (
        !hasPermission(
          Array.from(delegatePermissions),
          'onboarding_requests:approve',
        )
      ) {
        const delegateName = [
          delegate.user?.first_name,
          delegate.user?.last_name,
        ]
          .filter(Boolean)
          .join(' ')
          .trim();
        throw new BadRequestException({
          statusCode: 400,
          code: 'ONBOARDING_ASSIGNEE_PERMISSION_REQUIRED',
          message: `${delegateName || `User #${delegate.user_id}`} cannot be assigned as an approver because they do not have onboarding_requests:approve.`,
          assigned_user_id: delegate.id,
          required_permission: 'onboarding_requests:approve',
          permission_fix_path: `/dashboard/companies?membership_id=${delegate.id}&permission=onboarding_requests%3Aapprove`,
        });
      }

      approval.original_approver_company_user_id =
        approval.original_approver_company_user_id ??
        approval.approver_company_user_id;
      approval.delegated_from_company_user_id =
        approval.approver_company_user_id ?? null;
      approval.approver_company_user_id = delegate.id;
      approval.delegated_at = new Date();
      approval.delegation_reason = dto.reason.trim();

      return approvalRepository.save(approval);
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_approval.delegated',
      entity_name: 'onboarding_approval',
      entity_id: delegated.id,
      actor,
      payload: {
        delegate_company_user_id: delegated.approver_company_user_id,
        delegated_from_company_user_id:
          delegated.delegated_from_company_user_id,
      },
    });

    if (
      delegated.approval_level === request.current_approval_level &&
      isOnboardingStepReady(request, delegated.approval_level)
    ) {
      const delegate = await this.companyUserRepository.findOne({
        where: {
          id: delegated.approver_company_user_id ?? 0,
          company_id: companyId,
          status: 'active',
        },
        relations: { user: true },
      });
      const recipient = buildNotificationRecipient(delegate?.user, {
        companyUserId: delegate?.id,
      });
      if (recipient) {
        const frontendUrl = this.configService.get<string>('APP_FRONTEND_URL')!;
        const employeeName =
          `${request.employee.first_name} ${request.employee.last_name}`.trim();
        this.eventEmitter.emit(
          OnboardingApprovalRequiredEvent.EVENT,
          new OnboardingApprovalRequiredEvent(
            employeeName,
            [recipient],
            `${frontendUrl}/dashboard/employees/onboarding?tab=requests&request_id=${request.id}`,
            request.id,
            companyId,
            actor.companyMembershipId ?? null,
            request.onboarding_no,
          ),
        );
      }
    }

    return this.mapApproval(delegated);
  }

  async acknowledgeOnboarding(
    companyId: number,
    onboardingRequestId: number,
    dto: AcknowledgeOnboardingDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext = EMPTY_AUDIT_CONTEXT,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    if (
      actor.employeeId !== request.employee_id &&
      actor.companyMembershipId !== request.employee.company_user_id
    ) {
      throw new ForbiddenException(
        'Only the employee on this onboarding request can acknowledge it',
      );
    }

    if (!dto.accepted) {
      throw new BadRequestException(
        'accepted must be true to acknowledge onboarding',
      );
    }

    const expectedVersion =
      this.configService.get<string>('ONBOARDING_ACKNOWLEDGEMENT_VERSION') ??
      null;
    if (expectedVersion && dto.acknowledgement_version !== expectedVersion) {
      throw new BadRequestException(
        `acknowledgement_version must match the active version ${expectedVersion}`,
      );
    }

    const acknowledgementDocument = dto.acknowledgement_document_id
      ? await this.documentRepository.findOne({
          where: {
            id: dto.acknowledgement_document_id,
            company_id: companyId,
            entity_type: DocumentEntityTypeEnum.ONBOARDING,
            entity_id: onboardingRequestId,
          },
        })
      : null;
    if (dto.acknowledgement_document_id && !acknowledgementDocument) {
      throw new BadRequestException(
        'Acknowledgement document version is not available for this onboarding request',
      );
    }
    if (!acknowledgementDocument && !expectedVersion) {
      throw new BadRequestException(
        'A published acknowledgement document version is required',
      );
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const requestRepository = this.getOnboardingRequestRepository(manager);
      const taskRepository = this.getOnboardingTaskRepository(manager);

      const current = await requestRepository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      current.employee_acknowledged_at = new Date();
      current.employee_acknowledged_by_user_id = actor.id;
      current.employee_acknowledgement_version = dto.acknowledgement_version;
      current.employee_acknowledgement_document_id =
        acknowledgementDocument?.id ?? null;
      current.employee_acknowledgement_document_hash = acknowledgementDocument
        ? createHash('sha256')
            .update(
              `${acknowledgementDocument.id}:${acknowledgementDocument.file_path}:${acknowledgementDocument.updated_at.toISOString()}`,
            )
            .digest('hex')
        : createHash('sha256')
            .update(dto.acknowledgement_version)
            .digest('hex');
      current.employee_acknowledgement_ip = context.ipAddress;
      await requestRepository.save(current);

      const acknowledgementTasks = await taskRepository.find({
        where: {
          onboarding_request_id: onboardingRequestId,
          task_type: OnboardingTaskTypeEnum.ACKNOWLEDGEMENT,
          status: OnboardingTaskStatusEnum.PENDING,
        },
      });

      for (const task of acknowledgementTasks) {
        task.status = OnboardingTaskStatusEnum.COMPLETED;
        task.started_at = task.started_at ?? new Date();
        task.completed_at = new Date();
        task.completed_by_company_user_id = actor.companyMembershipId ?? null;
        task.completion_notes = 'Completed from employee acknowledgement';
        task.completion_data = {
          acknowledgement_version: dto.acknowledgement_version,
          ip_address: context.ipAddress,
          user_agent: context.userAgent,
          request_id: context.requestId,
        };
        await taskRepository.save(task);
      }

      await this.updateRequestProgress(current, manager);

      return requestRepository.findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
        relations: {
          employee: {
            company_user: true,
            primary_department: true,
            primary_position: true,
          },
          workflow: true,
          tasks: true,
          approvals: { approver: { user: true }, workflow_step: true },
        },
      });
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_request.acknowledged',
      entity_name: 'onboarding_request',
      entity_id: onboardingRequestId,
      actor,
      payload: {
        acknowledgement_version: dto.acknowledgement_version,
        ip_address: context.ipAddress,
        request_id: context.requestId,
      },
    });

    const activation = await this.emitNewlyReadyWorkflowActions(
      companyId,
      request,
      actor,
    );
    const documents = await this.loadOnboardingDocuments(companyId, updated.id);
    const latest =
      activation.status === 'completed'
        ? await this.findOnboardingRequestOrFail(companyId, onboardingRequestId)
        : updated;
    return { ...this.mapRequest(latest, documents), activation };
  }

  async addDocument(
    companyId: number,
    onboardingRequestId: number,
    dto: UploadDocumentDto,
    actor: AuthenticatedUser,
    advanceWorkflow = true,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);
    const storedFile = await this.filesService.savePrivateBase64File(dto.file, {
      directorySegments: ['documents', 'onboarding', `company-${companyId}`],
      fileNamePrefix: `onboarding-${onboardingRequestId}`,
      allowedMimeTypes: [...HR_PRIVATE_DOCUMENT_MIME_TYPES],
      maxFileSizeBytes: HR_PRIVATE_DOCUMENT_MAX_BYTES,
      validateFileSignature: true,
    });

    const document = await this.dataSource.transaction(async (manager) => {
      const repository = this.getDocumentRepository(manager);
      const created = await repository.save(
        repository.create({
          company_id: companyId,
          entity_type: DocumentEntityTypeEnum.ONBOARDING,
          entity_id: onboardingRequestId,
          module: DocumentModuleEnum.ONBOARDING,
          document_type: this.normalizeOptionalString(dto.document_type),
          title: dto.title.trim(),
          description: this.normalizeOptionalString(dto.description),
          file_name: storedFile.storedFileName,
          original_file_name: storedFile.originalFileName,
          mime_type: storedFile.mimeType,
          file_extension: storedFile.fileExtension,
          file_size: String(storedFile.fileSize),
          file_path: storedFile.publicPath,
          uploaded_by_company_user_id: actor.companyMembershipId ?? null,
          expiry_date: dto.expiry_date ? new Date(dto.expiry_date) : null,
          metadata: {
            onboarding_review_status: 'submitted',
            onboarding_review_comment: null,
          },
        }),
      );

      await this.synchronizeDocumentTasks(
        companyId,
        onboardingRequestId,
        manager,
      );

      const currentRequest = await this.getOnboardingRequestRepository(
        manager,
      ).findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      await this.updateRequestProgress(currentRequest, manager);

      return created;
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_document.uploaded',
      entity_name: 'document',
      entity_id: document.id,
      actor,
      payload: {
        title: document.title,
        document_type: document.document_type,
      },
    });

    const activation = advanceWorkflow
      ? await this.emitNewlyReadyWorkflowActions(companyId, request, actor)
      : undefined;
    return { ...this.mapDocument(document), activation };
  }

  async addOwnDocument(
    companyId: number,
    onboardingRequestId: number,
    dto: UploadDocumentDto,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    if (
      actor.employeeId !== request.employee_id &&
      actor.companyMembershipId !== request.employee.company_user_id
    ) {
      throw new ForbiddenException(
        'Only the employee on this onboarding request can upload documents',
      );
    }
    if (
      [
        OnboardingRequestStatusEnum.CANCELLED,
        OnboardingRequestStatusEnum.COMPLETED,
        OnboardingRequestStatusEnum.ACTIVATING,
      ].includes(request.status)
    ) {
      throw new ConflictException(
        'Documents cannot be submitted after onboarding is closed',
      );
    }
    dto = { ...dto, document_type: dto.document_type?.trim() || 'other' };
    const uploaded = await this.addDocument(
      companyId,
      onboardingRequestId,
      dto,
      actor,
      false,
    );
    const previousDocuments = await this.documentRepository.find({
      where: {
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: onboardingRequestId,
        document_type: dto.document_type,
      },
      order: { created_at: 'DESC' },
    });
    await this.dataSource.transaction(async (manager) => {
      for (const previous of previousDocuments) {
        if (previous.id === Number(uploaded.id)) continue;
        previous.is_verified = false;
        previous.verified_at = null;
        previous.verified_by_company_user_id = null;
        previous.metadata = {
          ...(previous.metadata ?? {}),
          onboarding_review_status: 'superseded',
        };
        await this.getDocumentRepository(manager).save(previous);
      }
      await this.synchronizeDocumentTasks(
        companyId,
        onboardingRequestId,
        manager,
      );
    });
    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_document.replaced',
      entity_name: 'document',
      entity_id: Number(uploaded.id),
      actor,
      payload: { document_type: dto.document_type ?? null },
    });
    const activation = await this.emitNewlyReadyWorkflowActions(
      companyId,
      request,
      actor,
    );
    return { ...uploaded, activation };
  }

  async downloadDocument(
    companyId: number,
    onboardingRequestId: number,
    documentId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );

    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const document = await this.documentRepository.findOne({
      where: {
        id: documentId,
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: onboardingRequestId,
      },
    });

    if (!document) {
      throw new NotFoundException('Onboarding document not found');
    }

    const buffer = await this.filesService.readManagedFile(document.file_path);

    if (!buffer) {
      throw new NotFoundException(
        'Onboarding document file was not found in storage',
      );
    }

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_document.downloaded',
      entity_name: 'document',
      entity_id: document.id,
      actor,
      payload: {
        title: document.title,
      },
    });

    return {
      buffer,
      fileName: document.original_file_name ?? document.file_name,
      mimeType: document.mime_type ?? 'application/octet-stream',
    };
  }

  async verifyDocument(
    companyId: number,
    onboardingRequestId: number,
    documentId: number,
    dto: VerifyDocumentDto,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const document = await this.documentRepository.findOne({
      where: {
        id: documentId,
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: onboardingRequestId,
      },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }

    const reviewStatus =
      dto.status ?? (dto.is_verified ? 'approved' : 'pending');
    const reviewComment = dto.review_comment?.trim() || null;
    if (reviewStatus === 'rejected' && !reviewComment) {
      throw new BadRequestException(
        'A reason is required when rejecting an onboarding document',
      );
    }
    document.is_verified = reviewStatus === 'approved';
    document.verified_at = document.is_verified ? new Date() : null;
    document.verified_by_company_user_id = document.is_verified
      ? (actor.companyMembershipId ?? null)
      : null;
    document.metadata = {
      ...(document.metadata ?? {}),
      onboarding_review_status: reviewStatus,
      onboarding_review_comment: reviewComment,
      onboarding_reviewed_at: new Date().toISOString(),
      onboarding_reviewed_by_company_user_id: actor.companyMembershipId ?? null,
    };

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = this.getDocumentRepository(manager);
      const persisted = await repository.save(document);
      await this.synchronizeDocumentTasks(
        companyId,
        onboardingRequestId,
        manager,
      );

      const currentRequest = await this.getOnboardingRequestRepository(
        manager,
      ).findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      await this.updateRequestProgress(currentRequest, manager);
      return persisted;
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action:
        reviewStatus === 'approved'
          ? 'onboarding_document.verified'
          : reviewStatus === 'rejected'
            ? 'onboarding_document.rejected'
            : 'onboarding_document.unverified',
      entity_name: 'document',
      entity_id: saved.id,
      actor,
      payload: { status: reviewStatus, comment: reviewComment },
    });

    const activation = await this.emitNewlyReadyWorkflowActions(
      companyId,
      request,
      actor,
    );
    return { ...this.mapDocument(saved), activation };
  }

  async listDocuments(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const documents = await this.documentRepository.find({
      where: {
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: onboardingRequestId,
      },
      order: { created_at: 'DESC' },
    });

    return documents.map((doc) => this.mapDocument(doc));
  }

  async updateDocument(
    companyId: number,
    onboardingRequestId: number,
    documentId: number,
    dto: {
      title?: string;
      description?: string | null;
      expiry_date?: string | null;
    },
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const document = await this.documentRepository.findOne({
      where: {
        id: documentId,
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: onboardingRequestId,
      },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }

    if (dto.title !== undefined) document.title = dto.title.trim();
    if (dto.description !== undefined)
      document.description = dto.description?.trim() ?? null;
    if (dto.expiry_date !== undefined)
      document.expiry_date = dto.expiry_date ? new Date(dto.expiry_date) : null;

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = this.getDocumentRepository(manager);
      const persisted = await repository.save(document);
      await this.synchronizeDocumentTasks(
        companyId,
        onboardingRequestId,
        manager,
      );

      const currentRequest = await this.getOnboardingRequestRepository(
        manager,
      ).findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      await this.updateRequestProgress(currentRequest, manager);
      return persisted;
    });

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_document.updated',
      entity_name: 'document',
      entity_id: saved.id,
      actor,
      payload: { title: saved.title },
    });

    const activation = await this.emitNewlyReadyWorkflowActions(
      companyId,
      request,
      actor,
    );
    return { ...this.mapDocument(saved), activation };
  }

  async removeDocument(
    companyId: number,
    onboardingRequestId: number,
    documentId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const document = await this.documentRepository.findOne({
      where: {
        id: documentId,
        company_id: companyId,
        entity_type: DocumentEntityTypeEnum.ONBOARDING,
        entity_id: onboardingRequestId,
      },
    });
    if (!document) {
      throw new NotFoundException('Document not found');
    }

    const filePath = document.file_path;
    await this.dataSource.transaction(async (manager) => {
      await this.getDocumentRepository(manager).remove(document);
      await this.synchronizeDocumentTasks(
        companyId,
        onboardingRequestId,
        manager,
      );

      const currentRequest = await this.getOnboardingRequestRepository(
        manager,
      ).findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      await this.updateRequestProgress(currentRequest, manager);
    });
    await this.filesService.removeManagedFile(filePath);

    await this.onboardingAuditService.log({
      company_id: companyId,
      onboarding_request_id: onboardingRequestId,
      action: 'onboarding_document.deleted',
      entity_name: 'document',
      entity_id: documentId,
      actor,
      payload: { title: document.title },
    });
  }

  async getOverview(
    companyId: number,
    after: number,
    actor: AuthenticatedUser,
  ) {
    const query = this.onboardingRequestRepository
      .createQueryBuilder('request')
      .leftJoinAndSelect('request.employee', 'employee')
      .leftJoinAndSelect('employee.primary_department', 'department')
      .leftJoinAndSelect('request.tasks', 'task')
      .leftJoinAndSelect('task.assigned_company_user', 'assignee')
      .leftJoinAndSelect('assignee.user', 'assignedUser')
      .leftJoinAndSelect('task.assigned_department', 'assignedDepartment')
      .leftJoinAndSelect('task.workflow_step', 'taskStep')
      .leftJoinAndSelect('taskStep.assigned_role', 'assignedRole')
      .leftJoinAndSelect('request.approvals', 'approval')
      .leftJoinAndSelect('approval.approver', 'approver')
      .leftJoinAndSelect('approver.user', 'approverUser')
      .leftJoinAndSelect('approval.workflow_step', 'approvalStep')
      .where('request.company_id = :companyId', { companyId })
      .andWhere('request.id > :after', { after })
      .andWhere('request.status NOT IN (:...closed)', {
        closed: ['completed', 'cancelled'],
      });
    const accessibleIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (accessibleIds !== null) {
      if (!accessibleIds.length) return { data: [], next_cursor: null };
      query.andWhere('request.employee_id IN (:...accessibleIds)', {
        accessibleIds,
      });
    }
    const requests = await query
      .orderBy('request.id', 'ASC')
      .take(50)
      .getMany();
    const data: ReturnType<typeof buildOnboardingOverview>[] = [];
    for (const request of requests) {
      const missing = await this.getPayrollAndContractReadiness(
        companyId,
        request.employee_id,
        this.dataSource.manager,
      );
      data.push(buildOnboardingOverview(request, missing));
    }
    return {
      data,
      next_cursor:
        requests.length === 50 ? requests[requests.length - 1].id : null,
    };
  }

  @Cron(CronExpression.EVERY_HOUR)
  async notifyActivationReadyRequests(): Promise<void> {
    let after = 0;
    while (true) {
      const requests = await this.onboardingRequestRepository
        .createQueryBuilder('request')
        .leftJoinAndSelect('request.employee', 'employee')
        .where('request.status IN (:...statuses)', {
          statuses: [
            'submitted',
            'in_review',
            'in_progress',
            'activation_failed',
          ],
        })
        .andWhere('request.id > :after', { after })
        .orderBy('request.id', 'ASC')
        .take(50)
        .getMany();
      for (const request of requests) {
        try {
          const readiness = await this.dataSource.transaction((manager) =>
            this.loadActivationReadiness(
              request.company_id,
              request.id,
              manager,
            ),
          );
          if (readiness.ready_to_activate) {
            await this.eventEmitter.emitAsync(
              OnboardingActivationReadyEvent.EVENT,
              new OnboardingActivationReadyEvent(
                request.company_id,
                request.id,
                request.onboarding_no,
                [request.employee?.first_name, request.employee?.last_name]
                  .filter(Boolean)
                  .join(' ') || 'Employee',
              ),
            );
          }
        } catch (error) {
          Logger.error(
            `Could not notify activation readiness for request ${request.id}`,
            error instanceof Error ? error.stack : undefined,
            OnboardingService.name,
          );
        }
      }
      if (requests.length < 50) return;
      after = requests[requests.length - 1].id;
    }
  }

  private async loadActivationReadiness(
    companyId: number,
    requestId: number,
    manager: EntityManager,
  ) {
    const current = await this.findOnboardingRequestOrFail(
      companyId,
      requestId,
      manager,
    );
    current.tasks = await this.getOnboardingTaskRepository(manager).find({
      where: { onboarding_request_id: current.id },
      relations: {
        assigned_company_user: { user: true },
        assigned_department: true,
        workflow_step: { assigned_role: true },
      },
      order: { id: 'ASC' },
    });
    const missing = await this.getPayrollAndContractReadiness(
      companyId,
      current.employee_id,
      manager,
    );
    return buildActivationReadiness(current, missing);
  }

  async getActivationReadiness(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);
    return this.dataSource.transaction((manager) =>
      this.loadActivationReadiness(companyId, onboardingRequestId, manager),
    );
  }

  async getOnboardingProgress(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const summary = await this.dataSource.transaction(async (manager) => {
      const current = await this.getOnboardingRequestRepository(
        manager,
      ).findOneOrFail({
        where: { id: onboardingRequestId, company_id: companyId },
      });
      const progress = await this.updateRequestProgress(current, manager);
      return progress;
    });

    return {
      onboarding_request_id: request.id,
      onboarding_no: request.onboarding_no,
      status: request.status,
      progress_percentage: summary.progress_percentage,
      tasks: {
        total: summary.total_tasks,
        completed: summary.completed_tasks,
      },
      approvals: {
        total: summary.total_approvals,
        approved: summary.approved_approvals,
      },
    };
  }

  async getOnboardingAuditLogs(
    companyId: number,
    onboardingRequestId: number,
    actor: AuthenticatedUser,
  ) {
    const request = await this.findOnboardingRequestOrFail(
      companyId,
      onboardingRequestId,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, request.employee);

    const logs = await this.onboardingAuditLogRepository.find({
      where: {
        company_id: companyId,
        onboarding_request_id: onboardingRequestId,
      },
      relations: {
        actor_company_user: {
          user: true,
        },
      },
      order: { id: 'DESC' },
    });

    return logs.map((entry) => ({
      id: entry.id,
      company_id: entry.company_id,
      onboarding_request_id: entry.onboarding_request_id,
      action: entry.action,
      entity_name: entry.entity_name,
      entity_id: entry.entity_id,
      payload: entry.payload,
      created_at: entry.created_at,
      actor_company_user_id: entry.actor_company_user_id,
      actor_user_id: entry.actor_user_id,
      actor: entry.actor_company_user?.user
        ? {
            id: entry.actor_company_user.user.id,
            first_name: entry.actor_company_user.user.first_name,
            last_name: entry.actor_company_user.user.last_name,
            email: entry.actor_company_user.user.email,
          }
        : null,
    }));
  }

  private async finalizeAfterWorkflowAction(
    companyId: number,
    requestId: number,
    actor: AuthenticatedUser,
  ): Promise<ActivationOutcome> {
    if (!hasPermission(actor.permissions, 'onboarding_requests:complete')) {
      return {
        status: 'hr_review_required',
        message:
          'Work saved. Authorized HR can activate the employee once all requirements are ready.',
      };
    }
    try {
      const readiness = await this.getActivationReadiness(
        companyId,
        requestId,
        actor,
      );
      if (!readiness.ready_to_activate) {
        return {
          status: 'pending',
          message: readiness.closed
            ? 'Onboarding is already closed.'
            : `Work saved. ${readiness.blocker_count} activation requirements remain; review the activation overview.`,
        };
      }
      await this.completeOnboarding(companyId, requestId, actor);
      return {
        status: 'completed',
        message: 'Onboarding finalized and employee activated.',
      };
    } catch (error) {
      Logger.error(
        `Automatic onboarding activation failed for request ${requestId}`,
        error instanceof Error ? error.stack : undefined,
        OnboardingService.name,
      );
      return {
        status: 'failed',
        message:
          'Work saved, but automatic activation could not be confirmed. HR should refresh the activation overview and use Activate employee if still needed.',
      };
    }
  }

  private async emitNewlyReadyWorkflowActions(
    companyId: number,
    before: OnboardingRequest,
    actor: AuthenticatedUser,
  ): Promise<ActivationOutcome> {
    const requestId = before.id;
    const current = await this.onboardingRequestRepository.findOne({
      where: { id: requestId, company_id: companyId },
      relations: {
        employee: true,
        tasks: { workflow_step: true },
        approvals: { approver: { user: true } },
      },
    });
    if (!current)
      return {
        status: 'pending',
        message:
          'Work saved. Refresh the onboarding request to check activation.',
      };
    for (const task of current.tasks ?? []) {
      const previousTask = before?.tasks?.find((entry) => entry.id === task.id);
      if (
        isOnboardingTaskReady(current, task) &&
        !(before && previousTask && isOnboardingTaskReady(before, previousTask))
      ) {
        await this.emitOnboardingTaskAssigned(
          companyId,
          requestId,
          task,
          actor,
        );
      }
    }
    const readyApprovals = (current.approvals ?? []).filter((approval) => {
      if (
        approval.status !== OnboardingApprovalStatusEnum.PENDING ||
        approval.approval_level !== current.current_approval_level ||
        !isOnboardingStepReady(current, approval.approval_level)
      )
        return false;
      return (
        !before ||
        before.current_approval_level !== approval.approval_level ||
        !isOnboardingStepReady(before, approval.approval_level)
      );
    });
    const recipients = readyApprovals.flatMap((approval) => {
      const recipient = buildNotificationRecipient(approval.approver?.user, {
        companyUserId: approval.approver?.id,
      });
      return recipient ? [recipient] : [];
    });
    if (recipients.length) {
      this.eventEmitter.emit(
        OnboardingApprovalRequiredEvent.EVENT,
        new OnboardingApprovalRequiredEvent(
          `${current.employee.first_name} ${current.employee.last_name}`.trim(),
          recipients,
          `${this.configService.get<string>('APP_FRONTEND_URL') ?? ''}/dashboard/employees/onboarding?tab=requests&request_id=${requestId}`,
          requestId,
          companyId,
          actor.companyMembershipId ?? null,
          current.onboarding_no,
        ),
      );
    }
    return this.finalizeAfterWorkflowAction(companyId, requestId, actor);
  }

  private async emitOnboardingSubmitted(
    companyId: number,
    request: OnboardingRequest,
    actor: AuthenticatedUser,
  ): Promise<void> {
    try {
      const loaded = await this.onboardingRequestRepository.findOne({
        where: { id: request.id, company_id: companyId },
        relations: {
          employee: { company_user: { user: true } },
          approvals: {
            approver: { user: true },
          },
          tasks: { workflow_step: true },
        },
      });
      if (!loaded?.employee?.company_user?.user?.email) return;

      const employeeName = `${loaded.employee.first_name} ${loaded.employee.last_name}`;
      const employeeEmail = loaded.employee.company_user.user.email;
      const frontendUrl = this.configService.get<string>('APP_FRONTEND_URL')!;

      const firstLevel = Math.min(
        ...loaded.approvals.map((a) => a.approval_level).filter((l) => l > 0),
      );
      const approvers: NotificationRecipient[] = loaded.approvals
        .filter(
          (approval) =>
            approval.status === OnboardingApprovalStatusEnum.PENDING &&
            approval.approval_level === firstLevel &&
            isOnboardingStepReady(loaded, approval.approval_level),
        )
        .flatMap((approval) => {
          const recipient = buildNotificationRecipient(
            approval.approver?.user,
            {
              companyUserId: approval.approver?.id,
            },
          );
          return recipient ? [recipient] : [];
        });

      this.eventEmitter.emit(
        OnboardingSubmittedEvent.EVENT,
        new OnboardingSubmittedEvent(
          companyId,
          employeeName,
          employeeEmail,
          approvers,
          `${frontendUrl}/dashboard/employees/onboarding?tab=requests&request_id=${request.id}`,
          `${frontendUrl}/dashboard/me/onboarding?request_id=${request.id}`,
          loaded.id,
          actor.companyMembershipId ??
            loaded.created_by_company_user_id ??
            null,
          loaded.employee.company_user.id,
          loaded.onboarding_no,
        ),
      );
    } catch {
      // Ignore errors when best-effort notification fails.
    }
  }

  private async emitOnboardingCompleted(
    companyId: number,
    request: OnboardingRequest,
    actor: AuthenticatedUser,
  ): Promise<void> {
    try {
      const loaded = await this.onboardingRequestRepository.findOne({
        where: { id: request.id },
        relations: {
          employee: {
            company_user: { user: true },
            manager: { company_user: { user: true } },
            primary_department: {
              manager: { company_user: { user: true } },
            },
          },
        },
      });
      if (!loaded?.employee?.company_user?.user?.email) return;

      const employee = loaded.employee;
      const employeeName = `${employee.first_name} ${employee.last_name}`;
      const employeeEmail = employee.company_user!.user.email;
      const managerEmail = employee.manager?.company_user?.user?.email ?? null;
      const managerName = employee.manager
        ? `${employee.manager.first_name} ${employee.manager.last_name}`
        : null;
      const departmentHead = employee.primary_department?.manager ?? null;
      const departmentHeadEmail =
        departmentHead?.company_user?.user?.email ?? null;
      const departmentHeadName = departmentHead
        ? `${departmentHead.first_name} ${departmentHead.last_name}`
        : null;
      const frontendUrl = this.configService.get<string>('APP_FRONTEND_URL')!;

      this.eventEmitter.emit(
        OnboardingCompletedEvent.EVENT,
        new OnboardingCompletedEvent(
          employeeName,
          employeeEmail,
          managerEmail,
          managerName,
          `${frontendUrl}/dashboard/me/onboarding?request_id=${request.id}`,
          loaded.id,
          companyId,
          actor.companyMembershipId ??
            loaded.finalized_by_company_user_id ??
            null,
          employee.company_user!.id,
          employee.manager?.company_user?.id ?? null,
          loaded.onboarding_no,
          departmentHeadEmail,
          departmentHeadName,
          departmentHead?.company_user?.id ?? null,
          employee.primary_department?.name ?? null,
        ),
      );
    } catch {
      // Ignore errors when best-effort notification fails.
    }
  }

  private emitOnboardingCancelled(
    companyId: number,
    request: OnboardingRequest,
    outcome: {
      request: OnboardingRequest;
      approverIds: (number | null)[];
      assigneeIds: (number | null)[];
      taskIds: number[];
    },
    reason: string | null,
    actor: AuthenticatedUser,
  ): void {
    try {
      const recipients = new Set<number>();
      [
        ...outcome.approverIds,
        ...outcome.assigneeIds,
        outcome.request.created_by_company_user_id,
      ].forEach((id) => {
        if (id && id !== actor.companyMembershipId) recipients.add(id);
      });
      const employeeName = request.employee
        ? `${request.employee.first_name ?? ''} ${request.employee.last_name ?? ''}`.trim()
        : '';
      const frontendUrl = this.configService.get<string>('APP_FRONTEND_URL')!;

      this.eventEmitter.emit(
        OnboardingCancelledEvent.EVENT,
        new OnboardingCancelledEvent(
          companyId,
          outcome.request.id,
          outcome.request.onboarding_no ?? null,
          employeeName || 'An employee',
          reason,
          actor.companyMembershipId ?? null,
          [...recipients],
          outcome.taskIds,
          `${frontendUrl}/dashboard/employees/onboarding?tab=requests&request_id=${outcome.request.id}`,
        ),
      );
    } catch {
      // Best-effort: the cancellation itself is already committed.
    }
  }

  private async emitOnboardingTaskAssigned(
    companyId: number,
    onboardingRequestId: number,
    task: OnboardingTask,
    actor: AuthenticatedUser,
  ): Promise<void> {
    const loadedTask = await this.onboardingTaskRepository.findOne({
      where: {
        id: task.id,
        onboarding_request_id: onboardingRequestId,
      },
      relations: {
        assigned_company_user: { user: true },
        workflow_step: true,
        onboarding_request: {
          employee: true,
        },
      },
    });

    if (!loadedTask) {
      return;
    }

    const employee = loadedTask.onboarding_request?.employee;
    const employeeName =
      `${employee?.first_name ?? ''} ${employee?.last_name ?? ''}`.trim() ||
      'Employee';

    const recipients = await this.resolveTaskRecipients(
      companyId,
      {
        assigned_user_id: loadedTask.assigned_company_user_id,
        assigned_department_id: loadedTask.assigned_department_id,
        assigned_role_id: loadedTask.workflow_step?.assigned_role_id,
        metadata: loadedTask.workflow_step?.metadata,
      },
      employee?.company_user_id ?? null,
    );
    this.emitTaskAssignedToRecipients({
      recipients,
      employeeName,
      task: loadedTask,
      companyId,
      onboardingRequestId,
      senderCompanyUserId: actor.companyMembershipId ?? null,
    });
  }
}
