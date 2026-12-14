// src/app/api/team/[id]/permissions/route.ts
// ============================================================
// GET /api/team/[id]/permissions — a person's department permissions and
//     their own exceptions (migration 121).
// PUT /api/team/[id]/permissions — replace their exceptions:
//     { overrides: [{ kind, key, effect: 'allow' | 'deny' }] }.
//
// Super-admin departments only (the department's flag, which no exception
// can give), never on your own login, never on a super-admin's login (they
// can't be narrowed). The rest is checked by cleanOverrides.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { revalidateTag } from 'next/cache';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getClaimsUser } from '@/lib/supabase/claims';
import { userTag } from '@/lib/supabase/cached';
import { cleanOverrides, forgetOverrides, getDeptPermissions, getUserPermissions, type PermissionOverride } from '@/lib/constants/departments';
import { deptKeyOf } from '@/lib/identity';
import { usernameOf } from '@/lib/username';

type Params = { params: Promise<{ id: string }> };

/** The signed-in super admin and the person being looked at, or the response refusing it. */
async function gate(id: string) {
  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as const;
  if (!(await getUserPermissions(user))?.isSuperAdmin) {
    return { error: NextResponse.json({ error: 'Only Admin can give a person their own permissions' }, { status: 403 }) } as const;
  }
  if (id === user.id) {
    return { error: NextResponse.json({ error: "You can't change your own permissions" }, { status: 400 }) } as const;
  }
  const admin = createAdminClient();
  const { data, error } = await admin.auth.admin.getUserById(id);
  if (error || !data?.user) return { error: NextResponse.json({ error: 'Team member not found' }, { status: 404 }) } as const;
  const dept = await getDeptPermissions(deptKeyOf(data.user));
  if (!dept) return { error: NextResponse.json({ error: 'This login has no department' }, { status: 400 }) } as const;
  return { admin, target: data.user, dept } as const;
}

async function overridesOf(admin: ReturnType<typeof createAdminClient>, id: string) {
  return admin.from('user_permission_overrides').select('id, kind, key, effect').eq('user_id', id).order('kind').order('key');
}

export async function GET(_request: NextRequest, { params }: Params): Promise<NextResponse> {
  const { id } = await params;
  const g = await gate(id);
  if (g.error) return g.error;
  const { data, error } = await overridesOf(g.admin, id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ department: g.dept, overrides: (data ?? []).map(({ kind, key, effect }) => ({ kind, key, effect })) });
}

export async function PUT(request: NextRequest, { params }: Params): Promise<NextResponse> {
  const { id } = await params;
  const g = await gate(id);
  if (g.error) return g.error;
  if (g.dept.isSuperAdmin) {
    return NextResponse.json({ error: 'Admin logins always have every permission' }, { status: 400 });
  }

  const body = await request.json().catch(() => ({}));
  const cleaned = cleanOverrides(body?.overrides, g.dept);
  if ('error' in cleaned) return NextResponse.json({ error: cleaned.error }, { status: 400 });

  // Write the new set first, then remove what's no longer in it: if the
  // second step fails, old exceptions linger (a deny stays a deny) rather
  // than the person quietly getting their department's full access.
  const { data: existing, error: readError } = await overridesOf(g.admin, id);
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 });

  const username = usernameOf(g.target.app_metadata, g.target.email);
  if (cleaned.rows.length) {
    const { error } = await g.admin
      .from('user_permission_overrides')
      .upsert(cleaned.rows.map((o) => ({ user_id: id, username, ...o })), { onConflict: 'user_id,kind,key' });
    if (error) return NextResponse.json({ error: `Nothing was saved: ${error.message}` }, { status: 500 });
  }
  const keep = new Set(cleaned.rows.map((o) => `${o.kind}:${o.key}`));
  const stale = (existing ?? []).filter((o) => !keep.has(`${o.kind}:${o.key}`)).map((o) => o.id);
  if (stale.length) {
    const { error } = await g.admin.from('user_permission_overrides').delete().in('id', stale);
    if (error) return NextResponse.json({ error: `Saved, but old exceptions could not be removed: ${error.message}` }, { status: 500 });
  }

  // Their next request reads the new set (other server instances within a minute).
  forgetOverrides(id);
  revalidateTag(userTag(id));

  return NextResponse.json({ department: g.dept, overrides: cleaned.rows satisfies PermissionOverride[] });
}
