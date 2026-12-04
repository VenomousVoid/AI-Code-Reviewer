import { Router } from 'express';
import { attachAuthIfPresent } from '../auth/auth.middleware.ts';
import { repositoriesService } from '../repositories/repositories.service.ts';

export function createGithubRouter(repoService = repositoriesService): Router {
  const router = Router();

  router.get('/setup', attachAuthIfPresent, async (req, res, next) => {
    try {
      if (!req.auth) {
        res.redirect('/login');
        return;
      }

      await repoService.syncForUser(req.auth.userId, req.auth.githubToken);
      res.redirect('/repositories');
    } catch (err) {
      next(err);
    }
  });

  return router;
}
