// src/app/api/notification-recipients/[id]/route.ts
// DELETE /api/notification-recipients/[id] — remove a dispatch-alert recipient. Admin only.

import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { getUserPermissions, canDeptManageNotificationRecipients } from '@/lib/constants/departments';
import { refuseDelete } from '@/lib/api/deleteGate';

type Params = { params: Promise<{ id: string }> };

export async function DELETE(request: NextRequest, { params }: Params) {
  const { id } = await params;

  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const perms = await getUserPermissions(user);
  const noDelete = await refuseDelete('alert_recipients', 'remove recipients');
  if (noDelete) return noDelete;
  if (!canDeptManageNotificationRecipients(perms)) {
    return NextResponse.json({ error: 'Only Admin can manage dispatch alert recipients' }, { status: 403 });
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from('internal_notification_recipients')
    .delete()
    .eq('id', id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
