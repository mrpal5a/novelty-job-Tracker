// src/app/api/job-separations/[id]/cancel/route.ts
// ============================================================
// POST /api/job-separations/[id]/cancel — mark a row cancelled instead of
// deleting it (Prepress or Admin). Replaces the old hard DELETE: the row
// and its Sr. No. stay visible forever, struck through, so nobody has to
// wonder where a number went. One-way — there's no un-cancel endpoint.
// A reason is required so the strike-through is self-explaining.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { getUserPermissions, canDeptManageJobSeparation } from '@/lib/constants/departments';
import { refuseDelete } from '@/lib/api/deleteGate';

type Params = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Params) {
  const { id } = await params;

  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const perms = await getUserPermissions(user);
  const noDelete = await refuseDelete('job_separation', 'cancel lines');
  if (noDelete) return noDelete;
  if (!perms) return NextResponse.json({ error: 'Invalid department' }, { status: 403 });

  if (!canDeptManageJobSeparation(perms)) {
    return NextResponse.json(
      { error: 'Only Prepress or Admin can cancel a job separation row' },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) {
    return NextResponse.json({ error: 'A cancellation reason is required' }, { status: 400 });
  }

  const admin = createAdminClient();

  const { data: existing, error: fetchError } = await admin
    .from('job_separations')
    .select('id, cancelled_at, job_status')
    .eq('id', id)
    .maybeSingle();   // .single() turns "no such row" into an error, and the 404 below into a 500

  if (fetchError) {
    return NextResponse.json({ error: fetchError.message }, { status: 500 });
  }
  if (!existing) {
    return NextResponse.json({ error: 'Job separation row not found' }, { status: 404 });
  }
  if (existing.cancelled_at) {
    return NextResponse.json({ error: 'This row has already been cancelled' }, { status: 409 });
  }
  // A cancelled line keeps its Artwork Status forever (no edits after
  // cancel), and leftover text there spoils sorting by that column.
  if (existing.job_status?.trim()) {
    return NextResponse.json(
      { error: 'Clear the Artwork Status first, then cancel. The reason goes in the cancel box.' },
      { status: 409 }
    );
  }

  const { data, error } = await admin
    .from('job_separations')
    .update({
      cancelled_at:  new Date().toISOString(),
      cancelled_by:  user.email ?? perms.key,
      cancel_reason: reason,
    })
    .eq('id', id)
    .is('cancelled_at', null)
    .select()
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) {
    return NextResponse.json({ error: 'This row has already been cancelled' }, { status: 409 });
  }

  return NextResponse.json({ job_separation: data });
}
