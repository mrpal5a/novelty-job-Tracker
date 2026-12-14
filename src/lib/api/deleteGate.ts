// src/lib/api/deleteGate.ts
// The delete check every record area's DELETE route adds after its own
// sign-in and edit checks (migration 122): the area's delete permission,
// which needs its edit permission too. null = go ahead.

import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions, canDeptDelete } from '@/lib/constants/departments';
import type { AreaKey } from '@/lib/constants/features';

export async function refuseDelete(area: AreaKey, what = 'delete this'): Promise<NextResponse | null> {
  const user = await getClaimsUser(await createServerSupabaseClient());
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (canDeptDelete(await getUserPermissions(user), area)) return null;
  return NextResponse.json({ error: `You don’t have permission to ${what}` }, { status: 403 });
}
