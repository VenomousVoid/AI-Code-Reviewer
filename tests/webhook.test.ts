import crypto from 'node:crypto';
import { sign } from '@octokit/webhooks-methods';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.ts';
import { resetConfigForTests } from '../server/config.ts';
import { Prisma } from '../server/generated/prisma/client.ts';
import * as database from '../server/infra/database.ts';

const WEBHOOK_SECRET = 'test-webhook-secret-123';

interface StoredJob {
  id: string;
  repositoryId: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  headSha: string;
  baseSha: string;
  status: string;
  publishStatus: string;
  attempts: number;
  maxAttempts: number;
  nextRunAt: Date;
  lockedAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  metrics: Record<string, unknown>;
  coverage: Record<string, unknown>;
}

function createFakePrisma() {
  const deliveries = new Set<string>();
  const jobs: StoredJob[] = [];
  let seq = 1;

  const installation = {
    id: 'inst_1',
    githubInstallationId: 5001n,
    accountLogin: 'acme',
    accountType: 'Organization',
    suspendedAt: null,
    deletedAt: null,
  };

  const repository = {
    id: 'repo_1',
    githubRepoId: 9001n,
    installationId: 'inst_1',
    fullName: 'acme/web-checkout',
    isPrivate: true,
    enabled: true,
    autoPublish: true,
    removedAt: null,
    installation,
  };

  const tx = {
    webhookDelivery: {
      create: async ({ data }: { data: { deliveryId: string } }) => {
        if (deliveries.has(data.deliveryId)) {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: '7.10.1',
          });
        }
        deliveries.add(data.deliveryId);
        return { id: `del_${seq++}`, ...data };
      },
    },
    repository: {
      findUnique: async ({ where }: { where: { githubRepoId: bigint } }) => {
        return where.githubRepoId === repository.githubRepoId ? repository : null;
      },
    },
    reviewJob: {
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          repositoryId: string;
          prNumber: number;
          headSha: { not: string };
          status: { in: string[] };
        };
        data: { status: string; lockedAt: null };
      }) => {
        let count = 0;
        for (const job of jobs) {
          if (
            job.repositoryId === where.repositoryId &&
            job.prNumber === where.prNumber &&
            job.headSha !== where.headSha.not &&
            where.status.in.includes(job.status)
          ) {
            job.status = data.status;
            job.lockedAt = data.lockedAt;
            count++;
          }
        }
        return { count };
      },
      findUnique: async ({
        where,
      }: {
        where: {
          repositoryId_prNumber_headSha: {
            repositoryId: string;
            prNumber: number;
            headSha: string;
          };
        };
      }) => {
        const key = where.repositoryId_prNumber_headSha;
        return (
          jobs.find(
            (j) =>
              j.repositoryId === key.repositoryId &&
              j.prNumber === key.prNumber &&
              j.headSha === key.headSha,
          ) ?? null
        );
      },
      create: async ({ data }: { data: Omit<StoredJob, 'id' | 'lockedAt' | 'errorCode' | 'errorMessage'> }) => {
        const job: StoredJob = {
          id: `job_${seq++}`,
          ...data,
          lockedAt: null,
          errorCode: null,
          errorMessage: null,
        };
        jobs.push(job);
        return job;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<StoredJob> }) => {
        const job = jobs.find((j) => j.id === where.id)!;
        Object.assign(job, data);
        return job;
      },
    },
  };

  return {
    jobs,
    deliveries,
    prisma: {
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => fn(tx),
      webhookDelivery: tx.webhookDelivery,
    },
  };
}

function makePrPayload(overrides: { action?: string; headSha?: string; number?: number } = {}) {
  return JSON.stringify({
    action: overrides.action ?? 'opened',
    number: overrides.number ?? 42,
    pull_request: {
      number: overrides.number ?? 42,
      title: 'Fix payment retry key',
      html_url: 'https://github.com/acme/web-checkout/pull/42',
      draft: false,
      head: { sha: overrides.headSha ?? 'sha_1111111' },
      base: { sha: 'sha_base000' },
    },
    repository: {
      id: 9001,
      full_name: 'acme/web-checkout',
    },
    installation: {
      id: 5001,
    },
  });
}

describe('GitHub webhook endpoint', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.APP_URL = 'http://localhost:3000';
    process.env.DATABASE_URL = 'postgres://user:pass@localhost:5432/db';
    process.env.DIRECT_URL = 'postgres://user:pass@localhost:5432/db';
    process.env.GITHUB_APP_ID = '12345';
    process.env.GITHUB_APP_SLUG = 'ai-code-reviewer';
    process.env.GITHUB_APP_CLIENT_ID = 'Iv1.test';
    process.env.GITHUB_APP_CLIENT_SECRET = 'secret';
    process.env.GITHUB_APP_PRIVATE_KEY_BASE64 = Buffer.from('pem').toString('base64');
    process.env.GITHUB_WEBHOOK_SECRET = WEBHOOK_SECRET;
    process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
    resetConfigForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
    resetConfigForTests();
  });

  it('returns 401 when signature is missing or invalid', async () => {
    const wake = vi.fn();
    const app = createApp({ onWakeWorker: wake });
    const body = makePrPayload();

    const missingSig = await request(app)
      .post('/api/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Delivery', 'deliv-missing')
      .set('X-GitHub-Event', 'pull_request')
      .send(body);

    expect(missingSig.status).toBe(401);
    expect(missingSig.body.error.code).toBe('INVALID_SIGNATURE');

    const badSig = await request(app)
      .post('/api/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', 'sha256=0000000000000000000000000000000000000000000000000000000000000000')
      .set('X-GitHub-Delivery', 'deliv-bad')
      .set('X-GitHub-Event', 'pull_request')
      .send(body);

    expect(badSig.status).toBe(401);
    expect(badSig.body.error.code).toBe('INVALID_SIGNATURE');
    expect(wake).not.toHaveBeenCalled();
  });

  it('creates one job on valid delivery and deduplicates repeated deliveries', async () => {
    const fake = createFakePrisma();
    vi.spyOn(database, 'getPrisma').mockReturnValue(
      fake.prisma as unknown as ReturnType<typeof database.getPrisma>,
    );

    const wake = vi.fn();
    const app = createApp({ onWakeWorker: wake });
    const body = makePrPayload({ headSha: 'sha_first' });
    const signature = await sign(WEBHOOK_SECRET, body);

    const first = await request(app)
      .post('/api/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signature)
      .set('X-GitHub-Delivery', 'deliv-100')
      .set('X-GitHub-Event', 'pull_request')
      .send(body);

    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ ok: true, queued: true });
    expect(fake.jobs).toHaveLength(1);
    expect(wake).toHaveBeenCalledTimes(1);

    const duplicate = await request(app)
      .post('/api/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signature)
      .set('X-GitHub-Delivery', 'deliv-100')
      .set('X-GitHub-Event', 'pull_request')
      .send(body);

    expect(duplicate.status).toBe(202);
    expect(duplicate.body).toEqual({ ok: true, duplicate: true });
    expect(fake.jobs).toHaveLength(1);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('supersedes older unfinished jobs when a newer push arrives on the same PR', async () => {
    const fake = createFakePrisma();
    vi.spyOn(database, 'getPrisma').mockReturnValue(
      fake.prisma as unknown as ReturnType<typeof database.getPrisma>,
    );

    const wake = vi.fn();
    const app = createApp({ onWakeWorker: wake });

    const body1 = makePrPayload({ action: 'opened', headSha: 'sha_one' });
    const sig1 = await sign(WEBHOOK_SECRET, body1);
    const res1 = await request(app)
      .post('/api/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig1)
      .set('X-GitHub-Delivery', 'deliv-1')
      .set('X-GitHub-Event', 'pull_request')
      .send(body1);

    expect(res1.status).toBe(202);
    expect(fake.jobs[0].status).toBe('QUEUED');

    const body2 = makePrPayload({ action: 'synchronize', headSha: 'sha_two' });
    const sig2 = await sign(WEBHOOK_SECRET, body2);
    const res2 = await request(app)
      .post('/api/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sig2)
      .set('X-GitHub-Delivery', 'deliv-2')
      .set('X-GitHub-Event', 'pull_request')
      .send(body2);

    expect(res2.status).toBe(202);
    expect(fake.jobs).toHaveLength(2);
    expect(fake.jobs[0].status).toBe('SUPERSEDED');
    expect(fake.jobs[1].status).toBe('QUEUED');
    expect(fake.jobs[1].headSha).toBe('sha_two');
    expect(wake).toHaveBeenCalledTimes(2);
  });
});
