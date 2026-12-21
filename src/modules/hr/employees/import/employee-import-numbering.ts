import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { lockUserNumberAllocation } from '../../../users/user-number';
import { advanceImportedEmployeeNumbers } from '../employee-number.service';

export type ImportedNumberChange = {
  rowNumber: number;
  employeeId: number;
  userId: number;
  email: string | null;
  previousEmployeeNumber: string | null;
  previousUserNumber: string | null;
  employeeNumber: string;
};

export async function recordImportedNumberChange(
  manager: EntityManager,
  companyId: number,
  batchId: number,
  actorMembershipId: number | null,
  change: ImportedNumberChange,
) {
  await manager.query(
    `INSERT INTO employee_import_number_changes
       (company_id,batch_id,row_number,employee_id,user_id,changed_by_company_user_id,
        previous_employee_number,previous_user_number,employee_number)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      companyId,
      batchId,
      change.rowNumber,
      change.employeeId,
      change.userId,
      actorMembershipId,
      change.previousEmployeeNumber,
      change.previousUserNumber,
      change.employeeNumber,
    ],
  );
}

const changesQuery = `jsonb_to_recordset($2::jsonb) AS changes(
  "employeeId" int, "userId" int, "email" text, "previousEmployeeNumber" text,
  "previousUserNumber" text, "employeeNumber" text
)`;

export async function reassignImportedEmployeeNumbers(
  manager: EntityManager,
  companyId: number,
  batchId: number,
  actorMembershipId: number | null,
  changes: ImportedNumberChange[],
) {
  if (!changes.length) return;
  await lockUserNumberAllocation(manager);
  await advanceImportedEmployeeNumbers(
    manager,
    companyId,
    changes.map((change) => change.employeeNumber),
  );
  const parameters = [companyId, JSON.stringify(changes)];
  const locked = await manager.query<{ id: number }[]>(
    `SELECT e.id FROM ${changesQuery} JOIN employees e ON e.id=changes."employeeId"
     JOIN company_users m ON (m.id,m.company_id)=(e.company_user_id,e.company_id)
     JOIN users u ON u.id=m.user_id AND u.id=changes."userId"
     WHERE e.company_id=$1 AND e.employee_no=changes."previousEmployeeNumber"
       AND u.user_no=changes."previousUserNumber"
       AND (changes."email" IS NULL OR lower(btrim(u.email))=changes."email")
       AND (u.user_no=changes."employeeNumber" OR NOT EXISTS (
         SELECT 1 FROM company_users other WHERE other.user_id=u.id AND other.company_id<>$1
       ))
     ORDER BY e.id FOR UPDATE OF e, u`,
    parameters,
  );
  if (locked.length !== changes.length) {
    throw new ConflictException(
      'The employee account or its company memberships changed after preview. Review a fresh import.',
    );
  }

  const [collision] = await manager.query<{ number: string }[]>(
    `WITH requested AS (SELECT * FROM ${changesQuery})
     SELECT requested."employeeNumber" AS number FROM requested WHERE EXISTS (
       SELECT 1 FROM employees e WHERE e.company_id=$1 AND upper(btrim(e.employee_no))=upper(requested."employeeNumber")
         AND NOT EXISTS (SELECT 1 FROM requested moving WHERE moving."employeeId"=e.id)
     ) OR EXISTS (
       SELECT 1 FROM users u WHERE upper(btrim(u.user_no))=upper(requested."employeeNumber")
         AND NOT EXISTS (SELECT 1 FROM requested moving WHERE moving."userId"=u.id)
     ) OR EXISTS (
       SELECT 1 FROM company_users other WHERE other.user_id=requested."userId" AND other.company_id<>$1
         AND requested."previousUserNumber"<>requested."employeeNumber"
     ) LIMIT 1`,
    parameters,
  );
  if (collision)
    throw new ConflictException(
      `Number ${collision.number} has another owner. Review a fresh import.`,
    );

  await manager.query(
    "SELECT set_config('hrms.employee_number_import_company', $1, true)",
    [String(companyId)],
  );
  await manager.query(
    `UPDATE employees e SET employee_no=changes."employeeNumber", updated_at=now(), version=version+1
     FROM ${changesQuery} WHERE (e.company_id,e.id)=($1,changes."employeeId")
       AND e.employee_no<>changes."employeeNumber"`,
    parameters,
  );
  await manager.query(
    `UPDATE users u SET user_no=changes."employeeNumber", updated_at=now() FROM ${changesQuery}
     WHERE u.id=changes."userId" AND u.user_no<>changes."employeeNumber" AND EXISTS (
       SELECT 1 FROM company_users m WHERE m.user_id=u.id AND m.company_id=$1
     )`,
    parameters,
  );
  await manager.query(
    `INSERT INTO employee_number_history (company_id,employee_id,previous_number,employee_number)
     SELECT $1,changes."employeeId",changes."previousEmployeeNumber",changes."employeeNumber"
     FROM ${changesQuery} WHERE changes."previousEmployeeNumber"<>changes."employeeNumber"
     ON CONFLICT (company_id,previous_number,employee_id) DO NOTHING`,
    parameters,
  );

  // These rows carry HRMS display numbers. Device assignments, credentials and punches retain their device identifiers.
  for (const table of ['organization_employees', 'access_group_employees']) {
    await manager.query(
      `UPDATE ${table} link SET employee_no=changes."employeeNumber" FROM ${changesQuery}
       JOIN employees e ON e.id=changes."employeeId" AND e.company_id=$1
       WHERE link.employee_id=e.id AND link.employee_no=changes."previousEmployeeNumber"
         AND link.employee_no<>changes."employeeNumber"`,
      parameters,
    );
  }
  for (const change of changes) {
    await recordImportedNumberChange(
      manager,
      companyId,
      batchId,
      actorMembershipId,
      change,
    );
  }
}
