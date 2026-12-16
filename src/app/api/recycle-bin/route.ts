// src/app/api/recycle-bin/route.ts
// ============================================================
// GET  /api/recycle-bin        — what was deleted in the last 30 days, newest first
// POST /api/recycle-bin {id}   — put one item back
// Admin only, the same gate as the Activity Log.
// The stored copy itself is never sent: it can hold prices.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { getUserPermissions, invalidateDeptCache } from '@/lib/constants/departments';
import { RECYCLE_DAYS, restoreRefusal } from '@/lib/recycleBin';

async function refuseNonAdmin(): Promise<NextResponse | null> {
  const user = await getClaimsUser(await createServerSupabaseClient());
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if ((await getUserPermissions(user))?.isSuperAdmin) return null;
  return NextResponse.json({ error: 'Only Admin can use the Recycle Bin' }, { status: 403 });
}

const oldest = () => new Date(Date.now() - RECYCLE_DAYS * 86_400_000).toISOString();

export async function GET() {
  const denied = await refuseNonAdmin();
  if (denied) return denied;

  // ponytail: the newest 1,000, searched in the browser. A month is about 450
  // deletes; page it like the Activity Log if that grows.
  const { data, error } = await createAdminClient()
    .from('recycle_bin')
    .select('id, deleted_at, actor_name, table_name, label, extra')
    .gt('deleted_at', oldest())
    .order('id', { ascending: false })
    .limit(1000);
  if (error) {
    console.error('[GET /api/recycle-bin]', error);
    return NextResponse.json({ error: 'Could not load the Recycle Bin' }, { status: 500 });
  }
  return NextResponse.json({ items: data });
}

export async function POST(request: NextRequest) {
  const denied = await refuseNonAdmin();
  if (denied) return denied;

  const { id } = await request.json().catch(() => ({}));
  if (!Number.isSafeInteger(id) || id <= 0) return NextResponse.json({ error: 'Which item?' }, { status: 400 });

  const admin = createAdminClient();
  const { data: item, error: readError } = await admin
    .from('recycle_bin').select('table_name').eq('id', id).maybeSingle();
  if (readError) {
    console.error('[POST /api/recycle-bin] read', readError);
    return NextResponse.json({ error: 'Could not restore this item' }, { status: 500 });
  }
  const { data, error } = item
    ? await admin.rpc('recycle_restore', { p_id: id })
    : { data: null, error: { code: 'RB001', details: null } };
  if (error) {
    const refusal = restoreRefusal(error, item?.table_name ?? '');
    if (refusal) return NextResponse.json({ error: refusal.error }, { status: refusal.status });
    console.error('[POST /api/recycle-bin]', error);
    return NextResponse.json({ error: 'Could not restore this item. Nothing was changed.' }, { status: 500 });
  }
  if (item?.table_name === 'departments') await invalidateDeptCache();
  return NextResponse.json({ ok: true, ...data });
}
