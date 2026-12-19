import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/supabase/server', () => ({ createServerSupabaseClient: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

import { loadIssuedCards, loadJobCardSources } from './jobCardSources';

/** Answers every query with one line or nothing, and notes what was asked of the order lines. */
function fakeDb() {
  const asked: string[] = [];
  const db = {
    from: (table: string) => {
      const data = table === 'job_separations' ? [{ id: 'l1', pm_code: null }] : [];
      const query: unknown = new Proxy({}, {
        get: (_, key) => key === 'then' ? (done: (v: unknown) => void) => done({ data, error: null })
          : (arg: string) => { if (key === 'select' && table === 'job_separations') asked.push(arg); return query; },
      });
      return query;
    },
  };
  return { db: db as unknown as SupabaseClient, asked };
}

describe('order line columns a job card reads', () => {
  it('asks only for granted columns when read as the signed-in user', async () => {
    const { db, asked } = fakeDb();
    await loadIssuedCards(db, 'l1');
    expect(asked).toHaveLength(1);
    expect(asked[0]).not.toMatch(/chosen_records|rate|order_value|\*/);
  });

  it('brings the line’s choices for those who make the card', async () => {
    const { db, asked } = fakeDb();
    await loadJobCardSources(db, 'l1');
    expect(asked[0]).toContain('chosen_records');
  });
});
