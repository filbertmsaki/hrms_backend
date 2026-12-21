import { QueryFailedError } from 'typeorm';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { CorrelatedRequest } from '../middleware/correlation-id.middleware';
import { getRouteTemplate } from '../utils/route-template.util';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const correlationId = (request as CorrelatedRequest).correlationId ?? null;

    const protectedEnvironment = [
      process.env.NODE_ENV,
      process.env.APP_ENV,
    ].some((value) =>
      ['production', 'uat', 'staging'].includes(
        value?.trim().toLowerCase() ?? '',
      ),
    );
    const { status, message, errors, code, body } =
      this.extractError(exception);
    const path = getRouteTemplate(request.route);

    if (status >= 500) {
      this.logger.error(
        JSON.stringify({
          event: 'http.request.failed',
          request_id: correlationId,
          method: request.method,
          path,
          status_code: status,
        }),
      );
      if (protectedEnvironment) {
        response.status(status).json({
          statusCode: status,
          message:
            status === 503
              ? 'Service temporarily unavailable'
              : 'Internal server error',
          requestId: correlationId,
        });
        return;
      }
    }

    if (body && typeof body.success === 'boolean') {
      response.status(status).json(body);
      return;
    }

    response.status(status).json({
      statusCode: status,
      message,
      ...(errors ? { errors } : {}),
      ...(code ? { code } : {}),
      ...(body ?? {}),
      path,
      requestId: correlationId,
      timestamp: new Date().toISOString(),
    });
  }

  private extractError(exception: unknown): {
    status: number;
    message: string;
    errors?: Record<string, string[]>;
    code?: string;
    body?: Record<string, unknown>;
  } {
    if (exception instanceof QueryFailedError) {
      const driver = exception.driverError as {
        code?: string;
        constraint?: string;
      };
      if (
        driver.code === '23P01' &&
        driver.constraint === 'workforce_override_dates_exclusive'
      ) {
        return {
          status: HttpStatus.CONFLICT,
          message:
            'A published override already covers this employee and date range.',
          code: 'WORKFORCE_OVERRIDE_CONFLICT',
        };
      }
      if (
        driver.code === '23P01' &&
        [
          'workforce_assignment_dates_exclusive',
          'workforce_assignment_schedule_dates_exclusive',
          'workforce_assignment_policy_dates_exclusive',
        ].includes(driver.constraint ?? '')
      ) {
        return {
          status: HttpStatus.CONFLICT,
          message:
            'An assignment of this kind already covers part of the dates for this scope.',
          code: 'WORKFORCE_ASSIGNMENT_CONFLICT',
        };
      }
      if (
        driver.code === '23514' &&
        driver.constraint === 'ck_department_staffing_limit'
      )
        return {
          status: HttpStatus.CONFLICT,
          message:
            'The position is full in this department. Review its staffing limit and pending invitations.',
          code: 'DEPARTMENT_STAFFING_LIMIT',
        };
    }
    if (!(exception instanceof HttpException)) {
      return {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Internal server error',
      };
    }

    const status = exception.getStatus();
    const raw = exception.getResponse();

    // class-validator sends { message: string[], error: string }
    if (
      typeof raw === 'object' &&
      raw !== null &&
      'message' in raw &&
      Array.isArray(raw.message)
    ) {
      const messages = (raw as { message: string[] }).message;
      return {
        status,
        message: (raw as { error?: string }).error ?? 'Validation failed',
        errors: { validation: messages },
      };
    }

    const body =
      typeof raw === 'object' && raw !== null
        ? Object.fromEntries(
            Object.entries(raw).filter(
              ([key]) =>
                ![
                  'statusCode',
                  'error',
                  'stack',
                  'query',
                  'parameters',
                  'driverError',
                  'cause',
                ].includes(key),
            ),
          )
        : undefined;

    // Lets a thrown exception opt into a stable, machine-readable `code`
    // (e.g. new UnauthorizedException({ message, code: 'SESSION_REPLACED' }))
    // that a client can key off without parsing the human-readable message.
    const code =
      typeof raw === 'object' &&
      raw !== null &&
      'code' in raw &&
      typeof raw.code === 'string'
        ? (raw as { code: string }).code
        : undefined;

    const message =
      typeof raw === 'string'
        ? raw
        : typeof raw === 'object' && raw !== null && 'message' in raw
          ? String(raw.message)
          : exception.message;

    return { status, message, code, body };
  }
}
