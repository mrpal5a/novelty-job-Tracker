// src/app/admin/reports/page.tsx
// The order book from Job Separation, analysed every way the office asks:
// value, units, parties, products, order sizes, artwork, job cards. Admin
// only, the same gate as Settings; GET /api/reports enforces it again.

import { redirect } from 'next/navigation';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions } from '@/lib/constants/departments';
import ReportsView from '@/components/admin/ReportsView';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Reports',
  robots: { index: false, follow: false },
};

export default async function ReportsPage() {
  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  const perms = await getUserPermissions(user);
  if (!perms?.isSuperAdmin) redirect('/admin');

  return <ReportsView />;
}
