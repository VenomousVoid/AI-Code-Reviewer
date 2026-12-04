import { AlertCircle, FolderGit2, RefreshCw } from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export function ErrorState({
  title = 'Unable to load data',
  message,
  onRetry,
  retrying = false,
}: {
  title?: string;
  message: string;
  onRetry: () => void;
  retrying?: boolean;
}) {
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-4 pt-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-danger" strokeWidth={1.75} />
          <div>
            <p className="font-medium text-text">{title}</p>
            <p className="mt-1 text-[13px] text-text-muted">{message}</p>
          </div>
        </div>
        <Button variant="secondary" onClick={onRetry} disabled={retrying}>
          <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
          <span>{retrying ? 'Retrying...' : 'Retry'}</span>
        </Button>
      </CardContent>
    </Card>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-4 py-10 sm:items-center sm:text-center">
        <FolderGit2 className="h-6 w-6 text-text-muted" strokeWidth={1.75} />
        <div className="max-w-md space-y-1">
          <p className="font-medium text-text">{title}</p>
          <p className="text-[13px] text-text-muted">{description}</p>
        </div>
        {action ? <div className="pt-1">{action}</div> : null}
      </CardContent>
    </Card>
  );
}
