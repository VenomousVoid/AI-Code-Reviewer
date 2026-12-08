import {
  USER_CANCELLED_ERROR_CODE,
  type DashboardResponse,
  type ReviewDetailDto,
  type ReviewFilterTab,
  type ReviewsListResponse,
} from '@shared/schemas.ts';
import { AppError } from '../../infra/errors.ts';
import { logger } from '../../infra/logger.ts';
import { githubAppClient, type GitHubAppClient } from '../github/github.app.ts';
import { publishReviewJob } from '../publishing/publisher.ts';
import { reviewsRepository } from './reviews.repository.ts';

export function createReviewsService(
  ghApp: GitHubAppClient = githubAppClient,
  onWakeWorker: (jobId?: string) => void = () => {},
) {
  function withPublishPermissions(record: Awaited<ReturnType<typeof reviewsRepository.findScopedById>>) {
    if (!record) return null;
    const unpublishedCount = record.detail.findings.filter((finding) => !finding.publishedAt).length;
    const canPublish =
      record.isRepositoryAdmin === true &&
      (record.detail.status === 'COMPLETED' || record.detail.status === 'PARTIALLY_COMPLETED') &&
      (record.detail.publishStatus === 'DISABLED' || record.detail.publishStatus === 'FAILED') &&
      unpublishedCount > 0;
    return {
      ...record.detail,
      isRepositoryAdmin: record.isRepositoryAdmin === true,
      canPublish,
    };
  }

  return {
    async getDashboard(
      userId: string,
      tab: ReviewFilterTab,
      page: number,
    ): Promise<DashboardResponse> {
      const [stats, list] = await Promise.all([
        reviewsRepository.getDashboardStats(userId),
        reviewsRepository.listScoped(userId, tab, page, 20),
      ]);

      return {
        stats,
        ...list,
      };
    },

    async listReviews(
      userId: string,
      tab: ReviewFilterTab,
      page: number,
    ): Promise<ReviewsListResponse> {
      return reviewsRepository.listScoped(userId, tab, page, 20);
    },

    async getReviewDetail(userId: string, jobId: string): Promise<ReviewDetailDto> {
      const record = await reviewsRepository.findScopedById(userId, jobId);
      if (!record) {
        throw new AppError(404, 'NOT_FOUND', 'Review not found.');
      }
      return withPublishPermissions(record)!;
    },

    async retryReview(userId: string, jobId: string): Promise<ReviewDetailDto> {
      const record = await reviewsRepository.findScopedById(userId, jobId);
      if (!record) {
        throw new AppError(404, 'NOT_FOUND', 'Review not found.');
      }

      if (
        record.detail.status !== 'FAILED' &&
        record.detail.status !== 'PARTIALLY_COMPLETED'
      ) {
        throw new AppError(
          409,
          'INVALID_RETRY_STATE',
          'Only failed or partially completed reviews can be retried.',
        );
      }

      const pr = await ghApp.getPullRequest(
        record.githubInstallationId,
        record.repositoryFullName,
        record.detail.prNumber,
      );

      if (pr.headSha !== record.detail.headSha) {
        return reviewsRepository.markSuperseded(userId, jobId);
      }

      const publishOnly =
        record.detail.publishStatus === 'FAILED' && record.detail.findings.length > 0;

      const reset = await reviewsRepository.resetForRetry(userId, jobId, {
        autoPublish: record.repositoryAutoPublish,
        publishOnly,
      });
      if (!reset) {
        throw new AppError(
          409,
          'INVALID_RETRY_STATE',
          'Review state changed before it could be retried.',
        );
      }
      onWakeWorker();
      return reset;
    },

    async publishReview(userId: string, jobId: string): Promise<ReviewDetailDto> {
      const record = await reviewsRepository.findScopedById(userId, jobId);
      if (!record) {
        throw new AppError(404, 'NOT_FOUND', 'Review not found.');
      }
      if (record.isRepositoryAdmin !== true) {
        throw new AppError(403, 'FORBIDDEN', 'Only repository admins can publish comments.');
      }
      if (
        record.detail.status !== 'COMPLETED' &&
        record.detail.status !== 'PARTIALLY_COMPLETED'
      ) {
        throw new AppError(
          409,
          'INVALID_PUBLISH_STATE',
          'Only completed or partially completed reviews can be published.',
        );
      }
      if (
        record.detail.publishStatus !== 'DISABLED' &&
        record.detail.publishStatus !== 'FAILED'
      ) {
        throw new AppError(
          409,
          'INVALID_PUBLISH_STATE',
          'This review is not available for manual publishing.',
        );
      }

      const unpublishedFindings = record.detail.findings.filter(
        (finding) => finding.publishedAt === null,
      );
      if (unpublishedFindings.length === 0) {
        throw new AppError(
          409,
          'NOTHING_TO_PUBLISH',
          'There are no unpublished findings to publish.',
        );
      }

      const reserved = await reviewsRepository.reserveManualPublish(userId, jobId);
      if (!reserved) {
        throw new AppError(
          409,
          'PUBLISH_IN_PROGRESS',
          'Publishing is already in progress or not allowed.',
        );
      }

      try {
        const result = await publishReviewJob({
          jobId,
          installationId: record.githubInstallationId,
          fullName: record.repositoryFullName,
          prNumber: record.detail.prNumber,
          headSha: record.detail.headSha,
          findings: unpublishedFindings.map(({ publishedAt: _publishedAt, ...finding }) => ({
            ...finding,
            publishedAt: null,
          })),
          githubApp: ghApp,
        });
        if (result.outcome === 'SUPERSEDED') {
          await reviewsRepository.markManualPublishFailed(
            userId,
            jobId,
            'This pull request has new commits since this review. These findings may be outdated.',
          );
          throw new AppError(
            409,
            'PULL_REQUEST_UPDATED',
            'This pull request has new commits since this review. These findings may be outdated.',
          );
        }
        if (result.outcome === 'NOTHING_TO_PUBLISH') {
          await reviewsRepository.markManualPublishFailed(userId, jobId);
          throw new AppError(
            409,
            'NOTHING_TO_PUBLISH',
            'There are no unpublished findings to publish.',
          );
        }
        const updated = await reviewsRepository.markManualPublishCompleted(userId, jobId, {
          githubReviewId: result.githubReviewId,
          publishedFingerprints: result.publishedFingerprints,
          publishedAt: new Date(),
        });
        if (!updated) {
          throw new AppError(
            409,
            'INVALID_PUBLISH_STATE',
            'This review changed before it could be marked as published.',
          );
        }
        return updated;
      } catch (err) {
        if (err instanceof AppError) throw err;
        logger.error({ err, jobId }, 'Manual review publishing failed');
        await reviewsRepository.markManualPublishFailed(userId, jobId);
        throw new AppError(
          502,
          'PUBLISH_FAILED',
          'Unable to publish findings to GitHub. Please try again.',
        );
      }
    },

    async cancelReview(userId: string, jobId: string): Promise<ReviewDetailDto> {
      logger.info({ jobId }, 'Review cancellation requested');
      const updated = await reviewsRepository.cancelScopedReview(userId, jobId);
      if (!updated) {
        throw new AppError(404, 'NOT_FOUND', 'Review not found.');
      }
      if (
        updated.status === 'FAILED' &&
        updated.errorCode === USER_CANCELLED_ERROR_CODE
      ) {
        onWakeWorker(jobId);
        logger.info({ jobId }, 'Review cancellation completed');
      }
      return updated;
    },
  };
}

export const reviewsService = createReviewsService();
