import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { getConfig } from './config.ts';
import { errorHandler } from './infra/errors.ts';
import { logger } from './infra/logger.ts';
import { requireAuth, requireCsrfOrigin } from './modules/auth/auth.middleware.ts';
import { createAuthRouter } from './modules/auth/auth.routes.ts';
import { authService } from './modules/auth/auth.service.ts';
import { createGithubRouter } from './modules/github/github.routes.ts';
import { createWebhookRouter } from './modules/jobs/webhook.routes.ts';
import { createWebhookService } from './modules/jobs/webhook.service.ts';
import { worker } from './modules/jobs/worker.service.ts';
import { createRepositoriesRouter } from './modules/repositories/repositories.routes.ts';
import { repositoriesService } from './modules/repositories/repositories.service.ts';
import { createDashboardRouter, createReviewsRouter } from './modules/reviews/reviews.routes.ts';
import { createReviewsService } from './modules/reviews/reviews.service.ts';
import { createSettingsRouter } from './modules/settings/settings.routes.ts';
import { settingsService } from './modules/settings/settings.service.ts';

export interface CreateAppOptions {
  authServiceOverride?: typeof authService;
  repositoriesServiceOverride?: typeof repositoriesService;
  settingsServiceOverride?: typeof settingsService;
  reviewsServiceOverride?: ReturnType<typeof createReviewsService>;
  webhookServiceOverride?: ReturnType<typeof createWebhookService>;
  onWakeWorker?: (jobId?: string) => void;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const config = getConfig();
  const app = express();

  app.set('trust proxy', 1);

  if (config.nodeEnv === 'production') {
    app.use(helmet());
  }

  if (config.nodeEnv !== 'test') {
    app.use(
      pinoHttp({
        logger,
        autoLogging: {
          ignore: (req) => req.url === '/api/health',
        },
      }),
    );
  }

  app.use(cookieParser());

  // Health endpoint must never touch the database
  app.get('/api/health', (_req, res) => {
    const current = getConfig();
    res.json({
      ok: true,
      configured: current.configured,
      githubAppSlug: current.githubAppSlug,
    });
  });

  const wakeWorker = options.onWakeWorker ?? ((jobId?: string) => {
    if (!getConfig().runWorkerInProcess) return;
    if (jobId) {
      worker.cancel(jobId);
    } else {
      worker.wake();
    }
  });

  // Webhook route must be registered before express.json() and CSRF origin checks
  const resolvedWebhookService =
    options.webhookServiceOverride ?? createWebhookService(wakeWorker);
  app.use('/api/webhooks', createWebhookRouter(resolvedWebhookService));

  app.use('/api', express.json({ limit: '1mb' }));
  app.use('/api', requireCsrfOrigin);

  const resolvedAuthService = options.authServiceOverride ?? authService;
  const resolvedReposService = options.repositoriesServiceOverride ?? repositoriesService;
  const resolvedSettingsService = options.settingsServiceOverride ?? settingsService;
  const resolvedReviewsService =
    options.reviewsServiceOverride ?? createReviewsService(undefined, wakeWorker);

  app.use('/api/auth', createAuthRouter(resolvedAuthService));
  app.get('/api/me', requireAuth, (req, res) => {
    res.json(resolvedAuthService.toUserDto(req.auth!));
  });
  app.use('/api/github', createGithubRouter(resolvedReposService));
  app.use('/api/repositories', createRepositoriesRouter(resolvedReposService));
  app.use('/api/settings', createSettingsRouter(resolvedSettingsService));
  app.use('/api/dashboard', createDashboardRouter(resolvedReviewsService));
  app.use('/api/reviews', createReviewsRouter(resolvedReviewsService));

  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'API route not found.',
      },
    });
  });

  app.use(errorHandler);

  return app;
}
