import type { ReviewDetailDto } from '@shared/schemas.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reviewsRepository } from '../server/modules/reviews/reviews.repository.ts';
import { createReviewsService } from '../server/modules/reviews/reviews.service.ts';

function makeDetail(status: ReviewDetailDto['status']): ReviewDetailDto {
  const timestamp = new Date(1_700_000_000_000).toISOString();
  return {
    id: 'job_1',
    repositoryId: 'repo_1',
    repositoryFullName: 'acme/repo',
    prNumber: 12,
    prTitle: 'Add a feature',
    prUrl: 'https://github.com/acme/repo/pull/12',
    headSha: 'head_abc',
    baseSha: 'base_abc',
    status,
    publishStatus: 'PENDING',
    findingsCount: 0,
    updatedAt: timestamp,
    attempts: 0,
    maxAttempts: 3,
    nextRunAt: timestamp,
    failedStage: null,
    errorCode: null,
    errorMessage: null,
    githubReviewId: null,
    coverage: null,
    metrics: null,
    findings: [],
    canRetry: false,
    createdAt: timestamp,
  };
}

describe('review cancellation service', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns an already-cancelled review idempotently and signals the worker', async () => {
    const detail = makeDetail('CANCELLED');
    const cancelWorker = vi.fn();
    vi.spyOn(reviewsRepository, 'cancelScopedReview').mockResolvedValue(detail);
    const service = createReviewsService(undefined, cancelWorker);

    await expect(service.cancelReview('user_1', 'job_1')).resolves.toEqual(detail);
    await expect(service.cancelReview('user_1', 'job_1')).resolves.toEqual(detail);

    expect(reviewsRepository.cancelScopedReview).toHaveBeenCalledTimes(2);
    expect(reviewsRepository.cancelScopedReview).toHaveBeenCalledWith('user_1', 'job_1');
    expect(cancelWorker).toHaveBeenNthCalledWith(1, 'job_1');
    expect(cancelWorker).toHaveBeenNthCalledWith(2, 'job_1');
  });

  it('does not signal the worker when the review is already terminal', async () => {
    const cancelWorker = vi.fn();
    vi.spyOn(reviewsRepository, 'cancelScopedReview').mockResolvedValue(
      makeDetail('COMPLETED'),
    );
    const service = createReviewsService(undefined, cancelWorker);

    const result = await service.cancelReview('user_1', 'job_1');

    expect(result.status).toBe('COMPLETED');
    expect(cancelWorker).not.toHaveBeenCalled();
  });
});
