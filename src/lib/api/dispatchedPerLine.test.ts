// Reading only the shown lines' POs must give each shown line exactly the
// figure the full read gives it — including the cases matching is careful
// about: a PO + PM code shared by two lines, a hand-made link, a line with
// no PO, cancelled lines, and POs typed in another case.

import { describe, it, expect } from 'vitest';
import { respond, type Call } from '@/test/api';
import { dispatchedPerLine } from './dispatchedPerLine';

type Row = Record<string, unknown>;
const line = (id: string, po_no: string | null, pm_code: string | null, cancelled_at: string | null = null) =>
  ({ id, po_no, pm_code, cancelled_at });
const entry = (id: string, po_number: string, pm_code: string | null, qty: number, line_id: string | null = null, removed_at: string | null = null) =>
  ({ id, po_number, pm_code, qty, line_id, confirmed_at: '2026-11-01', removed_at });

const LINES = [
  line('a', 'PO-1', 'PM1'),
  line('b', 'PO-1', 'PM2'),
  line('c', 'PO-2', 'PM1'), line('d', 'PO-2', 'PM1'),       // same PO + PM code: neither gets it
  line('e', 'PO-3', 'PM9'), line('f', 'PO-3', 'PM9', 'x'),   // f cancelled: e is the only live one
  line('g', null, null),                                     // no PO: only a link reaches it
  line('h', 'po-4', 'PM5'),                                  // stored lower case
  line('i', 'PO-5', 'PM1'),
];
const ENTRIES = [
  entry('1', 'PO-1', 'PM1', 100), entry('2', 'PO-1', 'PM2', 50), entry('3', 'PO-1', 'PM1', 25),
  entry('4', 'PO-2', 'PM1', 70),
  entry('5', 'PO-2', 'PM1', 30, 'd'),                        // settled by hand: d
  entry('6', 'PO-3', 'PM9', 40),
  entry('7', 'ANY', null, 60, 'g'),
  entry('8', 'PO-4', 'PM5', 15),
  entry('9', 'PO-5', 'PM1', 999, null, 'removed'),           // removed: never counts
  entry('10', 'PO-1', 'PM1', 5, 'i'),                        // linked to a line on another PO
];

const unLike = (p: string) => p.replace(/\\(.)/g, '$1');
// The filters these reads send, applied the way PostgREST would.
function apply(c: Call): Row[] {
  let rows: Row[] = c.table === 'job_separations' ? LINES : ENTRIES;
  for (const [f, ...a] of c.filters) {
    if (f === 'is') rows = rows.filter((r) => r[a[0]] == null);
    else if (f === 'not') rows = rows.filter((r) => r[a[0]] != null);
    else if (f === 'in') rows = rows.filter((r) => (a[1] as unknown[]).includes(r[a[0]]));
    else if (f === 'or') {
      const tests = (a[0] as string).match(/(\w+)\.ilike\."((?:[^"\\]|\\.)*)"/g)!.map((t) => {
        const [, col, v] = t.match(/^(\w+)\.ilike\."(.*)"$/)!;
        const want = unLike(v.replace(/\\(["\\])/g, '$1')).toLowerCase();
        return (r: Row) => String(r[col] ?? '').toLowerCase() === want;
      });
      rows = rows.filter((r) => tests.some((t) => t(r)));
    } else if (f === 'range') rows = rows.slice(a[0] as number, (a[1] as number) + 1);
  }
  return rows;
}

describe('dispatchedPerLine', () => {
  it('the shown lines get exactly what the full read gives them', async () => {
    respond((c) => ({ data: apply(c) }));
    const full = await dispatchedPerLine();
    expect(Object.fromEntries(full)).toEqual({ a: 125, b: 50, d: 30, e: 40, g: 60, h: 15, i: 5 });
    // Any page of lines, as the Job Separation list would load them.
    for (const page of [LINES, LINES.slice(0, 3), LINES.slice(3), [LINES[6]], [LINES[2], LINES[8]]]) {
      const narrow = await dispatchedPerLine(page);
      for (const l of page) expect([l.id, narrow.get(l.id) ?? null]).toEqual([l.id, full.get(l.id) ?? null]);
    }
  });
});
