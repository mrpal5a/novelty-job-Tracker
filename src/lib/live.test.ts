import { describe, it, expect, vi, beforeEach } from 'vitest';

// A fake browser (node test env) and a fake Supabase channel we can drive.
let visibility: 'visible' | 'hidden' = 'visible';
const docListeners: Record<string, () => void> = {};
vi.stubGlobal('document', {
  get visibilityState() { return visibility; },
  addEventListener: (type: string, fn: () => void) => { docListeners[type] = fn; },
});
const realFetch = vi.fn(async () => new Response('{}'));
vi.stubGlobal('window', { fetch: realFetch });

let emit: (p: unknown) => void = () => {};
let status: (s: string) => void = () => {};
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }) },
    channel: () => {
      const ch = {
        on: (_t: string, _f: unknown, cb: (p: unknown) => void) => { emit = cb; return ch; },
        subscribe: (cb: (s: string) => void) => { status = cb; return ch; },
      };
      return ch;
    },
    removeChannel: async () => {},
  }),
}));

import { onTableChange, notMyEcho, myUserId } from './live';

const change = (changed_by: string) => ({ eventType: 'UPDATE', new: { name: 'job_separations', changed_by } });

beforeEach(() => { vi.useFakeTimers(); visibility = 'visible'; });

describe('live refresh', () => {
  it('debounces a burst, holds while hidden, runs once on return, catches up on reconnect', async () => {
    const refresh = vi.fn();
    const off = onTableChange('data_versions', refresh);
    status('SUBSCRIBED');

    emit(change('someone')); emit(change('someone'));
    vi.advanceTimersByTime(600);
    expect(refresh).toHaveBeenCalledTimes(1);

    visibility = 'hidden';
    emit(change('someone')); emit(change('someone'));
    vi.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    visibility = 'visible';
    docListeners.visibilitychange();
    vi.advanceTimersByTime(600);
    expect(refresh).toHaveBeenCalledTimes(2);

    status('CLOSED'); status('SUBSCRIBED'); // reconnect
    vi.advanceTimersByTime(600);
    expect(refresh).toHaveBeenCalledTimes(3);
    off();
  });

  it("skips this tab's own echo, but not the same user's change from another device", async () => {
    await myUserId();
    expect(notMyEcho(change('me') as never)).toBe(true); // no save from this tab: another device
    await window.fetch('/api/job-separations/1', { method: 'PATCH' });
    expect(notMyEcho(change('me') as never)).toBe(false);
    expect(notMyEcho(change('someone') as never)).toBe(true);
    vi.advanceTimersByTime(6_000);
    expect(notMyEcho(change('me') as never)).toBe(true);
  });
});
