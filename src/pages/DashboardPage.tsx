import {
  ACTIVE_REVIEW_STATUSES,
  type DashboardResponse,
  type ReviewFilterTab,
} from '@shared/schemas.ts';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import * as React from 'react';
import { Link, useNavigate } from 'react-router';
import { EmptyState, ErrorState } from '@/components/StateViews';
import { PublishStatusLabel, ReviewStatusLabel } from '@/components/StatusBadge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { cn, formatRelativeTime, shortSha } from '@/lib/utils';

interface DashboardViewProps {
  data?: DashboardResponse;
  isLoading: boolean;
  errorMessage?: string | null;
  activeTab: ReviewFilterTab;
  onTabChange: (tab: ReviewFilterTab) => void;
  page: number;
  onPageChange: (page: number) => void;
  onRetry: () => void;
  onSelectReview: (id: string) => void;
  repositoriesHref?: string;
}

const STAT_CARDS = [
  { key: 'reviewsLast30Days', label: 'Reviews in last 30 days' },
  { key: 'findingsLast30Days', label: 'Findings in last 30 days' },
  { key: 'failedReviews', label: 'Failed reviews' },
  { key: 'enabledRepositories', label: 'Enabled repositories' },
] as const;

export function DashboardView({
  data,
  isLoading,
  errorMessage,
  activeTab,
  onTabChange,
  page,
  onPageChange,
  onRetry,
  onSelectReview,
  repositoriesHref = '/repositories',
}: DashboardViewProps) {
  if (errorMessage) {
    return <ErrorState message={errorMessage} onRetry={onRetry} />;
  }

  if (isLoading || !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STAT_CARDS.map((card) => (
            <Card key={card.key}>
              <CardContent className="pt-5">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="mt-3 h-8 w-16" />
              </CardContent>
            </Card>
          ))}
        </div>
        <Card>
          <CardContent className="space-y-3 pt-5">
            <Skeleton className="h-9 w-72" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </CardContent>
        </Card>
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const showPagination = data.total > data.pageSize;

  return (
    <div className="space-y-6">
      {/* Stat Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {STAT_CARDS.map((card) => (
          <Card key={card.key}>
            <CardContent className="pt-5">
              <p className="text-[13px] text-text-muted">{card.label}</p>
              <p className="mt-2 text-[30px] font-semibold leading-tight tracking-tight tabular-nums text-text">
                {data.stats[card.key]}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Reviews Filter & Table */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            value={activeTab}
            onValueChange={(val) => onTabChange(val as ReviewFilterTab)}
          >
            <TabsList>
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="in_progress">In progress</TabsTrigger>
              <TabsTrigger value="completed">Completed</TabsTrigger>
              <TabsTrigger value="failed">Failed</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {data.reviews.length === 0 ? (
          <EmptyState
            title={
              activeTab === 'all'
                ? 'No pull request reviews yet'
                : 'No matching reviews'
            }
            description={
              activeTab === 'all'
                ? 'Enable a repository and open or update a pull request to start receiving automated reviews.'
                : 'Try switching to another filter tab to view reviews in other states.'
            }
            action={
              activeTab === 'all' ? (
                <Link
                  to={repositoriesHref}
                  className={cn(buttonVariants({ variant: 'primary', size: 'sm' }))}
                >
                  Configure repositories
                </Link>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onTabChange('all')}
                >
                  Show all reviews
                </Button>
              )
            }
          />
        ) : (
          <Card>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[14px]">
                <thead>
                  <tr className="border-b border-border text-[13px] text-text-muted">
                    <th className="px-4 py-3 font-medium">Repository</th>
                    <th className="px-4 py-3 font-medium">PR</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Publish status</th>
                    <th className="px-4 py-3 text-right font-medium">Findings</th>
                    <th className="px-4 py-3 text-right font-medium">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.reviews.map((review) => (
                    <tr
                      key={review.id}
                      tabIndex={0}
                      role="link"
                      onClick={() => onSelectReview(review.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectReview(review.id);
                        }
                      }}
                      className="cursor-pointer transition-colors duration-150 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-inset"
                    >
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[13px] text-text">
                        {review.repositoryFullName}
                      </td>
                      <td className="max-w-xs px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[13px] text-text-muted tabular-nums">
                            #{review.prNumber}
                          </span>
                          <span className="truncate font-medium text-text">
                            {review.prTitle}
                          </span>
                          <span className="hidden font-mono text-[12px] text-text-muted sm:inline">
                            {shortSha(review.headSha)}
                          </span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <ReviewStatusLabel status={review.status} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <PublishStatusLabel
                          status={review.publishStatus}
                          hasUnpublishedFindings={
                            review.publishStatus === 'DISABLED' && review.findingsCount > 0
                          }
                        />
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-[13px] tabular-nums text-text">
                        {review.findingsCount}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-[13px] tabular-nums text-text-muted">
                        {formatRelativeTime(review.updatedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {showPagination ? (
              <div className="flex items-center justify-between border-t border-border px-4 py-3">
                <span className="text-[13px] tabular-nums text-text-muted">
                  Page {page} of {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onPageChange(page - 1)}
                    disabled={page <= 1}
                  >
                    <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
                    <span>Previous</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onPageChange(page + 1)}
                    disabled={page >= totalPages}
                  >
                    <span>Next</span>
                    <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>
        )}
      </div>
    </div>
  );
}

export function DashboardPage() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = React.useState<ReviewFilterTab>('all');
  const [page, setPage] = React.useState(1);

  const query = useQuery({
    queryKey: ['dashboard', activeTab, page],
    queryFn: () => api.getDashboard({ status: activeTab, page }),
    refetchInterval: (q) => {
      const reviews = q.state.data?.reviews ?? [];
      const hasActive = reviews.some((r) => ACTIVE_REVIEW_STATUSES.has(r.status));
      return hasActive ? 5000 : false;
    },
  });

  const handleTabChange = (tab: ReviewFilterTab) => {
    setActiveTab(tab);
    setPage(1);
  };

  return (
    <DashboardView
      data={query.data}
      isLoading={query.isLoading}
      errorMessage={query.error instanceof Error ? query.error.message : null}
      activeTab={activeTab}
      onTabChange={handleTabChange}
      page={page}
      onPageChange={setPage}
      onRetry={() => void query.refetch()}
      onSelectReview={(id) => navigate(`/reviews/${id}`)}
    />
  );
}
