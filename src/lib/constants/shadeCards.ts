// src/lib/constants/shadeCards.ts
// ============================================================
// Shade card statuses and their badge colours.
//
// Migrated from the standalone Shade Card Tracker, which hardcoded its own
// hex palette (#FEF3C7 / #DCFCE7 …) because it was a separate product. Here
// the chips ride the same solid-pastel grammar as STATUS_COLORS in
// statusColors.ts — color-100 bg, color-700/800 text, color-200 border — so a
// shade card status reads exactly like a job stage does on the same screen.
// ============================================================

export type ShadeCardStatus =
  | 'Pending Approval'
  | 'Approved'
  | 'Rejected'
  | 'Revision Requested'
  | 'Expired';

/** Whether the physical shade card has been produced yet. */
export type MakingStatus = 'Pending' | 'Already Made';

/**
 * The statuses a user may actually pick. Rejected / Revision Requested /
 * Expired were retired at QC's request and are no longer offered — but they
 * stay in the type and in the colour maps below, because historical rows and
 * status-history entries still carry them and must render correctly.
 */
export const SHADE_CARD_STATUSES: ShadeCardStatus[] = [
  'Pending Approval',
  'Approved',
  'Rejected',
];

/** The two making states, in pick order. */
export const MAKING_STATUSES: MakingStatus[] = ['Pending', 'Already Made'];

type ColorConfig = {
  bg: string;
  text: string;
  border?: string;
};

// Amber for waiting, emerald for signed off — the same colour-to-state mapping
// the job stages use, so the two never contradict each other on one screen.
// A state reads as a dot + its name (StateChip); these are the dot colours.
export const SHADE_CARD_STATUS_DOT: Record<ShadeCardStatus, string> = {
  'Pending Approval':   '#D97706',
  'Approved':           '#059669',
  'Rejected':           '#B91C1C',
  'Revision Requested': '#9333EA',
  'Expired':            '#64748B',
};

export const MAKING_STATUS_DOT: Record<MakingStatus, string> = {
  'Pending':      '#D97706',
  'Already Made': '#059669',
};

// Surfaces for the inline status <select>s. Neutral for every state — the
// colour lives in the dot beside the control, never in a filled control.
const NEUTRAL: ColorConfig = { bg: 'bg-white', text: 'text-brand-ink', border: 'border border-[var(--field-border)]' };
export const SHADE_CARD_STATUS_COLORS: Record<ShadeCardStatus, ColorConfig> = Object.fromEntries(
  (Object.keys(SHADE_CARD_STATUS_DOT) as ShadeCardStatus[]).map((s) => [s, NEUTRAL]),
) as Record<ShadeCardStatus, ColorConfig>;
export const MAKING_STATUS_COLORS: Record<MakingStatus, ColorConfig> = Object.fromEntries(
  (Object.keys(MAKING_STATUS_DOT) as MakingStatus[]).map((s) => [s, NEUTRAL]),
) as Record<MakingStatus, ColorConfig>;

/** Rows per page in the shade card list. */
export const SHADE_CARD_PAGE_SIZE = 25;

/**
 * The field-scoped search options, shared by the API route and the manager so
 * the dropdown and the query can never drift apart. (The plates and dies
 * screens keep two copies in sync by hand; one exported list is the same
 * pattern without the drift.)
 *
 * `value` is what goes over the wire as ?field=. 'all' is the default and
 * skips the param, falling back to the multi-column OR search. Every column
 * here is TEXT, so they all take ilike — no integer special-casing, unlike
 * the plates search.
 */
export type ShadeCardSearchField = {
  value:       string;
  label:       string;
  placeholder: string;
  /** The column to match. Absent on 'all', which spans SHADE_CARD_SEARCH_COLUMNS. */
  column?:     string;
};

export const SHADE_CARD_SEARCH_FIELDS: ShadeCardSearchField[] = [
  { value: 'all',               label: 'All fields',    placeholder: 'Search party, PM code, product, shade card #, docket # or notes' },
  { value: 'party',             label: 'Party',         placeholder: 'Search by party',         column: 'party' },
  { value: 'product_name',      label: 'Product',       placeholder: 'Search by product name',  column: 'product_name' },
  { value: 'pm_code',           label: 'PM code',       placeholder: 'Search by PM code',       column: 'pm_code' },
  { value: 'shade_card_number', label: 'Shade card #',  placeholder: 'Search by shade card #',  column: 'shade_card_number' },
  { value: 'docket_number',     label: 'Docket #',      placeholder: 'Search by docket #',      column: 'docket_number' },
  { value: 'unit',              label: 'Unit',          placeholder: 'Search by unit',          column: 'unit' },
  { value: 'notes',             label: 'Notes',         placeholder: 'Search within notes',     column: 'notes' },
  { value: 'updated_by_name',   label: 'Updated by',    placeholder: 'Search by who last changed it', column: 'updated_by_name' },
];

/** The columns Ctrl K ranks shade cards by, and the page's fallback when only
 *  punctuation is typed. The page's "All fields" search reads search_text,
 *  which also covers notes (migration 114). Notes stay out of here so long
 *  free text doesn't crowd Ctrl K. "Updated by" is only an explicit choice. */
export const SHADE_CARD_SEARCH_COLUMNS = [
  'party', 'pm_code', 'product_name', 'shade_card_number', 'docket_number',
] as const;

/** Resolve ?field= to a column, or null for the multi-column search.
 *  Returns null for anything unrecognised, so an unknown field widens the
 *  search rather than erroring or silently matching nothing. */
export function searchColumnFor(field: string | null | undefined): string | null {
  if (!field || field === 'all') return null;
  return SHADE_CARD_SEARCH_FIELDS.find((f) => f.value === field)?.column ?? null;
}

/** Is this a status a user is still allowed to choose? */
export function isSelectableStatus(value: unknown): value is ShadeCardStatus {
  return SHADE_CARD_STATUSES.includes(value as ShadeCardStatus);
}

export function isMakingStatus(value: unknown): value is MakingStatus {
  return MAKING_STATUSES.includes(value as MakingStatus);
}
