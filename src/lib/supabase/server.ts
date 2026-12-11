// src/lib/supabase/server.ts
// Server-side Supabase client for React Server Components and API Route Handlers.
// Uses cookies to read the authenticated session — never exposes service role key.

import { createServerClient, type CookieOptions } from '@supabase/ssr';

export async function createServerSupabaseClient() {
  // Imported here, not at the top: lib/constants/departments.ts loads this file
  // (lazily) and also reaches client bundles, where a static next/headers
  // import fails the build. Same reason as lib/supabase/admin.ts.
  const { cookies } = await import('next/headers');
  const cookieStore = await cookies();

  return createServerClient<any>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options);
            });
          } catch {
            // setAll called from a Server Component — safe to ignore,
            // middleware handles session refresh.
          }
        },
      },
    }
  );
}
