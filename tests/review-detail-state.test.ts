import { describe, expect, it } from 'vitest';
import {
  formatRetryCountdown,
  getReviewErrorNotice,
  getStepState,
  shouldShowRetryButton,
} from '../src/pages/ReviewDetailPage.tsx';

describe('review detail retry and failure states', () => {
  it('shows a retry notice and active Queued step while waiting for retry', () => {
    expect(getReviewErrorNotice('QUEUED', 1)).toBe('retrying');
    expect(getStepState(0, 'QUEUED', null)).toBe('active');
    expect(getStepState(1, 'QUEUED', null)).toBe('pending');
  });

  it('marks the recorded failed stage and earlier steps for a failed review', () => {
    expect(getReviewErrorNotice('FAILED', 3)).toBe('failed');
    expect(getStepState(0, 'FAILED', 'ANALYZING')).toBe('done');
    expect(getStepState(1, 'FAILED', 'ANALYZING')).toBe('done');
    expect(getStepState(2, 'FAILED', 'ANALYZING')).toBe('failed');
    expect(getStepState(3, 'FAILED', 'ANALYZING')).toBe('pending');
  });

  it('does not mark a step failed when an older job has no failed stage', () => {
    expect(getReviewErrorNotice('FAILED', 3)).toBe('failed');
    expect([0, 1, 2, 3, 4, 5].map((index) =>
      getStepState(index, 'FAILED', null),
    )).toEqual(['pending', 'pending', 'pending', 'pending', 'pending', 'pending']);
  });

  it('offers Retry for eligible failed reviews, including user-cancelled failures', () => {
    expect(shouldShowRetryButton({ status: 'FAILED', canRetry: true })).toBe(true);
    expect(
      shouldShowRetryButton({ status: 'PARTIALLY_COMPLETED', canRetry: true }),
    ).toBe(true);
    expect(shouldShowRetryButton({ status: 'FAILED', canRetry: false })).toBe(false);
  });

  it('formats the scheduled retry countdown in MM:SS', () => {
    expect(formatRetryCountdown(24)).toBe('00:24');
    expect(formatRetryCountdown(125)).toBe('02:05');
    expect(formatRetryCountdown(-1)).toBe('00:00');
  });
});
