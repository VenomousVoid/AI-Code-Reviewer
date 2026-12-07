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
    errorCode: status === 'FAILED' ? 'USER_CANCELLED' : null,
    errorMessage: status === 'FAILED' ? 'Cancelled by user' : null,
    githubReviewId: null,
    coverage: null,
    metrics: null,
    findings: [],
    canRetry: status === 'FAILED' || status === 'PARTIALLY_COMPLETED',
    createdAt: timestamp,
  };
}

describe('review cancellation service', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns a cancelled review as FAILED with its reason and signals the worker idempotently', async () => {
    const detail = makeDetail('FAILED');
    const cancelWorker = vi.fn();
    vi.spyOn(reviewsRepository, 'cancelScopedReview').mockResolvedValue(detail);
    const service = createReviewsService(undefined, cancelWorker);

    await expect(service.cancelReview('user_1', 'job_1')).resolves.toEqual(detail);
    await expect(service.cancelReview('user_1', 'job_1')).resolves.toEqual(detail);

    expect(detail.status).toBe('FAILED');
    expect(detail.errorMessage).toBe('Cancelled by user');
    expect(detail.canRetry).toBe(true);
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

  it('retries a user-cancelled FAILED review through the existing retry path', async () => {
    const cancelled = makeDetail('FAILED');
    const queued = makeDetail('QUEUED');
    const wakeWorker = vi.fn();
    vi.spyOn(reviewsRepository, 'findScopedById').mockResolvedValue({
      detail: cancelled,
      repositoryAutoPublish: true,
      githubInstallationId: 1n,
      repositoryFullName: 'acme/repo',
    });
    const getPullRequest = vi.fn().mockResolvedValue({
      headSha: cancelled.headSha,
    });
    vi.spyOn(reviewsRepository, 'resetForRetry').mockResolvedValue(queued);
    const service = createReviewsService(
      { getPullRequest } as never,
      wakeWorker,
    );

    await expect(service.retryReview('user_1', 'job_1')).resolves.toEqual(queued);

    expect(getPullRequest).toHaveBeenCalledOnce();
    expect(reviewsRepository.resetForRetry).toHaveBeenCalledWith('user_1', 'job_1', {
      autoPublish: true,
      publishOnly: false,
    });
    expect(wakeWorker).toHaveBeenCalledOnce();
  });

  it('rejects a second retry when the FAILED state was already claimed', async () => {
    const failed = makeDetail('FAILED');
    vi.spyOn(reviewsRepository, 'findScopedById').mockResolvedValue({
      detail: failed,
      repositoryAutoPublish: true,
      githubInstallationId: 1n,
      repositoryFullName: 'acme/repo',
    });
    vi.spyOn(reviewsRepository, 'resetForRetry').mockResolvedValue(null);
    const wakeWorker = vi.fn();
    const service = createReviewsService(
      { getPullRequest: vi.fn().mockResolvedValue({ headSha: failed.headSha }) } as never,
      wakeWorker,
    );

    await expect(service.retryReview('user_1', 'job_1')).rejects.toThrow(
      'Review state changed before it could be retried.',
    );
    expect(wakeWorker).not.toHaveBeenCalled();
  });
});
