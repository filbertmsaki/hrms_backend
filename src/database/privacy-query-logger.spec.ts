import { AdvancedConsoleLogger } from 'typeorm';
import { PrivacyQueryLogger } from './privacy-query-logger';

describe('PrivacyQueryLogger', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps the operation and timing without exposing statements, parameters or driver details', () => {
    const query = jest
      .spyOn(AdvancedConsoleLogger.prototype, 'logQuery')
      .mockImplementation(() => undefined);
    const slow = jest
      .spyOn(AdvancedConsoleLogger.prototype, 'logQuerySlow')
      .mockImplementation(() => undefined);
    const error = jest
      .spyOn(AdvancedConsoleLogger.prototype, 'logQueryError')
      .mockImplementation(() => undefined);
    const logger = new PrivacyQueryLogger(true);
    const sql =
      "SELECT * FROM payroll_runs WHERE employee_name = 'private employee' AND period = $1";
    logger.logQuery(sql, ['private period']);
    logger.logQuerySlow(2100, sql, ['private period']);
    logger.logQueryError(new Error('private driver detail'), sql, [
      'private period',
    ]);
    expect(query).toHaveBeenCalledWith('SELECT', undefined, undefined);
    expect(slow).toHaveBeenCalledWith(2100, 'SELECT', undefined, undefined);
    expect(error).toHaveBeenCalledWith(
      'Database operation failed (details redacted)',
      'SELECT',
      undefined,
      undefined,
    );
  });
});
