import {
  ConfidenceSchema,
  ReviewStageSchema,
  SeveritySchema,
  USER_CANCELLED_ERROR_CODE,
  USER_CANCELLED_ERROR_MESSAGE,
  type Confidence,
  type DashboardStatsDto,
  type EvidenceReference,
  type FindingDto,
  type ReviewCoverage,
  type ReviewDetailDto,
  type ReviewFilterTab,
  type ReviewListItemDto,
  type ReviewMetrics,
  type ReviewStage,
  type Severity,
} from '@shared/schemas.ts';
import {
  Prisma,
  PublishStatus,
  ReviewJobStatus,
} from '../../generated/prisma/client.ts';
import { getPrisma } from '../../infra/database.ts';
import { compareAscii } from '../context-engine/archive.ts';
import { CONFIDENCE_RANK, SEVERITY_RANK } from '../findings/validator.ts';

function statusFilterForTab(tab: ReviewFilterTab): ReviewJobStatus[] | undefined {
  switch (tab) {
    case 'in_progress':
      return ['QUEUED', 'FETCHING', 'ANALYZING', 'VALIDATING', 'PUBLISHING'];
    case 'completed':
      return ['COMPLETED', 'PARTIALLY_COMPLETED'];
    case 'failed':
      return ['FAILED'];
    case 'all':
      return undefined;
  }
}

function parseCoverage(json: Prisma.JsonValue): ReviewCoverage | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return null;
  }
  const record = json as Record<string, unknown>;
  const notes = Array.isArray(record.notes)
    ? record.notes.filter((n): n is string => typeof n === 'string')
    : [];

  if (notes.length === 0 && Object.keys(record).length === 0) {
    return null;
  }

  const snippets = Array.isArray(record.snippets)
    ? record.snippets.flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
        const s = item as Record<string, unknown>;
        if (
          typeof s.path === 'string' &&
          typeof s.startLine === 'number' &&
          typeof s.endLine === 'number' &&
          typeof s.reason === 'string'
        ) {
          return [
            {
              path: s.path,
              startLine: s.startLine,
              endLine: s.endLine,
              symbol: typeof s.symbol === 'string' ? s.symbol : null,
              reason: s.reason,
            },
          ];
        }
        return [];
      })
    : undefined;

  const unresolved = Array.isArray(record.unresolved)
    ? record.unresolved.flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
        const u = item as Record<string, unknown>;
        if (
          typeof u.path === 'string' &&
          typeof u.specifier === 'string' &&
          typeof u.reason === 'string'
        ) {
          return [
            {
              path: u.path,
              specifier: u.specifier,
              reason: u.reason,
            },
          ];
        }
        return [];
      })
    : undefined;

  return {
    notes,
    ...(typeof record.truncated === 'boolean' ? { truncated: record.truncated } : {}),
    ...(typeof record.filesAnalyzed === 'number'
      ? { filesAnalyzed: record.filesAnalyzed }
      : {}),
    ...(typeof record.totalFiles === 'number' ? { totalFiles: record.totalFiles } : {}),
    ...(typeof record.changedTsJsFiles === 'number'
      ? { changedTsJsFiles: record.changedTsJsFiles }
      : {}),
    ...(typeof record.sourceFilesLoaded === 'number'
      ? { sourceFilesLoaded: record.sourceFilesLoaded }
      : {}),
    ...(typeof record.contextChars === 'number'
      ? { contextChars: record.contextChars }
      : {}),
    ...(typeof record.tokenEstimate === 'number'
      ? { tokenEstimate: record.tokenEstimate }
      : {}),
    ...(snippets ? { snippets } : {}),
    ...(unresolved ? { unresolved } : {}),
  };
}

function parseMetrics(json: Prisma.JsonValue): ReviewMetrics | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return null;
  }
  const record = json as Record<string, unknown>;
  if (Object.keys(record).length === 0) {
    return null;
  }
  return {
    ...(typeof record.changedFiles === 'number'
      ? { changedFiles: record.changedFiles }
      : {}),
    ...(typeof record.filesAnalyzed === 'number'
      ? { filesAnalyzed: record.filesAnalyzed }
      : {}),
    ...(typeof record.contextChars === 'number'
      ? { contextChars: record.contextChars }
      : {}),
    ...(typeof record.tokenEstimate === 'number'
      ? { tokenEstimate: record.tokenEstimate }
      : {}),
    ...(typeof record.acceptedCount === 'number'
      ? { acceptedCount: record.acceptedCount }
      : {}),
    ...(typeof record.rejectedCount === 'number'
      ? { rejectedCount: record.rejectedCount }
      : {}),
    ...(typeof record.totalTokens === 'number' ? { totalTokens: record.totalTokens } : {}),
    ...(typeof record.latencyMs === 'number' ? { latencyMs: record.latencyMs } : {}),
    ...(typeof record.requestCount === 'number'
      ? { requestCount: record.requestCount }
      : {}),
    ...(typeof record.retryCount === 'number' ? { retryCount: record.retryCount } : {}),
  };
}

function parseFailedStage(json: Prisma.JsonValue): ReviewStage | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return null;
  }
  const parsed = ReviewStageSchema.safeParse(
    (json as Record<string, unknown>).failedStage,
  );
  return parsed.success ? parsed.data : null;
}

function parseEvidence(json: Prisma.JsonValue): EvidenceReference[] {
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

function normalizeSeverity(val: string): Severity {
  const parsed = SeveritySchema.safeParse(val);
  return parsed.success ? parsed.data : 'low';
}

function normalizeConfidence(val: string): Confidence {
  const parsed = ConfidenceSchema.safeParse(val);
  return parsed.success ? parsed.data : 'medium';
}

interface FindingRow {
  id: string;
  fingerprint: string;
  category: string;
  severity: string;
  confidence: string;
  title: string;
  explanation: string;
  impact: string;
  suggestion: string;
  path: string;
  startLine: number;
  endLine: number;
  evidence: Prisma.JsonValue;
  publishedAt: Date | null;
}

function mapFinding(row: FindingRow): FindingDto {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    category: row.category,
    severity: normalizeSeverity(row.severity),
    confidence: normalizeConfidence(row.confidence),
    title: row.title,
    explanation: row.explanation,
    impact: row.impact,
    suggestion: row.suggestion,
    path: row.path,
    startLine: row.startLine,
    endLine: row.endLine,
    evidence: parseEvidence(row.evidence),
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
  };
}

function mapListItem(row: {
  id: string;
  repositoryId: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  headSha: string;
  status: ReviewJobStatus;
  publishStatus: PublishStatus;
  updatedAt: Date;
  repository: { fullName: string };
  _count?: { findings: number };
  findings?: FindingRow[];
}): ReviewListItemDto {
  const findingsCount =
    row.findings !== undefined ? row.findings.length : (row._count?.findings ?? 0);
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    repositoryFullName: row.repository.fullName,
    prNumber: row.prNumber,
    prTitle: row.prTitle,
    prUrl: row.prUrl,
    headSha: row.headSha,
    status: row.status,
    publishStatus: row.publishStatus,
    findingsCount,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapDetail(row: {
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
  errorCode: string | null;
  errorMessage: string | null;
  githubReviewId: string | null;
  metrics: Prisma.JsonValue;
  coverage: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
  repository: { fullName: string };
  findings: FindingRow[];
}): ReviewDetailDto {
  const mappedFindings = row.findings
    .map(mapFinding)
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence] ||
        compareAscii(a.path, b.path) ||
        a.startLine - b.startLine ||
        a.endLine - b.endLine,
    );

  return {
    ...mapListItem(row),
    baseSha: row.baseSha,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    nextRunAt: row.nextRunAt.toISOString(),
    failedStage: parseFailedStage(row.metrics),
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    githubReviewId: row.githubReviewId,
    coverage: parseCoverage(row.coverage),
    metrics: parseMetrics(row.metrics),
    findings: mappedFindings,
    canRetry: row.status === 'FAILED' || row.status === 'PARTIALLY_COMPLETED',
    createdAt: row.createdAt.toISOString(),
  };
}

export interface ScopedReviewRecord {
  detail: ReviewDetailDto;
  repositoryAutoPublish: boolean;
  githubInstallationId: bigint;
  repositoryFullName: string;
  isRepositoryAdmin?: boolean;
}

export const reviewsRepository = {
  async getDashboardStats(userId: string): Promise<DashboardStatsDto> {
    const prisma = getPrisma();
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const repoScope = {
      removedAt: null,
      userRepositories: { some: { userId } },
    };

    const [reviewsLast30Days, findingsLast30Days, failedReviews, enabledRepositories] =
      await Promise.all([
        prisma.reviewJob.count({
          where: {
            createdAt: { gte: thirtyDaysAgo },
            repository: repoScope,
          },
        }),
        prisma.finding.count({
          where: {
            job: {
              createdAt: { gte: thirtyDaysAgo },
              repository: repoScope,
            },
          },
        }),
        prisma.reviewJob.count({
          where: {
            status: 'FAILED',
            repository: repoScope,
          },
        }),
        prisma.repository.count({
          where: {
            enabled: true,
            ...repoScope,
          },
        }),
      ]);

    return {
      reviewsLast30Days,
      findingsLast30Days,
      failedReviews,
      enabledRepositories,
    };
  },

  async listScoped(
    userId: string,
    tab: ReviewFilterTab,
    page: number,
    pageSize = 20,
  ): Promise<{ reviews: ReviewListItemDto[]; total: number; page: number; pageSize: number }> {
    const prisma = getPrisma();
    const statuses = statusFilterForTab(tab);

    const where: Prisma.ReviewJobWhereInput = {
      repository: {
        removedAt: null,
        userRepositories: { some: { userId } },
      },
      ...(statuses ? { status: { in: statuses } } : {}),
    };

    const [total, rows] = await Promise.all([
      prisma.reviewJob.count({ where }),
      prisma.reviewJob.findMany({
        where,
        include: {
          repository: { select: { fullName: true } },
          _count: { select: { findings: true } },
        },
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return {
      reviews: rows.map(mapListItem),
      total,
      page,
      pageSize,
    };
  },

  async findScopedById(
    userId: string,
    jobId: string,
  ): Promise<ScopedReviewRecord | null> {
    const prisma = getPrisma();
    const row = await prisma.reviewJob.findFirst({
      where: {
        id: jobId,
        repository: {
          removedAt: null,
          userRepositories: { some: { userId } },
        },
      },
      include: {
        repository: {
          include: {
            installation: { select: { githubInstallationId: true } },
            userRepositories: {
              where: { userId },
              select: { isAdmin: true },
            },
          },
        },
        findings: true,
      },
    });

    if (!row) return null;

    return {
      detail: mapDetail(row),
      repositoryAutoPublish: row.repository.autoPublish,
      githubInstallationId: row.repository.installation.githubInstallationId,
      repositoryFullName: row.repository.fullName,
      isRepositoryAdmin: row.repository.userRepositories[0]?.isAdmin ?? false,
    };
  },

  async markManualPublishCompleted(
    userId: string,
    jobId: string,
    input: { githubReviewId: string | null; publishedFingerprints: readonly string[]; publishedAt: Date },
  ): Promise<ReviewDetailDto | null> {
    const prisma = getPrisma();
    return prisma.$transaction(async (tx) => {
      const eligible = {
        id: jobId,
        status: { in: ['COMPLETED', 'PARTIALLY_COMPLETED'] as ReviewJobStatus[] },
        publishStatus: 'PENDING' as PublishStatus,
        repository: {
          removedAt: null,
          userRepositories: { some: { userId, isAdmin: true } },
        },
      };
      const updated = await tx.reviewJob.updateMany({
        where: eligible,
        data: {
          publishStatus: 'PUBLISHED',
          ...(input.githubReviewId !== null ? { githubReviewId: input.githubReviewId } : {}),
          lockedAt: null,
          errorCode: null,
          errorMessage: null,
        },
      });
      if (updated.count !== 1) return null;
      if (input.publishedFingerprints.length > 0) {
        await tx.finding.updateMany({
          where: {
            jobId,
            fingerprint: { in: [...input.publishedFingerprints] },
            publishedAt: null,
          },
          data: { publishedAt: input.publishedAt },
        });
      }
      const row = await tx.reviewJob.findFirstOrThrow({
        where: { id: jobId, repository: { removedAt: null, userRepositories: { some: { userId } } } },
        include: { repository: { select: { fullName: true } }, findings: true },
      });
      return mapDetail(row);
    });
  },

  async reserveManualPublish(userId: string, jobId: string): Promise<boolean> {
    const prisma = getPrisma();
    const updated = await prisma.reviewJob.updateMany({
      where: {
        id: jobId,
        status: { in: ['COMPLETED', 'PARTIALLY_COMPLETED'] },
        publishStatus: { in: ['DISABLED', 'FAILED'] },
        repository: {
          removedAt: null,
          userRepositories: { some: { userId, isAdmin: true } },
        },
      },
      data: {
        publishStatus: 'PENDING',
        lockedAt: new Date(),
        errorCode: null,
        errorMessage: null,
      },
    });
    return updated.count === 1;
  },

  async markManualPublishFailed(
    userId: string,
    jobId: string,
    errorMessage = 'Unable to publish findings to GitHub. Please try again.',
  ): Promise<void> {
    const prisma = getPrisma();
    await prisma.reviewJob.updateMany({
      where: {
        id: jobId,
        status: { in: ['COMPLETED', 'PARTIALLY_COMPLETED'] },
        publishStatus: 'PENDING',
        repository: {
          removedAt: null,
          userRepositories: { some: { userId, isAdmin: true } },
        },
      },
      data: {
        publishStatus: 'FAILED',
        lockedAt: null,
        errorCode: 'PUBLISH_FAILED',
        errorMessage,
      },
    });
  },

  async markSuperseded(userId: string, jobId: string): Promise<ReviewDetailDto> {
    const prisma = getPrisma();
    return prisma.$transaction(async (tx) => {
      await tx.reviewJob.updateMany({
        where: {
          id: jobId,
          status: { in: ['FAILED', 'PARTIALLY_COMPLETED'] },
          repository: {
            removedAt: null,
            userRepositories: { some: { userId } },
          },
        },
        data: {
          status: 'SUPERSEDED',
          lockedAt: null,
        },
      });
      const row = await tx.reviewJob.findFirstOrThrow({
        where: {
          id: jobId,
          repository: {
            removedAt: null,
            userRepositories: { some: { userId } },
          },
        },
        include: {
          repository: { select: { fullName: true } },
          findings: true,
        },
      });
      return mapDetail(row);
    });
  },

  async cancelScopedReview(
    userId: string,
    jobId: string,
  ): Promise<ReviewDetailDto | null> {
    const prisma = getPrisma();
    return prisma.$transaction(async (tx) => {
      await tx.reviewJob.updateMany({
        where: {
          id: jobId,
          status: { in: ['QUEUED', 'FETCHING', 'ANALYZING', 'VALIDATING', 'PUBLISHING'] },
          repository: {
            removedAt: null,
            userRepositories: { some: { userId } },
          },
        },
        data: {
          status: 'FAILED',
          lockedAt: null,
          errorCode: USER_CANCELLED_ERROR_CODE,
          errorMessage: USER_CANCELLED_ERROR_MESSAGE,
        },
      });

      const row = await tx.reviewJob.findFirst({
        where: {
          id: jobId,
          repository: {
            removedAt: null,
            userRepositories: { some: { userId } },
          },
        },
        include: {
          repository: { select: { fullName: true } },
          findings: true,
        },
      });
      return row ? mapDetail(row) : null;
    });
  },

  async resetForRetry(
    userId: string,
    jobId: string,
    options: { autoPublish: boolean; publishOnly: boolean },
  ): Promise<ReviewDetailDto | null> {
    const prisma = getPrisma();
    return prisma.$transaction(async (tx) => {
      const nextPublishStatus: PublishStatus = !options.autoPublish
        ? 'DISABLED'
        : options.publishOnly
          ? 'FAILED'
          : 'PENDING';

      const updated = await tx.reviewJob.updateMany({
        where: {
          id: jobId,
          status: { in: ['FAILED', 'PARTIALLY_COMPLETED'] },
          repository: {
            removedAt: null,
            userRepositories: { some: { userId } },
          },
        },
        data: {
          status: 'QUEUED',
          publishStatus: nextPublishStatus,
          attempts: 0,
          nextRunAt: new Date(),
          lockedAt: null,
        },
      });
      if (updated.count !== 1) {
        return null;
      }
      const row = await tx.reviewJob.findFirstOrThrow({
        where: {
          id: jobId,
          repository: {
            removedAt: null,
            userRepositories: { some: { userId } },
          },
        },
        include: {
          repository: { select: { fullName: true } },
          findings: true,
        },
      });
      return mapDetail(row);
    });
  },
};
