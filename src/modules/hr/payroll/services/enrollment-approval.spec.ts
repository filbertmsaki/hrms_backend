import {
  EmployeePayrollEnrollmentStatusEnum,
  EnrollmentApprovalDecisionEnum,
  PayrollApproverTypeEnum,
} from '../payroll.enums';
import {
  ApprovalDecisionInput,
  ApprovalEnrollmentInput,
  ApprovalLevelInput,
  actorMatchesLevel,
  approvalBlockReason,
  buildApprovalSteps,
  currentRoundDecisions,
  excludedApprovalMembers,
  nextLevel,
} from './enrollment-approval';

const Status = EmployeePayrollEnrollmentStatusEnum;
const Decision = EnrollmentApprovalDecisionEnum;

const HR_OFFICER_ROLE = 11;
const HR_MANAGER_ROLE = 12;

const levels: (ApprovalLevelInput & { approverLabel: string })[] = [
  {
    levelOrder: 2,
    name: 'HR Manager',
    approverType: PayrollApproverTypeEnum.ROLE,
    roleId: HR_MANAGER_ROLE,
    companyUserId: null,
    approverLabel: 'HR Manager',
  },
  {
    levelOrder: 1,
    name: 'HR Officer',
    approverType: PayrollApproverTypeEnum.ROLE,
    roleId: HR_OFFICER_ROLE,
    companyUserId: null,
    approverLabel: 'HR Officer',
  },
  {
    levelOrder: 3,
    name: 'Final approver',
    approverType: PayrollApproverTypeEnum.USER,
    roleId: null,
    companyUserId: 900,
    approverLabel: 'Jane Final',
  },
];

const submittedAt = new Date('2026-12-01T08:00:00.000Z');

function pending(
  currentLevelOrder: number,
  overrides: Partial<ApprovalEnrollmentInput> = {},
): ApprovalEnrollmentInput {
  return {
    status: Status.PENDING_APPROVAL,
    currentLevelOrder,
    createdByCompanyUserId: 100,
    submittedByCompanyUserId: 100,
    submittedAt,
    ...overrides,
  };
}

function decision(
  levelOrder: number | null,
  decidedByCompanyUserId: number,
  at: string,
  value = Decision.APPROVED,
): ApprovalDecisionInput {
  return {
    levelOrder,
    levelName: levelOrder ? `Level ${levelOrder}` : null,
    decision: value,
    decidedByCompanyUserId,
    note: null,
    decidedAt: new Date(at),
  };
}

const level = (order: number) =>
  levels.find((item) => item.levelOrder === order)!;

describe('enrollment approval rules', () => {
  it('matches a role level by the actor roles and a user level by membership', () => {
    expect(
      actorMatchesLevel(level(1), {
        companyUserId: 5,
        roleIds: [HR_OFFICER_ROLE],
      }),
    ).toBe(true);
    expect(
      actorMatchesLevel(level(1), {
        companyUserId: 5,
        roleIds: [HR_MANAGER_ROLE],
      }),
    ).toBe(false);
    expect(
      actorMatchesLevel(level(3), { companyUserId: 900, roleIds: [] }),
    ).toBe(true);
    expect(
      actorMatchesLevel(level(3), {
        companyUserId: 901,
        roleIds: [HR_OFFICER_ROLE],
      }),
    ).toBe(false);
    expect(
      actorMatchesLevel(level(1), {
        companyUserId: null,
        roleIds: [HR_OFFICER_ROLE],
      }),
    ).toBe(false);
  });

  it('finds the next level in order regardless of input order', () => {
    expect(nextLevel(levels, 1)?.levelOrder).toBe(2);
    expect(nextLevel(levels, 2)?.levelOrder).toBe(3);
    expect(nextLevel(levels, 3)).toBeNull();
  });

  it('lets a matching, independent approver decide', () => {
    expect(
      approvalBlockReason({
        enrollment: pending(1),
        level: level(1),
        decisions: [],
        actor: { companyUserId: 5, roleIds: [HR_OFFICER_ROLE] },
        beneficiaryCompanyUserId: null,
      }),
    ).toBeNull();
  });

  it('never lets the creator or submitter decide', () => {
    const asCreator = approvalBlockReason({
      enrollment: pending(1, { submittedByCompanyUserId: 101 }),
      level: level(1),
      decisions: [],
      actor: { companyUserId: 100, roleIds: [HR_OFFICER_ROLE] },
      beneficiaryCompanyUserId: null,
    });
    const asSubmitter = approvalBlockReason({
      enrollment: pending(1, { createdByCompanyUserId: 102 }),
      level: level(1),
      decisions: [],
      actor: { companyUserId: 100, roleIds: [HR_OFFICER_ROLE] },
      beneficiaryCompanyUserId: null,
    });
    expect(asCreator).toMatch(/prepared or submitted/);
    expect(asSubmitter).toMatch(/prepared or submitted/);
  });

  it('refuses an actor who does not match the current level', () => {
    expect(
      approvalBlockReason({
        enrollment: pending(2),
        level: level(2),
        decisions: [],
        actor: { companyUserId: 5, roleIds: [HR_OFFICER_ROLE] },
        beneficiaryCompanyUserId: null,
      }),
    ).toMatch(/not an approver of level 2/);
  });

  it('stops one person deciding two levels of the same submission', () => {
    const actor = {
      companyUserId: 5,
      roleIds: [HR_OFFICER_ROLE, HR_MANAGER_ROLE],
    };
    expect(
      approvalBlockReason({
        enrollment: pending(2),
        level: level(2),
        decisions: [decision(1, 5, '2026-12-01T09:00:00.000Z')],
        actor,
        beneficiaryCompanyUserId: null,
      }),
    ).toMatch(/already decided another level/);
    // A decision from an earlier submission round does not count.
    expect(
      approvalBlockReason({
        enrollment: pending(2),
        level: level(2),
        decisions: [decision(1, 5, '2026-11-30T09:00:00.000Z')],
        actor,
        beneficiaryCompanyUserId: null,
      }),
    ).toBeNull();
  });

  it('with self-approval, lets the preparer decide every level', () => {
    const actor = {
      companyUserId: 100,
      roleIds: [HR_OFFICER_ROLE, HR_MANAGER_ROLE],
      allowSelfApproval: true,
    };
    expect(
      approvalBlockReason({
        enrollment: pending(1),
        level: level(1),
        decisions: [],
        actor,
        beneficiaryCompanyUserId: 200,
      }),
    ).toBeNull();
    expect(
      approvalBlockReason({
        enrollment: pending(2),
        level: level(2),
        decisions: [decision(1, 100, '2026-12-01T09:00:00.000Z')],
        actor,
        beneficiaryCompanyUserId: 200,
      }),
    ).toBeNull();
    // Self-approval does not make someone an approver of a level.
    expect(
      approvalBlockReason({
        enrollment: pending(3),
        level: level(3),
        decisions: [],
        actor,
        beneficiaryCompanyUserId: 200,
      }),
    ).toMatch(/not an approver of level 3/);
  });

  it.each([false, true])(
    'always excludes the beneficiary when self-approval is %s',
    (allowSelfApproval) => {
      expect(
        approvalBlockReason({
          enrollment: pending(3),
          level: level(3),
          decisions: [],
          actor: { companyUserId: 900, roleIds: [], allowSelfApproval },
          beneficiaryCompanyUserId: 900,
        }),
      ).toMatch(/your own payroll enrollment/);
      expect(
        excludedApprovalMembers(900, allowSelfApproval, [100, 200]),
      ).toEqual(new Set(allowSelfApproval ? [900] : [900, 100, 200]));
    },
  );

  it('only decides pending enrollments with a known current level', () => {
    const actor = { companyUserId: 5, roleIds: [HR_OFFICER_ROLE] };
    expect(
      approvalBlockReason({
        enrollment: { ...pending(1), status: Status.DRAFT },
        level: level(1),
        decisions: [],
        actor,
        beneficiaryCompanyUserId: null,
      }),
    ).toMatch(/pending approval/);
    expect(
      approvalBlockReason({
        enrollment: pending(7),
        level: null,
        decisions: [],
        actor,
        beneficiaryCompanyUserId: null,
      }),
    ).toMatch(/workflow changed/);
  });

  it('keeps only decisions of the current submission', () => {
    const rows = [
      decision(1, 5, '2026-11-30T09:00:00.000Z'),
      decision(null, 5, '2026-12-01T08:00:00.000Z', Decision.AUTO_APPROVED),
      decision(1, 6, '2026-12-01T09:00:00.000Z'),
    ];
    expect(currentRoundDecisions(rows, submittedAt)).toHaveLength(2);
    expect(currentRoundDecisions(rows, null)).toEqual([]);
  });
});

describe('approval steps', () => {
  it('marks done, current and waiting levels while pending', () => {
    const steps = buildApprovalSteps({
      enrollment: pending(2),
      levels,
      decisions: [decision(1, 5, '2026-12-01T09:00:00.000Z')],
    });
    expect(steps.map((step) => [step.levelOrder, step.state])).toEqual([
      [1, 'DONE'],
      [2, 'CURRENT'],
      [3, 'WAITING'],
    ]);
    expect(steps[0].decision?.decidedByCompanyUserId).toBe(5);
    expect(steps[1].decision).toBeNull();
  });

  it('marks the rejecting level after a rejection', () => {
    const steps = buildApprovalSteps({
      enrollment: {
        ...pending(1),
        status: Status.REJECTED,
        currentLevelOrder: null,
      },
      levels,
      decisions: [
        decision(1, 5, '2026-12-01T09:00:00.000Z'),
        decision(2, 6, '2026-12-01T10:00:00.000Z', Decision.REJECTED),
      ],
    });
    expect(steps.map((step) => step.state)).toEqual([
      'DONE',
      'REJECTED',
      'WAITING',
    ]);
    expect(steps[1].decision?.decision).toBe(Decision.REJECTED);
  });

  it('shows every level waiting on a draft', () => {
    const steps = buildApprovalSteps({
      enrollment: {
        ...pending(1),
        status: Status.DRAFT,
        currentLevelOrder: null,
        submittedAt: null,
      },
      levels,
      decisions: [decision(1, 5, '2026-11-30T09:00:00.000Z')],
    });
    expect(steps.every((step) => step.state === 'WAITING')).toBe(true);
    expect(steps.every((step) => step.decision === null)).toBe(true);
  });

  it('shows the recorded decisions once approved', () => {
    const steps = buildApprovalSteps({
      enrollment: {
        ...pending(1),
        status: Status.APPROVED,
        currentLevelOrder: null,
      },
      levels: levels.slice(0, 2),
      decisions: [
        decision(2, 6, '2026-12-01T10:00:00.000Z'),
        decision(1, 5, '2026-12-01T09:00:00.000Z'),
      ],
    });
    expect(
      steps.map((step) => [step.levelOrder, step.state, step.approverLabel]),
    ).toEqual([
      [1, 'DONE', 'HR Officer'],
      [2, 'DONE', 'HR Manager'],
    ]);
  });

  it('has no steps when the enrollment was auto-approved', () => {
    const steps = buildApprovalSteps({
      enrollment: {
        ...pending(1),
        status: Status.APPROVED,
        currentLevelOrder: null,
      },
      levels: [],
      decisions: [
        decision(null, 100, '2026-12-01T08:00:00.000Z', Decision.AUTO_APPROVED),
      ],
    });
    expect(steps).toEqual([]);
  });
});
