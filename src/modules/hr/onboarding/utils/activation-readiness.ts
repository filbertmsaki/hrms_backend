import { OnboardingRequest } from '../entities/onboarding-request.entity';
import { OnboardingTaskStatusEnum } from '../enums/onboarding-task-status.enum';
import { OnboardingRequestStatusEnum } from '../enums/onboarding-request-status.enum';
import { OnboardingApprovalStatusEnum } from '../enums/onboarding-approval-status.enum';
import { onboardingPositionId } from './position-assignment';
import {
  isOnboardingStepReady,
  isOnboardingTaskReady,
} from './workflow-readiness';

export type ReadinessRequirement = {
  id: string;
  label: string;
  group: string;
  owner: string;
  required: boolean;
  status: 'complete' | 'pending' | 'blocked' | 'skipped';
  action: 'details' | 'tasks' | 'approvals' | 'payroll' | 'contracts';
  actionable?: boolean;
  waiting_reason?: string | null;
  due_date?: string | null;
};

const payrollRequirements = [
  ['position', 'Position assigned', 'HR', 'details'],
  ['reporting manager', 'Reporting manager assigned', 'HR', 'details'],
  ['payroll profile', 'Payroll enabled and not on hold', 'Payroll', 'payroll'],
  ['TIN', 'Verified tax identification number', 'HR', 'details'],
  ['tax details', 'Employee tax details', 'Payroll', 'payroll'],
  ['pension enrollment', 'Pension enrollment', 'Payroll', 'payroll'],
  ['health enrollment', 'Health insurance enrollment', 'Payroll', 'payroll'],
  [
    'statutory memberships',
    'Verified statutory memberships',
    'Payroll',
    'payroll',
  ],
  ['bank account', 'Verified bank account', 'HR', 'details'],
  [
    'independently approved starting salary',
    'Independently approved starting salary',
    'Payroll approver',
    'payroll',
  ],
  [
    'signed employment contract',
    'Signed contract covering the start date',
    'HR / Employee',
    'contracts',
  ],
] as const;

export function buildActivationReadiness(
  request: OnboardingRequest,
  missing: string[],
) {
  const closed = ['completed', 'cancelled'].includes(request.status);
  const started = [
    'submitted',
    'in_review',
    'in_progress',
    'activation_failed',
    'completed',
  ].includes(request.status);
  const requirements: ReadinessRequirement[] = [
    {
      id: 'workflow',
      label: 'Onboarding submitted and started',
      group: 'Registration & review',
      owner: 'HR',
      required: true,
      status: started ? 'complete' : 'blocked',
      action: 'details',
    },
    ...request.tasks.map((task): ReadinessRequirement => {
      const assignee = task.assigned_company_user?.user;
      const step = task.workflow_step;
      const positionId = onboardingPositionId(step?.metadata);
      const owner = assignee
        ? `${assignee.first_name} ${assignee.last_name}`.trim() ||
          assignee.email
        : (positionId ? `Position #${String(positionId)}` : null) ||
          task.assigned_department?.name ||
          step?.assigned_role?.display_name ||
          step?.assigned_role?.name ||
          (task.assigned_company_user_id
            ? `Assigned member #${task.assigned_company_user_id}`
            : 'HR — assign an owner');
      return {
        id: `task-${task.id}`,
        label: task.title,
        group: 'Checklist & documents',
        owner,
        required: task.is_required !== false,
        status:
          task.status === OnboardingTaskStatusEnum.COMPLETED
            ? 'complete'
            : task.status === OnboardingTaskStatusEnum.CANCELLED
              ? 'blocked'
              : 'pending',
        action: 'tasks',
        actionable: isOnboardingTaskReady(request, task),
        waiting_reason:
          !closed &&
          !isOnboardingTaskReady(request, task) &&
          ['pending', 'in_progress'].includes(task.status)
            ? !started
              ? 'HR must start the onboarding workflow first.'
              : 'Waiting for earlier required workflow steps to complete.'
            : null,
        due_date: task.due_date ? new Date(task.due_date).toISOString() : null,
      };
    }),
    ...request.approvals.map(
      (approval): ReadinessRequirement => ({
        id: `approval-${approval.id}`,
        label:
          approval.workflow_step?.name ||
          `Approval level ${approval.approval_level}`,
        group: 'Approvals',
        owner: approval.approver?.user
          ? `${approval.approver.user.first_name} ${approval.approver.user.last_name}`.trim() ||
            approval.approver.user.email
          : 'Assigned approver',
        required: true,
        status:
          approval.status === OnboardingApprovalStatusEnum.APPROVED
            ? 'complete'
            : approval.status === OnboardingApprovalStatusEnum.SKIPPED
              ? 'skipped'
              : approval.status === OnboardingApprovalStatusEnum.REJECTED
                ? 'blocked'
                : 'pending',
        action: 'approvals',
        actionable:
          approval.status === OnboardingApprovalStatusEnum.PENDING &&
          isOnboardingStepReady(request, approval.approval_level),
        waiting_reason:
          approval.status === OnboardingApprovalStatusEnum.PENDING &&
          !isOnboardingStepReady(request, approval.approval_level)
            ? 'Waiting for earlier required workflow steps to complete.'
            : null,
      }),
    ),
    ...payrollRequirements.map(
      ([key, label, owner, action]): ReadinessRequirement => ({
        id: key,
        label,
        group: action === 'contracts' ? 'Contract' : 'Employment & payroll',
        owner,
        required: true,
        status:
          missing.includes(key) ||
          (key === 'bank account' && missing.includes('verified bank account'))
            ? 'pending'
            : 'complete',
        action,
      }),
    ),
  ];
  const knownChecks = new Set<string>([
    ...payrollRequirements.map(([key]) => key),
    'verified bank account',
  ]);
  for (const missingCheck of missing) {
    if (!knownChecks.has(missingCheck)) {
      requirements.push({
        id: `additional-${missingCheck}`,
        label: missingCheck,
        group: 'Additional activation requirements',
        owner: 'HR / Payroll',
        required: true,
        status: 'blocked',
        action: 'details',
      });
    }
  }
  const blockers = requirements.filter(
    (item) => item.required && !['complete', 'skipped'].includes(item.status),
  );
  const mandatory = requirements.filter((item) => item.required);
  return {
    employee_id: request.employee_id,
    employee_status: request.employee?.employment_status,
    request_status: request.status,
    ready_to_activate: !closed && blockers.length === 0,
    closed,
    blocker_count: blockers.length,
    activation_failure: readActivationFailure(request),
    completed_required: mandatory.length - blockers.length,
    total_required: mandatory.length,
    next_action:
      blockers.find(
        (item) => item.status === 'blocked' || item.actionable !== false,
      ) ??
      blockers[0] ??
      null,
    requirements,
  };
}

export type ActivationFailure = {
  message: string;
  failed_at: string;
  attempted_by_company_user_id: number | null;
};

function readActivationFailure(
  request: OnboardingRequest,
): ActivationFailure | null {
  if (request.status !== OnboardingRequestStatusEnum.ACTIVATION_FAILED) {
    return null;
  }
  const value = request.metadata?.activation_failure;
  if (!value || typeof value !== 'object') return null;
  return value as ActivationFailure;
}
