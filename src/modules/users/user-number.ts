import type { EntityManager } from 'typeorm';

export async function lockUserNumberAllocation(manager: EntityManager) {
  await manager.query('SELECT pg_advisory_xact_lock(21676, $1)', [
    new Date().getFullYear(),
  ]);
}

export async function allocateUserNumber(
  manager: EntityManager,
): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `USER-${year}-`;
  // User numbers are global, including when accounts are created by employee imports.
  await lockUserNumberAllocation(manager);
  const [next] = await manager.query<{ ordinal: string }[]>(
    `SELECT (COALESCE(max(ordinal),0)+1)::text AS ordinal FROM (
       SELECT substring(user_no FROM ('^'||$1||'([0-9]+)$'))::numeric AS ordinal FROM users WHERE user_no LIKE $1||'%'
     ) numbers WHERE ordinal < 9223372036854775807::numeric`,
    [prefix],
  );
  return `${prefix}${next.ordinal.padStart(5, '0')}`;
}
