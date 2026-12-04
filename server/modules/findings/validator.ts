import type {
  Confidence,
  EvidenceReference,
  Severity,
} from '@shared/schemas.ts';
import { sha256Hex } from '../../infra/crypto.ts';
import { compareAscii } from '../context-engine/archive.ts';
import type {
  ContextPackage,
  ParsedChangedFile,
  ParsedDiffHunk,
} from '../context-engine/types.ts';
import type { RawLlmFinding } from '../llm/schemas.ts';

export const MAX_FINDINGS_PER_REVIEW = 10;

export const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export const CONFIDENCE_RANK: Record<Confidence, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export interface ValidatedFinding {
  fingerprint: string;
  category: string;
  severity: Severity;
  confidence: Confidence;
  title: string;
  explanation: string;
  impact: string;
  suggestion: string;
  path: string;
  startLine: number;
  endLine: number;
  evidence: EvidenceReference[];
}

export type RejectionReason =
  | 'low_confidence'
  | 'unchanged_or_removed_file'
  | 'out_of_diff_hunk'
  | 'fabricated_evidence'
  | 'duplicate'
  | 'over_limit';

export interface ValidateFindingsInput {
  rawFindings: readonly RawLlmFinding[];
  changedFiles: readonly ParsedChangedFile[];
  contextPackage: Pick<ContextPackage, 'snippets'>;
  sourceFiles?: ReadonlyMap<string, string>;
}

export interface ValidateFindingsResult {
  accepted: ValidatedFinding[];
  acceptedCount: number;
  rejectedCount: number;
  rejectionBreakdown: Record<RejectionReason, number>;
}

export function normalizeAnchoredLines(rawText: string): string {
  return rawText
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .join('\n')
    .trim();
}

export function computeFindingFingerprint(
  filePath: string,
  category: string,
  anchoredText: string,
): string {
  const normalizedCategory = category.trim().toLowerCase();
  const normalizedLines = normalizeAnchoredLines(anchoredText);
  return sha256Hex(`${filePath}\0${normalizedCategory}\0${normalizedLines}`);
}

function findMatchingRightDiffHunk(
  hunks: readonly ParsedDiffHunk[],
  startLine: number,
  endLine: number,
): ParsedDiffHunk | null {
  if (startLine < 1 || endLine < startLine) {
    return null;
  }

  for (const hunk of hunks) {
    if (hunk.newLines <= 0) continue;
    const hunkEnd = hunk.newStart + hunk.newLines - 1;
    if (startLine >= hunk.newStart && endLine <= hunkEnd) {
      return hunk;
    }
  }
  return null;
}

function extractAnchoredLinesText(
  filePath: string,
  startLine: number,
  endLine: number,
  hunk: ParsedDiffHunk,
  sourceFiles?: ReadonlyMap<string, string>,
): string {
  const fullContent = sourceFiles?.get(filePath);
  if (fullContent !== undefined) {
    const lines = fullContent.split('\n');
    return lines.slice(Math.max(0, startLine - 1), endLine).join('\n');
  }

  // Fallback: reconstruct RIGHT-side lines from the diff hunk rawText
  const rawLines = hunk.rawText.split('\n');
  const collected: string[] = [];
  let currentLine = hunk.newStart;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (i === 0 && line.startsWith('@@')) {
      continue;
    }
    if (line.startsWith('-')) {
      continue;
    }
    if (currentLine >= startLine && currentLine <= endLine) {
      collected.push(line.startsWith('+') || line.startsWith(' ') ? line.slice(1) : line);
    }
    currentLine++;
  }

  return collected.join('\n');
}

function isEvidenceSupported(
  ev: EvidenceReference,
  changedFilesByPath: ReadonlyMap<string, ParsedChangedFile>,
  contextPackage: Pick<ContextPackage, 'snippets'>,
): boolean {
  if (ev.startLine < 1 || ev.endLine < ev.startLine) {
    return false;
  }

  // 1. Check non-diff context snippets in ContextPackage
  for (const snippet of contextPackage.snippets) {
    if (snippet.reason === 'diff_hunk') continue;
    if (
      snippet.path === ev.path &&
      ev.startLine >= snippet.startLine &&
      ev.endLine <= snippet.endLine
    ) {
      return true;
    }
  }

  // 2. Check RIGHT side of diff hunks for changed files
  const changed = changedFilesByPath.get(ev.path);
  if (changed && changed.status !== 'removed') {
    if (findMatchingRightDiffHunk(changed.hunks, ev.startLine, ev.endLine)) {
      return true;
    }
  }

  return false;
}

export function validateFindings(
  input: ValidateFindingsInput,
): ValidateFindingsResult {
  const breakdown: Record<RejectionReason, number> = {
    low_confidence: 0,
    unchanged_or_removed_file: 0,
    out_of_diff_hunk: 0,
    fabricated_evidence: 0,
    duplicate: 0,
    over_limit: 0,
  };

  const changedByPath = new Map<string, ParsedChangedFile>();
  for (const cf of input.changedFiles) {
    changedByPath.set(cf.filename, cf);
  }

  const validCandidates: Array<ValidatedFinding & { orderIndex: number }> = [];

  for (let idx = 0; idx < input.rawFindings.length; idx++) {
    const raw = input.rawFindings[idx];

    if (raw.confidence === 'low') {
      breakdown.low_confidence++;
      continue;
    }

    const changedFile = changedByPath.get(raw.path);
    if (!changedFile || changedFile.status === 'removed') {
      breakdown.unchanged_or_removed_file++;
      continue;
    }

    const matchingHunk = findMatchingRightDiffHunk(
      changedFile.hunks,
      raw.startLine,
      raw.endLine,
    );
    if (!matchingHunk) {
      breakdown.out_of_diff_hunk++;
      continue;
    }

    if (raw.evidence.length === 0) {
      breakdown.fabricated_evidence++;
      continue;
    }

    const allEvidenceValid = raw.evidence.every((ev) =>
      isEvidenceSupported(
        {
          path: ev.path,
          startLine: ev.startLine,
          endLine: ev.endLine,
          reason: ev.reason,
        },
        changedByPath,
        input.contextPackage,
      ),
    );

    if (!allEvidenceValid) {
      breakdown.fabricated_evidence++;
      continue;
    }

    const anchoredText = extractAnchoredLinesText(
      raw.path,
      raw.startLine,
      raw.endLine,
      matchingHunk,
      input.sourceFiles,
    );

    const fingerprint = computeFindingFingerprint(
      raw.path,
      raw.category,
      anchoredText,
    );

    validCandidates.push({
      fingerprint,
      category: raw.category.trim(),
      severity: raw.severity,
      confidence: raw.confidence,
      title: raw.title.trim(),
      explanation: raw.explanation.trim(),
      impact: raw.impact.trim(),
      suggestion: raw.suggestion.trim(),
      path: raw.path,
      startLine: raw.startLine,
      endLine: raw.endLine,
      evidence: raw.evidence.map((ev) => ({
        path: ev.path,
        startLine: ev.startLine,
        endLine: ev.endLine,
        reason: ev.reason.trim(),
      })),
      orderIndex: idx,
    });
  }

  // Sort by severity/confidence first so deduplication preserves strongest instance
  validCandidates.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence] ||
      compareAscii(a.path, b.path) ||
      a.startLine - b.startLine ||
      a.endLine - b.endLine ||
      compareAscii(a.fingerprint, b.fingerprint) ||
      a.orderIndex - b.orderIndex,
  );

  const deduplicated: ValidatedFinding[] = [];
  const seenFingerprints = new Set<string>();

  for (const candidate of validCandidates) {
    if (seenFingerprints.has(candidate.fingerprint)) {
      breakdown.duplicate++;
      continue;
    }
    seenFingerprints.add(candidate.fingerprint);
    const { orderIndex: _orderIndex, ...finding } = candidate;
    deduplicated.push(finding);
  }

  let accepted = deduplicated;
  if (deduplicated.length > MAX_FINDINGS_PER_REVIEW) {
    breakdown.over_limit += deduplicated.length - MAX_FINDINGS_PER_REVIEW;
    accepted = deduplicated.slice(0, MAX_FINDINGS_PER_REVIEW);
  }

  const rejectedCount =
    breakdown.low_confidence +
    breakdown.unchanged_or_removed_file +
    breakdown.out_of_diff_hunk +
    breakdown.fabricated_evidence +
    breakdown.duplicate +
    breakdown.over_limit;

  return {
    accepted,
    acceptedCount: accepted.length,
    rejectedCount,
    rejectionBreakdown: breakdown,
  };
}
