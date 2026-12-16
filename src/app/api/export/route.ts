// src/app/api/export/route.ts
// ============================================================
// GET /api/export — one-click "download everything" for the admin panel.
// ?format=xlsx: one linked Excel file the team can work from while the app
// is down (lib/export/backupWorkbook.ts). Otherwise a ZIP of CSVs, one per
// dataset (buildExportFiles in lib/export/adminExport.ts).
// ============================================================

import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getClaimsUser } from '@/lib/supabase/claims';
import { createAdminClient } from '@/lib/supabase/admin';
import { getUserPermissions, canDeptExportData } from '@/lib/constants/departments';
import { buildExportFiles } from '@/lib/export/adminExport';
import { buildBackup, readBackup } from '@/lib/export/backupWorkbook';
import { createZip } from '@/lib/export/zip';
import { getBranding, slugify } from '@/lib/branding';

// zlib and Buffer — this cannot run on the edge runtime.
export const runtime = 'nodejs';
// Always a fresh dump; never serve a cached archive.
export const dynamic = 'force-dynamic';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function download(file: Buffer, filename: string, type: string) {
  return new NextResponse(new Uint8Array(file), {
    status: 200,
    headers: {
      'Content-Type':        type,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length':      String(file.length),
      'Cache-Control':       'no-store',
      // Lets the browser read the filename off the response when the
      // download is triggered from fetch() rather than a plain link.
      'X-Export-Filename':   filename,
      'Access-Control-Expose-Headers': 'X-Export-Filename',
    },
  });
}

export async function GET(request: Request) {
  const supabase = await createServerSupabaseClient();

  const user = await getClaimsUser(supabase);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const perms = await getUserPermissions(user);
  if (!perms) {
    return NextResponse.json({ error: 'Invalid department in token' }, { status: 403 });
  }

  // Admin only. This is a full dump of every job, party and remark — the
  // floor departments see their own pipeline, not the whole book of work.
  // Enforced here, not just by hiding the button: the route is reachable
  // directly by anyone with a session cookie.
  if (!canDeptExportData(perms)) {
    return NextResponse.json(
      { error: 'Only Admin can export data' },
      { status: 403 }
    );
  }

  try {
    // Service-role read: the export is a deliberate full dump, so it must
    // not be narrowed by the caller's row-level visibility.
    const client   = createAdminClient();
    const branding = await getBranding();
    const now      = new Date();
    const istDay   = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const name     = slugify(branding.shortName);

    if (new URL(request.url).searchParams.get('format') === 'xlsx') {
      const { file, records } = buildBackup(await readBackup(client), branding.name, now);
      console.log(`[GET /api/export] ${perms.key} exported the Excel file (${records} records, ${file.length} bytes)`);
      return download(file, `${name}-offline-${istDay}.xlsx`, XLSX);
    }

    const { files, counts } = await buildExportFiles(client);
    const zip = createZip(files, now);

    console.log(
      `[GET /api/export] ${perms.key} exported ${files.length} files ` +
      `(${JSON.stringify(counts)}, ${zip.length} bytes)`
    );

    return download(zip, `${name}-export-${istDay}.zip`, 'application/zip');
  } catch (err) {
    console.error('[GET /api/export]', err);
    return NextResponse.json({ error: 'Export failed' }, { status: 500 });
  }
}
