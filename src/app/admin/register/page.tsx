// src/app/admin/register/page.tsx
// Server component — Admin-only gate for Follow-ups (the customer CRM,
// internally "Register"). Mirrors /admin/team's pattern (the only other
// Admin-only page): non-Admin departments are bounced straight back to
// the dashboard, not shown an access-denied page, since there's no reason
// to advertise a section they'll never be able to open.

import { redirect } from 'next/navigation';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions, canDeptManageRegister, canDeptViewRegister, canDeptDelete } from '@/lib/constants/departments';
import RegisterManager from '@/components/admin/RegisterManager';

export default async function RegisterPage() {
  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  if (!user) redirect('/login');

  const perms = await getUserPermissions(user);
  if (!canDeptViewRegister(perms)) redirect('/admin');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[22px] leading-7 sm:text-[30px] sm:leading-9 font-semibold tracking-[-0.025em] text-brand-ink">Follow-ups</h1>
        <p className="mt-1 hidden text-sm text-[var(--glass-muted)] sm:block">
          Customer accounts, enquiries, and follow-up history — Admin only.
        </p>
      </div>
      <RegisterManager canEdit={canDeptManageRegister(perms)} canDelete={canDeptDelete(perms, 'register')} />
    </div>
  );
}
