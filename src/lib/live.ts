'use client';
// src/lib/live.ts
// ============================================================
// "Refetch when something really changed" over Supabase Realtime, in place
// of asking the server every 30 s – 2 min (most answers were "nothing new":
// a third of all Vercel calls, 2026-12-11). One channel per table per tab,
// however many components listen. Each listener gets:
//
//   - debounced: a burst of changes is one refresh;
//   - held while the tab is hidden: one refresh when it's looked at again;
//   - caught up when the socket reconnects (anything missed while offline);
//   - a fallback: while a channel is down, a refresh every FALLBACK_MS
//     (visible tabs only) — the old poll, only when Realtime isn't working.
//
// Realtime applies the table's RLS to every subscriber, so a tab only hears
// about rows it could read anyway.
//
// Own saves: savedHereRecently() is true for SELF_ECHO_MS after this tab
// sent a write to /api. A change made by this user (changed_by / author)
// in that window is this tab's own echo — the page already updated itself.
// The same user's change from another device or tab still refreshes.
// ============================================================

import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';

const DEBOUNCE_MS  = 500;
const FALLBACK_MS  = 2 * 60_000;
const SELF_ECHO_MS = 5_000;

export type LivePayload = RealtimePostgresChangesPayload<Record<string, unknown>>;

type Listener = {
  accept:  (p: LivePayload) => boolean;
  refresh: () => void;
  /** Runs for every accepted change even while hidden (alerts). */
  onEvent?: (p: LivePayload) => void;
  timer:   ReturnType<typeof setTimeout> | null;
  pending: boolean;
};

type Live = {
  channel:    RealtimeChannel;
  listeners:  Set<Listener>;
  joined:     boolean;
  joinedOnce: boolean;
  downSince:  number | null;
};

const tables = new Map<string, Live>();
let supabase: ReturnType<typeof createClient> | null = null;
let lastLocalWrite = 0;
let wired = false;

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

function run(l: Listener) {
  if (!visible()) { l.pending = true; return; }
  if (l.timer) clearTimeout(l.timer);
  l.timer = setTimeout(() => { l.timer = null; l.refresh(); }, DEBOUNCE_MS);
}

function wireOnce() {
  if (wired || typeof window === 'undefined') return;
  wired = true;
  void myUserId(); // ready before the first change arrives, for notMyEcho

  // Note this tab's own writes (any non-GET to /api) for savedHereRecently().
  const fetch0 = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (method !== 'GET' && method !== 'HEAD' && url.includes('/api/')) lastLocalWrite = Date.now();
    return fetch0(input, init);
  };

  document.addEventListener('visibilitychange', () => {
    if (!visible()) return;
    tables.forEach((t) => t.listeners.forEach((l) => {
      if (l.pending) { l.pending = false; run(l); }
    }));
  });

  // Fallback while a channel is down (never rejoined, blocked socket).
  setInterval(() => {
    if (!visible()) return;
    const now = Date.now();
    tables.forEach((t) => {
      if (!t.joined && t.downSince !== null && now - t.downSince >= FALLBACK_MS) {
        t.downSince = now;
        t.listeners.forEach(run);
      }
    });
  }, 30_000);
}

/** True for a few seconds after this tab sent a write — see the header. */
export function savedHereRecently(): boolean {
  return Date.now() - lastLocalWrite < SELF_ECHO_MS;
}

/**
 * Call `refresh` when `table` changes (subject to the rules in the header).
 * Returns the unsubscribe function — use it as a useEffect cleanup.
 */
export function onTableChange(
  table: string,
  refresh: () => void,
  opts: { accept?: (p: LivePayload) => boolean; onEvent?: (p: LivePayload) => void } = {},
): () => void {
  wireOnce();
  supabase ??= createClient();
  const listener: Listener = { accept: opts.accept ?? (() => true), onEvent: opts.onEvent, refresh, timer: null, pending: false };

  let live = tables.get(table);
  if (!live) {
    const entry: Live = { channel: null as unknown as RealtimeChannel, listeners: new Set(), joined: false, joinedOnce: false, downSince: null };
    // Unique name: a fast unmount/remount never collides with a channel still closing.
    entry.channel = supabase
      .channel(`live:${table}:${Math.random().toString(36).slice(2, 10)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table }, (p: LivePayload) => {
        entry.listeners.forEach((l) => {
          if (!l.accept(p)) return;
          l.onEvent?.(p);
          run(l);
        });
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          // The first join matches the page's first load; a later one is a
          // reconnect, and whatever changed meanwhile needs a refresh.
          if (entry.joinedOnce) entry.listeners.forEach(run);
          entry.joined = true;
          entry.joinedOnce = true;
          entry.downSince = null;
        } else {
          entry.joined = false;
          entry.downSince ??= Date.now();
        }
      });
    tables.set(table, entry);
    live = entry;
  }
  live.listeners.add(listener);

  return () => {
    if (listener.timer) clearTimeout(listener.timer);
    const t = tables.get(table);
    if (!t) return;
    t.listeners.delete(listener);
    if (t.listeners.size === 0) {
      tables.delete(table);
      void supabase?.removeChannel(t.channel);
    }
  };
}

let myId: string | null | undefined;
/** The signed-in user's id, read once from the browser session (no network). */
export async function myUserId(): Promise<string | null> {
  if (myId !== undefined) return myId;
  supabase ??= createClient();
  const { data } = await supabase.auth.getSession();
  myId = data.session?.user.id ?? null;
  return myId;
}

/** For data_versions: skip this tab's own echo, refresh for everything else. */
export function notMyEcho(p: LivePayload): boolean {
  const by = (p.new as { changed_by?: string | null } | undefined)?.changed_by;
  return !(by && by === myId && savedHereRecently());
}
