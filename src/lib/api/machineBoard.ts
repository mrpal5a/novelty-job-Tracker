// src/lib/api/machineBoard.ts
// Shared auth helper for the machine-board API routes (/api/machines/**).
// Route files may only export HTTP handlers, so this lives here.

import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getDeptPermissions } from '@/lib/constants/departments';
import type { DeptPermissions } from '@/lib/constants/departments';
import { deptKeyOf } from '@/lib/identity';
import { createAdminClient } from '@/lib/supabase/admin';

export async function requireDept(): Promise<
  { perms: DeptPermissions } | { error: NextResponse }
> {
  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  if (!user) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  const perms = await getDeptPermissions(deptKeyOf(user));
  if (!perms) {
    return { error: NextResponse.json({ error: 'Invalid department in token' }, { status: 403 }) };
  }
  return { perms };
}

/** The live board: machines, their active queues (with job info) and the open
 *  jobs that can be queued. Shared by GET /api/machines and the Machines page,
 *  which renders it on the server so the page doesn't jump when it arrives. */
export async function getMachineBoard() {
  const admin = createAdminClient();
  const [machinesRes, queueRes, jobsRes] = await Promise.all([
    admin.from('machines')
      .select('*')
      .eq('is_retired', false)
      .order('created_at'),
    admin.from('machine_queue_items')
      .select('*, jobs(po_number, job_name, party, label_qty, urgent_priority)')
      .neq('status', 'done')
      .order('position'),
    // Only jobs whose job card is done are queueable. The !inner join is the
    // filter: a job with no 'Job Card Done' stamp has no matching row, so it
    // drops out of the list entirely rather than appearing and failing on add.
    // Prepress owns that stage — nothing reaches a press before they finish.
    admin.from('jobs')
      .select('id, po_number, job_name, party, label_qty, job_stage_timestamps!inner(stage)')
      .eq('is_closed', false)
      .not('status', 'in', '("Dispatched","PO Closed")')
      .eq('job_stage_timestamps.stage', 'Job Card Done')
      .order('created_at', { ascending: false }),
  ]);
  return {
    machines:       machinesRes.data ?? [],
    queue:          queueRes.data ?? [],
    available_jobs: jobsRes.data ?? [],
  };
}
