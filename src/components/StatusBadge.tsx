import type { PublishStatus, ReviewStatus, Severity } from '@shared/schemas.ts';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Loader2,
  MinusCircle,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export function ReviewStatusLabel({ status }: { status: ReviewStatus }) {
  switch (status) {
    case 'QUEUED':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary">
          <Clock className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Queued</span>
        </span>
      );
    case 'FETCHING':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" strokeWidth={1.75} />
          <span>Fetching</span>
        </span>
      );
    case 'ANALYZING':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" strokeWidth={1.75} />
          <span>Analyzing</span>
        </span>
      );
    case 'VALIDATING':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" strokeWidth={1.75} />
          <span>Validating</span>
        </span>
      );
    case 'PUBLISHING':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" strokeWidth={1.75} />
          <span>Publishing</span>
        </span>
      );
    case 'COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-success">
          <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Completed</span>
        </span>
      );
    case 'PARTIALLY_COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-text">
          <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Partial</span>
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-danger">
          <XCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Failed</span>
        </span>
      );
    case 'SUPERSEDED':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-text-muted">
          <MinusCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Superseded</span>
        </span>
      );
  }
}

export function PublishStatusLabel({
  status,
  hasUnpublishedFindings = false,
}: {
  status: PublishStatus;
  hasUnpublishedFindings?: boolean;
}) {
  switch (status) {
    case 'PUBLISHED':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-success">
          <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Published</span>
        </span>
      );
    case 'PENDING':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-text-muted">
          <Clock className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Pending</span>
        </span>
      );
    case 'DISABLED':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-text-muted">
          <Ban className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>{hasUnpublishedFindings ? 'Not published' : 'Disabled'}</span>
        </span>
      );
    case 'NOTHING_TO_PUBLISH':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-text-muted">
          <MinusCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Nothing to publish</span>
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] text-danger">
          <XCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span>Publish failed</span>
        </span>
      );
  }
}

export function FindingPublishLabel({ published }: { published: boolean }) {
  return published ? (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-success">
      <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
      <span>Published</span>
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-text-muted">
      <Ban className="h-4 w-4 shrink-0" strokeWidth={1.75} />
      <span>Not published</span>
    </span>
  );
}

export function SeverityLabel({ severity }: { severity: Severity }) {
  const labels: Record<Severity, string> = {
    critical: 'Critical',
    high: 'High',
    medium: 'Medium',
    low: 'Low',
  };

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-[13px] font-medium',
        severity === 'critical' || severity === 'high' ? 'text-danger' : 'text-text',
      )}
    >
      <ShieldAlert className="h-4 w-4 shrink-0" strokeWidth={1.75} />
      <span>{labels[severity]}</span>
    </span>
  );
}
