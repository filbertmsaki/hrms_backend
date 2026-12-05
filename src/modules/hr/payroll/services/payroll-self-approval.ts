import { EntityManager } from 'typeorm';
import { PayrollSettings } from '../entities/payroll-settings.entity';

/**
 * Whether the company lets the person who prepared or submitted a payroll
 * record (statutory version, salary structure, enrollment, starting salary)
 * approve it themselves, and decide more than one level of an enrollment.
 * Off unless General Settings turns it on. It never lets anyone approve their
 * own pay (e.g. their own overtime).
 */
export async function payrollSelfApprovalAllowed(
  manager: EntityManager,
  companyId: number,
): Promise<boolean> {
  const settings = await manager.getRepository(PayrollSettings).findOne({
    where: { companyId },
    select: { id: true, allowSelfApproval: true },
  });
  return settings?.allowSelfApproval === true;
}
