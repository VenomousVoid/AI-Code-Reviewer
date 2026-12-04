import type { CookieOptions, NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { getConfig } from '../../config.ts';
import { AppError } from '../../infra/errors.ts';
import { authService, type AuthenticatedContext } from './auth.service.ts';

export const SESSION_COOKIE_NAME = 'acr_session';
export const OAUTH_STATE_COOKIE_NAME = 'acr_oauth_state';

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthenticatedContext;
  }
}

export function getCookieOptions(maxAgeMs?: number): CookieOptions {
  const config = getConfig();
  const isHttps = config.appUrl?.startsWith('https://') ?? false;
  const secure =
    config.nodeEnv === 'production' || (config.nodeEnv === 'development' && isHttps);

  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export async function attachAuthIfPresent(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof token === 'string' && token.length > 0) {
      const ctx = await authService.authenticateSession(token);
      if (ctx) {
        req.auth = ctx;
      }
    }
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.auth) {
      const token = req.cookies?.[SESSION_COOKIE_NAME];
      if (typeof token === 'string' && token.length > 0) {
        const ctx = await authService.authenticateSession(token);
        if (ctx) {
          req.auth = ctx;
        }
      }
    }

    if (!req.auth) {
      res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions());
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required.');
    }

    next();
  } catch (err) {
    next(err);
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function requireCsrfOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  if (req.originalUrl.startsWith('/api/webhooks/github')) {
    next();
    return;
  }

  const config = getConfig();
  if (!config.appUrl) {
    next(new AppError(503, 'SERVER_NOT_CONFIGURED', 'Server is not configured.'));
    return;
  }

  const expectedOrigin = new URL(config.appUrl).origin;
  const originHeader = req.headers.origin;
  if (typeof originHeader !== 'string' || originHeader !== expectedOrigin) {
    next(new AppError(403, 'CSRF_ORIGIN_MISMATCH', 'Invalid request origin.'));
    return;
  }

  next();
}

function createJsonRateLimiter(max: number, windowMs = 15 * 60 * 1000) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please try again later.',
        },
      });
    },
  });
}

export const authRateLimiter = createJsonRateLimiter(60);
export const keyRateLimiter = createJsonRateLimiter(30);
export const retryRateLimiter = createJsonRateLimiter(30);
