// src/lib/api/dispatchedPerLine.ts
import { createAdminClient } from '@/lib/supabase/admin';
import { allPages, chunks } from '@/lib/api/allPages';
import { dispatchedByLine } from '@/lib/dispatchLedger';
import { orEqualsAny } from '@/lib/search';

type Line = { id: string; po_no: string | null; pm_code: string | null };
type Entry = { po_number: string; pm_code: string | null; qty: number | null; line_id: string | null };
const ENTRY_COLUMNS = 'po_number, pm_code, qty, line_id';

// Dispatched labels per line: the counted dispatch entries (confirmed, not
// removed) matched by their link or PO + PM code, the same way Reports matches
// them (lib/dispatchLedger.ts). Matched against every live line on the same
// PO, so a PO + PM code shared by two lines stays unmatched instead of guessed.
//
// With `shown` (the lines on screen) only their POs are read: the live lines
// on those POs and the entries naming them or linked to them — the same work
// at 2k or 50k lines. Without it, every line and entry (the artwork cleanup).
export async function dispatchedPerLine(shown?: (Line & { cancelled_at?: string | null })[]): Promise<Map<string, number>> {
  const admin = createAdminClient();
  const counted = <Q extends { not: (c: string, o: string, v: null) => Q; is: (c: string, v: null) => Q }>(q: Q) =>
    q.not('confirmed_at', 'is', null).is('removed_at', null);

  if (!shown) {
    const [lines, entries] = await Promise.all([
      allPages<Line>((from, to) => admin.from('job_separations')
        .select('id, po_no, pm_code').is('cancelled_at', null).order('id').range(from, to)),
      allPages<Entry>((from, to) => counted(admin.from('pending_dispatch_notifications')
        .select(ENTRY_COLUMNS)).order('id').range(from, to)),
    ]);
    return dispatchedByLine(lines, entries);
  }

  // POs are stored trimmed (both write paths trim), so whole-value, any-case
  // matching reads exactly the rows poKey would pair; dispatchedByLine then
  // does the real matching on what came back.
  const pos = Array.from(new Set(shown.map((l) => l.po_no?.trim()).filter((p): p is string => Boolean(p))));
  const ids = shown.filter((l) => !l.cancelled_at).map((l) => l.id);
  const [poLines, poEntries, linkedEntries] = await Promise.all([
    Promise.all(chunks(pos).map((part) => allPages<Line>((from, to) => admin.from('job_separations')
      .select('id, po_no, pm_code').is('cancelled_at', null).or(orEqualsAny('po_no', part)).order('id').range(from, to)))),
    Promise.all(chunks(pos).map((part) => allPages<Entry & { id: string }>((from, to) => counted(admin.from('pending_dispatch_notifications')
      .select(`id, ${ENTRY_COLUMNS}`)).or(orEqualsAny('po_number', part)).order('id').range(from, to)))),
    Promise.all(chunks(ids).map((part) => allPages<Entry & { id: string }>((from, to) => counted(admin.from('pending_dispatch_notifications')
      .select(`id, ${ENTRY_COLUMNS}`)).in('line_id', part).order('id').range(from, to)))),
  ]);

  // A shown line with no PO is only reachable through a link; it still has to
  // be in the list for that link to land.
  const lines = new Map<string, Line>(poLines.flat().map((l) => [l.id, l]));
  for (const l of shown) if (!l.cancelled_at && !lines.has(l.id)) lines.set(l.id, l);
  // An entry can come back twice (its PO and its link both name the page).
  const entries = new Map([...poEntries.flat(), ...linkedEntries.flat()].map((e) => [e.id, e]));
  return dispatchedByLine(Array.from(lines.values()), Array.from(entries.values()));
}
