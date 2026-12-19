import type { EntityManager } from 'typeorm';

export async function allocateUserNumber(
  manager: EntityManager,
): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `USER-${year}-`;
  // User numbers are global, including when accounts are created by employee imports.
  await manager.query('SELECT pg_advisory_xact_lock(21676, $1)', [year]);
  const [next] = await manager.query<{ ordinal: string }[]>(
    `SELECT (COALESCE(max(substring(user_no FROM length($1::text)+1)::bigint),0)+1)::text AS ordinal
     FROM users WHERE user_no LIKE $1||'%' AND substring(user_no FROM length($1::text)+1) ~ '^[0-9]+$'`,
    [prefix],
  );
  return `${prefix}${next.ordinal.padStart(5, '0')}`;
}
