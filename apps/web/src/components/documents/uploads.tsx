'use client';

import { ACCEPTED_EXTENSIONS, LIMITS, type DocumentDto } from '@docchat/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileUp, Loader2, X, XCircle } from 'lucide-react';
import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button, Dialog } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { keys } from '@/lib/queries';
import { cn, formatBytes } from '@/lib/utils';

interface UploadItem {
  id: string;
  file: File;
  documentId?: string;
  progress: number;
  state: 'uploading' | 'done' | 'error';
  error?: string;
}

interface UploadContextValue {
  /** Upload files. With `documentId`, each file becomes a new version of that document. */
  uploadFiles(files: File[], documentId?: string): void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

export function useUploads() {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUploads must be used inside <UploadProvider>');
  return ctx;
}

/**
 * Normalises a file name for "is this a new version?" matching: drops the extension and
 * version-style suffixes, so "Handbook v2.pdf", "Handbook (1).pdf" and "Handbook_final.pdf"
 * all match "Handbook.pdf".
 */
export function stem(name: string): string {
  let s = name
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[_]+/g, ' ')
    .trim();
  const suffix =
    /[\s-]*(\(\d+\)|v\d+(\.\d+)*|version\s*\d+|rev(ision)?\s*\d+|final|draft|copy|updated|new|\d{4}[-.]\d{2}[-.]\d{2})$/;
  for (let i = 0; i < 4 && suffix.test(s); i++) s = s.replace(suffix, '').trim();
  return s.replace(/\s+/g, ' ');
}

function validate(file: File): string | null {
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
    return `${file.name}: only ${ACCEPTED_EXTENSIONS.join(', ')} files are supported.`;
  }
  if (file.size > LIMITS.maxFileBytes) {
    return `${file.name} is ${formatBytes(file.size)} — the limit is ${formatBytes(LIMITS.maxFileBytes)}.`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  return null;
}

/**
 * Owns uploads for the whole signed-in app, so they keep going while the user navigates.
 * When a file has the same name as an existing document, asks whether it's a new version.
 */
export function UploadProvider({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient();
  const [items, setItems] = useState<UploadItem[]>([]);
  const [question, setQuestion] = useState<{
    file: File;
    match: DocumentDto;
    resolve: (asVersion: boolean | null) => void;
  } | null>(null);
  const seq = useRef(0);

  const update = (id: string, patch: Partial<UploadItem>) =>
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  const start = useCallback(
    async (file: File, documentId?: string) => {
      const id = `u${++seq.current}`;
      setItems((prev) => [...prev, { id, file, documentId, progress: 0, state: 'uploading' }]);
      try {
        const result = await api.upload(file, documentId, (p) => update(id, { progress: p }));
        update(id, { state: 'done', progress: 1 });
        if (result.outcome === 'duplicate') {
          toast.info(
            `“${result.document.title}” is already up to date — this exact file was uploaded before.`,
          );
        } else if (result.outcome === 'new_version') {
          toast.success(
            `Uploaded version ${result.document.latestVersion.versionNo} of “${result.document.title}”. Answers switch to it once it’s processed.`,
          );
        }
        await qc.invalidateQueries({ queryKey: keys.documents });
        setTimeout(() => setItems((prev) => prev.filter((it) => it.id !== id)), 2500);
      } catch (err) {
        update(id, {
          state: 'error',
          error: err instanceof ApiError ? err.message : 'Upload failed.',
        });
      }
    },
    [qc],
  );

  const uploadFiles = useCallback(
    async (files: File[], documentId?: string) => {
      const existing = documentId
        ? []
        : (qc.getQueryData<DocumentDto[]>(keys.documents) ??
          (await api.documents().catch(() => [])));
      for (const file of files) {
        const problem = validate(file);
        if (problem) {
          toast.error(problem);
          continue;
        }
        let target = documentId;
        if (!target) {
          const match = existing.find(
            (d) =>
              stem(d.latestVersion.filename) === stem(file.name) ||
              stem(d.title) === stem(file.name),
          );
          if (match) {
            const answer = await new Promise<boolean | null>((resolve) =>
              setQuestion({ file, match, resolve }),
            );
            setQuestion(null);
            if (answer === null) continue;
            if (answer) target = match.id;
          }
        }
        void start(file, target);
      }
    },
    [qc, start],
  );

  return (
    <UploadContext.Provider value={{ uploadFiles }}>
      {children}
      <UploadTray
        items={items}
        onDismiss={(id) => setItems((prev) => prev.filter((it) => it.id !== id))}
      />
      <Dialog
        open={!!question}
        onClose={() => question?.resolve(null)}
        title="Is this a new version?"
        description={
          question && (
            <>
              You already have <strong className="text-fg">“{question.match.title}”</strong>. A new
              version replaces it for answers once it’s processed; the old version stays in its
              history until you delete it.
            </>
          )
        }
      >
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={() => question?.resolve(false)}>
            Keep both as separate documents
          </Button>
          <Button onClick={() => question?.resolve(true)}>Upload as new version</Button>
        </div>
      </Dialog>
    </UploadContext.Provider>
  );
}

function UploadTray({
  items,
  onDismiss,
}: {
  items: UploadItem[];
  onDismiss: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="fixed bottom-4 left-4 z-40 w-80 space-y-2" aria-live="polite">
      {items.map((it) => (
        <div key={it.id} className="rounded-xl border border-border bg-surface p-3 shadow-lg">
          <div className="flex items-center gap-2 text-sm">
            {it.state === 'uploading' && (
              <Loader2 className="size-4 shrink-0 animate-spin text-accent" />
            )}
            {it.state === 'done' && <CheckCircle2 className="size-4 shrink-0 text-success" />}
            {it.state === 'error' && <XCircle className="size-4 shrink-0 text-danger" />}
            <span className="min-w-0 flex-1 truncate font-medium">{it.file.name}</span>
            {it.state !== 'uploading' && (
              <button
                onClick={() => onDismiss(it.id)}
                className="text-muted hover:text-fg"
                aria-label="Dismiss"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          {it.state === 'error' ? (
            <p className="mt-1 text-xs text-danger">{it.error}</p>
          ) : (
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-2">
              <div
                className={cn(
                  'h-full rounded-full transition-all',
                  it.state === 'done' ? 'bg-success' : 'bg-accent',
                )}
                style={{ width: `${Math.round(it.progress * 100)}%` }}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** Drag-and-drop target plus a file picker. */
export function Dropzone({ documentId, compact }: { documentId?: string; compact?: boolean }) {
  const { uploadFiles } = useUploads();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        uploadFiles([...e.dataTransfer.files], documentId);
      }}
      className={cn(
        'flex flex-col items-center justify-center rounded-2xl border-2 border-dashed text-center transition',
        compact ? 'px-4 py-5' : 'px-6 py-10',
        over ? 'border-accent bg-accent-soft' : 'border-border bg-surface',
      )}
    >
      <FileUp className={cn('text-accent', compact ? 'size-5' : 'size-7')} aria-hidden />
      <p className="mt-2 text-sm font-medium">
        Drop files here or{' '}
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="text-accent underline-offset-2 hover:underline"
        >
          browse
        </button>
      </p>
      <p className="mt-1 text-xs text-muted">
        PDF, DOCX, TXT or Markdown · up to {formatBytes(LIMITS.maxFileBytes)} and{' '}
        {LIMITS.maxPdfPages} pages
      </p>
      <input
        ref={input}
        type="file"
        multiple={!documentId}
        accept={ACCEPTED_EXTENSIONS.join(',')}
        className="sr-only"
        onChange={(e) => {
          uploadFiles([...(e.target.files ?? [])], documentId);
          e.target.value = '';
        }}
      />
    </div>
  );
}

/** A button that opens the file picker to upload a new version of one document. */
export function NewVersionButton({
  documentId,
  size = 'sm',
}: {
  documentId: string;
  size?: 'sm' | 'md';
}) {
  const { uploadFiles } = useUploads();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant="secondary" size={size} onClick={() => input.current?.click()}>
        <FileUp className="size-4" /> New version
      </Button>
      <input
        ref={input}
        type="file"
        accept={ACCEPTED_EXTENSIONS.join(',')}
        className="sr-only"
        onChange={(e) => {
          uploadFiles([...(e.target.files ?? [])], documentId);
          e.target.value = '';
        }}
      />
    </>
  );
}
