// src/app/api/plates/[id]/route.ts
// ============================================================
// GET    /api/plates/[id] — who last changed the plate, and when
// PATCH  /api/plates/[id] — correct any field on a plate record
// DELETE /api/plates/[id] — remove a plate record outright
//                           Prepress or Admin only.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { getUserPermissions, canDeptManageDiesPlates } from '@/lib/constants/departments';
import { colorsFrom, layoutFrom } from '@/lib/plateDie';
import { refuseDelete } from '@/lib/api/deleteGate';
import { lastChangeResponse } from '@/lib/api/lastChange';

type Params = { params: Promise<{ id: string }> };

const TEXT_FIELDS = [
  'pm_code',
  'item_name',
  'across_size',
  'around_size',
  'material',
  'direction',
  'roll_sheet',
  'plate_id',
  'plate_date',
  'location',
] as const;

const INT_FIELDS = ['cylinder', 'label_per_round', 'total_colors'] as const;

export async function GET(_request: NextRequest, { params }: Params) {
  return lastChangeResponse('plates', (await params).id);
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createServerSupabaseClient();

  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const perms = await getUserPermissions(user);
  if (!perms) return NextResponse.json({ error: 'Invalid department' }, { status: 403 });

  if (!canDeptManageDiesPlates(perms)) {
    return NextResponse.json(
      { error: 'Only Prepress or Admin can update plates' },
      { status: 403 }
    );
  }

  const body = await request.json();
  const updates: Record<string, unknown> = {};

  if ('party' in body) {
    const party = typeof body.party === 'string' ? body.party.trim() : '';
    if (!party) return NextResponse.json({ error: 'Party is required' }, { status: 400 });
    updates.party = party;
  }

  for (const field of TEXT_FIELDS) {
    if (field in body) {
      updates[field] = typeof body[field] === 'string' ? body[field].trim() || null : null;
    }
  }

  for (const field of INT_FIELDS) {
    if (field in body) {
      const raw = body[field];
      if (raw === null || raw === undefined || raw === '') {
        updates[field] = null;
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n)) {
          return NextResponse.json(
            { error: `${field.replace(/_/g, ' ')} must be a number` },
            { status: 400 }
          );
        }
        updates[field] = Math.trunc(n);
      }
    }
  }

  // Linking a die: its layout and this plate's are kept in step by the
  // database (migration 101).
  if ('die_id' in body) {
    updates.die_id = typeof body.die_id === 'string' ? body.die_id.trim() || null : null;
  }
  if ('flatbed_die_id' in body) {
    updates.flatbed_die_id = typeof body.flatbed_die_id === 'string' ? body.flatbed_die_id.trim() || null : null;
  }
  // A plate runs on a roto die or a flatbed die, never both (migration 118):
  // linking one unlinks the other.
  if (updates.die_id && updates.flatbed_die_id) {
    return NextResponse.json({ error: 'Link a roto die or a flatbed die, not both' }, { status: 400 });
  }
  if (updates.die_id) updates.flatbed_die_id = null;
  if (updates.flatbed_die_id) updates.die_id = null;
  Object.assign(updates, layoutFrom(body));
  if ('colors' in body) updates.colors = colorsFrom(body.colors);

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from('plates')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Plate not found' }, { status: 404 });

  return NextResponse.json({ plate: data });
}

// Hard delete. These rows are typed by hand and duplicates happen; nothing
// else in the schema points at a plate, so there is no history to preserve.
// Its die stays; the die keeps the layout.
export async function DELETE(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createServerSupabaseClient();

  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const perms = await getUserPermissions(user);
  const noDelete = await refuseDelete('dies_plates', 'delete plates');
  if (noDelete) return noDelete;
  if (!perms) return NextResponse.json({ error: 'Invalid department' }, { status: 403 });

  if (!canDeptManageDiesPlates(perms)) {
    return NextResponse.json(
      { error: 'Only Prepress or Admin can delete plates' },
      { status: 403 }
    );
  }

  const admin = createAdminClient();
  const { error } = await admin.from('plates').delete().eq('id', id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ success: true });
}
