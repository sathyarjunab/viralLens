'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Dialog, Field, Input, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { keys, useDocuments, useMe } from '@/lib/queries';

export function Settings() {
  const me = useMe();
  const docs = useDocuments();
  const limits = useQuery({ queryKey: keys.limits, queryFn: api.limits });
  const [deleting, setDeleting] = useState(false);
  const pagesUsed = docs.data?.reduce((n, d) => n + (d.currentVersion?.pageCount ?? 0), 0) ?? 0;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-8 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

        <section className="rounded-xl border border-border bg-surface p-5">
          <h2 className="font-semibold">Account</h2>
          {me.data ? (
            <p className="mt-2 text-sm text-muted">
              Signed in as <span className="font-medium text-fg">{me.data.user.email}</span>
            </p>
          ) : (
            <Skeleton className="mt-2 h-4 w-48" />
          )}
        </section>

        <section className="rounded-xl border border-border bg-surface p-5">
          <h2 className="font-semibold">Usage</h2>
          {limits.data ? (
            <dl className="mt-3 grid gap-4 sm:grid-cols-2">
              <Meter
                label="Questions in the last 24 hours"
                used={limits.data.questionsUsed}
                limit={limits.data.questionsPerDay}
              />
              <Meter
                label="Pages in your documents"
                used={pagesUsed}
                limit={limits.data.pagesLimit}
              />
            </dl>
          ) : (
            <Skeleton className="mt-3 h-10 w-full" />
          )}
        </section>

        <section className="rounded-xl border border-border bg-surface p-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <ShieldCheck className="size-4 text-success" /> Your data
          </h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
            <li>Your documents and chats are visible only to you.</li>
            <li>Deleting a document removes its file, text and search index immediately.</li>
            <li>
              Chat answers based on a deleted document are removed too; chats store references to
              sources, never copies of their text.
            </li>
            <li>
              Text is sent to OpenAI’s API to answer questions; OpenAI doesn’t train on API data and
              may keep it for up to 30 days for abuse monitoring.
            </li>
          </ul>
        </section>

        <section className="rounded-xl border border-danger/30 bg-surface p-5">
          <h2 className="font-semibold text-danger">Delete account</h2>
          <p className="mt-1 text-sm text-muted">
            Permanently deletes your account, every document and version, all chats and your
            sessions. This can’t be undone.
          </p>
          <Button variant="danger" className="mt-4" onClick={() => setDeleting(true)}>
            <Trash2 className="size-4" /> Delete my account
          </Button>
        </section>
      </div>
      <DeleteAccountDialog open={deleting} onClose={() => setDeleting(false)} />
    </div>
  );
}

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 text-sm font-medium">
        {used.toLocaleString()} <span className="text-muted">of {limit.toLocaleString()}</span>
      </dd>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div
          className={pct > 85 ? 'h-full bg-warning' : 'h-full bg-accent'}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function DeleteAccountDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const remove = useMutation({
    mutationFn: () => api.deleteAccount(password),
    onSuccess: () => {
      qc.clear();
      router.replace('/?deleted=1');
      router.refresh();
    },
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Delete your account?"
      description="Everything is deleted immediately and permanently."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          remove.mutate();
        }}
        className="space-y-4"
      >
        <Field label="Your password" htmlFor="delete-password" error={remove.error?.message}>
          <Input
            id="delete-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </Field>
        <Field label='Type "DELETE" to confirm' htmlFor="delete-confirm">
          <Input
            id="delete-confirm"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            autoComplete="off"
          />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="danger"
            loading={remove.isPending}
            disabled={!password || confirmText !== 'DELETE'}
          >
            Delete everything
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
