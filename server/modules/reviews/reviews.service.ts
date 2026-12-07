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
import { reviewsRepository } from './reviews.repository.ts';

export function createReviewsService(
  ghApp: GitHubAppClient = githubAppClient,
  onWakeWorker: (jobId?: string) => void = () => {},
) {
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
      return record.detail;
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
