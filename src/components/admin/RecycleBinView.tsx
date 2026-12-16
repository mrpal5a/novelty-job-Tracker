'use client';
// src/components/admin/RecycleBinView.tsx
// The Recycle Bin list: newest delete first, searched in the browser.
// Restore has no confirm step: it only adds back, and a mistaken one can be
// deleted again.

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw, Search, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { cn, formatAdminDate } from '@/lib/utils';
import { RECYCLE_TABLES, daysLeft, type RecycleItem } from '@/lib/recycleBin';
import { Button } from '@/components/ui/Button';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { SearchClearButton } from '@/components/ui/SearchClearButton';

const fieldCls = cn(
  'min-h-11 px-3 rounded-xl text-sm',
  'bg-[var(--field-bg)] border border-[var(--field-border)] text-[var(--glass-ink)]',
  'placeholder:text-[var(--glass-muted)] focus:outline-none focus:border-brand-primary focus:shadow-[0_0_0_4px_rgba(16,85,63,0.18)]',
);

const nameOf = (item: RecycleItem) => RECYCLE_TABLES[item.table_name] ?? item.table_name;

export default function RecycleBinView() {
  const queryClient = useQueryClient();
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [restoring, setRestoring] = useState<number | null>(null);

  const query = useQuery({
    queryKey: ['recycle-bin'],
    queryFn: async ({ signal }) => {
      const res  = await fetch('/api/recycle-bin', { signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not load the Recycle Bin');
      return data.items as RecycleItem[];
    },
  });

  const items = query.data ?? [];
  const types = Array.from(new Set(items.map((i) => i.table_name))).sort((a, b) => a.localeCompare(b));
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => {
    const text = `${nameOf(i)} ${i.label ?? ''} ${i.actor_name ?? ''}`.toLowerCase();
    return (!type || i.table_name === type) && words.every((w) => text.includes(w));
  });

  async function restore(item: RecycleItem) {
    setRestoring(item.id);
    try {
      const res  = await fetch('/api/recycle-bin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(data.error ?? 'Could not restore this item'); return; }
      toast.success(`${nameOf(item)} restored`);
    } catch {
      toast.error('Network error');
    } finally {
      setRestoring(null);
      // Every list may have a record back, and this one is a row shorter.
      queryClient.invalidateQueries();
    }
  }

  if (query.isLoading) {
    return (
      <div className="glass overflow-hidden rounded-xl">
        <table className="w-full border-collapse text-sm"><tbody><SkeletonRows rows={6} cols={3} /></tbody></table>
      </div>
    );
  }
  if (query.isError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-black/[0.08] bg-[#FEF2F2] px-4 py-4 text-sm text-[#B91C1C] sm:flex-row sm:items-center sm:justify-between">
        <p>{query.error.message}</p>
        <Button onClick={() => query.refetch()}>Try again</Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type of record" className={fieldCls}>
          <option value="">Everything</option>
          {types.map((t) => <option key={t} value={t}>{RECYCLE_TABLES[t] ?? t}</option>)}
        </select>
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--glass-muted)]" aria-hidden="true" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search number, name or person"
            aria-label="Search the Recycle Bin"
            title="Search this page (/)"
            data-global-search
            className={cn(fieldCls, 'w-full pl-9 pr-11')}
          />
          <SearchClearButton value={search} onClear={() => setSearch('')} />
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-black/[0.08] bg-white px-4 py-12 text-center">
          <Trash2 className="h-6 w-6 text-[var(--glass-muted)]" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium text-[var(--glass-ink)]">
            {items.length ? 'Nothing here matches.' : 'The Recycle Bin is empty.'}
          </p>
          <p className="mt-1 max-w-[42ch] text-xs text-[var(--glass-muted)]">
            {items.length ? 'Try another word, or choose Everything.' : 'The next record someone deletes will appear here for 30 days.'}
          </p>
        </div>
      ) : (
        <ul className="glass divide-y divide-black/[0.06] overflow-hidden rounded-xl">
          {shown.map((item) => {
            const left = daysLeft(item.deleted_at);
            return (
              <li key={item.id} className="flex flex-col gap-3 px-4 py-3 text-sm sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-[var(--glass-ink)]">
                    <span className="font-semibold">{nameOf(item)}</span> {item.label ?? '(no number or name)'}
                  </p>
                  <p className="mt-0.5 text-[13px] leading-[19px] text-[var(--glass-muted)]">
                    Deleted by {item.actor_name ?? 'System'}, <span className="font-mono">{formatAdminDate(item.deleted_at)}</span>
                    {item.extra > 0 && <>, with <span className="font-mono">{item.extra}</span> linked {item.extra === 1 ? 'record' : 'records'}</>}
                  </p>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-4">
                  <span className={cn('text-[13px]', left <= 3 ? 'font-semibold text-[var(--glass-ink)]' : 'text-[var(--glass-muted)]')}>
                    <span className="font-mono">{left}</span> {left === 1 ? 'day' : 'days'} left
                  </span>
                  <Button
                    icon={RotateCcw}
                    busy={restoring === item.id}
                    disabled={restoring !== null}
                    aria-label={`Restore ${nameOf(item)} ${item.label ?? ''}`.trim()}
                    onClick={() => restore(item)}
                  >
                    Restore
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
