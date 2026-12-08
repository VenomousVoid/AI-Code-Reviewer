import {
  ACTIVE_REVIEW_STATUSES,
  USER_CANCELLED_ERROR_CODE,
  type FindingDto,
  type ReviewDetailDto,
  type ReviewStage,
  type ReviewStatus,
  type Severity,
} from '@shared/schemas.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import * as React from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { EmptyState, ErrorState } from '@/components/StateViews';
import {
  FindingPublishLabel,
  PublishStatusLabel,
  ReviewStatusLabel,
  SeverityLabel,
} from '@/components/StatusBadge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { cn, shortSha } from '@/lib/utils';

const PIPELINE_STEPS: Array<{ key: ReviewStatus; label: string }> = [
  { key: 'QUEUED', label: 'Queued' },
  { key: 'FETCHING', label: 'Fetching' },
  { key: 'ANALYZING', label: 'Analyzing' },
  { key: 'VALIDATING', label: 'Validating' },
  { key: 'PUBLISHING', label: 'Publishing' },
  { key: 'COMPLETED', label: 'Completed' },
];

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low'];

export function getStepState(
  stepIndex: number,
  status: ReviewStatus,
  failedStage: ReviewStage | null,
): 'done' | 'active' | 'pending' | 'failed' {
  if (status === 'COMPLETED' || status === 'PARTIALLY_COMPLETED') {
    return 'done';
  }
  if (status === 'FAILED') {
    const failedIndex = PIPELINE_STEPS.findIndex((step) => step.key === failedStage);
    if (failedIndex === -1) return 'pending';
    if (stepIndex < failedIndex) return 'done';
    return stepIndex === failedIndex ? 'failed' : 'pending';
  }
  if (status === 'SUPERSEDED') {
    return 'pending';
  }
  const activeIdx = PIPELINE_STEPS.findIndex((s) => s.key === status);
  if (activeIdx === -1) return 'pending';
  if (stepIndex < activeIdx) return 'done';
  if (stepIndex === activeIdx) return 'active';
  return 'pending';
}

export function getReviewErrorNotice(
  status: ReviewStatus,
  attempts: number,
): 'failed' | 'retrying' | null {
  if (status === 'FAILED') return 'failed';
  if (status === 'QUEUED' && attempts > 0) return 'retrying';
  return null;
}

export function shouldShowRetryButton(
  review: Pick<ReviewDetailDto, 'status' | 'canRetry'>,
): boolean {
  return (
    review.canRetry &&
    (review.status === 'FAILED' || review.status === 'PARTIALLY_COMPLETED')
  );
}

export function shouldShowPublishButton(review: ReviewDetailDto): boolean {
  return review.canPublish === true;
}

function shouldShowPublishAdminNotice(review: ReviewDetailDto): boolean {
  return (
    review.isRepositoryAdmin === false &&
    (review.status === 'COMPLETED' || review.status === 'PARTIALLY_COMPLETED') &&
    (review.publishStatus === 'DISABLED' || review.publishStatus === 'FAILED') &&
    review.findings.some((finding) => finding.publishedAt === null)
  );
}

export function formatRetryCountdown(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(safeSeconds / 60)).padStart(2, '0')}:${String(
    safeSeconds % 60,
  ).padStart(2, '0')}`;
}

function groupFindings(findings: FindingDto[]) {
  const bySeverity = new Map<Severity, Map<string, FindingDto[]>>();
  for (const sev of SEVERITY_ORDER) {
    bySeverity.set(sev, new Map());
  }
  for (const f of findings) {
    const fileMap = bySeverity.get(f.severity)!;
    const list = fileMap.get(f.path) ?? [];
    list.push(f);
    fileMap.set(f.path, list);
  }
  return SEVERITY_ORDER.map((severity) => ({
    severity,
    files: Array.from(bySeverity.get(severity)!.entries()),
  })).filter((group) => group.files.length > 0);
}

interface ReviewDetailViewProps {
  review?: ReviewDetailDto;
  isLoading: boolean;
  errorMessage?: string | null;
  onRetryFetch: () => void;
  onRetryJob: () => void;
  retryingJob?: boolean;
  onCancelJob: () => void;
  cancellingJob?: boolean;
  onPublishJob?: () => void;
  publishingJob?: boolean;
  backHref?: string;
}

function RetryNotice({ review }: { review: ReviewDetailDto }) {
  const [now, setNow] = React.useState<number | null>(null);

  React.useEffect(() => {
    const update = () => setNow(Date.now());
    const initialUpdate = setTimeout(update, 0);
    const interval = setInterval(update, 1000);
    return () => {
      clearTimeout(initialUpdate);
      clearInterval(interval);
    };
  }, [review.nextRunAt]);

  const remainingSeconds =
    now === null
      ? null
      : Math.max(0, Math.ceil((Date.parse(review.nextRunAt) - now) / 1000));
  const countdown =
    remainingSeconds === null
      ? '--:--'
      : formatRetryCountdown(remainingSeconds);

  return (
    <Card className="border-danger/40 bg-surface">
      <CardContent className="flex items-start gap-3 pt-4 pb-4">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-text-muted" strokeWidth={1.75} />
        <p role="status" aria-live="polite" className="text-[14px] text-text">
          Attempt {review.attempts} of {review.maxAttempts} failed
          {review.errorMessage ? `: ${review.errorMessage}.` : '.'}{' '}
          {remainingSeconds === 0
            ? 'Retrying now...'
            : `Retrying automatically in ${countdown}.`}
        </p>
      </CardContent>
    </Card>
  );
}

export function ReviewDetailView({
  review,
  isLoading,
  errorMessage,
  onRetryFetch,
  onRetryJob,
  retryingJob = false,
  onCancelJob,
  cancellingJob = false,
  onPublishJob = () => {},
  publishingJob = false,
  backHref = '/dashboard',
}: ReviewDetailViewProps) {
  const [publishDialogOpen, setPublishDialogOpen] = React.useState(false);

  if (errorMessage) {
    return <ErrorState message={errorMessage} onRetry={onRetryFetch} />;
  }

  if (isLoading || !review) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-6 w-40" />
        <Card>
          <CardContent className="space-y-4 pt-5">
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-12 w-full" />
          </CardContent>
        </Card>
      </div>
    );
  }

  const grouped = groupFindings(review.findings);
  const errorNotice = getReviewErrorNotice(review.status, review.attempts);
  const unpublishedCount = review.findings.filter((finding) => !finding.publishedAt).length;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={backHref}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
        >
          <ArrowLeft className="h-4 w-4" strokeWidth={1.75} />
          <span>Back to dashboard</span>
        </Link>
      </div>

      {/* Header Summary Card */}
      <Card>
        <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-text-muted">
              <span className="font-mono text-text">{review.repositoryFullName}</span>
              <span aria-hidden="true">/</span>
              <span className="font-mono tabular-nums">#{review.prNumber}</span>
              <span aria-hidden="true">/</span>
              <span className="font-mono">{shortSha(review.headSha)}</span>
            </div>
            <CardTitle className="text-[18px] leading-snug">{review.prTitle}</CardTitle>
            <div className="flex flex-wrap items-center gap-4 pt-1">
              <ReviewStatusLabel status={review.status} />
              <PublishStatusLabel
                status={review.publishStatus}
                hasUnpublishedFindings={unpublishedCount > 0}
              />
              {review.githubReviewId ? (
                <span className="font-mono text-[12px] text-text-muted">
                  GitHub review #{review.githubReviewId}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {ACTIVE_REVIEW_STATUSES.has(review.status) ? (
              <Button
                variant="danger"
                size="sm"
                onClick={onCancelJob}
                disabled={cancellingJob}
              >
                <Ban className="h-4 w-4" strokeWidth={1.75} />
                <span>{cancellingJob ? 'Cancelling...' : 'Cancel Review'}</span>
              </Button>
            ) : null}
            {shouldShowRetryButton(review) ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={onRetryJob}
                disabled={retryingJob}
              >
                <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
                <span>{retryingJob ? 'Retrying...' : 'Retry'}</span>
              </Button>
            ) : null}
            {shouldShowPublishButton(review) ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => setPublishDialogOpen(true)}
                disabled={publishingJob}
              >
                {publishingJob ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                ) : null}
                <span>
                  {publishingJob
                    ? 'Publishing...'
                    : `Publish ${unpublishedCount} comment${unpublishedCount === 1 ? '' : 's'} to GitHub`}
                </span>
              </Button>
            ) : shouldShowPublishAdminNotice(review) ? (
              <span className="text-[13px] text-text-muted">
                Only repository admins can publish comments
              </span>
            ) : null}
            <a
              href={review.prUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}
            >
              <span>View on GitHub</span>
              <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
            </a>
          </div>
        </CardHeader>

        {/* Status Stepper */}
        <CardContent className="border-t border-border pt-5">
          <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {PIPELINE_STEPS.map((step, index) => {
              const state = getStepState(index, review.status, review.failedStage);
              return (
                <li
                  key={step.key}
                  className={cn(
                    'flex items-center gap-2 rounded-lg border px-3 py-2 text-[13px]',
                    state === 'active'
                      ? 'border-primary text-primary'
                      : state === 'done'
                        ? 'border-border text-text'
                        : state === 'failed'
                          ? 'border-danger/50 text-danger'
                          : 'border-border text-text-muted',
                  )}
                >
                  {state === 'done' ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success" strokeWidth={1.75} />
                  ) : state === 'failed' ? (
                    <XCircle className="h-4 w-4 shrink-0 text-danger" strokeWidth={1.75} />
                  ) : (
                    <span className="font-mono text-[12px] tabular-nums">
                      {index + 1}.
                    </span>
                  )}
                  <span className="truncate font-medium">
                    {state === 'failed' ? `${step.label} failed` : step.label}
                  </span>
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>

      <Dialog open={publishDialogOpen} onOpenChange={setPublishDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publish comments to GitHub?</DialogTitle>
            <DialogDescription>
              Publish {unpublishedCount} comment{unpublishedCount === 1 ? '' : 's'} to
              pull request #{review.prNumber} in {review.repositoryFullName}. They will be
              visible to everyone on this pull request.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setPublishDialogOpen(false)} disabled={publishingJob}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={onPublishJob}
              disabled={publishingJob}
            >
              {publishingJob ? <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} /> : null}
              <span>{publishingJob ? 'Publishing...' : 'Publish'}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Error Message */}
      {errorNotice === 'failed' && review.errorMessage ? (
        <Card className="border-danger/50">
          <CardContent className="flex items-start gap-3 pt-5">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" strokeWidth={1.75} />
            <div className="space-y-1">
              <p className="font-medium text-danger">
                Review failed{review.errorCode ? ` (${review.errorCode})` : ''}
              </p>
              <p className="text-[14px] text-text">{review.errorMessage}</p>
            </div>
          </CardContent>
        </Card>
      ) : null}
      {errorNotice === 'retrying' ? (
        <RetryNotice review={review} />
      ) : null}

      {/* Coverage, Counts, Unresolved & Context Snippet References */}
      {review.coverage ? (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              {review.status === 'PARTIALLY_COMPLETED' ? (
                <AlertTriangle className="h-4 w-4 text-text" strokeWidth={1.75} />
              ) : null}
              <CardTitle>
                {review.status === 'PARTIALLY_COMPLETED'
                  ? 'Partial review coverage & context'
                  : 'Review coverage & context'}
              </CardTitle>
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            {(review.coverage.filesAnalyzed !== undefined ||
              review.coverage.sourceFilesLoaded !== undefined ||
              review.coverage.contextChars !== undefined ||
              review.coverage.tokenEstimate !== undefined) && (
              <dl className="grid grid-cols-2 gap-4 border-b border-border pb-4 sm:grid-cols-4">
                <div>
                  <dt className="text-[12px] text-text-muted">Changed TS/JS analyzed</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {review.coverage.filesAnalyzed ?? 0}
                    {review.coverage.changedTsJsFiles !== undefined
                      ? ` / ${review.coverage.changedTsJsFiles}`
                      : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-text-muted">Source files loaded</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {review.coverage.sourceFilesLoaded ?? 0}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-text-muted">Context size</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {(review.coverage.contextChars ?? 0).toLocaleString()} chars
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-text-muted">Estimated tokens</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {(review.coverage.tokenEstimate ?? 0).toLocaleString()}
                  </dd>
                </div>
              </dl>
            )}

            {review.metrics &&
            (review.metrics.acceptedCount !== undefined ||
              review.metrics.rejectedCount !== undefined ||
              review.metrics.totalTokens !== undefined ||
              review.metrics.latencyMs !== undefined) ? (
              <dl className="grid grid-cols-2 gap-4 border-b border-border pb-4 sm:grid-cols-5">
                <div>
                  <dt className="text-[12px] text-text-muted">Accepted findings</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {review.metrics.acceptedCount ?? 0}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-text-muted">Rejected / filtered</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {review.metrics.rejectedCount ?? 0}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-text-muted">LLM tokens</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {(review.metrics.totalTokens ?? 0).toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-text-muted">LLM latency</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {review.metrics.latencyMs !== undefined
                      ? `${(review.metrics.latencyMs / 1000).toFixed(2)}s`
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[12px] text-text-muted">Requests / retries</dt>
                  <dd className="mt-1 font-mono text-[16px] font-semibold tabular-nums text-text">
                    {review.metrics.requestCount ?? 0} / {review.metrics.retryCount ?? 0}
                  </dd>
                </div>
              </dl>
            ) : null}

            {review.coverage.notes.length > 0 ? (
              <div>
                <p className="mb-2 text-[12px] font-medium text-text-muted">
                  Coverage notes
                </p>
                <ul className="list-disc space-y-1 pl-5 text-[14px] text-text-muted">
                  {review.coverage.notes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {review.coverage.unresolved && review.coverage.unresolved.length > 0 ? (
              <div>
                <p className="mb-2 text-[12px] font-medium text-text-muted">
                  Unresolved references ({review.coverage.unresolved.length})
                </p>
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-border text-text-muted">
                        <th className="px-3 py-2 font-medium">File</th>
                        <th className="px-3 py-2 font-medium">Specifier</th>
                        <th className="px-3 py-2 font-medium">Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {review.coverage.unresolved.map((item, idx) => (
                        <tr
                          key={`${item.path}-${item.specifier}-${idx}`}
                          className="border-b border-border last:border-b-0"
                        >
                          <td className="px-3 py-2 font-mono text-text">
                            {item.path}
                          </td>
                          <td className="px-3 py-2 font-mono text-text-muted">
                            {item.specifier}
                          </td>
                          <td className="px-3 py-2 text-text-muted">{item.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {review.coverage.snippets && review.coverage.snippets.length > 0 ? (
              <div>
                <p className="mb-2 text-[12px] font-medium text-text-muted">
                  Context snippet references ({review.coverage.snippets.length})
                </p>
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full border-collapse text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-border text-text-muted">
                        <th className="px-3 py-2 font-medium">File &amp; lines</th>
                        <th className="px-3 py-2 font-medium">Symbol</th>
                        <th className="px-3 py-2 font-medium">Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {review.coverage.snippets.map((snippet, idx) => (
                        <tr
                          key={`${snippet.path}-${snippet.startLine}-${snippet.endLine}-${snippet.reason}-${idx}`}
                          className="border-b border-border last:border-b-0"
                        >
                          <td className="px-3 py-2 font-mono tabular-nums text-text">
                            {snippet.path}:{snippet.startLine}
                            {snippet.endLine !== snippet.startLine
                              ? `-${snippet.endLine}`
                              : ''}
                          </td>
                          <td className="px-3 py-2 font-mono text-text-muted">
                            {snippet.symbol ?? '—'}
                          </td>
                          <td className="px-3 py-2 font-mono text-text-muted">
                            {snippet.reason}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/* Findings */}
      <div className="space-y-4">
        <h2 className="text-[16px] font-semibold text-text">
          Findings ({review.findings.length})
        </h2>

        {grouped.length === 0 ? (
          review.status === 'QUEUED' && review.attempts > 0 ? (
            <EmptyState
              title="Retry scheduled"
              description="The review will continue automatically when the retry starts."
            />
          ) : ACTIVE_REVIEW_STATUSES.has(review.status) ? (
            <EmptyState
              title="Analysis in progress"
              description="Validated findings will appear here once context extraction, Gemini review, and validation complete."
            />
          ) : review.status === 'FAILED' ? (
            <EmptyState
              title="Review did not complete"
              description="Findings could not be produced because the review failed before completion."
            />
          ) : review.status === 'SUPERSEDED' ? (
            <EmptyState
              title="Review superseded"
              description="A newer commit was pushed to this pull request before this revision was completed."
            />
          ) : (
            <EmptyState
              title="No findings reported"
              description="No validated defects were found for this pull request revision."
            />
          )
        ) : (
          <div className="space-y-6">
            {grouped.map((sevGroup) => (
              <section key={sevGroup.severity} className="space-y-3">
                <SeverityLabel severity={sevGroup.severity} />

                <div className="space-y-3">
                  {sevGroup.files.map(([filePath, fileFindings]) =>
                    fileFindings.map((finding) => (
                      <Card key={finding.id}>
                        <CardHeader className="pb-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-[13px] text-text-muted">
                              {filePath}:{finding.startLine}
                              {finding.endLine !== finding.startLine
                                ? `-${finding.endLine}`
                                : ''}
                            </span>
                            <span className="text-[12px] text-text-muted">
                              Confidence: {finding.confidence}
                            </span>
                            <FindingPublishLabel published={finding.publishedAt !== null} />
                          </div>
                          <CardTitle className="pt-1">{finding.title}</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3 text-[14px]">
                          <div>
                            <p className="text-[12px] font-medium text-text-muted">
                              Explanation
                            </p>
                            <p className="mt-1 text-text">{finding.explanation}</p>
                          </div>
                          <div>
                            <p className="text-[12px] font-medium text-text-muted">
                              Why it matters
                            </p>
                            <p className="mt-1 text-text">{finding.impact}</p>
                          </div>
                          <div>
                            <p className="text-[12px] font-medium text-text-muted">
                              Suggested direction
                            </p>
                            <p className="mt-1 text-text">{finding.suggestion}</p>
                          </div>
                          {finding.evidence.length > 0 ? (
                            <div>
                              <p className="text-[12px] font-medium text-text-muted">
                                Evidence references
                              </p>
                              <ul className="mt-1 space-y-1">
                                {finding.evidence.map((ev, i) => (
                                  <li
                                    key={i}
                                    className="text-[13px] text-text-muted"
                                  >
                                    <span className="font-mono text-text">
                                      {ev.path}:{ev.startLine}-{ev.endLine}
                                    </span>{' '}
                                    — {ev.reason}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                        </CardContent>
                      </Card>
                    )),
                  )}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ReviewDetailPage() {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['review', id],
    queryFn: ({ signal }) => api.getReviewDetail(id!, signal),
    enabled: Boolean(id),
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      return status && ACTIVE_REVIEW_STATUSES.has(status) ? 5000 : false;
    },
  });

  const retryMutation = useMutation({
    mutationFn: () => api.retryReview(id!),
    onSuccess: async (updated) => {
      await queryClient.cancelQueries({ queryKey: ['review', id] });
      queryClient.setQueryData(['review', id], updated);
      toast.success('Review queued for retry.');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Unable to retry review.');
    },
  });

  const cancelMutation = useMutation({
    mutationFn: () => api.cancelReview(id!),
    onSuccess: async (updated) => {
      await queryClient.cancelQueries({ queryKey: ['review', id] });
      queryClient.setQueryData(['review', id], updated);
      toast[
        updated.status === 'FAILED' &&
        updated.errorCode === USER_CANCELLED_ERROR_CODE
          ? 'success'
          : 'info'
      ](
        updated.status === 'FAILED' &&
        updated.errorCode === USER_CANCELLED_ERROR_CODE
          ? 'Review cancelled.'
          : `Review is already ${updated.status.toLowerCase().replaceAll('_', ' ')}.`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Unable to cancel review.');
    },
  });

  const publishMutation = useMutation({
    mutationFn: () => api.publishReview(id!),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['review', id] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Comments published to GitHub.');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Unable to publish comments.');
    },
  });

  return (
    <ReviewDetailView
      review={query.data}
      isLoading={query.isLoading}
      errorMessage={query.error instanceof Error ? query.error.message : null}
      onRetryFetch={() => void query.refetch()}
      onRetryJob={() => retryMutation.mutate()}
      retryingJob={retryMutation.isPending}
      onCancelJob={() => cancelMutation.mutate()}
      cancellingJob={cancelMutation.isPending}
      onPublishJob={() => publishMutation.mutate()}
      publishingJob={publishMutation.isPending}
    />
  );
}
