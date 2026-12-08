import { Router } from 'express';
import { ReviewFilterTabSchema } from '@shared/schemas.ts';
import { z } from 'zod';
import { AppError } from '../../infra/errors.ts';
import { requireAuth, retryRateLimiter } from '../auth/auth.middleware.ts';
import { reviewsService } from './reviews.service.ts';

const ReviewsQuerySchema = z.object({
  status: ReviewFilterTabSchema.optional().default('all'),
  page: z.coerce.number().int().min(1).default(1),
});

const ReviewIdParamsSchema = z.object({
  id: z.string().min(1),
});

export function createDashboardRouter(service = reviewsService): Router {
  const router = Router();

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const parsed = ReviewsQuerySchema.parse(req.query);
      const dashboard = await service.getDashboard(
        req.auth!.userId,
        parsed.status,
        parsed.page,
      );
      res.json(dashboard);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createReviewsRouter(service = reviewsService): Router {
  const router = Router();

  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      const parsed = ReviewsQuerySchema.parse(req.query);
      const result = await service.listReviews(
        req.auth!.userId,
        parsed.status,
        parsed.page,
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const params = ReviewIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        throw new AppError(400, 'INVALID_ID', 'Invalid review ID.');
      }
      const detail = await service.getReviewDetail(req.auth!.userId, params.data.id);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/retry', retryRateLimiter, async (req, res, next) => {
    try {
      const params = ReviewIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        throw new AppError(400, 'INVALID_ID', 'Invalid review ID.');
      }
      const updated = await service.retryReview(req.auth!.userId, params.data.id);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/publish', retryRateLimiter, async (req, res, next) => {
    try {
      const params = ReviewIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        throw new AppError(400, 'INVALID_ID', 'Invalid review ID.');
      }
      const updated = await service.publishReview(req.auth!.userId, params.data.id);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/cancel', async (req, res, next) => {
    try {
      const params = ReviewIdParamsSchema.safeParse(req.params);
      if (!params.success) {
        throw new AppError(400, 'INVALID_ID', 'Invalid review ID.');
      }
      const updated = await service.cancelReview(req.auth!.userId, params.data.id);
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
