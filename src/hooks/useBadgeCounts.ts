'use client';
// src/hooks/useBadgeCounts.ts
// Header badge counts (pending BOM requests, parties waiting on a dispatch
// email), refetched only when their table changes.
//
// The count itself is always computed server-side by the existing
// ?count=pending branch of each API route. The change signal is Realtime on
// data_versions (migration 119): its row for the table moves on every write,
// and lib/live.ts turns that into one debounced refetch (held while the tab
// is hidden, caught up on reconnect, a 2-minute fallback only while the
// socket is down). No poll while Realtime works: the old 2-minute poll made
// ~2,400 calls each in 11 days, for a table that changed twice since October.
// A badge also refreshes for this user's own saves: a dispatch adds to the
// very count the dispatcher's badge shows.
//
// Several components can read the same count (AdminHeader and BomTabs both
// show the BOM number). They share one react-query key, so one fetch serves
// both, and lib/live.ts keeps it to one Realtime channel per tab.

import { useEffect } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { onTableChange } from '@/lib/live';

type BadgeSource = {
  queryKey: QueryKey;
  url:      string;
  table:    string;
};

const BOM_PENDING: BadgeSource = {
  queryKey: ['bom-requests', 'pending-count'],
  url:      '/api/bom-requests?count=pending',
  table:    'bom_material_requests',
};

const DISPATCH_PENDING: BadgeSource = {
  queryKey: ['dispatch-notifications', 'pending-count'],
  url:      '/api/dispatch-notifications?count=pending',
  table:    'pending_dispatch_notifications',
};

function useLiveCount(source: BadgeSource, enabled: boolean): number {
  const queryClient = useQueryClient();

  const { data = 0 } = useQuery({
    queryKey: source.queryKey,
    queryFn: async () => {
      const res = await fetch(source.url);
      if (!res.ok) throw new Error(`Failed to load ${source.url}`);
      const body = await res.json();
      return (body.pending ?? 0) as number;
    },
    enabled,
  });

  useEffect(() => {
    if (!enabled) return;
    return onTableChange('data_versions',
      () => queryClient.invalidateQueries({ queryKey: source.queryKey, exact: true }),
      { accept: (p) => (p.new as { name?: string } | undefined)?.name === source.table });
  }, [enabled, source, queryClient]);

  return data;
}

/** Material requests still awaiting an answer. Pass canDeptUseBOM(dept). */
export function useBomPendingCount(enabled = true): number {
  return useLiveCount(BOM_PENDING, enabled);
}

/** Parties with a dispatch batch waiting to be emailed. Pass canDeptManageDispatchNotifications(dept). */
export function useDispatchPendingCount(enabled = true): number {
  return useLiveCount(DISPATCH_PENDING, enabled);
}
