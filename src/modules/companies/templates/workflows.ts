import { EntityManager } from 'typeorm';
import { OffboardingWorkflowStep } from '../../hr/offboarding/entities/offboarding-workflow-step.entity';
import { OffboardingWorkflow } from '../../hr/offboarding/entities/offboarding-workflow.entity';
import { OffboardingApprovalActionTypeEnum } from '../../hr/offboarding/enums/offboarding-approval-action-type.enum';
import { OffboardingApproverTypeEnum } from '../../hr/offboarding/enums/offboarding-approver-type.enum';
import { OffboardingRecordStatusEnum } from '../../hr/offboarding/enums/offboarding-record-status.enum';
import { OffboardingTaskTypeEnum } from '../../hr/offboarding/enums/offboarding-task-type.enum';
import { OnboardingWorkflowStep } from '../../hr/onboarding/entities/onboarding-workflow-step.entity';
import { OnboardingWorkflow } from '../../hr/onboarding/entities/onboarding-workflow.entity';
import { OnboardingRecordStatusEnum } from '../../hr/onboarding/enums/onboarding-record-status.enum';
import { OnboardingStepTypeEnum } from '../../hr/onboarding/enums/onboarding-step-type.enum';
import { ProbationPolicyCriterion } from '../../hr/probation/entities/probation-policy-criterion.entity';
import { ProbationPolicy } from '../../hr/probation/entities/probation-policy.entity';
import { Role } from '../../roles/entities/role.entity';
import { TemplateCompany, TemplateOptions } from './template-types';

/* Onboarding workflow. */
type OnboardingStepSeed = {
  stepOrder: number;
  name: string;
  description: string;
  stepType: OnboardingStepTypeEnum;
  roleName: string;
  isRequired: boolean;
  dueDays: number;
};

export const ONBOARDING_WORKFLOW_NAME = 'Standard Employee Onboarding Workflow';

export const ONBOARDING_STEP_SEEDS: OnboardingStepSeed[] = [
  {
    stepOrder: 1,
    name: 'HR Document Collection',
    description:
      'HR Officer collects and verifies all required onboarding documents: offer letter acceptance, ID copy, academic certificates, tax registration, bank details, and emergency contacts.',
    stepType: OnboardingStepTypeEnum.TASK,
    roleName: 'HR_OFFICER',
    isRequired: true,
    dueDays: 2,
  },
  {
    stepOrder: 2,
    name: 'HR Document Verification',
    description:
      'HR Officer reviews all submitted documents for completeness and authenticity. Signs off once all documents are confirmed valid.',
    stepType: OnboardingStepTypeEnum.SIGN_OFF,
    roleName: 'HR_OFFICER',
    isRequired: true,
    dueDays: 1,
  },
  {
    stepOrder: 3,
    name: 'IT Equipment & Access Setup',
    description:
      'IT Administrator provisions workstation, company email, system accounts, software licenses, and access control credentials (biometric enrollment, access card).',
    stepType: OnboardingStepTypeEnum.TASK,
    roleName: 'MANAGER',
    isRequired: true,
    dueDays: 3,
  },
  {
    stepOrder: 4,
    name: 'IT Setup Sign-Off',
    description:
      'IT Administrator confirms all equipment is issued, accounts are active, and the employee has verified access to required systems.',
    stepType: OnboardingStepTypeEnum.SIGN_OFF,
    roleName: 'MANAGER',
    isRequired: true,
    dueDays: 1,
  },
  {
    stepOrder: 5,
    name: 'Orientation & Induction',
    description:
      'Senior Employee conducts workplace orientation: company policies, code of conduct, HSE briefing, department tour, and introduction to team members.',
    stepType: OnboardingStepTypeEnum.TASK,
    roleName: 'MANAGER',
    isRequired: true,
    dueDays: 2,
  },
  {
    stepOrder: 6,
    name: 'Manager Departmental Review',
    description:
      'HR Manager reviews the completed onboarding checklist, confirms all tasks are done, and provides departmental approval before final activation.',
    stepType: OnboardingStepTypeEnum.SIGN_OFF,
    roleName: 'HR_ADMIN',
    isRequired: true,
    dueDays: 1,
  },
  {
    stepOrder: 7,
    name: 'Final HR Activation',
    description:
      'HR Manager performs the final activation of the employee profile in the system, updates employment status to ACTIVE, and marks the onboarding as complete.',
    stepType: OnboardingStepTypeEnum.SIGN_OFF,
    roleName: 'HR_ADMIN',
    isRequired: true,
    dueDays: 1,
  },
];

/* Offboarding workflow. */
type OffboardingStepSeed = {
  approvalLevel: number;
  stepName: string;
  taskTitle: string;
  taskDescription: string;
  taskType: OffboardingTaskTypeEnum;
  approverType: OffboardingApproverTypeEnum;
  roleName: string;
  actionType: OffboardingApprovalActionTypeEnum;
  isRequired: boolean;
  expectedDurationDays: number;
};

export const OFFBOARDING_WORKFLOW_NAME =
  'Standard Employee Offboarding Workflow';

export const OFFBOARDING_STEP_SEEDS: OffboardingStepSeed[] = [
  {
    approvalLevel: 1,
    stepName: 'HR Offboarding Review',
    taskTitle: 'Review offboarding request and initiate process',
    taskDescription:
      'HR Officer reviews the offboarding request, confirms exit date, and triggers the clearance process.',
    taskType: OffboardingTaskTypeEnum.HR,
    approverType: OffboardingApproverTypeEnum.ROLE,
    roleName: 'HR_OFFICER',
    actionType: OffboardingApprovalActionTypeEnum.VERIFY,
    isRequired: true,
    expectedDurationDays: 2,
  },
  {
    approvalLevel: 2,
    stepName: 'IT Access Revocation',
    taskTitle: 'Revoke system access and collect IT equipment',
    taskDescription:
      'IT Administrator revokes all system access, deactivates accounts, and collects company IT equipment.',
    taskType: OffboardingTaskTypeEnum.IT,
    approverType: OffboardingApproverTypeEnum.ROLE,
    roleName: 'MANAGER',
    actionType: OffboardingApprovalActionTypeEnum.VERIFY,
    isRequired: true,
    expectedDurationDays: 3,
  },
  {
    approvalLevel: 3,
    stepName: 'Finance Settlement',
    taskTitle: 'Process final pay and outstanding settlements',
    taskDescription:
      'HR Manager confirms all financial obligations including final salary, leave encashment, and outstanding advances.',
    taskType: OffboardingTaskTypeEnum.FINANCE,
    approverType: OffboardingApproverTypeEnum.ROLE,
    roleName: 'HR_ADMIN',
    actionType: OffboardingApprovalActionTypeEnum.VERIFY,
    isRequired: true,
    expectedDurationDays: 5,
  },
  {
    approvalLevel: 4,
    stepName: 'Manager Final Clearance',
    taskTitle: 'Final departmental clearance and handover sign-off',
    taskDescription:
      'HR Manager confirms all departmental handover tasks are complete and approves the final clearance.',
    taskType: OffboardingTaskTypeEnum.MANAGER,
    approverType: OffboardingApproverTypeEnum.ROLE,
    roleName: 'HR_ADMIN',
    actionType: OffboardingApprovalActionTypeEnum.APPROVE,
    isRequired: true,
    expectedDurationDays: 2,
  },
];

/* Probation policy. */
type ProbationCriterionSeed = {
  code: string;
  name: string;
  description: string;
  weight: string;
  maximumRating: string;
  selfRatingEnabled: boolean;
  isRequired: boolean;
  sortOrder: number;
};

const PROBATION_EFFECTIVE_FROM = '2020-01-01';

export const PROBATION_POLICY_CODE = 'DEFAULT-PROBATION';

export const PROBATION_CRITERION_SEEDS: ProbationCriterionSeed[] = [
  {
    code: 'ROLE_DELIVERY',
    name: 'Role delivery',
    description:
      'Measures how consistently the employee meets core job expectations, output targets, and quality standards.',
    weight: '40.00',
    maximumRating: '5.00',
    selfRatingEnabled: true,
    isRequired: true,
    sortOrder: 1,
  },
  {
    code: 'BEHAVIOUR_VALUES',
    name: 'Behaviour and values',
    description:
      'Assesses professionalism, collaboration, integrity, and alignment with company values during probation.',
    weight: '25.00',
    maximumRating: '5.00',
    selfRatingEnabled: true,
    isRequired: true,
    sortOrder: 2,
  },
  {
    code: 'LEARNING_AGILITY',
    name: 'Learning agility',
    description:
      'Assesses how quickly the employee learns processes, adapts to feedback, and applies new knowledge.',
    weight: '20.00',
    maximumRating: '5.00',
    selfRatingEnabled: true,
    isRequired: true,
    sortOrder: 3,
  },
  {
    code: 'ATTENDANCE_DISCIPLINE',
    name: 'Attendance and discipline',
    description:
      'Reviews punctuality, attendance consistency, and compliance with workplace policies during probation.',
    weight: '15.00',
    maximumRating: '5.00',
    selfRatingEnabled: false,
    isRequired: true,
    sortOrder: 4,
  },
];

/** Needs the company roles. */
export async function provisionOnboardingWorkflow(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const roleRepo = manager.getRepository(Role);
  const workflowRepo = manager.getRepository(OnboardingWorkflow);
  const stepRepo = manager.getRepository(OnboardingWorkflowStep);
  const active = options.mode === 'active';

  let workflow = await workflowRepo.findOne({
    where: { company_id: company.id, name: ONBOARDING_WORKFLOW_NAME },
  });
  const workflowAlreadyExisted = !!workflow;
  if (!workflow) {
    workflow = await workflowRepo.save(
      workflowRepo.create({
        company_id: company.id,
        name: ONBOARDING_WORKFLOW_NAME,
        description:
          'Standard onboarding workflow for all new employees. Covers document collection, IT setup, orientation, and final activation.',
        is_default: active,
        status: active
          ? OnboardingRecordStatusEnum.ACTIVE
          : OnboardingRecordStatusEnum.INACTIVE,
      }),
    );
  }

  let createdStepCount = 0;
  for (const seed of ONBOARDING_STEP_SEEDS) {
    const existingStep = await stepRepo.findOne({
      where: { workflow_id: workflow.id, step_order: seed.stepOrder },
    });
    if (existingStep) continue;
    const role = await roleRepo.findOne({
      where: { name: seed.roleName, company_id: company.id },
    });
    await stepRepo.save(
      stepRepo.create({
        workflow_id: workflow.id,
        step_order: seed.stepOrder,
        name: seed.name,
        description: seed.description,
        step_type: seed.stepType,
        assigned_role_id: role?.id ?? null,
        assigned_user_id: null,
        is_required: seed.isRequired,
        due_days: seed.dueDays,
      }),
    );
    createdStepCount += 1;
  }
  options.log(
    'OnboardingWorkflow',
    `${workflowAlreadyExisted ? `Workflow "${ONBOARDING_WORKFLOW_NAME}" already existed, left unchanged` : `Created workflow "${ONBOARDING_WORKFLOW_NAME}"`}; created ${createdStepCount} new steps (${ONBOARDING_STEP_SEEDS.length - createdStepCount} already existed, left unchanged)`,
  );
}

/** Needs the company roles. */
export async function provisionOffboardingWorkflow(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const roleRepo = manager.getRepository(Role);
  const workflowRepo = manager.getRepository(OffboardingWorkflow);
  const stepRepo = manager.getRepository(OffboardingWorkflowStep);
  const active = options.mode === 'active';

  let workflow = await workflowRepo.findOne({
    where: { company_id: company.id, name: OFFBOARDING_WORKFLOW_NAME },
  });
  const workflowAlreadyExisted = !!workflow;
  if (!workflow) {
    workflow = await workflowRepo.save(
      workflowRepo.create({
        company_id: company.id,
        name: OFFBOARDING_WORKFLOW_NAME,
        description:
          'Default offboarding workflow for all departing employees.',
        is_default: active,
        status: active
          ? OffboardingRecordStatusEnum.ACTIVE
          : OffboardingRecordStatusEnum.INACTIVE,
      }),
    );
  }

  let createdStepCount = 0;
  for (const seed of OFFBOARDING_STEP_SEEDS) {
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
        step_name: seed.stepName,
        task_title: seed.taskTitle,
        task_description: seed.taskDescription,
        task_type: seed.taskType,
        approver_type: seed.approverType,
        role_id: role?.id ?? null,
        action_type: seed.actionType,
        is_required: seed.isRequired,
        expected_duration_days: seed.expectedDurationDays,
      }),
    );
    createdStepCount += 1;
  }
  options.log(
    'OffboardingWorkflow',
    `${workflowAlreadyExisted ? `Workflow "${OFFBOARDING_WORKFLOW_NAME}" already existed, left unchanged` : `Created workflow "${OFFBOARDING_WORKFLOW_NAME}"`}; created ${createdStepCount} new steps (${OFFBOARDING_STEP_SEEDS.length - createdStepCount} already existed, left unchanged)`,
  );
}

export async function provisionProbationPolicy(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const policyRepo = manager.getRepository(ProbationPolicy);
  const criterionRepo = manager.getRepository(ProbationPolicyCriterion);
  const active = options.mode === 'active';

  let policy = await policyRepo.findOne({
    where: { companyId: company.id, code: PROBATION_POLICY_CODE },
  });
  const policyAlreadyExisted = !!policy;
  if (!policy) {
    policy = await policyRepo.save(
      policyRepo.create({
        companyId: company.id,
        code: PROBATION_POLICY_CODE,
        name: 'Default probation policy',
        description:
          'Baseline company-wide probation policy used when no branch, department, position, or grade-specific rule is configured.',
        employmentType: null,
        branchId: null,
        departmentId: null,
        positionId: null,
        gradeId: null,
        probationPeriodDays: 180,
        selfAssessmentRequired: true,
        objectivesRequired: true,
        minimumConfirmationScore: '60.00',
        maximumExtensions: 2,
        defaultExtensionDays: 90,
        maximumExtensionDays: 180,
        reminderDays: [30, 14, 7, 1],
        managerReviewRequired: true,
        hrApprovalRequired: true,
        confirmationLetterRequired: true,
        priority: 0,
        status: active ? 'ACTIVE' : 'DRAFT',
        effectiveFrom: PROBATION_EFFECTIVE_FROM,
        effectiveTo: null,
        isDefault: active,
        metadata: active
          ? { seeded: true, source: '040-probation-baseline' }
          : {
              seeded: true,
              source: '040-probation-baseline',
              review_required: true,
            },
      }),
    );
  }

  let createdCriterionCount = 0;
  for (const seed of PROBATION_CRITERION_SEEDS) {
    const existingCriterion = await criterionRepo.findOne({
      where: { policyId: policy.id, code: seed.code },
    });
    if (existingCriterion) continue;
    await criterionRepo.save(
      criterionRepo.create({
        policyId: policy.id,
        code: seed.code,
        name: seed.name,
        description: seed.description,
        weight: seed.weight,
        maximumRating: seed.maximumRating,
        selfRatingEnabled: seed.selfRatingEnabled,
        isRequired: seed.isRequired,
        sortOrder: seed.sortOrder,
      }),
    );
    createdCriterionCount += 1;
  }
  options.log(
    'ProbationBaseline',
    `${policyAlreadyExisted ? 'Default probation policy already existed, left unchanged' : 'Created default probation policy'}; created ${createdCriterionCount} new criteria (${PROBATION_CRITERION_SEEDS.length - createdCriterionCount} already existed, left unchanged) for company "${company.name}"`,
  );
}
