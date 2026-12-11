'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

type Props = {
  intervalMs?: number;
};

export default function TrackAutoRefresh({ intervalMs = 30000 }: Props) {
  const router = useRouter();

  useEffect(() => {
    const refresh = () => router.refresh();
    // A tab in the background doesn't ask; it catches up when it's looked at.
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, intervalMs);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refresh();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [intervalMs, router]);

  return null;
}