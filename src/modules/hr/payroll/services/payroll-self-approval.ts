import { EntityManager } from 'typeorm';
import { PayrollSettings } from '../entities/payroll-settings.entity';

/**
 * Whether the company lets the person who prepared or submitted a payroll
 * record approve it themselves: every payroll setup approval (statutory
 * versions such as PAYE and pension, earning rules on components, grade
 * revisions and mappings, salary structures), enrollments and starting
 * salaries; and decide more than one level of an enrollment.
 * Off unless General Settings turns it on. Own-pay decisions require
 * authorization specific to that workflow.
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
