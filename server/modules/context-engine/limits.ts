export const CONTEXT_LIMITS = {
  MAX_ARCHIVE_BYTES: 25 * 1024 * 1024, // 25 MB compressed archive
  MAX_SOURCE_FILES: 1500,
  MAX_SOURCE_BYTES: 15 * 1024 * 1024, // 15 MB uncompressed source
  MAX_FILE_BYTES: 300 * 1024, // 300 KB per file
  MAX_CHANGED_TS_JS_FILES: 30,
  MAX_CONTEXT_CHARS: 120_000,
  MAX_CALLERS_PER_SYMBOL: 5,
  MAX_RELATED_TESTS: 3,
} as const;

export type ContextLimits = {
  [K in keyof typeof CONTEXT_LIMITS]: number;
};
