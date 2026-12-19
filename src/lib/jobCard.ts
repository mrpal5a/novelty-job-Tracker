// src/lib/jobCard.ts
// ============================================================
// Fills a job card from records already saved: the Job Separation line, its
// plate, die and shade card, and the BOM. Every value says where it came
// from, and nothing is guessed — when more than one answer fits, the options
// are handed back to be picked. Pure, so the form can re-run it on each pick.
//
// PM code joins the line to plates and shade cards. Party never does: each
// table spells it differently ("UPL 03" / "UPL Ltd. A/c [Unit - 3]" / "UPL").
// ============================================================

import type { Die, FlatbedDie, JobSeparation, Plate, ShadeCard } from '@/lib/types';
import type { ArtworkRow } from '@/lib/artwork';
import { repeatLengthMm } from '@/lib/cylinders';
import { isIsoDate } from '@/lib/jobViews';
import { round2 } from '@/lib/meterCalculator';
import { chosenOf, chosenPlates, diesOfPlates, keepChosen, shadeKey } from '@/lib/chosenRecords';
import { DIRECTIONS, LAYOUT_KEYS, colorsFrom, commonValues, dieUpsFor, flatbedDiesFor, isPlaceholderPm, materialKey, metresFromPlates, sameMaterial } from '@/lib/plateDie';

export type Source =
  | 'auto'      // saved on a linked record
  | 'calc'      // worked out from saved values
  | 'picked'    // chosen or typed on the card
  | 'chosen'    // the one Prepress chose for this line in Job Separation
  | 'last_card' // copied from the last issued card of this plate
  | 'suggested' // a hint to confirm, never final on its own
  | 'choose'    // several fit: see options
  | 'missing';  // nothing found: type it

export type Field<T> = { value: T | null; source: Source; note?: string };
export type Choice<T> = Field<T> & { options: T[] };

/** Which way the labels sit on the cylinder. Sizes and gap in mm. */
export type Layout = { across: number; around: number; acrossUps: number; aroundUps: number; aroundGap: number };

export type DieRef =
  | { type: 'ROTO';    id: string; die: Die }
  | { type: 'FLATBED'; id: string; die: FlatbedDie };

export type BomHint = { material_id: string; material_name: string; width_mm: number | null; same_line: boolean };

export type CardLine = Pick<JobSeparation, 'sr_no' | 'party' | 'po_no' | 'po_date' | 'pm_code' | 'material_name' | 'quantity' | 'cancelled_at' | 'chosen_records'> & { id: string | null };

/** What a line would have given a card made by hand, typed (migration 111).
 *  `colors` only until a plate has them. */
export type ManualOrder = {
  number: string | null; party: string | null; pm_code: string | null; job_name: string | null;
  po_no: string | null; po_date: string | null; quantity: number | null; colors: (string | null)[] | null;
};

/** A typed order, where a line is expected. Its id is null: there is none yet. */
export function lineOfManual(m: ManualOrder | null | undefined): CardLine {
  return {
    id: null, sr_no: null, party: m?.party ?? '', po_no: m?.po_no ?? null, po_date: m?.po_date ?? null,
    pm_code: m?.pm_code ?? null, material_name: m?.job_name ?? null, quantity: m?.quantity ?? null, cancelled_at: null,
  };
}

export type JobCardSources = {
  line: CardLine;                // id null: a manual card not linked to a line
  linkable: (Pick<JobSeparation, 'id' | 'sr_no' | 'party' | 'po_no' | 'material_name' | 'quantity'> & { cards: number })[]; // lines it may be linked to
  plates:      Plate[];          // same PM code
  dies:        Die[];            // on those plates' cylinders, plus linked ones
  flatbedDies: FlatbedDie[];
  shadeCards:  Pick<ShadeCard, 'id' | 'product_name' | 'shade_card_number' | 'status' | 'making_status'>[]; // current, same PM code
  bom:         BomHint[];        // this line's costing first, then same PM code
  cards:       JobCardRow[];     // this line's cards, by part
  lastCards:   JobCardRow[];     // issued cards of these plates, newest first
  artworks:    ArtworkRow[];     // of these plates, newest first; a removed one has no file
};

/** What a card keeps of its own: its links, and what no other record holds. */
export type JobCardInput = {
  part_name: string | null;
  plate_id: string | null; die_id: string | null; flatbed_die_id: string | null;
  shade_card_id: string | null; material_id: string | null;
  layout: Layout | null;
  roll_sheet: 'ROLL' | 'SHEET' | null; direction: string | null;
  material: string | null; material_width_mm: number | null;
  labels_per_roll: number | null; delivery_date: string | null;
  manual: ManualOrder | null;    // NULL on a card made from a line
  // Boxes typed over, plus `note`: the creator's note to everyone, printed beside the plate ID.
  overrides: Partial<Record<OverrideKey | 'note', string>>;
};

/** Longest note a card prints. */
export const CARD_NOTE_MAX = 500;

/** One row of job_cards (migration 107). */
/** Production sent the card back: what to change, who asked, when. */
export type EditRequest = { note: string; by: string; at: string };
export const EDIT_NOTE_MAX = 1000;

export type JobCardRow = JobCardInput & {
  id: string; job_separation_id: string | null; part: number; card_number: string | null;
  details: PrintedCard | null; issued_at: string | null; issued_by: string | null;
  accepted_at: string | null; accepted_by: string | null; // Production's: locked (migration 113)
  edit_request: EditRequest | null; // Production's note, until issued again or accepted (116)
  created_by: string | null; created_at: string; updated_at: string;
};

/** Boxes that can be typed over. The order's own (PO, party, qty…) are
 *  corrected on the line, and colours on the plate, so the next card has them. */
export const OVERRIDE_KEYS = ['plateNo', 'labelSize', 'cylinder', 'gap', 'metres', 'dieNumber',
  'shadeCardNumber', 'rollMetres', 'varnish'] as const;
export type OverrideKey = (typeof OVERRIDE_KEYS)[number];

/** Trim allowance on the material width, both edges together. */
const WIDTH_MARGIN_MM = 12;
/** Widths are cut in steps of this. */
const WIDTH_STEP_MM = 5;
/** A finished roll never holds more than this, counted in full steps of labels. */
const MAX_ROLL_METRES = 400;
const ROLL_LABEL_STEP = 100;
/** Largest gap around the cylinder that still reads as a gap. ponytail: a
 *  heuristic; a real gap above this comes back "missing" and is typed. */
const MAX_GAP_MM = 12;

/** Varnish, not ink: anything starting NVZ, FULL or LAMI (NVZ-GL, FULL-GL, LAMINATION…), and GLOSS. */
const isVarnish = (c: string | null) => c != null && /^(NVZ|FULL|LAMI|GLOSS$)/.test(c.trim().toUpperCase());

const num = (v: string | number | null | undefined): number => parseFloat(String(v ?? ''));

/** The layouts a plate's size, cylinder and label per round allow. A plate
 *  with its ups saved has one, as stored, if that fits the cylinder (ups can
 *  arrive from a die that counts the other way). Older plates don't agree on which
 *  size is "around" (most are the other way round), so both are tried against
 *  the cylinder: ups labels plus a 0–12 mm gap each must fill the repeat. */
export function layoutsFor(p: Plate): Layout[] {
  const rep = repeatLengthMm(p.cylinder ?? 0);
  const a = num(p.across_size), b = num(p.around_size);
  if (!(rep > 0 && a > 0 && b > 0)) return [];

  const total = p.label_per_round ?? 0;
  const out: Layout[] = [];
  const sides = a === b ? [[a, b]] : [[b, a], [a, b]]; // swapped first: the usual case
  for (const [across, around] of sides) {
    for (let ups = 1; ups <= total; ups++) {
      if (total % ups !== 0) continue;
      const gap = round2(rep / ups - around);
      if (gap >= 0 && gap <= MAX_GAP_MM) {
        out.push({ across, around, acrossUps: total / ups, aroundUps: ups, aroundGap: gap });
      }
    }
  }

  if (p.around_ups && p.across_ups) {
    const fits = round2(rep / p.around_ups - b);
    const gap = p.around_gap ?? fits;
    if (fits >= 0 && Math.abs(fits - gap) <= 0.5) {
      const stored = { across: a, around: b, acrossUps: p.across_ups, aroundUps: p.around_ups, aroundGap: gap };
      // A gap that wide usually means the sizes are the other way round: ask.
      return gap <= MAX_GAP_MM ? [stored] : [...out, stored];
    }
  }
  return out;
}

/** Height × ups + a gap between each pair + 12, then up to a multiple of 5: 207 → 210. */
export function materialWidth(across: number, ups: number, gap: number | null):
  { exact: number; width: number } | null {
  if (ups > 1 && gap == null) return null;
  const exact = round2(across * ups + (gap ?? 0) * (ups - 1) + WIDTH_MARGIN_MM);
  return { exact, width: Math.ceil(exact / WIDTH_STEP_MM) * WIDTH_STEP_MM };
}

/** Metres on one finished roll (one lane): 3000 labels, 2 ups, 88T → 419.1. */
export function rollMetres(labelsPerRoll: number, aroundUps: number, cylinder: number): number | null {
  if (!(labelsPerRoll > 0 && aroundUps > 0 && cylinder > 0)) return null;
  return round2((labelsPerRoll / aroundUps) * repeatLengthMm(cylinder) / 1000);
}

/** Most labels, in hundreds, a roll holds within 400 m: 2 ups, 88T → 2800 (391.16 m). */
export function labelsPerRollFor(aroundUps: number, cylinder: number): number | null {
  if (!(aroundUps > 0 && cylinder > 0)) return null;
  const labels = (MAX_ROLL_METRES * 1000 * aroundUps) / repeatLengthMm(cylinder);
  return Math.floor(labels / ROLL_LABEL_STEP) * ROLL_LABEL_STEP || null;
}

/** Station list → colour boxes and the Varnish box. Order kept; stations not
 *  filled in stay as blank boxes. */
export function splitColors(colors: (string | null)[] | null, total: number | null):
  { colors: (string | null)[]; varnish: string | null } {
  const list: (string | null)[] = [...(colors ?? [])];
  while (list.length < (total ?? 0)) list.push(null);
  return { colors: list.filter((c) => !isVarnish(c)), varnish: list.filter(isVarnish).join(' + ') || null };
}

/** "ROTO - 93" or "FLAT - 12": what the card prints. The exact die is what's saved. */
export function dieLabel(d: DieRef): string {
  return `${d.type === 'FLATBED' ? 'FLAT' : 'ROTO'} - ${d.die.location?.trim() || d.die.serial_no || '—'}`;
}

/** One option fills itself, several wait, a pick wins. `narrowed`: the options
 *  are what Prepress chose for the line, not all that match. */
function choose<T>(options: T[], picked: T | undefined, what: string, narrowed = false): Choice<T> {
  // A card keeps a pick made before the line's choice; it must stay on the list.
  if (picked !== undefined) return { value: picked, source: 'picked', options: options.includes(picked) ? options : [picked, ...options] };
  if (options.length === 1) return { value: options[0], source: narrowed ? 'chosen' : 'auto', options };
  return options.length
    ? { value: null, source: 'choose', options, note: `${options.length} ${what} fit — pick one` }
    : { value: null, source: 'missing', options };
}

/** Is `full` this material with its paper code: "AM89240 (80GSM CHROMO)" or
 *  "AM89240 80GSM CHROMO" for "80GSM CHROMO"? "80GSM CHROMO + LAMINATION" is
 *  another material, so merely containing it isn't enough. */
export function namesMaterial(full: string, material: string): boolean {
  if (sameMaterial(full, material)) return true;
  const parts = full.match(/^\s*(.*?)\s*\(([^()]*)\)\s*$/); // code (material), or material (code)
  if (parts) {
    return (sameMaterial(parts[2], material) && isPaperCode(parts[1])) || (sameMaterial(parts[1], material) && isPaperCode(parts[2]));
  }
  const [code, ...rest] = full.trim().split(/\s+-?\s*/);
  return isPaperCode(code) && sameMaterial(rest.join(' '), material);
}
// "AM89240", "SMP2239NF-1", "AM21450(INT)F": one word with a run of digits; "80GSM" is a weight.
const isPaperCode = (v: string) => /^[A-Z]*\d{3,}[A-Z0-9-]*(\([A-Z]+\)[A-Z0-9-]*)?$/i.test(v.trim()) && !/GSM$/i.test(v.trim());

/** The exact die. One chosen for the line that fits this plate comes first.
 *  Then the die linked to the plate (roto or flatbed, never both)
 *  is the answer; otherwise the ones
 *  of that size and cylinder, best first (ties: the plate's material). One match fills itself only when
 *  its ups agree with the plate (dies record them per round or across). */
function resolveDie(s: JobCardSources, plate: Plate, layout: Layout | null, dieId?: string | null): Choice<DieRef> {
  const roto = (die: Die): DieRef => ({ type: 'ROTO', id: die.id, die });
  const flat = (die: FlatbedDie): DieRef => ({ type: 'FLATBED', id: die.id, die });
  const a = plate.across_size ?? '', b = plate.around_size ?? '';
  const upsAgree = (d: Die) => d.ups != null && (d.ups === plate.label_per_round || d.ups === layout?.acrossUps);
  const rank = (d: Die) => (d.status === 'EXTRA' ? 2 : 0) + (upsAgree(d) ? 0 : 1);

  const linked = s.dies.find((d) => d.id === plate.die_id);
  const matches = dieUpsFor(s.dies, a, b, String(plate.cylinder ?? ''), plate.material).dies
    .filter((d) => d.status !== 'DAMAGE' && d.id !== linked?.id)
    .sort((x, y) => rank(x) - rank(y));
  const rotos = linked ? [linked, ...matches] : matches;
  const linkedFlat = s.flatbedDies.find((d) => d.id === plate.flatbed_die_id);
  const flats = flatbedDiesFor(s.flatbedDies, a, b).filter((d) => d.id !== linkedFlat?.id);
  const options = [
    ...rotos.map(roto),
    ...(linkedFlat ? [linkedFlat] : []).map(flat),
    ...(rotos.length ? [] : flats.map(flat)),
  ];

  const picked = dieId ? [...s.dies.map(roto), ...s.flatbedDies.map(flat)].find((o) => o.id === dieId) : undefined;
  // The line's dies are one list; a front and a back plate each take the ones that fit them.
  const chosen = chosenOf(s.line.chosen_records).dies;
  const mine = chosen.length ? diesOfPlates([plate], s.dies, s.flatbedDies).options.filter((o) => chosen.includes(o.id)) : [];
  if (mine.length) return choose(mine, picked && (mine.find((o) => o.id === picked.id) ?? picked), 'chosen dies', true);
  if (picked) return { value: picked, source: 'picked', options };
  if (linked) return { value: roto(linked), source: 'auto', options };
  if (linkedFlat) return { value: flat(linkedFlat), source: 'auto', options };

  const only = options.length === 1 ? options[0] : null;
  if (only && (only.type === 'FLATBED' || !upsAgree(only.die))) {
    const why = only.type === 'FLATBED' ? 'Flatbed die of this size' : `Die has ${only.die.ups ?? 'no'} ups`;
    return { value: null, source: 'choose', options, note: `${why} — confirm it` };
  }
  return choose(options, undefined, 'dies');
}

const chosenNote = (f: Field<unknown>) => (f.source === 'chosen' ? 'Chosen in Job Separation' : undefined);

export function resolveJobCard(s: JobCardSources, card: Partial<JobCardInput> = {}, cardId: string | null = null) {
  // Not linked: what's typed is the order.
  const line = s.line.id ? s.line : lineOfManual(card.manual);
  const warnings: string[] = [];
  if (line.cancelled_at) warnings.push('This line is cancelled');
  if (!line.quantity) warnings.push(line.id ? 'This line has no quantity' : 'No quantity typed');

  const field = <T,>(value: T | null | undefined, source: Source, note?: string): Field<NonNullable<T>> =>
    value == null || value === '' ? { value: null, source: 'missing', note } : { value, source, note };
  const saved = (v: string | null | undefined, note?: string) => field(v?.trim(), 'auto', note);

  // ── Plate, and how it sits on the cylinder ──
  const linePlates = chosenPlates(s.plates, line.chosen_records);
  const plateHit = choose(linePlates, s.plates.find((p) => p.id === card.plate_id), 'plates', linePlates.length < s.plates.length);
  const plate = plateHit.value;
  if (plateHit.source === 'missing') {
    plateHit.note = line.pm_code?.trim() && !isPlaceholderPm(line.pm_code)
      ? `No plate with PM code ${line.pm_code.trim()}` : line.id ? 'This line has no PM code' : 'No PM code typed';
  }
  const waiting = { value: null, source: 'missing' as const, note: plateHit.note, options: [] };

  // Only this plate's own issued cards: another plate of the same code may differ.
  const last = plate ? s.lastCards.find((c) => c.plate_id === plate.id) : undefined;

  // A pick counts only while the plate still allows it.
  const [ownPm, linePm] = [plate?.pm_code?.trim(), line.pm_code?.trim()];
  if (ownPm && linePm && ![ownPm, linePm].some(isPlaceholderPm) && ownPm.toLowerCase() !== linePm.toLowerCase()) {
    warnings.push(`This plate is recorded under PM code ${ownPm}`);
  }
  const layouts = plate ? layoutsFor(plate) : [];
  const same = (l: Layout | null | undefined) => l
    ? layouts.find((o) => o.across === l.across && o.around === l.around && o.aroundUps === l.aroundUps) : undefined;
  const layoutHit: Choice<Layout> = plate ? choose(layouts, same(card.layout), 'layouts') : waiting;
  const lastLayout = same(last?.layout);
  if (layoutHit.source === 'choose' && lastLayout) Object.assign(layoutHit, { value: lastLayout, source: 'last_card', note: undefined });
  if (plate && layoutHit.source === 'missing') layoutHit.note = 'Size, cylinder and label per round don’t fit together';
  const layout = layoutHit.value;
  if (plate?.label_per_round && layout && layout.acrossUps * layout.aroundUps !== plate.label_per_round) {
    warnings.push(`Ups ${layout.acrossUps} × ${layout.aroundUps} don’t make label per round ${plate.label_per_round}`);
  }

  // ── Die ──
  const die: Choice<DieRef> = plate ? resolveDie(s, plate, layout, card.die_id ?? card.flatbed_die_id) : waiting;
  if (die.source === 'choose') {
    const lastDie = [last?.die_id, last?.flatbed_die_id].find(Boolean);
    const hit = lastDie ? die.options.find((o) => o.id === lastDie) : undefined;
    if (hit) Object.assign(die, { value: hit, source: 'last_card', note: undefined });
  }
  const rotoDie = die.value?.type === 'ROTO' ? die.value.die : null;
  if (rotoDie?.status === 'DAMAGE') warnings.push('The die is marked DAMAGE');

  // ── Shade card: several rows of one number are one answer ──
  const allShades = s.shadeCards.filter((c, i) => s.shadeCards.findIndex((o) => shadeKey(o) === shadeKey(c)) === i);
  const shadeOptions = keepChosen(allShades, chosenOf(line.chosen_records).shade_cards, shadeKey);
  const pickedShade = s.shadeCards.find((c) => c.id === card.shade_card_id);
  const shadeCard = choose(shadeOptions, pickedShade && (allShades.find((c) => shadeKey(c) === shadeKey(pickedShade)) ?? pickedShade),
    'shade cards', shadeOptions.length < allShades.length);
  const shade = shadeCard.value;
  // Rows of one number can disagree: any not approved counts.
  const notApproved = shade && s.shadeCards.find((c) => shadeKey(c) === shadeKey(shade) && c.status !== 'Approved');
  if (notApproved) warnings.push(`Shade card is ${notApproved.status}`);

  // Picked on the card before, or instead of, the line's choice: the card keeps it, and says so.
  const lineDies = chosenOf(line.chosen_records).dies;
  const other = [
    plateHit.source === 'picked' && linePlates.length < s.plates.length && !linePlates.includes(plateHit.value!) && 'plate',
    die.source === 'picked' && !lineDies.includes(die.value!.id) && die.options.some((o) => lineDies.includes(o.id)) && 'die',
    shadeCard.source === 'picked' && !shadeOptions.includes(shade!) && shadeOptions.length < allShades.length && 'shade card',
  ].filter(Boolean);
  if (other.length) warnings.push(`This card’s ${other.join(' and ')} ${other.length > 1 ? 'aren’t the ones' : 'isn’t the one'} chosen in Job Separation`);

  // ── Worked out ──
  // The same sum and rounding as the line's "Required metres", so the card
  // and the Job Separation screen never disagree.
  // The plate is already chosen, so its own code (which may be blank) is not asked again.
  const metres = plate && line.quantity
    ? metresFromPlates([{ ...plate, pm_code: 'this' }], 'this', line.quantity).options[0]?.metres : null;
  const width = layout
    ? materialWidth(layout.across, layout.acrossUps, plate?.across_gap ?? rotoDie?.across_gap ?? null) : null;
  // Typed here, else as on this plate's last card.
  const typed = <K extends 'roll_sheet' | 'direction' | 'labels_per_roll' | 'material_width_mm'>(k: K): Field<NonNullable<JobCardInput[K]>> =>
    card[k] != null ? field(card[k], 'picked') : field(last?.[k], 'last_card', last?.card_number ?? undefined);
  const metresOf = (labels: number | null) => labels && layout && plate?.cylinder
    ? rollMetres(labels, layout.aroundUps, plate.cylinder) : null;
  // Picked on this card, else the plate's own, else the last card's.
  const ofPlate = <K extends 'direction' | 'roll_sheet'>(k: K): Field<NonNullable<JobCardInput[K]>> => {
    const own = plate?.[k] as JobCardInput[K] | undefined, f = typed(k);
    if (!own || f.value === own && f.source === 'picked') return f;
    if (f.source !== 'picked') return field(own, 'auto', 'From the plate');
    return { ...f, note: `For this card only. The plate says ${own}` };
  };
  const direction = ofPlate('direction');
  const rollSheet = ofPlate('roll_sheet');
  const fullRoll = layout && plate?.cylinder && rollSheet.value !== 'SHEET'
    ? labelsPerRollFor(layout.aroundUps, plate.cylinder) : null;
  // Typed here stands, over 400 m too (and says so); a last card's is followed only within it.
  let labelsPerRoll = typed('labels_per_roll');
  const tooLong = fullRoll != null && (labelsPerRoll.value ?? 0) > fullRoll && (metresOf(labelsPerRoll.value) ?? 0) > MAX_ROLL_METRES;
  if (fullRoll != null && (labelsPerRoll.value == null || (tooLong && labelsPerRoll.source === 'last_card'))) {
    labelsPerRoll = field(fullRoll, 'calc', `Most that fit in ${MAX_ROLL_METRES} m`);
  } else if (tooLong) {
    labelsPerRoll.note = `Over ${MAX_ROLL_METRES} m a roll: ${fullRoll} fit`;
  }
  const perRoll = metresOf(labelsPerRoll.value);
  const typedWidth = typed('material_width_mm');
  // Material: typed on this card, else the plate's own, else the last card's;
  // BOM keeps its own list, so its material is not offered. What the plate
  // overrules is said.
  // The last card's fuller wording of the plate's material is the one printed.
  const lastMaterial = last && (last.material ?? (last.details?.material as string | null | undefined) ?? null);
  const typedMaterial: Field<string> = card.material != null ? field(card.material, 'picked')
    : field(lastMaterial, 'last_card', last?.card_number ?? undefined);
  const plateOwn = plate?.material?.trim() || null;
  const plateMaterial = plateOwn && lastMaterial && namesMaterial(lastMaterial, plateOwn) ? lastMaterial : plateOwn;
  const overruled = lastMaterial && !sameMaterial(lastMaterial, plateMaterial) ? `last card: ${lastMaterial}` : null;
  const cardColors = card.manual?.colors;
  const stations = plate?.colors ? splitColors(plate.colors, plate.total_colors)
    : cardColors?.length ? splitColors(cardColors, cardColors.length) : null;
  // The newest decides: once its file is removed, the plate has none.
  // With no plate it is the card's own.
  const artRow = artworkRow(s.artworks, plate?.id ?? null, cardId);
  const artwork = artRow && !artRow.removed_at ? { id: artRow.id, width: artRow.width, height: artRow.height } : null;

  const draft = {
    // Records the card links to
    plate: plateHit, layout: layoutHit, die, shadeCard,

    // Boxes. The card carries its line's own Sr. No.
    cardNumber: saved(line.sr_no),
    sepLine:    saved(line.sr_no),
    poNumber:   saved(line.po_no),
    poDate:     saved(line.po_date),
    party:      saved(line.party),
    pmCode:     saved(line.pm_code),
    jobName:    saved(line.material_name),
    labelQty:   field(line.quantity || null, 'auto'),
    plateNo:    saved(plate?.location, plateHit.note ?? chosenNote(plateHit)),
    plateId:    saved(plate?.plate_id), // printed above the artwork
    labelSize:  field(layout && `${layout.across} X ${layout.around}`, 'calc', layoutHit.note),
    cylinder:   field(plate?.cylinder ? `${plate.cylinder}T - ${repeatLengthMm(plate.cylinder)}` : null, 'calc', plateHit.note),
    gap:        field(layout?.aroundGap, 'calc', layoutHit.note),
    metres:     field(metres == null ? null : `${metres}+`, 'calc', plateHit.note),
    dieNumber:  field(die.value && dieLabel(die.value), die.source, die.note),
    shadeCardNumber: saved(shade?.shade_card_number, shadeCard.note ?? chosenNote(shadeCard)),
    materialWidth: typedWidth.value != null
      ? { ...typedWidth, note: width ? `Needs ${width.exact} mm` : typedWidth.note }
      : field(width?.width, 'calc',
        width ? `Needs ${width.exact} mm` : layout ? 'Height gap not saved on the plate or die' : layoutHit.note),
    // Sheet form goes out in packets: no metres a roll.
    rollMetres: field(rollSheet.value === 'SHEET' ? '-' : perRoll, 'calc'),
    colors:     field(stations?.colors, 'auto', plateHit.note),
    varnish:    field(stations?.varnish, 'auto', plateHit.note),
    material:   typedMaterial.value != null && (typedMaterial.source === 'picked' || !plateMaterial) ? typedMaterial
      : field(plateMaterial, 'auto', plateMaterial ? `From the plate${overruled ? ` (${overruled})` : ''}` : undefined),
    rollSheet,
    direction,
    labelsPerRoll,
    deliveryDate:  field(card.delivery_date, 'picked'),
    partName:      field(card.part_name, 'picked'),
    note:          field(card.overrides?.note?.trim() || null, 'picked'),
    artwork:      field(artwork, 'auto', plateHit.note),

    warnings,
  };

  // Typed over on the card: wins over everything. Gap prints as text either way.
  for (const key of OVERRIDE_KEYS) {
    const v = card.overrides?.[key]?.trim();
    if (v) Object.assign(draft, { [key]: { value: v, source: 'picked', note: draft[key].value == null ? undefined : `Was ${draft[key].value}` } });
  }
  return draft;
}

/** The artwork a card shows: its plate's newest; while the plate has none, its
 *  own (attached before a plate was picked). Else the one that expired. */
export function artworkRow(artworks: ArtworkRow[], plateId: string | null, cardId: string | null): ArtworkRow | undefined {
  const onPlate = plateId ? artworks.find((a) => a.plate_id === plateId) : undefined;
  if (onPlate && !onPlate.removed_at) return onPlate;
  return (cardId ? artworks.find((a) => a.job_card_id === cardId) : undefined) ?? onPlate;
}

export type JobCardDraft = ReturnType<typeof resolveJobCard>;

/** The number a card shows before it is issued; the database gives the same
 *  one at issue (migration 107). */
export function cardNumberOf(srNo: string | null, card: Pick<JobCardRow, 'part' | 'card_number'> & { manual?: ManualOrder | null }, cardsOnLine: number): string {
  if (card.card_number) return card.card_number;
  if (card.manual) return card.manual.number?.trim().toUpperCase() || 'No number yet';
  return `${srNo?.trim() ?? ''}${cardsOnLine > 1 || card.part > 1 ? `-${card.part}` : ''}`;
}

const PRINTED_KEYS = ['sepLine', 'poNumber', 'poDate', 'party', 'pmCode', 'jobName', 'labelQty', 'plateNo', 'plateId',
  'labelSize', 'cylinder', 'gap', 'metres', 'dieNumber', 'shadeCardNumber', 'material', 'materialWidth',
  'rollMetres', 'colors', 'varnish', 'rollSheet', 'direction', 'labelsPerRoll', 'deliveryDate', 'partName', 'note'] as const;

export type PrintedCard = Record<(typeof PRINTED_KEYS)[number], string | number | (string | null)[] | null>
  & { preparedBy: string; edited?: boolean; artwork?: { id: string; width: number; height: number } }; // edited: issued again after a reopen

/** Issuing: the card as it will print, and the columns to keep so the next
 *  card of this plate can copy them. A suggestion nobody confirmed is left out. */
export function freezeCard(d: JobCardDraft, preparedBy: string, edited = false, manual = false):
  { details: PrintedCard; columns: Partial<JobCardInput> } | { error: string } {
  if (d.plate.source === 'choose') return { error: 'Pick the plate first' };
  // A manual card may be made before everything is known.
  if (d.labelQty.value == null && !manual) return { error: 'This line has no quantity' };
  const final = (k: (typeof PRINTED_KEYS)[number]) => (d[k].source === 'suggested' ? null : d[k].value);
  const details = Object.fromEntries(PRINTED_KEYS.map((k) => [k, final(k)])) as Omit<PrintedCard, 'preparedBy' | 'edited' | 'artwork'>;
  const die = d.die.value;
  return {
    details: { ...details, preparedBy, ...(edited && { edited }), ...(d.artwork.value && { artwork: d.artwork.value }) },
    columns: {
      plate_id:       d.plate.value?.id ?? null,
      die_id:         die?.type === 'ROTO' ? die.id : null,
      flatbed_die_id: die?.type === 'FLATBED' ? die.id : null,
      shade_card_id:  d.shadeCard.value?.id ?? null,
      layout:         d.layout.value,
      // Only what someone typed: a calculated count or width is worked out again next time.
      labels_per_roll: d.labelsPerRoll.source === 'calc' ? null : d.labelsPerRoll.value,
      // The plate's own are read again next time, so a correction there is followed.
      roll_sheet:     d.rollSheet.source === 'auto' ? null : d.rollSheet.value,
      direction:      d.direction.source === 'auto' ? null : d.direction.value,
      material:       d.material.source === 'auto' ? null : final('material') as string | null,
      material_width_mm: d.materialWidth.source === 'calc' ? null : d.materialWidth.value,
    },
  };
}

/** What a card teaches its plate, so the next order fills itself: PATCH bodies
 *  for /api/plates, in order. The database copies layout between a plate and
 *  its die (migration 101), blanks included, so a die is linked only when one
 *  side has no layout to lose or both say the same, and on its own before the gap is saved. */
export function plateUpdates(plate: Plate, die: DieRef | null, typed: { colors?: string[]; acrossGap?: number | null; material?: string | null; direction?: string | null; rollSheet?: string | null }):
  Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const blank = (r: Pick<Plate, 'around_ups' | 'around_gap' | 'across_ups' | 'across_gap'>) =>
    r.around_ups == null && r.around_gap == null && r.across_ups == null && r.across_gap == null;
  if (typed.colors?.some((c) => c.trim())) {
    out.push({ colors: typed.colors, total_colors: typed.colors.length });
  }
  if (typed.material && !plate.material?.trim()) out.push({ material: typed.material });
  if (typed.direction && !plate.direction && DIRECTIONS.includes(typed.direction)) out.push({ direction: typed.direction });
  if (typed.rollSheet && !plate.roll_sheet) out.push({ roll_sheet: typed.rollSheet });
  if (!plate.die_id && !plate.flatbed_die_id && die?.type === 'ROTO' && (blank(plate) || blank(die.die) || LAYOUT_KEYS.every((k) => plate[k] === die.die[k]))) out.push({ die_id: die.id });
  if (!plate.die_id && !plate.flatbed_die_id && die?.type === 'FLATBED') out.push({ flatbed_die_id: die.id });
  if (typed.acrossGap != null && typed.acrossGap >= 0 && typed.acrossGap !== plate.across_gap) out.push({ across_gap: typed.acrossGap });
  return out;
}

// ── The state a line's cards are in ─────────────────────────────
export type JobCardState = 'none' | 'draft' | 'issued' | 'reopened' | 'edited' | 'asked' | 'accepted';
export type CardStateRow = {
  card_number: string | null; issued_at: string | null; accepted_at: string | null; edited: string | boolean | null;
  edit_request?: EditRequest | null;
};

/** One card: a number is kept from the first issue on, so a numbered card
 *  that isn't issued was reopened. */
export function cardState(c: CardStateRow): JobCardState {
  if (c.accepted_at) return 'accepted';
  if (!c.issued_at) return c.card_number ? 'reopened' : 'draft';
  if (c.edit_request) return 'asked';
  return c.edited === true || c.edited === 'true' ? 'edited' : 'issued';
}

/** A line with front and back is issued, or accepted, only when all its cards are. */
export function lineCardState(cards: CardStateRow[]): JobCardState {
  const states = cards.map(cardState);
  return (['draft', 'reopened', 'asked', 'edited', 'issued', 'accepted'] as const).find((s) => states.includes(s)) ?? 'none';
}

const RED = '#DC2626', ORANGE = '#EA580C', AMBER = '#D97706', GREEN = '#15803D', BLUE = '#2563EB', PURPLE = '#9333EA';
export const JOB_CARD_STATE: Record<JobCardState, { label: string; color: string }> = {
  none:     { label: 'Not issued',                 color: RED },
  draft:    { label: 'Open, not issued',           color: PURPLE },
  issued:   { label: 'Issued',                     color: GREEN },
  reopened: { label: 'Reopened, not issued again', color: PURPLE },
  edited:   { label: 'Issued, edited',             color: AMBER },
  asked:    { label: 'Edit asked by Production',   color: ORANGE },
  accepted: { label: 'Accepted by Production',     color: BLUE },
};

/** Started but not (re)issued: easily forgotten, so it is pointed out. */
/** Issued and not yet accepted or sent back: Production's to look at. */
export const isWaitingCard = (s: JobCardState | null | undefined): boolean => s === 'issued' || s === 'edited';

export const isOpenCard = (s: JobCardState | null | undefined): boolean => s === 'draft' || s === 'reopened';

// ── Request body → columns ──────────────────────────────────────
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ID_KEYS = ['plate_id', 'die_id', 'flatbed_die_id', 'shade_card_id', 'material_id'] as const;
const TEXT_KEYS = ['part_name', 'direction', 'material'] as const;

const MANUAL_TEXT = ['number', 'party', 'pm_code', 'job_name', 'po_no'] as const;

/** The typed order of a manual card; null for a card made from a line. */
export function manualFrom(raw: unknown): ManualOrder | { error: string } | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'The order details are not valid' };
  const r = raw as Record<string, unknown>;
  const out = { po_date: null, quantity: null, colors: null } as unknown as ManualOrder;
  for (const k of MANUAL_TEXT) {
    if (r[k] != null && typeof r[k] !== 'string') return { error: `${k} must be text` };
    out[k] = ((r[k] as string | null | undefined) ?? '').trim().slice(0, k === 'number' ? 30 : 200) || null;
  }
  if (out.number && !/^[A-Z0-9][A-Z0-9 ./_-]*$/i.test(out.number)) return { error: 'A job card number has letters, digits, spaces and . / - _ only' };
  if (r.po_date != null && r.po_date !== '') {
    if (typeof r.po_date !== 'string' || !isIsoDate(r.po_date)) return { error: 'PO date must be a date' };
    out.po_date = r.po_date;
  }
  if (r.quantity != null && r.quantity !== '') {
    const n = Number(r.quantity);
    if (!Number.isInteger(n) || n <= 0 || n > 1_000_000_000) return { error: 'Quantity must be a whole number above 0' };
    out.quantity = n;
  }
  out.colors = colorsFrom(r.colors);
  return out;
}

/** Only the keys the body carries; blank clears. */
export function jobCardFrom(body: unknown): { columns: Partial<JobCardInput> } | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Nothing to save' };
  const b = body as Record<string, unknown>;
  const out: Partial<JobCardInput> = {};
  const blank = (v: unknown) => v === null || v === undefined || v === '';

  for (const k of ID_KEYS) {
    if (!(k in b)) continue;
    if (!blank(b[k]) && !(typeof b[k] === 'string' && UUID.test(b[k] as string))) return { error: `${k} is not a valid id` };
    out[k] = blank(b[k]) ? null : (b[k] as string);
  }
  for (const k of TEXT_KEYS) {
    if (!(k in b)) continue;
    if (!blank(b[k]) && typeof b[k] !== 'string') return { error: `${k} must be text` };
    out[k] = blank(b[k]) ? null : (b[k] as string).trim().slice(0, 200) || null;
  }
  for (const k of ['labels_per_roll', 'material_width_mm'] as const) {
    if (!(k in b)) continue;
    const n = blank(b[k]) ? null : Number(b[k]);
    const max = k === 'labels_per_roll' ? 10_000_000 : 9999;
    if (n !== null && !(n > 0 && n <= max && (k === 'material_width_mm' || Number.isInteger(n)))) {
      return { error: k === 'labels_per_roll' ? 'Labels per roll must be a whole number above 0' : 'Material width must be a number above 0' };
    }
    out[k] = n;
  }
  if ('roll_sheet' in b) {
    if (!blank(b.roll_sheet) && b.roll_sheet !== 'ROLL' && b.roll_sheet !== 'SHEET') return { error: 'Choose Roll or Sheet' };
    out.roll_sheet = blank(b.roll_sheet) ? null : (b.roll_sheet as 'ROLL' | 'SHEET');
  }
  if ('delivery_date' in b) {
    if (!blank(b.delivery_date) && !(typeof b.delivery_date === 'string' && isIsoDate(b.delivery_date))) return { error: 'Delivery date must be a date' };
    out.delivery_date = blank(b.delivery_date) ? null : (b.delivery_date as string);
  }
  if ('layout' in b) {
    const l = b.layout as Record<string, unknown> | null;
    const keys = ['across', 'around', 'acrossUps', 'aroundUps', 'aroundGap'] as const;
    if (blank(l)) out.layout = null;
    else if (typeof l !== 'object' || keys.some((k) => !Number.isFinite(l![k] as number))) return { error: 'Layout is not valid' };
    else out.layout = Object.fromEntries(keys.map((k) => [k, l![k]])) as Layout;
  }
  if ('manual' in b) {
    const m = manualFrom(b.manual);
    if (m && 'error' in m) return m;
    out.manual = m;
  }
  if ('overrides' in b) {
    if (!b.overrides || typeof b.overrides !== 'object') return { error: 'Overrides are not valid' };
    const given = b.overrides as Record<string, unknown>;
    out.overrides = Object.fromEntries(OVERRIDE_KEYS
      .filter((k) => typeof given[k] === 'string' && (given[k] as string).trim())
      .map((k) => [k, (given[k] as string).trim().slice(0, 100)]));
    if (given.note != null && typeof given.note !== 'string') return { error: 'The note must be text' };
    const note = (given.note as string | undefined)?.trim().slice(0, CARD_NOTE_MAX);
    if (note) out.overrides.note = note;
  }
  return { columns: out };
}

// ── The Job Cards list ──────────────────────────────────────────
export type JobCardListRow = {
  id: string; card_number: string | null; job_separation_id: string | null; manual: ManualOrder | null; part: number; part_name: string | null;
  party: string | null; pm_code: string | null; job_name: string | null; po_no: string | null;
  issued_at: string | null; issued_by: string | null; accepted_at: string | null; created_at: string; edited: string | null;
  edit_request: EditRequest | null;
  job_separations: { sr_no: string | null; cancelled_at: string | null } | null;
};
export const JOB_CARD_LIST: string = 'id, card_number, job_separation_id, manual, part, part_name, party, pm_code, job_name, po_no, '
  + 'issued_at, issued_by, accepted_at, created_at, edited:details->>edited, edit_request, job_separations(sr_no, cancelled_at)';

/** The number in the list: the printed one, else the one it will get. */
export function listNumber(c: Pick<JobCardListRow, 'card_number' | 'manual' | 'job_separations'>): string | null {
  return c.card_number ?? (c.manual ? c.manual.number?.trim().toUpperCase() || null : c.job_separations?.sr_no ?? null);
}
