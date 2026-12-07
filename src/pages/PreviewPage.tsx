import {
  ACTIVE_REVIEW_STATUSES,
  type DashboardResponse,
  type RepositoryDto,
  type ReviewDetailDto,
  type ReviewFilterTab,
  type SettingsKeyStatus,
} from '@shared/schemas.ts';
import * as React from 'react';
import { Route, Routes, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/ui/button';
import { DashboardView } from '@/pages/DashboardPage';
import { LoginView } from '@/pages/LoginPage';
import { RepositoriesView } from '@/pages/RepositoriesPage';
import { ReviewDetailView } from '@/pages/ReviewDetailPage';
import { SettingsView } from '@/pages/SettingsPage';

type PreviewStateMode =
  | 'populated'
  | 'loading'
  | 'empty'
  | 'partial'
  | 'error'
  | 'retry-waiting'
  | 'failed-analyzing'
  | 'failed-legacy';

const FIXTURE_USER = {
  login: 'octocat',
  avatarUrl: null,
};

const FIXTURE_NEXT_RUN_AT = new Date(Date.now() + 30_000).toISOString();

const FIXTURE_REPOS: RepositoryDto[] = [
  {
    id: 'repo-1',
    githubRepoId: '101',
    fullName: 'acme/web-checkout',
    isPrivate: true,
    enabled: true,
    autoPublish: true,
    isAdmin: true,
    consentAt: '2026-11-28T10:00:00.000Z',
    reviewOwnerLogin: 'octocat',
  },
  {
    id: 'repo-2',
    githubRepoId: '102',
    fullName: 'acme/api-gateway',
    isPrivate: true,
    enabled: false,
    autoPublish: true,
    isAdmin: true,
    consentAt: null,
    reviewOwnerLogin: null,
  },
  {
    id: 'repo-3',
    githubRepoId: '103',
    fullName: 'acme/design-tokens',
    isPrivate: false,
    enabled: true,
    autoPublish: false,
    isAdmin: false,
    consentAt: '2026-11-20T09:15:00.000Z',
    reviewOwnerLogin: 'maintainer',
  },
];

const FIXTURE_REVIEWS: DashboardResponse['reviews'] = [
  {
    id: 'rev-1',
    repositoryId: 'repo-1',
    repositoryFullName: 'acme/web-checkout',
    prNumber: 418,
    prTitle: 'Handle idempotency keys on Stripe payment intent retry',
    prUrl: 'https://github.com/acme/web-checkout/pull/418',
    headSha: '9f4c2a1e8b7d6c5a4f3e2d1c0b9a8f7e6d5c4b3a',
    status: 'COMPLETED',
    publishStatus: 'PUBLISHED',
    findingsCount: 2,
    updatedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
  },
  {
    id: 'rev-2',
    repositoryId: 'repo-1',
    repositoryFullName: 'acme/web-checkout',
    prNumber: 419,
    prTitle: 'Validate webhook timestamp tolerance before signature check',
    prUrl: 'https://github.com/acme/web-checkout/pull/419',
    headSha: '4e1a9d7c2b5f8a3e6d1c4b9a7f2e5d8c3a6b9e1f',
    status: 'ANALYZING',
    publishStatus: 'PENDING',
    findingsCount: 0,
    updatedAt: new Date(Date.now() - 45_000).toISOString(),
  },
  {
    id: 'rev-3',
    repositoryId: 'repo-3',
    repositoryFullName: 'acme/design-tokens',
    prNumber: 92,
    prTitle: 'Migrate token compiler to TypeScript strict mode',
    prUrl: 'https://github.com/acme/design-tokens/pull/92',
    headSha: '1c7d8e9f0a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d',
    status: 'FAILED',
    publishStatus: 'FAILED',
    findingsCount: 0,
    updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
  },
];

const FIXTURE_DETAIL: ReviewDetailDto = {
  ...FIXTURE_REVIEWS[0],
  baseSha: '1234567890abcdef1234567890abcdef12345678',
  attempts: 1,
  maxAttempts: 3,
  nextRunAt: FIXTURE_NEXT_RUN_AT,
  failedStage: null,
  errorCode: null,
  errorMessage: null,
  githubReviewId: '8829103',
  coverage: {
    notes: [
      'Analyzed 8 changed TypeScript files and 14 direct import/caller snippets.',
    ],
    truncated: false,
    filesAnalyzed: 8,
    totalFiles: 9,
    changedTsJsFiles: 8,
    sourceFilesLoaded: 142,
    contextChars: 24680,
    tokenEstimate: 6170,
    snippets: [
      {
        path: 'src/payments/stripeClient.ts',
        startLine: 80,
        endLine: 98,
        symbol: 'createPaymentIntent',
        reason: 'enclosing_symbol',
      },
      {
        path: 'src/checkout/retryOrder.ts',
        startLine: 41,
        endLine: 55,
        symbol: 'retryOrderPayment',
        reason: 'caller',
      },
    ],
    unresolved: [],
  },
  metrics: {
    acceptedCount: 2,
    rejectedCount: 1,
    totalTokens: 18420,
    latencyMs: 4120,
    requestCount: 1,
    retryCount: 0,
  },
  canRetry: false,
  createdAt: new Date(Date.now() - 15 * 60_000).toISOString(),
  findings: [
    {
      id: 'f-1',
      fingerprint: 'fp-1',
      category: 'correctness',
      severity: 'high',
      confidence: 'high',
      title: 'Idempotency key reused across distinct cart totals',
      explanation:
        'createPaymentIntent builds the idempotency key solely from orderId, so updating line-item quantities before retry sends a mismatched amount with the previous key.',
      impact:
        'Stripe rejects the retry with an idempotency mismatch error, blocking checkout completion for customers who modify their cart after a transient failure.',
      suggestion:
        'Include a deterministic hash of the currency and amount in the idempotency key or rotate the attempt identifier whenever cart totals change.',
      path: 'src/payments/stripeClient.ts',
      startLine: 84,
      endLine: 92,
      evidence: [
        {
          path: 'src/payments/stripeClient.ts',
          startLine: 84,
          endLine: 92,
          reason: 'Key constructed from orderId without amount or revision hash',
        },
        {
          path: 'src/checkout/retryOrder.ts',
          startLine: 41,
          endLine: 53,
          reason: 'Mutates order amount prior to calling createPaymentIntent',
        },
      ],
      publishedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    },
    {
      id: 'f-2',
      fingerprint: 'fp-2',
      category: 'error-handling',
      severity: 'medium',
      confidence: 'medium',
      title: 'Unhandled null return when lookupPaymentMethod misses cache',
      explanation:
        'getCachedPaymentMethod returns null on cache miss, and the caller accesses method.brand without a guard.',
      impact:
        'Throws a TypeError during checkout rendering for returning customers whose cached payment metadata expired.',
      suggestion:
        'Guard against null and fall back to fetching the payment method record from the repository.',
      path: 'src/checkout/summary.ts',
      startLine: 29,
      endLine: 34,
      evidence: [
        {
          path: 'src/checkout/summary.ts',
          startLine: 29,
          endLine: 34,
          reason: 'Direct property access on nullable return value',
        },
      ],
      publishedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    },
  ],
};

function PreviewToolbar({
  mode,
  setMode,
}: {
  mode: PreviewStateMode;
  setMode: (mode: PreviewStateMode) => void;
}) {
  const navigate = useNavigate();

  return (
    <div className="border-b border-border bg-surface px-4 py-2 text-[12px]">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-semibold text-primary">
            DEV PREVIEW
          </span>
          <span className="text-text-muted">/</span>
          <Button variant="ghost" size="sm" onClick={() => navigate('/__preview/login')}>
            Login
          </Button>
          <Button variant="ghost" size="sm" onClick={() => navigate('/__preview/dashboard')}>
            Dashboard
          </Button>
          <Button variant="ghost" size="sm" onClick={() => navigate('/__preview/reviews/rev-1')}>
            Review Detail
          </Button>
          <Button variant="ghost" size="sm" onClick={() => navigate('/__preview/repositories')}>
            Repositories
          </Button>
          <Button variant="ghost" size="sm" onClick={() => navigate('/__preview/settings')}>
            Settings
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {([
            'populated',
            'loading',
            'empty',
            'partial',
            'error',
            'retry-waiting',
            'failed-analyzing',
            'failed-legacy',
          ] as const).map((item) => (
            <Button
              key={item}
              variant={mode === item ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setMode(item)}
            >
              {item.replaceAll('-', ' ')}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function PreviewPage() {
  const navigate = useNavigate();
  const [mode, setMode] = React.useState<PreviewStateMode>('populated');
  const [tab, setTab] = React.useState<ReviewFilterTab>('all');
  const [page, setPage] = React.useState(1);
  const [repos, setRepos] = React.useState<RepositoryDto[]>(FIXTURE_REPOS);
  const [keyStatus, setKeyStatus] = React.useState<SettingsKeyStatus>({
    hasKey: true,
    last4: '9a3f',
    updatedAt: new Date().toISOString(),
  });

  const filteredReviews = FIXTURE_REVIEWS.filter((r) => {
    if (tab === 'in_progress') return ACTIVE_REVIEW_STATUSES.has(r.status);
    if (tab === 'completed') return r.status === 'COMPLETED' || r.status === 'PARTIALLY_COMPLETED';
    if (tab === 'failed') return r.status === 'FAILED';
    return true;
  });

  const dashboardData: DashboardResponse | undefined =
    mode === 'loading'
      ? undefined
      : mode === 'empty'
        ? {
            stats: {
              reviewsLast30Days: 0,
              findingsLast30Days: 0,
              failedReviews: 0,
              enabledRepositories: 0,
            },
            reviews: [],
            total: 0,
            page: 1,
            pageSize: 20,
          }
        : {
            stats: {
              reviewsLast30Days: 14,
              findingsLast30Days: 19,
              failedReviews: 1,
              enabledRepositories: 2,
            },
            reviews: filteredReviews,
            total: filteredReviews.length,
            page,
            pageSize: 20,
          };

  const detailData: ReviewDetailDto | undefined =
    mode === 'loading'
      ? undefined
      : mode === 'retry-waiting'
        ? {
            ...FIXTURE_DETAIL,
            status: 'QUEUED',
            attempts: 1,
            nextRunAt: FIXTURE_NEXT_RUN_AT,
            errorCode: 'UPSTREAM_5XX',
            errorMessage: 'GitHub returned a temporary server error.',
            failedStage: 'ANALYZING',
            canRetry: false,
            findings: [],
          }
        : mode === 'failed-analyzing'
          ? {
              ...FIXTURE_DETAIL,
              status: 'FAILED',
              attempts: 3,
              publishStatus: 'FAILED',
              errorCode: 'UPSTREAM_5XX',
              errorMessage: 'The analysis request failed after the final attempt.',
              failedStage: 'ANALYZING',
              canRetry: true,
              findings: [],
            }
          : mode === 'failed-legacy'
            ? {
                ...FIXTURE_DETAIL,
                status: 'FAILED',
                attempts: 3,
                errorCode: 'UPSTREAM_5XX',
                errorMessage: 'This older job has no recorded failed stage.',
                failedStage: null,
                canRetry: true,
                findings: [],
              }
            : mode === 'partial'
        ? {
            ...FIXTURE_DETAIL,
            status: 'PARTIALLY_COMPLETED',
            canRetry: true,
            coverage: {
              notes: [
                'Changed files exceeded the 30-file limit (34 files); analyzed the 30 largest TypeScript diffs.',
                '2 dynamic imports could not be resolved statically.',
              ],
            },
          }
        : mode === 'empty'
          ? {
              ...FIXTURE_DETAIL,
              findings: [],
              publishStatus: 'NOTHING_TO_PUBLISH',
            }
          : mode === 'error'
            ? {
                ...FIXTURE_DETAIL,
                status: 'FAILED',
                publishStatus: 'FAILED',
                canRetry: true,
                errorCode: 'INVALID_GEMINI_KEY',
                errorMessage:
                  'The review owner Gemini API key was rejected. Update the key in Settings and retry.',
                findings: [],
              }
            : FIXTURE_DETAIL;

  const shellWrap = (title: string, children: React.ReactNode) => (
    <AppShell
      title={title}
      user={FIXTURE_USER}
      githubAppSlug="ai-code-reviewer"
      basePath="/__preview"
      onSignOut={() => navigate('/__preview/login')}
    >
      {children}
    </AppShell>
  );

  return (
    <div className="min-h-screen bg-background text-text">
      <PreviewToolbar mode={mode} setMode={setMode} />
      <Routes>
        <Route
          path="login"
          element={
            <LoginView
              configured={mode !== 'error'}
              isLoading={mode === 'loading'}
              loginHref="/__preview/dashboard"
            />
          }
        />
        <Route
          path="dashboard"
          element={shellWrap(
            'Dashboard',
            <DashboardView
              data={dashboardData}
              isLoading={mode === 'loading'}
              errorMessage={mode === 'error' ? 'Failed to fetch dashboard data.' : null}
              activeTab={tab}
              onTabChange={setTab}
              page={page}
              onPageChange={setPage}
              onRetry={() => setMode('populated')}
              onSelectReview={(id) => navigate(`/__preview/reviews/${id}`)}
              repositoriesHref="/__preview/repositories"
            />,
          )}
        />
        <Route
          path="reviews/:id"
          element={shellWrap(
            'Review Detail',
            <ReviewDetailView
              review={detailData}
              isLoading={mode === 'loading'}
              errorMessage={null}
              onRetryFetch={() => setMode('populated')}
              onRetryJob={() => toast.info('Preview retry triggered.')}
              onCancelJob={() => toast.info('Preview cancellation triggered.')}
              backHref="/__preview/dashboard"
            />,
          )}
        />
        <Route
          path="repositories"
          element={shellWrap(
            'Repositories',
            <RepositoriesView
              repositories={mode === 'loading' ? undefined : mode === 'empty' ? [] : repos}
              hasGeminiKey={keyStatus.hasKey}
              isLoading={mode === 'loading'}
              errorMessage={mode === 'error' ? 'Unable to load repositories.' : null}
              onRetry={() => setMode('populated')}
              onSync={() => toast.success('Preview sync complete.')}
              syncing={false}
              settingsHref="/__preview/settings"
              onToggleEnabled={(repo, nextEnabled, consentAccepted) => {
                setRepos((prev) =>
                  prev.map((r) =>
                    r.id === repo.id
                      ? {
                          ...r,
                          enabled: nextEnabled,
                          consentAt:
                            r.consentAt ??
                            (consentAccepted ? new Date().toISOString() : null),
                          reviewOwnerLogin: nextEnabled ? FIXTURE_USER.login : r.reviewOwnerLogin,
                        }
                      : r,
                  ),
                );
              }}
              onToggleAutoPublish={(repo, nextAutoPublish) => {
                setRepos((prev) =>
                  prev.map((r) =>
                    r.id === repo.id ? { ...r, autoPublish: nextAutoPublish } : r,
                  ),
                );
              }}
            />,
          )}
        />
        <Route
          path="settings"
          element={shellWrap(
            'Settings',
            <SettingsView
              keyStatus={
                mode === 'loading'
                  ? undefined
                  : mode === 'empty'
                    ? { hasKey: false, last4: null, updatedAt: null }
                    : keyStatus
              }
              isLoading={mode === 'loading'}
              errorMessage={mode === 'error' ? 'Failed to load key status.' : null}
              onRetry={() => setMode('populated')}
              onSaveKey={(apiKey) => {
                setKeyStatus({
                  hasKey: true,
                  last4: apiKey.slice(-4),
                  updatedAt: new Date().toISOString(),
                });
                toast.success('Preview key saved.');
              }}
              saving={false}
              onDeleteKey={() => {
                setKeyStatus({ hasKey: false, last4: null, updatedAt: null });
                toast.success('Preview key deleted.');
              }}
              deleting={false}
            />,
          )}
        />
        <Route
          path="*"
          element={shellWrap(
            'Dashboard',
            <DashboardView
              data={dashboardData}
              isLoading={mode === 'loading'}
              errorMessage={mode === 'error' ? 'Failed to fetch dashboard data.' : null}
              activeTab={tab}
              onTabChange={setTab}
              page={page}
              onPageChange={setPage}
              onRetry={() => setMode('populated')}
              onSelectReview={(id) => navigate(`/__preview/reviews/${id}`)}
              repositoriesHref="/__preview/repositories"
            />,
          )}
        />
      </Routes>
    </div>
  );
}
