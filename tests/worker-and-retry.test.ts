import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { RequestError } from 'octokit';
import { describe, expect, it, vi } from 'vitest';
import type { ReviewStage } from '@shared/schemas.ts';
import { encryptSecret } from '../server/infra/crypto.ts';
import { AppError } from '../server/infra/errors.ts';
import type { ValidatedFinding } from '../server/modules/findings/validator.ts';
import type { GitHubAppClient } from '../server/modules/github/github.app.ts';
import type {
  ClaimedJobRow,
  JobContextRecord,
  jobsRepository,
} from '../server/modules/jobs/jobs.repository.ts';
import { STALE_LOCK_MS, createWorker } from '../server/modules/jobs/worker.service.ts';
import type { TarballDownloadResult } from '../server/modules/github/github.app.ts';
import type { LlmProvider } from '../server/modules/llm/types.ts';
import { MockProvider } from '../server/modules/llm/mock.provider.ts';
import { reviewsRepository } from '../server/modules/reviews/reviews.repository.ts';
import { createReviewsService } from '../server/modules/reviews/reviews.service.ts';

const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

function buildInMemoryTarGz(entries: Record<string, string>): Uint8Array {
  const blocks: Buffer[] = [];
  for (const [entryPath, content] of Object.entries(entries)) {
    const body = Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entryPath, 0, Math.min(entryPath.length, 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
    header.fill(' ', 148, 156, 'ascii');
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');

    let checksum = 0;
    for (let i = 0; i < 512; i++) {
      checksum += header[i];
    }
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(header);

    if (body.length > 0) {
      const paddedLen = Math.ceil(body.length / 512) * 512;
      const bodyBlock = Buffer.alloc(paddedLen, 0);
      body.copy(bodyBlock);
      blocks.push(bodyBlock);
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

interface InMemoryJob extends ClaimedJobRow {
  context?: JobContextRecord;
  savedFindings?: ValidatedFinding[];
}

function createInMemoryJobsRepo(initialJobs: InMemoryJob[], clock: () => number) {
  const jobs = initialJobs;
  const setFailedStage = (job: InMemoryJob, failedStage: ReviewStage | null) => {
    const metrics =
      job.metrics && typeof job.metrics === 'object' && !Array.isArray(job.metrics)
        ? { ...job.metrics }
        : {};
    if (failedStage === null) {
      delete metrics.failedStage;
    } else {
      metrics.failedStage = failedStage;
    }
    job.metrics = metrics;
  };

  const repo: typeof jobsRepository = {
    async recoverStaleJobs(staleBefore: Date) {
      let recovered = 0;
      for (const job of jobs) {
        if (
          ['FETCHING', 'ANALYZING', 'VALIDATING', 'PUBLISHING'].includes(job.status) &&
          job.lockedAt &&
          job.lockedAt.getTime() < staleBefore.getTime()
        ) {
          setFailedStage(job, job.status as ReviewStage);
          job.status = 'FAILED';
          job.errorCode = 'WORKER_TIMEOUT';
          job.errorMessage = 'Review processing stopped responding and exceeded the worker lock timeout.';
          job.lockedAt = null;
          recovered++;
        }
      }
      return recovered;
    },

    async claimNextJob() {
      const candidate = jobs
        .filter((j) => j.status === 'QUEUED' && j.nextRunAt.getTime() <= clock())
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];

      if (!candidate) return null;
      candidate.status = 'FETCHING';
      candidate.lockedAt = new Date(clock());
      setFailedStage(candidate, null);
      candidate.errorCode = null;
      candidate.errorMessage = null;
      return { ...candidate };
    },

    async findNextQueuedRunAt() {
      const queued = jobs
        .filter((j) => j.status === 'QUEUED')
        .sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime())[0];
      return queued?.nextRunAt ?? null;
    },

    async loadJobContext(jobId: string) {
      return jobs.find((j) => j.id === jobId)?.context ?? null;
    },

    async isJobActive(jobId: string) {
      return ['FETCHING', 'ANALYZING', 'VALIDATING', 'PUBLISHING'].includes(
        jobs.find((j) => j.id === jobId)?.status ?? '',
      );
    },

    async isCancelled(jobId: string) {
      const job = jobs.find((j) => j.id === jobId);
      return job?.errorCode === 'USER_CANCELLED';
    },

    async touchStageLock(jobId, status) {
      const job = jobs.find((j) => j.id === jobId);
      const active = Boolean(
        job &&
          ['FETCHING', 'ANALYZING', 'VALIDATING', 'PUBLISHING'].includes(
            job.status,
          ),
      );
      if (job && active) {
        job.status = status;
        job.lockedAt = new Date(clock());
      }
      return active;
    },

    async markSuperseded(jobId) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.status = 'SUPERSEDED';
        job.lockedAt = null;
      }
    },

    async listFindingsForJob(jobId) {
      const job = jobs.find((j) => j.id === jobId);
      return (job?.savedFindings ?? []).map((f) => ({
        fingerprint: f.fingerprint,
        severity: f.severity,
        confidence: f.confidence,
        title: f.title,
        explanation: f.explanation,
        impact: f.impact,
        suggestion: f.suggestion,
        path: f.path,
        startLine: f.startLine,
        endLine: f.endLine,
        evidence: f.evidence,
        publishedAt: null,
      }));
    },

    async saveValidatedAnalysis(jobId, input) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.prTitle = input.prTitle;
        job.prUrl = input.prUrl;
        job.baseSha = input.baseSha;
        job.coverage = input.coverage as ClaimedJobRow['coverage'];
        job.metrics = input.metrics as ClaimedJobRow['metrics'];
        job.savedFindings = [...input.findings];
        job.status = 'PUBLISHING';
        job.publishStatus = 'PENDING';
        job.lockedAt = new Date(clock());
      }
    },

    async markPublishCompleted(jobId, input) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.status = input.status;
        job.publishStatus = input.publishStatus;
        if (input.githubReviewId !== null) {
          job.githubReviewId = input.githubReviewId;
        }
        job.lockedAt = null;
        job.errorCode = null;
        job.errorMessage = null;
        setFailedStage(job, null);
      }
    },

    async markCompleted(jobId, input) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.status = input.status ?? 'COMPLETED';
        job.publishStatus = input.publishStatus;
        job.prTitle = input.prTitle;
        job.prUrl = input.prUrl;
        job.baseSha = input.baseSha;
        job.coverage = input.coverage as ClaimedJobRow['coverage'];
        job.metrics = input.metrics as ClaimedJobRow['metrics'];
        job.savedFindings = input.findings ? [...input.findings] : [];
        job.lockedAt = null;
        job.errorCode = null;
        job.errorMessage = null;
        setFailedStage(job, null);
      }
    },

    async scheduleRetry(jobId, input) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.status = 'QUEUED';
        job.attempts = input.attempts;
        job.nextRunAt = input.nextRunAt;
        job.lockedAt = null;
        job.errorCode = input.errorCode;
        job.errorMessage = input.errorMessage;
        setFailedStage(job, input.failedStage);
      }
      return Boolean(job);
    },

    async markFailed(jobId, input) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.status = 'FAILED';
        job.attempts = input.attempts;
        job.lockedAt = null;
        job.errorCode = input.errorCode;
        job.errorMessage = input.errorMessage;
        setFailedStage(job, input.failedStage);
      }
      return Boolean(job);
    },
  };

  return { jobs, repo };
}

function makeJob(overrides: Partial<InMemoryJob> = {}): InMemoryJob {
  const created = new Date(1_700_000_000_000);
  const encryptedOwnerKey = encryptSecret(
    'owner-gemini-key-9999',
    { userId: 'user_1', keyVersion: 1, purpose: 'gemini_key' },
    TEST_ENCRYPTION_KEY,
  );
  return {
    id: 'job_1',
    repositoryId: 'repo_1',
    prNumber: 12,
    prTitle: 'Add webhook handler',
    prUrl: 'https://github.com/acme/repo/pull/12',
    headSha: 'head_abc',
    baseSha: 'base_000',
    status: 'QUEUED',
    publishStatus: 'PENDING',
    attempts: 0,
    maxAttempts: 3,
    nextRunAt: created,
    lockedAt: null,
    errorCode: null,
    errorMessage: null,
    githubReviewId: null,
    metrics: {},
    coverage: {},
    createdAt: created,
    updatedAt: created,
    context: {
      jobId: 'job_1',
      repositoryId: 'repo_1',
      fullName: 'acme/repo',
      enabled: true,
      autoPublish: true,
      removedAt: null,
      installationId: 'inst_1',
      githubInstallationId: 5001n,
      installationSuspendedAt: null,
      installationDeletedAt: null,
      reviewOwnerId: 'user_1',
      reviewOwnerLogin: 'alice',
      reviewOwnerKey: {
        ...encryptedOwnerKey,
        keyVersion: 1,
      },
    },
    ...overrides,
  };
}

describe('worker job lifecycle', () => {
  it('clears previous failure metadata when the retried job is claimed', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob({
      status: 'QUEUED',
      errorCode: 'USER_CANCELLED',
      errorMessage: 'Cancelled by user',
      metrics: { failedStage: 'ANALYZING' },
    });
    const { repo } = createInMemoryJobsRepo([job], () => nowMs);

    const claimed = await repo.claimNextJob();

    expect(claimed?.status).toBe('FETCHING');
    expect(claimed?.errorCode).toBeNull();
    expect(claimed?.errorMessage).toBeNull();
    expect(claimed?.metrics).not.toHaveProperty('failedStage');
  });

  it('fails a claimed job when its context is unavailable', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob({ context: undefined });
    const { jobs, repo } = createInMemoryJobsRepo([job], () => nowMs);
    const worker = createWorker({ jobsRepo: repo, now: () => nowMs });

    await worker.drainQueue();
    worker.stop();

    expect(jobs[0]).toMatchObject({
      status: 'FAILED',
      errorCode: 'MISSING_JOB_CONTEXT',
      errorMessage: 'Review job context is no longer available.',
      lockedAt: null,
      metrics: { failedStage: 'FETCHING' },
    });
  });

  it('fetches PR metadata, diff files, and tarball, storing only snippet references and counts', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob();
    const { jobs, repo } = createInMemoryJobsRepo([job], () => nowMs);

    const tarball = buildInMemoryTarGz({
      'acme-repo-head_abc/src/index.ts': [
        'export function sum(a: number, b: number) {',
        '  return a + b;',
        '}',
      ].join('\n'),
    });

    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'head_abc',
          baseSha: 'base_123',
          title: 'Updated PR title',
          htmlUrl: 'https://github.com/acme/repo/pull/12',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return [
          {
            filename: 'src/index.ts',
            status: 'modified',
            additions: 1,
            deletions: 1,
            changes: 2,
            patch: '@@ -1,3 +1,3 @@\n export function sum(a: number, b: number) {\n-  return a;\n+  return a + b;\n }',
          },
        ];
      },
      async downloadTarball() {
        return { data: tarball, exceededLimit: false };
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      async createPullRequestReview() {
        return { id: 1 };
      },
    };

    const mockLlm = MockProvider.fromSequence([
      {
        text: JSON.stringify({ findings: [] }),
        totalTokens: 320,
      },
    ]);

    const worker = createWorker({
      jobsRepo: repo,
      githubApp: ghApp,
      llmProvider: mockLlm,
      encryptionKey: TEST_ENCRYPTION_KEY,
      geminiModel: 'gemini-3.8-flash',
      now: () => nowMs,
    });

    await worker.drainQueue();
    worker.stop();

    expect(jobs[0].status).toBe('COMPLETED');
    expect(jobs[0].publishStatus).toBe('NOTHING_TO_PUBLISH');
    expect(jobs[0].prTitle).toBe('Updated PR title');
    expect(jobs[0].savedFindings).toEqual([]);
    expect(mockLlm.calls[0]?.apiKey).toBe('owner-gemini-key-9999');

    const coverage = jobs[0].coverage as Record<string, unknown>;
    expect(coverage.filesAnalyzed).toBe(1);
    expect(coverage.sourceFilesLoaded).toBe(1);
    const snippets = coverage.snippets as Array<Record<string, unknown>>;
    expect(snippets.length).toBeGreaterThanOrEqual(2);
    for (const s of snippets) {
      expect(s).not.toHaveProperty('content');
    }
  });

  it('marks job PARTIALLY_COMPLETED with coverage note when archive limit is exceeded', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob();
    const { jobs, repo } = createInMemoryJobsRepo([job], () => nowMs);

    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'head_abc',
          baseSha: 'base_123',
          title: 'Large repo PR',
          htmlUrl: 'https://github.com/acme/repo/pull/12',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return [
          {
            filename: 'src/index.ts',
            status: 'modified',
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: '@@ -1,1 +1,2 @@\n+export const x = 1;',
          },
        ];
      },
      async downloadTarball() {
        return { data: new Uint8Array(0), exceededLimit: true };
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      async createPullRequestReview() {
        return { id: 1 };
      },
    };

    const mockLlm = MockProvider.fromSequence([
      {
        text: JSON.stringify({ findings: [] }),
        totalTokens: 150,
      },
    ]);

    const worker = createWorker({
      jobsRepo: repo,
      githubApp: ghApp,
      llmProvider: mockLlm,
      encryptionKey: TEST_ENCRYPTION_KEY,
      geminiModel: 'gemini-3.8-flash',
      now: () => nowMs,
    });

    await worker.drainQueue();
    worker.stop();

    expect(jobs[0].status).toBe('PARTIALLY_COMPLETED');
    const coverage = jobs[0].coverage as { truncated?: boolean; notes?: string[] };
    expect(coverage.truncated).toBe(true);
    expect(coverage.notes?.some((n) => n.includes('25 MB limit'))).toBe(true);
  });

  it('retries transient errors with 30s then 2m backoff and fails on 3rd attempt', async () => {
    let nowMs = 1_700_000_000_000;
    const job = makeJob();
    const { jobs, repo } = createInMemoryJobsRepo([job], () => nowMs);

    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'head_abc',
          baseSha: 'base_000',
          title: 'Add webhook handler',
          htmlUrl: 'https://github.com/acme/repo/pull/12',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return [
          {
            filename: 'src/index.ts',
            status: 'modified',
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: '@@ -1,1 +1,2 @@\n+export const x = 1;',
          },
        ];
      },
      async downloadTarball() {
        if (jobs[0].attempts > 0) {
          expect(jobs[0].metrics).not.toHaveProperty('failedStage');
        }
        throw new RequestError('Service Unavailable', 503, {
          request: { method: 'GET', url: 'https://api.github.com', headers: {} },
        });
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      async createPullRequestReview() {
        return { id: 1 };
      },
    };

    const worker = createWorker({
      jobsRepo: repo,
      githubApp: ghApp,
      llmProvider: MockProvider.fromSequence([]),
      encryptionKey: TEST_ENCRYPTION_KEY,
      geminiModel: 'gemini-3.8-flash',
      now: () => nowMs,
    });

    // Attempt 1 fails -> schedules 30s backoff
    await worker.drainQueue();
    expect(jobs[0].status).toBe('QUEUED');
    expect(jobs[0].attempts).toBe(1);
    expect(jobs[0].nextRunAt.getTime()).toBe(nowMs + 30_000);
    expect(jobs[0].metrics).toHaveProperty('failedStage', 'ANALYZING');

    // Advance 30s -> Attempt 2 fails -> schedules 2m backoff
    nowMs += 30_000;
    await worker.drainQueue();
    expect(jobs[0].status).toBe('QUEUED');
    expect(jobs[0].attempts).toBe(2);
    expect(jobs[0].nextRunAt.getTime()).toBe(nowMs + 120_000);
    expect(jobs[0].metrics).toHaveProperty('failedStage', 'ANALYZING');

    // Advance 2m -> Attempt 3 fails -> marks FAILED immediately
    nowMs += 120_000;
    await worker.drainQueue();
    expect(jobs[0].status).toBe('FAILED');
    expect(jobs[0].attempts).toBe(3);
    expect(jobs[0].errorCode).toBe('UPSTREAM_5XX');
    expect(jobs[0].metrics).toHaveProperty('failedStage', 'ANALYZING');
    worker.stop();
  });

  it('fails stale locked active jobs after the worker lock timeout', async () => {
    const nowMs = 1_700_000_000_000;
    const staleJob = makeJob({
      status: 'FETCHING',
      lockedAt: new Date(nowMs - STALE_LOCK_MS - 60_000),
    });

    const { jobs, repo } = createInMemoryJobsRepo([staleJob], () => nowMs);
    const worker = createWorker({ jobsRepo: repo, now: () => nowMs });
    await worker.drainQueue();
    worker.stop();
    expect(jobs[0].status).toBe('FAILED');
    expect(jobs[0].errorCode).toBe('WORKER_TIMEOUT');
    expect(jobs[0].metrics).toHaveProperty('failedStage', 'FETCHING');
    expect(jobs[0].lockedAt).toBeNull();
  });

  it('cancels work during analysis and does not advance to validation', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob();
    const { jobs, repo } = createInMemoryJobsRepo([job], () => nowMs);
    let startDownload!: () => void;
    let finishDownload!: (result: TarballDownloadResult) => void;
    const downloadStarted = new Promise<void>((resolve) => {
      startDownload = resolve;
    });
    const pendingDownload = new Promise<TarballDownloadResult>((resolve) => {
      finishDownload = resolve;
    });
    const createPullRequestReview = vi.fn().mockResolvedValue({ id: 1 });
    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'head_abc',
          baseSha: 'base_000',
          title: 'Add webhook handler',
          htmlUrl: 'https://github.com/acme/repo/pull/12',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return [
          {
            filename: 'src/index.ts',
            status: 'modified',
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: '@@ -1,1 +1,2 @@\n+export const x = 1;',
          },
        ];
      },
      async downloadTarball() {
        startDownload();
        return pendingDownload;
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      async createPullRequestReview() {
        return createPullRequestReview();
      },
    };
    const llmProvider: LlmProvider = {
      name: 'test',
      async generateReviewJson() {
        throw new Error('LLM must not run after cancellation.');
      },
    };

    const worker = createWorker({
      jobsRepo: repo,
      githubApp: ghApp,
      llmProvider,
      encryptionKey: TEST_ENCRYPTION_KEY,
      geminiModel: 'gemini-3.8-flash',
      now: () => nowMs,
    });
    const draining = worker.drainQueue();
    await downloadStarted;
    expect(jobs[0].status).toBe('ANALYZING');
    jobs[0].status = 'FAILED';
    jobs[0].errorCode = 'USER_CANCELLED';
    jobs[0].errorMessage = 'Cancelled by user';
    worker.cancel(jobs[0].id);
    finishDownload({ data: new Uint8Array(0), exceededLimit: false });
    await draining;
    worker.stop();

    expect(jobs[0].status).toBe('FAILED');
    expect(jobs[0].errorCode).toBe('USER_CANCELLED');
    expect(jobs[0].errorMessage).toBe('Cancelled by user');
    expect(createPullRequestReview).not.toHaveBeenCalled();
  });

  it('does not execute a scheduled retry after cancellation changes the job to FAILED', async () => {
    let nowMs = 1_700_000_000_000;
    const job = makeJob({
      status: 'FAILED',
      attempts: 1,
      errorCode: 'USER_CANCELLED',
      errorMessage: 'Cancelled by user',
      nextRunAt: new Date(nowMs + 30_000),
    });
    const { repo } = createInMemoryJobsRepo([job], () => nowMs);
    const getPullRequest = vi.fn();
    const worker = createWorker({
      jobsRepo: repo,
      githubApp: { getPullRequest } as never,
      llmProvider: new MockProvider(() => {
        throw new Error('A cancelled retry must not run.');
      }),
      encryptionKey: TEST_ENCRYPTION_KEY,
      geminiModel: 'gemini-3.8-flash',
      now: () => nowMs,
    });

    nowMs += 30_000;
    await worker.drainQueue();
    worker.stop();

    expect(job.status).toBe('FAILED');
    expect(getPullRequest).not.toHaveBeenCalled();
  });

  it('marks review SUPERSEDED on retry if PR head has moved, and scopes detail by UserRepository', async () => {
    const detailBase = {
      id: 'job_failed',
      repositoryId: 'repo_1',
      repositoryFullName: 'acme/repo',
      prNumber: 12,
      prTitle: 'Add webhook handler',
      prUrl: 'https://github.com/acme/repo/pull/12',
      headSha: 'head_old',
      baseSha: 'base_000',
      status: 'FAILED' as const,
      publishStatus: 'FAILED' as const,
      findingsCount: 0,
      attempts: 3,
      maxAttempts: 3,
      nextRunAt: new Date().toISOString(),
      failedStage: null,
      errorCode: 'UPSTREAM_5XX',
      errorMessage: 'Temporary error',
      githubReviewId: null,
      coverage: null,
      metrics: null,
      findings: [],
      canRetry: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    vi.spyOn(reviewsRepository, 'findScopedById').mockImplementation(async (userId, jobId) => {
      if (userId !== 'user_a' || jobId !== 'job_failed') return null;
      return {
        detail: detailBase,
        repositoryAutoPublish: true,
        githubInstallationId: 5001n,
        repositoryFullName: 'acme/repo',
      };
    });

    const markSupersededSpy = vi
      .spyOn(reviewsRepository, 'markSuperseded')
      .mockResolvedValue({
        ...detailBase,
        status: 'SUPERSEDED',
        canRetry: false,
      });

    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'head_new',
          baseSha: 'base_000',
          title: 'Add webhook handler',
          htmlUrl: 'https://github.com/acme/repo/pull/12',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return [];
      },
      async downloadTarball() {
        return { data: new Uint8Array(0), exceededLimit: false };
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      async createPullRequestReview() {
        return { id: 1 };
      },
    };

    const wake = vi.fn();
    const service = createReviewsService(ghApp, wake);

    await expect(service.getReviewDetail('user_b', 'job_failed')).rejects.toMatchObject<
      Partial<AppError>
    >({
      statusCode: 404,
      code: 'NOT_FOUND',
    });

    const retried = await service.retryReview('user_a', 'job_failed');
    expect(markSupersededSpy).toHaveBeenCalledWith('user_a', 'job_failed');
    expect(retried.status).toBe('SUPERSEDED');
    expect(wake).not.toHaveBeenCalled();
  });
});
