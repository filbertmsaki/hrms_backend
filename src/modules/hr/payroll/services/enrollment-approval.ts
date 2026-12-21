import {
  EmployeePayrollEnrollmentStatusEnum,
  EnrollmentApprovalDecisionEnum,
  PayrollApproverTypeEnum,
} from '../payroll.enums';

/**
 * Pure rules of the EMPLOYEE_ENROLLMENT approval chain (Payroll → Enrollment).
 * The service loads the workflow levels, decisions and active approvers.
 */

export type ApprovalLevelInput = {
  levelOrder: number;
  name: string;
  approverType: PayrollApproverTypeEnum;
  roleId: number | null;
  companyUserId: number | null;
};

export type ApprovalDecisionInput = {
  levelOrder: number | null;
  levelName: string | null;
  decision: EnrollmentApprovalDecisionEnum;
  decidedByCompanyUserId: number | null;
  note: string | null;
  decidedAt: Date;
};

export type ApprovalEnrollmentInput = {
  status: EmployeePayrollEnrollmentStatusEnum;
  currentLevelOrder: number | null;
  createdByCompanyUserId: number | null;
  submittedByCompanyUserId: number | null;
  submittedAt: Date | null;
  uatOwnApprovalCompanyUserId?: number | null;
};

export const OWN_ENROLLMENT_APPROVAL_REASON =
  'You cannot approve or reject your own payroll enrollment.';

export type ApprovalMembersByLevel = ReadonlyMap<
  ApprovalLevelInput,
  ReadonlySet<number>
>;

type EnrollmentApprovalContext = {
  enrollment: ApprovalEnrollmentInput;
  beneficiaryCompanyUserId: number | null;
  allowSelfApproval: boolean;
  previousApprovers?: ReadonlySet<number | null>;
};

/** Levels in approval order. */
export function orderedLevels<T extends { levelOrder: number }>(levels: T[]) {
  return [...levels].sort((a, b) => a.levelOrder - b.levelOrder);
}

/** The level after `current`, or null when `current` is the last one. */
export function nextLevel<T extends { levelOrder: number }>(
  levels: T[],
  current: number,
): T | null {
  return (
    orderedLevels(levels).find((level) => level.levelOrder > current) ?? null
  );
}

/**
 * Decisions of the current submission. Earlier rounds (before a rejection or
 * withdrawal and resubmission) are history only.
 */
export function currentRoundDecisions<T extends ApprovalDecisionInput>(
  decisions: T[],
  submittedAt: Date | null,
): T[] {
  if (!submittedAt) return [];
  const since = submittedAt.getTime();
  return decisions.filter((item) => item.decidedAt.getTime() >= since);
}

export function approvalBlockReason(
  args: Omit<EnrollmentApprovalContext, 'previousApprovers'> & {
    level: ApprovalLevelInput | null;
    decisions: ApprovalDecisionInput[];
    companyUserId: number | null;
    activeApprovers: ReadonlySet<number> | undefined;
    decision?: EnrollmentApprovalDecisionEnum;
  },
): string | null {
  const { enrollment, level, decisions, companyUserId, activeApprovers } = args;
  if (
    enrollment.status !== EmployeePayrollEnrollmentStatusEnum.PENDING_APPROVAL
  )
    return 'Only an enrollment pending approval can be approved or rejected.';
  if (!level || enrollment.currentLevelOrder === null)
    return 'The approval workflow changed after this enrollment was submitted. Withdraw it and submit it again.';
  if (!companyUserId)
    return 'Only a member of this company can approve enrollments.';
  if (!activeApprovers?.has(companyUserId))
    return `You are not an approver of level ${level.levelOrder} (${level.name}).`;
  const previousApprovers = new Set(
    currentRoundDecisions(decisions, enrollment.submittedAt)
      .filter(
        (item) =>
          item.levelOrder !== null && item.levelOrder !== level.levelOrder,
      )
      .map((item) => item.decidedByCompanyUserId),
  );
  return enrollmentApprovalRestriction(
    level,
    activeApprovers,
    companyUserId,
    {
      ...args,
      previousApprovers,
    },
    args.decision,
  );
}

export function allowsOwnEnrollmentApproval(
  level: ApprovalLevelInput,
  companyUserId: number,
  context: EnrollmentApprovalContext,
): boolean {
  return (
    context.allowSelfApproval &&
    process.env.APP_ENV === 'uat' &&
    context.beneficiaryCompanyUserId === companyUserId &&
    context.enrollment.uatOwnApprovalCompanyUserId === companyUserId &&
    level.approverType === PayrollApproverTypeEnum.USER &&
    level.companyUserId === companyUserId
  );
}

function enrollmentApprovalRestriction(
  level: ApprovalLevelInput,
  activeApprovers: ReadonlySet<number>,
  companyUserId: number,
  context: EnrollmentApprovalContext,
  decision = EnrollmentApprovalDecisionEnum.APPROVED,
): string | null {
  const {
    enrollment,
    beneficiaryCompanyUserId,
    allowSelfApproval,
    previousApprovers,
  } = context;
  if (companyUserId === beneficiaryCompanyUserId) {
    return decision === EnrollmentApprovalDecisionEnum.APPROVED &&
      allowsOwnEnrollmentApproval(level, companyUserId, context)
      ? null
      : OWN_ENROLLMENT_APPROVAL_REASON;
  }
  if (allowSelfApproval) return null;
  // Workflow levels are identified by their configured names.
  const soleHrApprover =
    activeApprovers.size === 1 &&
    /^(?:HR|Human Resources?)\b/i.test(level.name.trim());
  if (
    !soleHrApprover &&
    (companyUserId === enrollment.createdByCompanyUserId ||
      companyUserId === enrollment.submittedByCompanyUserId)
  )
    return 'The person who prepared or submitted an enrollment cannot approve it.';
  if (previousApprovers?.has(companyUserId))
    return 'You already decided another level of this enrollment; a different person must decide this one.';
  return null;
}

export function eligibleEnrollmentApprovers(
  activeMembers: ApprovalMembersByLevel,
  context: EnrollmentApprovalContext,
): ApprovalMembersByLevel {
  return new Map(
    Array.from(activeMembers, ([level, members]) => [
      level,
      new Set(
        [...members].filter(
          (id) => !enrollmentApprovalRestriction(level, members, id, context),
        ),
      ),
    ]),
  );
}

export function approvalProblems(
  membersByLevel: ApprovalMembersByLevel,
  allowSelfApproval: boolean,
): string[] {
  const emptyLevels = [...membersByLevel]
    .filter(([, members]) => !members.size)
    .map(([level]) => `Assign an active approver for ${level.name}.`);
  if (emptyLevels.length || allowSelfApproval) return emptyLevels;

  // Match each stage to a distinct person, including chains whose roles overlap.
  const candidates = [...membersByLevel.values()];
  const assignmentByMember = new Map<number, number>();
  function assign(level: number, tried: Set<number>): boolean {
    for (const memberId of candidates[level]) {
      if (tried.has(memberId)) continue;
      tried.add(memberId);
      const previous = assignmentByMember.get(memberId);
      if (previous === undefined || assign(previous, tried)) {
        assignmentByMember.set(memberId, level);
        return true;
      }
    }
    return false;
  }
  return candidates.every((_, index) => assign(index, new Set()))
    ? []
    : [
        'The enrollment approval chain needs a different person for each level.',
      ];
}

export type ApprovalStepState = 'DONE' | 'CURRENT' | 'WAITING' | 'REJECTED';

export type ApprovalStep = {
  levelOrder: number;
  name: string;
  approverLabel: string;
  state: ApprovalStepState;
  decision: {
    decision: EnrollmentApprovalDecisionEnum;
    decidedByCompanyUserId: number | null;
    note: string | null;
    decidedAt: Date;
  } | null;
};

const FINAL_STATUSES = [
  EmployeePayrollEnrollmentStatusEnum.APPROVED,
  EmployeePayrollEnrollmentStatusEnum.SCHEDULED,
  EmployeePayrollEnrollmentStatusEnum.ACTIVE,
  EmployeePayrollEnrollmentStatusEnum.ENDED,
];

/**
 * The approval chain as shown on an enrollment. While it is being prepared or
 * is pending/rejected the steps are the workflow's levels; once approved they
 * are the decisions actually recorded (the workflow may have changed since).
 */
export function buildApprovalSteps(args: {
  enrollment: ApprovalEnrollmentInput;
  levels: (ApprovalLevelInput & { approverLabel: string })[];
  decisions: ApprovalDecisionInput[];
}): ApprovalStep[] {
  const { enrollment } = args;
  const round =
    enrollment.status === EmployeePayrollEnrollmentStatusEnum.DRAFT
      ? []
      : currentRoundDecisions(args.decisions, enrollment.submittedAt);
  const decisionFor = (levelOrder: number) => {
    const found = [...round]
      .reverse()
      .find((item) => item.levelOrder === levelOrder);
    return found
      ? {
          decision: found.decision,
          decidedByCompanyUserId: found.decidedByCompanyUserId,
          note: found.note,
          decidedAt: found.decidedAt,
        }
      : null;
  };
  const labels = new Map(
    args.levels.map((level) => [level.levelOrder, level.approverLabel]),
  );

  if (FINAL_STATUSES.includes(enrollment.status)) {
    return round
      .filter(
        (item): item is ApprovalDecisionInput & { levelOrder: number } =>
          item.levelOrder !== null,
      )
      .sort((a, b) => a.levelOrder - b.levelOrder)
      .map((item) => ({
        levelOrder: item.levelOrder,
        name: item.levelName ?? `Level ${item.levelOrder}`,
        approverLabel: labels.get(item.levelOrder) ?? '',
        state: 'DONE' as const,
        decision: decisionFor(item.levelOrder),
      }));
  }

  const rejectedAt = [
    EmployeePayrollEnrollmentStatusEnum.REJECTED,
    EmployeePayrollEnrollmentStatusEnum.RETURNED,
  ].includes(enrollment.status)
    ? (round.find((item) =>
        [
          EnrollmentApprovalDecisionEnum.REJECTED,
          EnrollmentApprovalDecisionEnum.RETURNED,
        ].includes(item.decision),
      )?.levelOrder ?? null)
    : null;
  return orderedLevels(args.levels).map((level) => {
    const decision = decisionFor(level.levelOrder);
    let state: ApprovalStepState = 'WAITING';
    if (
      enrollment.status === EmployeePayrollEnrollmentStatusEnum.PENDING_APPROVAL
    ) {
      const current = enrollment.currentLevelOrder ?? 0;
      state =
        level.levelOrder < current
          ? 'DONE'
          : level.levelOrder === current
            ? 'CURRENT'
            : 'WAITING';
    } else if (rejectedAt !== null) {
      state =
        level.levelOrder < rejectedAt
          ? 'DONE'
          : level.levelOrder === rejectedAt
            ? 'REJECTED'
            : 'WAITING';
    }
    return {
      levelOrder: level.levelOrder,
      name: level.name,
      approverLabel: level.approverLabel,
      state,
      decision: state === 'WAITING' ? null : decision,
    };
  });
}
