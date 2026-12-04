import { Router } from 'express';
import { SaveGeminiKeyBodySchema } from '@shared/schemas.ts';
import { keyRateLimiter, requireAuth } from '../auth/auth.middleware.ts';
import { settingsService } from './settings.service.ts';

export function createSettingsRouter(service = settingsService): Router {
  const router = Router();

  router.use(requireAuth);

  router.get('/gemini-key', async (req, res, next) => {
    try {
      const status = await service.getKeyStatus(req.auth!.userId);
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  router.put('/gemini-key', keyRateLimiter, async (req, res, next) => {
    try {
      const body = SaveGeminiKeyBodySchema.parse(req.body);
      const status = await service.saveGeminiKey(req.auth!.userId, body.apiKey);
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/gemini-key', keyRateLimiter, async (req, res, next) => {
    try {
      const status = await service.deleteGeminiKey(req.auth!.userId);
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
