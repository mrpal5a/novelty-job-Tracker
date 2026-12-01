import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }));
import toast from 'react-hot-toast';
import { optimisticWrite } from './optimistic';

type Page = { cards: { id: string; status: string }[] };
const isPage = (d: unknown): d is Page => !!d && Array.isArray((d as Page).cards);
const approve = (d: unknown) =>
  isPage(d) ? { cards: d.cards.map((c) => (c.id === 'a' ? { ...c, status: 'Approved' } : c)) } : d;

function setup() {
  const qc = new QueryClient();
  qc.setQueryData(['cards', 1], { cards: [{ id: 'a', status: 'Pending' }] });
  qc.setQueryData(['cards', 'summary'], { pending: 1 });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  return { qc, invalidate };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('optimisticWrite', () => {
  beforeEach(() => vi.mocked(toast.error).mockClear());

  it('shows the change before the server answers, keeps it on success', async () => {
    const { qc, invalidate } = setup();
    let seenWhileSending: unknown;
    const out = await optimisticWrite({
      queryClient: qc, queryKey: ['cards'], update: approve, failMsg: 'x',
      send: async () => { seenWhileSending = qc.getQueryData(['cards', 1]); return json(200, { ok: 1 }); },
    });
    expect(seenWhileSending).toEqual({ cards: [{ id: 'a', status: 'Approved' }] });
    expect(out).toEqual({ ok: 1 });
    expect(qc.getQueryData(['cards', 'summary'])).toEqual({ pending: 1 }); // other shapes untouched
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['cards'] });
  });

  it('puts every copy back and shows the server reason when refused', async () => {
    const { qc, invalidate } = setup();
    const out = await optimisticWrite({
      queryClient: qc, queryKey: ['cards'], update: approve, failMsg: 'fallback',
      send: async () => json(409, { error: 'Already made' }),
    });
    expect(out).toBeNull();
    expect(qc.getQueryData(['cards', 1])).toEqual({ cards: [{ id: 'a', status: 'Pending' }] });
    expect(toast.error).toHaveBeenCalledWith('Already made');
    expect(invalidate).toHaveBeenCalled();
  });

  it('puts it back when the connection drops', async () => {
    const { qc, invalidate } = setup();
    const out = await optimisticWrite({
      queryClient: qc, queryKey: ['cards'], update: approve, failMsg: 'x',
      send: async () => { throw new TypeError('Failed to fetch'); },
    });
    expect(out).toBeNull();
    expect(qc.getQueryData(['cards', 1])).toEqual({ cards: [{ id: 'a', status: 'Pending' }] });
    expect(invalidate).toHaveBeenCalled();
  });
});
