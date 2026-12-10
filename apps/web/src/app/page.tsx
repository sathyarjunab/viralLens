import { BookCheck, FileStack, History, Lock, ShieldOff, Table2 } from 'lucide-react';
import Link from 'next/link';
import { Logo } from '@/components/logo';

const PROMISES = [
  {
    icon: BookCheck,
    title: 'Cited, or not at all',
    body: 'Every answer links to the exact passage and page. If your documents don’t say it, DocChat tells you instead of guessing.',
  },
  {
    icon: Lock,
    title: 'Private by design',
    body: 'Your files are only ever visible to you — enforced in the database itself, not just the app.',
  },
  {
    icon: History,
    title: 'Always the latest version',
    body: 'Upload a new version and answers switch over the moment it’s ready. Old versions are never used for answers.',
  },
  {
    icon: Table2,
    title: 'Long PDFs, real tables',
    body: 'Layout-aware reading keeps tables intact, so figures stay attached to the right row and column.',
  },
  {
    icon: FileStack,
    title: 'Know what’s inside',
    body: 'Each document gets a summary, key topics and suggested questions — handy for files someone else wrote.',
  },
  {
    icon: ShieldOff,
    title: 'Delete means deleted',
    body: 'Removing a document erases the file, its text, its search index and any chat answers taken from it.',
  },
];

export default function Landing() {
  return (
    <div className="min-h-full">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <Logo />
        <nav className="flex items-center gap-2 text-sm">
          <Link href="/login" className="rounded-lg px-3 py-2 font-medium text-muted hover:text-fg">
            Log in
          </Link>
          <Link
            href="/signup"
            className="rounded-lg bg-accent px-4 py-2 font-medium text-accent-fg hover:opacity-90"
          >
            Get started
          </Link>
        </nav>
      </header>

      <main>
        <section className="mx-auto max-w-3xl px-6 pb-16 pt-16 text-center sm:pt-24">
          <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-muted">
            <span className="size-1.5 rounded-full bg-success" /> Answers you can check
          </p>
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
            Ask your documents.
            <br />
            <span className="text-accent">See exactly where the answer came from.</span>
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-lg text-muted">
            Upload contracts, policies, manuals and reports. Ask in plain language. Get answers
            cited to the page — or an honest “not in your documents”.
          </p>
          <div className="mt-8 flex justify-center gap-3">
            <Link
              href="/signup"
              className="rounded-lg bg-accent px-5 py-3 font-medium text-accent-fg shadow-sm hover:opacity-90"
            >
              Create a free account
            </Link>
            <Link
              href="/login"
              className="rounded-lg border border-border bg-surface px-5 py-3 font-medium hover:bg-surface-2"
            >
              Log in
            </Link>
          </div>
        </section>

        <section className="mx-auto grid max-w-6xl gap-4 px-6 pb-24 sm:grid-cols-2 lg:grid-cols-3">
          {PROMISES.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-2xl border border-border bg-surface p-6">
              <div className="mb-3 flex size-9 items-center justify-center rounded-lg bg-accent-soft text-accent">
                <Icon className="size-4.5" aria-hidden />
              </div>
              <h2 className="font-semibold">{title}</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">{body}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="border-t border-border py-6 text-center text-xs text-muted">
        DocChat · built for the ViralLens take-home
      </footer>
    </div>
  );
}
