import {
  ConfidenceSchema,
  SeveritySchema,
  USER_CANCELLED_ERROR_CODE,
  type EvidenceReference,
} from '@shared/schemas.ts';
import {
  Prisma,
  PublishStatus,
  ReviewJobStatus,
} from '../../generated/prisma/client.ts';
import { getPrisma } from '../../infra/database.ts';
import type { ReviewStage } from '@shared/schemas.ts';
import type { ValidatedFinding } from '../findings/validator.ts';
import type { PublishableFinding } from '../publishing/publisher.ts';

function parseEvidenceList(json: Prisma.JsonValue): EvidenceReference[] {
  if (!Array.isArray(json)) return [];
  const refs: EvidenceReference[] = [];
  for (const item of json) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.path === 'string' &&
      typeof record.startLine === 'number' &&
      typeof record.endLine === 'number' &&
      typeof record.reason === 'string'
    ) {
      refs.push({
        path: record.path,
        startLine: record.startLine,
        endLine: record.endLine,
        reason: record.reason,
      });
    }
  }
  return refs;
}

export interface ClaimedJobRow {
  id: string;
  repositoryId: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  headSha: string;
  baseSha: string;
  status: ReviewJobStatus;
  publishStatus: PublishStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: Date;
  lockedAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  githubReviewId: string | null;
  metrics: Prisma.JsonValue;
  coverage: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReviewOwnerEncryptedKey {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
}

export interface JobContextRecord {
  jobId: string;
  repositoryId: string;
  fullName: string;
  enabled: boolean;
  autoPublish: boolean;
  removedAt: Date | null;
  installationId: string;
  githubInstallationId: bigint;
  installationSuspendedAt: Date | null;
  installationDeletedAt: Date | null;
  reviewOwnerId: string | null;
  reviewOwnerLogin: string | null;
  reviewOwnerKey: ReviewOwnerEncryptedKey | null;
}

const ACTIVE_JOB_STATUSES: ReviewJobStatus[] = [
  'FETCHING',
  'ANALYZING',
  'VALIDATING',
  'PUBLISHING',
];

export const jobsRepository = {
  async recoverStaleJobs(staleBefore: Date): Promise<number> {
    const prisma = getPrisma();
    const recoveredActive = await prisma.$executeRaw`
      UPDATE review_jobs
      SET
        status = 'FAILED'::"ReviewJobStatus",
        error_code = 'WORKER_TIMEOUT',
        error_message = 'Review processing stopped responding and exceeded the worker lock timeout.',
        metrics = COALESCE(metrics, '{}'::jsonb) || jsonb_build_object('failedStage', status::text),
        locked_at = NULL,
        updated_at = now()
      WHERE status IN (
        'FETCHING'::"ReviewJobStatus",
        'ANALYZING'::"ReviewJobStatus",
        'VALIDATING'::"ReviewJobStatus",
        'PUBLISHING'::"ReviewJobStatus"
      )
        AND locked_at < ${staleBefore}
    `;
    const recoveredTerminalPublish = await prisma.$executeRaw`
      UPDATE review_jobs
      SET
        publish_status = 'FAILED'::"PublishStatus",
        error_code = 'PUBLISH_FAILED',
        error_message = 'Unable to publish findings to GitHub. Please try again.',
        locked_at = NULL,
        updated_at = now()
      WHERE status IN (
        'COMPLETED'::"ReviewJobStatus",
        'PARTIALLY_COMPLETED'::"ReviewJobStatus"
      )
        AND publish_status = 'PENDING'::"PublishStatus"
        AND locked_at < ${staleBefore}
    `;
    return Number(recoveredActive) + Number(recoveredTerminalPublish);
  },

  async claimNextJob(): Promise<ClaimedJobRow | null> {
    const prisma = getPrisma();
    const rows = await prisma.$queryRaw<ClaimedJobRow[]>`
      UPDATE review_jobs
      SET
        status = 'FETCHING'::"ReviewJobStatus",
        metrics = COALESCE(metrics, '{}'::jsonb) - 'failedStage',
        error_code = NULL,
        error_message = NULL,
        locked_at = now(),
        updated_at = now()
      WHERE id = (
        SELECT id
        FROM review_jobs
        WHERE status = 'QUEUED'::"ReviewJobStatus"
          AND next_run_at <= now()
        ORDER BY created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING
        id,
        repository_id AS "repositoryId",
        pr_number AS "prNumber",
        pr_title AS "prTitle",
        pr_url AS "prUrl",
        head_sha AS "headSha",
        base_sha AS "baseSha",
        status,
        publish_status AS "publishStatus",
        attempts,
        max_attempts AS "maxAttempts",
        next_run_at AS "nextRunAt",
        locked_at AS "lockedAt",
        error_code AS "errorCode",
        error_message AS "errorMessage",
        github_review_id AS "githubReviewId",
        metrics,
        coverage,
        created_at AS "createdAt",
        updated_at AS "updatedAt"
    `;
    return rows[0] ?? null;
  },

  async findNextQueuedRunAt(): Promise<Date | null> {
    const prisma = getPrisma();
    const next = await prisma.reviewJob.findFirst({
      where: {
        status: 'QUEUED',
      },
      orderBy: { nextRunAt: 'asc' },
      select: { nextRunAt: true },
    });
    return next?.nextRunAt ?? null;
  },

  async loadJobContext(jobId: string): Promise<JobContextRecord | null> {
    const prisma = getPrisma();
    const job = await prisma.reviewJob.findUnique({
      where: { id: jobId },
      include: {
        repository: {
          include: {
            installation: true,
            reviewOwner: {
              select: {
                id: true,
                login: true,
                providerKey: {
                  select: {
                    ciphertext: true,
                    iv: true,
                    authTag: true,
                    keyVersion: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!job) return null;

    return {
      jobId: job.id,
      repositoryId: job.repository.id,
      fullName: job.repository.fullName,
      enabled: job.repository.enabled,
      autoPublish: job.repository.autoPublish,
      removedAt: job.repository.removedAt,
      installationId: job.repository.installation.id,
      githubInstallationId: job.repository.installation.githubInstallationId,
      installationSuspendedAt: job.repository.installation.suspendedAt,
      installationDeletedAt: job.repository.installation.deletedAt,
      reviewOwnerId: job.repository.reviewOwner?.id ?? null,
      reviewOwnerLogin: job.repository.reviewOwner?.login ?? null,
      reviewOwnerKey: job.repository.reviewOwner?.providerKey ?? null,
    };
  },

  async isCancelled(jobId: string): Promise<boolean> {
    const prisma = getPrisma();
    const job = await prisma.reviewJob.findUnique({
      where: { id: jobId },
      select: { status: true, errorCode: true },
    });
    return job?.errorCode === USER_CANCELLED_ERROR_CODE;
  },

  async isJobActive(jobId: string): Promise<boolean> {
    const prisma = getPrisma();
    const job = await prisma.reviewJob.findUnique({
      where: { id: jobId },
      select: { status: true },
    });
    return job !== null && ACTIVE_JOB_STATUSES.includes(job.status);
  },

  async listFindingsForJob(jobId: string): Promise<PublishableFinding[]> {
    const prisma = getPrisma();
    const rows = await prisma.finding.findMany({
      where: { jobId },
      orderBy: { createdAt: 'asc' },
    });

    return rows.map((row) => {
      const sev = SeveritySchema.safeParse(row.severity);
      const conf = ConfidenceSchema.safeParse(row.confidence);
      return {
        fingerprint: row.fingerprint,
        severity: sev.success ? sev.data : 'low',
        confidence: conf.success ? conf.data : 'medium',
        title: row.title,
        explanation: row.explanation,
        impact: row.impact,
        suggestion: row.suggestion,
        path: row.path,
        startLine: row.startLine,
        endLine: row.endLine,
        evidence: parseEvidenceList(row.evidence),
        publishedAt: row.publishedAt,
      };
    });
  },

  async touchStageLock(jobId: string, status: ReviewJobStatus): Promise<boolean> {
    const prisma = getPrisma();
    const result = await prisma.reviewJob.updateMany({
      where: { id: jobId, status: { in: ACTIVE_JOB_STATUSES } },
      data: {
        status,
        lockedAt: new Date(),
      },
    });
    return result.count === 1;
  },

  async markSuperseded(jobId: string): Promise<void> {
    const prisma = getPrisma();
    await prisma.reviewJob.updateMany({
      where: { id: jobId, status: { in: ACTIVE_JOB_STATUSES } },
      data: {
        status: 'SUPERSEDED',
        lockedAt: null,
      },
    });
  },

  async saveValidatedAnalysis(
    jobId: string,
    input: {
      prTitle: string;
      prUrl: string;
      baseSha: string;
      coverage: Prisma.InputJsonValue;
      metrics: Prisma.InputJsonValue;
      findings: readonly ValidatedFinding[];
    },
  ): Promise<void> {
    const prisma = getPrisma();
    await prisma.$transaction(async (tx) => {
      await tx.finding.deleteMany({ where: { jobId } });
      if (input.findings.length > 0) {
        await tx.finding.createMany({
          data: input.findings.map((f) => ({
            jobId,
            fingerprint: f.fingerprint,
            category: f.category,
            severity: f.severity,
            confidence: f.confidence,
            title: f.title,
            explanation: f.explanation,
            impact: f.impact,
            suggestion: f.suggestion,
            path: f.path,
            startLine: f.startLine,
            endLine: f.endLine,
            evidence: f.evidence as unknown as Prisma.InputJsonValue,
          })),
        });
      }

      const updated = await tx.reviewJob.updateMany({
        where: { id: jobId, status: 'VALIDATING' },
        data: {
          prTitle: input.prTitle,
          prUrl: input.prUrl,
          baseSha: input.baseSha,
          status: 'PUBLISHING',
          publishStatus: 'PENDING',
          lockedAt: new Date(),
          coverage: input.coverage,
          metrics: input.metrics,
        },
      });
      if (updated.count !== 1) {
        throw new Error(`Review job ${jobId} is no longer validating.`);
      }
    });
  },

  async markPublishCompleted(
    jobId: string,
    input: {
      status: 'COMPLETED' | 'PARTIALLY_COMPLETED';
      publishStatus: 'PUBLISHED' | 'NOTHING_TO_PUBLISH' | 'DISABLED';
      githubReviewId: string | null;
      publishedFingerprints: readonly string[];
      publishedAt: Date;
    },
  ): Promise<void> {
    const prisma = getPrisma();
    await prisma.$transaction(async (tx) => {
      if (input.publishedFingerprints.length > 0) {
        await tx.finding.updateMany({
          where: {
            jobId,
            fingerprint: { in: [...input.publishedFingerprints] },
            publishedAt: null,
          },
          data: {
            publishedAt: input.publishedAt,
          },
        });
      }

      const updated = await tx.reviewJob.updateMany({
        where: { id: jobId, status: 'PUBLISHING' },
        data: {
          status: input.status,
          publishStatus: input.publishStatus,
          ...(input.githubReviewId !== null ? { githubReviewId: input.githubReviewId } : {}),
          lockedAt: null,
          errorCode: null,
          errorMessage: null,
        },
      });
      if (updated.count !== 1) {
        throw new Error(`Review job ${jobId} is no longer publishing.`);
      }
      await tx.$executeRaw`
        UPDATE review_jobs
        SET metrics = COALESCE(metrics, '{}'::jsonb) - 'failedStage'
        WHERE id = ${jobId}
      `;
    });
  },

  async markCompleted(
    jobId: string,
    input: {
      prTitle: string;
      prUrl: string;
      baseSha: string;
      status?: 'COMPLETED' | 'PARTIALLY_COMPLETED';
      publishStatus: PublishStatus;
      githubReviewId?: string | null;
      coverage: Prisma.InputJsonValue;
      metrics: Prisma.InputJsonValue;
      findings?: readonly ValidatedFinding[];
    },
  ): Promise<void> {
    const prisma = getPrisma();
    await prisma.$transaction(async (tx) => {
      if (input.findings !== undefined) {
        await tx.finding.deleteMany({ where: { jobId } });
        if (input.findings.length > 0) {
          await tx.finding.createMany({
            data: input.findings.map((f) => ({
              jobId,
              fingerprint: f.fingerprint,
              category: f.category,
              severity: f.severity,
              confidence: f.confidence,
              title: f.title,
              explanation: f.explanation,
              impact: f.impact,
              suggestion: f.suggestion,
              path: f.path,
              startLine: f.startLine,
              endLine: f.endLine,
              evidence: f.evidence as unknown as Prisma.InputJsonValue,
            })),
          });
        }
      }

      const updated = await tx.reviewJob.updateMany({
        where: { id: jobId, status: { in: ACTIVE_JOB_STATUSES } },
        data: {
          prTitle: input.prTitle,
          prUrl: input.prUrl,
          baseSha: input.baseSha,
          status: input.status ?? 'COMPLETED',
          publishStatus: input.publishStatus,
          ...(input.githubReviewId !== undefined
            ? { githubReviewId: input.githubReviewId }
            : {}),
          lockedAt: null,
          errorCode: null,
          errorMessage: null,
          coverage: input.coverage,
          metrics: input.metrics,
        },
      });
      if (updated.count !== 1) {
        throw new Error(`Review job ${jobId} is no longer active.`);
      }
      await tx.$executeRaw`
        UPDATE review_jobs
        SET metrics = COALESCE(metrics, '{}'::jsonb) - 'failedStage'
        WHERE id = ${jobId}
      `;
    });
  },

  async scheduleRetry(
    jobId: string,
    input: {
      attempts: number;
      nextRunAt: Date;
      errorCode: string;
      errorMessage: string;
      failedStage: ReviewStage;
      publishStatus?: PublishStatus;
    },
  ): Promise<boolean> {
    const prisma = getPrisma();
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE review_jobs
        SET metrics = COALESCE(metrics, '{}'::jsonb) || jsonb_build_object('failedStage', ${input.failedStage}::text)
        WHERE id = ${jobId}
          AND status IN (
            'FETCHING'::"ReviewJobStatus",
            'ANALYZING'::"ReviewJobStatus",
            'VALIDATING'::"ReviewJobStatus",
            'PUBLISHING'::"ReviewJobStatus"
          )
      `;
      const updated = await tx.reviewJob.updateMany({
        where: { id: jobId, status: { in: ACTIVE_JOB_STATUSES } },
        data: {
          status: 'QUEUED',
          attempts: input.attempts,
          nextRunAt: input.nextRunAt,
          lockedAt: null,
          errorCode: input.errorCode,
          errorMessage: input.errorMessage,
          ...(input.publishStatus !== undefined ? { publishStatus: input.publishStatus } : {}),
        },
      });
      return updated.count === 1;
    });
  },

  async markFailed(
    jobId: string,
    input: {
      attempts: number;
      errorCode: string;
      errorMessage: string;
      failedStage: ReviewStage;
      publishStatus?: PublishStatus;
    },
  ): Promise<boolean> {
    const prisma = getPrisma();
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE review_jobs
        SET metrics = COALESCE(metrics, '{}'::jsonb) || jsonb_build_object('failedStage', ${input.failedStage}::text)
        WHERE id = ${jobId}
          AND status IN (
            'FETCHING'::"ReviewJobStatus",
            'ANALYZING'::"ReviewJobStatus",
            'VALIDATING'::"ReviewJobStatus",
            'PUBLISHING'::"ReviewJobStatus"
          )
      `;
      const updated = await tx.reviewJob.updateMany({
        where: { id: jobId, status: { in: ACTIVE_JOB_STATUSES } },
        data: {
          status: 'FAILED',
          attempts: input.attempts,
          lockedAt: null,
          errorCode: input.errorCode,
          errorMessage: input.errorMessage,
          ...(input.publishStatus !== undefined ? { publishStatus: input.publishStatus } : {}),
        },
      });
      return updated.count === 1;
    });
  },
};
