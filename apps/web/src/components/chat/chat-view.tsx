'use client';

import type { ConversationDetailDto, DocumentDetailDto, MessageDto } from '@docchat/shared';
import { LIMITS } from '@docchat/shared';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUp,
  BookOpenCheck,
  Check,
  Copy,
  FileText,
  History,
  Lightbulb,
  RotateCcw,
  SearchX,
  Square,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Dropzone } from '@/components/documents/uploads';
import { EmptyState, Skeleton, Spinner } from '@/components/ui';
import { api, ApiError, askQuestion } from '@/lib/api';
import { keys, readyDocuments, useDocuments } from '@/lib/queries';
import { cn, pageLabel } from '@/lib/utils';
import { Markdown, stripCitations } from './markdown';
import { ScopePicker } from './scope-picker';
import { SourcePanel } from './source-panel';

interface Pending {
  question: string;
  userMessage?: MessageDto;
  stage: 'rewriting' | 'searching' | 'answering';
  query?: string;
  draft: string;
}

/**
 * The new-chat page. Remounts the chat (fresh state) whenever the user navigates to /app again,
 * e.g. "New chat" or "Ask this document" — but not when a new chat's URL changes to /app/c/<id>
 * mid-answer, which must keep the stream alive.
 */
export function NewChat() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const params = searchParams.toString();
  const [seen, setSeen] = useState({ pathname, params });
  const [generation, setGeneration] = useState(0);
  if (seen.pathname !== pathname || seen.params !== params) {
    setSeen({ pathname, params });
    if (pathname === '/app') setGeneration((g) => g + 1);
  }
  const ids = searchParams.get('documents')?.split(',').filter(Boolean);
  return (
    <ChatView
      key={generation}
      initialScope={ids?.length ? ids : null}
      initialQuestion={searchParams.get('q')}
    />
  );
}

export function ChatView({
  conversationId,
  initialScope = null,
  initialQuestion = null,
}: {
  conversationId?: string;
  initialScope?: string[] | null;
  initialQuestion?: string | null;
}) {
  const qc = useQueryClient();
  const [convId, setConvId] = useState<string | undefined>(conversationId);
  const [draftScope, setDraftScope] = useState<string[] | null>(initialScope);
  const [pending, setPending] = useState<Pending | null>(null);
  const [selected, setSelected] = useState<{ messageId: string; marker: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const autoAsked = useRef(false);

  const conversation = useQuery({
    queryKey: keys.conversation(convId ?? 'new'),
    queryFn: () => api.conversation(convId!),
    enabled: !!convId,
  });
  const documents = useDocuments();
  const ready = readyDocuments(documents.data);

  const scope = convId ? (conversation.data?.documentIds ?? null) : draftScope;
  const pendingUserId = pending?.userMessage?.id;
  const messages = (conversation.data?.messages ?? []).filter((m) => m.id !== pendingUserId);

  const setScope = async (ids: string[] | null) => {
    if (!convId) return setDraftScope(ids);
    try {
      const updated = await api.updateConversation(convId, { documentIds: ids });
      qc.setQueryData<ConversationDetailDto>(
        keys.conversation(convId),
        (old) => old && { ...old, ...updated },
      );
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const send = useCallback(
    async (question: string): Promise<boolean> => {
      const q = question.trim();
      if (!q || abortRef.current) return false;
      const controller = new AbortController();
      abortRef.current = controller;
      setSelected(null);
      setPending({ question: q, stage: 'searching', draft: '' });

      let id = convId;
      try {
        if (!id) {
          const created = await api.createConversation(draftScope ?? undefined);
          id = created.id;
          qc.setQueryData<ConversationDetailDto>(keys.conversation(id), {
            ...created,
            messages: [],
          });
          setConvId(id);
          // Update the URL without remounting, so the stream keeps flowing.
          window.history.replaceState(null, '', `/app/c/${id}`);
          void qc.invalidateQueries({ queryKey: keys.conversations, exact: true });
        }
        const target = id;
        let userMessage: MessageDto | undefined;
        await askQuestion(
          target,
          q,
          (event) => {
            switch (event.type) {
              case 'user_message':
                userMessage = event.message;
                setPending((p) => p && { ...p, userMessage: event.message });
                break;
              case 'status':
                // A new search starts a new model turn: discard any text from the previous one.
                setPending(
                  (p) =>
                    p && {
                      ...p,
                      stage: event.stage,
                      query: event.query ?? p.query,
                      draft: event.stage === 'searching' ? '' : p.draft,
                    },
                );
                break;
              case 'delta':
                setPending((p) => p && { ...p, draft: p.draft + event.text });
                break;
              case 'done':
                qc.setQueryData<ConversationDetailDto>(keys.conversation(target), (old) => {
                  if (!old) return old;
                  const kept = old.messages.filter(
                    (m) => m.id !== userMessage?.id && m.id !== event.message.id,
                  );
                  return {
                    ...old,
                    messages: [...kept, ...(userMessage ? [userMessage] : []), event.message],
                  };
                });
                setPending(null);
                break;
              case 'error':
                toast.error(event.error);
                break;
            }
          },
          controller.signal,
        );
        return true;
      } catch (err) {
        if (controller.signal.aborted) return true;
        toast.error(
          err instanceof ApiError ? err.message : 'Could not get an answer. Please try again.',
        );
        return false;
      } finally {
        abortRef.current = null;
        setPending(null);
        if (id) {
          const target = id;
          // The server saves the final state (including "stopped" answers) — make sure we show it.
          setTimeout(
            () => void qc.invalidateQueries({ queryKey: keys.conversation(target) }),
            controller.signal.aborted ? 600 : 0,
          );
          void qc.invalidateQueries({ queryKey: keys.conversations, exact: true });
        }
      }
    },
    [convId, draftScope, qc],
  );

  // Suggested-question links (/app?documents=<id>&q=<question>) ask straight away.
  useEffect(() => {
    if (!initialQuestion || autoAsked.current) return;
    autoAsked.current = true;
    void send(initialQuestion);
  }, [initialQuestion, send]);

  const stop = () => abortRef.current?.abort();

  const selectedMessage = selected ? messages.find((m) => m.id === selected.messageId) : undefined;
  const lastUserQuestion = [...messages].reverse().find((m) => m.role === 'user')?.content;
  const empty = !messages.length && !pending;

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        {convId && conversation.isPending ? (
          <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-10">
            <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
            <Skeleton className="h-28 w-full rounded-2xl" />
          </div>
        ) : convId && conversation.isError ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState icon={<SearchX className="size-5" />} title="Chat not found">
              It may have been deleted.{' '}
              <Link href="/app" className="text-accent underline">
                Start a new chat
              </Link>
              .
            </EmptyState>
          </div>
        ) : empty ? (
          <EmptyChat
            scope={scope}
            hasDocuments={!!documents.data?.length}
            readyCount={ready.length}
            onAsk={send}
            loading={documents.isPending}
          />
        ) : (
          <MessageList
            messages={messages}
            pending={pending}
            scoped={!!scope?.length}
            selected={selected}
            lastUserQuestion={lastUserQuestion}
            onCite={(messageId, marker) => setSelected({ messageId, marker })}
            onRetry={() => lastUserQuestion && send(lastUserQuestion)}
          />
        )}

        <Composer
          disabled={!ready.length}
          streaming={!!pending}
          onSend={send}
          onStop={stop}
          scopePicker={<ScopePicker value={scope} onChange={setScope} disabled={!!pending} />}
        />
      </div>

      {selected && selectedMessage && selectedMessage.citations.length > 0 && (
        <SourcePanel
          citations={selectedMessage.citations}
          active={selected.marker}
          onSelect={(marker) => setSelected({ messageId: selectedMessage.id, marker })}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

function EmptyChat({
  scope,
  hasDocuments,
  readyCount,
  onAsk,
  loading,
}: {
  scope: string[] | null;
  hasDocuments: boolean;
  readyCount: number;
  onAsk: (q: string) => void;
  loading: boolean;
}) {
  const { data } = useDocuments();
  // Suggested questions from the documents in scope (or the most recent ones).
  const sourceIds = (scope?.length ? scope : readyDocuments(data).map((d) => d.id)).slice(0, 3);
  const details = useQueries({
    queries: sourceIds.map((id) => ({
      queryKey: keys.document(id),
      queryFn: () => api.document(id),
    })),
  });
  const suggestions = details
    .map((d) => d.data)
    .filter((d): d is DocumentDetailDto => !!d?.overview)
    .flatMap((d) =>
      d
        .overview!.suggestedQuestions.slice(0, sourceIds.length === 1 ? 4 : 2)
        .map((q) => ({ q, title: d.title })),
    )
    .slice(0, 6);

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-4 py-10">
        <div className="text-center">
          <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <BookOpenCheck className="size-6" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Ask your documents</h1>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted">
            Every answer is cited to the passage it came from. If the answer isn’t in your
            documents, you’ll be told — not given a guess.
          </p>
        </div>

        {loading ? (
          <Spinner className="mx-auto mt-8" />
        ) : !hasDocuments ? (
          <div className="mt-8">
            <Dropzone />
            <p className="mt-3 text-center text-xs text-muted">
              Upload a document to get started. You can ask as soon as it’s processed.
            </p>
          </div>
        ) : readyCount === 0 ? (
          <div className="mt-8 rounded-xl border border-border bg-surface p-4 text-center text-sm text-muted">
            <Spinner className="mx-auto mb-2" />
            Your documents are still being processed.{' '}
            <Link href="/app/documents" className="text-accent underline">
              See progress
            </Link>
          </div>
        ) : suggestions.length > 0 ? (
          <div className="mt-8">
            <p className="mb-2 flex items-center gap-1.5 text-sm font-medium">
              <Lightbulb className="size-4 text-warning" /> Try asking
            </p>
            <ul className="grid gap-2 sm:grid-cols-2">
              {suggestions.map((s) => (
                <li key={s.q}>
                  <button
                    onClick={() => onAsk(s.q)}
                    className="h-full w-full rounded-xl border border-border bg-surface p-3 text-left text-sm hover:border-accent hover:bg-accent-soft"
                  >
                    {s.q}
                    <span className="mt-1 block truncate text-xs text-muted">{s.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MessageList({
  messages,
  pending,
  scoped,
  selected,
  lastUserQuestion,
  onCite,
  onRetry,
}: {
  messages: MessageDto[];
  pending: Pending | null;
  scoped: boolean;
  selected: { messageId: string; marker: number } | null;
  lastUserQuestion?: string;
  onCite: (messageId: string, marker: number) => void;
  onRetry: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastId = messages.at(-1)?.id;

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lastId, pending?.draft, pending?.stage, pending?.question]);

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}
      className="flex-1 overflow-y-auto"
    >
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-8" aria-live="polite">
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <UserBubble key={m.id} text={m.content} />
          ) : (
            <AssistantMessage
              key={m.id}
              message={m}
              scoped={scoped}
              activeMarker={selected?.messageId === m.id ? selected.marker : null}
              onCite={(marker) => onCite(m.id, marker)}
              onRetry={
                i === messages.length - 1 && !pending && lastUserQuestion ? onRetry : undefined
              }
            />
          ),
        )}
        {pending && (
          <>
            <UserBubble text={pending.question} />
            <PendingAnswer pending={pending} />
          </>
        )}
      </div>
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-accent px-4 py-2.5 text-[15px] text-accent-fg">
        {text}
      </div>
    </div>
  );
}

function PendingAnswer({ pending }: { pending: Pending }) {
  const draft = stripCitations(pending.draft);
  const showDraft = pending.stage === 'answering' && draft.trim() && !/^\s*NOT_F/.test(draft);
  const label =
    pending.stage === 'rewriting'
      ? 'Understanding your question'
      : pending.stage === 'searching'
        ? pending.query
          ? `Searching your documents for “${pending.query}”`
          : 'Searching your documents'
        : 'Writing an answer from the sources';
  return (
    <div>
      <p className="mb-2 flex items-center gap-2 text-sm text-muted">
        <span className="flex gap-0.5" aria-hidden>
          <span className="typing-dot size-1.5 rounded-full bg-accent" />
          <span className="typing-dot size-1.5 rounded-full bg-accent [animation-delay:0.15s]" />
          <span className="typing-dot size-1.5 rounded-full bg-accent [animation-delay:0.3s]" />
        </span>
        {label}…
      </p>
      {showDraft && <Markdown text={draft} className="opacity-90" />}
    </div>
  );
}

function AssistantMessage({
  message: m,
  scoped,
  activeMarker,
  onCite,
  onRetry,
}: {
  message: MessageDto;
  scoped: boolean;
  activeMarker: number | null;
  onCite: (marker: number) => void;
  onRetry?: () => void;
}) {
  const [copied, setCopied] = useState(false);

  if (m.meta.redacted) {
    return (
      <p className="flex items-center gap-2 rounded-2xl border border-dashed border-border px-4 py-3 text-sm text-muted">
        <Trash2 className="size-4 shrink-0" /> {m.content}
      </p>
    );
  }

  if (m.outcome === 'not_found') {
    return (
      <div className="rounded-2xl border border-warning/30 bg-warning-soft p-4">
        <p className="flex items-center gap-2 font-medium text-warning">
          <SearchX className="size-4" /> Not found in your documents
        </p>
        <p className="mt-1.5 text-sm">{m.content}</p>
        {m.meta.closestDocuments?.length ? (
          <p className="mt-2 text-sm text-muted">
            Closest matches:{' '}
            {m.meta.closestDocuments.map((d, i) => (
              <span key={d.id}>
                {i > 0 && ', '}
                <Link href={`/app/documents/${d.id}`} className="text-fg underline">
                  {d.title}
                </Link>
              </span>
            ))}
          </p>
        ) : null}
        {scoped && (
          <p className="mt-2 text-xs text-muted">
            This chat only searches selected documents — widen the scope below to search everything.
          </p>
        )}
        {m.meta.searches?.length ? (
          <p className="mt-2 text-xs text-muted">
            Searched for: {m.meta.searches.map((s) => `“${s}”`).join(', ')}
          </p>
        ) : null}
        {onRetry && <RetryButton onRetry={onRetry} />}
      </div>
    );
  }

  if (m.outcome === 'error') {
    return (
      <div className="rounded-2xl border border-danger/30 bg-danger-soft p-4 text-sm">
        <p className="flex items-center gap-2 font-medium text-danger">
          <AlertTriangle className="size-4" /> {m.content}
        </p>
        {onRetry && <RetryButton onRetry={onRetry} />}
      </div>
    );
  }

  const outdated = m.citations.some((c) => !c.deleted && !c.isCurrentVersion);
  const sources = m.citations.filter((c) => !c.deleted);

  return (
    <div className="group">
      <Markdown text={m.content} onCite={onCite} activeMarker={activeMarker} />

      {sources.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {m.citations.map((c) =>
            c.deleted ? null : (
              <button
                key={c.marker}
                onClick={() => onCite(c.marker)}
                className={cn(
                  'inline-flex max-w-[16rem] items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition',
                  activeMarker === c.marker
                    ? 'border-accent bg-accent-soft'
                    : 'border-border bg-surface hover:border-muted',
                )}
              >
                <span className="font-semibold text-accent">{c.marker}</span>
                <FileText className="size-3 shrink-0 text-muted" />
                <span className="truncate">{c.documentTitle}</span>
                {pageLabel(c.pageStart, c.pageEnd) && (
                  <span className="shrink-0 text-muted">{pageLabel(c.pageStart, c.pageEnd)}</span>
                )}
              </button>
            ),
          )}
        </div>
      )}

      {m.meta.sourcesDeleted && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
          <AlertTriangle className="size-3.5" /> Some sources for this answer have since been
          deleted.
        </p>
      )}
      {outdated && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-warning">
          <History className="size-3.5" /> Cited from an older version that has since been replaced
          — ask again for an answer from the latest version.
        </p>
      )}

      <div className="mt-2 flex gap-1 opacity-70 transition group-hover:opacity-100">
        <button
          onClick={async () => {
            await navigator.clipboard.writeText(stripCitations(m.content));
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted hover:bg-surface-2 hover:text-fg"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}{' '}
          {copied ? 'Copied' : 'Copy'}
        </button>
        {onRetry && (
          <button
            onClick={onRetry}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted hover:bg-surface-2 hover:text-fg"
          >
            <RotateCcw className="size-3.5" /> Ask again
          </button>
        )}
      </div>
    </div>
  );
}

function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <button
      onClick={onRetry}
      className="mt-3 inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface px-2 text-xs hover:bg-surface-2"
    >
      <RotateCcw className="size-3.5" /> Try again
    </button>
  );
}

function Composer({
  disabled,
  streaming,
  onSend,
  onStop,
  scopePicker,
}: {
  disabled: boolean;
  streaming: boolean;
  onSend: (q: string) => Promise<boolean>;
  onStop: () => void;
  scopePicker: React.ReactNode;
}) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const submit = async () => {
    const q = text.trim();
    if (!q || streaming || disabled) return;
    setText('');
    const ok = await onSend(q);
    if (!ok) setText(q);
  };

  return (
    <div className="shrink-0 border-t border-border bg-bg px-4 pb-4 pt-3">
      <div className="mx-auto max-w-3xl">
        <div className="mb-2">{scopePicker}</div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="flex items-end gap-2 rounded-2xl border border-border bg-surface p-2 shadow-sm transition-[border-color,box-shadow] focus-within:border-accent/70 focus-within:ring-4 focus-within:ring-accent/15"
        >
          <textarea
            ref={ref}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            rows={1}
            maxLength={LIMITS.maxQuestionLength}
            placeholder={
              disabled
                ? 'Upload a document to start asking…'
                : 'Ask a question about your documents…'
            }
            disabled={disabled}
            aria-label="Your question"
            className="max-h-[200px] min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] placeholder:text-muted focus:outline-none focus-visible:outline-none disabled:cursor-not-allowed"
          />
          {streaming ? (
            <button
              type="button"
              onClick={onStop}
              className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-fg text-bg hover:opacity-90"
              aria-label="Stop answering"
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!text.trim() || disabled}
              className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-fg hover:opacity-90 disabled:opacity-40"
              aria-label="Send question"
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </form>
        <p className="mt-2 flex justify-between text-[11px] text-muted">
          <span>
            Answers come only from your documents and cite their sources. Enter to send, Shift+Enter
            for a new line.
          </span>
          {text.length > LIMITS.maxQuestionLength - 200 && (
            <span>
              {text.length}/{LIMITS.maxQuestionLength}
            </span>
          )}
        </p>
      </div>
    </div>
  );
}
