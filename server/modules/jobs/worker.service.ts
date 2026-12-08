import { RequestError } from 'octokit';
import type { ReviewStage } from '@shared/schemas.ts';
import { getConfig } from '../../config.ts';
import { decryptSecret } from '../../infra/crypto.ts';
import { logger } from '../../infra/logger.ts';
import { extractSourceFilesFromTarball } from '../context-engine/archive.ts';
import { isTsJsFile, parsePullRequestDiff } from '../context-engine/diff.ts';
import { buildContextPackage } from '../context-engine/engine.ts';
import { CONTEXT_LIMITS } from '../context-engine/limits.ts';
import { toReviewCoverage } from '../context-engine/types.ts';
import { validateFindings } from '../findings/validator.ts';
import { githubAppClient, type GitHubAppClient } from '../github/github.app.ts';
import { GeminiProvider } from '../llm/gemini.provider.ts';
import { runLlmReview } from '../llm/review-runner.ts';
import { LlmProviderError, type LlmProvider } from '../llm/types.ts';
import { publishReviewJob, type PublishableFinding } from '../publishing/publisher.ts';
import { jobsRepository, type ClaimedJobRow } from './jobs.repository.ts';

export const STALE_LOCK_MS = 10 * 60 * 1000;
const RETRY_BACKOFFS_MS = [30_000, 120_000] as const;
const MAX_TIMEOUT_MS = 2_147_483_647;

export class JobExecutionError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.name = 'JobExecutionError';
    this.code = code;
    this.retryable = retryable;
  }
}

class JobCancelledError extends Error {
  constructor() {
    super('Review job was cancelled.');
    this.name = 'JobCancelledError';
  }
}

export interface ClassifiedJobError {
  code: string;
  message: string;
  retryable: boolean;
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

export function classifyJobError(
  err: unknown,
  options: { publishing?: boolean } = {},
): ClassifiedJobError {
  if (err instanceof JobExecutionError) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
    };
  }

  if (err instanceof LlmProviderError) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
    };
  }

  if (err instanceof RequestError) {
    if (err.status === 429) {
      return {
        code: 'RATE_LIMITED',
        message: 'GitHub API rate limit reached; retrying automatically.',
        retryable: true,
      };
    }
    if (err.status >= 500) {
      return {
        code: 'UPSTREAM_5XX',
        message: 'GitHub returned a temporary server error.',
        retryable: true,
      };
    }
    if (err.status === 401 || err.status === 403) {
      return {
        code: 'GITHUB_PERMISSION_ERROR',
        message: options.publishing
          ? 'GitHub App lacks permission to publish pull request reviews.'
          : 'GitHub App lacks permission to access this repository or pull request.',
        retryable: false,
      };
    }
    if (err.status === 404) {
      return {
        code: 'GITHUB_NOT_FOUND',
        message: 'Pull request or repository could not be found on GitHub.',
        retryable: false,
      };
    }
    if (err.status === 422 && options.publishing) {
      return {
        code: 'GITHUB_PUBLISH_REJECTED',
        message: 'GitHub rejected the pull request review comments. Verify the pull request diff is still current.',
        retryable: false,
      };
    }
    return {
      code: `GITHUB_HTTP_${err.status}`,
      message: 'GitHub rejected the request.',
      retryable: false,
    };
  }

  if (typeof err === 'object' && err !== null) {
    const maybeStatus =
      'status' in err ? Number((err as { status?: unknown }).status) : undefined;
    const maybeCode =
      'code' in err ? String((err as { code?: unknown }).code) : undefined;

    if (maybeStatus === 429) {
      return {
        code: 'RATE_LIMITED',
        message: 'Upstream API rate limit reached.',
        retryable: true,
      };
    }
    if (maybeStatus !== undefined && maybeStatus >= 500) {
      return {
        code: 'UPSTREAM_5XX',
        message: 'Upstream service returned a temporary server error.',
        retryable: true,
      };
    }
    if (maybeStatus === 401 || maybeStatus === 403) {
      return {
        code: 'GITHUB_PERMISSION_ERROR',
        message: options.publishing
          ? 'GitHub App lacks permission to publish pull request reviews.'
          : 'GitHub App lacks permission to access this repository or pull request.',
        retryable: false,
      };
    }
    if (maybeCode && TRANSIENT_NETWORK_CODES.has(maybeCode)) {
      return {
        code: 'NETWORK_ERROR',
        message: 'Temporary network failure while communicating with upstream services.',
        retryable: true,
      };
    }
  }

  if (err instanceof Error) {
    if (err.name === 'AbortError' || /fetch failed|network|timeout|ECONN/i.test(err.message)) {
      return {
        code: 'NETWORK_ERROR',
        message: 'Temporary network timeout while communicating with upstream services.',
        retryable: true,
      };
    }
  }

  return {
    code: 'UNEXPECTED_JOB_ERROR',
    message: 'An unexpected error occurred while processing this review.',
    retryable: false,
  };
}

function isCoverageTruncated(coverage: ClaimedJobRow['coverage']): boolean {
  if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage)) {
    return false;
  }
  return (coverage as Record<string, unknown>).truncated === true;
}

export interface WorkerDependencies {
  jobsRepo?: typeof jobsRepository;
  githubApp?: GitHubAppClient;
  llmProvider?: LlmProvider;
  encryptionKey?: string | null;
  geminiModel?: string;
  now?: () => number;
  backoffsMs?: readonly number[];
}

export function createWorker(deps: WorkerDependencies = {}) {
  const repo = deps.jobsRepo ?? jobsRepository;
  const ghApp = deps.githubApp ?? githubAppClient;
  const llmProvider = deps.llmProvider ?? new GeminiProvider();
  const now = deps.now ?? (() => Date.now());
  const backoffs = deps.backoffsMs ?? RETRY_BACKOFFS_MS;

  let draining = false;
  let pendingWake = false;
  let delayedTimer: ReturnType<typeof setTimeout> | null = null;
  let pollInterval: ReturnType<typeof setInterval> | null = null;
  const activeJobs = new Map<
    string,
    {
      controller: AbortController;
      failedStage: ReviewStage;
      stageStarted: boolean;
      timeout: ReturnType<typeof setTimeout> | null;
      rejectTimeout: (reason?: unknown) => void;
      timedOut: boolean;
    }
  >();

  function clearDelayedTimer(): void {
    if (delayedTimer) {
      clearTimeout(delayedTimer);
      delayedTimer = null;
    }
  }

  async function scheduleNextWake(): Promise<void> {
    clearDelayedTimer();
    const nextRunAt = await repo.findNextQueuedRunAt();
    if (!nextRunAt) return;

    const delayMs = Math.max(0, nextRunAt.getTime() - now());
    const clampedDelay = Math.min(delayMs, MAX_TIMEOUT_MS);
    delayedTimer = setTimeout(() => {
      delayedTimer = null;
      wake();
    }, clampedDelay);
    delayedTimer.unref?.();
  }

  async function runPublishStep(params: {
    job: ClaimedJobRow;
    installationId: bigint;
    fullName: string;
    autoPublish: boolean;
    truncated: boolean;
    findings: readonly PublishableFinding[];
  }): Promise<void> {
    const finalStatus = params.truncated ? 'PARTIALLY_COMPLETED' : 'COMPLETED';

    if (!params.autoPublish) {
      await repo.markPublishCompleted(params.job.id, {
        status: finalStatus,
        publishStatus: 'DISABLED',
        githubReviewId: null,
        publishedFingerprints: [],
        publishedAt: new Date(now()),
      });
      return;
    }

    const result = await publishReviewJob({
      jobId: params.job.id,
      installationId: params.installationId,
      fullName: params.fullName,
      prNumber: params.job.prNumber,
      headSha: params.job.headSha,
      findings: params.findings,
      githubApp: ghApp,
      beforeCreate: () => ensureActive(params.job.id),
    });

    if (result.outcome === 'SUPERSEDED') {
      await repo.markSuperseded(params.job.id);
      return;
    }

    await repo.markPublishCompleted(params.job.id, {
      status: finalStatus,
      publishStatus: result.outcome,
      githubReviewId: result.githubReviewId,
      publishedFingerprints: result.publishedFingerprints,
      publishedAt: new Date(now()),
    });
  }

  async function setStage(
    job: ClaimedJobRow,
    stage: ReviewStage,
  ): Promise<void> {
    const active = activeJobs.get(job.id);
    if (!active || !(await repo.touchStageLock(job.id, stage))) {
      throw new JobCancelledError();
    }
    if (active.stageStarted) {
      logger.info({ jobId: job.id, stage: active.failedStage }, 'Review processing stage completed');
    }
    active.failedStage = stage;
    active.stageStarted = true;
    armStageTimeout(job, active);
    logger.info({ jobId: job.id, stage }, 'Review processing stage started');
  }

  async function ensureActive(jobId: string): Promise<void> {
    if (!(await repo.isJobActive(jobId))) {
      throw new JobCancelledError();
    }
  }

  function armStageTimeout(
    job: ClaimedJobRow,
    active: {
      controller: AbortController;
      failedStage: ReviewStage;
      timeout: ReturnType<typeof setTimeout> | null;
      rejectTimeout: (reason?: unknown) => void;
      timedOut: boolean;
    },
  ): void {
    if (active.timeout) clearTimeout(active.timeout);
    active.timeout = setTimeout(() => {
      const error = new JobExecutionError(
        'WORKER_TIMEOUT',
        `Review processing exceeded the ${active.failedStage} stage timeout.`,
        false,
      );
      active.timedOut = true;
      active.controller.abort(error);
      active.rejectTimeout(error);
    }, STALE_LOCK_MS);
    active.timeout.unref?.();
  }

  async function processClaimedJob(job: ClaimedJobRow): Promise<void> {
    const active = {
      controller: new AbortController(),
      failedStage: 'FETCHING' as ReviewStage,
      stageStarted: false,
      timeout: null as ReturnType<typeof setTimeout> | null,
      timedOut: false,
      rejectTimeout: (_reason?: unknown) => {},
    };
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      active.rejectTimeout = reject;
    });
    activeJobs.set(job.id, active);
    armStageTimeout(job, active);

    try {
      await Promise.race([processClaimedJobSteps(job, active), timeoutPromise]);
    } catch (err) {
      if (await repo.isCancelled(job.id)) {
        return;
      }
      const timedOut = active.timedOut;
      const classified = timedOut
        ? {
            code: 'WORKER_TIMEOUT',
            message: `Review processing exceeded the ${active.failedStage} stage timeout.`,
            retryable: false,
          }
        : classifyJobError(err, { publishing: active.failedStage === 'PUBLISHING' });
      const failed = await repo.markFailed(job.id, {
        attempts: Math.min(job.attempts + 1, job.maxAttempts),
        errorCode: classified.code,
        errorMessage: classified.message,
        failedStage: active.failedStage,
        ...(active.failedStage === 'PUBLISHING' ? { publishStatus: 'FAILED' as const } : {}),
      });
      if (failed) {
        logger.error(
          {
            jobId: job.id,
            stage: active.failedStage,
            errorCode: classified.code,
            ...(timedOut ? { timeoutMs: STALE_LOCK_MS } : {}),
          },
          timedOut ? 'Review job timed out' : 'Review worker failed unexpectedly',
        );
      }
    } finally {
      if (active.timeout) clearTimeout(active.timeout);
      activeJobs.delete(job.id);
    }
  }

  async function processClaimedJobSteps(
    job: ClaimedJobRow,
    active: {
      controller: AbortController;
      failedStage: ReviewStage;
      stageStarted: boolean;
      timeout: ReturnType<typeof setTimeout> | null;
      rejectTimeout: (reason?: unknown) => void;
      timedOut: boolean;
    },
  ): Promise<void> {
    let inPublishingStage = false;
    try {
      logger.info({ jobId: job.id, attempt: job.attempts + 1 }, 'Review job started');
      if (job.attempts > 0) {
        logger.info({ jobId: job.id, attempt: job.attempts + 1 }, 'Review retry execution started');
      }
      const ctx = await repo.loadJobContext(job.id);
      if (!ctx) {
        throw new JobExecutionError(
          'MISSING_JOB_CONTEXT',
          'Review job context is no longer available.',
          false,
        );
      }
      await ensureActive(job.id);

      if (
        !ctx.enabled ||
        ctx.removedAt !== null ||
        ctx.installationDeletedAt !== null ||
        ctx.installationSuspendedAt !== null
      ) {
        throw new JobExecutionError(
          'REPOSITORY_DISABLED',
          'Repository or GitHub App installation is disabled or inactive.',
          false,
        );
      }

      if (!ctx.reviewOwnerId || !ctx.reviewOwnerLogin) {
        throw new JobExecutionError(
          'MISSING_REVIEW_OWNER',
          'Repository has no assigned review owner.',
          false,
        );
      }

      const ownerHasAccess = await ghApp.checkUserRepositoryAccess(
        ctx.githubInstallationId,
        ctx.fullName,
        ctx.reviewOwnerLogin,
      );
      await ensureActive(job.id);
      if (!ownerHasAccess) {
        throw new JobExecutionError(
          'REVIEW_OWNER_ACCESS_REVOKED',
          `Review owner ${ctx.reviewOwnerLogin} no longer has access to ${ctx.fullName}.`,
          false,
        );
      }

      // Publish-only retry: analysis/validation already produced stored findings
      if (job.publishStatus === 'FAILED') {
        const storedFindings = await repo.listFindingsForJob(job.id);
        await ensureActive(job.id);
        if (storedFindings.length > 0) {
          inPublishingStage = true;
          await setStage(job, 'PUBLISHING');

          if (!ctx.autoPublish) {
            const latestPr = await ghApp.getPullRequest(
              ctx.githubInstallationId,
              ctx.fullName,
              job.prNumber,
            );
            await ensureActive(job.id);
            if (latestPr.headSha !== job.headSha) {
              await repo.markSuperseded(job.id);
              return;
            }
          }

          await runPublishStep({
            job,
            installationId: ctx.githubInstallationId,
            fullName: ctx.fullName,
            autoPublish: ctx.autoPublish,
            truncated: isCoverageTruncated(job.coverage),
            findings: storedFindings,
          });
          logger.info({ jobId: job.id }, 'Review job completed');
          return;
        }
      }

      if (!ctx.reviewOwnerKey) {
        throw new JobExecutionError(
          'MISSING_GEMINI_KEY',
          'The repository review owner has not configured a Gemini API key.',
          false,
        );
      }

      const encryptionKey = deps.encryptionKey ?? getConfig().encryptionKey;
      const geminiModel = deps.geminiModel ?? getConfig().geminiModel;
      if (!encryptionKey) {
        throw new JobExecutionError(
          'SERVER_NOT_CONFIGURED',
          'Server encryption key is not configured.',
          false,
        );
      }

      let decryptedApiKey: string;
      try {
        decryptedApiKey = decryptSecret(
          {
            ciphertext: ctx.reviewOwnerKey.ciphertext,
            iv: ctx.reviewOwnerKey.iv,
            authTag: ctx.reviewOwnerKey.authTag,
          },
          {
            userId: ctx.reviewOwnerId,
            keyVersion: ctx.reviewOwnerKey.keyVersion,
            purpose: 'gemini_key',
          },
          encryptionKey,
        );
      } catch {
        throw new JobExecutionError(
          'INVALID_GEMINI_KEY',
          'The stored Gemini API key could not be decrypted. Please re-save it in Settings.',
          false,
        );
      }

      await setStage(job, 'FETCHING');

      const pr = await ghApp.getPullRequest(
        ctx.githubInstallationId,
        ctx.fullName,
        job.prNumber,
      );
      await ensureActive(job.id);

      if (pr.headSha !== job.headSha) {
        await repo.markSuperseded(job.id);
        return;
      }

      const files = await ghApp.listPullRequestFiles(
        ctx.githubInstallationId,
        ctx.fullName,
        job.prNumber,
      );
      await ensureActive(job.id);

      await setStage(job, 'ANALYZING');

      const hasTsJsChanges = files.some((file) => isTsJsFile(file.filename));
      let archiveResult:
        | Awaited<ReturnType<typeof extractSourceFilesFromTarball>>
        | null = null;

      if (hasTsJsChanges) {
        const tarball = await ghApp.downloadTarball(
          ctx.githubInstallationId,
          ctx.fullName,
          job.headSha,
          CONTEXT_LIMITS.MAX_ARCHIVE_BYTES,
        );
        await ensureActive(job.id);

        if (tarball.exceededLimit) {
          const limitMb = Math.round(
            CONTEXT_LIMITS.MAX_ARCHIVE_BYTES / (1024 * 1024),
          );
          archiveResult = {
            files: new Map(),
            sourceFilesLoaded: 0,
            totalSourceBytes: 0,
            skippedLargeFiles: [],
            truncated: true,
            notes: [
              `Compressed repository archive exceeded the ${limitMb} MB limit; source tarball skipped.`,
            ],
          };
        } else if (tarball.data.byteLength > 0) {
          archiveResult = await extractSourceFilesFromTarball(tarball.data, {
            stripTopLevelDir: true,
          });
        }
      }

      const contextPkg = buildContextPackage({
        prFiles: files,
        sourceFiles: archiveResult?.files ?? new Map(),
        archiveTruncated: archiveResult?.truncated ?? false,
        archiveNotes: archiveResult?.notes ?? [],
        skippedLargeFiles: archiveResult?.skippedLargeFiles ?? [],
      });

      if (contextPkg.filesAnalyzed === 0) {
        const coverage = toReviewCoverage(contextPkg, [
          'No TypeScript or JavaScript files changed; skipped LLM review.',
        ]);

        await repo.markCompleted(job.id, {
          prTitle: pr.title,
          prUrl: pr.htmlUrl,
          baseSha: pr.baseSha,
          status: contextPkg.truncated ? 'PARTIALLY_COMPLETED' : 'COMPLETED',
          publishStatus: ctx.autoPublish ? 'NOTHING_TO_PUBLISH' : 'DISABLED',
          coverage,
          findings: [],
          metrics: {
            changedFiles: files.length,
            filesAnalyzed: 0,
            contextChars: contextPkg.contextChars,
            tokenEstimate: contextPkg.tokenEstimate,
            acceptedCount: 0,
            rejectedCount: 0,
            totalTokens: 0,
            latencyMs: 0,
            requestCount: 0,
            retryCount: job.attempts,
          },
        });
        logger.info(
          { jobId: job.id, stage: active.failedStage },
          'Review processing stage completed',
        );
        logger.info({ jobId: job.id }, 'Review job completed');
        return;
      }

      const llmResult = await runLlmReview({
        provider: llmProvider,
        apiKey: decryptedApiKey,
        model: geminiModel,
        pr,
        contextPackage: contextPkg,
        now,
        signal: active.controller.signal,
      });

      await ensureActive(job.id);
      await setStage(job, 'VALIDATING');

      const parsedDiff = parsePullRequestDiff(files);
      const validation = validateFindings({
        rawFindings: llmResult.rawFindings,
        changedFiles: parsedDiff.changedFiles,
        contextPackage: contextPkg,
        sourceFiles: archiveResult?.files,
      });

      const coverage = toReviewCoverage(contextPkg);
      const metrics = {
        changedFiles: files.length,
        filesAnalyzed: contextPkg.filesAnalyzed,
        contextChars: contextPkg.contextChars,
        tokenEstimate: contextPkg.tokenEstimate,
        acceptedCount: validation.acceptedCount,
        rejectedCount: validation.rejectedCount,
        totalTokens: llmResult.totalTokens,
        latencyMs: llmResult.latencyMs,
        requestCount: llmResult.requestCount,
        retryCount: job.attempts,
      };

      if (!ctx.autoPublish || validation.acceptedCount === 0) {
        await repo.markCompleted(job.id, {
          prTitle: pr.title,
          prUrl: pr.htmlUrl,
          baseSha: pr.baseSha,
          status: contextPkg.truncated ? 'PARTIALLY_COMPLETED' : 'COMPLETED',
          publishStatus: !ctx.autoPublish ? 'DISABLED' : 'NOTHING_TO_PUBLISH',
          coverage,
          findings: validation.accepted,
          metrics,
        });
        logger.info(
          { jobId: job.id, stage: active.failedStage },
          'Review processing stage completed',
        );
        logger.info({ jobId: job.id }, 'Review job completed');
        return;
      }

      await repo.saveValidatedAnalysis(job.id, {
        prTitle: pr.title,
        prUrl: pr.htmlUrl,
        baseSha: pr.baseSha,
        coverage,
        metrics,
        findings: validation.accepted,
      });

      inPublishingStage = true;
      await setStage(job, 'PUBLISHING');
      await runPublishStep({
        job,
        installationId: ctx.githubInstallationId,
        fullName: ctx.fullName,
        autoPublish: ctx.autoPublish,
        truncated: contextPkg.truncated,
        findings: validation.accepted.map((f) => ({ ...f, publishedAt: null })),
      });
      logger.info({ jobId: job.id }, 'Review job completed');
    } catch (err) {
      if (active.timedOut) return;
      if (!(await repo.isJobActive(job.id))) {
        if (await repo.isCancelled(job.id)) {
          logger.info({ jobId: job.id }, 'Cancelled review processing stopped');
        }
        return;
      }

      const classified = classifyJobError(err, { publishing: inPublishingStage });
      const nextAttempts = job.attempts + 1;
      const publishStatus = inPublishingStage ? 'FAILED' : undefined;

      if (classified.retryable && nextAttempts < job.maxAttempts) {
        const backoffIndex = Math.min(nextAttempts - 1, backoffs.length - 1);
        const backoffMs = backoffs[backoffIndex] ?? 30_000;
        const nextRunAt = new Date(now() + backoffMs);

        const scheduled = await repo.scheduleRetry(job.id, {
          attempts: nextAttempts,
          nextRunAt,
          errorCode: classified.code,
          errorMessage: classified.message,
          failedStage: active.failedStage,
          publishStatus,
        });
        if (scheduled) {
          logger.warn(
            {
              jobId: job.id,
              attempts: nextAttempts,
              nextRunAt,
              errorCode: classified.code,
              inPublishingStage,
            },
            'Scheduled review job retry',
          );
        }
      } else {
        const failed = await repo.markFailed(job.id, {
          attempts: nextAttempts,
          errorCode: classified.code,
          errorMessage: classified.message,
          failedStage: active.failedStage,
          publishStatus,
        });
        if (failed) {
          logger.error(
            {
              jobId: job.id,
              attempts: nextAttempts,
              errorCode: classified.code,
              inPublishingStage,
            },
            'Review job failed',
          );
        }
      }
    }
  }

  async function drainQueue(): Promise<void> {
    if (draining) {
      pendingWake = true;
      return;
    }

    draining = true;
    clearDelayedTimer();

    try {
      do {
        pendingWake = false;
        const staleBefore = new Date(now() - STALE_LOCK_MS);
        const recovered = await repo.recoverStaleJobs(staleBefore);
        if (recovered > 0) {
          logger.error({ count: recovered }, 'Failed stale locked review jobs');
        }

        while (true) {
          const job = await repo.claimNextJob();
          if (!job) break;
          await processClaimedJob(job);
        }
      } while (pendingWake);

      await scheduleNextWake();
    } finally {
      draining = false;
    }
  }

  function wake(): void {
    void drainQueue().catch((err) => {
      logger.error({ err }, 'Worker drain failed');
    });
  }

  function startPolling(intervalMs = 15_000): void {
    if (pollInterval) return;
    wake();
    pollInterval = setInterval(() => {
      wake();
    }, intervalMs);
    pollInterval.unref?.();
  }

  function stop(): void {
    clearDelayedTimer();
    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }
  }

  function cancel(jobId: string): void {
    const active = activeJobs.get(jobId);
    active?.controller.abort(new JobCancelledError());
    active?.rejectTimeout(new JobCancelledError());
    clearDelayedTimer();
    wake();
  }

  return {
    drainQueue,
    wake,
    startPolling,
    cancel,
    stop,
  };
}

export const worker = createWorker();

export function wakeInProcessWorker(configured: boolean): void {
  if (configured) {
    worker.wake();
  }
}
