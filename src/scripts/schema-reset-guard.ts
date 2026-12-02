/**
 * Dropping the schema destroys all data. In production it requires
 * DB_RESET_CONFIRM to equal the target DB_NAME.
 */
export function assertSchemaResetAllowed(
  env: NodeJS.ProcessEnv = process.env,
): void {
  const appEnv = env.APP_ENV?.trim().toLowerCase();
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const database = env.DB_NAME?.trim().toLowerCase() ?? '';
  const production = appEnv === 'production' || nodeEnv === 'production';
  if (!production) return;
  if (database && env.DB_RESET_CONFIRM?.trim().toLowerCase() === database) {
    return;
  }
  throw new Error(
    'Refusing to drop the database schema in production. Set DB_RESET_CONFIRM ' +
      'to the target DB_NAME to confirm that all data will be deleted.',
  );
}
