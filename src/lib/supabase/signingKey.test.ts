import { describe, it, expect, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { PROJECT_SIGNING_KEYS } from './claims';

const b64url = (b: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof b === 'string' ? b : new Uint8Array(b)).toString('base64url');

async function signedToken(kid: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const header = b64url(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid }));
  const payload = b64url(JSON.stringify({ sub: 'u1', exp: Math.floor(Date.now() / 1000) + 600 }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return { token: `${header}.${payload}.${b64url(sig)}`, jwk: await crypto.subtle.exportKey('jwk', pair.publicKey) };
}

describe('bundled signing key', () => {
  it('is public only (no private "d" part)', () => {
    for (const k of PROJECT_SIGNING_KEYS) expect(k).not.toHaveProperty('d');
  });

  it('a token signed with another key is still checked the normal way (JWKS download)', async () => {
    const { token, jwk } = await signedToken('rotated-key');
    const fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: 'rotated-key', alg: 'ES256' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    const supabase = createClient('https://example.supabase.co', 'anon', { global: { fetch }, auth: { persistSession: false } });

    const { data, error } = await supabase.auth.getClaims(token, { keys: PROJECT_SIGNING_KEYS });

    expect(error).toBeNull();
    expect(data?.claims.sub).toBe('u1');
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toContain('/.well-known/jwks.json');
  });

  it('a token signed with a listed key never touches the network', async () => {
    const { token, jwk } = await signedToken('listed');
    const fetch = vi.fn();
    const supabase = createClient('https://example.supabase.co', 'anon', { global: { fetch }, auth: { persistSession: false } });

    const { error } = await supabase.auth.getClaims(token, { keys: [{ ...jwk, kid: 'listed', alg: 'ES256' }] as typeof PROJECT_SIGNING_KEYS });

    expect(error).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
