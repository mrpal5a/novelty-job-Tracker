// src/lib/constants/departments.test.ts
// Per-person exceptions (migration 121): department + allows − denies.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));

import { applyOverrides, canDeptDelete, canDeptManageStock, cleanOverrides, type DeptPermissions, type PermissionOverride } from './departments';
import { AREAS, FEATURES } from './features';
import { STAGES } from './stages';

const dept = (over: Partial<DeptPermissions> = {}): DeptPermissions => ({
  key: 'production', displayName: 'Production', clientFacingName: 'Production',
  isSuperAdmin: false, isReadOnly: false, allStages: false, printingMethodScope: null,
  features: ['stock_view', 'stock_edit'], stages: ['In Printing'], runStages: [], ...over,
});
const allow = (key: string, kind: PermissionOverride['kind'] = 'feature'): PermissionOverride => ({ kind, key, effect: 'allow' });
const deny  = (key: string, kind: PermissionOverride['kind'] = 'feature'): PermissionOverride => ({ kind, key, effect: 'deny' });

describe('applyOverrides', () => {
  it('no exceptions = exactly the department', () => {
    const d = dept();
    expect(applyOverrides(d, [])).toBe(d);
    expect(applyOverrides(null, [allow('stock_edit')])).toBeNull(); // no department, no access
  });

  it('adds allows and removes denies', () => {
    const p = applyOverrides(dept(), [allow('job_card_edit'), deny('stock_edit')])!;
    expect(p.features.sort()).toEqual(['job_card_edit', 'stock_view']);
    expect(canDeptManageStock(p)).toBe(false);
  });

  it('never changes the shared department object', () => {
    const d = dept();
    const before = JSON.stringify(d);
    applyOverrides(d, [allow('job_card_edit'), deny('stock_edit'), deny('In Printing', 'stage')]);
    expect(JSON.stringify(d)).toBe(before);
  });

  it('never narrows a super-admin department', () => {
    const d = dept({ isSuperAdmin: true });
    expect(applyOverrides(d, [deny('stock_edit')])).toBe(d);
  });

  it('an allow never lifts a read-only department, a deny still applies', () => {
    const p = applyOverrides(dept({ isReadOnly: true }), [allow('job_card_edit'), deny('stock_view')])!;
    expect(p.features).toEqual(['stock_edit']);
  });

  it('a stage deny on an all-stages department spells out every other stage', () => {
    const p = applyOverrides(dept({ allStages: true, stages: [] }), [deny('In Printing', 'stage')])!;
    expect(p.allStages).toBe(false);
    expect(p.stages).toEqual(STAGES.filter((s) => s !== 'In Printing'));
  });

  it('stage and run-stage exceptions stay in their own lists', () => {
    const p = applyOverrides(dept(), [allow('slitting', 'run_stage'), deny('In Printing', 'stage')])!;
    expect(p.runStages).toEqual(['slitting']);
    expect(p.stages).toEqual([]);
    expect(p.features.sort()).toEqual(['stock_edit', 'stock_view']);
  });
});

describe('cleanOverrides', () => {
  const open = { isReadOnly: false };

  it('keeps known permissions, one row per permission (the last one sent wins)', () => {
    expect(cleanOverrides([allow('job_card_edit'), deny('job_card_edit'), allow('In Printing', 'stage')], open))
      .toEqual({ rows: [deny('job_card_edit'), allow('In Printing', 'stage'), deny('job_card_delete')] });
  });

  it('refuses unknown keys, team_manage, bad effects and non-lists', () => {
    expect(cleanOverrides([allow('made_up')], open)).toHaveProperty('error');
    expect(cleanOverrides([allow('team_manage')], open)).toHaveProperty('error');
    expect(cleanOverrides([{ kind: 'feature', key: 'stock_edit', effect: 'maybe' }], open)).toHaveProperty('error');
    expect(cleanOverrides([allow('stock_edit', 'stage')], open)).toHaveProperty('error');
    expect(cleanOverrides('nope', open)).toHaveProperty('error');
  });

  it('refuses allows for a read-only department, takes denies', () => {
    expect(cleanOverrides([allow('stock_edit')], { isReadOnly: true })).toHaveProperty('error');
    expect(cleanOverrides([deny('stock_view')], { isReadOnly: true })).toEqual({ rows: [deny('stock_view'), deny('stock_edit'), deny('stock_delete')] });
  });

  it('a denied "see" denies its "manage" too, and a denied "manage" its "delete"', () => {
    expect(cleanOverrides([deny('dispatch_qty_view'), allow('dispatch_qty_edit')], open))
      .toEqual({ rows: [deny('dispatch_qty_view'), deny('dispatch_qty_edit')] });
    expect(cleanOverrides([deny('bom_rates_view')], open)).toEqual({ rows: [deny('bom_rates_view'), deny('bom_decide'), deny('bom_delete')] });
  });

  it('follows the chain all the way: no Register access takes view, manage and delete', () => {
    const r = cleanOverrides([deny('register_view')], open);
    expect(r).toEqual({ rows: [deny('register_view'), deny('register_manage'), deny('register_delete')] });
  });
});

describe('delete permissions (migration 122)', () => {
  const base = dept();
  const at = (features: string[]): DeptPermissions => ({ ...base, features });

  it('delete needs the edit permission too', () => {
    expect(canDeptDelete(at(['job_delete']), 'jobs')).toBe(false);
    expect(canDeptDelete(at(['job_delete', 'job_detail_edit']), 'jobs')).toBe(true);
    expect(canDeptDelete({ ...base, isSuperAdmin: true }, 'jobs')).toBe(true);
    expect(canDeptDelete(at(['job_delete', 'job_detail_edit']), 'no_such_area')).toBe(false);
  });

  it('every area names real feature keys', () => {
    const keys = new Set(FEATURES.map((f) => f.key));
    for (const a of AREAS) for (const k of [a.view, a.edit, a.del].filter(Boolean)) expect(keys.has(k!)).toBe(true);
  });

});
