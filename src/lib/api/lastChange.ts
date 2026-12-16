// src/lib/api/lastChange.ts
// Who last changed a plate or die, and when. Only the name and time: the rest
// of the activity log is Admin's. Anyone who can see the lists can see this.
// ponytail: read from the activity log, which keeps 12 months; a record last
// changed before that reads "Not recorded". Add an updated_by column if it matters.

import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { createAdminClient } from '@/lib/supabase/admin';

export async function lastChangeResponse(table: 'plates' | 'dies', id: string) {
  const user = await getClaimsUser(await createServerSupabaseClient());
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { data, error } = await createAdminClient()
    .from('activity_log')
    .select('actor_name, changed_at')
    .eq('table_name', table)
    .eq('row_id', id)
    .eq('action', 'changed')
    .order('id', { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // A person's edit counts before a bulk fill nobody signed in for.
  const last = data.find((c) => c.actor_name) ?? data[0];
  return NextResponse.json({ modified: last ? { by: last.actor_name ?? 'System', at: last.changed_at } : null });
}
