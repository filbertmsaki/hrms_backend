export function isInternalNotificationPath(path: string): boolean {
  return (
    path.startsWith('/') &&
    !path.startsWith('//') &&
    !path.includes('\\') &&
    !Array.from(path).some((character) => character.charCodeAt(0) < 32)
  );
}

export function notificationPathFromFrontendUrl(
  url: string,
  frontendUrl?: string,
) {
  if (isInternalNotificationPath(url)) return url;
  if (
    !frontendUrl ||
    url.includes('\\') ||
    Array.from(url).some((character) => character.charCodeAt(0) < 32)
  )
    return undefined;
  try {
    const destination = new URL(url);
    const frontend = new URL(frontendUrl);
    if (
      !['http:', 'https:'].includes(destination.protocol) ||
      destination.origin !== frontend.origin ||
      destination.username ||
      destination.password
    )
      return undefined;
    const path = `${destination.pathname}${destination.search}${destination.hash}`;
    return isInternalNotificationPath(path) ? path : undefined;
  } catch {
    return undefined;
  }
}
