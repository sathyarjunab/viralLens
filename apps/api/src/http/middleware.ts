import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { rateLimit, type Options as RateLimitOptions } from 'express-rate-limit';
import multer from 'multer';
import { z } from 'zod';
import type { ApiErrorBody } from '@docchat/shared';
import { env } from '../lib/env.js';
import { AppError, ForbiddenError, UnauthorizedError, ValidationError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { AuthService } from '../modules/auth/auth.service.js';

export const SESSION_COOKIE = 'dc_session';

export function sessionCookieOptions(expires: Date) {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: 'lax' as const,
    path: '/',
    expires,
  };
}

export const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.header('x-request-id');
  req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('x-request-id', req.id);
  next();
};

/**
 * CSRF defence (on top of SameSite=Lax cookies): state-changing requests must come from our own
 * web origin when the browser sends an Origin header.
 */
export const originCheck: RequestHandler = (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.header('origin');
  if (origin && origin !== env.WEB_ORIGIN) {
    return next(new ForbiddenError('Cross-site request blocked'));
  }
  next();
};

/** Loads the session (if any) onto req.user. */
export function sessionLoader(auth: AuthService): RequestHandler {
  return async (req, res, next) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return next();
    const session = await auth.resolveSession(token);
    if (!session) {
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      return next();
    }
    req.user = session.user;
    req.sessionId = session.sessionId;
    if (session.refreshedExpiry) {
      res.cookie(SESSION_COOKIE, token, sessionCookieOptions(session.refreshedExpiry));
    }
    next();
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.user) return next(new UnauthorizedError());
  next();
};

/** Narrow helper for handlers behind requireAuth. */
export function currentUser(req: Request) {
  if (!req.user) throw new UnauthorizedError();
  return req.user;
}

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new ValidationError(z.flattenError(result.error).fieldErrors);
  return result.data;
}

export function parseUuidParam(value: unknown, what = 'Resource'): string {
  const result = z.uuid().safeParse(value);
  if (!result.success) {
    throw new AppError(404, 'not_found', `${what} not found`);
  }
  return result.data;
}

export function limiter(options: Partial<RateLimitOptions>): RequestHandler {
  return rateLimit({
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => env.NODE_ENV === 'test',
    handler: (_req, res) => {
      const body: ApiErrorBody = {
        error: {
          code: 'rate_limited',
          message: 'Too many requests. Please wait a moment and try again.',
        },
      };
      res.status(429).json(body);
    },
    ...options,
  });
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  const body: ApiErrorBody = { error: { code: 'not_found', message: 'Route not found' } };
  res.status(404).json(body);
};

export const errorHandler: ErrorRequestHandler = (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
) => {
  let appError: AppError;
  if (err instanceof AppError) {
    appError = err;
  } else if (err instanceof multer.MulterError) {
    appError =
      err.code === 'LIMIT_FILE_SIZE'
        ? new AppError(413, 'payload_too_large', 'File is too large')
        : new AppError(
            400,
            'bad_upload',
            'Upload failed: ' + err.code.toLowerCase().replace(/_/g, ' '),
          );
  } else if (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: string }).type === 'entity.parse.failed'
  ) {
    appError = new AppError(400, 'bad_json', 'Request body is not valid JSON');
  } else {
    // Unknown error: log it (no request bodies — they may contain document-derived text).
    logger.error({ err, reqId: req.id, path: req.path }, 'unhandled error');
    appError = new AppError(
      500,
      'internal_error',
      'Something went wrong on our side. Please try again.',
    );
  }

  if (res.headersSent) {
    res.end();
    return;
  }
  const body: ApiErrorBody = {
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details !== undefined ? { details: appError.details } : {}),
    },
  };
  res.status(appError.status).json(body);
};
