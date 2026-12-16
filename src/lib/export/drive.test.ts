import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DRIVE_FOLDER, isDriveConfigured, saveToDrive } from './drive';

const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN']) vi.stubEnv(k, 'x');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('makes the folder on the first run and uploads the file into it', async () => {
  fetchMock
    .mockResolvedValueOnce(json({ access_token: 't' }))
    .mockResolvedValueOnce(json({ files: [] }))
    .mockResolvedValueOnce(json({ id: 'new' }))
    .mockResolvedValueOnce(json({ id: 'f' }));
  await saveToDrive('a.xlsx', Buffer.from('hello'), TYPE);

  expect(JSON.parse(fetchMock.mock.calls[2][1].body).name).toBe(DRIVE_FOLDER);
  const form = fetchMock.mock.calls[3][1].body as FormData;
  expect(JSON.parse(await (form.get('metadata') as Blob).text())).toEqual({ name: 'a.xlsx', parents: ['new'], mimeType: TYPE });
  expect(await (form.get('file') as Blob).text()).toBe('hello');
  expect(fetchMock.mock.calls.every(([, init]) => init.cache === 'no-store')).toBe(true);
});

it('uses the folder that is already there', async () => {
  fetchMock
    .mockResolvedValueOnce(json({ access_token: 't' }))
    .mockResolvedValueOnce(json({ files: [{ id: 'old' }] }))
    .mockResolvedValueOnce(json({ id: 'f' }));
  await saveToDrive('a.xlsx', Buffer.from('x'), TYPE);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('fails with the reason Google gives', async () => {
  fetchMock.mockResolvedValueOnce(json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400));
  await expect(saveToDrive('a.xlsx', Buffer.from('x'), TYPE)).rejects.toThrow('Google sign-in: Token has been expired or revoked.');
});

it('skips only when nothing is set, and names what is missing', async () => {
  vi.stubEnv('GOOGLE_REFRESH_TOKEN', '');
  expect(isDriveConfigured()).toBe(true);
  await expect(saveToDrive('a.xlsx', Buffer.from('x'), TYPE)).rejects.toThrow('Not set: GOOGLE_REFRESH_TOKEN');
  vi.stubEnv('GOOGLE_CLIENT_ID', '');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
  expect(isDriveConfigured()).toBe(false);
});
