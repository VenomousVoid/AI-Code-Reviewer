import parseDiff from 'parse-diff';
import type { PullRequestFile } from '../github/github.app.ts';
import { compareAscii } from './archive.ts';
import { CONTEXT_LIMITS, type ContextLimits } from './limits.ts';
import type { ParsedChangedFile, ParsedDiffHunk } from './types.ts';

const TS_JS_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.cts',
  '.mjs',
  '.cjs',
]);

export function isTsJsFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (/\.min\.[^/]+$/i.test(lower)) {
    return false;
  }
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1) {
    return false;
  }
  return TS_JS_EXTENSIONS.has(lower.slice(dotIdx));
}

export interface ParsedDiffResult {
  changedFiles: ParsedChangedFile[];
  totalFiles: number;
  changedTsJsFiles: number;
  truncated: boolean;
  notes: string[];
}

function parsePatchHunks(filename: string, patch?: string): ParsedDiffHunk[] {
  if (!patch || !patch.trim()) {
    return [];
  }

  const unified = `--- a/${filename}\n+++ b/${filename}\n${patch}`;
  const parsed = parseDiff(unified);
  const fileEntry = parsed[0];
  if (!fileEntry) {
    return [];
  }

  return fileEntry.chunks.map((chunk) => {
    const rightChangedLines: number[] = [];
    for (const change of chunk.changes) {
      if (change.type === 'add') {
        rightChangedLines.push(change.ln);
      }
    }

    const startLine = Math.max(1, chunk.newStart);
    const endLine =
      chunk.newLines > 0
        ? Math.max(startLine, chunk.newStart + chunk.newLines - 1)
        : startLine;

    if (rightChangedLines.length === 0) {
      rightChangedLines.push(startLine);
    }

    const rawText = [
      chunk.content,
      ...chunk.changes.map((change) => change.content),
    ].join('\n');

    return {
      oldStart: chunk.oldStart,
      oldLines: chunk.oldLines,
      newStart: chunk.newStart,
      newLines: chunk.newLines,
      startLine,
      endLine,
      header: chunk.content,
      rightChangedLines,
      rawText,
    };
  });
}

export function parsePullRequestDiff(
  files: readonly PullRequestFile[],
  limits: Partial<ContextLimits> = {},
): ParsedDiffResult {
  const effectiveLimits = { ...CONTEXT_LIMITS, ...limits };
  const sorted = [...files].sort((a, b) => compareAscii(a.filename, b.filename));
  const tsJs = sorted.filter((file) => isTsJsFile(file.filename));
  const notes: string[] = [];
  let truncated = false;

  let selectedTsJs = tsJs;
  if (tsJs.length > effectiveLimits.MAX_CHANGED_TS_JS_FILES) {
    truncated = true;
    notes.push(
      `Changed TypeScript/JavaScript files (${tsJs.length}) exceeded the ${effectiveLimits.MAX_CHANGED_TS_JS_FILES}-file limit; analyzed the ${effectiveLimits.MAX_CHANGED_TS_JS_FILES} largest diffs.`,
    );
    selectedTsJs = [...tsJs]
      .sort(
        (a, b) =>
          b.changes - a.changes || compareAscii(a.filename, b.filename),
      )
      .slice(0, effectiveLimits.MAX_CHANGED_TS_JS_FILES)
      .sort((a, b) => compareAscii(a.filename, b.filename));
  }

  const changedFiles: ParsedChangedFile[] = selectedTsJs.map((file) => ({
    filename: file.filename,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.changes,
    isTsJs: true,
    hunks: parsePatchHunks(file.filename, file.patch),
    ...(file.patch !== undefined ? { patch: file.patch } : {}),
  }));

  return {
    changedFiles,
    totalFiles: files.length,
    changedTsJsFiles: tsJs.length,
    truncated,
    notes,
  };
}
