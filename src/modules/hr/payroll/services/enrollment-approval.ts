import {
  EmployeePayrollEnrollmentStatusEnum,
  EnrollmentApprovalDecisionEnum,
  PayrollApproverTypeEnum,
} from '../payroll.enums';

/**
 * Pure rules of the EMPLOYEE_ENROLLMENT approval chain (Payroll → Enrollment).
 * The service loads the workflow levels, the decisions and the actor's roles
 * and asks these functions who may decide and what the chain looks like.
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

export type ApprovalActor = {
  /** The actor's company membership (company_users.id). */
  companyUserId: number | null;
  /** Roles of active, in-window role assignments of that membership. */
  roleIds: number[];
};

export type ApprovalEnrollmentInput = {
  status: EmployeePayrollEnrollmentStatusEnum;
  currentLevelOrder: number | null;
  createdByCompanyUserId: number | null;
  submittedByCompanyUserId: number | null;
  submittedAt: Date | null;
};

/** Levels in approval order. */
export function orderedLevels<T extends { levelOrder: number }>(levels: T[]) {
  return [...levels].sort((a, b) => a.levelOrder - b.levelOrder);
}

/** True when the actor is the level's named user or holds its role. */
export function actorMatchesLevel(
  level: ApprovalLevelInput,
  actor: ApprovalActor,
): boolean {
  if (!actor.companyUserId) return false;
  if (level.approverType === PayrollApproverTypeEnum.USER)
    return level.companyUserId === actor.companyUserId;
  return level.roleId !== null && actor.roleIds.includes(level.roleId);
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

/**
 * Why the actor may not decide the current level, or null when they may.
 * Rules: the enrollment is pending; the actor matches the current level; the
 * preparer (creator or submitter) never decides; and nobody decides two levels
 * of the same submission.
 */
export function approvalBlockReason(args: {
  enrollment: ApprovalEnrollmentInput;
  level: ApprovalLevelInput | null;
  decisions: ApprovalDecisionInput[];
  actor: ApprovalActor;
}): string | null {
  const { enrollment, level, decisions, actor } = args;
  if (
    enrollment.status !== EmployeePayrollEnrollmentStatusEnum.PENDING_APPROVAL
  )
    return 'Only an enrollment pending approval can be approved or rejected.';
  if (!level || enrollment.currentLevelOrder === null)
    return 'The approval workflow changed after this enrollment was submitted. Withdraw it and submit it again.';
  if (!actor.companyUserId)
    return 'Only a member of this company can approve enrollments.';
  if (!actorMatchesLevel(level, actor))
    return `You are not an approver of level ${level.levelOrder} (${level.name}).`;
  if (
    actor.companyUserId === enrollment.createdByCompanyUserId ||
    actor.companyUserId === enrollment.submittedByCompanyUserId
  )
    return 'The person who prepared or submitted an enrollment cannot approve it.';
  const alreadyDecided = currentRoundDecisions(
    decisions,
    enrollment.submittedAt,
  ).some(
    (item) =>
      item.decidedByCompanyUserId === actor.companyUserId &&
      item.levelOrder !== null &&
      item.levelOrder !== enrollment.currentLevelOrder,
  );
  if (alreadyDecided)
    return 'You already decided another level of this enrollment; a different person must decide this one.';
  return null;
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
