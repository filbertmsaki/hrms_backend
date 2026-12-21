import { AdvancedConsoleLogger, QueryRunner } from 'typeorm';

const operations = new Set([
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'WITH',
  'CREATE',
  'ALTER',
  'DROP',
  'START',
  'COMMIT',
  'ROLLBACK',
  'SET',
]);

/** SQL, bound values and driver error details can all contain employee data. */
export class PrivacyQueryLogger extends AdvancedConsoleLogger {
  private operation(query: string) {
    const verb = /^\s*([a-z]+)\b/i.exec(query)?.[1]?.toUpperCase();
    return verb && operations.has(verb) ? verb : 'Database operation';
  }
  logQuery(query: string, _parameters?: unknown[], runner?: QueryRunner) {
    super.logQuery(this.operation(query), undefined, runner);
  }
  logQueryError(
    _error: string | Error,
    query: string,
    _parameters?: unknown[],
    runner?: QueryRunner,
  ) {
    super.logQueryError(
      'Database operation failed (details redacted)',
      this.operation(query),
      undefined,
      runner,
    );
  }
  logQuerySlow(
    time: number,
    query: string,
    _parameters?: unknown[],
    runner?: QueryRunner,
  ) {
    super.logQuerySlow(time, this.operation(query), undefined, runner);
  }
}
