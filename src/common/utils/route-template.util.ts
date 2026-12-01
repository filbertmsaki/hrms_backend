export function getRouteTemplate(route: unknown): string | undefined {
  if (typeof route === 'object' && route !== null && 'path' in route) {
    return typeof route.path === 'string' ? route.path : undefined;
  }
}
