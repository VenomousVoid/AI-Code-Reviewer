import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getPrismaMock } = vi.hoisted(() => ({
  getPrismaMock: vi.fn(),
}));

vi.mock('../server/infra/database.ts', () => ({
  getPrisma: getPrismaMock,
}));

import { getPrisma } from '../server/infra/database.ts';
import { reviewsRepository } from '../server/modules/reviews/reviews.repository.ts';

function makeRow(
  status: string,
  errorCode: string | null,
  errorMessage: string | null,
) {
  const timestamp = new Date('2026-12-07T00:00:00.000Z');
  return {
    id: 'job_1',
    repositoryId: 'repo_1',
    prNumber: 12,
    prTitle: 'Add a feature',
    prUrl: 'https://github.com/acme/repo/pull/12',
    headSha: 'head_abc',
    baseSha: 'base_abc',
    status,
    publishStatus: 'PENDING',
    attempts: 0,
    maxAttempts: 3,
    nextRunAt: timestamp,
    errorCode,
    errorMessage,
    githubReviewId: null,
    metrics: { failedStage: 'ANALYZING' },
    coverage: {},
    createdAt: timestamp,
    updatedAt: timestamp,
    repository: { fullName: 'acme/repo' },
    findings: [],
  };
}

function makeTransaction(row: ReturnType<typeof makeRow>, updateCount = 1) {
  const tx = {
    reviewJob: {
      updateMany: vi.fn().mockResolvedValue({ count: updateCount }),
      findFirst: vi.fn().mockResolvedValue(row),
      findFirstOrThrow: vi.fn().mockResolvedValue(row),
    },
    $executeRaw: vi.fn().mockResolvedValue(1),
  };
  const prisma = {
    $transaction: vi.fn(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  };
  getPrismaMock.mockReturnValue(prisma as never);
  return { prisma, tx };
}

describe('review repository lifecycle state', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('atomically stores cancellation as FAILED with its user-facing reason', async () => {
    const row = makeRow('FAILED', 'USER_CANCELLED', 'Cancelled by user');
    const { tx } = makeTransaction(row);

    const detail = await reviewsRepository.cancelScopedReview('user_1', 'job_1');

    expect(tx.reviewJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            in: ['QUEUED', 'FETCHING', 'ANALYZING', 'VALIDATING', 'PUBLISHING'],
          },
        }),
        data: expect.objectContaining({
          status: 'FAILED',
          errorCode: 'USER_CANCELLED',
          errorMessage: 'Cancelled by user',
          lockedAt: null,
        }),
      }),
    );
    expect(detail?.status).toBe('FAILED');
    expect(detail?.errorMessage).toBe('Cancelled by user');
    expect(detail?.canRetry).toBe(true);
    expect(getPrisma).toHaveBeenCalledOnce();
  });

  it('reserves the FAILED row as QUEUED and preserves cancellation metadata until claim', async () => {
    const row = makeRow('QUEUED', 'USER_CANCELLED', 'Cancelled by user');
    const { tx } = makeTransaction(row);

    const detail = await reviewsRepository.resetForRetry('user_1', 'job_1', {
      autoPublish: true,
      publishOnly: false,
    });

    expect(tx.reviewJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['FAILED', 'PARTIALLY_COMPLETED'] },
        }),
        data: expect.objectContaining({
          status: 'QUEUED',
          attempts: 0,
        }),
      }),
    );
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(detail?.status).toBe('QUEUED');
    expect(detail?.errorCode).toBe('USER_CANCELLED');
    expect(detail?.errorMessage).toBe('Cancelled by user');
  });

  it('does not reset or enqueue a job if another retry already claimed its FAILED state', async () => {
    const row = makeRow('QUEUED', null, null);
    const { tx } = makeTransaction(row, 0);

    await expect(
      reviewsRepository.resetForRetry('user_1', 'job_1', {
        autoPublish: true,
        publishOnly: false,
      }),
    ).resolves.toBeNull();

    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.reviewJob.findFirstOrThrow).not.toHaveBeenCalled();
  });

  it('counts cancelled reviews as failures and includes them in the Failed filter', async () => {
    const count = vi.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        where.status === 'FAILED' ? 2 : 3,
    );
    const reviewJob = {
      count,
      findMany: vi.fn().mockResolvedValue([]),
    };
    const prisma = {
      reviewJob,
      finding: { count: vi.fn().mockResolvedValue(2) },
      repository: { count: vi.fn().mockResolvedValue(1) },
    };
    getPrismaMock.mockReturnValue(prisma as never);

    const stats = await reviewsRepository.getDashboardStats('user_1');
    await reviewsRepository.listScoped('user_1', 'failed', 1);

    expect(stats).toEqual({
      reviewsLast30Days: 3,
      findingsLast30Days: 2,
      failedReviews: 2,
      enabledRepositories: 1,
    });
    expect(count).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['FAILED'] },
        }),
      }),
    );
  });
});
