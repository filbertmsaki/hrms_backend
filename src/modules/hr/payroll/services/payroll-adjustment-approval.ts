import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { PayrollApprovalWorkflow } from '../entities/payroll-approval.entities';
import type { PayrollApprovalWorkflowTypeEnum } from '../payroll.enums';
import {
  approvalProblems,
  orderedLevels,
  type ApprovalLevelInput,
} from './enrollment-approval';
import { loadActiveApprovalMembers } from './payroll-setup-status.service';

export type AdjustmentApprovalLevel = ApprovalLevelInput & {
  decision?: {
    memberId: number;
    action: 'APPROVE' | 'REJECT';
    at: string;
    reason: string;
  };
};

export async function snapshotAdjustmentApproval(
  manager: EntityManager,
  companyId: number,
  workflowType: PayrollApprovalWorkflowTypeEnum,
  preparer: number,
  beneficiary: number | null,
) {
  const workflow = await manager
    .getRepository(PayrollApprovalWorkflow)
    .findOne({
      where: { companyId, workflowType, isActive: true },
      relations: { levels: true },
    });
  if (!workflow) return [];
  const levels: AdjustmentApprovalLevel[] = orderedLevels(workflow.levels).map(
    ({ levelOrder, name, approverType, roleId, companyUserId }) => ({
      levelOrder,
      name,
      approverType,
      roleId,
      companyUserId,
    }),
  );
  const active = await loadActiveApprovalMembers(manager, companyId, levels);
  const independent = new Map(
    levels.map((level) => [
      level,
      new Set(
        [...(active.get(level) ?? [])].filter(
          (member) => member !== preparer && member !== beneficiary,
        ),
      ),
    ]),
  );
  if (levels.length === 0 || approvalProblems(independent, false).length)
    throw new ConflictException(
      'Assign an independent, active approver for each adjustment stage.',
    );
  return levels;
}

export async function decideAdjustmentApproval(
  manager: EntityManager,
  company: number,
  levels: AdjustmentApprovalLevel[],
  memberId: number,
  action: 'APPROVE' | 'REJECT',
  reason: string,
) {
  if (!levels.length) return { levels, final: true };
  const pending = levels.find((level) => !level.decision);
  if (!pending)
    throw new ConflictException(
      'All adjustment approval stages have already been decided.',
    );
  const active = await loadActiveApprovalMembers(manager, company, [pending]);
  if (
    !active.get(pending)?.has(memberId) ||
    levels.some((level) => level.decision?.memberId === memberId)
  )
    throw new ForbiddenException(
      'The current stage requires its assigned approver, independent of earlier decisions.',
    );
  const updated = levels.map((level) =>
    level === pending
      ? {
          ...level,
          decision: { memberId, action, reason, at: new Date().toISOString() },
        }
      : level,
  );
  return {
    levels: updated,
    final: updated.every((level) => !!level.decision),
    stage: pending.name,
  };
}
