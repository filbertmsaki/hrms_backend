import { AppDataSource } from '../database/data-source';
import {
  employeeNumberCandidates,
  employeeNumberIssues,
} from '../database/migration-helpers/employee-number-preflight';

async function audit() {
  await AppDataSource.initialize();
  const runner = AppDataSource.createQueryRunner();
  try {
    await runner.startTransaction('REPEATABLE READ');
    await runner.query('SET TRANSACTION READ ONLY');
    const issues = (await runner.query(`
      SELECT * FROM (${employeeNumberIssues}) issues ORDER BY company_id,employee_id,issue
    `)) as unknown[];
    const companies = (await runner.query(`
      SELECT company_id, count(*)::int AS candidate_employees, max(ordinal)::text AS highest_ordinal,
        count(*) FILTER (WHERE previous_number ~ '^[A-Za-z0-9]+[-/]'
          AND upper(substring(previous_number FROM '^[A-Za-z0-9]+'))<>prefix)::int AS prefix_differences
      FROM (${employeeNumberCandidates}) candidates GROUP BY company_id ORDER BY company_id
    `)) as unknown[];
    console.log(JSON.stringify({ companies, issues }, null, 2));
    if (issues.length) process.exitCode = 2;
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
    await AppDataSource.destroy();
  }
}

void audit().catch((failure: unknown) => {
  console.error(failure);
  process.exitCode = 1;
});
