import type { Confidence, EvidenceReference, Severity } from '@shared/schemas.ts';
import type {
  GitHubAppClient,
  PullRequestReviewCommentDraft,
  PullRequestReviewCommentRecord,
} from '../github/github.app.ts';

export interface PublishableFinding {
  fingerprint: string;
  severity: Severity;
  confidence: Confidence;
  title: string;
  explanation: string;
  impact: string;
  suggestion: string;
  path: string;
  startLine: number;
  endLine: number;
  evidence: readonly EvidenceReference[];
  publishedAt?: Date | null;
}

export interface PublishReviewInput {
  jobId: string;
  installationId: bigint;
  fullName: string;
  prNumber: number;
  headSha: string;
  findings: readonly PublishableFinding[];
  githubApp: GitHubAppClient;
  beforeCreate?: () => Promise<void>;
}

export type PublishReviewResult =
  | {
      outcome: 'PUBLISHED';
      githubReviewId: string;
      alreadyExisted: boolean;
      publishedFingerprints: string[];
    }
  | {
      outcome: 'NOTHING_TO_PUBLISH';
      githubReviewId: null;
      publishedFingerprints: string[];
    }
  | {
      outcome: 'SUPERSEDED';
      githubReviewId: null;
      publishedFingerprints: string[];
    };

const FINGERPRINT_MARKER_RE = /<!--\s*ai-code-reviewer-fp:([a-f0-9]+)\s*-->/gi;

export function buildJobReviewMarker(jobId: string): string {
  return `<!-- ai-code-reviewer:${jobId} -->`;
}

export function buildFingerprintMarker(fingerprint: string): string {
  return `<!-- ai-code-reviewer-fp:${fingerprint} -->`;
}

export function extractPublishedFingerprints(
  comments: readonly PullRequestReviewCommentRecord[],
): Set<string> {
  const fingerprints = new Set<string>();
  for (const comment of comments) {
    FINGERPRINT_MARKER_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FINGERPRINT_MARKER_RE.exec(comment.body)) !== null) {
      fingerprints.add(match[1].toLowerCase());
    }
  }
  return fingerprints;
}

export function formatReviewBody(jobId: string, headSha: string, publishedCount: number): string {
  return [
    `AI Code Reviewer identified ${publishedCount} issue${publishedCount === 1 ? '' : 's'} at commit \`${headSha.slice(0, 7)}\`.`,
    '',
    buildJobReviewMarker(jobId),
  ].join('\n');
}

export function formatFindingCommentBody(finding: PublishableFinding): string {
  const severityLabel = finding.severity.toUpperCase();
  const lines = [
    `**[${severityLabel}] ${finding.title}** (confidence: ${finding.confidence})`,
    '',
    finding.explanation,
    '',
    `**Why it matters:** ${finding.impact}`,
    '',
    `**Suggested direction:** ${finding.suggestion}`,
  ];

  if (finding.evidence.length > 0) {
    lines.push('', '**Evidence:**');
    for (const ev of finding.evidence) {
      const range =
        ev.endLine > ev.startLine
          ? `${ev.path}:${ev.startLine}-${ev.endLine}`
          : `${ev.path}:${ev.startLine}`;
      lines.push(`- \`${range}\` — ${ev.reason}`);
    }
  }

  lines.push('', buildFingerprintMarker(finding.fingerprint));
  return lines.join('\n');
}

export function buildReviewCommentDraft(
  finding: PublishableFinding,
): PullRequestReviewCommentDraft {
  const draft: PullRequestReviewCommentDraft = {
    path: finding.path,
    line: finding.endLine,
    side: 'RIGHT',
    body: formatFindingCommentBody(finding),
  };

  if (finding.endLine > finding.startLine) {
    draft.start_line = finding.startLine;
    draft.start_side = 'RIGHT';
  }

  return draft;
}

export async function publishReviewJob(
  input: PublishReviewInput,
): Promise<PublishReviewResult> {
  if (input.findings.length === 0) {
    return {
      outcome: 'NOTHING_TO_PUBLISH',
      githubReviewId: null,
      publishedFingerprints: [],
    };
  }

  // Re-verify PR head right before publishing so stale runs never comment on old commits
  const latestPr = await input.githubApp.getPullRequest(
    input.installationId,
    input.fullName,
    input.prNumber,
  );
  if (latestPr.headSha !== input.headSha) {
    return {
      outcome: 'SUPERSEDED',
      githubReviewId: null,
      publishedFingerprints: [],
    };
  }

  const marker = buildJobReviewMarker(input.jobId);
  const existingReviews = await input.githubApp.listPullRequestReviews(
    input.installationId,
    input.fullName,
    input.prNumber,
  );
  const existingForJob = existingReviews.find((r) => r.body.includes(marker));
  if (existingForJob) {
    return {
      outcome: 'PUBLISHED',
      githubReviewId: String(existingForJob.id),
      alreadyExisted: true,
      publishedFingerprints: input.findings.map((f) => f.fingerprint),
    };
  }

  const existingComments = await input.githubApp.listPullRequestReviewComments(
    input.installationId,
    input.fullName,
    input.prNumber,
  );
  const existingFingerprints = extractPublishedFingerprints(existingComments);

  const seenInBatch = new Set<string>();
  const toPublish: PublishableFinding[] = [];
  for (const finding of input.findings) {
    const normalizedFp = finding.fingerprint.toLowerCase();
    if (finding.publishedAt) continue;
    if (existingFingerprints.has(normalizedFp)) continue;
    if (seenInBatch.has(normalizedFp)) continue;
    seenInBatch.add(normalizedFp);
    toPublish.push(finding);
  }

  if (toPublish.length === 0) {
    return {
      outcome: 'NOTHING_TO_PUBLISH',
      githubReviewId: null,
      publishedFingerprints: [],
    };
  }

  const comments = toPublish.map(buildReviewCommentDraft);
  const body = formatReviewBody(input.jobId, input.headSha, toPublish.length);

  await input.beforeCreate?.();
  const created = await input.githubApp.createPullRequestReview(
    input.installationId,
    input.fullName,
    input.prNumber,
    {
      commitId: input.headSha,
      body,
      comments,
    },
  );

  return {
    outcome: 'PUBLISHED',
    githubReviewId: String(created.id),
    alreadyExisted: false,
    publishedFingerprints: toPublish.map((f) => f.fingerprint),
  };
}
