import {
  CallHandler,
  ExecutionContext,
  Injectable,
  InternalServerErrorException,
  NestInterceptor,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { map, Observable } from 'rxjs';

const ACCESS = '__Host-hrms-access';
const REFRESH = '__Host-hrms-refresh';
const cookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
} as const;

function cookie(header: string | undefined, name: string): string | undefined {
  const values = (header ?? '')
    .split(';')
    .map((value) => value.trim())
    .filter((value) => value.startsWith(name + '='));
  return values.length === 1 ? values[0].slice(name.length + 1) : undefined;
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('base64url');
}

// Public display metadata and a digest bind an in-flight request to the exact
// credential that the browser had when it selected the account. The reference
// alone has no authority. Passport still verifies the actual signed access JWT.
function accessReference(token: string) {
  const claims = jwtClaims(token);
  const display = Object.fromEntries(
    [
      'sub',
      'exp',
      'scope',
      'companyId',
      'employeeId',
      'userType',
      'dashboardType',
      'membershipId',
    ].map((key) => [key, claims[key]]),
  );
  return (
    'web.' +
    Buffer.from(JSON.stringify(display)).toString('base64url') +
    '.' +
    digest(token)
  );
}

function jwtClaims(token: string): Record<string, unknown> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid session credential');
  const claims: unknown = JSON.parse(
    Buffer.from(parts[1], 'base64url').toString('utf8'),
  );
  if (
    !claims ||
    typeof claims !== 'object' ||
    !('exp' in claims) ||
    typeof claims.exp !== 'number' ||
    !Number.isSafeInteger(claims.exp)
  )
    throw new Error('Invalid session expiry');
  return claims as Record<string, unknown>;
}

export function browserAccessToken(
  reference: string,
  cookies: string | undefined,
) {
  const token = cookie(cookies, ACCESS);
  if (token && token.length <= 3800) {
    try {
      if (reference === accessReference(token)) return token;
    } catch {
      /* invalid cookie */
    }
  }
  return null;
}

export function browserOriginAllowed(
  value: string | undefined,
  configured: string,
) {
  try {
    const url = new URL(configured);
    return (
      value === url.origin &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

export function browserSessionTransport(frontendUrl: string): RequestHandler {
  return (req, res, next) => {
    const bearer = req.headers.authorization?.replace(/^Bearer /i, '') ?? '';
    const body: unknown = req.body;
    const refresh =
      body && typeof body === 'object' && 'refresh_token' in body
        ? body.refresh_token
        : undefined;
    const requested =
      req.get('x-hrms-web-session') === '1' ||
      bearer.startsWith('web.') ||
      (typeof refresh === 'string' && refresh.startsWith('web-refresh.'));
    if (!requested) return next();
    const origin = req.get('origin');
    const safeRead =
      ['GET', 'HEAD'].includes(req.method) &&
      !origin &&
      req.get('sec-fetch-site') === 'same-origin';
    if (!safeRead && !browserOriginAllowed(origin, frontendUrl)) {
      res
        .status(403)
        .json({ message: 'A trusted browser origin is required.' });
      return;
    }
    res.locals.webSession = true;
    res.setHeader('Cache-Control', 'private, no-store');
    const logout = req.method === 'POST' && /^\/auth\/logout(?:-all)?\/?$/i.test(req.path);
    let boundRefresh = false;
    if (
      typeof refresh === 'string' &&
      refresh.startsWith('web-refresh.') &&
      req.method === 'POST' &&
      /^\/auth\/(?:refresh|logout)\/?$/i.test(req.path)
    ) {
      const token = cookie(req.headers.cookie, REFRESH);
      if (!token || refresh !== 'web-refresh.' + digest(token)) {
        res.status(401).json({ message: 'Session has changed or expired.' });
        return;
      }
      boundRefresh = true;
      (body as { refresh_token: string }).refresh_token = token;
    }
    if (bearer.startsWith('web.')) {
      const token = browserAccessToken(bearer, req.headers.cookie);
      // A browser may have expired its access cookie before the user signs out.
      // Only a reference bound to this cookie jar can clear this browser's session.
      if (logout && (token || boundRefresh)) {
        res.clearCookie(ACCESS, cookieOptions);
        res.clearCookie(REFRESH, cookieOptions);
      }
      if (!token) {
        res.status(401).json({ message: 'Session has changed or expired.' });
        return;
      }
      req.headers.authorization = 'Bearer ' + token;
    }
    next();
  };
}

@Injectable()
export class BrowserSessionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const res = context.switchToHttp().getResponse<Response>();
    if (res.locals.webSession !== true) return next.handle();
    return next.handle().pipe(
      map((payload: unknown) => {
        if (!payload || typeof payload !== 'object') return payload;
        const result = payload as Record<string, unknown>;
        const accessKey =
          'access_token' in result ? 'access_token' : 'accessToken';
        const refreshKey =
          'refresh_token' in result ? 'refresh_token' : 'refreshToken';
        if (!(accessKey in result) && !(refreshKey in result)) return payload;
        const access = result[accessKey],
          refresh = result[refreshKey];
        // Fail closed if an issuer changes its response contract.
        if (
          ('access_token' in result && 'accessToken' in result) ||
          ('refresh_token' in result && 'refreshToken' in result) ||
          typeof access !== 'string' ||
          typeof refresh !== 'string' ||
          access.length > 3800 ||
          refresh.length > 3800
        )
          throw new InternalServerErrorException();
        const accessExpiry = Number(jwtClaims(access).exp) * 1000;
        const refreshExpiry = Number(jwtClaims(refresh).exp) * 1000;
        const reference = accessReference(access);
        res.cookie(ACCESS, access, {
          ...cookieOptions,
          expires: new Date(accessExpiry),
        });
        res.cookie(REFRESH, refresh, {
          ...cookieOptions,
          expires: new Date(refreshExpiry),
        });
        return {
          ...result,
          [accessKey]: reference,
          [refreshKey]: 'web-refresh.' + digest(refresh),
        };
      }),
    );
  }
}
