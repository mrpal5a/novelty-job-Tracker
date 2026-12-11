'use client';
// src/hooks/useRefetchOnChange.ts
// ============================================================
// Refetch a page's lists when a table they show changes — told by Realtime
// on data_versions (one tiny row per table, bumped by triggers: migrations
// 075 + 119), not by asking GET /api/data-versions every 30 s. The rules
// (debounce, held while hidden, catch-up on reconnect, fallback while the
// socket is down, this tab's own saves skipped) live in lib/live.ts.
//
// paused: while true (unsaved edits, a write in flight) a change is held,
// not applied — it's applied as soon as the page un-pauses, so a refetch
// never resets a half-typed number.
// ============================================================

import { useEffect, useRef } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { onTableChange, notMyEcho } from '@/lib/live';
import type { DataVersionTable } from '@/lib/dataVersions';

export function useRefetchOnChange(
  tables:     readonly DataVersionTable[],
  queryKeys:  readonly QueryKey[],
  { paused = false }: { paused?: boolean } = {},
) {
  const queryClient = useQueryClient();
  const names = tables.join(',');
  // Keys change identity every render; their content is what matters.
  const keysJson = JSON.stringify(queryKeys);
  const held = useRef(false);
  const pausedRef = useRef(paused);

  const apply = useRef(() => {});
  apply.current = () => {
    if (pausedRef.current) { held.current = true; return; }
    for (const queryKey of JSON.parse(keysJson) as QueryKey[]) queryClient.invalidateQueries({ queryKey });
  };

  useEffect(() => {
    pausedRef.current = paused;
    if (!paused && held.current) { held.current = false; apply.current(); }
  }, [paused]);

  useEffect(() => {
    const watched = new Set(names.split(','));
    return onTableChange('data_versions', () => apply.current(), {
      accept: (p) => watched.has((p.new as { name?: string } | undefined)?.name ?? '') && notMyEcho(p),
    });
  }, [names]);
}
