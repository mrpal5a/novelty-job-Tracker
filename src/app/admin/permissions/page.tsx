// src/app/admin/permissions/page.tsx
// One person's permissions, set like a department's: people on the left,
// the chosen person's stages and features on the right. What differs from
// their department is saved as their own exceptions (migrations 121, 122).
// Super-admin only, like the Departments page and /api/team/[id]/permissions.

import { redirect } from 'next/navigation';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions } from '@/lib/constants/departments';
import PeoplePermissionsManager from '@/components/admin/PeoplePermissionsManager';
import AdminSectionNav from '@/components/admin/AdminSectionNav';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Person permissions',
  robots: { index: false, follow: false },
};

export default async function PermissionsPage({ searchParams }: { searchParams: Promise<{ person?: string }> }) {
  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  const perms = await getUserPermissions(user);

  if (!perms?.isSuperAdmin) {
    redirect('/admin');
  }
  const { person } = await searchParams;

  return (
    <div className="flex flex-col gap-6">
      <AdminSectionNav />
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[22px] leading-7 sm:text-[30px] sm:leading-9 font-semibold tracking-[-0.025em] text-brand-ink">Person permissions</h1>
        <p className="hidden max-w-[72ch] text-sm text-brand-muted sm:block">
          Each person starts with their department’s permissions. Give or take away anything here for just that person.
          Changes apply within a minute.
        </p>
      </div>

      <PeoplePermissionsManager currentUserId={user!.id} initialId={person ?? null} />
    </div>
  );
}
