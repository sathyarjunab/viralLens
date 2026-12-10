'use client';

import type { DocumentDto, DocumentVersionDto } from '@docchat/shared';
import { AlertTriangle, CheckCircle2, Clock, Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui';
import { isInFlight, progressFraction, progressLabel } from '@/lib/queries';

export function VersionStatusBadge({ version }: { version: DocumentVersionDto }) {
  if (version.status === 'ready')
    return (
      <Badge tone="success">
        <CheckCircle2 className="size-3" /> Ready
      </Badge>
    );
  if (version.status === 'failed')
    return (
      <Badge tone="danger">
        <AlertTriangle className="size-3" /> Failed
      </Badge>
    );
  if (version.status === 'queued')
    return (
      <Badge tone="neutral">
        <Clock className="size-3" /> Queued
      </Badge>
    );
  return (
    <Badge tone="accent">
      <Loader2 className="size-3 animate-spin" /> Processing
    </Badge>
  );
}

export function ProgressBar({ version }: { version: DocumentVersionDto }) {
  const pct = Math.round(progressFraction(version) * 100);
  return (
    <div className="space-y-1">
      <div
        className="h-1.5 overflow-hidden rounded-full bg-surface-2"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={progressLabel(version)}
      >
        <div
          className="h-full rounded-full bg-accent transition-all duration-700"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="text-xs text-muted">{progressLabel(version)}</p>
    </div>
  );
}

/** One-line summary of where a document stands, for lists. */
export function DocumentStatusLine({ doc }: { doc: DocumentDto }) {
  const latest = doc.latestVersion;
  const current = doc.currentVersion;
  if (isInFlight(latest)) {
    return (
      <div className="space-y-1">
        <ProgressBar version={latest} />
        {current && current.id !== latest.id && (
          <p className="text-xs text-muted">
            Answers use version {current.versionNo} until this finishes.
          </p>
        )}
      </div>
    );
  }
  if (latest.status === 'failed') {
    return (
      <p className="text-xs text-danger">
        {current && current.id !== latest.id
          ? `Version ${latest.versionNo} failed — answers still use version ${current.versionNo}. `
          : ''}
        {latest.error ?? 'Processing failed.'}
      </p>
    );
  }
  return null;
}
