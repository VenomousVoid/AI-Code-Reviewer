import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { RequestError } from 'octokit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../server/infra/crypto.ts';
import type { ValidatedFinding } from '../server/modules/findings/validator.ts';
import { computeFindingFingerprint } from '../server/modules/findings/validator.ts';
import type {
  CreatePullRequestReviewInput,
  GitHubAppClient,
  PullRequestFile,
  PullRequestReviewCommentRecord,
  PullRequestReviewRecord,
} from '../server/modules/github/github.app.ts';
import type {
  ClaimedJobRow,
  JobContextRecord,
  jobsRepository,
} from '../server/modules/jobs/jobs.repository.ts';
import { createWorker } from '../server/modules/jobs/worker.service.ts';
import { MockProvider } from '../server/modules/llm/mock.provider.ts';
import type { RawLlmFinding } from '../server/modules/llm/schemas.ts';
import {
  buildFingerprintMarker,
  buildJobReviewMarker,
} from '../server/modules/publishing/publisher.ts';
import { reviewsRepository } from '../server/modules/reviews/reviews.repository.ts';
import { createReviewsService } from '../server/modules/reviews/reviews.service.ts';

const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

function buildTarGz(files: Record<string, string>): Uint8Array {
  const blocks: Buffer[] = [];
  for (const [entryPath, content] of Object.entries(files)) {
    const body = Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entryPath, 0, Math.min(entryPath.length, 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(`${Math.floor(1_700_000_000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
    header.fill(' ', 148, 156, 'ascii');
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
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

function makeFixture() {
  const sourceContent = [
    'export function parseAmount(input: { value?: string }): number {',
    '  const raw = input.value.trim();',
    '  const parsed = Number(raw);',
    '  return Number.isNaN(parsed) ? 0 : parsed;',
    '}',
  ].join('\n');

  const prFiles: PullRequestFile[] = [
    {
      filename: 'src/amount.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
      changes: 3,
      patch: [
        '@@ -1,5 +1,5 @@',
        ' export function parseAmount(input: { value?: string }): number {',
        '-  const raw = (input.value ?? "0").trim();',
        '+  const raw = input.value.trim();',
        '+  const parsed = Number(raw);',
        '   return Number.isNaN(parsed) ? 0 : parsed;',
        ' }',
      ].join('\n'),
    },
  ];

  const tarGz = buildTarGz({
    'acme-repo-sha_head/src/amount.ts': sourceContent,
  });

  return { prFiles, tarGz };
}

function makeRawFinding(overrides: Partial<RawLlmFinding> = {}): RawLlmFinding {
  return {
    category: 'null-safety',
    severity: 'high',
    confidence: 'high',
    title: 'Optional input.value trimmed without null guard',
    explanation: 'input.value is optional and may be undefined when calling .trim().',
    impact: 'Throws a TypeError at runtime when value is omitted.',
    suggestion: 'Default input.value to an empty string before calling .trim().',
    path: 'src/amount.ts',
    startLine: 2,
    endLine: 3,
    evidence: [
      {
        path: 'src/amount.ts',
        startLine: 1,
        endLine: 4,
        reason: 'input.value is optional and trimmed on line 2.',
      },
    ],
    ...overrides,
  };
}

interface StoredFinding extends ValidatedFinding {
  publishedAt: Date | null;
}

interface MemoryJob extends ClaimedJobRow {
  context: JobContextRecord;
  findings: StoredFinding[];
}

function createPublishingMemoryRepo(initialJobs: MemoryJob[], clock: () => number) {
  const jobs = initialJobs;
  const repo: typeof jobsRepository = {
    async recoverStaleJobs() {
      return 0;
    },
    async claimNextJob() {
      const candidate = jobs.find(
        (j) => j.status === 'QUEUED' && j.nextRunAt.getTime() <= clock(),
      );
      if (!candidate) return null;
      candidate.status = 'FETCHING';
      candidate.lockedAt = new Date(clock());
      return { ...candidate };
    },
    async findNextQueuedRunAt() {
      const next = jobs
        .filter((j) => j.status === 'QUEUED')
        .sort((a, b) => a.nextRunAt.getTime() - b.nextRunAt.getTime())[0];
      return next?.nextRunAt ?? null;
    },
    async loadJobContext(jobId) {
      return jobs.find((j) => j.id === jobId)?.context ?? null;
    },
    async isJobActive(jobId) {
      return ['FETCHING', 'ANALYZING', 'VALIDATING', 'PUBLISHING'].includes(
        jobs.find((j) => j.id === jobId)?.status ?? '',
      );
    },
    async isCancelled(jobId) {
      const job = jobs.find((j) => j.id === jobId);
      return job?.errorCode === 'USER_CANCELLED';
    },
    async listFindingsForJob(jobId) {
      const job = jobs.find((j) => j.id === jobId);
      return (job?.findings ?? []).map((f) => ({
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
        publishedAt: f.publishedAt,
      }));
    },
    async touchStageLock(jobId, status) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.status = status;
        job.lockedAt = new Date(clock());
      }
      return Boolean(job);
    },
    async markSuperseded(jobId) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.status = 'SUPERSEDED';
        job.lockedAt = null;
      }
    },
    async saveValidatedAnalysis(jobId, input) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        job.prTitle = input.prTitle;
        job.prUrl = input.prUrl;
        job.baseSha = input.baseSha;
        job.coverage = input.coverage as ClaimedJobRow['coverage'];
        job.metrics = input.metrics as ClaimedJobRow['metrics'];
        job.findings = input.findings.map((f) => ({ ...f, publishedAt: null }));
        job.status = 'PUBLISHING';
        job.publishStatus = 'PENDING';
        job.lockedAt = new Date(clock());
      }
    },
    async markPublishCompleted(jobId, input) {
      const job = jobs.find((j) => j.id === jobId);
      if (job) {
        for (const f of job.findings) {
          if (input.publishedFingerprints.includes(f.fingerprint) && f.publishedAt === null) {
            f.publishedAt = input.publishedAt;
          }
        }
        job.status = input.status;
        job.publishStatus = input.publishStatus;
        if (input.githubReviewId !== null) {
          job.githubReviewId = input.githubReviewId;
        }
        job.lockedAt = null;
        job.errorCode = null;
        job.errorMessage = null;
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
        if (input.findings !== undefined) {
          job.findings = input.findings.map((f) => ({ ...f, publishedAt: null }));
        }
        job.lockedAt = null;
        job.errorCode = null;
        job.errorMessage = null;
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
        if (input.publishStatus !== undefined) {
          job.publishStatus = input.publishStatus;
        }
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
        if (input.publishStatus !== undefined) {
          job.publishStatus = input.publishStatus;
        }
      }
      return Boolean(job);
    },
  };
  return { jobs, repo };
}

function makeJob(options: { autoPublish?: boolean; id?: string } = {}): MemoryJob {
  const created = new Date(1_700_000_000_000);
  const encrypted = encryptSecret(
    'owner-key-1234',
    { userId: 'user_1', keyVersion: 1, purpose: 'gemini_key' },
    TEST_ENCRYPTION_KEY,
  );
  const autoPublish = options.autoPublish ?? true;
  const id = options.id ?? 'job_pub_1';
  return {
    id,
    repositoryId: 'repo_1',
    prNumber: 15,
    prTitle: 'Update amount parser',
    prUrl: 'https://github.com/acme/repo/pull/15',
    headSha: 'sha_head',
    baseSha: 'sha_base',
    status: 'QUEUED',
    publishStatus: autoPublish ? 'PENDING' : 'DISABLED',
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
    findings: [],
    context: {
      jobId: id,
      repositoryId: 'repo_1',
      fullName: 'acme/repo',
      enabled: true,
      autoPublish,
      removedAt: null,
      installationId: 'inst_1',
      githubInstallationId: 5001n,
      installationSuspendedAt: null,
      installationDeletedAt: null,
      reviewOwnerId: 'user_1',
      reviewOwnerLogin: 'alice',
      reviewOwnerKey: { ...encrypted, keyVersion: 1 },
    },
  };
}

describe('Phase 6 PR review publishing and publish-only retry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates ONE COMMENT review with commit_id, range comments, and idempotency marker', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob({ id: 'job_marker_1', autoPublish: true });
    const { jobs, repo } = createPublishingMemoryRepo([job], () => nowMs);
    const { prFiles, tarGz } = makeFixture();

    const createdReviews: CreatePullRequestReviewInput[] = [];

    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'sha_head',
          baseSha: 'sha_base',
          title: 'Update amount parser',
          htmlUrl: 'https://github.com/acme/repo/pull/15',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return prFiles;
      },
      async downloadTarball() {
        return { data: tarGz, exceededLimit: false };
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      async createPullRequestReview(_instId, _fullName, _prNumber, input) {
        createdReviews.push(input);
        return { id: 7701 };
      },
    };

    const mockLlm = MockProvider.fromSequence([
      { text: JSON.stringify({ findings: [makeRawFinding()] }), totalTokens: 200 },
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
    expect(jobs[0].publishStatus).toBe('PUBLISHED');
    expect(jobs[0].githubReviewId).toBe('7701');
    expect(jobs[0].findings).toHaveLength(1);
    expect(jobs[0].findings[0].publishedAt).toEqual(new Date(nowMs));

    expect(createdReviews).toHaveLength(1);
    expect(createdReviews[0].commitId).toBe('sha_head');
    expect(createdReviews[0].body).toContain(buildJobReviewMarker('job_marker_1'));
    expect(createdReviews[0].comments).toHaveLength(1);
    expect(createdReviews[0].comments[0]).toMatchObject({
      path: 'src/amount.ts',
      start_line: 2,
      start_side: 'RIGHT',
      line: 3,
      side: 'RIGHT',
    });
    expect(createdReviews[0].comments[0].body).toContain(
      buildFingerprintMarker(jobs[0].findings[0].fingerprint),
    );
  });

  it('does not double-post when existing PR reviews already contain the job idempotency marker', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob({ id: 'job_dupe_marker', autoPublish: true });
    const { jobs, repo } = createPublishingMemoryRepo([job], () => nowMs);
    const { prFiles, tarGz } = makeFixture();

    const createReviewSpy = vi.fn(async () => ({ id: 9999 }));
    const existingReviews: PullRequestReviewRecord[] = [
      { id: 5511, body: `Previous summary\n${buildJobReviewMarker('job_dupe_marker')}` },
    ];

    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'sha_head',
          baseSha: 'sha_base',
          title: 'Update amount parser',
          htmlUrl: 'https://github.com/acme/repo/pull/15',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return prFiles;
      },
      async downloadTarball() {
        return { data: tarGz, exceededLimit: false };
      },
      async listPullRequestReviews() {
        return existingReviews;
      },
      async listPullRequestReviewComments() {
        return [];
      },
      createPullRequestReview: createReviewSpy,
    };

    const mockLlm = MockProvider.fromSequence([
      { text: JSON.stringify({ findings: [makeRawFinding()] }), totalTokens: 180 },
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

    expect(createReviewSpy).not.toHaveBeenCalled();
    expect(jobs[0].status).toBe('COMPLETED');
    expect(jobs[0].publishStatus).toBe('PUBLISHED');
    expect(jobs[0].githubReviewId).toBe('5511');
  });

  it('skips reposting a fingerprint already published in prior PR review comments', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob({ id: 'job_fp_skip', autoPublish: true });
    const { jobs, repo } = createPublishingMemoryRepo([job], () => nowMs);
    const { prFiles, tarGz } = makeFixture();

    const fp = computeFindingFingerprint(
      'src/amount.ts',
      'null-safety',
      '  const raw = input.value.trim();\n  const parsed = Number(raw);',
    );
    const createReviewSpy = vi.fn(async () => ({ id: 8888 }));
    const existingComments: PullRequestReviewCommentRecord[] = [
      {
        id: 3001,
        path: 'src/amount.ts',
        body: `Already commented\n${buildFingerprintMarker(fp)}`,
      },
    ];

    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'sha_head',
          baseSha: 'sha_base',
          title: 'Update amount parser',
          htmlUrl: 'https://github.com/acme/repo/pull/15',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return prFiles;
      },
      async downloadTarball() {
        return { data: tarGz, exceededLimit: false };
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return existingComments;
      },
      createPullRequestReview: createReviewSpy,
    };

    const mockLlm = MockProvider.fromSequence([
      { text: JSON.stringify({ findings: [makeRawFinding()] }), totalTokens: 180 },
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

    expect(createReviewSpy).not.toHaveBeenCalled();
    expect(jobs[0].status).toBe('COMPLETED');
    expect(jobs[0].publishStatus).toBe('NOTHING_TO_PUBLISH');
  });

  it('posts nothing when autoPublish is disabled and keeps findings in dashboard', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob({ id: 'job_no_autopublish', autoPublish: false });
    const { jobs, repo } = createPublishingMemoryRepo([job], () => nowMs);
    const { prFiles, tarGz } = makeFixture();

    const createReviewSpy = vi.fn(async () => ({ id: 9999 }));
    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'sha_head',
          baseSha: 'sha_base',
          title: 'Update amount parser',
          htmlUrl: 'https://github.com/acme/repo/pull/15',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return prFiles;
      },
      async downloadTarball() {
        return { data: tarGz, exceededLimit: false };
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      createPullRequestReview: createReviewSpy,
    };

    const mockLlm = MockProvider.fromSequence([
      { text: JSON.stringify({ findings: [makeRawFinding()] }), totalTokens: 190 },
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

    expect(createReviewSpy).not.toHaveBeenCalled();
    expect(jobs[0].status).toBe('COMPLETED');
    expect(jobs[0].publishStatus).toBe('DISABLED');
    expect(jobs[0].findings).toHaveLength(1);
    expect(jobs[0].findings[0].publishedAt).toBeNull();
  });

  it('marks job SUPERSEDED if PR head moves right before publishing', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob({ id: 'job_stale_head', autoPublish: true });
    const { jobs, repo } = createPublishingMemoryRepo([job], () => nowMs);
    const { prFiles, tarGz } = makeFixture();

    let prFetchCount = 0;
    const createReviewSpy = vi.fn(async () => ({ id: 9999 }));
    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        prFetchCount++;
        return {
          headSha: prFetchCount === 1 ? 'sha_head' : 'sha_newer_commit',
          baseSha: 'sha_base',
          title: 'Update amount parser',
          htmlUrl: 'https://github.com/acme/repo/pull/15',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return prFiles;
      },
      async downloadTarball() {
        return { data: tarGz, exceededLimit: false };
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      createPullRequestReview: createReviewSpy,
    };

    const mockLlm = MockProvider.fromSequence([
      { text: JSON.stringify({ findings: [makeRawFinding()] }), totalTokens: 190 },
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

    expect(createReviewSpy).not.toHaveBeenCalled();
    expect(jobs[0].status).toBe('SUPERSEDED');
  });

  it('fails immediately on 403 permission error while preserving findings, then republishes on Retry without calling Gemini', async () => {
    const nowMs = 1_700_000_000_000;
    const job = makeJob({ id: 'job_perm_retry', autoPublish: true });
    const { jobs, repo } = createPublishingMemoryRepo([job], () => nowMs);
    const { prFiles, tarGz } = makeFixture();

    let shouldFailPublish = true;
    const createReviewSpy = vi.fn(async () => {
      if (shouldFailPublish) {
        throw new RequestError('Resource not accessible by integration', 403, {
          request: { method: 'POST', url: 'https://api.github.com', headers: {} },
        });
      }
      return { id: 6060 };
    });

    const ghApp: GitHubAppClient = {
      async checkUserRepositoryAccess() {
        return true;
      },
      async getPullRequest() {
        return {
          headSha: 'sha_head',
          baseSha: 'sha_base',
          title: 'Update amount parser',
          htmlUrl: 'https://github.com/acme/repo/pull/15',
          draft: false,
          state: 'open',
        };
      },
      async listPullRequestFiles() {
        return prFiles;
      },
      async downloadTarball() {
        return { data: tarGz, exceededLimit: false };
      },
      async listPullRequestReviews() {
        return [];
      },
      async listPullRequestReviewComments() {
        return [];
      },
      createPullRequestReview: createReviewSpy,
    };

    const mockLlm = MockProvider.fromSequence([
      { text: JSON.stringify({ findings: [makeRawFinding()] }), totalTokens: 210 },
    ]);

    const worker = createWorker({
      jobsRepo: repo,
      githubApp: ghApp,
      llmProvider: mockLlm,
      encryptionKey: TEST_ENCRYPTION_KEY,
      geminiModel: 'gemini-3.8-flash',
      now: () => nowMs,
    });

    // First run analyzes with Gemini, saves finding, hits 403 on publish -> fails immediately
    await worker.drainQueue();

    expect(mockLlm.calls).toHaveLength(1);
    expect(jobs[0].status).toBe('FAILED');
    expect(jobs[0].publishStatus).toBe('FAILED');
    expect(jobs[0].attempts).toBe(1);
    expect(jobs[0].errorCode).toBe('GITHUB_PERMISSION_ERROR');
    expect(jobs[0].findings).toHaveLength(1);
    expect(jobs[0].findings[0].publishedAt).toBeNull();

    // User fixes App permissions and clicks Retry via reviewsService.retryReview
    vi.spyOn(reviewsRepository, 'findScopedById').mockResolvedValue({
      detail: {
        id: jobs[0].id,
        repositoryId: jobs[0].repositoryId,
        repositoryFullName: 'acme/repo',
        prNumber: jobs[0].prNumber,
        prTitle: jobs[0].prTitle,
        prUrl: jobs[0].prUrl,
        headSha: jobs[0].headSha,
        baseSha: jobs[0].baseSha,
        status: 'FAILED',
        publishStatus: 'FAILED',
        findingsCount: 1,
        attempts: 1,
        maxAttempts: 3,
        nextRunAt: new Date().toISOString(),
        failedStage: null,
        errorCode: 'GITHUB_PERMISSION_ERROR',
        errorMessage: jobs[0].errorMessage,
        githubReviewId: null,
        coverage: null,
        metrics: null,
        findings: [
          {
            id: 'f_1',
            fingerprint: jobs[0].findings[0].fingerprint,
            category: jobs[0].findings[0].category,
            severity: jobs[0].findings[0].severity,
            confidence: jobs[0].findings[0].confidence,
            title: jobs[0].findings[0].title,
            explanation: jobs[0].findings[0].explanation,
            impact: jobs[0].findings[0].impact,
            suggestion: jobs[0].findings[0].suggestion,
            path: jobs[0].findings[0].path,
            startLine: jobs[0].findings[0].startLine,
            endLine: jobs[0].findings[0].endLine,
            evidence: jobs[0].findings[0].evidence,
            publishedAt: null,
          },
        ],
        canRetry: true,
        createdAt: jobs[0].createdAt.toISOString(),
        updatedAt: jobs[0].updatedAt.toISOString(),
      },
      repositoryAutoPublish: true,
      githubInstallationId: 5001n,
      repositoryFullName: 'acme/repo',
    });

    const resetSpy = vi
      .spyOn(reviewsRepository, 'resetForRetry')
      .mockImplementation(async (_userId, _jobId, opts) => {
        jobs[0].status = 'QUEUED';
        jobs[0].publishStatus = opts.autoPublish
          ? opts.publishOnly
            ? 'FAILED'
            : 'PENDING'
          : 'DISABLED';
        jobs[0].attempts = 0;
        jobs[0].nextRunAt = new Date(nowMs);
        jobs[0].errorCode = null;
        jobs[0].errorMessage = null;
        return {
          id: jobs[0].id,
          repositoryId: jobs[0].repositoryId,
          repositoryFullName: 'acme/repo',
          prNumber: jobs[0].prNumber,
          prTitle: jobs[0].prTitle,
          prUrl: jobs[0].prUrl,
          headSha: jobs[0].headSha,
          baseSha: jobs[0].baseSha,
          status: 'QUEUED',
          publishStatus: jobs[0].publishStatus,
          findingsCount: 1,
          attempts: 0,
          maxAttempts: 3,
          nextRunAt: new Date(nowMs).toISOString(),
          failedStage: null,
          errorCode: null,
          errorMessage: null,
          githubReviewId: null,
          coverage: null,
          metrics: null,
          findings: [],
          canRetry: false,
          createdAt: jobs[0].createdAt.toISOString(),
          updatedAt: jobs[0].updatedAt.toISOString(),
        };
      });

    shouldFailPublish = false;
    const reviewsSvc = createReviewsService(ghApp, () => {});
    const retryDto = await reviewsSvc.retryReview('user_1', jobs[0].id);

    expect(resetSpy).toHaveBeenCalledWith('user_1', jobs[0].id, {
      autoPublish: true,
      publishOnly: true,
    });
    expect(retryDto.publishStatus).toBe('FAILED');

    // Run worker again -> publishes stored findings WITHOUT calling Gemini again
    await worker.drainQueue();
    worker.stop();

    expect(mockLlm.calls).toHaveLength(1);
    expect(createReviewSpy).toHaveBeenCalledTimes(2);
    expect(jobs[0].status).toBe('COMPLETED');
    expect(jobs[0].publishStatus).toBe('PUBLISHED');
    expect(jobs[0].githubReviewId).toBe('6060');
    expect(jobs[0].findings[0].publishedAt).toEqual(new Date(nowMs));
  });
});
