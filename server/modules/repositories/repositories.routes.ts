import { Router } from 'express';
import { UpdateRepositoryBodySchema } from '@shared/schemas.ts';
import { z } from 'zod';
import { AppError } from '../../infra/errors.ts';
import { requireAuth } from '../auth/auth.middleware.ts';
import { repositoriesService } from './repositories.service.ts';

const RepoIdParamsSchema = z.object({
  id: z.string().min(1),
});

export function createRepositoriesRouter(service = repositoriesService): Router {
  const router = Router();

  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      const repositories = await service.listForUser(req.auth!.userId);
      res.json({ repositories });
    } catch (err) {
      next(err);
    }
  });

  router.post('/sync', async (req, res, next) => {
    try {
      const repositories = await service.syncForUser(
        req.auth!.userId,
        req.auth!.githubToken,
      );
      res.json({ repositories });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', async (req, res, next) => {
    try {
      const params = RepoIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        throw new AppError(400, 'INVALID_ID', 'Invalid repository ID.');
      }

      const body = UpdateRepositoryBodySchema.parse(req.body);
      const updated = await service.updateSettings(req.auth!.userId, params.data.id, body);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
