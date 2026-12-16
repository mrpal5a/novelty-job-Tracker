import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildBackup, TABLES, type BackupData } from './backupWorkbook';
import { colName, excelDate, excelTimestamp } from './xlsx';

const uuid = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
const at = '2026-11-02T20:00:00Z';   // 01:30 on the 3rd in IST

function data(): BackupData {
  const empty = Object.fromEntries(Object.keys(TABLES).map((k) => [k, []])) as unknown as BackupData;
  const line = (n: number, over: object) => ({
    id: uuid(n), sr_no: `NOV26-${n}`, party: 'ACME', po_no: `PO${n}`, po_date: '2026-11-02', pm_code: null, material_name: 'LABEL',
    quantity: 1000, unit: '1', rate: 0.5, order_value: 500, cancelled_at: null, linked_job_id: null, created_at: at, ...over,
  });
  return {
    ...empty,
    lines: [line(1, { pm_code: '0012', material_name: 'A & B <1">\u0001' }), line(2, { pm_code: 'N/A' }), line(3, { pm_code: '12' })] as any,
    plates: [
      { id: uuid(10), party: 'ACME', pm_code: '0012', die_id: uuid(20), colors: ['CYAN', null, 'RED'], created_at: at },
      { id: uuid(11), party: 'ACME', pm_code: '0012', flatbed_die_id: uuid(21), created_at: at },
      { id: uuid(12), party: 'ACME', pm_code: 'N/A', created_at: at },
    ] as any,
    dies: [{ id: uuid(20), job_name: 'D', status: 'IN USE', created_at: at }] as any,
    flatbedDies: [{ id: uuid(21), serial_no: 1, created_at: at }] as any,
    dispatch: [
      { id: uuid(30), po_number: 'po1', pm_code: '0012', party: 'ACME', qty: 300, confirmed_at: at, created_at: at },
      { id: uuid(31), po_number: 'PO1', pm_code: '0012', party: 'ACME', qty: 50, confirmed_at: at, removed_at: at, created_at: at },
      { id: uuid(32), po_number: 'PO1', pm_code: '0012', party: 'ACME', qty: 70, created_at: at },
    ] as any,
  };
}

/** Reads the file back: sheet name → its XML. */
function open(file: Buffer): Record<string, string> {
  const parts: Record<string, string> = {};
  for (let i = 0; file.readUInt32LE(i) === 0x04034b50;) {
    const size = file.readUInt32LE(i + 18), name = file.readUInt16LE(i + 26), start = i + 30 + name;
    parts[file.toString('utf8', i + 30, start)] = inflateRawSync(file.subarray(start, start + size)).toString('utf8');
    i = start + size;
  }
  const names = Array.from(parts['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)).map((m) => m[1]);
  return Object.fromEntries(names.map((n, i) => [n, parts[`xl/worksheets/sheet${i + 1}.xml`]]));
}

/** The worked-out value stored under `header` on the row holding `key` in column B. */
function shown(xml: string, key: string, header: string): string | undefined {
  const cells = Array.from(xml.matchAll(/<c r="([A-Z]+)(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)).map(([, col, row, body = '']) =>
    ({ col, row, value: body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? body.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1] ?? '' }));
  const col = cells.find((c) => c.row === '3' && c.value === header)?.col;
  const row = cells.find((c) => c.col === 'B' && c.value === key)?.row;
  if (!col || !row) throw new Error(`No ${header} / ${key}`);
  return cells.find((c) => c.col === col && c.row === row)?.value;
}

describe('the offline workbook', () => {
  const sheets = open(buildBackup(data(), 'Test & Co', new Date(at)).file);
  const sep = sheets['Job Separation'], plates = sheets.Plates;

  it('links a record to the ones it belongs with', () => {
    expect(shown(sep, 'NOV26-1', 'Plates')).toBe('2 found →');
    expect(shown(plates, 'PL-0000000A', 'Die')).toBe('Open →');   // roto die
    expect(shown(plates, 'PL-0000000B', 'Die')).toBe('Open →');   // flatbed die
    expect(shown(plates, 'PL-0000000B', 'Die Ref')).toBe('FD-00000015');
  });

  it('joins nothing on "no code", and keeps 0012 apart from 12', () => {
    expect(shown(sep, 'NOV26-2', 'Plates')).toBe('');
    expect(shown(sep, 'NOV26-3', 'Plates')).toBe('–');
  });

  it('counts only confirmed dispatches that were not removed', () => {
    expect(shown(sep, 'NOV26-1', 'Dispatched')).toBe('300');
    expect(shown(sep, 'NOV26-1', 'Balance')).toBe('700');
    expect(shown(sep, 'NOV26-2', 'Balance')).toBe('1000');
  });

  it('keeps the file readable whatever was typed', () => {
    expect(shown(sep, 'NOV26-1', 'Material Name')).toBe('A &amp; B &lt;1&quot;&gt;');
    expect(shown(sep, 'NOV26-1', 'PM Code')).toBe('0012');
    // eslint-disable-next-line no-control-regex
    for (const xml of Object.values(sheets)) expect(xml).not.toMatch(/[\u0000-\u0008]|undefined|NaN/);
  });

  it('works with nothing in the database', () => {
    const none = Object.fromEntries(Object.keys(TABLES).map((k) => [k, []])) as unknown as BackupData;
    expect(buildBackup(none, 'Test').records).toBe(0);
  });
});

it('writes dates Excel understands, on the plant clock', () => {
  expect(excelDate('2026-01-31')).toBe(46053);
  expect(excelDate(null)).toBeNull();
  expect(excelTimestamp(at)).toBeCloseTo(excelDate('2026-11-03')! + 1.5 / 24, 6);
  expect([1, 26, 27, 52, 703].map(colName)).toEqual(['A', 'Z', 'AA', 'AZ', 'AAA']);
});
