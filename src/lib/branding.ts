// src/lib/branding.ts
// Server-only. Loads company branding from the `company_settings` table —
// a single row, editable by an Admin user from /admin/settings — instead
// of environment variables, so a company can change its own name, address,
// support email, and logo without a redeploy or a call to whoever set this
// up.
//
// NEVER import this from a client component: it's server-only (next/cache).
// Client components read branding via
// src/components/brand/BrandingProvider.tsx's useBranding() instead, fed
// by the one getBranding() call made in the root layout.
//
// Branding is public (it's on /track), so it's read with the public key
// (migration 119's read policy) and cached once for everyone: CACHE_TTL_MS
// in this instance's memory, then the shared Data Cache (LOOKUP_TTL_S, tag
// BRANDING_TAG). The settings form calls invalidateBrandingCache() after
// every save, which clears both, so edits show at once.

import { revalidateTag } from 'next/cache';
import { BRANDING_TAG, cachedLookup, publicClient } from '@/lib/supabase/cached';
import { DEFAULT_BRANDING, type Branding } from '@/lib/branding-utils';

export type { Branding } from '@/lib/branding-utils';
export { DEFAULT_BRANDING, slugify, productionNameLines } from '@/lib/branding-utils';

const CACHE_TTL_MS = 60_000;
let cache: { value: Branding; expiresAt: number } | null = null;

export function invalidateBrandingCache(): void {
  cache = null;
  revalidateTag(BRANDING_TAG);
}

export async function getBranding(): Promise<Branding> {
  if (cache && cache.expiresAt > Date.now()) return cache.value;

  try {
    const data = await cachedLookup(['branding'], [BRANDING_TAG], async () => {
      const { data, error } = await publicClient()
        .from('company_settings')
        .select('*')
        .eq('id', 1)
        .maybeSingle();
      if (error) throw error; // not cached
      if (!data) throw new Error('company_settings row 1 not readable'); // nor an empty answer
      return data;
    });

    const value: Branding = {
      name: data.company_name || DEFAULT_BRANDING.name,
      shortName: data.company_short_name || DEFAULT_BRANDING.shortName,
      productionName: data.company_production_name || DEFAULT_BRANDING.productionName,
      address: data.address || DEFAULT_BRANDING.address,
      supportEmail: data.support_email || DEFAULT_BRANDING.supportEmail,
      returnAddress: data.return_address || DEFAULT_BRANDING.returnAddress,
      logoUrl: data.logo_url || null,
    };
    cache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  } catch {
    // DB unreachable, or migration 119 hasn't run yet on this project —
    // fail soft to generic defaults rather than 500ing every page.
    return DEFAULT_BRANDING;
  }
}
