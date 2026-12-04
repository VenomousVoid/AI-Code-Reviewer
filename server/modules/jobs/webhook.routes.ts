import express, { Router } from 'express';
import { AppError } from '../../infra/errors.ts';
import { createWebhookService } from './webhook.service.ts';

export function createWebhookRouter(service = createWebhookService()): Router {
  const router = Router();

  router.post(
    '/github',
    express.raw({ type: 'application/json', limit: '5mb' }),
    async (req, res, next) => {
      try {
        if (!Buffer.isBuffer(req.body)) {
          throw new AppError(400, 'INVALID_PAYLOAD', 'Expected raw JSON payload.');
        }

        const signature256 = req.header('x-hub-signature-256');
        const deliveryId = req.header('x-github-delivery');
        const event = req.header('x-github-event');

        const result = await service.handleWebhook({
          rawBody: req.body,
          signature256,
          deliveryId,
          event,
        });

        res.status(202).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
