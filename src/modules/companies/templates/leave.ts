import { randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import { LeaveApprovalWorkflowStep } from '../../hr/leave/entities/leave-approval-workflow-step.entity';
import { LeaveApprovalWorkflow } from '../../hr/leave/entities/leave-approval-workflow.entity';
import { LeavePolicyType } from '../../hr/leave/entities/leave-policy-type.entity';
import { LeavePolicy } from '../../hr/leave/entities/leave-policy.entity';
import { LeaveType } from '../../hr/leave/entities/leave-type.entity';
import { LeaveAccrualMethodEnum } from '../../hr/leave/enums/leave-accrual-method.enum';
import { LeaveApprovalActionTypeEnum } from '../../hr/leave/enums/leave-approval-action-type.enum';
import { LeaveApproverTypeEnum } from '../../hr/leave/enums/leave-approver-type.enum';
import { LeaveGenderRestrictionEnum } from '../../hr/leave/enums/leave-gender-restriction.enum';
import { LeaveRecordStatusEnum } from '../../hr/leave/enums/leave-record-status.enum';
import { Role } from '../../roles/entities/role.entity';
import {
  DRAFT_REVIEW_PREFIX,
  TemplateCompany,
  TemplateOptions,
} from './template-types';

/* Leave types (Tanzania Employment and Labour Relations Act values). */
type LeaveTypeSeed = {
  code: string;
  name: string;
  description: string;
  isPaid: boolean;
  requiresAttachment: boolean;
  isCarryForwardAllowed: boolean;
  /** null = no cap; 0 = nothing carries forward */
  maxCarryForwardDays: number | null;
  maxDaysPerYear: number;
  genderRestriction: LeaveGenderRestrictionEnum;
};

export const LEAVE_TYPE_SEEDS: LeaveTypeSeed[] = [
  {
    code: 'ANNUAL',
    name: 'Annual Leave',
    description:
      'Minimum 28 consecutive days per 12-month cycle. Counted as consecutive calendar days, and public holidays falling inside the leave period are included. Pro-rata annual leave pay is calculated at 1 day of basic wage for every 13 days worked or entitled to work.',
    isPaid: true,
    requiresAttachment: false,
    isCarryForwardAllowed: true,
    maxCarryForwardDays: null,
    maxDaysPerYear: 28,
    genderRestriction: LeaveGenderRestrictionEnum.ANY,
  },
  {
    code: 'PAID_OCCASIONAL',
    name: 'Paid Occasional / Casual Leave',
    description:
      'No fixed statutory number of days. If granted at the employee request, it may be deducted from annual leave entitlement. Example: 2 paid occasional days may reduce annual leave balance from 28 to 26.',
    isPaid: true,
    requiresAttachment: false,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 0,
    genderRestriction: LeaveGenderRestrictionEnum.ANY,
  },
  {
    code: 'SICK',
    name: 'Sick Leave',
    description:
      '126 days per 36-month cycle. The first 63 days are paid at full basic wage and the second 63 days at half basic wage. A valid medical certificate may be required before payment.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 126,
    genderRestriction: LeaveGenderRestrictionEnum.ANY,
  },
  {
    code: 'MATERNITY',
    name: 'Maternity Leave',
    description:
      '84 paid days for a single birth. The employee should give at least 3 months notice supported by a medical certificate. Leave may start from 4 weeks before expected birth, or earlier if medically certified.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 84,
    genderRestriction: LeaveGenderRestrictionEnum.FEMALE,
  },
  {
    code: 'MATERNITY_MULTIPLE',
    name: 'Maternity Leave - Multiple Birth',
    description:
      '100 paid days where the employee gives birth to more than one child at the same time, for example twins.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 100,
    genderRestriction: LeaveGenderRestrictionEnum.FEMALE,
  },
  {
    code: 'MATERNITY_CHILD_LOSS',
    name: 'Maternity Leave - Child Dies Within One Year',
    description:
      'Additional 84 paid days if the child dies within one year of birth. The additional leave applies within the leave cycle.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 84,
    genderRestriction: LeaveGenderRestrictionEnum.FEMALE,
  },
  {
    code: 'MATERNITY_PREMATURE',
    name: 'Maternity Leave - Premature Child',
    description:
      'Under the 2025 amendments, an employee who gives birth to a premature child is entitled to paid maternity leave from the date of birth up to completion of 40 weeks of pregnancy, in addition to the ordinary maternity leave period.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 0,
    genderRestriction: LeaveGenderRestrictionEnum.FEMALE,
  },
  {
    code: 'PATERNITY',
    name: 'Paternity Leave',
    description:
      '3 paid days per 36-month cycle. Must be taken within 7 days of the child birth, and the employee must be the father of the child. The 3 days are the total entitlement within the cycle regardless of how many children are born.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 3,
    genderRestriction: LeaveGenderRestrictionEnum.MALE,
  },
  {
    code: 'PATERNITY_PREMATURE',
    name: 'Paternity Leave - Premature Child',
    description:
      '7 paid days in case of premature birth under the 2025 amendments. The leave must be taken within 7 days of the premature birth.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 7,
    genderRestriction: LeaveGenderRestrictionEnum.MALE,
  },
  {
    code: 'UNPAID',
    name: 'Unpaid Leave',
    description:
      'Employer may grant unpaid leave upon written application for a period not exceeding 30 days. It may be extended further by agreement between employer and employee.',
    isPaid: false,
    requiresAttachment: false,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 30,
    genderRestriction: LeaveGenderRestrictionEnum.ANY,
  },
  {
    code: 'COMPASSIONATE',
    name: 'Compassionate Leave',
    description:
      '4 paid days per 36-month cycle for sickness or death of the employee child, or death of spouse, parent, grandparent, grandchild, or sibling. The employer may require reasonable proof.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 4,
    genderRestriction: LeaveGenderRestrictionEnum.ANY,
  },
  {
    code: 'TRADE_UNION',
    name: 'Trade Union Leave',
    description:
      'Reasonable paid leave for trade union representatives or office bearers to perform union-related duties or relevant training. No fixed statutory number of days and it may be regulated by agreement.',
    isPaid: true,
    requiresAttachment: true,
    isCarryForwardAllowed: false,
    maxCarryForwardDays: 0,
    maxDaysPerYear: 0,
    genderRestriction: LeaveGenderRestrictionEnum.ANY,
  },
];

/* Default leave policy. */
type PolicyTypeSeed = {
  leaveTypeCode: string;
  annualQuotaDays: number;
  maxPerRequestDays: number | null;
  requiresApproval: boolean;
  /** Per-type accrual override; omitted = the policy's (yearly). */
  accrualMethod?: LeaveAccrualMethodEnum;
};

const LEAVE_POLICY_NAME = 'General Leave Policy';

const POLICY_TYPE_SEEDS: PolicyTypeSeed[] = [
  {
    leaveTypeCode: 'ANNUAL',
    annualQuotaDays: 28,
    maxPerRequestDays: 28,
    requiresApproval: true,
    // Annual leave accrues daily pro-rata from the employment start date.
    accrualMethod: LeaveAccrualMethodEnum.DAILY,
  },
  {
    leaveTypeCode: 'PAID_OCCASIONAL',
    annualQuotaDays: 0,
    maxPerRequestDays: null,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'SICK',
    annualQuotaDays: 126,
    maxPerRequestDays: 126,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'MATERNITY',
    annualQuotaDays: 84,
    maxPerRequestDays: 84,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'MATERNITY_MULTIPLE',
    annualQuotaDays: 100,
    maxPerRequestDays: 100,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'MATERNITY_CHILD_LOSS',
    annualQuotaDays: 84,
    maxPerRequestDays: 84,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'MATERNITY_PREMATURE',
    annualQuotaDays: 0,
    maxPerRequestDays: null,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'PATERNITY',
    annualQuotaDays: 3,
    maxPerRequestDays: 3,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'PATERNITY_PREMATURE',
    annualQuotaDays: 7,
    maxPerRequestDays: 7,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'UNPAID',
    annualQuotaDays: 30,
    maxPerRequestDays: 30,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'COMPASSIONATE',
    annualQuotaDays: 4,
    maxPerRequestDays: 4,
    requiresApproval: true,
  },
  {
    leaveTypeCode: 'TRADE_UNION',
    annualQuotaDays: 0,
    maxPerRequestDays: null,
    requiresApproval: true,
  },
];

/* Default leave approval workflow. */
type WorkflowStepSeed = {
  approvalLevel: number;
  approverType: LeaveApproverTypeEnum;
  roleName: string;
  actionType: LeaveApprovalActionTypeEnum;
  isRequired: boolean;
};

const LEAVE_WORKFLOW_NAME = 'Default Leave Approval Workflow';

// Level 1 is informational/reporting only: the department-manager step is now
// resolved at runtime from departments.manager_employee_id, not from this row.
const LEAVE_WORKFLOW_STEP_SEEDS: WorkflowStepSeed[] = [
  {
    approvalLevel: 1,
    approverType: LeaveApproverTypeEnum.ROLE,
    roleName: 'MANAGER',
    actionType: LeaveApprovalActionTypeEnum.APPROVE,
    isRequired: true,
  },
  {
    approvalLevel: 2,
    approverType: LeaveApproverTypeEnum.ROLE,
    roleName: 'HR_ADMIN',
    actionType: LeaveApprovalActionTypeEnum.APPROVE,
    isRequired: true,
  },
];

const leaveStatus = (options: TemplateOptions) =>
  options.mode === 'active'
    ? LeaveRecordStatusEnum.ACTIVE
    : LeaveRecordStatusEnum.INACTIVE;

export async function provisionLeaveTypes(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const leaveTypeRepo = manager.getRepository(LeaveType);
  let createdCount = 0;
  for (const seed of LEAVE_TYPE_SEEDS) {
    const leaveType = await leaveTypeRepo.findOne({
      where: { company_id: company.id, code: seed.code },
    });
    if (leaveType) continue;
    await leaveTypeRepo.save(
      leaveTypeRepo.create({
        company_id: company.id,
        code: seed.code,
        name: seed.name,
        description:
          options.mode === 'draft'
            ? `${DRAFT_REVIEW_PREFIX}${seed.description}`
            : seed.description,
        is_paid: seed.isPaid,
        requires_attachment: seed.requiresAttachment,
        is_carry_forward_allowed: seed.isCarryForwardAllowed,
        max_carry_forward_days:
          seed.maxCarryForwardDays === null
            ? null
            : String(seed.maxCarryForwardDays),
        max_days_per_year: String(seed.maxDaysPerYear),
        gender_restriction: seed.genderRestriction,
        status: leaveStatus(options),
      }),
    );
    createdCount += 1;
  }
  options.log(
    'LeaveTypes',
    `Created ${createdCount} new leave types (${LEAVE_TYPE_SEEDS.length - createdCount} already existed, left unchanged) for company "${company.name}"`,
  );
}

export async function provisionLeavePolicy(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const policyRepo = manager.getRepository(LeavePolicy);
  const policyTypeRepo = manager.getRepository(LeavePolicyType);
  const leaveTypeRepo = manager.getRepository(LeaveType);

  let policy = await policyRepo.findOne({
    where: { company_id: company.id, name: LEAVE_POLICY_NAME },
  });
  const policyAlreadyExisted = !!policy;
  if (!policy) {
    policy = await policyRepo.save(
      policyRepo.create({
        company_id: company.id,
        policy_key: `policy-${randomUUID()}`,
        name: LEAVE_POLICY_NAME,
        description: 'Default leave policy applicable to all employees.',
        accrual_method: LeaveAccrualMethodEnum.YEARLY,
        max_consecutive_days: null,
        min_service_months: 0,
        allow_negative_balance: false,
        attendance_balance_deduction_enabled: true,
        absent_day_deduction_days: '1.00',
        unpaid_leave_day_deduction_days: '1.00',
        half_day_deduction_days: '0.50',
        status: leaveStatus(options),
      }),
    );
  }

  let createdTypeCount = 0;
  for (const seed of POLICY_TYPE_SEEDS) {
    const leaveType = await leaveTypeRepo.findOne({
      where: { company_id: company.id, code: seed.leaveTypeCode },
    });
    if (!leaveType) continue;
    const policyType = await policyTypeRepo.findOne({
      where: { policy_id: policy.id, leave_type_id: leaveType.id },
    });
    if (policyType) continue;
    await policyTypeRepo.save(
      policyTypeRepo.create({
        policy_id: policy.id,
        leave_type_id: leaveType.id,
        annual_quota_days: String(seed.annualQuotaDays),
        max_per_request_days:
          seed.maxPerRequestDays !== null
            ? String(seed.maxPerRequestDays)
            : null,
        requires_approval: seed.requiresApproval,
        accrual_method: seed.accrualMethod ?? null,
      }),
    );
    createdTypeCount += 1;
  }
  options.log(
    'LeavePolicies',
    `${policyAlreadyExisted ? 'Policy already existed, left unchanged' : `Created policy "${LEAVE_POLICY_NAME}"`}; created ${createdTypeCount} new leave-type entries (${POLICY_TYPE_SEEDS.length - createdTypeCount} already existed, left unchanged)`,
  );
}

/** Needs the company roles. */
export async function provisionLeaveWorkflow(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const roleRepo = manager.getRepository(Role);
  const workflowRepo = manager.getRepository(LeaveApprovalWorkflow);
  const stepRepo = manager.getRepository(LeaveApprovalWorkflowStep);

  let workflow = await workflowRepo.findOne({
    where: { company_id: company.id, name: LEAVE_WORKFLOW_NAME },
  });
  const workflowAlreadyExisted = !!workflow;
  if (!workflow) {
    workflow = await workflowRepo.save(
      workflowRepo.create({
        company_id: company.id,
        name: LEAVE_WORKFLOW_NAME,
        leave_type_id: null,
        is_default: options.mode === 'active',
        status: leaveStatus(options),
      }),
    );
  }

  let createdStepCount = 0;
  for (const seed of LEAVE_WORKFLOW_STEP_SEEDS) {
    const role = await roleRepo.findOne({
      where: { name: seed.roleName, company_id: company.id },
    });
    const step = await stepRepo.findOne({
      where: { workflow_id: workflow.id, approval_level: seed.approvalLevel },
    });
    if (step) continue;
    await stepRepo.save(
      stepRepo.create({
        workflow_id: workflow.id,
        approval_level: seed.approvalLevel,
        approver_type: seed.approverType,
        role_id: role?.id ?? null,
        action_type: seed.actionType,
        is_required: seed.isRequired,
      }),
    );
    createdStepCount += 1;
  }
  options.log(
    'LeaveWorkflows',
    `${workflowAlreadyExisted ? `Workflow "${LEAVE_WORKFLOW_NAME}" already existed, left unchanged` : `Created workflow "${LEAVE_WORKFLOW_NAME}"`}; created ${createdStepCount} new steps (${LEAVE_WORKFLOW_STEP_SEEDS.length - createdStepCount} already existed, left unchanged)`,
  );
}
