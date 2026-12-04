import * as tar from 'tar';
import { CONTEXT_LIMITS, type ContextLimits } from './limits.ts';

const ALLOWED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.cts',
  '.mjs',
  '.cjs',
]);

const SKIPPED_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
]);

export function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function normalizeArchiveEntryPath(
  rawPath: string,
  stripTopLevelDir: boolean,
): string | null {
  if (!rawPath || rawPath.includes('\0')) {
    return null;
  }

  let normalized = rawPath.replace(/\\/g, '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  if (!normalized || normalized.startsWith('/')) {
    return null;
  }

  const rawSegments = normalized.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (rawSegments.length === 0) {
    return null;
  }
  for (const seg of rawSegments) {
    if (seg === '..') {
      return null;
    }
  }

  const finalSegments = stripTopLevelDir ? rawSegments.slice(1) : rawSegments;
  if (finalSegments.length === 0) {
    return null;
  }

  return finalSegments.join('/');
}

export function isSupportedSourcePath(repoPath: string): boolean {
  const segments = repoPath.split('/');
  for (let i = 0; i < segments.length - 1; i++) {
    if (SKIPPED_SEGMENTS.has(segments[i])) {
      return false;
    }
  }

  const fileName = segments[segments.length - 1];
  if (!fileName || SKIPPED_SEGMENTS.has(fileName)) {
    return false;
  }

  const lowerName = fileName.toLowerCase();
  if (/\.min\.[^/]+$/i.test(lowerName)) {
    return false;
  }

  if (lowerName === 'package.json' || /^tsconfig([^/]*)\.json$/i.test(lowerName)) {
    return true;
  }

  const dotIdx = lowerName.lastIndexOf('.');
  if (dotIdx === -1) {
    return false;
  }

  return ALLOWED_EXTENSIONS.has(lowerName.slice(dotIdx));
}

export interface ExtractArchiveOptions {
  stripTopLevelDir?: boolean;
  limits?: Partial<ContextLimits>;
}

export interface ExtractedArchiveResult {
  files: Map<string, string>;
  sourceFilesLoaded: number;
  totalSourceBytes: number;
  skippedLargeFiles: string[];
  truncated: boolean;
  notes: string[];
}

export async function extractSourceFilesFromTarball(
  tarballBytes: Uint8Array,
  options: ExtractArchiveOptions = {},
): Promise<ExtractedArchiveResult> {
  const stripTopLevelDir = options.stripTopLevelDir ?? false;
  const limits = { ...CONTEXT_LIMITS, ...options.limits };

  if (tarballBytes.byteLength > limits.MAX_ARCHIVE_BYTES) {
    const limitMb = Math.round(limits.MAX_ARCHIVE_BYTES / (1024 * 1024));
    return {
      files: new Map(),
      sourceFilesLoaded: 0,
      totalSourceBytes: 0,
      skippedLargeFiles: [],
      truncated: true,
      notes: [
        `Compressed repository archive exceeded the ${limitMb} MB limit; source tarball skipped.`,
      ],
    };
  }

  const collected = new Map<string, string>();
  const skippedLargeFiles: string[] = [];
  const notes: string[] = [];
  let totalSourceBytes = 0;
  let truncated = false;

  const reader = tar.entries(tarballBytes, {
    filter: (entryPath, entry) => {
      if (entry.type !== 'File') {
        return false;
      }
      const normalized = normalizeArchiveEntryPath(entryPath, stripTopLevelDir);
      if (!normalized || !isSupportedSourcePath(normalized)) {
        return false;
      }
      if (entry.size > limits.MAX_FILE_BYTES) {
        skippedLargeFiles.push(normalized);
        return false;
      }
      return true;
    },
  });

  for await (const entry of reader) {
    if (entry.type !== 'File') {
      continue;
    }

    const normalized = normalizeArchiveEntryPath(entry.path, stripTopLevelDir);
    if (!normalized || !isSupportedSourcePath(normalized)) {
      continue;
    }

    if (collected.size >= limits.MAX_SOURCE_FILES) {
      truncated = true;
      notes.push(
        `Repository source files exceeded the ${limits.MAX_SOURCE_FILES}-file limit; remaining files skipped.`,
      );
      break;
    }

    const rawBytes = await entry.bytes();
    if (rawBytes.byteLength > limits.MAX_FILE_BYTES) {
      skippedLargeFiles.push(normalized);
      continue;
    }

    if (totalSourceBytes + rawBytes.byteLength > limits.MAX_SOURCE_BYTES) {
      truncated = true;
      const limitMb = Math.round(limits.MAX_SOURCE_BYTES / (1024 * 1024));
      notes.push(
        `Repository source size exceeded the ${limitMb} MB limit; remaining files skipped.`,
      );
      break;
    }

    totalSourceBytes += rawBytes.byteLength;
    collected.set(normalized, Buffer.from(rawBytes).toString('utf8'));
  }

  const sortedFiles = new Map<string, string>();
  for (const key of Array.from(collected.keys()).sort(compareAscii)) {
    sortedFiles.set(key, collected.get(key)!);
  }
  skippedLargeFiles.sort(compareAscii);

  return {
    files: sortedFiles,
    sourceFilesLoaded: sortedFiles.size,
    totalSourceBytes,
    skippedLargeFiles,
    truncated,
    notes,
  };
}
