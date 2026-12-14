// /api/team/[id]/permissions — per-person exceptions (migration 121) —
// and one real route honouring them.

import { describe, it, expect } from 'vitest';
import { signIn, json, params, writes, setOverrides } from '@/test/api';
import { GET, PUT } from './route';
import { POST as ADD_LINE } from '../../../job-separations/route';

const TABLE = 'user_permission_overrides';
const put = (id: string, overrides: unknown) => PUT(json(`/api/team/${id}/permissions`, 'PUT', { overrides }), params({ id }));
const get = (id: string) => GET(json(`/api/team/${id}/permissions`, 'GET'), params({ id }));

describe('who may set a person\'s exceptions', () => {
  it('only a super-admin department, never on yourself or another admin', async () => {
    expect((await get('user-Dispatch')).status).toBe(401);
    signIn('Prepress');
    expect((await put('user-Dispatch', [])).status).toBe(403);
    signIn('Admin');
    expect((await put('user-Admin', [])).status).toBe(400);     // own login
    expect((await put('user-Admin-2', [])).status).toBe(400);   // admins can't be narrowed
    expect(writes(TABLE)).toHaveLength(0);
  });

  it('GET shows the department and the exceptions', async () => {
    signIn('Admin');
    setOverrides([{ id: 'o1', kind: 'feature', key: 'stock_edit', effect: 'allow' }]);
    const body = await (await get('user-Dispatch')).json();
    expect(body.department.key).toBe('Dispatch');
    expect(body.overrides).toEqual([{ kind: 'feature', key: 'stock_edit', effect: 'allow' }]);
  });
});

describe('PUT saves the new set, then removes what was dropped', () => {
  it('upserts the rows with the person\'s name, deletes stale ones', async () => {
    signIn('Admin');
    setOverrides([{ id: 'old-1', kind: 'feature', key: 'job_card_edit', effect: 'allow' }]);
    const res = await put('user-Dispatch', [
      { kind: 'feature', key: 'dispatch_notifications', effect: 'deny' },
      { kind: 'feature', key: 'stock_view', effect: 'deny' },
    ]);
    expect(res.status).toBe(200);
    const [upsert, del] = writes(TABLE);
    expect(upsert.payload).toHaveLength(5);
    expect(upsert.payload).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: 'user-Dispatch', kind: 'feature', key: 'dispatch_notifications', effect: 'deny' }),
      expect.objectContaining({ key: 'dispatch_notifications_delete', effect: 'deny' }), // no manage, no delete
      expect.objectContaining({ key: 'stock_view', effect: 'deny' }),
      expect.objectContaining({ key: 'stock_edit', effect: 'deny' }),   // denying "see" denies "manage"
      expect.objectContaining({ key: 'stock_delete', effect: 'deny' }),
    ]));
    expect((upsert.payload as { username: string }[]).every((r) => r.username)).toBe(true);
    expect(del.op).toBe('delete');
    expect(JSON.stringify(del.filters)).toContain('old-1');
  });

  it('refuses unknown permissions and allows for a read-only department', async () => {
    signIn('Admin');
    expect((await put('user-Dispatch', [{ kind: 'feature', key: 'team_manage', effect: 'allow' }])).status).toBe(400);
    expect((await put('user-Viewer', [{ kind: 'feature', key: 'stock_edit', effect: 'allow' }])).status).toBe(400);
    expect(writes(TABLE)).toHaveLength(0);
  });
});

describe('routes honour a person\'s exceptions', () => {
  const ROW = { party: 'Acme', po_date: '2026-11-13', po_no: 'PO-1', quantity: 5000, rate: 1.25 };
  const add = () => ADD_LINE(json('/api/job-separations', 'POST', ROW));

  it('a deny takes a department permission away from one person', async () => {
    signIn('Prepress');
    setOverrides([{ kind: 'feature', key: 'job_separation_edit', effect: 'deny' }]);
    expect((await add()).status).toBe(403);
  });

  it('an allow gives one person a permission their department lacks', async () => {
    signIn('Dispatch');
    setOverrides([{ kind: 'feature', key: 'job_separation_edit', effect: 'allow' }]);
    expect((await add()).status).not.toBe(403);
  });
});

describe('reading exceptions fails safe', () => {
  const add = () => ADD_LINE(json('/api/job-separations', 'POST', { party: 'Acme', po_date: '2026-11-13', po_no: 'PO-1', quantity: 5000, rate: 1.25 }));

  it('no table yet (code shipped before migration 121) = department permissions alone', async () => {
    signIn('Prepress');
    setOverrides({ code: 'PGRST205', message: "Could not find the table 'public.user_permission_overrides' in the schema cache" });
    expect((await add()).status).not.toBe(403);
  });

  it('any other read failure = no permissions, never the department with a deny dropped', async () => {
    signIn('Prepress');
    setOverrides({ code: '08006', message: 'connection failure' });
    expect((await add()).status).toBe(403);
  });
});
