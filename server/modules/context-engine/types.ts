import type {
  ContextSnippetRef,
  ContextUnresolvedItem,
  ReviewCoverage,
} from '@shared/schemas.ts';

export type SnippetReason =
  | 'diff_hunk'
  | 'enclosing_symbol'
  | 'direct_import'
  | 'caller'
  | 'related_test'
  | 'config';

export interface ContextSnippet {
  path: string;
  startLine: number;
  endLine: number;
  symbol: string | null;
  reason: SnippetReason;
  content: string;
}

export interface ParsedDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  startLine: number;
  endLine: number;
  header: string;
  rightChangedLines: number[];
  rawText: string;
}

export interface ParsedChangedFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  isTsJs: boolean;
  hunks: ParsedDiffHunk[];
  patch?: string;
}

export interface ContextPackage {
  snippets: ContextSnippet[];
  unresolved: ContextUnresolvedItem[];
  notes: string[];
  truncated: boolean;
  filesAnalyzed: number;
  totalFiles: number;
  changedTsJsFiles: number;
  sourceFilesLoaded: number;
  contextChars: number;
  tokenEstimate: number;
}

export function toSnippetReferences(
  snippets: readonly ContextSnippet[],
): ContextSnippetRef[] {
  return snippets.map((snippet) => ({
    path: snippet.path,
    startLine: snippet.startLine,
    endLine: snippet.endLine,
    symbol: snippet.symbol,
    reason: snippet.reason,
  }));
}

export function toReviewCoverage(
  pkg: ContextPackage,
  extraNotes: readonly string[] = [],
): ReviewCoverage {
  const notes = [...pkg.notes];
  for (const note of extraNotes) {
    if (!notes.includes(note)) {
      notes.push(note);
    }
  }

  return {
    notes,
    truncated: pkg.truncated,
    filesAnalyzed: pkg.filesAnalyzed,
    totalFiles: pkg.totalFiles,
    changedTsJsFiles: pkg.changedTsJsFiles,
    sourceFilesLoaded: pkg.sourceFilesLoaded,
    contextChars: pkg.contextChars,
    tokenEstimate: pkg.tokenEstimate,
    snippets: toSnippetReferences(pkg.snippets),
    unresolved: pkg.unresolved,
  };
}
