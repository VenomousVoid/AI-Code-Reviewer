import type { DashboardResponse } from '@shared/schemas.ts';
import * as React from 'react';
import { AppShell } from '@/components/AppShell';
import { PublishStatusLabel, ReviewStatusLabel } from '@/components/StatusBadge';
import { Card, CardContent } from '@/components/ui/card';
import { formatRelativeTime, shortSha } from '@/lib/utils';
import { DashboardView } from '@/pages/DashboardPage';

const PREVIEW_NOW = Date.now();
const minutesAgo = (m: number) => new Date(PREVIEW_NOW - m * 60_000).toISOString();
const hoursAgo = (h: number) => new Date(PREVIEW_NOW - h * 3_600_000).toISOString();
const daysAgo = (d: number) => new Date(PREVIEW_NOW - d * 86_400_000).toISOString();

const PREVIEW_USER = {
  login: 'octocat',
  avatarUrl: null,
};

const PREVIEW_REVIEWS: DashboardResponse['reviews'] = [
  {
    id: 'ex-1',
    repositoryId: 'ex-repo-todo',
    repositoryFullName: 'todo-app',
    prNumber: 42,
    prTitle: 'Add due date reminders',
    prUrl: 'https://github.com/example/todo-app/pull/42',
    headSha: '7c4e1a9d2b5f8a3e6d1c4b9a7f2e5d8c3a6b9e1f',
    status: 'COMPLETED',
    publishStatus: 'PUBLISHED',
    findingsCount: 2,
    updatedAt: minutesAgo(18),
  },
  {
    id: 'ex-2',
    repositoryId: 'ex-repo-weather',
    repositoryFullName: 'weather-api',
    prNumber: 87,
    prTitle: 'Cache forecast responses',
    prUrl: 'https://github.com/example/weather-api/pull/87',
    headSha: '3a9f2c1e8b7d6c5a4f3e2d1c0b9a8f7e6d5c4b3a',
    status: 'COMPLETED',
    publishStatus: 'PUBLISHED',
    findingsCount: 1,
    updatedAt: hoursAgo(2),
  },
  {
    id: 'ex-3',
    repositoryId: 'ex-repo-portfolio',
    repositoryFullName: 'portfolio-site',
    prNumber: 15,
    prTitle: 'Update contact form',
    prUrl: 'https://github.com/example/portfolio-site/pull/15',
    headSha: 'd1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0',
    status: 'COMPLETED',
    publishStatus: 'NOTHING_TO_PUBLISH',
    findingsCount: 0,
    updatedAt: hoursAgo(5),
  },
  {
    id: 'ex-4',
    repositoryId: 'ex-repo-todo',
    repositoryFullName: 'todo-app',
    prNumber: 41,
    prTitle: 'Fix login redirect',
    prUrl: 'https://github.com/example/todo-app/pull/41',
    headSha: '5f6e7d8c9b0a1f2e3d4c5b6a7f8e9d0c1b2a3f4e',
    status: 'FAILED',
    publishStatus: 'FAILED',
    findingsCount: 0,
    updatedAt: daysAgo(1),
  },
  {
    id: 'ex-5',
    repositoryId: 'ex-repo-chat',
    repositoryFullName: 'chat-server',
    prNumber: 129,
    prTitle: 'Paginate message history',
    prUrl: 'https://github.com/example/chat-server/pull/129',
    headSha: '8b7a6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b',
    status: 'ANALYZING',
    publishStatus: 'PENDING',
    findingsCount: 0,
    updatedAt: minutesAgo(4),
  },
  {
    id: 'ex-6',
    repositoryId: 'ex-repo-weather',
    repositoryFullName: 'weather-api',
    prNumber: 84,
    prTitle: 'Rename unit helpers',
    prUrl: 'https://github.com/example/weather-api/pull/84',
    headSha: '2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d',
    status: 'PARTIALLY_COMPLETED',
    publishStatus: 'DISABLED',
    findingsCount: 1,
    updatedAt: daysAgo(3),
  },
];

function computeStats(rows: DashboardResponse['reviews']): DashboardResponse['stats'] {
  return {
    reviewsLast30Days: rows.length,
    findingsLast30Days: rows.reduce((sum, r) => sum + r.findingsCount, 0),
    failedReviews: rows.filter((r) => r.status === 'FAILED').length,
    enabledRepositories: new Set(rows.map((r) => r.repositoryFullName)).size,
  };
}

// Counts strictly agree with all 6 desktop rows (including row 4: FAILED)
const PREVIEW_DATA: DashboardResponse = {
  stats: computeStats(PREVIEW_REVIEWS),
  reviews: PREVIEW_REVIEWS,
  total: PREVIEW_REVIEWS.length,
  page: 1,
  pageSize: 20,
};

// Mobile preview displays 3 real rows including the FAILED row so stats match visible rows
const MOBILE_ROWS = [PREVIEW_REVIEWS[0], PREVIEW_REVIEWS[1], PREVIEW_REVIEWS[3]];
const MOBILE_STATS = computeStats(MOBILE_ROWS);

const MOBILE_STAT_CARDS = [
  { key: 'reviewsLast30Days', label: 'Reviews (30d)' },
  { key: 'findingsLast30Days', label: 'Findings (30d)' },
  { key: 'failedReviews', label: 'Failed reviews' },
  { key: 'enabledRepositories', label: 'Enabled repos' },
] as const;

const DESIGN_WIDTH = 1280;
const DESIGN_HEIGHT = 760;
const NOOP = () => {};

export function DashboardPreview() {
  const viewportRef = React.useRef<HTMLDivElement>(null);
  const [scale, setScale] = React.useState(1096 / DESIGN_WIDTH);

  React.useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const updateScale = () => {
      const width = el.getBoundingClientRect().width;
      if (width > 0) {
        setScale(Math.min(1, width / DESIGN_WIDTH));
      }
    };

    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const scaledHeight = Math.round(DESIGN_HEIGHT * scale);

  return (
    <div className="landing-preview-frame tilt">
      {/* Desktop scaled 1280px preview (media-query isolated) */}
      <div className="preview-desktop-wrap">
        <div
          ref={viewportRef}
          className="landing-preview-viewport"
          style={{ height: `${scaledHeight}px` }}
          inert
          aria-label="Example dashboard preview showing pull request reviews"
        >
          <div
            className="landing-preview-scaled preview-desktop-shell"
            style={{ transform: `scale(${scale})` }}
          >
            <AppShell
              title="Dashboard"
              user={PREVIEW_USER}
              githubAppSlug={null}
              onSignOut={NOOP}
              basePath="/preview-inert"
            >
              <DashboardView
                data={PREVIEW_DATA}
                isLoading={false}
                activeTab="all"
                onTabChange={NOOP}
                page={1}
                onPageChange={NOOP}
                onRetry={NOOP}
                onSelectReview={NOOP}
                repositoriesHref="/repositories"
              />
            </AppShell>
          </div>
        </div>
      </div>

      {/* Phone preview: real stat cards in 2x2 grid + 3 readable review rows */}
      <div
        className="preview-mobile-wrap"
        inert
        aria-label="Example dashboard preview showing pull request reviews"
      >
        <div className="preview-mobile-inner">
          <div className="preview-mobile-header">
            <span className="preview-mobile-title">Dashboard</span>
          </div>

          <div className="preview-mobile-stats">
            {MOBILE_STAT_CARDS.map((card) => (
              <Card key={card.key}>
                <CardContent className="p-3.5 pt-3.5">
                  <p className="text-[13px] leading-snug text-text-muted">{card.label}</p>
                  <p className="mt-1.5 text-[24px] font-semibold leading-tight tracking-tight tabular-nums text-text">
                    {MOBILE_STATS[card.key]}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>

          <div className="preview-mobile-rows">
            {MOBILE_ROWS.map((review) => (
              <div key={review.id} className="preview-mobile-row">
                <div className="flex items-center justify-between gap-2 text-[13px] text-text-muted">
                  <span className="truncate font-mono text-text">
                    {review.repositoryFullName}
                  </span>
                  <span className="shrink-0 font-mono tabular-nums">
                    #{review.prNumber} · {shortSha(review.headSha)}
                  </span>
                </div>
                <p className="mt-1 text-[14px] font-medium leading-snug text-text">
                  {review.prTitle}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <ReviewStatusLabel status={review.status} />
                    <PublishStatusLabel status={review.publishStatus} />
                  </div>
                  <span className="text-[13px] tabular-nums text-text-muted">
                    {review.findingsCount}{' '}
                    {review.findingsCount === 1 ? 'finding' : 'findings'} ·{' '}
                    {formatRelativeTime(review.updatedAt)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
