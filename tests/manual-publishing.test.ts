import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDetailDto } from '../shared/schemas.ts';
import type { GitHubAppClient } from '../server/modules/github/github.app.ts';
import { reviewsRepository, type ScopedReviewRecord } from '../server/modules/reviews/reviews.repository.ts';
import { createReviewsService } from '../server/modules/reviews/reviews.service.ts';

function detail(overrides: Partial<ReviewDetailDto> = {}): ReviewDetailDto {
  return {
    id: 'job_1',
    repositoryId: 'repo_1',
    repositoryFullName: 'acme/repo',
    prNumber: 7,
    prTitle: 'Fix parser',
    prUrl: 'https://github.com/acme/repo/pull/7',
    headSha: 'head_sha',
    baseSha: 'base_sha',
    status: 'COMPLETED',
    publishStatus: 'DISABLED',
    findingsCount: 1,
    attempts: 0,
    maxAttempts: 3,
    nextRunAt: new Date().toISOString(),
    failedStage: null,
    errorCode: null,
    errorMessage: null,
    githubReviewId: null,
    coverage: null,
    metrics: null,
    findings: [
      {
        id: 'finding_1',
        fingerprint: 'a'.repeat(64),
        category: 'null-safety',
        severity: 'high',
        confidence: 'high',
        title: 'Missing guard',
        explanation: 'The optional value is used without a guard.',
        impact: 'This can throw at runtime.',
        suggestion: 'Guard the optional value.',
        path: 'src/parser.ts',
        startLine: 4,
        endLine: 4,
        evidence: [],
        publishedAt: null,
      },
    ],
    canRetry: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function record(overrides: Partial<ScopedReviewRecord> = {}): ScopedReviewRecord {
  return {
    detail: detail(),
    repositoryAutoPublish: false,
    githubInstallationId: 17n,
    repositoryFullName: 'acme/repo',
    isRepositoryAdmin: true,
    ...overrides,
  };
}

function github(headSha = 'head_sha') {
  const createPullRequestReview = vi.fn(async () => ({ id: 42 }));
  return {
    client: {
      getPullRequest: async () => ({
        headSha,
        baseSha: 'base_sha',
        title: 'Fix parser',
        htmlUrl: 'https://github.com/acme/repo/pull/7',
        draft: false,
        state: 'open',
      }),
      listPullRequestReviews: async () => [],
      listPullRequestReviewComments: async () => [],
      createPullRequestReview,
    } as unknown as GitHubAppClient,
    createPullRequestReview,
  };
}

describe('manual publishing', () => {
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    vi.spyOn(reviewsRepository, 'reserveManualPublish').mockResolvedValue(true);
    vi.spyOn(reviewsRepository, 'markManualPublishFailed').mockResolvedValue();
  });

  it('publishes unpublished findings and records their published time without invoking an LLM', async () => {
    const current = record();
    const { client, createPullRequestReview } = github();
    const published = detail({ publishStatus: 'PUBLISHED', githubReviewId: '42' });
    published.findings[0].publishedAt = new Date().toISOString();
    vi.spyOn(reviewsRepository, 'findScopedById').mockResolvedValue(current);
    const complete = vi
      .spyOn(reviewsRepository, 'markManualPublishCompleted')
      .mockResolvedValue(published);

    const result = await createReviewsService(client).publishReview('user_1', 'job_1');

    expect(result.publishStatus).toBe('PUBLISHED');
    expect(createPullRequestReview).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledWith(
      'user_1',
      'job_1',
      expect.objectContaining({
        githubReviewId: '42',
        publishedFingerprints: [current.detail.findings[0].fingerprint],
        publishedAt: expect.any(Date),
      }),
    );
  });

  it('does not post again after a successful manual publish', async () => {
    const first = record();
    const second = record({ detail: detail({ publishStatus: 'PUBLISHED' }) });
    const { client, createPullRequestReview } = github();
    vi.spyOn(reviewsRepository, 'findScopedById')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    vi.spyOn(reviewsRepository, 'markManualPublishCompleted').mockResolvedValue(detail({ publishStatus: 'PUBLISHED' }));
    const service = createReviewsService(client);

    await service.publishReview('user_1', 'job_1');
    await expect(service.publishReview('user_1', 'job_1')).rejects.toMatchObject({ statusCode: 409 });
    expect(createPullRequestReview).toHaveBeenCalledOnce();
  });

  it('allows only one of two simultaneous publish attempts to create a review', async () => {
    const current = record();
    const { client, createPullRequestReview } = github();
    vi.spyOn(reviewsRepository, 'findScopedById').mockResolvedValue(current);
    vi.spyOn(reviewsRepository, 'reserveManualPublish')
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    vi.spyOn(reviewsRepository, 'markManualPublishCompleted').mockResolvedValue(
      detail({ publishStatus: 'PUBLISHED' }),
    );
    const service = createReviewsService(client);

    const results = await Promise.allSettled([
      service.publishReview('user_1', 'job_1'),
      service.publishReview('user_1', 'job_1'),
    ]);

    expect(createPullRequestReview).toHaveBeenCalledOnce();
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(rejected?.reason).toMatchObject({
      statusCode: 409,
      message: 'Publishing is already in progress or not allowed.',
    });
  });

  it('marks a failed GitHub publish as FAILED and permits a later publish', async () => {
    const current = record();
    const { client, createPullRequestReview } = github();
    createPullRequestReview.mockRejectedValueOnce(new Error('GitHub unavailable'));
    vi.spyOn(reviewsRepository, 'findScopedById').mockResolvedValue(current);
    const failed = vi.spyOn(reviewsRepository, 'markManualPublishFailed').mockResolvedValue();
    vi.spyOn(reviewsRepository, 'markManualPublishCompleted').mockResolvedValue(
      detail({ publishStatus: 'PUBLISHED' }),
    );
    const service = createReviewsService(client);

    await expect(service.publishReview('user_1', 'job_1')).rejects.toMatchObject({
      statusCode: 502,
    });
    await expect(service.publishReview('user_1', 'job_1')).resolves.toMatchObject({
      publishStatus: 'PUBLISHED',
    });
    expect(failed).toHaveBeenCalledWith('user_1', 'job_1');
    expect(createPullRequestReview).toHaveBeenCalledTimes(2);
  });

  it('rejects moved PR heads without posting', async () => {
    const { client, createPullRequestReview } = github('new_head');
    vi.spyOn(reviewsRepository, 'findScopedById').mockResolvedValue(record());

    await expect(createReviewsService(client).publishReview('user_1', 'job_1')).rejects.toMatchObject({
      statusCode: 409,
      message: 'This pull request has new commits since this review. These findings may be outdated.',
    });
    expect(createPullRequestReview).not.toHaveBeenCalled();
  });

  it('returns 403 for non-admins, 404 outside the user scope, and 409 with zero findings', async () => {
    const { client, createPullRequestReview } = github();
    const scoped = vi.spyOn(reviewsRepository, 'findScopedById');
    const service = createReviewsService(client);

    scoped.mockResolvedValueOnce(record({ isRepositoryAdmin: false }));
    await expect(service.publishReview('user_1', 'job_1')).rejects.toMatchObject({ statusCode: 403 });

    scoped.mockResolvedValueOnce(null);
    await expect(service.publishReview('other_user', 'job_1')).rejects.toMatchObject({ statusCode: 404 });

    scoped.mockResolvedValueOnce(record({ detail: detail({ findings: [], findingsCount: 0 }) }));
    await expect(service.publishReview('user_1', 'job_1')).rejects.toMatchObject({ statusCode: 409 });
    expect(createPullRequestReview).not.toHaveBeenCalled();
  });
});
