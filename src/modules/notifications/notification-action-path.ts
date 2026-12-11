export function isInternalNotificationPath(path: string): boolean {
  return (
    path.startsWith('/') &&
    !path.startsWith('//') &&
    !path.includes('\\') &&
    !Array.from(path).some((character) => character.charCodeAt(0) < 32)
  );
}
