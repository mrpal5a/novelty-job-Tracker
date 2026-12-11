// src/lib/supabase/cached.ts
// ============================================================
// Rarely-changing lookups kept a few minutes in Next's Data Cache (shared by
// every server instance), instead of read from Supabase on every request.
// 2026-12-11: session_is_live 36,535 reads in 11 days, the three department
// permission tables 9,320 each, departments 10,350, company_settings 5,410.
//
// Rules:
// - Keyed by the user's id (and session) and read with that user's own token
//   (userClient), so their RLS applies and one person's answer is never
//   served to another. Only data everyone may see (branding) is shared.
// - Tagged, and every save that changes the data calls revalidateTag, so a
//   change shows at once instead of after the TTL.
// - Middleware (Edge, Next 14) has no Data Cache: there unstable_cache
//   throws, and the lookup just runs (callers keep a short in-memory cache).
// - A failed read throws, so it's never cached.
// ============================================================

import { unstable_cache } from 'next/cache';
import { createClient } from '@supabase/supabase-js';

/** Seconds a cached lookup is trusted before it's read again. */
export const LOOKUP_TTL_S = 300;

export const userTag = (userId: string) => `user:${userId}`;
export const DEPT_TAG = 'dept-permissions';
export const BRANDING_TAG = 'branding';

export async function cachedLookup<T>(key: string[], tags: string[], read: () => Promise<T>): Promise<T> {
  try {
    return await unstable_cache(read, key, { revalidate: LOOKUP_TTL_S, tags })();
  } catch (e) {
    if (e instanceof Error && e.message.includes('incrementalCache missing')) return read();
    throw e;
  }
}

/** A Supabase client acting as the user who owns `accessToken` (anon key + their JWT: RLS applies). */
export function userClient(accessToken: string) {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** The public (anon key) client: for data readable by anyone, e.g. branding. */
export function publicClient() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
