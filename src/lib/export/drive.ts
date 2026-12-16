// src/lib/export/drive.ts
// Saves a file to the company's Google Drive, signed in as the account that
// owns the Drive (OAuth refresh token, scope drive.file: the app can only see
// files and folders it made itself). A service account won't do: it has no
// storage on a personal Drive. Plain fetch, no SDK.
//
// Nothing is ever overwritten or deleted: during an outage the team may be
// working in an earlier copy.

// Fixed, not the company name from settings: a changed name (or a failed
// settings read) would start a second folder.
export const DRIVE_FOLDER = 'Novelty Tracker offline backups';

const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const API = 'https://www.googleapis.com';
const KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'] as const;

/** False only when none of the three values is set; a half-done setup fails loudly in saveToDrive. */
export function isDriveConfigured(): boolean {
  return KEYS.some((k) => Boolean(process.env[k]));
}

async function call(what: string, url: string, init: RequestInit = {}) {
  // no-store: a cached "no such folder" would make a new folder every night
  const res = await fetch(url, { ...init, cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`${what}: ${body.error_description ?? body.error?.message ?? body.error ?? res.status}`);
  }
  return body;
}

/** Uploads the file into the backup folder, making the folder on the first run. */
export async function saveToDrive(name: string, file: Buffer, type: string): Promise<void> {
  const missing = KEYS.filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`Not set: ${missing.join(', ')}`);

  const { access_token } = await call('Google sign-in', 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id:     process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN!,
      grant_type:    'refresh_token',
    }),
  });
  const headers = { Authorization: `Bearer ${access_token}` };

  const q = encodeURIComponent(`name = '${DRIVE_FOLDER}' and mimeType = '${FOLDER_TYPE}' and trashed = false`);
  const found = await call('Drive folder', `${API}/drive/v3/files?q=${q}&orderBy=createdTime&fields=files(id)`, { headers });
  const folder = found.files?.[0] ?? await call('Drive folder', `${API}/drive/v3/files?fields=id`, {
    method:  'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ name: DRIVE_FOLDER, mimeType: FOLDER_TYPE }),
  });

  // Stays an Excel file: turned into a Google Sheet, its links between records may stop working.
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name, parents: [folder.id], mimeType: type })], { type: 'application/json' }));
  form.append('file', new Blob([new Uint8Array(file)], { type }));
  await call('Drive upload', `${API}/upload/drive/v3/files?uploadType=multipart&fields=id`, { method: 'POST', headers, body: form });
}
