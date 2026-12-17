'use client';
// src/components/ui/SearchSelect.tsx
// A dropdown you search: type any part of a name, or click to see the whole
// list, and pick. Only a listed entry can be picked. Text left half-typed goes
// back to what was chosen (settlePick), so a search never wipes a saved value.
//
// The list is portalled to <body> with fixed positioning: these fields sit in
// scrolling tables and rounded cards that would clip it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { exactOption, findOptions, optionLabel, settlePick, type PickOption } from '@/lib/search';
import { useListKeys } from '@/hooks/useListKeys';
import { Exiting } from '@/components/ui/Exiting';

const GAP = 4;
const MAX_H = 288;
const MIN_W = 260;

export default function SearchSelect({ options, value, onChange, ariaLabel, placeholder, emptyText, className, disabled }: {
  /** Keep the same array between renders (useMemo): a new one drops the highlight. */
  options: PickOption[];
  value: string;
  onChange: (value: string) => void;
  /** Leave out when a <label> around the field names it. */
  ariaLabel?: string;
  placeholder?: string;
  emptyText: string;
  className?: string;
  disabled?: boolean;
}) {
  const [typed, setTyped] = useState<string | null>(null); // null: not searching
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(() => findOptions(options, typed ?? ''), [options, typed]);
  const current = options.find((o) => o.value === value);

  function close() {
    setOpen(false);
    setTyped(null);
  }
  function choose(next: string) {
    close();
    if (next !== value) onChange(next);
  }
  function show() {
    if (typed === null) inputRef.current?.select(); // typing replaces the name
    setOpen(true);
  }

  const keys = useListKeys({ items: matches, open, onPick: (o) => choose(o.value), onClose: close });

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      show();
      return;
    }
    // Enter on typed text never submits the form with the old value behind it.
    if (e.key === 'Enter' && typed !== null && keys.active < 0) {
      e.preventDefault();
      const only = exactOption(options, typed) ?? (matches.length === 1 ? matches[0] : undefined);
      if (!typed.trim()) choose('');
      else if (only) choose(only.value);
      return;
    }
    keys.inputProps.onKeyDown(e);
  }

  // Under the field, or above it when there is no room. The visual viewport is
  // what's left once a phone's keyboard is up.
  const place = useCallback(() => {
    const r = inputRef.current?.getBoundingClientRect();
    if (!r) return;
    const page = document.documentElement;
    const seen = window.visualViewport;
    const top = seen?.offsetTop ?? 0;
    const below = top + (seen?.height ?? window.innerHeight) - r.bottom - GAP - 8;
    const above = r.top - top - GAP - 8;
    const width = Math.min(Math.max(r.width, MIN_W), page.clientWidth - 16);
    const up = below < 200 && above > below;
    setPos({
      width,
      left: Math.max(8, Math.min(r.left, page.clientWidth - width - 8)),
      maxHeight: Math.max(96, Math.min(up ? above : below, MAX_H)),
      ...(up ? { bottom: page.clientHeight - r.top + GAP } : { top: r.bottom + GAP }),
    });
  }, []);

  useLayoutEffect(() => { if (open) place(); else setPos(null); }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const seen = window.visualViewport;
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    seen?.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      seen?.removeEventListener('resize', place);
    };
  }, [open, place]);

  return (
    <span className="relative block">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--glass-muted)]" aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        value={typed ?? (current ? optionLabel(current) : '')}
        aria-label={ariaLabel}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        {...keys.inputProps}
        onKeyDown={onKeyDown}
        onClick={show}
        onChange={(e) => { setTyped(e.target.value); setOpen(true); }}
        onBlur={() => {
          if (!document.hasFocus()) return; // only looking at another window
          if (typed === null) close(); else choose(settlePick(options, typed, value));
        }}
        className={cn(className, 'pl-8 text-ellipsis')}
      />
      {open && createPortal(
        <Exiting><div className="admin-light contents">
          <div
            {...keys.listProps}
            aria-label={ariaLabel ?? 'Matches'}
            style={pos ?? { visibility: 'hidden' }}
            // Keeps the focus in the field, on a pick or a drag of the scrollbar.
            onMouseDown={(e) => e.preventDefault()}
            className="anim-drop fixed z-[60] overflow-y-auto rounded-lg border border-brand-border bg-white font-sans shadow-[0_18px_40px_rgba(12,42,32,0.16),0_2px_6px_rgba(12,42,32,0.06)]"
          >
            {matches.map((o, i) => (
              <button
                key={o.value}
                type="button"
                {...keys.optionProps(i)}
                onClick={() => choose(o.value)}
                className={cn(
                  'flex w-full min-h-11 items-center gap-2 border-b border-brand-line-soft px-3 py-2 text-left text-sm text-brand-ink last:border-0',
                  i === keys.active && 'bg-brand-surface-hover shadow-[inset_3px_0_0_#10553F]',
                )}
              >
                <span className="min-w-0 flex-1 break-words">
                  {o.name}{o.note && <span className="text-brand-muted">{o.note}</span>}
                </span>
                {o.value === value && <><Check className="h-4 w-4 shrink-0 text-brand-primary" aria-hidden="true" /><span className="sr-only">(chosen now)</span></>}
              </button>
            ))}
            {matches.length === 0 && <p className="px-3 py-3 text-xs text-brand-muted" role="status">{emptyText}</p>}
          </div>
        </div></Exiting>,
        document.body,
      )}
    </span>
  );
}
