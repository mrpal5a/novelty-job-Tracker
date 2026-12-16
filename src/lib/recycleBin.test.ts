import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { RECYCLE_TABLES, daysLeft, restoreRefusal } from './recycleBin';

describe('what is kept', () => {
  it('names every table the trigger watches, and no others', () => {
    const sql = readFileSync('supabase/migrations/124_recycle_bin.sql', 'utf8');
    const watched = Array.from(sql.matchAll(/^\s*\['([a-z_]+)',/gm), (m) => m[1]);
    expect(watched.length).toBeGreaterThan(0);
    expect(Object.keys(RECYCLE_TABLES).sort()).toEqual(watched.sort());
  });
});

describe('the 30 days', () => {
  const now = Date.parse('2026-12-31T10:00:00Z');
  it('counts down from 30 and ends on 1', () => {
    expect(daysLeft('2026-12-31T10:00:00Z', now)).toBe(30);
    expect(daysLeft('2026-12-30T09:00:00Z', now)).toBe(29);
    expect(daysLeft('2026-12-01T11:00:00Z', now)).toBe(1);
  });
});

describe('why a restore is refused', () => {
  it('says which number is taken', () => {
    expect(restoreRefusal({ code: '23505', details: 'Key (lower(serial_no))=(c88) already exists.' }, 'cylinders')?.error).toContain('"c88"');
  });
  it('never shows a row id', () => {
    expect(restoreRefusal({ code: '23505', details: 'Key (job_id)=(6f2f6cb0-0000-4000-8000-000000000000) already exists.' }, 'label_stock')?.error).not.toContain('6f2f6cb0');
  });
  it('says what to restore first', () => {
    expect(restoreRefusal({ code: 'RB002', details: 'jobs' }, 'machine_queue_items')?.error).toContain('Restore that job first');
  });
  it('leaves anything else to the general message', () => expect(restoreRefusal({ code: '42P01' }, 'dies')).toBeNull());
});
