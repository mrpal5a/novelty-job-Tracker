// src/middleware.ts
// ============================================================
// Auth guard middleware.
// - /admin/*   → requires authenticated Supabase session
// - /display/* → production-room wall displays; also require a session
// - /track/* → public, no auth required
// - /api/cron/* → validated by CRON_SECRET header, no auth session needed
// - /api/notifications/* → internal-only (fired server-to-server from
//   jobs/[id]/status/route.ts, no user session to forward); validated by
//   the same CRON_SECRET header convention so they can't be hit directly
// - /api/* (mutating methods) → rejects the read-only Viewer department;
//   see the Viewer note in lib/constants/departments.ts. Individual routes
//   still do their own department checks — this is a backstop, not the
//   only gate — because a few routes (e.g. POST /api/jobs) don't check
//   department at all today and would otherwise let Viewer write there.
// - / → redirects authenticated users to /admin, unauthenticated to /track
// - non-api pages on any *.vercel.app host → 308 redirect to the configured
//   canonical custom domain (NEXT_PUBLIC_CANONICAL_DOMAIN), so that's the
//   one URL users ever see. No-op until that env var is set.
//   /api/* is excluded so Vercel's own cron/internal calls to the
//   .vercel.app deployment URL aren't redirected and dropped.
// ============================================================

import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getDeptPermissions } from '@/lib/constants/departments';
import { getClaimsUser } from '@/lib/supabase/claims';
import { ACTOR_HEADER, deptKeyOf } from '@/lib/identity';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const CANONICAL_HOST = process.env.NEXT_PUBLIC_CANONICAL_DOMAIN || '';

// Constant-time secret check. `!==` stops at the first wrong character, so
// response time leaks how much of a guess is right. Hashing first makes both
// sides the same length (no length leak either); Edge has no timingSafeEqual.
async function secretMatches(given: string | null | undefined, secret: string | undefined): Promise<boolean> {
  if (!secret || !given) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, secret].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Who is writing, for the activity log (migration 089). Only this file may
  // set it, below, once the session is verified; anything a caller sent is
  // dropped here. That's why every pass-through forwards { request }: a bare
  // NextResponse.next() would hand the route the caller's original headers.
  request.headers.delete(ACTOR_HEADER);

  // Canonicalize the domain: send anyone on a .vercel.app host to the
  // configured canonical domain, preserving path/query. Skip /api/* —
  // Vercel cron and server-to-server notification calls hit the deployment
  // URL directly and must not be redirected.
  const host = request.headers.get('host');
  if (CANONICAL_HOST && host?.endsWith('.vercel.app') && host !== CANONICAL_HOST && !pathname.startsWith('/api/')) {
    const canonicalUrl = new URL(
      `${pathname}${request.nextUrl.search}`,
      `https://${CANONICAL_HOST}`
    );
    return NextResponse.redirect(canonicalUrl, 308);
  }

  // Cron jobs: validated by secret header, not Supabase auth. Vercel Cron
  // sends the secret as "Authorization: Bearer <CRON_SECRET>"; x-cron-secret
  // is for calling it by hand. No secret configured means nobody gets in.
  const secret = process.env.CRON_SECRET;
  if (pathname.startsWith('/api/cron/')) {
    const cronSecret = request.headers.get('x-cron-secret')
      ?? request.headers.get('authorization')?.replace(/^Bearer /, '');
    if (!(await secretMatches(cronSecret, secret))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return NextResponse.next({ request });
  }

  // Notification fan-out: internal-only, called server-to-server with no
  // user session to check — gated by the same secret-header convention.
  if (pathname.startsWith('/api/notifications/')) {
    const internalSecret = request.headers.get('x-internal-secret');
    if (!(await secretMatches(internalSecret, secret))) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return NextResponse.next({ request });
  }

  // Public tracking portal — no auth required
  if (pathname.startsWith('/track')) {
    return NextResponse.next({ request });
  }

  // Every other /api/* route checks its own session, but a mutating call
  // (anything but a read) gets one extra check here: reject it outright if
  // the caller is a Viewer, regardless of whether the route remembered to
  // check department itself. An unauthenticated or non-Viewer request just
  // falls through to the route's own handling, unchanged.
  if (pathname.startsWith('/api/')) {
    // /api/push only files the caller's own device for notifications —
    // Viewers get notified too.
    if (SAFE_METHODS.has(request.method) || pathname === '/api/push') return NextResponse.next({ request });

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll() {
            // No page response to attach refreshed cookies to on an API
            // request — the route handler's own client refreshes the
            // session cookie when needed.
          },
        },
      }
    );
    const user = await getClaimsUser(supabase);
    const perms = await getDeptPermissions(deptKeyOf(user), supabase);
    if (perms?.isReadOnly) {
      return NextResponse.json(
        { error: 'Viewers have read-only access' },
        { status: 403 }
      );
    }
    if (user) request.headers.set(ACTOR_HEADER, user.id);
    return NextResponse.next({ request });
  }

  // For /admin/* and / — check Supabase session
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh session — critical to call this in middleware
  const user = await getClaimsUser(supabase);

  // Root redirect
  if (pathname === '/') {
    if (user) {
      return NextResponse.redirect(new URL('/admin', request.url));
    } else {
      return NextResponse.redirect(new URL('/track', request.url));
    }
  }

  // Admin routes and the production-room machine displays: require a session.
  // A room screen signs in once; the display's own polling keeps it refreshed.
  if (pathname.startsWith('/admin') || pathname.startsWith('/display')) {
    if (!user) {
      const loginUrl = new URL('/login', request.url);
      loginUrl.searchParams.set('redirectTo', pathname);
      return NextResponse.redirect(loginUrl);
    }
  }

  // Login page: redirect to /admin if already authenticated
  if (pathname === '/login' && user) {
    return NextResponse.redirect(new URL('/admin', request.url));
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    // Match all paths except static files and Next.js internals
    // (and Vercel's own /_vercel beacons, and the service worker, which the browser re-fetches to check for updates)
    '/((?!_next/static|_next/image|_vercel|favicon.ico|sw\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
