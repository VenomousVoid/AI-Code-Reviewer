import crypto from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.ts';
import { loadConfig, resetConfigForTests } from '../server/config.ts';
import { wakeInProcessWorker, worker } from '../server/modules/jobs/worker.service.ts';

const VALID_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

describe('health endpoint and config validation', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetConfigForTests();
  });

  it('returns ok:true and configured:false when env vars are missing in development/test', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.GITHUB_APP_SLUG;
    resetConfigForTests();

    const app = createApp();
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      configured: false,
      githubAppSlug: null,
    });
  });

  it('returns configured:true and githubAppSlug when all required env vars are set', async () => {
    process.env.NODE_ENV = 'test';
    process.env.APP_URL = 'https://reviewer.example.com';
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/db';
    process.env.DIRECT_URL = 'postgres://user:pass@localhost:5432/db';
    process.env.GITHUB_APP_ID = '12345';
    process.env.GITHUB_APP_SLUG = 'ai-code-reviewer';
    process.env.GITHUB_APP_CLIENT_ID = 'Iv1.123456';
    process.env.GITHUB_APP_CLIENT_SECRET = 'secret';
    process.env.GITHUB_APP_PRIVATE_KEY_BASE64 = Buffer.from('key').toString('base64');
    process.env.GITHUB_WEBHOOK_SECRET = 'whsec';
    process.env.ENCRYPTION_KEY = VALID_ENCRYPTION_KEY;
    resetConfigForTests();

    const app = createApp();
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      configured: true,
      githubAppSlug: 'ai-code-reviewer',
    });
  });

  it('refuses to start in production when required env vars are missing', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        PORT: '3000',
      }),
    ).toThrow(/Missing or invalid required environment variables/);
  });

  it('wakes the in-process worker once without starting an interval poller', () => {
    const wake = vi.spyOn(worker, 'wake').mockImplementation(() => {});
    const startPolling = vi.spyOn(worker, 'startPolling').mockImplementation(() => {});

    wakeInProcessWorker(true);

    expect(wake).toHaveBeenCalledOnce();
    expect(startPolling).not.toHaveBeenCalled();
  });
});
