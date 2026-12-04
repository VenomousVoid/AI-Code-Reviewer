import type { SettingsKeyStatus } from '@shared/schemas.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Trash2 } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/app/AuthContext';
import { ErrorState } from '@/components/StateViews';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';

interface SettingsViewProps {
  keyStatus?: SettingsKeyStatus;
  isLoading: boolean;
  errorMessage?: string | null;
  onRetry: () => void;
  onSaveKey: (apiKey: string) => Promise<void> | void;
  saving: boolean;
  onDeleteKey: () => Promise<void> | void;
  deleting: boolean;
}

export function SettingsView({
  keyStatus,
  isLoading,
  errorMessage,
  onRetry,
  onSaveKey,
  saving,
  onDeleteKey,
  deleting,
}: SettingsViewProps) {
  const [apiKeyInput, setApiKeyInput] = React.useState('');
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);

  if (errorMessage) {
    return <ErrorState message={errorMessage} onRetry={onRetry} />;
  }

  if (isLoading || !keyStatus) {
    return (
      <Card className="max-w-xl">
        <CardHeader>
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-72" />
        </CardHeader>
        <CardContent className="space-y-4">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-28" />
        </CardContent>
      </Card>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKeyInput.trim();
    if (!trimmed) return;
    await onSaveKey(trimmed);
    setApiKeyInput('');
  };

  return (
    <div className="max-w-xl space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Gemini API key</CardTitle>
          <CardDescription>
            Your key is encrypted at rest and used exclusively for reviews on repositories you enable.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-5">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background px-4 py-3">
            <div className="flex items-center gap-2.5">
              <KeyRound className="h-4 w-4 text-text-muted" strokeWidth={1.75} />
              {keyStatus.hasKey && keyStatus.last4 ? (
                <span className="text-[14px] text-text">
                  Saved key ending in{' '}
                  <span className="font-mono font-medium">
                    ••••{keyStatus.last4}
                  </span>
                </span>
              ) : (
                <span className="text-[14px] text-text-muted">No key saved</span>
              )}
            </div>

            {keyStatus.hasKey ? (
              <Button
                variant="danger"
                size="sm"
                onClick={() => setConfirmDeleteOpen(true)}
                disabled={deleting}
              >
                <Trash2 className="h-4 w-4" strokeWidth={1.75} />
                <span>Delete</span>
              </Button>
            ) : null}
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="gemini-api-key">
                {keyStatus.hasKey ? 'Replace Gemini API key' : 'Gemini API key'}
              </Label>
              <Input
                id="gemini-api-key"
                type="password"
                autoComplete="off"
                placeholder="AIza..."
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                disabled={saving}
              />
            </div>

            <Button
              type="submit"
              variant="primary"
              disabled={saving || apiKeyInput.trim().length < 10}
            >
              {saving
                ? 'Validating and saving...'
                : keyStatus.hasKey
                  ? 'Replace key'
                  : 'Save key'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Dialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Gemini API key</DialogTitle>
            <DialogDescription>
              Automated reviews on repositories where you are the review owner will fail until a new key is saved.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="secondary"
              onClick={() => setConfirmDeleteOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deleting}
              onClick={async () => {
                await onDeleteKey();
                setConfirmDeleteOpen(false);
              }}
            >
              {deleting ? 'Deleting...' : 'Delete key'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function SettingsPage() {
  const { refreshUser } = useAuth();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['settings', 'gemini-key'],
    queryFn: () => api.getGeminiKeyStatus(),
  });

  const saveMutation = useMutation({
    mutationFn: (apiKey: string) => api.saveGeminiKey(apiKey),
    onSuccess: async (status) => {
      queryClient.setQueryData(['settings', 'gemini-key'], status);
      await refreshUser();
      toast.success('Gemini API key validated and saved.');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to save Gemini API key.');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteGeminiKey(),
    onSuccess: async (status) => {
      queryClient.setQueryData(['settings', 'gemini-key'], status);
      await refreshUser();
      toast.success('Gemini API key deleted.');
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to delete Gemini API key.');
    },
  });

  return (
    <SettingsView
      keyStatus={query.data}
      isLoading={query.isLoading}
      errorMessage={query.error instanceof Error ? query.error.message : null}
      onRetry={() => void query.refetch()}
      onSaveKey={async (apiKey) => {
        await saveMutation.mutateAsync(apiKey);
      }}
      saving={saveMutation.isPending}
      onDeleteKey={async () => {
        await deleteMutation.mutateAsync();
      }}
      deleting={deleteMutation.isPending}
    />
  );
}
