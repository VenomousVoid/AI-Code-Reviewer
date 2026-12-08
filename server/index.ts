import { createApp } from './app.ts';
import { getConfig } from './config.ts';
import { disconnectDatabase } from './infra/database.ts';
import { logger } from './infra/logger.ts';
import { worker } from './modules/jobs/worker.service.ts';

async function startServer(): Promise<void> {
  const config = getConfig();
  const app = createApp();

  if (config.nodeEnv !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info(
      {
        port: config.port,
        nodeEnv: config.nodeEnv,
        configured: config.configured,
      },
      'Server listening',
    );

    if (config.runWorkerInProcess && config.configured) {
      // Keep stale-lock recovery running even when no new webhook arrives.
      worker.startPolling(15_000);
    }
  });

  const shutdown = async () => {
    worker.stop();
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => {
    void shutdown();
  });
  process.on('SIGINT', () => {
    void shutdown();
  });
}

startServer().catch((err) => {
  logger.fatal({ err }, 'Failed to start server');
  process.exit(1);
});
