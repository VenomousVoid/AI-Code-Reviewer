import { z } from 'zod';

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  configured: z.boolean(),
  githubAppSlug: z.string().nullable(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const UserDtoSchema = z.object({
  id: z.string(),
  githubId: z.string(),
  login: z.string(),
  avatarUrl: z.string().nullable(),
  hasGeminiKey: z.boolean(),
  geminiKeyLast4: z.string().nullable(),
});

export type UserDto = z.infer<typeof UserDtoSchema>;

export const RepositoryDtoSchema = z.object({
  id: z.string(),
  githubRepoId: z.string(),
  fullName: z.string(),
  isPrivate: z.boolean(),
  enabled: z.boolean(),
  autoPublish: z.boolean(),
  isAdmin: z.boolean(),
  consentAt: z.string().nullable(),
  reviewOwnerLogin: z.string().nullable(),
});

export type RepositoryDto = z.infer<typeof RepositoryDtoSchema>;

export const RepositoriesListResponseSchema = z.object({
  repositories: z.array(RepositoryDtoSchema),
});

export type RepositoriesListResponse = z.infer<typeof RepositoriesListResponseSchema>;

export const UpdateRepositoryBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    autoPublish: z.boolean().optional(),
    consentAccepted: z.boolean().optional(),
  })
  .refine(
    (data) => data.enabled !== undefined || data.autoPublish !== undefined,
    { message: 'At least one setting field must be provided.' },
  );

export type UpdateRepositoryBody = z.infer<typeof UpdateRepositoryBodySchema>;

export const SaveGeminiKeyBodySchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(10, 'Gemini API key appears too short.')
    .max(256, 'Gemini API key exceeds maximum length.'),
});

export type SaveGeminiKeyBody = z.infer<typeof SaveGeminiKeyBodySchema>;

export const SettingsKeyStatusSchema = z.object({
  hasKey: z.boolean(),
  last4: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

export type SettingsKeyStatus = z.infer<typeof SettingsKeyStatusSchema>;

export const ReviewStatusSchema = z.enum([
  'QUEUED',
  'FETCHING',
  'ANALYZING',
  'VALIDATING',
  'PUBLISHING',
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'FAILED',
  'SUPERSEDED',
]);

export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

export const USER_CANCELLED_ERROR_CODE = 'USER_CANCELLED';
export const USER_CANCELLED_ERROR_MESSAGE = 'Cancelled by user';

export const ReviewStageSchema = z.enum([
  'FETCHING',
  'ANALYZING',
  'VALIDATING',
  'PUBLISHING',
]);

export type ReviewStage = z.infer<typeof ReviewStageSchema>;

export const PublishStatusSchema = z.enum([
  'PENDING',
  'PUBLISHED',
  'DISABLED',
  'NOTHING_TO_PUBLISH',
  'FAILED',
]);

export type PublishStatus = z.infer<typeof PublishStatusSchema>;

export const SeveritySchema = z.enum(['critical', 'high', 'medium', 'low']);
export type Severity = z.infer<typeof SeveritySchema>;

export const ConfidenceSchema = z.enum(['high', 'medium', 'low']);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const EvidenceReferenceSchema = z.object({
  path: z.string(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  reason: z.string(),
});

export type EvidenceReference = z.infer<typeof EvidenceReferenceSchema>;

export const FindingDtoSchema = z.object({
  id: z.string(),
  fingerprint: z.string(),
  category: z.string(),
  severity: SeveritySchema,
  confidence: ConfidenceSchema,
  title: z.string(),
  explanation: z.string(),
  impact: z.string(),
  suggestion: z.string(),
  path: z.string(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  evidence: z.array(EvidenceReferenceSchema),
  publishedAt: z.string().nullable(),
});

export type FindingDto = z.infer<typeof FindingDtoSchema>;

export const ReviewListItemDtoSchema = z.object({
  id: z.string(),
  repositoryId: z.string(),
  repositoryFullName: z.string(),
  prNumber: z.number().int().positive(),
  prTitle: z.string(),
  prUrl: z.string(),
  headSha: z.string(),
  status: ReviewStatusSchema,
  publishStatus: PublishStatusSchema,
  findingsCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
});

export type ReviewListItemDto = z.infer<typeof ReviewListItemDtoSchema>;

export const ContextSnippetRefSchema = z.object({
  path: z.string(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  symbol: z.string().nullable(),
  reason: z.string(),
});

export type ContextSnippetRef = z.infer<typeof ContextSnippetRefSchema>;

export const ContextUnresolvedItemSchema = z.object({
  path: z.string(),
  specifier: z.string(),
  reason: z.string(),
});

export type ContextUnresolvedItem = z.infer<typeof ContextUnresolvedItemSchema>;

export const ReviewCoverageSchema = z.object({
  notes: z.array(z.string()),
  truncated: z.boolean().optional(),
  filesAnalyzed: z.number().int().nonnegative().optional(),
  totalFiles: z.number().int().nonnegative().optional(),
  changedTsJsFiles: z.number().int().nonnegative().optional(),
  sourceFilesLoaded: z.number().int().nonnegative().optional(),
  contextChars: z.number().int().nonnegative().optional(),
  tokenEstimate: z.number().int().nonnegative().optional(),
  snippets: z.array(ContextSnippetRefSchema).optional(),
  unresolved: z.array(ContextUnresolvedItemSchema).optional(),
});

export type ReviewCoverage = z.infer<typeof ReviewCoverageSchema>;

export const ReviewMetricsSchema = z.object({
  changedFiles: z.number().int().nonnegative().optional(),
  filesAnalyzed: z.number().int().nonnegative().optional(),
  contextChars: z.number().int().nonnegative().optional(),
  tokenEstimate: z.number().int().nonnegative().optional(),
  acceptedCount: z.number().int().nonnegative().optional(),
  rejectedCount: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  latencyMs: z.number().int().nonnegative().optional(),
  requestCount: z.number().int().nonnegative().optional(),
  retryCount: z.number().int().nonnegative().optional(),
});

export type ReviewMetrics = z.infer<typeof ReviewMetricsSchema>;

export const ReviewDetailDtoSchema = ReviewListItemDtoSchema.extend({
  baseSha: z.string(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  nextRunAt: z.string(),
  failedStage: ReviewStageSchema.nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  githubReviewId: z.string().nullable(),
  coverage: ReviewCoverageSchema.nullable(),
  metrics: ReviewMetricsSchema.nullable(),
  findings: z.array(FindingDtoSchema),
  canRetry: z.boolean(),
  isRepositoryAdmin: z.boolean().optional(),
  canPublish: z.boolean().optional(),
  createdAt: z.string(),
});

export type ReviewDetailDto = z.infer<typeof ReviewDetailDtoSchema>;

export const DashboardStatsDtoSchema = z.object({
  reviewsLast30Days: z.number().int().nonnegative(),
  findingsLast30Days: z.number().int().nonnegative(),
  failedReviews: z.number().int().nonnegative(),
  enabledRepositories: z.number().int().nonnegative(),
});

export type DashboardStatsDto = z.infer<typeof DashboardStatsDtoSchema>;

export const DashboardResponseSchema = z.object({
  stats: DashboardStatsDtoSchema,
  reviews: z.array(ReviewListItemDtoSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});

export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;

export const ReviewsListResponseSchema = z.object({
  reviews: z.array(ReviewListItemDtoSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
});

export type ReviewsListResponse = z.infer<typeof ReviewsListResponseSchema>;

export const ReviewFilterTabSchema = z.enum([
  'all',
  'in_progress',
  'completed',
  'failed',
]);

export type ReviewFilterTab = z.infer<typeof ReviewFilterTabSchema>;

export const CONSENT_TEXT =
  "Code from pull requests in this repository, including related files, will be sent to Google's Gemini API using your key. On the unpaid tier Google may use it to improve its products and human reviewers may read it. Do not enable this for confidential code.";

export const ACTIVE_REVIEW_STATUSES: ReadonlySet<ReviewStatus> = new Set([
  'QUEUED',
  'FETCHING',
  'ANALYZING',
  'VALIDATING',
  'PUBLISHING',
]);
