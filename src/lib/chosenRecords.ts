// src/lib/chosenRecords.ts
// ============================================================
// Which of the records matching an order line's PM code the line really uses,
// as ticked by Prepress (job_separations.chosen_records, migration 126). The
// Job Separation form and the job card narrow their options with the same
// functions, so they never disagree.
//
// A choice counts only while it is still among the options. When none of a
// kind is, every option is offered again: never an empty list, never a guess.
// ============================================================

import type { Die, FlatbedDie, Plate } from '@/lib/types';
import type { DieRef } from '@/lib/jobCard';
import { dieUpsFor, flatbedDiesFor } from '@/lib/plateDie';

export type ChosenRecords = {
  cylinders: number[];   // teeth
  plates: string[];      // ids
  dies: string[];        // ids, roto and flatbed
  shade_cards: string[]; // shadeKey
};

const KINDS = ['cylinders', 'plates', 'dies', 'shade_cards'] as const;
export type ChosenKind = (typeof KINDS)[number];
const MAX_PER_KIND = 50;

/** All four lists, whatever is stored. */
export const chosenOf = (c: Partial<ChosenRecords> | null | undefined): ChosenRecords =>
  ({ cylinders: [], plates: [], dies: [], shade_cards: [], ...c });

/** A shade card's number outlives its revisions; its row id doesn't. */
export const shadeKey = (c: { id: string; shade_card_number: string | null }) => c.shade_card_number?.trim() || c.id;

/** The chosen ones; all of them when none of the chosen is there. */
export function keepChosen<T, K>(options: T[], chosen: K[], key: (option: T) => K | null): T[] {
  const kept = options.filter((o) => { const k = key(o); return k !== null && chosen.includes(k); });
  return kept.length ? kept : options;
}

/** The plates on the chosen cylinders, then the chosen ones among them. */
export function chosenPlates(plates: Plate[], chosen: Partial<ChosenRecords> | null | undefined): Plate[] {
  const c = chosenOf(chosen);
  return keepChosen(keepChosen(plates, c.cylinders, (p) => p.cylinder), c.plates, (p) => p.id);
}

/** Every die these plates can run with, roto first, each once; and the ones
 *  already linked to a plate. A plate's link is one answer, not the only option. */
export function diesOfPlates(plates: Plate[], rotos: Die[], flatbeds: FlatbedDie[]): { options: DieRef[]; linked: string[] } {
  const linked = plates.map((p) => p.die_id ?? p.flatbed_die_id).filter((id): id is string => !!id);
  const isLinked = (d: { id: string }) => linked.includes(d.id);
  const sizes = plates.map((p) => [p.across_size ?? '', p.around_size ?? '', String(p.cylinder ?? ''), p.material] as const);
  const unique = <T extends { id: string }>(list: T[]) => Array.from(new Map(list.map((d) => [d.id, d])).values());
  const roto = unique([...rotos.filter(isLinked), ...sizes.flatMap(([a, b, cyl, material]) => dieUpsFor(rotos, a, b, cyl, material).dies)]);
  const flat = unique([...flatbeds.filter(isLinked), ...sizes.flatMap(([a, b]) => flatbedDiesFor(flatbeds, a, b))]);
  return {
    options: [
      ...roto.map((die): DieRef => ({ type: 'ROTO', id: die.id, die })),
      ...flat.map((die): DieRef => ({ type: 'FLATBED', id: die.id, die })),
    ],
    linked,
  };
}

const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const VALID: Record<ChosenKind, (v: unknown) => boolean> = {
  cylinders:   (v) => typeof v === 'number' && v > 0 && v < 10_000,
  plates:      (v) => typeof v === 'string' && UUID.test(v),
  dies:        (v) => typeof v === 'string' && UUID.test(v),
  shade_cards: (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 100,
};

/** Request body value → the column: each once, null when nothing is chosen. */
export function chosenFrom(raw: unknown): { value: ChosenRecords | null } | { error: string } {
  if (raw === null || raw === undefined) return { value: null };
  const error = 'The chosen plates, dies or shade cards are not valid';
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error };
  const out = chosenOf(null);
  for (const kind of KINDS) {
    const list = (raw as Record<string, unknown>)[kind] ?? [];
    if (!Array.isArray(list) || list.length > MAX_PER_KIND || !list.every(VALID[kind])) return { error };
    Object.assign(out, { [kind]: Array.from(new Set(list)) });
  }
  return { value: KINDS.some((k) => out[k].length) ? out : null };
}

/** For the Activity Log: "1 plate, 2 dies". Ids mean nothing to a person. */
export function chosenSummary(value: unknown): string {
  const c = chosenOf(value as Partial<ChosenRecords> | null);
  const one = { cylinders: 'cylinder', plates: 'plate', dies: 'die', shade_cards: 'shade card' };
  return KINDS.filter((k) => c[k].length)
    .map((k) => `${c[k].length} ${one[k]}${c[k].length === 1 ? '' : 's'}`).join(', ') || 'blank';
}
