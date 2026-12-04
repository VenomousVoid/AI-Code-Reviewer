import { CONSENT_TEXT, type RepositoryDto } from '@shared/schemas.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, RefreshCw } from 'lucide-react';
import * as React from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { useAuth } from '@/app/AuthContext';
import { EmptyState, ErrorState } from '@/components/StateViews';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';

interface RepositoriesViewProps {
  repositories?: RepositoryDto[];
  hasGeminiKey: boolean;
  isLoading: boolean;
  errorMessage?: string | null;
  onRetry: () => void;
  onSync: () => void;
  syncing: boolean;
  onToggleEnabled: (
    repo: RepositoryDto,
    nextEnabled: boolean,
    consentAccepted?: boolean,
  ) => void;
  onToggleAutoPublish: (repo: RepositoryDto, nextAutoPublish: boolean) => void;
  updatingId?: string | null;
  settingsHref?: string;
}

export function RepositoriesView({
  repositories,
  hasGeminiKey,
  isLoading,
  errorMessage,
  onRetry,
  onSync,
  syncing,
  onToggleEnabled,
  onToggleAutoPublish,
  updatingId,
  settingsHref = '/settings',
}: RepositoriesViewProps) {
  const [consentTarget, setConsentTarget] = React.useState<RepositoryDto | null>(null);
  const [consentChecked, setConsentChecked] = React.useState(false);

  if (errorMessage) {
    return <ErrorState message={errorMessage} onRetry={onRetry} />;
  }

  if (isLoading || !repositories) {
    return (
      <div className="space-y-4">
        <div className="flex justify-end">
          <Skeleton className="h-9 w-36" />
        </div>
        <Card>
          <CardContent className="space-y-3 pt-5">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </CardContent>
        </Card>
      </div>
    );
  }

  const handleEnableSwitch = (repo: RepositoryDto, nextEnabled: boolean) => {
    if (nextEnabled && !hasGeminiKey) {
      toast.error('Save a Gemini API key in Settings before enabling a repository.');
      return;
    }
    if (nextEnabled && !repo.consentAt) {
      setConsentChecked(false);
      setConsentTarget(repo);
      return;
    }
    onToggleEnabled(repo, nextEnabled);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!hasGeminiKey ? (
          <p className="text-[13px] text-text-muted">
            Save a Gemini API key in{' '}
            <Link
              to={settingsHref}
              className="font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              Settings
            </Link>{' '}
            before enabling repositories.
          </p>
        ) : (
          <p className="text-[13px] text-text-muted">
            Enable repositories to review incoming pull requests automatically.
          </p>
        )}

        <Button
          variant="secondary"
          size="sm"
          onClick={onSync}
          disabled={syncing}
        >
          <RefreshCw
            className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`}
            strokeWidth={1.75}
          />
          <span>{syncing ? 'Syncing...' : 'Sync'}</span>
        </Button>
      </div>

      {repositories.length === 0 ? (
        <EmptyState
          title="No repositories found"
          description="Install the GitHub App on one or more repositories, then sync your installations."
          action={
            <Button variant="primary" size="sm" onClick={onSync} disabled={syncing}>
              Sync repositories
            </Button>
          }
        />
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[14px]">
              <thead>
                <tr className="border-b border-border text-[13px] text-text-muted">
                  <th className="px-4 py-3 font-medium">Repository</th>
                  <th className="px-4 py-3 font-medium">Enabled</th>
                  <th className="px-4 py-3 font-medium">Auto-publish</th>
                  <th className="px-4 py-3 font-medium">Access</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {repositories.map((repo) => {
                  const busy = updatingId === repo.id;
                  const readOnlyReason = !repo.isAdmin
                    ? 'Admin permission required to change settings'
                    : !hasGeminiKey && !repo.enabled
                      ? 'Save a Gemini API key in Settings first'
                      : null;

                  return (
                    <tr key={repo.id}>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[13px] font-medium text-text">
                            {repo.fullName}
                          </span>
                          {repo.isPrivate ? (
                            <span className="inline-flex items-center gap-1 text-[12px] text-text-muted">
                              <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
                              <span>Private</span>
                            </span>
                          ) : (
                            <span className="text-[12px] text-text-muted">Public</span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        <Switch
                          aria-label={`Enable reviews for ${repo.fullName}`}
                          checked={repo.enabled}
                          disabled={!repo.isAdmin || busy}
                          onCheckedChange={(checked) => handleEnableSwitch(repo, checked)}
                        />
                      </td>

                      <td className="px-4 py-3.5">
                        <Switch
                          aria-label={`Auto-publish comments for ${repo.fullName}`}
                          checked={repo.autoPublish}
                          disabled={!repo.isAdmin || busy}
                          onCheckedChange={(checked) =>
                            onToggleAutoPublish(repo, checked)
                          }
                        />
                      </td>

                      <td className="px-4 py-3.5 text-[13px] text-text-muted">
                        {readOnlyReason ? (
                          <span>{readOnlyReason}</span>
                        ) : repo.reviewOwnerLogin ? (
                          <span>
                            Review owner:{' '}
                            <span className="font-mono text-text">
                              {repo.reviewOwnerLogin}
                            </span>
                          </span>
                        ) : (
                          <span>Admin</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* First-Enable Consent Dialog */}
      <Dialog
        open={Boolean(consentTarget)}
        onOpenChange={(open) => {
          if (!open) setConsentTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Enable reviews for{' '}
              <span className="font-mono">{consentTarget?.fullName}</span>
            </DialogTitle>
            <DialogDescription className="pt-2 leading-relaxed text-text">
              {CONSENT_TEXT}
            </DialogDescription>
          </DialogHeader>

          <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-background p-3">
            <Checkbox
              checked={consentChecked}
              onCheckedChange={(val) => setConsentChecked(val === true)}
              className="mt-0.5"
            />
            <span className="text-[13px] text-text">
              I understand that pull request code will be sent to Google&apos;s Gemini API using my stored key.
            </span>
          </label>

          <DialogFooter>
            <Button
              variant="secondary"
              onClick={() => setConsentTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!consentChecked}
              onClick={() => {
                if (consentTarget) {
                  onToggleEnabled(consentTarget, true, true);
                  setConsentTarget(null);
                }
              }}
            >
              Enable repository
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function RepositoriesPage() {
  const { user, refreshUser } = useAuth();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['repositories'],
    queryFn: () => api.getRepositories(),
  });

  const syncMutation = useMutation({
    mutationFn: () => api.syncRepositories(),
    onSuccess: (data) => {
      queryClient.setQueryData(['repositories'], data);
      toast.success('Repositories synced from GitHub.');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to sync repositories.');
    },
  });

  const updateMutation = useMutation({
    mutationFn: (vars: {
      id: string;
      enabled?: boolean;
      autoPublish?: boolean;
      consentAccepted?: boolean;
    }) =>
      api.updateRepository(vars.id, {
        ...(vars.enabled !== undefined ? { enabled: vars.enabled } : {}),
        ...(vars.autoPublish !== undefined ? { autoPublish: vars.autoPublish } : {}),
        ...(vars.consentAccepted !== undefined
          ? { consentAccepted: vars.consentAccepted }
          : {}),
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData<{ repositories: RepositoryDto[] }>(
        ['repositories'],
        (prev) =>
          prev
            ? {
                repositories: prev.repositories.map((r) =>
                  r.id === updated.id ? updated : r,
                ),
              }
            : prev,
      );
      void refreshUser();
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Repository settings updated.');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to update repository.');
    },
  });

  return (
    <RepositoriesView
      repositories={query.data?.repositories}
      hasGeminiKey={user?.hasGeminiKey ?? false}
      isLoading={query.isLoading}
      errorMessage={query.error instanceof Error ? query.error.message : null}
      onRetry={() => void query.refetch()}
      onSync={() => syncMutation.mutate()}
      syncing={syncMutation.isPending}
      updatingId={updateMutation.isPending ? updateMutation.variables?.id : null}
      onToggleEnabled={(repo, nextEnabled, consentAccepted) =>
        updateMutation.mutate({
          id: repo.id,
          enabled: nextEnabled,
          consentAccepted,
        })
      }
      onToggleAutoPublish={(repo, nextAutoPublish) =>
        updateMutation.mutate({
          id: repo.id,
          autoPublish: nextAutoPublish,
        })
      }
    />
  );
}
