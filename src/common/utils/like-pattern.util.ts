/**
 * A `%term%` pattern for a case-insensitive partial match (`ILIKE`), with the
 * user's own `%`, `_` and `\` matched literally instead of as wildcards.
 * Postgres treats `\` as the default LIKE escape character.
 */
export function containsPattern(term: string): string {
  return `%${term.trim().replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}
