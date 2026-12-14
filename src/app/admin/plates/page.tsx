// src/app/admin/plates/page.tsx
// Plates — the printing plates mounted on press cylinders. Inside /admin, so
// it inherits the light theme and the layout's auth check.
//
// Readable by every department: anyone about to print needs to know whether a
// plate already exists and where it sits. Only Prepress and Admin can change
// the list — see canDeptManageDiesPlates.

import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { getUserPermissions, canDeptManageDiesPlates, canDeptManageJobSeparation, canDeptDelete } from '@/lib/constants/departments';
import PlatesManager from '@/components/admin/PlatesManager';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Plates',
  robots: { index: false, follow: false },
};

export default async function PlatesPage() {
  const supabase = await createServerSupabaseClient();
  const user = await getClaimsUser(supabase);
  const perms = await getUserPermissions(user);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[22px] leading-7 sm:text-[30px] sm:leading-9 font-semibold tracking-[-0.025em] text-brand-ink">Plates</h1>
        <p className="mt-1.5 hidden max-w-[72ch] text-sm text-brand-muted sm:block">
          Plate sets on the racks, with the cylinder they run on. Search here before making a new one.
        </p>
      </div>

      <PlatesManager canManage={canDeptManageDiesPlates(perms)} canDelete={canDeptDelete(perms, 'dies_plates')} canManageMaterials={canDeptManageJobSeparation(perms)} canDeleteMaterials={canDeptDelete(perms, 'job_separation')} />
    </div>
  );
}
