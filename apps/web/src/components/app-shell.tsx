'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  FileText,
  LogOut,
  Menu,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Logo } from '@/components/logo';
import { Button, ConfirmDialog, Dialog, Input, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import {
  isInFlight,
  keys,
  useConversations,
  useDocuments,
  useMe,
  useRefreshChatsWhenVersionsChange,
} from '@/lib/queries';
import { cn } from '@/lib/utils';
import { UploadProvider } from './documents/uploads';

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // The menu is open only for the page it was opened on, so navigating closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => setOpenOn(value ? pathname : null);

  return (
    <UploadProvider>
      <div className="flex h-dvh overflow-hidden">
        {/* Mobile backdrop */}
        <div
          className={cn('fixed inset-0 z-30 bg-black/40 lg:hidden', open ? 'block' : 'hidden')}
          onClick={() => setOpen(false)}
          aria-hidden
        />
        <aside
          className={cn(
            'fixed inset-y-0 left-0 z-40 flex w-72 flex-col border-r border-border bg-surface transition-transform lg:static lg:translate-x-0',
            open ? 'translate-x-0' : '-translate-x-full',
          )}
          aria-label="Sidebar"
        >
          <Sidebar onClose={() => setOpen(false)} />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-4 lg:hidden">
            <button
              onClick={() => setOpen(true)}
              className="rounded-md p-1.5 hover:bg-surface-2"
              aria-label="Open menu"
            >
              <Menu className="size-5" />
            </button>
            <Logo href="/app" />
          </header>
          <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
        </div>
      </div>
    </UploadProvider>
  );
}

function Sidebar({ onClose }: { onClose: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const conversations = useConversations();
  const documents = useDocuments();
  useRefreshChatsWhenVersionsChange();
  const processing = documents.data?.filter((d) => isInFlight(d.latestVersion)).length ?? 0;

  const logout = useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      qc.clear();
      router.replace('/login');
      router.refresh();
    },
  });

  // Read from the path (not params): a new chat updates the URL in place via history.replaceState.
  const activeConversation = pathname.match(/^\/app\/c\/([^/]+)/)?.[1];

  return (
    <>
      <div className="flex h-14 items-center justify-between px-4">
        <Logo href="/app" />
        <button
          onClick={onClose}
          className="rounded-md p-1.5 hover:bg-surface-2 lg:hidden"
          aria-label="Close menu"
        >
          <X className="size-5" />
        </button>
      </div>

      <div className="space-y-1 px-3">
        <Link
          href="/app"
          className="flex h-9 items-center justify-center gap-2 rounded-lg bg-accent text-sm font-medium text-accent-fg hover:opacity-90"
        >
          <Plus className="size-4" /> New chat
        </Link>
        <NavLink
          href="/app/documents"
          active={pathname.startsWith('/app/documents')}
          icon={<FileText className="size-4" />}
        >
          Documents
          {documents.data && (
            <span className="ml-auto text-xs text-muted">
              {processing ? `${processing} processing` : documents.data.length}
            </span>
          )}
        </NavLink>
      </div>

      <div className="mt-5 px-5 text-xs font-medium uppercase tracking-wide text-muted">Chats</div>
      <nav className="mt-1 min-h-0 flex-1 overflow-y-auto px-3 pb-3" aria-label="Conversations">
        {conversations.isPending ? (
          <div className="space-y-2 p-2">
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : conversations.data?.length ? (
          <ul className="space-y-0.5">
            {conversations.data.map((c) => (
              <ConversationItem
                key={c.id}
                id={c.id}
                title={c.title}
                active={c.id === activeConversation}
              />
            ))}
          </ul>
        ) : (
          <p className="px-2 py-2 text-sm text-muted">No chats yet.</p>
        )}
      </nav>

      <div className="border-t border-border p-3">
        <NavLink
          href="/app/settings"
          active={pathname === '/app/settings'}
          icon={<Settings className="size-4" />}
        >
          Settings
        </NavLink>
        <button
          onClick={() => logout.mutate()}
          className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg"
        >
          <LogOut className="size-4" />
          <span className="min-w-0 flex-1 truncate text-left">Log out</span>
        </button>
        {me.data && <p className="mt-1 truncate px-2.5 text-xs text-muted">{me.data.user.email}</p>}
      </div>
    </>
  );
}

function NavLink({
  href,
  active,
  icon,
  children,
}: {
  href: string;
  active: boolean;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm',
        active ? 'bg-surface-2 font-medium text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg',
      )}
    >
      {icon}
      {children}
    </Link>
  );
}

function ConversationItem({ id, title, active }: { id: string; title: string; active: boolean }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [name, setName] = useState(title);

  const rename = useMutation({
    mutationFn: (t: string) => api.updateConversation(id, { title: t }),
    onSuccess: () => {
      setRenaming(false);
      void qc.invalidateQueries({ queryKey: keys.conversations });
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteConversation(id),
    onSuccess: () => {
      setDeleting(false);
      qc.removeQueries({ queryKey: keys.conversation(id) });
      void qc.invalidateQueries({ queryKey: keys.conversations });
      if (active) router.push('/app');
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <li className="group relative">
      <Link
        href={`/app/c/${id}`}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex h-9 items-center gap-2 rounded-lg pl-2.5 pr-8 text-sm',
          active ? 'bg-surface-2 font-medium' : 'text-muted hover:bg-surface-2 hover:text-fg',
        )}
      >
        <MessageSquare className="size-3.5 shrink-0 opacity-60" />
        <span className="truncate">{title}</span>
      </Link>
      <button
        onClick={() => setMenu((m) => !m)}
        onBlur={() => setTimeout(() => setMenu(false), 150)}
        className="absolute right-1 top-1.5 rounded-md p-1 text-muted opacity-0 hover:bg-bg group-hover:opacity-100 focus:opacity-100"
        aria-label={`Options for ${title}`}
        aria-expanded={menu}
      >
        <MoreHorizontal className="size-4" />
      </button>
      {menu && (
        <div className="absolute right-1 top-9 z-10 w-36 rounded-lg border border-border bg-surface p-1 shadow-lg">
          <button
            onMouseDown={() => {
              setName(title);
              setRenaming(true);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-2"
          >
            <Pencil className="size-3.5" /> Rename
          </button>
          <button
            onMouseDown={() => setDeleting(true)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-danger hover:bg-danger-soft"
          >
            <Trash2 className="size-3.5" /> Delete
          </button>
        </div>
      )}
      <Dialog open={renaming} onClose={() => setRenaming(false)} title="Rename chat">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) rename.mutate(name.trim());
          }}
          className="space-y-4"
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            autoFocus
            aria-label="Chat name"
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
        title="Delete this chat?"
        description="The conversation and its answers are permanently deleted. Your documents are not affected."
        confirmLabel="Delete chat"
      />
    </li>
  );
}
