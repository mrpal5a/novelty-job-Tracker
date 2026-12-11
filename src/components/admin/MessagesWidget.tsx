'use client';
// src/components/admin/MessagesWidget.tsx
// ============================================================
// Floating launcher for team messaging — same FAB stack as NotesFeed,
// PrepressTodoPanel and MeterCalculatorPanel (bottom-right, 76px rhythm),
// in the bottom slot (bottom-5) — notes open from the header now — since both are
// global, layout-mounted widgets every login sees. Previously lived as a
// small icon in AdminHeader; moved here so it's thumb-reachable and never
// buried among the header's other controls (PRODUCT.md principle 4,
// "fast on the floor" — reachable with a thumb, not a search).
//
// One Realtime subscription lives here — not per-drawer — so the badge
// stays live even while the drawer is closed. It's a plain "something
// changed, go refetch" nudge (same shape as PrepressTodoPanel's), not a
// stream of diffs: simpler, and message volume here is nowhere near
// where that would matter.
// ============================================================

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { onTableChange, savedHereRecently } from '@/lib/live';
import { cn } from '@/lib/utils';
import { requestOpen, subscribeActiveWidget } from '@/lib/floatingWidgetCoordinator';
import { notify } from '@/lib/notify';
import { MESSAGES_OPEN_EVENT } from '@/lib/constants/events';
import { useTeamDirectory } from '@/hooks/useReferenceData';

// Loaded on first open, not with every admin page — the drawer only renders
// once the launcher is used. preloadDrawer warms the chunk on hover/focus so
// the first open doesn't wait on the network.
const loadDrawer = () => import('./MessagesDrawer');
const MessagesDrawer = dynamic(loadDrawer, { ssr: false });
const preloadDrawer = () => { void loadDrawer(); };

type Props = {
  userEmail:    string;
};

export default function MessagesWidget({ userEmail }: Props) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // Thread to land on when the drawer is opened from a message alert.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const { nameOf } = useTeamDirectory();

  // Refs so the Realtime handler below reads current values without
  // re-subscribing the channel.
  const openRef = useRef(open);
  const nameOfRef = useRef(nameOf);
  useEffect(() => { openRef.current = open; nameOfRef.current = nameOf; });

  const { data: unread = 0 } = useQuery({
    queryKey: ['messages', 'unread-count'],
    queryFn: async () => {
      const res = await fetch('/api/messages/unread-count');
      if (!res.ok) throw new Error('Failed to load unread count');
      const data = await res.json();
      return data.count ?? 0;
    },
  });

  // Realtime nudge (lib/live.ts: debounced, held while the tab is hidden,
  // caught up on reconnect; no poll while the socket works — the old 2-minute
  // one made 7,219 calls in 11 days). Any insert on messages (a reply, or a
  // new thread's first message) or conversation_participants (being tagged
  // into a thread) refetches every ['messages', ...] query. RLS scopes what
  // this session receives to conversations it's actually in (migration 059).
  useEffect(() => {
    const all = () => queryClient.invalidateQueries({ queryKey: ['messages'] });
    const offMessages = onTableChange('messages', all, {
      // This tab's own send already refreshed the drawer.
      accept: (p) => p.eventType === 'INSERT'
        && !((p.new as { sender_email?: string }).sender_email === userEmail && savedHereRecently()),
      // Chime + pop-up for someone else's message, even in a hidden tab — not
      // while the drawer is open in front of you, where it's already on screen.
      onEvent: (p) => {
        const m = p.new as { id: string; conversation_id: string; sender_email: string; body: string };
        if (m.sender_email === userEmail) return;
        if (openRef.current && document.visibilityState === 'visible') return;
        notify({
          id:     m.id,
          title:  `${nameOfRef.current(m.sender_email) || m.sender_email} sent you a message`,
          body:   m.body,
          open:   { kind: 'messages', conversationId: m.conversation_id },
          onOpen: () => { requestOpen('messages'); setOpenOn(m.conversation_id); setOpen(true); },
        });
      },
    });
    const offJoined = onTableChange('conversation_participants', all, { accept: (p) => p.eventType === 'INSERT' });
    // Someone opened a thread (last_read_at moved): refresh open threads so
    // the sender's ✓ Sent turns ✓✓ Seen without a reload.
    const offSeen = onTableChange('conversation_participants',
      () => queryClient.invalidateQueries({ queryKey: ['messages', 'conversation'] }),
      { accept: (p) => p.eventType === 'UPDATE' });
    return () => { offMessages(); offJoined(); offSeen(); };
  }, [queryClient, userEmail]);

  // A tapped push notification (src/lib/pushClient.ts) opens on its thread.
  useEffect(() => {
    const onOpen = (e: Event) => {
      requestOpen('messages');
      setOpenOn((e as CustomEvent<string>).detail);
      setOpen(true);
    };
    window.addEventListener(MESSAGES_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(MESSAGES_OPEN_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    return subscribeActiveWidget((activeId) => {
      if (activeId !== 'messages') setOpen(false);
    });
  }, [open]);

  function handleOpen() {
    requestOpen('messages');
    setOpenOn(null);
    setOpen(true);
  }

  // ── Launcher — the bottom slot (bottom-5), now that notes open from the header; the
  // two never overlap; PrepressTodoPanel and MeterCalculatorPanel shift
  // panels above sit one slot up each (bottom-24 / bottom-[172px]). ──
  if (!open) {
    return (
      <button
        onClick={handleOpen}
        onPointerEnter={preloadDrawer}
        onFocus={preloadDrawer}
        aria-label={unread > 0 ? `Messages, ${unread} unread` : 'Messages'}
        className={cn(
          'fab-item admin-fab fixed bottom-5 right-5 z-40 h-14 w-14 rounded-full',
          'bg-brand-primary hover:bg-brand-primary-hover text-white',
          'shadow-lg shadow-black/20 flex items-center justify-center',
          'transition-colors focus:outline-none focus-visible:ring-4 focus-visible:ring-brand-primary/40',
        )}
      >
        <MessageCircle className="h-6 w-6" aria-hidden="true" />
        {unread > 0 && (
          <span
            data-fab-badge
            className={cn(
              'absolute -top-1 -right-1 min-w-[22px] h-[22px] px-1 rounded-full',
              'bg-brand-danger text-white text-[11px] font-semibold leading-[22px]',
              'ring-2 ring-white',
            )}
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
    );
  }

  return (
    <MessagesDrawer
      key={openOn ?? 'list'}
      userEmail={userEmail}
      onClose={() => setOpen(false)}
      initialConversationId={openOn}
    />
  );
}
