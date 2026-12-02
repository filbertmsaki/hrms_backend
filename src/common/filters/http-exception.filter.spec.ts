import { ArgumentsHost, HttpException, Logger } from '@nestjs/common';
import { HttpExceptionFilter } from './http-exception.filter';

describe('HTTP error privacy', () => {
  const previous = { app: process.env.APP_ENV, debug: process.env.DEBUG };
  afterEach(() => {
    if (previous.app === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous.app;
    if (previous.debug === undefined) delete process.env.DEBUG;
    else process.env.DEBUG = previous.debug;
    jest.restoreAllMocks();
  });

  it.each(['production', 'uat'])(
    'redacts server errors and request values in %s',
    (environment) => {
      process.env.APP_ENV = environment;
      process.env.DEBUG = 'true';
      const log = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      const json = jest.fn();
      const response = { status: jest.fn().mockReturnValue({ json }) };
      const request = {
        method: 'GET',
        url: '/verify/private-marker?token=private-marker',
        route: { path: '/verify/:token' },
      };
      const host = {
        switchToHttp: () => ({
          getResponse: () => response,
          getRequest: () => request,
        }),
      } as ArgumentsHost;
      new HttpExceptionFilter().catch(
        new HttpException(
          {
            success: false,
            message: 'private-marker',
            stack: 'private-marker',
          },
          503,
        ),
        host,
      );
      expect(response.status).toHaveBeenCalledWith(503);
      expect(json.mock.calls[0][0].message).toBe(
        'Service temporarily unavailable',
      );
      expect(JSON.stringify([log.mock.calls, json.mock.calls])).not.toContain(
        'private-marker',
      );
    },
  );
});
