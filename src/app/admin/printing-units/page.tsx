// src/app/admin/printing-units/page.tsx
// Admin-only management of printing units. Inside /admin, so it inherits
// the light theme and the layout's auth check.

import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions, canDeptEditPrintingUnits, canDeptDelete } from '@/lib/constants/departments';
import PrintingUnitsManager from '@/components/admin/PrintingUnitsManager';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Printing Units',
  robots: { index: false, follow: false },
};

export default async function PrintingUnitsPage() {
  // The write endpoints already reject non-Admins, but gating here too
  // means non-Admins never see a screen whose every control 403s.
  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  const perms = await getUserPermissions(user);
  // printing_units_edit / printing_units_delete (migration 122; Admin only before).
  const isAdmin = canDeptEditPrintingUnits(perms);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[22px] leading-7 sm:text-[30px] sm:leading-9 font-semibold tracking-[-0.025em] text-brand-ink">Printing Units</h1>
        <p className="mt-1.5 hidden max-w-[72ch] text-sm text-brand-muted sm:block">
          Each unit runs one printing method. New jobs start on Flexo and are
          assigned that method&apos;s default unit automatically.
        </p>
      </div>

      {isAdmin ? (
        <PrintingUnitsManager canDelete={canDeptDelete(perms, 'printing_units')} />
      ) : (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
          <p className="text-sm font-medium text-amber-900">No access to printing units</p>
          <p className="text-sm text-amber-800 mt-1">
            You don’t have permission to manage printing units. Your department is{' '}
            {perms?.displayName ?? 'not recognised'}.
          </p>
        </div>
      )}
    </div>
  );
}
