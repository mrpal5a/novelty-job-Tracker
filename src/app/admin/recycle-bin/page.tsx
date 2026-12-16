// src/app/admin/recycle-bin/page.tsx
// Recycle Bin — what was deleted in the last 30 days, with a Restore button.
// Admin only, the same gate as the Activity Log; the API enforces it again.

import { redirect } from 'next/navigation';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions } from '@/lib/constants/departments';
import AdminSectionNav from '@/components/admin/AdminSectionNav';
import RecycleBinView from '@/components/admin/RecycleBinView';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Recycle Bin',
  robots: { index: false, follow: false },
};

export default async function RecycleBinPage() {
  const supabase = await createServerSupabaseClient();
  const perms = await getUserPermissions(await getClaimsUser(supabase));
  if (!perms?.isSuperAdmin) redirect('/admin');

  return (
    <div className="flex flex-col gap-6">
      <AdminSectionNav />
      <div>
        <h1 className="text-[22px] leading-7 sm:text-[30px] sm:leading-9 font-semibold tracking-[-0.025em] text-brand-ink">Recycle Bin</h1>
        <p className="mt-1.5 max-w-[72ch] text-sm text-brand-muted">
          Deleted records stay here for 30 days, then they are removed for good. Restoring puts a record back as it was, with everything that was deleted along with it. Team logins and artwork pictures are not kept here.
        </p>
      </div>
      <RecycleBinView />
    </div>
  );
}
