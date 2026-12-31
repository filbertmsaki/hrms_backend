/** Public permission keys have one module and one action. */
export const permissionKeyPattern = /^[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*$/;

// These are distinct assignable capabilities. Only the broader grant includes
// its listed operations. A read grant never includes a write operation.
const includedOperations: Readonly<Record<string, readonly string[]>> = {
  'leave_balances:read': ['leave_balances:list', 'leave_balances:read-own'],
  'leave_balances:adjust': [
    'leave_balances:adjust-manually',
    'leave_balances:manage',
    'leave_balances:generate',
    'leave_balances:carry-forward',
  ],
  'users:manage-2fa': ['users:enable-2fa', 'users:disable-2fa'],
};

export function effectivePermissions(assigned: Iterable<string>): string[] {
  const effective = new Set<string>();
  function include(key: string) {
    if (!permissionKeyPattern.test(key) || effective.has(key)) return;
    effective.add(key);
    for (const operation of includedOperations[key] ?? []) include(operation);
  }
  for (const key of assigned) include(key);
  return Array.from(effective);
}

export function hasPermission(
  assigned: string[] | undefined,
  required: string,
): boolean {
  return (
    permissionKeyPattern.test(required) &&
    !!assigned &&
    (assigned.includes(required) ||
      assigned.some(
        (key) =>
          key in includedOperations &&
          effectivePermissions([key]).includes(required),
      ))
  );
}

/** A broad grant must not reintroduce a blocked operation through implication. */
export function permissionBlockEffects(keys: Iterable<string>): Set<string> {
  const blocked = new Set(keys);
  for (const grant of Object.keys(includedOperations)) {
    if (effectivePermissions([grant]).some((key) => blocked.has(key)))
      blocked.add(grant);
  }
  return blocked;
}

/** Mirrors block precedence in SQL queries that already test assigned grants. */
export function permissionNotBlockedSql(
  memberId: string,
  permission: string,
): string {
  const implications = Object.keys(includedOperations).map(
    (key) =>
      `WHEN ${permission} = '${key}' THEN blocked_permission.name IN (${effectivePermissions(
        [key],
      )
        .map((operation) => `'${operation}'`)
        .join(', ')})`,
  );
  // Parentheses let TypeORM recognize and quote the outer alias before the newline.
  return `NOT EXISTS (
    SELECT 1 FROM company_user_permission_denies deny
    JOIN permissions blocked_permission ON blocked_permission.id = deny.permission_id
    WHERE deny.company_user_id = (${memberId})
      AND (deny.expires_at IS NULL OR deny.expires_at > CURRENT_TIMESTAMP)
      AND (CASE ${implications.join(' ')} ELSE blocked_permission.name = ${permission} END)
  )`;
}

export function hasAnyPermission(
  assigned: string[] | undefined,
  required: string[],
): boolean {
  return required.some((key) => hasPermission(assigned, key));
}
