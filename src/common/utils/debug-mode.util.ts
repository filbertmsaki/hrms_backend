/**
 * Parse boolean diagnostic flags without treating namespace filters as enabled.
 */
export function resolveDebugMode(value: string | undefined): boolean {
  if (!value || value.trim() === '') {
    return false;
  }

  const normalized = value.trim().toLowerCase();

  if (['true', '1', 'yes', 'on'].includes(normalized)) {
    return true;
  }

  if (['false', '0', 'no', 'off'].includes(normalized)) {
    return false;
  }

  // Some host tools set DEBUG to non-boolean values such as "release" or
  // namespace filters. Treat those as disabled so startup stays safe.
  return false;
}

export function isDebugModeEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return resolveDebugMode(env.DEBUG);
}
