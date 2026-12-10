'use client';

import { LIMITS, type DocumentDto } from '@docchat/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, Layers, MessageSquare, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button, ConfirmDialog, EmptyState, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { keys, useDocuments } from '@/lib/queries';
import { timeAgo } from '@/lib/utils';
import { DocumentStatusLine, VersionStatusBadge } from './status';
import { Dropzone, NewVersionButton } from './uploads';

export function DocumentsLibrary() {
  const { data, isPending, isError, error, refetch } = useDocuments();

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
          <p className="mt-1 text-sm text-muted">
            Only you can see these. Answers always come from the latest ready version of each
            document.
          </p>
        </div>

        <Dropzone />

        <div className="mt-8">
          {isPending ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-20 w-full rounded-xl" />
              ))}
            </div>
          ) : isError ? (
            <div className="rounded-xl border border-border bg-surface p-6 text-center text-sm">
              <p className="text-danger">{error.message}</p>
              <Button variant="secondary" size="sm" className="mt-3" onClick={() => refetch()}>
                Try again
              </Button>
            </div>
          ) : data.length === 0 ? (
            <EmptyState icon={<FileText className="size-5" />} title="No documents yet">
              Upload a contract, policy, manual or report. Long PDFs with tables are fine — you’ll
              see progress while it’s processed.
            </EmptyState>
          ) : (
            <>
              <p className="mb-3 text-xs text-muted">
                {data.length} of {LIMITS.maxDocumentsPerUser} documents
              </p>
              <ul className="space-y-3">
                {data.map((doc) => (
                  <DocumentRow key={doc.id} doc={doc} />
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function DocumentRow({ doc }: { doc: DocumentDto }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteDocument(doc.id),
    onSuccess: () => {
      setConfirm(false);
      toast.success(`Deleted “${doc.title}”`);
      qc.removeQueries({ queryKey: keys.document(doc.id) });
      void qc.invalidateQueries({ queryKey: keys.documents });
      // Answers citing it now show "source deleted".
      void qc.invalidateQueries({ queryKey: keys.conversations });
    },
    onError: (e) => toast.error(e.message),
  });
  const shown = doc.currentVersion ?? doc.latestVersion;

  return (
    <li className="rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <FileText className="size-5" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/app/documents/${doc.id}`}
              className="truncate font-medium hover:underline"
            >
              {doc.title}
            </Link>
            <VersionStatusBadge version={doc.latestVersion} />
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted">
            {shown.pageCount ? <span>{shown.pageCount} pages</span> : null}
            {doc.versionCount > 1 && (
              <span className="inline-flex items-center gap-1">
                <Layers className="size-3" /> {doc.versionCount} versions · using v
                {doc.currentVersion?.versionNo ?? '—'}
              </span>
            )}
            <span>Updated {timeAgo(doc.updatedAt)}</span>
          </p>
          <div className="mt-2 max-w-md">
            <DocumentStatusLine doc={doc} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {doc.currentVersion && (
            <Link
              href={`/app?documents=${doc.id}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium hover:bg-surface-2"
            >
              <MessageSquare className="size-4" /> Ask
            </Link>
          )}
          <NewVersionButton documentId={doc.id} />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirm(true)}
            aria-label={`Delete ${doc.title}`}
          >
            <Trash2 className="size-4 text-danger" />
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
        title={`Delete “${doc.title}”?`}
        description={
          <>
            This permanently deletes the file
            {doc.versionCount > 1 ? ` and all ${doc.versionCount} versions` : ''}, its text and its
            search index. Answers in your chats that were based on it are removed too. This can’t be
            undone.
          </>
        }
        confirmLabel="Delete permanently"
      />
    </li>
  );
}
