import { getConfig } from './config.ts';
import { disconnectDatabase } from './infra/database.ts';
import { logger } from './infra/logger.ts';
import { worker } from './modules/jobs/worker.service.ts';

async function startStandaloneWorker(): Promise<void> {
  const config = getConfig();
  if (!config.configured) {
    logger.warn('Standalone worker started while server configuration is incomplete.');
  }

  logger.info('Starting standalone review worker');
  worker.startPolling(15_000);

  const shutdown = async () => {
    logger.info('Shutting down standalone review worker');
    worker.stop();
    await disconnectDatabase();
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown();
  });
  process.on('SIGINT', () => {
    void shutdown();
  });
}

startStandaloneWorker().catch((err) => {
  logger.fatal({ err }, 'Standalone worker crashed');
  process.exit(1);
});
