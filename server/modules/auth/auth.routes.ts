import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../infra/errors.ts';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  authRateLimiter,
  getCookieOptions,
} from './auth.middleware.ts';
import { authService } from './auth.service.ts';

const CallbackQuerySchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
});

export function createAuthRouter(service = authService): Router {
  const router = Router();

  router.get('/github/login', authRateLimiter, (_req, res, next) => {
    try {
      const { url, state } = service.createLoginRedirect();
      res.cookie(OAUTH_STATE_COOKIE_NAME, state, getCookieOptions(10 * 60 * 1000));
      res.redirect(url);
    } catch (err) {
      next(err);
    }
  });

  router.get('/github/callback', authRateLimiter, async (req, res, next) => {
    try {
      const expectedState =
        typeof req.cookies?.[OAUTH_STATE_COOKIE_NAME] === 'string'
          ? req.cookies[OAUTH_STATE_COOKIE_NAME]
          : undefined;
      res.clearCookie(OAUTH_STATE_COOKIE_NAME, getCookieOptions());

      const parsed = CallbackQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(400, 'INVALID_CALLBACK_PARAMS', 'Missing OAuth code or state.');
      }

      const { sessionToken, expiresAt } = await service.handleCallback({
        code: parsed.data.code,
        state: parsed.data.state,
        expectedState,
      });

      const maxAge = Math.max(0, expiresAt.getTime() - Date.now());
      res.cookie(SESSION_COOKIE_NAME, sessionToken, getCookieOptions(maxAge));
      res.redirect('/dashboard');
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', authRateLimiter, async (req, res, next) => {
    try {
      const token =
        typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
          ? req.cookies[SESSION_COOKIE_NAME]
          : undefined;
      await service.logout(token);
      res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions());
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
