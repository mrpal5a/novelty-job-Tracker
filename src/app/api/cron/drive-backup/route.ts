// src/app/api/cron/drive-backup/route.ts
// ============================================================
// GET /api/cron/drive-backup — 14:00 and 23:00 IST (vercel.json). Puts the same
// linked Excel file as Export to Excel in Google Drive, so the team has a
// recent copy when the app is down. If it fails, an email goes to
// BACKUP_ALERT_TO (else GMAIL_USER). Protected by CRON_SECRET in the middleware.
// ============================================================

import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { buildBackup, readBackup } from '@/lib/export/backupWorkbook';
import { isDriveConfigured, saveToDrive } from '@/lib/export/drive';
import { getBranding, slugify } from '@/lib/branding';
import { esc } from '@/lib/notifications/dispatchEmailTemplate';
import { isMailerConfigured, sendMail } from '@/lib/notifications/mailer';

export const runtime = 'nodejs';
// Without this, `next build` would run the job once on every deploy (see overdue-check).
export const dynamic = 'force-dynamic';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function GET() {
  // Two Vercel projects deploy this repo; only the live one has the Google values.
  if (!isDriveConfigured()) {
    console.log('[cron drive-backup] skipped: Google Drive is not set up here');
    return NextResponse.json({ skipped: true });
  }

  const now = new Date();
  // 2026-12-16-1400: two copies a day, told apart by the time
  const at = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  try {
    const branding = await getBranding();
    const { file, records } = buildBackup(await readBackup(createAdminClient()), branding.name, now);
    const name = `${slugify(branding.shortName)}-offline-${at}.xlsx`;
    await saveToDrive(name, file, XLSX);
    console.log(`[cron drive-backup] saved ${name} (${records} records, ${file.length} bytes)`);
    return NextResponse.json({ saved: name, records, bytes: file.length });
  } catch (e) {
    console.error('[cron drive-backup]', e);
    if (isMailerConfigured()) {
      await sendMail({
        to:      process.env.BACKUP_ALERT_TO || process.env.GMAIL_USER!,
        subject: `Drive backup failed ${at}`,
        html:    `<p>The latest Excel copy was not saved to Google Drive.</p><p>Reason: ${esc(e instanceof Error ? e.message : e)}</p>` +
                 '<p>Until it is fixed, take a copy by hand: account menu, Export to Excel.</p>',
      }).catch((err) => console.error('[cron drive-backup] warning email failed:', err));
    }
    return NextResponse.json({ error: 'Backup failed' }, { status: 500 });
  }
}
