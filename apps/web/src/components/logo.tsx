import { MessageSquareQuote } from 'lucide-react';
import Link from 'next/link';

export function Logo({ href = '/' }: { href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-2 font-semibold tracking-tight">
      <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-accent-fg">
        <MessageSquareQuote className="size-4.5" aria-hidden />
      </span>
      DocChat
    </Link>
  );
}
