// src/app/api/jobs/[id]/comments/route.ts
// ============================================================
// GET  /api/jobs/[id]/comments?stage=Quality+Check  — fetch comments for a stage
// POST /api/jobs/[id]/comments                       — add a comment
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { getUserPermissions } from '@/lib/constants/departments';
import { appMetaOf } from '@/lib/identity';
import { parseNoteId } from '@/lib/notesView';
import { usernameOf } from '@/lib/username';
import { pushTo } from '@/lib/push';

type Params = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createServerSupabaseClient();

  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const stage = new URL(request.url).searchParams.get('stage');

  let query = supabase
    .from('stage_comments')
    .select('*')
    .eq('job_id', id)
    .order('created_at', { ascending: true });

  if (stage) query = query.eq('stage', stage);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ comments: data });
}

export async function POST(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const supabase = await createServerSupabaseClient();

  const user = await getClaimsUser(supabase);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const perms = await getUserPermissions(user);
  if (!perms) return NextResponse.json({ error: 'Invalid department' }, { status: 403 });

  const body = await request.json();
  const { stage, comment } = body;

  if (!stage?.trim() || !comment?.trim()) {
    return NextResponse.json(
      { error: 'stage and comment are required' },
      { status: 400 }
    );
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from('stage_comments')
    .insert({
      job_id:           id,
      stage:            stage.trim(),
      comment:          comment.trim(),
      reply_to_id:      parseNoteId(body?.reply_to_id),
      created_by:       perms.key,
      created_by_email: user.email ?? null,
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Everyone but the writer, titled like the in-tab alert: "who — job".
  const { data: job } = await admin.from('jobs').select('job_name, po_number').eq('id', id).maybeSingle();
  const who = usernameOf(appMetaOf(user), user.email);
  const jobLabel = job?.job_name || job?.po_number;
  await pushTo('everyone', user.email, {
    title: jobLabel ? `${who} — ${jobLabel}` : who,
    body:  data.comment,
    tag:   data.id,
    open:  { kind: 'notes' },
  });

  return NextResponse.json({ comment: data }, { status: 201 });
}
