import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const rpc = vi.fn();
const userClient = vi.fn((_token: string) => ({ rpc }));
const lookups: string[][] = [];
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => { throw new Error('the session check must not use the service key'); } }));
vi.mock('@/lib/supabase/cached', () => ({
  userClient: (t: string) => userClient(t),
  userTag: (id: string) => `user:${id}`,
  cachedLookup: (key: string[], _tags: string[], read: () => Promise<unknown>) => { lookups.push(key); return read(); },
}));

import { getClaimsUser } from './claims';

const client = (sessionId?: string) => ({
  auth: {
    getSession: async () => ({ data: { session: { access_token: `token-of-${sessionId}` } } }),
    getClaims: async () => ({
      data: { claims: { sub: 'u1', email: 'a@b.test', session_id: sessionId, app_metadata: { department: 'qc' } } },
      error: null,
    }),
  },
}) as unknown as SupabaseClient;

beforeEach(() => { rpc.mockReset(); userClient.mockClear(); lookups.length = 0; });

describe('getClaimsUser — a valid token still needs a live session', () => {
  it('rejects a token whose session is gone (removed login, reset password)', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await getClaimsUser(client('s-dead'))).toBeNull();
  });

  it('accepts a live session and asks the database once within the cache window', async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    expect((await getClaimsUser(client('s-live')))?.sessionId).toBe('s-live');
    await getClaimsUser(client('s-live'));
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("asks with the user's own token, cached under their id and session", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    await getClaimsUser(client('s-own'));
    expect(userClient).toHaveBeenCalledWith('token-of-s-own');
    expect(rpc).toHaveBeenCalledWith('my_session_is_live');
    expect(lookups).toEqual([['session-live', 'u1', 's-own']]);
  });

  it('a database error does not sign anyone out, and is not cached', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    expect(await getClaimsUser(client('s-err'))).not.toBeNull();
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await getClaimsUser(client('s-err'))).toBeNull();
  });
});
