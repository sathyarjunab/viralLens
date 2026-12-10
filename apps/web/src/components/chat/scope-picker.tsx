'use client';

import { Check, ChevronDown, Files } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { readyDocuments, useDocuments } from '@/lib/queries';
import { cn } from '@/lib/utils';

/** Chooses which documents a chat searches: all of them, or a selection. */
export function ScopePicker({
  value,
  onChange,
  disabled,
}: {
  value: string[] | null;
  onChange: (ids: string[] | null) => void;
  disabled?: boolean;
}) {
  const { data } = useDocuments();
  const docs = readyDocuments(data);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const selected = value?.filter((id) => docs.some((d) => d.id === id)) ?? null;
  const label =
    !selected || selected.length === 0
      ? 'All documents'
      : selected.length === 1
        ? (docs.find((d) => d.id === selected[0])?.title ?? '1 document')
        : `${selected.length} documents`;

  const toggle = (id: string) => {
    const set = new Set(selected ?? []);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    onChange(set.size ? [...set] : null);
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex h-8 max-w-[16rem] items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-sm hover:bg-surface-2 disabled:opacity-50"
      >
        <Files className="size-3.5 shrink-0 text-muted" />
        <span className="truncate">Searching: {label}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted" />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-20 mb-2 w-80 rounded-xl border border-border bg-surface p-1.5 shadow-xl sm:bottom-auto sm:top-full sm:mb-0 sm:mt-2">
          <ul role="listbox" aria-multiselectable className="max-h-72 overflow-y-auto">
            <Option
              checked={!selected?.length}
              onClick={() => onChange(null)}
              label="All documents"
            />
            {docs.length > 0 && <li className="my-1 border-t border-border" role="separator" />}
            {docs.map((d) => (
              <Option
                key={d.id}
                checked={!!selected?.includes(d.id)}
                onClick={() => toggle(d.id)}
                label={d.title}
              />
            ))}
          </ul>
          {data && data.length > docs.length && (
            <p className="px-2 pb-1 pt-2 text-xs text-muted">
              Documents still processing will appear when ready.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Option({
  checked,
  onClick,
  label,
}: {
  checked: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <li role="option" aria-selected={checked}>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-2"
      >
        <span
          className={cn(
            'flex size-4 shrink-0 items-center justify-center rounded border',
            checked ? 'border-accent bg-accent text-accent-fg' : 'border-border',
          )}
        >
          {checked && <Check className="size-3" />}
        </span>
        <span className="truncate">{label}</span>
      </button>
    </li>
  );
}
