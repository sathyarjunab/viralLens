'use client';

import type { DocumentDetailDto, DocumentVersionDto } from '@docchat/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ExternalLink,
  Lightbulb,
  MessageSquare,
  Pencil,
  RotateCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Input, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { isInFlight, keys, useDocument } from '@/lib/queries';
import { formatBytes, timeAgo } from '@/lib/utils';
import { DocumentStatusLine, VersionStatusBadge } from './status';
import { NewVersionButton } from './uploads';

export function DocumentDetail({ id }: { id: string }) {
  const { data: doc, isPending, error } = useDocument(id);

  if (isPending) {
    return (
      <Frame>
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="mt-6 h-40 w-full rounded-xl" />
      </Frame>
    );
  }
  if (error || !doc) {
    return (
      <Frame>
        <EmptyState icon={<Trash2 className="size-5" />} title="Document not found">
          {error instanceof ApiError && error.status === 404
            ? 'It may have been deleted.'
            : (error?.message ?? 'Something went wrong.')}
        </EmptyState>
      </Frame>
    );
  }
  return (
    <Frame>
      <Header doc={doc} />
      <div className="mt-4">
        <DocumentStatusLine doc={doc} />
      </div>
      <Overview doc={doc} />
      <Versions doc={doc} />
      {doc.currentVersion && <Preview doc={doc} />}
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <Link
          href="/app/documents"
          className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-fg"
        >
          <ArrowLeft className="size-4" /> Documents
        </Link>
        {children}
      </div>
    </div>
  );
}

function Header({ doc }: { doc: DocumentDetailDto }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(doc.title);
  const [deleting, setDeleting] = useState(false);

  const rename = useMutation({
    mutationFn: (t: string) => api.renameDocument(doc.id, t),
    onSuccess: (updated) => {
      qc.setQueryData(keys.document(doc.id), updated);
      void qc.invalidateQueries({ queryKey: keys.documents, exact: true });
      setRenaming(false);
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteDocument(doc.id),
    onSuccess: () => {
      toast.success(`Deleted “${doc.title}”`);
      qc.removeQueries({ queryKey: keys.document(doc.id) });
      void qc.invalidateQueries({ queryKey: keys.documents });
      void qc.invalidateQueries({ queryKey: keys.conversations });
      router.push('/app/documents');
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{doc.title}</h1>
          <button
            onClick={() => {
              setTitle(doc.title);
              setRenaming(true);
            }}
            className="rounded-md p-1 text-muted hover:bg-surface-2 hover:text-fg"
            aria-label="Rename document"
          >
            <Pencil className="size-4" />
          </button>
        </div>
        <p className="mt-1 text-sm text-muted">
          {doc.currentVersion
            ? `Answers use version ${doc.currentVersion.versionNo} · ${doc.currentVersion.filename}`
            : 'Not ready for questions yet'}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {doc.currentVersion && (
          <Link
            href={`/app?documents=${doc.id}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-medium text-accent-fg hover:opacity-90"
          >
            <MessageSquare className="size-4" /> Ask this document
          </Link>
        )}
        <NewVersionButton documentId={doc.id} />
        <Button variant="secondary" size="sm" onClick={() => setDeleting(true)}>
          <Trash2 className="size-4 text-danger" /> Delete
        </Button>
      </div>

      <Dialog open={renaming} onClose={() => setRenaming(false)} title="Rename document">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) rename.mutate(title.trim());
          }}
          className="space-y-4"
        >
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            autoFocus
            aria-label="Title"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setRenaming(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={rename.isPending}>
              Save
            </Button>
          </div>
        </form>
      </Dialog>
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
        title={`Delete “${doc.title}”?`}
        description="This permanently deletes the file, every version, its text and its search index. Answers in your chats that were based on it are removed too. This can’t be undone."
        confirmLabel="Delete permanently"
      />
    </div>
  );
}

function Overview({ doc }: { doc: DocumentDetailDto }) {
  const o = doc.overview;
  if (!doc.currentVersion) return null;
  if (!o) {
    return (
      <section className="mt-6 rounded-xl border border-border bg-surface p-5 text-sm text-muted">
        No overview is available for this document, but you can still ask questions about it.
      </section>
    );
  }
  return (
    <section
      className="mt-6 rounded-xl border border-border bg-surface p-5"
      aria-labelledby="overview"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="overview" className="flex items-center gap-1.5 font-semibold">
          <Sparkles className="size-4 text-accent" /> What’s in this document
        </h2>
        <Badge tone="accent">{o.documentType}</Badge>
      </div>
      <p className="mt-3 text-sm leading-relaxed">{o.summary}</p>
      {o.keyTopics.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          {o.keyTopics.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </div>
      )}
      {o.suggestedQuestions.length > 0 && (
        <div className="mt-5">
          <h3 className="flex items-center gap-1.5 text-sm font-medium">
            <Lightbulb className="size-4 text-warning" /> Questions you could ask
          </h3>
          <ul className="mt-2 grid gap-2 sm:grid-cols-2">
            {o.suggestedQuestions.map((q) => (
              <li key={q}>
                <Link
                  href={`/app?documents=${doc.id}&q=${encodeURIComponent(q)}`}
                  className="block h-full rounded-lg border border-border px-3 py-2 text-sm hover:border-accent hover:bg-accent-soft"
                >
                  {q}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-4 text-xs text-muted">
        Overview written automatically from the document. Use it to get oriented — answers in chat
        are always cited.
      </p>
    </section>
  );
}

function Versions({ doc }: { doc: DocumentDetailDto }) {
  return (
    <section className="mt-6 rounded-xl border border-border bg-surface" aria-labelledby="versions">
      <div className="border-b border-border px-5 py-3">
        <h2 id="versions" className="font-semibold">
          Version history
        </h2>
        <p className="text-xs text-muted">
          Only the current version is used for answers. Older versions are kept until you delete
          them.
        </p>
      </div>
      <ul className="divide-y divide-border">
        {doc.versions.map((v) => (
          <VersionRow key={v.id} doc={doc} version={v} />
        ))}
      </ul>
    </section>
  );
}

function VersionRow({ doc, version: v }: { doc: DocumentDetailDto; version: DocumentVersionDto }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const superseded = v.status === 'ready' && !v.isCurrent;

  const retry = useMutation({
    mutationFn: () => api.retryVersion(doc.id, v.id),
    onSuccess: (updated) => {
      qc.setQueryData(keys.document(doc.id), updated);
      void qc.invalidateQueries({ queryKey: keys.documents, exact: true });
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteVersion(doc.id, v.id),
    onSuccess: (res) => {
      setConfirm(false);
      void qc.invalidateQueries({ queryKey: keys.documents });
      void qc.invalidateQueries({ queryKey: keys.conversations });
      if (!res?.document) {
        toast.success('Deleted the document’s only version, so the document was removed.');
        router.push('/app/documents');
      } else {
        toast.success(`Deleted version ${v.versionNo}`);
      }
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <li className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">Version {v.versionNo}</span>
          {v.isCurrent ? (
            <Badge tone="success">Current — used for answers</Badge>
          ) : superseded ? (
            <Badge tone="warning">Superseded — not used</Badge>
          ) : (
            <VersionStatusBadge version={v} />
          )}
        </div>
        <p className="mt-0.5 truncate text-xs text-muted">
          {v.filename} · {formatBytes(v.sizeBytes)}
          {v.pageCount ? ` · ${v.pageCount} pages` : ''} · uploaded {timeAgo(v.createdAt)}
        </p>
        {v.status === 'failed' && (
          <p className="mt-1 text-xs text-danger">{v.error ?? 'Processing failed.'}</p>
        )}
        {v.progress?.warnings?.length ? (
          <ul className="mt-1 list-disc pl-4 text-xs text-warning">
            {v.progress.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="flex shrink-0 gap-1.5">
        {v.status === 'ready' && (
          <a
            href={api.fileUrl(doc.id, v.id)}
            target="_blank"
            rel="noopener"
            className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg"
          >
            <ExternalLink className="size-3.5" /> Open
          </a>
        )}
        {v.status === 'failed' && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => retry.mutate()}
            loading={retry.isPending}
          >
            <RotateCw className="size-3.5" /> Retry
          </Button>
        )}
        {!v.isCurrent && !isInFlight(v) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setConfirm(true)}
            aria-label={`Delete version ${v.versionNo}`}
          >
            <Trash2 className="size-3.5 text-danger" />
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
        title={`Delete version ${v.versionNo}?`}
        description="The file, its text and its search index are permanently deleted, along with any chat answers based on this version."
        confirmLabel="Delete version"
      />
    </li>
  );
}

function Preview({ doc }: { doc: DocumentDetailDto }) {
  const [open, setOpen] = useState(false);
  const v = doc.currentVersion!;
  const previewable = v.mimeType === 'application/pdf' || v.mimeType.startsWith('text/');
  if (!previewable) return null;
  return (
    <section className="mt-6">
      <Button variant="secondary" size="sm" onClick={() => setOpen((o) => !o)}>
        {open ? 'Hide preview' : 'Preview current version'}
      </Button>
      {open && (
        <iframe
          src={api.fileUrl(doc.id, v.id)}
          title={`Preview of ${doc.title}`}
          className="mt-3 h-[75vh] w-full rounded-xl border border-border bg-white"
        />
      )}
    </section>
  );
}
